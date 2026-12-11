"""W7b / D-69: destination artifacts and the post-artifact tracking log.

The artifact itself is composed in the client from the one returned outward
envelope; this module is the record of what happened *after* it left the desk.
It reads the tables the app already keeps and adds no table and no writable
total:

* the buyer or career engagement chain (commercial_artifacts), whose state is
  the kind of its last record;
* the offer's purchase authority (offer_records), which is the named decision
  maker rather than the project owner;
* the operator's measurements (trial_measurements), which is the only place a
  delivery effort is read from; and
* the destination proof (field_destination_proofs), where a buyer receipt,
  an operator measurement or a hiring reviewer note supports its own event
  and no record substitutes for another.

Three states are kept apart: recorded, declined/no_response and unobserved. A
silence is a row, not a missing success; nothing observed by nobody is filled
in. A job outcome is never attributed to the app from temporal order.

Include this router in main.py (not edited by this worker)::

    from .artifacts_api import router as artifacts_router
    ...
    app.include_router(artifacts_router)
"""

from __future__ import annotations

from typing import Literal

from fastapi import APIRouter, Request
from pydantic import Field

from . import engagements
from .errors import ApiProblem
from .ledger import format_minor
from .proof import _blueprint_or_404, _instant
from .schemas import StrictModel
from .store import _now

router = APIRouter(prefix="/api")

AUDIENCES = ("pilot", "product_transfer", "interview")
SLOT_LABELS: dict[str, tuple[tuple[str, str], ...]] = {
    "pilot": (
        ("offer", "The offer"),
        ("decision_maker", "The decision maker"),
        ("decline_or_no_response", "Decline or no response"),
        ("signed_scope", "Signed scope"),
        ("fee_invoiced", "Fee invoiced"),
        ("collection_or_refund", "Dated collection or refund"),
        ("delivery_effort", "Delivery effort"),
        ("buyer_confirmed_outcome", "Buyer-confirmed outcome"),
    ),
    "product_transfer": (
        ("independent_deployments", "Independent deployments"),
        ("acceptance", "Acceptance"),
        ("retention_after_window", "Retention after the agreed window"),
        ("implementation_support_effort", "Implementation and support effort"),
        ("buyer_declines", "What each buyer declined"),
    ),
    "interview": (
        ("submission", "Submission"),
        ("invitation", "Invitation"),
        ("interview", "Interview"),
        ("follow_up_or_offer", "Follow-up or offer"),
        ("interviewer_feedback", "Interviewer feedback (where supplied)"),
    ),
}

CLAIM_CLASSES = (
    "Observed record: a named person recorded the event, with its evidence and date.",
    "Declined: a refusal is a recorded answer, not a failed sale to hide.",
    "No response: silence keeps its own row; it is not a decline and not a success.",
    "Unobserved: nothing was recorded; the slot stays empty and supports no claim.",
    "A decline or a silence is an answer, not a missing success.",
)

ATTRIBUTION = (
    "Never attribute a job outcome to this app. A submission, invitation, interview and "
    "offer are logged as separate events; their order is not evidence that this page "
    "caused any of them. Only the interviewer's own feedback can say what the artifact "
    "contributed."
)

_NO_ATTRIBUTION = (
    "A submission, invitation, interview and offer are separate records with their own "
    "dates; their order is not evidence of cause."
)


def _db(request: Request):
    return request.app.state.database


def _day(value, field_name: str) -> str:
    return _instant(value, field_name)[:10]


class AnswerIn(StrictModel):
    """A decline or a silence, recorded against the chain that was waiting."""

    audience: Literal["pilot", "product_transfer", "interview"]
    answer: Literal["declined", "no_response"]
    engagement_id: str = Field(min_length=1, max_length=64)
    scope: str = Field(min_length=1, max_length=400)
    decision_maker: str = Field(min_length=1, max_length=120)
    recorded_by: str = Field(min_length=1, max_length=120)
    observed_on: str = Field(min_length=10, max_length=40)


def _slot(key: str, label: str, state: str, detail: str) -> dict:
    return {"key": key, "label": label, "state": state, "detail": detail}


def _recorded(key: str, label: str, detail: str) -> dict:
    return _slot(key, label, "recorded", detail)


