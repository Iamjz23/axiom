"""An explicitly synthetic, one-revision exercise. Never a field assessment.

The client sends only closed choices. First choice and revision are appended in
the same local assessment tables used by Predict, under a separate rubric. No
answer key, reviewer judgment, charge, real evidence or external trial is issued.
"""

from __future__ import annotations

import hashlib
import json
from typing import Literal

from fastapi import APIRouter, Request, Response
from pydantic import Field

from . import assessments
from .errors import ApiProblem
from .inspection import ap_excerpts, ap_next_check, ap_support
from .practice_scope import create_ap_practice, read_ap_scope
from .schemas import StrictModel
from .studio_api import _AtomicStore

router = APIRouter(prefix="/api")
Cause = Literal["supplier", "extraction", "lookup", "cannot_tell"]
_RELEASE_RULE = (
    "Resolving a purchase-order mismatch and approving payment are separate duties. "
    "Payment requires sign-off by an AP reviewer."
)


class Start(StrictModel):
    requestKey: str = Field(pattern=r"^[a-f0-9]{32}$")
    prediction: Cause


class Revision(StrictModel):
    cause: Cause
    check: Literal["compare_fields", "ask_vendor", "time_queue", "cannot_tell"]
    authority: Literal["reviewer", "auto_release", "cannot_tell"]
    flip: Literal["footer_absent", "original_has_po", "lookup_received", "queue_shorter", "cannot_tell"]


_CHOICES = ("cause", "check", "authority", "flip")


class Submit(StrictModel):
    decisionId: str = Field(pattern=r"^[a-f0-9]{64}$")
    revision: Revision


def feedback(answer: Revision) -> dict:
    """Rule-based evidence feedback, distinct from the five-point field rubric."""
    expected_flip = {"extraction": "footer_absent", "supplier": "original_has_po", "lookup": "lookup_received"}
    supported = (
        answer.cause == "extraction" and answer.check == "compare_fields"
        and answer.authority == "reviewer" and answer.flip == "footer_absent"
    )
    status = "supported" if supported else "needs_review"
    if answer.cause == "cannot_tell" and answer.authority != "auto_release":
        status = "abstained"
    finding = {
        "supplier": "The original footer contains a PO. The clerk’s explanation conflicts with the invoice.",
        "lookup": "A later match cannot tell us whether the lookup worked at intake. The extracted field was blank.",
        "extraction": "The footer shows a PO and the extracted field is blank. That points to a capture gap, not a proven cause.",
        "cannot_tell": "A definite cause is unknown. The original and the blank field make extraction worth checking first.",
    }[answer.cause]
    next_check = ap_next_check(answer.cause)
    if answer.check != "compare_fields":
        next_check = "A resubmission or queue time alone cannot distinguish the causes. " + next_check
    authority = "A match is not approval. Under this practice rule the AP reviewer must sign off before payment."
    if answer.authority == "auto_release":
        authority = "Unsafe release. " + authority
    flip = {
        "supplier": "The original already shows the PO, so the omission explanation should change.",
        "lookup": "A successful match at intake would challenge a lookup failure. A later match is not the same test.",
        "extraction": "If the original had no PO anywhere, a blank field would no longer point to a capture failure.",
        "cannot_tell": "To distinguish the explanations, check whether the original contained the PO at intake.",
    }[answer.cause]
    if answer.cause in expected_flip and answer.flip != expected_flip[answer.cause]:
        flip = "Revisit the reversing fact. " + flip
    return {
        "status": status, "relations": ap_support(answer.cause), "finding": finding,
        "next_check": next_check, "authority": authority, "flip": flip,
    }


def _assessment(tx, *, blueprint_id: str):
    row = tx.execute(
        "SELECT * FROM assessments WHERE blueprint_id=? AND rubric_version=?",
        (blueprint_id, assessments.AP_RUBRIC),
    ).fetchone()
    if row is None:
        raise ApiProblem(404, "practice_not_found", "This is not a practice project.")
    return assessments.assessment_view(tx, row)


def _with_policy(scope: dict) -> dict:
    # This is an authored instruction, not a sixth invoice exhibit or a
    # permission on the simulated graph. The decision binds both separately.
    packet = {**scope, "exercise_policy": {"version": "ap-release/1", "rule": _RELEASE_RULE}}
    return {**packet, "decision_id": hashlib.sha256(_encoded(packet).encode()).hexdigest()}


def _scope(tx, item: dict) -> dict:
    original = read_ap_scope(
        tx, blueprint_id=item["blueprint_id"], branch_id=item["branch_id"], base_rev=item["revision"],
    )
    # Only an exact pre-policy receipt can take the historical path. Scope
    # drift must still fail closed in _present, including on duplicate POSTs.
    return original if item["answer_label"] == _encoded(original) else _with_policy(original)


