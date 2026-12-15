"""One transaction binds a local check to its branch, permissions and immutable CSV.

The print envelope supplies the policy revision, not permission to send anything.
A narrowed, local-only read also needs explicit consent in its calling endpoint.
"""

from __future__ import annotations

import hashlib
import json
import re
from contextlib import closing, contextmanager
from datetime import datetime

from fastapi import Request
from pydantic import Field

from . import envelope
from .errors import ApiProblem
from .imports.csv_reader import read_csv
from .imports.events import events_from
from .imports.mapping import Mapping, preview
from .imports.projection import effective_scope
from .imports.rows import STORED_DISPOSITION, parse_rows
from .practice_eligibility import require_non_practice
from .schemas import StrictModel

DIGEST = "^[a-f0-9]{64}$"


class Selection(StrictModel):
    import_id: str = Field(min_length=1, max_length=64)
    fingerprint: str = Field(pattern=DIGEST)


def _stale():
    return ApiProblem(409, "ap_outcome_stale", "The data, policy or branch changed. Reopen the receipt and check again.")


def read_snapshot(tx, bp, selected: Selection, withdrawn, profile):
    """Check the branch's receipt, reconstruct stored flags and match every event."""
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
    header, records = read_csv(source["source_text"], mapping.delimiter)
    profile(header, mapping)
    parsed = parse_rows(header, records, mapping, file_digest=source["sha256"], price_exponent=row["price_exponent"])
    rebuilt = preview(header, records, mapping, source["sha256"], parsed=parsed, source_version=source["version"])
    if (not parsed or len(parsed) != row["rows_total"]
            or any(row["rows_" + k] != rebuilt.totals[k] for k in ("imported", "quarantined", "excluded"))
            or any(row[k] != rebuilt.cohort[k] for k in ("cases", "units", "value_minor", "currency", "price_exponent"))
            or row["share_scope"] != mapping.share_scope(header)):
        raise _stale()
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
    return parsed, source, scope


@contextmanager
def local_check(request: Request, branch_id: str, payload: StrictModel, version: str):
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
                    or not re.fullmatch(DIGEST, policy["permitted_fingerprint"])
                    or not re.fullmatch(DIGEST, policy["policy_revision"])):
                raise _stale()
            last_event = tx.execute("SELECT max(rowid) FROM withdrawals WHERE blueprint_id=?", (bp,)).fetchone()[0]
            receipt = envelope._digest([
                version, bp, branch_id, payload.model_dump(exclude={"expected_receipt"}),
                policy["policy_revision"], policy["permitted_fingerprint"], last_event,
            ])
            if payload.expected_receipt and payload.expected_receipt != receipt:
                raise _stale()
            yield tx, bp, withdrawn, receipt
            if not envelope._now() < expires:
                raise _stale()
        except (KeyError, ValueError, TypeError, OverflowError):
            # Never echo untrusted source cells, withdrawal reasons or mapping data.
            raise _stale() from None
