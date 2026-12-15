"""Explicit local-only AP cutoff check, bound to a committed CSV receipt.

No writes, model calls, freeform prompts, exported facts or proof upgrades.
The operator must have local permission even if a whole-file export is private.
The source, row locators, mapping and branch are rechecked on every request.
"""

from __future__ import annotations

from datetime import datetime, timezone
from typing import Literal

from fastapi import APIRouter, Request
from pydantic import Field

from .errors import ApiProblem
from .imports import ap_outcomes as ledger
from .local_checks import DIGEST, Selection, local_check, read_snapshot
from .schemas import StrictModel

router = APIRouter(prefix="/api")
_COLUMNS = {"invoice_id", "activity", "at", "role", "policy_id", "required_role", "basis"}
_VERSION = "ap-cutoff/1"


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
    expected_receipt: str | None = Field(default=None, pattern=DIGEST)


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


def _profile(header, mapping):
    if (set(header) != _COLUMNS or len(header) != len(_COLUMNS)
            or (mapping.case_key, mapping.activity, mapping.timestamp, mapping.role) != ("invoice_id", "activity", "at", "role")
            or mapping.time_format != "%Y-%m-%dT%H:%M:%S%z"
            or any((mapping.parent_key, mapping.quantity, mapping.unit_price, mapping.item_key,
                    mapping.grain, mapping.object_keys, mapping.time_zone))):
        raise ApiProblem(422, "ap_mapping_required",
                         "Use the seven-column invoice profile with activity, role and offset timestamps. No line items or paid amounts.")


def _read(tx, bp, selected: Selection, check: Check, window, withdrawn):
    parsed, source, scope = read_snapshot(tx, bp, selected, withdrawn, _profile)
    for item in parsed:
        if {"extra_columns", "missing_columns"}.intersection(item.reasons):
            continue  # Untyped record: never enters either denominator as a known vote.
        if (item.raw["policy_id"] != check.policy_id or item.raw["required_role"] != check.required_role
                or item.raw["basis"] != check.basis):
            raise ApiProblem(422, "ap_policy_mismatch", "Every record must match the same basis, authority and policy.")
        if item.key and item.key != item.raw["invoice_id"]:
            raise ApiProblem(422, "ap_identity_ambiguous", "Invoice identifiers cannot have surrounding whitespace.")
    summary, cases = ledger.summarize(parsed, window)
    summary.update(scope=scope, source_version=source["version"])
    return summary, cases


@router.post("/branches/{branch_id}/ap-outcomes")
def check_cutoff(branch_id: str, payload: Check, request: Request) -> dict:
    window = _window(payload)
    with local_check(request, branch_id, payload, _VERSION) as (tx, bp, withdrawn, receipt):
        current = _read(tx, bp, payload.current, payload, window, withdrawn)
        other = None
        if payload.reference:
            if payload.reference.import_id == payload.current.import_id:
                raise ApiProblem(422, "ap_same_import", "Choose a different reference receipt.")
            other = _read(tx, bp, payload.reference, payload, window, withdrawn)
        return {
            "version": _VERSION, "basis": payload.basis, "local_only": True, "receipt": receipt,
            "current": current[0], "reference": other[0] if other else None,
            "comparison": ledger.compare(current, other) if other else None,
        }