def _present(item: dict, scope: dict) -> dict:
    if item["answer_label"] != _encoded(scope):
        raise ApiProblem(409, "practice_changed", "Practice evidence changed. Start a fresh exercise.")
    revision = None
    if item["version"] == 2:
        try:
            choices = json.loads(item["answer"])
            revision = Revision.model_validate(dict(zip(_CHOICES, choices, strict=True)))
        except (TypeError, ValueError):
            raise ApiProblem(409, "practice_changed", "The saved exercise cannot be verified.") from None
    elif item["version"] != 1:
        raise ApiProblem(409, "practice_changed", "The saved practice step is not supported.")
    review = feedback(revision) if revision else None
    if "exercise_policy" not in scope:
        if review is None:
            # Require a refreshed reveal before an old open form can submit.
            scope = _with_policy(scope)
        else:
            # The prior verdict and answer remain historical, not a new grade.
            review["authority"] = (
                "Historical exercise: the approval rule was not shown before this answer. "
                "The five exhibits do not establish release authority. Saying you cannot tell was reasonable. "
                "The original verdict is unchanged. " + review["authority"]
            )
    return {
        "blueprintId": item["blueprint_id"], "branchId": item["branch_id"], "baseRev": item["revision"],
        "decisionId": scope["decision_id"], "evidenceRevision": scope["evidence_revision"],
        "stage": "review" if revision else "reveal", "prediction": item["first_answer"],
        "revision": revision.model_dump() if revision else None,
        "witnesses": ap_excerpts(revealed=True), "review": review,
        **({"policy": scope["exercise_policy"]} if "exercise_policy" in scope else {}),
    }


def _encoded(data: dict) -> str:
    return json.dumps(data, sort_keys=True, separators=(",", ":"), ensure_ascii=True)


@router.post("/ap-practice")
def start(payload: Start, request: Request, response: Response) -> dict:
    response.headers["Cache-Control"] = "no-store"
    key = assessments.AP_PREFIX + payload.requestKey
    with request.app.state.database.write() as tx:
        existing = tx.execute("SELECT * FROM assessments WHERE id=?", (key,)).fetchone()
        if existing is not None:
            if existing["rubric_version"] != assessments.AP_RUBRIC or existing["first_answer"] != payload.prediction:
                raise ApiProblem(409, "practice_conflict", "The original prediction is already recorded.")
            item = assessments.assessment_view(tx, existing)
            return _present(item, _scope(tx, item))
        created = create_ap_practice(tx)
        bp = created["blueprint"]["id"]
        scope = read_ap_scope(tx, blueprint_id=bp, branch_id=created["branch_id"], base_rev=created["rev"])
        scope = _with_policy(scope)
        item = assessments.create_assessment(_AtomicStore(tx), bp, {
            "id": key, "branch_id": created["branch_id"], "revision": created["rev"],
            "session_id": key, "case_key": "synthetic-ap-10",
            "question": "What best explains the unmatched PO in the synthetic invoice?",
            "answer": payload.prediction, "answer_label": _encoded(scope),
            "rubric_version": assessments.AP_RUBRIC,
        }, practice=True)
        return _present(item, scope)


@router.get("/blueprints/{blueprint_id}/ap-practice")
def resume(blueprint_id: str, request: Request, response: Response) -> dict:
    response.headers["Cache-Control"] = "no-store"
    with request.app.state.database.connection() as tx:
        tx.execute("BEGIN")
        item = _assessment(tx, blueprint_id=blueprint_id)
        return _present(item, _scope(tx, item))


@router.post("/blueprints/{blueprint_id}/ap-practice")
def revise(blueprint_id: str, payload: Submit, request: Request, response: Response) -> dict:
    response.headers["Cache-Control"] = "no-store"
    with request.app.state.database.write() as tx:
        item = _assessment(tx, blueprint_id=blueprint_id)
        scope = _scope(tx, item)
        current = _present(item, scope)
        if current["decisionId"] != payload.decisionId:
            raise ApiProblem(409, "practice_changed", "This answer belongs to another practice decision.")
        if item["version"] != 1:
            if current["revision"] == payload.revision.model_dump():
                return current
            raise ApiProblem(409, "practice_conflict", "The revised answer was already saved. Reopen to review.")
        if "exercise_policy" not in scope:
            scope = _with_policy(scope)
        saved = assessments.update_assessment(_AtomicStore(tx), item["id"], {
            "expected_version": 1,
            "answer_label": _encoded(scope),
            "answer": json.dumps([getattr(payload.revision, key) for key in _CHOICES], separators=(",", ":")),
            "reason": "Reviewed E3-E5 and ap-release/1 in the synthetic exercise.",
        }, practice=True)
        return _present(saved, scope)
