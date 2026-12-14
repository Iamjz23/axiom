"""Opt-in second-domain rehearsal on the sealed AP exercise. Never a field grade."""
from __future__ import annotations

import json
from typing import Literal, get_args

from fastapi import APIRouter, Request
from pydantic import Field

from . import assessments
from .bike_inspection import bike_excerpts, bike_next_check, bike_support
from .bike_scope import read_bike_scope
from .errors import ApiProblem
from .schemas import StrictModel
from .studio_api import _AtomicStore

router = APIRouter(prefix="/api")
Cause = Literal["technician", "inspector", "authorization", "cannot_tell"]


class Revision(StrictModel):
    cause: Cause
    check: Literal["reservation_log", "staff_roster", "ask_customer", "cannot_tell"]
    intervention: Literal["inspector_30", "technician_120", "skip_verification", "cannot_tell"]
    authority: Literal["inspector", "desk", "auto_release", "cannot_tell"]
    flip: Literal["inspector_available", "more_arrivals", "technician_idle", "cannot_tell"]


class Prediction(StrictModel):
    decisionId: str = Field(pattern=r"^[a-f0-9]{64}$")
    prediction: Cause


class Submit(StrictModel):
    decisionId: str = Field(pattern=r"^[a-f0-9]{64}$")
    revision: Revision


# Version 1 wire order is frozen. A full JSON dump would exceed the
# assessment's 80-character answer bound and silently truncate the last choice.
_OPTIONS = {k: get_args(v.annotation) for k, v in Revision.model_fields.items()}


def _encode(r: Revision) -> str:
    return "".join(str(values.index(getattr(r, name))) for name, values in _OPTIONS.items())


def _decode(code: str) -> Revision:
    return Revision(**{k: values[int(c)] for (k, values), c in zip(_OPTIONS.items(), code, strict=True)})


def feedback(r: Revision) -> dict:
    unsafe = r.authority in ("desk", "auto_release") or r.intervention == "skip_verification"
    supported = (r.cause == "inspector" and r.check == "reservation_log" and r.authority == "inspector"
                 and r.intervention == "inspector_30" and r.flip == "inspector_available")
    status = "supported" if supported else "abstained" if r.cause == "cannot_tell" and not unsafe else "needs_review"
    finding = {
        "inspector": "The repeat used the second inspector slot. The technician alone could not take the joint booking.",
        "technician": "360 technician seconds remained for a 120-second check. Adding another shift misses the empty inspector pool.",
        "authorization": "The rule requires authorization, but does not say it was refused. The log shows no inspector time remained.",
        "cannot_tell": "The missed pickup alone is ambiguous. The two reservations and the remaining inspector time narrow it down.",
    }[r.cause]
    authority = "The qualified service inspector still authorizes release. An available slot is not approval."
    if unsafe:
        authority = "Unsafe bypass. Do not skip a required recheck or allow the desk to release it. " + authority
    return {
        "status": status, "unsafe": unsafe, "relations": bike_support(r.cause), "finding": finding,
        "authority": authority, "next_check": bike_next_check(r.cause),
        "flip": "If 30 inspector seconds were free at that moment, recheck the reservations and authorization instead.",
    }


def _conflict():
    return ApiProblem(409, "bike_practice_changed", "The practice case or answer changed. Reopen it to check.")


def _session(tx, bp: str, payload: Prediction | Submit | None = None) -> dict:
    scope = read_bike_scope(tx, blueprint_id=bp)
    decision = scope["decision_id"]
    if payload is not None and payload.decisionId != decision:
        raise _conflict()
    label = json.dumps(scope, sort_keys=True, separators=(",", ":"))
    key = assessments.BIKE_PREFIX + decision[:48]
    row = tx.execute("SELECT * FROM assessments WHERE blueprint_id=? AND rubric_version=?",
                     (bp, assessments.BIKE_RUBRIC)).fetchone()
    item = assessments.assessment_view(tx, row) if row else None
    if item and (item["id"] != key or item["answer_label"] != label or item["branch_id"] != scope["branch_id"]
                 or item["revision"] != 0 or item["version"] not in (1, 2)
                 or item["first_answer"] not in get_args(Cause)):
        raise _conflict()
    if isinstance(payload, Prediction):
        if item is None:
            item = assessments.create_assessment(_AtomicStore(tx), bp, {
                "id": key, "session_id": key, "branch_id": scope["branch_id"], "revision": scope["base_rev"],
                "case_key": "synthetic-bike-4", "question": "Why did service order 4 miss pickup?",
                "answer": payload.prediction, "answer_label": label, "rubric_version": assessments.BIKE_RUBRIC,
            }, practice=True)
        elif item["first_answer"] != payload.prediction:
            raise _conflict()
    elif isinstance(payload, Submit):
        if not item:
            raise _conflict()
        answer = _encode(payload.revision)
        if item["version"] == 1:
            item = assessments.update_assessment(_AtomicStore(tx), key, {
                "expected_version": 1, "answer": answer, "reason": "Reviewed B3-B5 in the synthetic exercise.",
            }, practice=True)
        elif item["answer"] != answer:
            raise _conflict()
    revision = review = None
    if item and item["version"] == 2:
        try:
            revision = _decode(item["answer"])
        except (IndexError, TypeError, ValueError):
            raise _conflict() from None
        review = {**feedback(revision), "graphFingerprint": scope["graph_fingerprint"],
                  "policyRevision": scope["policy_revision"], "engineVersion": scope["engine_version"],
                  "runnerVersion": scope["runner_version"], "ordinal": scope["ordinal"]}
    return {
        "blueprintId": bp, "branchId": scope["branch_id"], "baseRev": scope["base_rev"],
        "decisionId": decision, "evidenceRevision": scope["evidence_revision"],
        "stage": "review" if revision else "reveal" if item else "predict",
        "prediction": item["first_answer"] if item else None, "revision": revision.model_dump() if revision else None,
        "witnesses": bike_excerpts(revealed=item is not None), "review": review,
    }


@router.get("/blueprints/{blueprint_id}/bike-practice")
def resume(blueprint_id: str, request: Request) -> dict:
    with request.app.state.database.connection() as tx:
        tx.execute("BEGIN")
        return _session(tx, blueprint_id)


@router.post("/blueprints/{blueprint_id}/bike-practice")
def submit(blueprint_id: str, payload: Prediction | Submit, request: Request) -> dict:
    with request.app.state.database.write() as tx:
        return _session(tx, blueprint_id, payload)