def _unobserved(key: str, label: str, why: str) -> dict:
    return _slot(key, label, "unobserved", why)


def _date(value) -> str:
    return str(value or "")[:10]


def _on_or_before(value, as_of: str) -> bool:
    return bool(value) and _date(value) <= as_of


def _chains(connection, blueprint_id: str, track: str) -> list[dict]:
    rows = connection.execute(
        "SELECT * FROM commercial_artifacts WHERE blueprint_id=? AND track=? "
        "ORDER BY engagement_id, seq",
        (blueprint_id, track),
    ).fetchall()
    grouped: dict[str, list] = {}
    for row in rows:
        grouped.setdefault(row["engagement_id"], []).append(row)
    chains: list[dict] = []
    for engagement_id, history in grouped.items():
        chains.append(
            {
                "id": engagement_id,
                "track": track,
                "history": history,
                "state": history[-1]["kind"],
                "synthetic": any(row["synthetic"] for row in history),
            }
        )
    return chains


def _kinds(chain: dict) -> list[str]:
    return [row["kind"] for row in chain["history"]]


def _records(chain: dict, *wanted: str) -> list:
    return [row for row in chain["history"] if row["kind"] in wanted]


def _current_proofs(connection, blueprint_id: str, destination: str) -> list:
    rows = connection.execute(
        "SELECT * FROM field_destination_proofs WHERE blueprint_id=? AND destination=? "
        "ORDER BY observed_on, rowid",
        (blueprint_id, destination),
    ).fetchall()
    superseded = {
        row["supersedes_id"]
        for row in connection.execute(
            "SELECT supersedes_id FROM field_destination_proofs "
            "WHERE blueprint_id=? AND supersedes_id IS NOT NULL",
            (blueprint_id,),
        )
    }
    return [row for row in rows if row["id"] not in superseded]


def _measurements(connection, blueprint_id: str, chains: list[dict], as_of: str) -> list[dict]:
    trials = {
        row["trial_id"]
        for chain in chains
        for row in chain["history"]
        if row["trial_id"]
    }
    if not trials:
        return []
    placeholders = ",".join("?" for _ in trials)
    rows = connection.execute(
        "SELECT m.*, d.kind AS definition_kind, d.unit AS definition_unit "
        "FROM trial_measurements m JOIN measurement_definitions d ON d.id = m.definition_id "
        f"WHERE m.blueprint_id=? AND m.trial_id IN ({placeholders}) "
        "AND m.status='observed' ORDER BY m.period_start, m.rowid",
        (blueprint_id, *sorted(trials)),
    ).fetchall()
    return [
        dict(row)
        for row in rows
        if _on_or_before(row["period_end"], as_of) or _on_or_before(row["recorded_at"], as_of)
    ]


def _effort_detail(entries: list[dict]) -> str:
    if not entries:
        return (
            "No delivery measurement is linked to this engagement. Effort stays "
            "unobserved; it is not set to zero."
        )
    return " · ".join(
        f"{entry['definition_kind'].replace('_', ' ')} "
        f"{entry['quantity'] or entry['value'] or 'unknown'} {entry['definition_unit']} "
        f"({entry['role']}, {_date(entry['period_start'])}–{_date(entry['period_end'])})"
        for entry in entries
    )


def _money(amount, currency) -> str:
    if amount is None:
        return "no amount recorded"
    return format_minor(int(amount), currency)


def _counts(slots: list[dict]) -> dict:
    return {
        state: sum(1 for slot in slots if slot["state"] == state)
        for state in ("recorded", "declined", "no_response", "unobserved")
    }


def _enrolments(connection, blueprint_id: str) -> dict[str, dict]:
    rows = connection.execute(
        "SELECT id, participant_label, role, synthetic FROM field_enrolments WHERE blueprint_id=?",
        (blueprint_id,),
    ).fetchall()
    return {row["id"]: dict(row) for row in rows}


