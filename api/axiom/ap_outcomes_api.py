"""Explicit local-only AP cutoff check, bound to a committed CSV receipt.

No writes, model calls, freeform prompts, exported facts or proof upgrades.
The operator must have local permission even if a whole-file export is private.
The source, row locators, mapping and branch are rechecked on every request.
"""

from __future__ import annotations

import hashlib
import json
import re
from contextlib import closing
from datetime import datetime, timezone
from typing import Literal

from fastapi import APIRouter, Request
from pydantic import Field

from . import envelope
from .errors import ApiProblem
from .imports import ap_outcomes as ledger
from .imports.csv_reader import read_csv
from .imports.events import events_from
from .imports.mapping import Mapping, preview
from .imports.projection import effective_scope
from .imports.rows import STORED_DISPOSITION, parse_rows
from .practice_eligibility import require_non_practice
from .schemas import StrictModel

router = APIRouter(prefix="/api")
_COLUMNS = {"invoice_id", "activity", "at", "role", "policy_id", "required_role", "basis"}
_DIGEST = "^[a-f0-9]{64}$"
_VERSION = "ap-cutoff/1"


class Selection(StrictModel):
    import_id: str = Field(min_length=1, max_length=64)
    fingerprint: str = Field(pattern=_DIGEST)


class Check(StrictModel):
    base_rev: int = Field(ge=0)
    current: Selection
    reference: Selection | None = None
    basis: Literal["synthetic", "redacted"]
    policy_id: str = Field(min_length=1, max_length=80)
    required_role: str = Field(min_length=1, max_length=80)
    window_start: str = Field(max_length=32)
    cutoff: str = Field(max_length=32)
    observed_through: str = Field(max_length=32)
    confirmed_invoice: bool
    confirmed_authorized: bool
    expected_receipt: str | None = Field(default=None, pattern=_DIGEST)


def _stale():
    return ApiProblem(409, "ap_outcome_stale", "The data, policy or branch changed. Reopen the receipt and check again.")


def _window(check: Check) -> ledger.Window:
    if not check.confirmed_invoice or not check.confirmed_authorized:
        raise ApiProblem(422, "ap_consent_required", "Confirm invoice grain and local permission for this entire cohort.")
    for name in (check.policy_id, check.required_role):
        if name != name.strip() or not name.isprintable() or name.lower() in {"", "-", "?", "unknown", "n/a", "none", "*"}:
            raise ApiProblem(422, "ap_policy_required", "Name the policy and its required approver role.")
    try:
        start, end, through = map(ledger.instant, (check.window_start, check.cutoff, check.observed_through))
    except ValueError:
        raise ApiProblem(422, "ap_clock_required", "Use ISO timestamps with seconds and explicit UTC offsets.") from None
    if start > end or through < end or (check.basis == "redacted" and through > datetime.now(timezone.utc)):
        raise ApiProblem(422, "ap_window_incomplete", "The authorized extract must cover the full window through cutoff.")
    return ledger.Window(start, end, check.required_role)


def _trace(tx, bp: str, row, source, mapping, check: Check):
    """Reconstruct with the importer itself. Rich row flags cannot be recovered
    from the deliberately smaller stored event vocabulary, or from file order."""
    header, records = read_csv(source["source_text"], mapping.delimiter)
    if (set(header) != _COLUMNS or len(header) != len(_COLUMNS)
            or (mapping.case_key, mapping.activity, mapping.timestamp, mapping.role) != ("invoice_id", "activity", "at", "role")
            or mapping.time_format != "%Y-%m-%dT%H:%M:%S%z"
            or any((mapping.parent_key, mapping.quantity, mapping.unit_price, mapping.item_key,
                    mapping.grain, mapping.object_keys, mapping.time_zone))):
        raise ApiProblem(422, "ap_mapping_required",
                         "Use the seven-column invoice profile with activity, role and offset timestamps. No line items or paid amounts.")
    parsed = parse_rows(header, records, mapping, file_digest=source["sha256"], price_exponent=row["price_exponent"])
    rebuilt = preview(header, records, mapping, source["sha256"], parsed=parsed, source_version=source["version"])
    if (not parsed or len(parsed) != row["rows_total"]
            or any(row["rows_" + k] != rebuilt.totals[k] for k in ("imported", "quarantined", "excluded"))
            or any(row[k] != rebuilt.cohort[k] for k in ("cases", "units", "value_minor", "currency", "price_exponent"))
            or row["share_scope"] != mapping.share_scope(header)):
        raise _stale()
    for item in parsed:
        if {"extra_columns", "missing_columns"}.intersection(item.reasons):
            continue  # Untyped record: never enters either denominator as a known vote.
        if (item.raw["policy_id"] != check.policy_id or item.raw["required_role"] != check.required_role
                or item.raw["basis"] != check.basis):
            raise ApiProblem(422, "ap_policy_mismatch", "Every record must match the same basis, authority and policy.")
        if item.key and item.key != item.raw["invoice_id"]:
            raise ApiProblem(422, "ap_identity_ambiguous", "Invoice identifiers cannot have surrounding whitespace.")
    expected = {
        (e.event_identity, e.case_key, e.activity, e.role, e.recorded_at, e.recorded_instant,
         e.line_start, e.line_end, e.record_ordinal, e.ordering, STORED_DISPOSITION[e.disposition], e.purpose,
         e.row_locator, e.lifecycle, e.object_type, e.parent_key, int(e.amounts_usable),
         f"evt_{row['id']}_{e.event_identity}")
        for e in events_from(parsed, mapping)
    }
    actual = tx.execute(
        """SELECT event_identity,case_key,activity,role,recorded_at,recorded_instant,
                  line_start,line_end,record_ordinal,ordering,disposition,purpose,
                  row_locator,lifecycle,object_type,parent_key,amounts_usable,id
           FROM case_events WHERE blueprint_id=? AND import_id=?""", (bp, row["id"]),
    )
    # Even on the first differing row, release the SQLite read cursor now:
    # exception tracebacks must not pin a stale read transaction.
    with closing(actual):
        for event in actual:
            if tuple(event) not in expected:
                raise _stale()
            expected.remove(tuple(event))
    if expected:
        raise _stale()
    return parsed