def _pilot(connection, blueprint_id: str, as_of: str) -> tuple[str, list[dict]]:
    chains = [
        chain
        for chain in _chains(connection, blueprint_id, "buyer")
        if "scoped_offer" in _kinds(chain)
    ]
    real = [chain for chain in chains if not chain["synthetic"]]
    offers = [
        row
        for chain in real
        for row in _records(chain, "scoped_offer")
        if _on_or_before(row["created_at"], as_of)
    ]
    offer_records = connection.execute(
        "SELECT * FROM offer_records WHERE blueprint_id=? ORDER BY rowid", (blueprint_id,)
    ).fetchall()
    authorities = []
    for chain in real:
        matches = [row for row in offer_records if row["engagement_id"] == chain["id"]]
        current = [row for row in matches if row["id"] not in {item["supersedes_id"] for item in matches}]
        chosen = (current or matches)[-1] if matches else None
        if chosen is not None:
            authorities.append(f"{chosen['purchase_authority']} ({chosen['payer']})")
        for row in _records(chain, "budget_owner_interview"):
            if _on_or_before(row["created_at"], as_of):
                authorities.append(f"{row['scope']} ({engagements.observed_on(row)})")
    declines = [
        f"{row['scope']} ({engagements.observed_on(row)})"
        for chain in real
        for row in _records(chain, "declined")
        if _on_or_before(row["created_at"], as_of)
    ]
    silences = [
        f"{row['scope']} ({engagements.observed_on(row)})"
        for chain in real
        for row in _records(chain, "no_response")
        if _on_or_before(row["created_at"], as_of)
    ]
    signed = [
        f"{row['scope']} ({engagements.observed_on(row)})"
        for chain in real
        for row in _records(chain, "signed_order")
        if _on_or_before(row["created_at"], as_of)
    ]
    invoices = [
        f"{_money(row['amount_minor'], row['currency'])} ({engagements.observed_on(row)})"
        for chain in real
        for row in _records(chain, "invoice")
        if _on_or_before(row["created_at"], as_of)
    ]
    cash = [
        f"{row['kind'].replace('_', ' ')} {_money(row['amount_minor'], row['currency'])} "
        f"({engagements.observed_on(row)})"
        for chain in real
        for row in _records(chain, "cash_receipt", "refund")
        if _on_or_before(row["created_at"], as_of)
    ]
    effort = _measurements(connection, blueprint_id, real, as_of)
    artifact_ids = {row["id"] for chain in real for row in chain["history"]}
    proofs = [
        row
        for row in _current_proofs(connection, blueprint_id, "pilot")
        if _on_or_before(row["observed_on"], as_of)
    ]
    linked = [row for row in proofs if row["commercial_artifact_id"] in artifact_ids]
    confirmed = linked or [
        row
        for row in proofs
        if row["commercial_artifact_id"] is None
        and row["outcome"] in ("declined", "no_response", "missing")
    ]
    answer_state = (
        "declined" if declines else "no_response" if silences else "recorded" if signed else "unobserved"
    )
    answer_detail = (
        " · ".join([*declines, *silences])
        if declines or silences
        else f"Answered with a signed scope: {' · '.join(signed)}."
        if signed
        else (
            "The offer is open: no answer is recorded. Silence is not a decline, "
            "and it is not an acceptance."
        )
    )
    confirmed_state = "unobserved"
    for outcome in ("paid", "declined", "no_response"):
        if any(row["outcome"] == outcome for row in confirmed):
            confirmed_state = (
                "declined" if outcome == "declined" else "no_response" if outcome == "no_response" else "recorded"
            )
            break
    slots = [
        _recorded(
            "offer",
            "The offer",
            " · ".join(f"{row['scope']} ({engagements.observed_on(row)})" for row in offers),
        )
        if offers
        else _unobserved(
            "offer", "The offer", "No scoped offer is recorded; there is nothing to answer yet."
        ),
        _recorded("decision_maker", "The decision maker", " · ".join(authorities))
        if authorities
        else _unobserved(
            "decision_maker",
            "The decision maker",
            "No purchase authority or budget-owner interview is recorded, so no one is named "
            "as able to approve the fee.",
        ),
        _slot("decline_or_no_response", "Decline or no response", answer_state, answer_detail),
        _recorded("signed_scope", "Signed scope", " · ".join(signed))
        if signed
        else _unobserved(
            "signed_scope", "Signed scope", "No signed scope is recorded; an offer is not an agreement."
        ),
        _recorded("fee_invoiced", "Fee invoiced", " · ".join(invoices))
        if invoices
        else _unobserved(
            "fee_invoiced", "Fee invoiced", "No invoice is recorded; the fee is still a proposal."
        ),
        _recorded("collection_or_refund", "Dated collection or refund", " · ".join(cash))
        if cash
        else _unobserved(
            "collection_or_refund",
            "Dated collection or refund",
            "No dated receipt or refund is recorded. An invoice is not cash.",
        ),
        _recorded("delivery_effort", "Delivery effort", _effort_detail(effort))
        if effort
        else _unobserved(
            "delivery_effort",
            "Delivery effort",
            "No delivery measurement is linked; effort stays unobserved and is not set to zero.",
        ),
        _slot(
            "buyer_confirmed_outcome",
            "Buyer-confirmed outcome",
            confirmed_state,
            " · ".join(
                f"{row['outcome']} ({_date(row['observed_on']) or 'undated'}; "
                f"{(row['support_kind'] or 'no support kind').replace('_', ' ')})"
                for row in confirmed
            )
            if confirmed
            else "No buyer's own receipt, refusal or silence supports this outcome yet.",
        ),
    ]
    headline = (
        f"{len(real)} pilot offer(s): {len(declines)} declined, {len(silences)} no response, "
        f"{len(signed)} signed."
    )
    return headline, slots


def _product(connection, blueprint_id: str, as_of: str) -> tuple[str, list[dict]]:
    enrolments = _enrolments(connection, blueprint_id)
    proofs = [
        row
        for row in _current_proofs(connection, blueprint_id, "product_transfer")
        if _on_or_before(row["observed_on"], as_of)
    ]
    synthetic = {person_id for person_id, person in enrolments.items() if person["synthetic"]}
    real = [row for row in proofs if row["enrolment_id"] not in synthetic]
    deployments = [row for row in real if row["outcome"] == "measured"]
    buyer = _chains(connection, blueprint_id, "buyer")
    signed = [
        row
        for chain in buyer
        if not chain["synthetic"]
        for row in _records(chain, "signed_order")
        if _on_or_before(row["created_at"], as_of)
    ]
    declined = [
        row
        for chain in buyer
        if not chain["synthetic"] and "scoped_offer" in _kinds(chain) and chain["state"] == "declined"
        for row in _records(chain, "declined")
        if _on_or_before(row["created_at"], as_of)
    ]
    declined_proofs = [row for row in real if row["outcome"] == "declined"]
    effort = _measurements(connection, blueprint_id, buyer, as_of)
    retention = [
        row
        for row in real
        if row["retention_basis"]
        and any(_date(entry["period_start"]) > _date(row["observed_on"]) for entry in effort)
    ]

    def label(row) -> str:
        return (enrolments.get(row["enrolment_id"]) or {}).get("participant_label") or row["enrolment_id"]

    slots = [
        _recorded(
            "independent_deployments",
            "Independent deployments",
            " · ".join(
                f"{label(row)} · operator measurement · {_date(row['observed_on'])}"
                for row in deployments
            )
            + f" · {len(synthetic)} rehearsal(s) listed apart and counted nowhere",
        )
        if deployments
        else _unobserved(
            "independent_deployments",
            "Independent deployments",
            "No operator-measured deployment is recorded. A fork, demo or rehearsal is not a deployment.",
        ),
        _recorded(
            "acceptance",
            "Acceptance",
            " · ".join(f"{row['scope']} ({engagements.observed_on(row)})" for row in signed),
        )
        if signed
        else _unobserved(
            "acceptance", "Acceptance", "No signed agreement is recorded; interest is not acceptance."
        ),
        _recorded(
            "retention_after_window",
            "Retention after the agreed window",
            " · ".join(label(row) for row in retention),
        )
        if retention
        else _unobserved(
            "retention_after_window",
            "Retention after the agreed window",
            "No measurement starts after the deployment's observation window, so retention is unobserved.",
        ),
        _recorded(
            "implementation_support_effort",
            "Implementation and support effort",
            _effort_detail(effort),
        )
        if effort
        else _unobserved(
            "implementation_support_effort",
            "Implementation and support effort",
            "No implementation or support measurement is linked; the effort stays unobserved.",
        ),
        _slot(
            "buyer_declines",
            "What each buyer declined",
            "declined",
            " · ".join(
                [f"{row['scope']} ({engagements.observed_on(row)})" for row in declined]
                + [f"{label(row)} declined ({_date(row['observed_on'])})" for row in declined_proofs]
            ),
        )
        if declined or declined_proofs
        else _unobserved(
            "buyer_declines",
            "What each buyer declined",
            "No buyer decline is recorded. That absence is not evidence that every buyer accepted.",
        ),
    ]
    headline = (
        f"{len(deployments)} independent deployment(s), {len(declined) + len(declined_proofs)} "
        f"decline(s), {len(synthetic)} rehearsal(s) excluded."
    )
    return headline, slots