def _read(tx, bp, selected: Selection, check: Check, window, withdrawn):
    row = tx.execute("SELECT * FROM imports WHERE blueprint_id=? AND id=?", (bp, selected.import_id)).fetchone()
    if not row:
        raise ApiProblem(404, "ap_receipt_missing", "Choose a committed import from this project.")
    if row["status"] != "committed" or row["fingerprint"] != selected.fingerprint:
        raise _stale()
    if row["source_id"] in withdrawn:
        raise ApiProblem(409, "ap_source_withdrawn", "Permission was withdrawn. No result is available.")
    source = tx.execute("SELECT * FROM sources WHERE blueprint_id=? AND id=?", (bp, row["source_id"])).fetchone()
    if (not source or source["source_type"] != "csv" or
            tx.execute("SELECT 1 FROM sources WHERE blueprint_id=? AND source_key=? AND version>?",
                       (bp, source["source_key"], source["version"])).fetchone()):
        raise _stale()
    mapping = Mapping.from_mapping_json(json.loads(row["mapping_json"]))
    digest = hashlib.sha256(source["source_text"].encode()).hexdigest()
    if mapping.fingerprint(digest) != selected.fingerprint or digest != source["sha256"]:
        raise _stale()
    scope = effective_scope(tx, source)
    parsed = _trace(tx, bp, row, source, mapping, check)
    summary, cases = ledger.summarize(parsed, window)
    summary.update(scope=scope, source_version=source["version"])
    return summary, cases


@router.post("/branches/{branch_id}/ap-outcomes")
def check_cutoff(branch_id: str, payload: Check, request: Request) -> dict:
    window = _window(payload)
    with request.app.state.database.connection() as tx:
        tx.execute("BEGIN")
        branch = tx.execute("SELECT blueprint_id,rev FROM branches WHERE id=?", (branch_id,)).fetchone()
        if not branch:
            raise ApiProblem(404, "ap_branch_missing", "Reopen the active branch.")
        if branch["rev"] != payload.base_rev:
            raise _stale()
        bp = branch["blueprint_id"]
        require_non_practice(tx, bp)
        try:
            policy = envelope.read_envelope(envelope._Pinned(tx), bp, "print", branch_id)
            expires = datetime.fromisoformat(policy["expires_at"])
            now = envelope._now()
            withdrawn = {w["subject_id"] for w in policy["withdrawn"] if w["subject_kind"] == "source"}
            if (policy["synthetic"] is not False or policy["blueprint_id"] != bp
                    or policy["branch_id"] != branch_id or policy["destination"] != "print"
                    or type(policy["branch_revision"]) is not int or policy["branch_revision"] != payload.base_rev
                    or not now < expires <= now + envelope.ENVELOPE_TTL
                    or not re.fullmatch(_DIGEST, policy["permitted_fingerprint"])
                    or not re.fullmatch(_DIGEST, policy["policy_revision"])):
                raise _stale()
            last_event = tx.execute("SELECT max(rowid) FROM withdrawals WHERE blueprint_id=?", (bp,)).fetchone()[0]
            receipt = envelope._digest([
                _VERSION, bp, branch_id, payload.model_dump(exclude={"expected_receipt"}),
                policy["policy_revision"], policy["permitted_fingerprint"], last_event,
            ])
            if payload.expected_receipt and payload.expected_receipt != receipt:
                raise _stale()
            current = _read(tx, bp, payload.current, payload, window, withdrawn)
            other = None
            if payload.reference:
                if payload.reference.import_id == payload.current.import_id:
                    raise ApiProblem(422, "ap_same_import", "Choose a different reference receipt.")
                other = _read(tx, bp, payload.reference, payload, window, withdrawn)
            if not envelope._now() < expires:
                raise _stale()
            return {
                "version": _VERSION, "basis": payload.basis, "local_only": True, "receipt": receipt,
                "current": current[0], "reference": other[0] if other else None,
                "comparison": ledger.compare(current, other) if other else None,
            }
        except (KeyError, ValueError, TypeError, OverflowError):
            # Never echo untrusted source cells, withdrawal reasons or mapping data.
            raise _stale() from None