def _career(connection, blueprint_id: str, as_of: str) -> tuple[str, list[dict]]:
    chains = [chain for chain in _chains(connection, blueprint_id, "career") if not chain["synthetic"]]
    submitted = [
        row
        for chain in chains
        for row in _records(chain, "submission", "sample_reviewed")
        if _on_or_before(row["created_at"], as_of)
    ]
    invitations = [
        row
        for chain in chains
        for row in _records(chain, "invitation")
        if _on_or_before(row["created_at"], as_of)
    ]
    feedback = [
        row
        for chain in chains
        for row in _records(chain, "interview_feedback")
        if _on_or_before(row["created_at"], as_of)
    ]
    offers = [
        row
        for chain in chains
        for row in _records(chain, "offer", "acceptance")
        if _on_or_before(row["created_at"], as_of)
    ]
    silent = [chain for chain in chains if chain["state"] == "no_response"]
    declined = [chain for chain in chains if chain["state"] == "declined"]
    invitation_state = (
        "recorded" if invitations else "no_response" if silent else "declined" if declined else "unobserved"
    )
    slots = [
        _recorded(
            "submission",
            "Submission",
            " · ".join(f"{row['scope']} ({engagements.observed_on(row)})" for row in submitted),
        )
        if submitted
        else _unobserved(
            "submission", "Submission", "No submission is recorded; nothing was sent to this employer."
        ),
        _slot(
            "invitation",
            "Invitation",
            invitation_state,
            " · ".join(f"{row['scope']} ({engagements.observed_on(row)})" for row in invitations)
            if invitations
            else "No invitation is recorded; the chain ends in no response. Silence is kept as its own record."
            if silent
            else "No invitation is recorded; the chain ends in a decline."
            if declined
            else "No invitation is recorded yet. It is unobserved, not a no.",
        ),
        _recorded(
            "interview",
            "Interview",
            "An interview is recorded only through the feedback that followed it; "
            "the app has no separate interview event.",
        )
        if feedback
        else _unobserved(
            "interview",
            "Interview",
            "No interview is recorded. The app has no separate interview event, so an "
            "interview is shown only where its feedback was supplied.",
        ),
        _recorded(
            "follow_up_or_offer",
            "Follow-up or offer",
            " · ".join(f"{row['kind']} · {row['scope']} ({engagements.observed_on(row)})" for row in offers),
        )
        if offers
        else _slot(
            "follow_up_or_offer",
            "Follow-up or offer",
            "no_response" if silent else "declined" if declined else "unobserved",
            "No follow-up or offer is recorded; the chain ends in no response."
            if silent
            else "No follow-up or offer is recorded; the chain ends in a decline."
            if declined
            else "No follow-up or offer is recorded yet.",
        ),
        _recorded(
            "interviewer_feedback",
            "Interviewer feedback (where supplied)",
            " · ".join(
                f"{(row['evidence_label'] or 'the reviewer note')} ({engagements.observed_on(row)})"
                for row in feedback
            ),
        )
        if feedback
        else _unobserved(
            "interviewer_feedback",
            "Interviewer feedback (where supplied)",
            "No interviewer feedback was supplied. Without it, no claim is made about "
            "what this page contributed.",
        ),
    ]
    headline = (
        f"{len(chains)} career record(s): {len(submitted)} submitted, {len(invitations)} invited, "
        f"{len(silent)} no response, {len(declined)} declined."
    )
    return headline, slots


def tracking(db, blueprint_id: str, audience: str, as_of: str | None = None) -> dict:
    """The post-artifact log for one audience, read from records only.

    A slot's printed date is the record's observed_on (F-10), not when the row was
    typed. The as-of cutoff stays on created_at: a record entered after the report
    contributes to nothing, so a late entry is never backdated into an earlier one.
    """
    if audience not in AUDIENCES:
        raise ApiProblem(
            422, "invalid_audience", "A tracking audience is one of " + ", ".join(AUDIENCES) + "."
        )
    today = _day(as_of, "as_of") if as_of else _now()[:10]
    with db.connection() as connection:
        _blueprint_or_404(connection, blueprint_id)
        if audience == "pilot":
            headline, found = _pilot(connection, blueprint_id, today)
        elif audience == "product_transfer":
            headline, found = _product(connection, blueprint_id, today)
        else:
            headline, found = _career(connection, blueprint_id, today)
    ordered = []
    for key, label in SLOT_LABELS[audience]:
        match = next((slot for slot in found if slot["key"] == key), None)
        ordered.append(match or _unobserved(key, label, "No record was found for this field."))
    return {
        "blueprint_id": blueprint_id,
        "audience": audience,
        "as_of": today,
        "headline": headline,
        "slots": ordered,
        "counts": _counts(ordered),
        "claim_classes": list(CLAIM_CLASSES),
        "attribution": ATTRIBUTION if audience == "interview" else _NO_ATTRIBUTION,
        "preserved": ["declined", "no_response", "unobserved"],
    }


def record_answer(db, blueprint_id: str, payload: dict) -> dict:
    """A decline or a silence, appended to the chain that was waiting.

    The existing append-only state machine decides whether the move is legal; a
    named decision maker is required here, so a silence is never recorded against
    an unnamed person. Nothing about a job outcome is written or inferred.
    """
    audience = payload["audience"]
    answer = payload["answer"]
    track = "career" if audience == "interview" else "buyer"
    engagement_id = str(payload.get("engagement_id") or "")
    decision_maker = " ".join(str(payload.get("decision_maker") or "").split())
    if not decision_maker or decision_maker.lower() in {"unknown", "tbd", "n/a", "none", "-"}:
        raise ApiProblem(
            422,
            "decision_maker_required",
            "Name the decision maker who could have answered; a silence against nobody is not a record.",
        )
    observed_on = _day(payload.get("observed_on"), "observed_on")
    with db.connection() as connection:
        _blueprint_or_404(connection, blueprint_id)
        root = connection.execute(
            "SELECT track, synthetic FROM commercial_artifacts WHERE id=? AND blueprint_id=? AND seq=1",
            (engagement_id, blueprint_id),
        ).fetchone()
        if root is None:
            raise ApiProblem(404, "not_found", "That engagement is not in this notebook.")
        if root["track"] != track:
            raise ApiProblem(
                422, "wrong_track", f"A {audience} answer belongs to a {track} engagement."
            )
        scope = " ".join(str(payload.get("scope") or "").split())
    record = engagements.record_artifact(
        db,
        blueprint_id,
        {
            "engagement_id": engagement_id,
            "kind": answer,
            "scope": f"{scope} · decision maker: {decision_maker}",
            "evidence_label": answer.replace("_", " "),
            # F-10: the record keeps the day the answer was observed; created_at
            # still records when the operator entered it.
            "observed_on": observed_on,
            "created_by": payload.get("recorded_by"),
            # W9-R2: the answer continues the chain, so it carries the chain's own flag.
            "synthetic": bool(root["synthetic"]),
        },
    )
    return {"record": record, "tracking": tracking(db, blueprint_id, audience)}


@router.get("/blueprints/{blueprint_id}/artifact-tracking")
def get_tracking(
    blueprint_id: str, request: Request, audience: str = "pilot", as_of: str | None = None
) -> dict:
    return tracking(_db(request), blueprint_id, audience, as_of)


@router.post("/blueprints/{blueprint_id}/artifact-tracking/answers", status_code=201)
def post_answer(blueprint_id: str, payload: AnswerIn, request: Request) -> dict:
    return record_answer(_db(request), blueprint_id, payload.model_dump())


__all__ = ["AUDIENCES", "AnswerIn", "router", "record_answer", "tracking"]