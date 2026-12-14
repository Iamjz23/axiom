"""Field scaffolding (W3d, D-24 / D-47 / D-70): the records of the human-gated sessions.

The handbook's M2.1, M2.4, M7.2, M7.3, M8.1 and M8.2 close only when a person does
something in a room: an operator is interviewed, a learner explains a decision
unaided, an operator decides whether to run a trial, a buyer pays or does not. The
app cannot do those things. What it can do is RECORD them faithfully, and refuse to
invent them:

* **who and when**: every session names its participant (an enrolment) and its
  recorder, with the time it happened;
* **consent is a precondition**: a session is recorded only for a participant whose
  consent is recorded as granted and who has not withdrawn. A refusal is itself
  recorded (an enrolment with consent `declined`) because it belongs in the
  denominator;
* **the cohort is defined first**: eligibility, the observation window, the grader
  and the criteria are fixed in an immutable cohort record before anyone is enrolled;
* **denominators keep everyone**: first-day passes are reported over everyone
  enrolled AND over everyone assessed; retention over everyone due, including the
  people who did not return; a person who withdrew, did not come, or is overdue and
  unrecorded stays counted, and the overdue are shown as open, never as a pass;
* **outcomes are observed, not computed**: a pass is read from the protocol
  assessment a human marked, a payment from a buyer receipt, a process result from an
  operator measurement, a hiring assessment from the hiring reviewer's feedback. With
  none of those the result is "not graded"; nothing here fills one in;
* **append-only**: nothing is edited. A correction is a new row that names the one
  it supersedes.

It reuses PROOF-1 records instead of copying them: learners keep their
`learning_records` (the learning state machine is still driven by its own routes),
evidence is a link to `sources`, `commercial_artifacts`, `trial_measurements` and
`protocol_assessments`.
"""

from __future__ import annotations

import json
import re
import sqlite3
from datetime import date, timedelta
from typing import Literal

from fastapi import APIRouter, Request
from pydantic import Field

from .errors import ApiProblem
from .practice_eligibility import require_non_practice
from .assessments import PRACTICE_RUBRICS
from .transfer_qualification import qualification
from .identity import normalize_identity, same_person
from .proof import (
    _blueprint_or_404,
    _instant,
    _text,
    independently_accepted,
    standing_reviews,
    trial_gate,
)
from .schemas import StrictModel
from .store import _new, _now

router = APIRouter(prefix="/api")

COHORT_KINDS = ("interview", "learning", "field_use", "destination", "usability")
ROLES = (
    "operator",
    "lead",
    "learner",
    "practitioner",
    "buyer",
    "hiring_reviewer",
    "usability_participant",
    "other",
)
CONSENTS = ("granted", "declined", "not_recorded")
ELIGIBILITIES = ("eligible", "ineligible", "unknown")
ARMS = ("current_tool_first", "v4_first")
EVENT_KINDS = ("withdrew", "no_show", "did_not_return", "unreachable")
CASE_KINDS = ("last_ordinary_release", "last_hold", "contrary_example")
CASE_BASES = ("observed_case", "reported_practice")
ACCOUNT_ROLES = ("worker", "acceptor")
CHANGE_KINDS = ("hint", "retry", "teaching", "model_change", "none")
DECISIONS = ("bounded_trial", "declined", "no_access")
DESTINATIONS = {
    "pilot": ("paid", "declined", "refunded", "no_response", "missing"),
    "product_transfer": ("measured", "declined", "no_response", "missing"),
    "interview": ("assessed", "declined", "no_response", "missing"),
}
SUPPORT_FOR = {
    "paid": "buyer_receipt",
    "refunded": "buyer_receipt",
    "measured": "operator_measurement",
    "assessed": "hiring_review",
}
SPEAKER_FOR = {"pilot": "buyer", "product_transfer": "operator", "interview": "hiring_reviewer"}
USABILITY_ROLES = ("domain_operator", "unfamiliar_learner", "buying_reviewer", "hiring_reviewer")
TASK_KEYS = (
    "find_bottleneck",
    "identify_private_claim",
    "fork_and_stress",
    "explain_hold",
    "produce_artifact",
)
TASK_RESULTS = ("completed", "assisted", "abandoned", "not_attempted")
RUBRIC_ELEMENTS = (
    "payer_or_output",
    "accountable_handoff",
    "binding_constraint",
    "alternative_tradeoff",
    "reversing_observation",
)
PASS_THRESHOLD = 4

SESSION_TABLES = (
    "field_interviews",
    "field_first_day",
    "field_transfer_attempts",
    "field_use_decisions",
    "field_destination_proofs",
    "field_usability_sessions",
    "field_interview_accounts",
    "field_usability_reviews",
)

CLAIM_LIMITS = (
    "One favourable case documents an example; it does not show a typical result.",
    "A claim about typical speed, skill transfer, commercial return or employment needs repeated "
    "observations with the attrition shown here: refusals, non-returns and overdue records stay counted.",
    "Cohorts are reported separately; their definitions differ, so their rates are not pooled.",
    "Rehearsal (synthetic) participants are listed but never counted toward a claim.",
)

_REFUSALS = (
    ("append-only", 409, "append_only"),
    ("does not belong in this kind of cohort", 422, "wrong_role"),
    ("pairs a worker account", 422, "accounts_not_comparable"),
    ("not the participant who made it", 422, "reviewer_is_participant"),
    ("different case from the first day", 422, "invalid_transfer"),
    ("no record substitutes", 422, "substitution_refused"),
    ("supersede", 409, "supersede_required"),
)


# ------------------------------------------------------------------- inputs
class CohortIn(StrictModel):
    kind: Literal["interview", "learning", "field_use", "destination", "usability"]
    name: str = Field(min_length=1, max_length=200)
    eligibility_rule: str = Field(min_length=1, max_length=1000)
    definition: str = Field(min_length=1, max_length=1000)
    observation_window: str = Field(min_length=1, max_length=400)
    declared_delay_days: int | None = Field(default=None, ge=1, le=365)
    grader: str = Field(min_length=1, max_length=200)
    criteria: str = Field(min_length=1, max_length=1000)
    comparison_plan: str | None = Field(default=None, max_length=1000)
    counterbalanced: bool = False
    declared_by: str = Field(min_length=1, max_length=120)


class EnrolmentIn(StrictModel):
    cohort_id: str = Field(min_length=1, max_length=64)
    role: Literal[
        "operator",
        "lead",
        "learner",
        "practitioner",
        "buyer",
        "hiring_reviewer",
        "usability_participant",
        "other",
    ]
    participant_label: str = Field(min_length=1, max_length=120)
    participant_ref: str | None = Field(default=None, max_length=120)
    consent: Literal["granted", "declined", "not_recorded"]
    consent_scope: str | None = Field(default=None, max_length=1000)
    consent_at: str | None = Field(default=None, max_length=40)
    eligibility: Literal["eligible", "ineligible", "unknown"]
    eligibility_reason: str | None = Field(default=None, max_length=500)
    assignment_arm: Literal["current_tool_first", "v4_first"] | None = None
    synthetic: bool = False
    case_key: str | None = Field(default=None, max_length=120)
    recorded_by: str = Field(min_length=1, max_length=120)


class EnrolmentEventIn(StrictModel):
    kind: Literal["withdrew", "no_show", "did_not_return", "unreachable"]
    note: str = Field(min_length=1, max_length=500)
    recorded_by: str = Field(min_length=1, max_length=120)


class InterviewCaseIn(StrictModel):
    kind: Literal["last_ordinary_release", "last_hold", "contrary_example"]
    basis: Literal["observed_case", "reported_practice"]
    case_ref: str = Field(min_length=1, max_length=200)
    practice_statement: str | None = Field(default=None, max_length=1000)
    artifact_source_id: str | None = Field(default=None, max_length=64)
    artifact_label: str | None = Field(default=None, max_length=300)
    artifact_date: str | None = Field(default=None, max_length=40)
    artifact_location: str | None = Field(default=None, max_length=300)
    artifact_shareable: bool | None = None
    decision_owner: str | None = Field(default=None, max_length=200)
    override_owner: str | None = Field(default=None, max_length=200)
    terminal_disposition: str | None = Field(default=None, max_length=300)


class InterviewIn(StrictModel):
    enrolment_id: str = Field(min_length=1, max_length=64)
    interviewed_at: str = Field(min_length=10, max_length=40)
    period_start: str = Field(min_length=10, max_length=40)
    period_end: str = Field(min_length=10, max_length=40)
    started_clock: str | None = Field(default=None, max_length=5)
    ended_clock: str | None = Field(default=None, max_length=5)
    costly_time: str = Field(min_length=1, max_length=500)
    stop_errors: str = Field(min_length=1, max_length=500)
    friction_statement: str | None = Field(default=None, max_length=1000)
    friction_permitted_by: str | None = Field(default=None, max_length=200)
    cases: list[InterviewCaseIn] = Field(default_factory=list, max_length=12)
    supersedes_id: str | None = Field(default=None, max_length=64)
    correction_reason: str | None = Field(default=None, max_length=500)
    recorded_by: str = Field(min_length=1, max_length=120)


class AccountIn(StrictModel):
    enrolment_id: str = Field(min_length=1, max_length=64)
    exception_ref: str = Field(min_length=1, max_length=200)
    account_role: Literal["worker", "acceptor"]
    account: str = Field(min_length=1, max_length=2000)
    evidence_source_id: str | None = Field(default=None, max_length=64)
    evidence_date: str = Field(min_length=10, max_length=40)
    recorded_by: str = Field(min_length=1, max_length=120)


class DisagreementIn(StrictModel):
    worker_account_id: str = Field(min_length=1, max_length=64)
    acceptor_account_id: str = Field(min_length=1, max_length=64)
    fields: list[str] = Field(min_length=1, max_length=20)
    evidence_date: str = Field(min_length=10, max_length=40)
    next_observation: str = Field(min_length=1, max_length=1000)
    scoped_unknown: str = Field(min_length=1, max_length=1000)
    recorded_by: str = Field(min_length=1, max_length=120)


class FirstDayIn(StrictModel):
    enrolment_id: str = Field(min_length=1, max_length=64)
    case_key: str = Field(min_length=1, max_length=120)
    started_at: str = Field(min_length=10, max_length=40)
    whole_session_minutes: int | None = Field(default=None, ge=0, le=100000)
    explanation_minutes: int | None = Field(default=None, ge=0, le=100000)
    started_clock: str | None = Field(default=None, max_length=5)
    ended_clock: str | None = Field(default=None, max_length=5)
    learner_confidence: int | None = Field(default=None, ge=0, le=100)
    pretest_assessment_id: str | None = Field(default=None, max_length=64)
    protocol_assessment_id: str | None = Field(default=None, max_length=64)
    frozen_run_id: str | None = Field(default=None, max_length=64)
    practitioner_exception: bool
    help_used: list[str] = Field(default_factory=list, max_length=20)
    omissions: str = Field(min_length=1, max_length=1000)
    supersedes_id: str | None = Field(default=None, max_length=64)
    correction_reason: str | None = Field(default=None, max_length=500)
    recorded_by: str = Field(min_length=1, max_length=120)


class TransferIn(StrictModel):
    enrolment_id: str = Field(min_length=1, max_length=64)
    first_day_id: str = Field(min_length=1, max_length=64)
    transfer_case_key: str = Field(min_length=1, max_length=120)
    attempted_at: str = Field(min_length=10, max_length=40)
    started_clock: str | None = Field(default=None, max_length=5)
    ended_clock: str | None = Field(default=None, max_length=5)
    key_shown: bool
    hints_used: str | None = Field(default=None, max_length=500)
    changed_surface: str = Field(min_length=1, max_length=300)
    changed_resource: str = Field(min_length=1, max_length=300)
    changed_authority: str = Field(min_length=1, max_length=300)
    latency_minutes: int = Field(ge=0, le=100000)
    reasoning: str = Field(min_length=1, max_length=2000)
    justified_hold: Literal["yes", "no", "not_applicable"]
    protocol_assessment_id: str | None = Field(default=None, max_length=64)
    supersedes_id: str | None = Field(default=None, max_length=64)
    correction_reason: str | None = Field(default=None, max_length=500)
    recorded_by: str = Field(min_length=1, max_length=120)


class TransferChangeIn(StrictModel):
    change_kind: Literal["hint", "retry", "teaching", "model_change", "none"]
    what_changed: str = Field(min_length=1, max_length=1000)
    recorded_by: str = Field(min_length=1, max_length=120)


class UseDecisionIn(StrictModel):
    enrolment_id: str = Field(min_length=1, max_length=64)
    decided_on: str = Field(min_length=10, max_length=40)
    started_clock: str | None = Field(default=None, max_length=5)
    ended_clock: str | None = Field(default=None, max_length=5)
    decision: Literal["bounded_trial", "declined", "no_access"]
    decision_ref: str = Field(min_length=1, max_length=300)
    model_corrections: str = Field(min_length=1, max_length=2000)
    trial_id: str | None = Field(default=None, max_length=64)
    refusal_reason: str | None = Field(default=None, max_length=1000)
    missing_observation: str = Field(min_length=1, max_length=1000)
    missing_observation_reason: str = Field(min_length=1, max_length=1000)
    evidence_held_at: str = Field(min_length=1, max_length=300)
    supersedes_id: str | None = Field(default=None, max_length=64)
    correction_reason: str | None = Field(default=None, max_length=500)
    recorded_by: str = Field(min_length=1, max_length=120)


class DestinationProofIn(StrictModel):
    enrolment_id: str = Field(min_length=1, max_length=64)
    destination: Literal["pilot", "product_transfer", "interview"]
    outcome: Literal["paid", "declined", "refunded", "no_response", "missing", "measured", "assessed"]
    commercial_artifact_id: str | None = Field(default=None, max_length=64)
    trial_measurement_id: str | None = Field(default=None, max_length=64)
    observed_on: str = Field(min_length=10, max_length=40)
    started_clock: str | None = Field(default=None, max_length=5)
    ended_clock: str | None = Field(default=None, max_length=5)
    note: str | None = Field(default=None, max_length=1000)
    approved_scope: str | None = Field(default=None, max_length=500)
    retention_basis: str | None = Field(default=None, max_length=500)
    archive_location: str | None = Field(default=None, max_length=300)
    supersedes_id: str | None = Field(default=None, max_length=64)
    correction_reason: str | None = Field(default=None, max_length=500)
    recorded_by: str = Field(min_length=1, max_length=120)


class UsabilityTaskIn(StrictModel):
    task_key: Literal[
        "find_bottleneck", "identify_private_claim", "fork_and_stress", "explain_hold", "produce_artifact"
    ]
    result: Literal["completed", "assisted", "abandoned", "not_attempted"]
    started_at: str | None = Field(default=None, max_length=40)
    ended_at: str | None = Field(default=None, max_length=40)
    interventions: int = Field(default=0, ge=0, le=1000)
    intervention_note: str | None = Field(default=None, max_length=1000)
    first_wrong_turn: str | None = Field(default=None, max_length=1000)
    errors: str | None = Field(default=None, max_length=1000)
    participant_words: str | None = Field(default=None, max_length=2000)


class UsabilityIn(StrictModel):
    enrolment_id: str = Field(min_length=1, max_length=64)
    participant_role: Literal["domain_operator", "unfamiliar_learner", "buying_reviewer", "hiring_reviewer"]
    facilitator: str = Field(min_length=1, max_length=120)
    prior_familiarity: str = Field(min_length=1, max_length=500)
    device: str = Field(min_length=1, max_length=200)
    accommodations: str = Field(min_length=1, max_length=500)
    app_version: str = Field(min_length=1, max_length=80)
    data_basis: Literal["seeded", "field"]
    started_at: str = Field(min_length=10, max_length=40)
    ended_at: str | None = Field(default=None, max_length=40)
    started_clock: str | None = Field(default=None, max_length=5)
    ended_clock: str | None = Field(default=None, max_length=5)
    artifact_ref: str | None = Field(default=None, max_length=300)
    active_minutes: int | None = Field(default=None, ge=0, le=100000)
    started_unaided: bool
    outcome: Literal["completed", "assisted", "abandoned"]
    tasks: list[UsabilityTaskIn] = Field(default_factory=list, max_length=5)
    supersedes_id: str | None = Field(default=None, max_length=64)
    correction_reason: str | None = Field(default=None, max_length=500)
    recorded_by: str = Field(min_length=1, max_length=120)


class UsabilityReviewIn(StrictModel):
    enrolment_id: str = Field(min_length=1, max_length=64)
    blind_to_method: bool
    decision_would_make: str = Field(min_length=1, max_length=1000)
    fact_to_verify_first: str = Field(min_length=1, max_length=1000)
    recorded_by: str = Field(min_length=1, max_length=120)


# ------------------------------------------------------------------ helpers
def _db(request: Request):
    return request.app.state.database


def _refusal(error: sqlite3.IntegrityError) -> ApiProblem:
    message = str(error)
    for needle, status, code in _REFUSALS:
        if needle in message:
            return ApiProblem(status, code, f"The record was refused: {message}")
    if "UNIQUE" in message:
        return ApiProblem(409, "exists", "That record already exists (or was already superseded).")
    if "FOREIGN KEY" in message:
        return ApiProblem(422, "invalid_reference", "A linked record is not in this notebook.")
    return ApiProblem(422, "invalid_record", f"The record was refused: {message}")


def _day(value, field: str) -> str:
    return _instant(value, field)[:10]


_CLOCK = re.compile(r"(?:[01]\d|2[0-3]):[0-5]\d")
_TASK_OFFSET = re.compile(r"\d{1,3}:[0-5]\d")


def _clock_times(payload: dict) -> tuple[str | None, str | None]:
    """The clock time (HH:MM, 24 hour, on the record's own date) a session began and ended.

    Both or neither: a start with no end, or an end with no start, is half a fact. The end is
    not before the start, so a session across midnight is two records. A record with neither
    stays a date-only record, exactly as every record written before schema 38 reads.
    """
    start = str(payload.get("started_clock") or "").strip() or None
    end = str(payload.get("ended_clock") or "").strip() or None
    for value, name in ((start, "started_clock"), (end, "ended_clock")):
        if value is not None and not _CLOCK.fullmatch(value):
            raise ApiProblem(422, "invalid_time", f"{name} is a clock time as HH:MM (24 hour).")
    if (start is None) != (end is None):
        raise ApiProblem(422, "invalid_period", "Give both the clock start and the clock end, or neither.")
    if start is not None and end < start:
        raise ApiProblem(422, "invalid_period", "The session ends before it starts.")
    return start, end


def _task_time(value, field: str) -> str | None:
    """A task start or end: mm:ss into the session, or an ISO timestamp. Anything else is refused."""
    text = str(value or "").strip()
    if not text:
        return None
    if _TASK_OFFSET.fullmatch(text):
        return text
    return _instant(text, field)


def _counted(recorded_on: str | None, as_of: str) -> bool:
    """Whether a record belongs to a report dated `as_of`: its own date is on or before it.

    An as_of report is the state of the records on that date, so a record entered (or an
    attempt dated) after it contributes to nothing.
    """
    return bool(recorded_on) and str(recorded_on)[:10] <= as_of


def _optional(value, field: str, limit: int) -> str | None:
    return _text(value, field, limit, required=False)


def _correction(connection, table: str, blueprint_id: str, payload: dict) -> tuple[str | None, str | None]:
    """A correction names the row it supersedes and says why; nothing is edited."""
    supersedes = payload.get("supersedes_id") or None
    reason = _optional(payload.get("correction_reason"), "correction_reason", 500)
    if supersedes and not reason:
        raise ApiProblem(422, "correction_reason_required", "A correction states why it replaces the earlier record.")
    if reason and not supersedes:
        raise ApiProblem(422, "invalid_record", "A correction reason belongs to a record that supersedes another.")
    if supersedes and connection.execute(
        f"SELECT 1 FROM {table} WHERE id=? AND blueprint_id=?", (supersedes, blueprint_id)
    ).fetchone() is None:
        raise ApiProblem(422, "invalid_reference", "The record to supersede is not in this notebook.")
    return supersedes, reason


def _require_supersede(connection, table: str, where: str, params: tuple, supersedes: str | None) -> None:
    """A second record of the same thing names the one it replaces (nothing is edited)."""
    if supersedes:
        return
    found = connection.execute(
        f"SELECT id FROM {table} t WHERE {where} AND NOT EXISTS (SELECT 1 FROM {table} n WHERE n.supersedes_id = t.id)",
        params,
    ).fetchone()
    if found is not None:
        raise ApiProblem(
            409,
            "supersede_required",
            "A record of this already exists; a correction names the record it supersedes and says why.",
            {"current_id": found["id"]},
        )


def _enrolment(connection, blueprint_id: str, enrolment_id: str):
    row = connection.execute(
        "SELECT * FROM field_enrolments WHERE id=? AND blueprint_id=?", (enrolment_id, blueprint_id)
    ).fetchone()
    if row is None:
        raise ApiProblem(422, "invalid_reference", "That participant is not enrolled in this notebook.")
    return row


def _gate(connection, blueprint_id: str, enrolment_id: str, roles: tuple[str, ...] | None = None):
    """The participant of a session: enrolled, consenting, and not withdrawn."""
    row = _enrolment(connection, blueprint_id, enrolment_id)
    if row["consent"] != "granted":
        raise ApiProblem(
            409,
            "consent_required",
            "A session is recorded only for a participant whose consent is recorded as granted "
            f"(this one is {row['consent'].replace('_', ' ')}). Their refusal stays counted in the "
            "cohort; no session is recorded for them.",
            {"enrolment_id": enrolment_id, "consent": row["consent"]},
        )
    if connection.execute(
        "SELECT 1 FROM field_enrolment_events WHERE enrolment_id=? AND kind='withdrew'", (enrolment_id,)
    ).fetchone():
        raise ApiProblem(
            409,
            "participant_withdrew",
            "This participant withdrew; nothing further is recorded for them (what was recorded stays).",
        )
    if roles is not None and row["role"] not in roles:
        raise ApiProblem(
            422,
            "wrong_role",
            f"A {row['role'].replace('_', ' ')} cannot be recorded here; this record is for "
            + " or ".join(role.replace("_", " ") for role in roles)
            + ".",
        )
    return row


def _cohort(connection, blueprint_id: str, cohort_id: str):
    row = connection.execute(
        "SELECT * FROM field_cohorts WHERE id=? AND blueprint_id=?", (cohort_id, blueprint_id)
    ).fetchone()
    if row is None:
        raise ApiProblem(422, "invalid_reference", "That cohort is not in this notebook.")
    return row


def _source_pin(connection, blueprint_id: str, source_id: str | None) -> tuple[str | None, int | None]:
    if not source_id:
        return None, None
    row = connection.execute(
        "SELECT id, version FROM sources WHERE id=? AND blueprint_id=?", (source_id, blueprint_id)
    ).fetchone()
    if row is None:
        raise ApiProblem(422, "invalid_reference", "That source is not in this notebook.")
    return row["id"], int(row["version"])


def _current_ids(connection, table: str, blueprint_id: str, as_of: str | None = None) -> set[str]:
    """Only an entry both recorded and effective by the cutoff can replace a prior row."""
    event_column = {
        "field_first_day": "started_at",
        "field_transfer_attempts": "attempted_at",
        "field_interviews": "interviewed_at",
        "field_use_decisions": "decided_on",
        "field_destination_proofs": "observed_on",
        "field_usability_sessions": "started_at",
    }[table]
    cutoff = as_of or "9999-12-31"
    # Trace *all* ancestors: a middle correction may have a later event date than its successor.
    rows = connection.execute(
        f"""WITH RECURSIVE visible AS (
                SELECT id, supersedes_id FROM {table}
                WHERE blueprint_id=? AND substr(recorded_at,1,10)<=? AND substr({event_column},1,10)<=?
            ), replaced(id) AS (
                SELECT supersedes_id FROM visible WHERE supersedes_id IS NOT NULL
                UNION
                SELECT t.supersedes_id FROM {table} t JOIN replaced r ON t.id=r.id
                WHERE t.supersedes_id IS NOT NULL
            )
            SELECT id FROM visible EXCEPT SELECT id FROM replaced""",
        (blueprint_id, cutoff, cutoff),
    ).fetchall()
    return {row["id"] for row in rows}


# ------------------------------------------------------- the protocol standing
def _grade_owners(connection, blueprint_id: str, first_ids: set[str], transfer_ids: set[str]) -> dict:
    """One protocol session + case is one assessment, including its amendments.

    Resolve ownership once for the snapshot. In older notebooks a grade may already
    have conflicting links. Neither person gets credit until the link is corrected.
    """
    owners: dict[tuple[str, str], set[str]] = {}
    for table, ids in (("field_first_day", first_ids), ("field_transfer_attempts", transfer_ids)):
        if not ids:
            continue
        for link in connection.execute(
            f"""SELECT t.id, t.enrolment_id, a.session_id, a.case_key FROM {table} t
                JOIN protocol_assessments a ON a.id=t.protocol_assessment_id
                WHERE t.blueprint_id=?""", (blueprint_id,),
        ):
            if link["id"] in ids:
                owners.setdefault((link["session_id"], link["case_key"]), set()).add(link["enrolment_id"])
    return owners


def assessment_standing(
    connection, protocol_assessment_id: str | None, *, as_of: str | None = None, owners: dict | None = None,
) -> dict | None:
    """What the human marked, re-read from the rubric: the app never takes a pass on trust.

    A pass is at least four of the five rubric elements unaided with the binding
    constraint among them (the handbook's 4/5 rule). The count is recomputed here from the
    marks of the (latest, amendment-aware) protocol assessment; a stored `passed` flag that
    disagrees is reported, not believed.
    """
    if not protocol_assessment_id:
        return None
    row = connection.execute(
        "SELECT * FROM protocol_assessments WHERE id=?", (protocol_assessment_id,)
    ).fetchone()
    if row is None or (owners and len(owners.get((row["session_id"], row["case_key"]), ())) > 1):
        return None
    # An amendment is evidence only from the later of observation and entry.
    visible = None
    while row is not None:
        if as_of is None or (_counted(row["observed_at"], as_of) and _counted(row["recorded_at"], as_of)):
            visible = row
        row = connection.execute(
            "SELECT * FROM protocol_assessments WHERE supersedes_id=?", (row["id"],)
        ).fetchone()
    if visible is None:
        return None
    row = visible
    followed = row["id"] != protocol_assessment_id
    record = json.loads(row["record_json"] or "{}")
    marks = record.get("marks") if isinstance(record, dict) else None
    unaided = {
        mark.get("element")
        for mark in (marks if isinstance(marks, list) else [])
        if isinstance(mark, dict) and mark.get("unaided") is True and mark.get("element") in RUBRIC_ELEMENTS
    }
    binding = "binding_constraint" in unaided
    passed = len(unaided) >= PASS_THRESHOLD and binding
    return {
        "assessment_id": row["id"],
        "linked_assessment_id": protocol_assessment_id,
        "amended": followed,
        "case_key": row["case_key"],
        "reviewer_role": row["reviewer_role"],
        "observed_at": row["observed_at"],
        "unaided_count": len(unaided),
        "binding_constraint_correct": binding,
        "passed": passed,
        "stored_flag_agrees": record.get("passed") is passed if isinstance(record, dict) else False,
    }


# ----------------------------------------------------------------- cohorts
def _cohort_view(row) -> dict:
    return {
        "id": row["id"],
        "blueprint_id": row["blueprint_id"],
        "kind": row["kind"],
        "name": row["name"],
        "eligibility_rule": row["eligibility_rule"],
        "definition": row["definition"],
        "observation_window": row["observation_window"],
        "declared_delay_days": row["declared_delay_days"],
        "grader": row["grader"],
        "criteria": row["criteria"],
        "comparison_plan": row["comparison_plan"],
        "counterbalanced": bool(row["counterbalanced"]),
        "declared_by": row["declared_by"],
        "created_at": row["created_at"],
    }


def create_cohort(db, blueprint_id: str, payload: dict) -> dict:
    """Fix who counts, when it is observed, who grades and by what criteria, before any outcome."""
    kind = payload.get("kind")
    if kind not in COHORT_KINDS:
        raise ApiProblem(422, "invalid_cohort", "A cohort is one of " + ", ".join(COHORT_KINDS) + ".")
    delay = payload.get("declared_delay_days")
    if kind == "learning" and delay is None:
        raise ApiProblem(
            422, "delay_required", "A learning cohort declares its return delay in days before anyone is enrolled."
        )
    if kind != "learning" and delay is not None:
        raise ApiProblem(422, "invalid_cohort", "Only a learning cohort declares a return delay.")
    if payload.get("counterbalanced") and not _optional(payload.get("comparison_plan"), "comparison_plan", 1000):
        raise ApiProblem(
            422, "comparison_plan_required", "A counterbalanced cohort states its comparison plan up front."
        )
    cohort_id = _new("fco")
    with db.write() as connection:
        _blueprint_or_404(connection, blueprint_id)
        require_non_practice(connection, blueprint_id)
        try:
            connection.execute(
                """INSERT INTO field_cohorts(
                     id, blueprint_id, kind, name, eligibility_rule, definition, observation_window,
                     declared_delay_days, grader, criteria, comparison_plan, counterbalanced,
                     declared_by)
                   VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)""",
                (
                    cohort_id,
                    blueprint_id,
                    kind,
                    _text(payload.get("name"), "name", 200),
                    _text(payload.get("eligibility_rule"), "eligibility_rule", 1000),
                    _text(payload.get("definition"), "definition", 1000),
                    _text(payload.get("observation_window"), "observation_window", 400),
                    delay,
                    _text(payload.get("grader"), "grader", 200),
                    _text(payload.get("criteria"), "criteria", 1000),
                    _optional(payload.get("comparison_plan"), "comparison_plan", 1000),
                    1 if payload.get("counterbalanced") else 0,
                    _text(payload.get("declared_by"), "declared_by", 120),
                ),
            )
        except sqlite3.IntegrityError as error:
            raise _refusal(error) from error
        return _cohort_view(
            connection.execute("SELECT * FROM field_cohorts WHERE id=?", (cohort_id,)).fetchone()
        )


# --------------------------------------------------------------- enrolments
def _enrolment_view(connection, row) -> dict:
    events = connection.execute(
        "SELECT * FROM field_enrolment_events WHERE enrolment_id=? ORDER BY rowid", (row["id"],)
    ).fetchall()
    return {
        "id": row["id"],
        "blueprint_id": row["blueprint_id"],
        "cohort_id": row["cohort_id"],
        "role": row["role"],
        "participant_label": row["participant_label"],
        "consent": row["consent"],
        "consent_scope": row["consent_scope"],
        "consent_at": row["consent_at"],
        "eligibility": row["eligibility"],
        "eligibility_reason": row["eligibility_reason"],
        "assignment_arm": row["assignment_arm"],
        "synthetic": bool(row["synthetic"]),
        "learning_id": row["learning_id"],
        "recorded_by": row["recorded_by"],
        "enrolled_at": row["enrolled_at"],
        "events": [
            {
                "id": event["id"],
                "kind": event["kind"],
                "note": event["note"],
                "recorded_by": event["recorded_by"],
                "recorded_at": event["recorded_at"],
            }
            for event in events
        ],
    }


def create_enrolment(db, blueprint_id: str, payload: dict) -> dict:
    """Enrol (or record the refusal of) one person. Everyone approached is a row."""
    role = payload.get("role")
    consent = payload.get("consent")
    eligibility = payload.get("eligibility")
    if role not in ROLES:
        raise ApiProblem(422, "invalid_enrolment", "A role is one of " + ", ".join(ROLES) + ".")
    if consent not in CONSENTS:
        raise ApiProblem(422, "invalid_enrolment", "Consent is one of " + ", ".join(CONSENTS) + ".")
    if eligibility not in ELIGIBILITIES:
        raise ApiProblem(422, "invalid_enrolment", "Eligibility is one of " + ", ".join(ELIGIBILITIES) + ".")
    label = _text(payload.get("participant_label"), "participant_label", 120)
    ref = _optional(payload.get("participant_ref"), "participant_ref", 120)
    key = normalize_identity(ref or label)
    scope = _optional(payload.get("consent_scope"), "consent_scope", 1000)
    consent_at = None
    if consent == "granted":
        if not scope:
            raise ApiProblem(
                422,
                "consent_scope_required",
                "Say what is recorded and why before consent is recorded as granted.",
            )
        consent_at = _instant(payload.get("consent_at") or _now(), "consent_at")
    reason = _optional(payload.get("eligibility_reason"), "eligibility_reason", 500)
    if eligibility != "eligible" and not reason:
        raise ApiProblem(422, "eligibility_reason_required", "Say why this person is ineligible or unknown.")
    arm = payload.get("assignment_arm")
    if arm is not None and arm not in ARMS:
        raise ApiProblem(422, "invalid_enrolment", "An assignment arm is one of " + ", ".join(ARMS) + ".")
    case_key = _optional(payload.get("case_key"), "case_key", 120)
    enrolment_id = _new("fen")
    with db.write() as connection:
        _blueprint_or_404(connection, blueprint_id)
        require_non_practice(connection, blueprint_id)
        cohort = _cohort(connection, blueprint_id, str(payload.get("cohort_id") or ""))
        if cohort["counterbalanced"] and consent == "granted" and eligibility != "ineligible" and arm is None:
            raise ApiProblem(
                422,
                "assignment_arm_required",
                "This cohort is counterbalanced: record which order the participant was assigned.",
            )
        if arm is not None and not cohort["counterbalanced"]:
            raise ApiProblem(422, "invalid_enrolment", "This cohort is not counterbalanced; it has no assignment arm.")
        if connection.execute(
            "SELECT 1 FROM field_enrolments WHERE cohort_id=? AND participant_key=?", (cohort["id"], key)
        ).fetchone():
            raise ApiProblem(
                409,
                "already_enrolled",
                "That person is already in this cohort; a refusal or a no-show is recorded once, "
                "not by enrolling again.",
            )
        learning_id = None
        if role == "learner" and case_key:
            # The learner's progress lives in the PROOF-1 learning record; this row links it.
            learning_id = _new("lrn")
            connection.execute(
                """INSERT INTO learning_records(id,blueprint_id,learner,learner_ref,case_key,created_at)
                   VALUES(?,?,?,?,?,?)""",
                (learning_id, blueprint_id, label, ref, case_key, _now()),
            )
            connection.execute(
                """INSERT INTO learning_events(id,blueprint_id,learning_id,seq,state,recorded_at)
                   VALUES(?,?,?,?,?,?)""",
                (_new("lev"), blueprint_id, learning_id, 1, "invited", _now()),
            )
            if consent == "declined":
                connection.execute(
                    """INSERT INTO learning_events(id,blueprint_id,learning_id,seq,state,note,recorded_at)
                       VALUES(?,?,?,?,?,?,?)""",
                    (_new("lev"), blueprint_id, learning_id, 2, "declined", "declined to take part", _now()),
                )
        try:
            connection.execute(
                """INSERT INTO field_enrolments(
                     id, blueprint_id, cohort_id, role, participant_label, participant_key,
                     participant_ref, consent, consent_scope, consent_at, eligibility,
                     eligibility_reason, assignment_arm, synthetic, learning_id, recorded_by)
                   VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)""",
                (
                    enrolment_id,
                    blueprint_id,
                    cohort["id"],
                    role,
                    label,
                    key,
                    ref,
                    consent,
                    scope,
                    consent_at,
                    eligibility,
                    reason,
                    arm,
                    1 if payload.get("synthetic") else 0,
                    learning_id,
                    _text(payload.get("recorded_by"), "recorded_by", 120),
                ),
            )
        except sqlite3.IntegrityError as error:
            raise _refusal(error) from error
        return _enrolment_view(
            connection, connection.execute("SELECT * FROM field_enrolments WHERE id=?", (enrolment_id,)).fetchone()
        )


def _has_session(connection, enrolment_id: str) -> bool:
    for table in SESSION_TABLES:
        if connection.execute(f"SELECT 1 FROM {table} WHERE enrolment_id=? LIMIT 1", (enrolment_id,)).fetchone():
            return True
    return False


def record_enrolment_event(db, enrolment_id: str, payload: dict, as_of: str | None = None) -> dict:
    """A withdrawal, a no-show, a non-return or an unreachable participant. They stay counted."""
    kind = payload.get("kind")
    if kind not in EVENT_KINDS:
        raise ApiProblem(422, "invalid_event", "An event is one of " + ", ".join(EVENT_KINDS) + ".")
    note = _text(payload.get("note"), "note", 500)
    today = (as_of or _now())[:10]
    with db.write() as connection:
        row = connection.execute("SELECT * FROM field_enrolments WHERE id=?", (enrolment_id,)).fetchone()
        if row is None:
            raise ApiProblem(404, "not_found", "That enrolment does not exist.")
        if kind == "no_show" and _has_session(connection, enrolment_id):
            raise ApiProblem(409, "already_attended", "A session is recorded for this person; they did show.")
        if kind in ("did_not_return", "unreachable"):
            first = connection.execute(
                """SELECT f.* FROM field_first_day f WHERE f.enrolment_id=?
                     AND NOT EXISTS (SELECT 1 FROM field_first_day n WHERE n.supersedes_id = f.id)
                   ORDER BY f.recorded_at LIMIT 1""",
                (enrolment_id,),
            ).fetchone()
            if first is None:
                raise ApiProblem(
                    409,
                    "no_return_due",
                    "A return is due only after a first-day record with a declared delay.",
                )
            if kind == "did_not_return" and first["return_due_on"] > today:
                raise ApiProblem(
                    409,
                    "not_yet_due",
                    f"The return is due on {first['return_due_on']}; it cannot be recorded as missed before then.",
                )
        try:
            connection.execute(
                """INSERT INTO field_enrolment_events(id,blueprint_id,enrolment_id,kind,note,recorded_by)
                   VALUES(?,?,?,?,?,?)""",
                (
                    _new("fev"),
                    row["blueprint_id"],
                    enrolment_id,
                    kind,
                    note,
                    _text(payload.get("recorded_by"), "recorded_by", 120),
                ),
            )
        except sqlite3.IntegrityError as error:
            raise _refusal(error) from error
        return _enrolment_view(connection, row)


# ---------------------------------------------------------------- interviews
def _case_view(connection, row, blueprint_id: str) -> dict:
    found = connection.execute(
        "SELECT 1 FROM case_events WHERE blueprint_id=? AND case_key=? LIMIT 1", (blueprint_id, row["case_ref"])
    ).fetchone()
    observed = row["basis"] == "observed_case"
    return {
        "id": row["id"],
        "interview_id": row["interview_id"],
        "kind": row["kind"],
        "basis": row["basis"],
        "case_ref": row["case_ref"],
        "case_in_imported_events": found is not None,
        "practice_statement": row["practice_statement"],
        "artifact_source_id": row["artifact_source_id"],
        "artifact_source_version": row["artifact_source_version"],
        "artifact_label": row["artifact_label"],
        "artifact_date": row["artifact_date"],
        "artifact_location": row["artifact_location"],
        "artifact_shareable": None if row["artifact_shareable"] is None else bool(row["artifact_shareable"]),
        "decision_owner": row["decision_owner"],
        "override_owner": row["override_owner"],
        "terminal_disposition": row["terminal_disposition"],
        # A reviewer can walk from the case to its artifact, owner and disposition only
        # for an observed case; a reported practice has not been checked against a case.
        "walkable": observed,
        "status": "observed case" if observed else "reported practice (not checked against a case)",
        "recorded_at": row["recorded_at"],
    }


def _insert_case(connection, blueprint_id: str, interview_id: str, case: dict) -> str:
    kind, basis = case.get("kind"), case.get("basis")
    if kind not in CASE_KINDS or basis not in CASE_BASES:
        raise ApiProblem(
            422,
            "invalid_case",
            "A case is a last ordinary release, a last hold or a contrary example, "
            "observed or reported.",
        )
    case_ref = _text(case.get("case_ref"), "case_ref", 200)
    missing: list[str] = []
    owner = _optional(case.get("decision_owner"), "decision_owner", 200)
    disposition = _optional(case.get("terminal_disposition"), "terminal_disposition", 300)
    label = _optional(case.get("artifact_label"), "artifact_label", 300)
    artifact_date = _optional(case.get("artifact_date"), "artifact_date", 40)
    override = _optional(case.get("override_owner"), "override_owner", 200)
    statement = _optional(case.get("practice_statement"), "practice_statement", 1000)
    shareable = case.get("artifact_shareable")
    source_id, version = _source_pin(connection, blueprint_id, case.get("artifact_source_id"))
    if artifact_date:
        artifact_date = _day(artifact_date, "artifact_date")
    if basis == "observed_case":
        if not owner:
            missing.append("decision_owner")
        if not disposition:
            missing.append("terminal_disposition")
        if not artifact_date:
            missing.append("artifact_date")
        if shareable is None:
            missing.append("artifact_shareable")
        if not source_id and not label:
            missing.append("artifact_source_id or artifact_label")
    else:
        if not statement:
            missing.append("practice_statement")
        if disposition:
            raise ApiProblem(
                422,
                "invalid_case",
                "A reported practice has no terminal disposition; it has not been checked against a case.",
            )
    if kind == "last_hold" and not override:
        missing.append("override_owner")
    if missing:
        raise ApiProblem(
            422,
            "case_incomplete",
            "This case cannot be walked yet; it is missing " + ", ".join(missing) + ".",
            {"missing": missing},
        )
    case_id = _new("fic")
    try:
        connection.execute(
            """INSERT INTO field_interview_cases(
                 id, blueprint_id, interview_id, kind, basis, case_ref, practice_statement,
                 artifact_source_id, artifact_source_version, artifact_label, artifact_date,
                 artifact_location, artifact_shareable, decision_owner, override_owner,
                 terminal_disposition)
               VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)""",
            (
                case_id,
                blueprint_id,
                interview_id,
                kind,
                basis,
                case_ref,
                statement,
                source_id,
                version,
                label,
                artifact_date,
                _optional(case.get("artifact_location"), "artifact_location", 300),
                None if shareable is None else (1 if shareable else 0),
                owner,
                override,
                disposition,
            ),
        )
    except sqlite3.IntegrityError as error:
        raise _refusal(error) from error
    return case_id


def _account_view(row) -> dict:
    return {
        "id": row["id"],
        "interview_id": row["interview_id"],
        "enrolment_id": row["enrolment_id"],
        "exception_ref": row["exception_ref"],
        "account_role": row["account_role"],
        "account": row["account"],
        "evidence_source_id": row["evidence_source_id"],
        "evidence_source_version": row["evidence_source_version"],
        "evidence_date": row["evidence_date"],
        "recorded_by": row["recorded_by"],
        "recorded_at": row["recorded_at"],
    }


def _interview_view(connection, row, current: bool) -> dict:
    cases = connection.execute(
        "SELECT * FROM field_interview_cases WHERE interview_id=? ORDER BY rowid", (row["id"],)
    ).fetchall()
    accounts = connection.execute(
        "SELECT * FROM field_interview_accounts WHERE interview_id=? ORDER BY rowid", (row["id"],)
    ).fetchall()
    return {
        "id": row["id"],
        "blueprint_id": row["blueprint_id"],
        "enrolment_id": row["enrolment_id"],
        "interviewed_at": row["interviewed_at"],
        "period_start": row["period_start"],
        "period_end": row["period_end"],
        "started_clock": row["started_clock"],
        "ended_clock": row["ended_clock"],
        "costly_time": row["costly_time"],
        "stop_errors": row["stop_errors"],
        "friction_statement": row["friction_statement"],
        "friction_permitted_by": row["friction_permitted_by"],
        "supersedes_id": row["supersedes_id"],
        "correction_reason": row["correction_reason"],
        "current": current,
        "recorded_by": row["recorded_by"],
        "recorded_at": row["recorded_at"],
        "cases": [_case_view(connection, case, row["blueprint_id"]) for case in cases],
        "accounts": [_account_view(account) for account in accounts],
    }


def record_interview(db, blueprint_id: str, payload: dict) -> dict:
    interviewed_at = _instant(payload.get("interviewed_at"), "interviewed_at")
    start, end = _day(payload.get("period_start"), "period_start"), _day(payload.get("period_end"), "period_end")
    if end < start:
        raise ApiProblem(422, "invalid_period", "The period covered ends before it starts.")
    friction = _optional(payload.get("friction_statement"), "friction_statement", 1000)
    permitted = _optional(payload.get("friction_permitted_by"), "friction_permitted_by", 200)
    if friction and not permitted:
        raise ApiProblem(
            422,
            "permission_required",
            "A customer-friction statement is recorded only with the name of who permitted it.",
        )
    if permitted and not friction:
        raise ApiProblem(422, "invalid_record", "A permission names a statement; there is none.")
    clock_start, clock_end = _clock_times(payload)
    interview_id = _new("fiv")
    with db.write() as connection:
        _blueprint_or_404(connection, blueprint_id)
        _gate(connection, blueprint_id, str(payload.get("enrolment_id") or ""), ("operator", "lead", "practitioner", "other"))
        supersedes, reason = _correction(connection, "field_interviews", blueprint_id, payload)
        _require_supersede(
            connection, "field_interviews", "enrolment_id=?", (payload["enrolment_id"],), supersedes
        )
        try:
            connection.execute(
                """INSERT INTO field_interviews(
                     id, blueprint_id, enrolment_id, interviewed_at, period_start, period_end,
                     costly_time, stop_errors, friction_statement, friction_permitted_by,
                     supersedes_id, correction_reason, recorded_by, started_clock, ended_clock)
                   VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)""",
                (
                    interview_id,
                    blueprint_id,
                    payload["enrolment_id"],
                    interviewed_at,
                    start,
                    end,
                    _text(payload.get("costly_time"), "costly_time", 500),
                    _text(payload.get("stop_errors"), "stop_errors", 500),
                    friction,
                    permitted,
                    supersedes,
                    reason,
                    _text(payload.get("recorded_by"), "recorded_by", 120),
                    clock_start,
                    clock_end,
                ),
            )
        except sqlite3.IntegrityError as error:
            raise _refusal(error) from error
        for case in payload.get("cases") or []:
            _insert_case(connection, blueprint_id, interview_id, case)
        return _interview_view(
            connection, connection.execute("SELECT * FROM field_interviews WHERE id=?", (interview_id,)).fetchone(), True
        )


def add_interview_case(db, interview_id: str, payload: dict) -> dict:
    with db.write() as connection:
        row = connection.execute("SELECT * FROM field_interviews WHERE id=?", (interview_id,)).fetchone()
        if row is None:
            raise ApiProblem(404, "not_found", "That interview does not exist.")
        _insert_case(connection, row["blueprint_id"], interview_id, payload)
        return _interview_view(connection, row, True)


def record_account(db, interview_id: str, payload: dict) -> dict:
    """One person's account of one exception (M2.4). Two accounts, from two people."""
    role = payload.get("account_role")
    if role not in ACCOUNT_ROLES:
        raise ApiProblem(422, "invalid_account", "An account is the worker's or the acceptor's.")
    evidence_date = _day(payload.get("evidence_date"), "evidence_date")
    with db.write() as connection:
        interview = connection.execute("SELECT * FROM field_interviews WHERE id=?", (interview_id,)).fetchone()
        if interview is None:
            raise ApiProblem(404, "not_found", "That interview does not exist.")
        blueprint_id = interview["blueprint_id"]
        _gate(
            connection,
            blueprint_id,
            str(payload.get("enrolment_id") or ""),
            ("operator", "practitioner", "other") if role == "worker" else ("lead", "practitioner", "other"),
        )
        source_id, version = _source_pin(connection, blueprint_id, payload.get("evidence_source_id"))
        account_id = _new("fia")
        try:
            connection.execute(
                """INSERT INTO field_interview_accounts(
                     id, blueprint_id, interview_id, enrolment_id, exception_ref, account_role,
                     account, evidence_source_id, evidence_source_version, evidence_date, recorded_by)
                   VALUES(?,?,?,?,?,?,?,?,?,?,?)""",
                (
                    account_id,
                    blueprint_id,
                    interview_id,
                    payload["enrolment_id"],
                    _text(payload.get("exception_ref"), "exception_ref", 200),
                    role,
                    _text(payload.get("account"), "account", 2000),
                    source_id,
                    version,
                    evidence_date,
                    _text(payload.get("recorded_by"), "recorded_by", 120),
                ),
            )
        except sqlite3.IntegrityError as error:
            raise _refusal(error) from error
        return _account_view(
            connection.execute("SELECT * FROM field_interview_accounts WHERE id=?", (account_id,)).fetchone()
        )


def _disagreement_view(row) -> dict:
    return {
        "id": row["id"],
        "worker_account_id": row["worker_account_id"],
        "acceptor_account_id": row["acceptor_account_id"],
        "fields": json.loads(row["fields_json"]),
        "evidence_date": row["evidence_date"],
        "next_observation": row["next_observation"],
        "scoped_unknown": row["scoped_unknown"],
        "recorded_by": row["recorded_by"],
        "recorded_at": row["recorded_at"],
    }


def record_disagreement(db, blueprint_id: str, payload: dict) -> dict:
    fields = [str(item).strip()[:120] for item in payload.get("fields") or [] if str(item).strip()]
    if not fields:
        raise ApiProblem(422, "fields_required", "Name the fields the two accounts disagree on.")
    evidence_date = _day(payload.get("evidence_date"), "evidence_date")
    disagreement_id = _new("fad")
    with db.write() as connection:
        _blueprint_or_404(connection, blueprint_id)
        accounts = {}
        for key in ("worker_account_id", "acceptor_account_id"):
            found = connection.execute(
                "SELECT * FROM field_interview_accounts WHERE id=? AND blueprint_id=?",
                (payload.get(key), blueprint_id),
            ).fetchone()
            if found is None:
                raise ApiProblem(422, "invalid_reference", "Both accounts must exist in this notebook first.")
            accounts[key] = found
        try:
            connection.execute(
                """INSERT INTO field_account_disagreements(
                     id, blueprint_id, worker_account_id, acceptor_account_id, fields_json,
                     evidence_date, next_observation, scoped_unknown, recorded_by)
                   VALUES(?,?,?,?,?,?,?,?,?)""",
                (
                    disagreement_id,
                    blueprint_id,
                    payload["worker_account_id"],
                    payload["acceptor_account_id"],
                    json.dumps(fields),
                    evidence_date,
                    _text(payload.get("next_observation"), "next_observation", 1000),
                    _text(payload.get("scoped_unknown"), "scoped_unknown", 1000),
                    _text(payload.get("recorded_by"), "recorded_by", 120),
                ),
            )
        except sqlite3.IntegrityError as error:
            raise _refusal(error) from error
        return _disagreement_view(
            connection.execute("SELECT * FROM field_account_disagreements WHERE id=?", (disagreement_id,)).fetchone()
        )


def _exceptions(connection, blueprint_id: str, interviews: list[dict]) -> list[dict]:
    """Both supported accounts of each exception, and a scoped unknown where they differ."""
    accounts = [a for item in interviews for a in item["accounts"]]
    disagreements = [
        _disagreement_view(row)
        for row in connection.execute(
            "SELECT * FROM field_account_disagreements WHERE blueprint_id=? ORDER BY rowid", (blueprint_id,)
        ).fetchall()
    ]
    refs = sorted({account["exception_ref"] for account in accounts})
    result = []
    for ref in refs:
        worker = [a for a in accounts if a["exception_ref"] == ref and a["account_role"] == "worker"]
        acceptor = [a for a in accounts if a["exception_ref"] == ref and a["account_role"] == "acceptor"]
        ids = {a["id"] for a in worker + acceptor}
        found = [d for d in disagreements if d["worker_account_id"] in ids and d["acceptor_account_id"] in ids]
        if not worker or not acceptor:
            status = "one account only"
        elif found:
            status = "accounts differ; scoped unknown recorded"
        else:
            # Two accounts with no recorded disagreement is not a recorded agreement.
            status = "two accounts; agreement not asserted"
        result.append(
            {
                "exception_ref": ref,
                "worker_accounts": worker,
                "acceptor_accounts": acceptor,
                "disagreements": found,
                "status": status,
            }
        )
    return result


# --------------------------------------------------------------- first day
def _first_day_view(connection, row, current: bool, *, owners: dict | None = None) -> dict:
    pretest = None
    if row["pretest_assessment_id"]:
        found = connection.execute(
            "SELECT score, help_used_json FROM assessments WHERE id=?", (row["pretest_assessment_id"],)
        ).fetchone()
        if found is not None:
            pretest = {
                "assessment_id": row["pretest_assessment_id"],
                "score": found["score"],
                "help_used": json.loads(found["help_used_json"]),
            }
    standing = assessment_standing(connection, row["protocol_assessment_id"], owners=owners)
    return {
        "id": row["id"],
        "blueprint_id": row["blueprint_id"],
        "enrolment_id": row["enrolment_id"],
        "case_key": row["case_key"],
        "started_at": row["started_at"],
        "started_clock": row["started_clock"],
        "ended_clock": row["ended_clock"],
        "learner_confidence": row["learner_confidence"],
        "whole_session_minutes": row["whole_session_minutes"],
        "explanation_minutes": row["explanation_minutes"],
        "pretest": pretest,
        "pretest_status": "recorded" if pretest else "not recorded",
        "protocol_assessment_id": row["protocol_assessment_id"],
        "frozen_run_id": row["frozen_run_id"],
        "practitioner_exception": bool(row["practitioner_exception"]),
        "help_used": json.loads(row["help_used_json"]),
        "omissions": row["omissions"],
        "declared_delay_days": row["declared_delay_days"],
        "return_due_on": row["return_due_on"],
        "result": (
            "not graded"
            if standing is None
            else ("passed (4/5 unaided, binding constraint correct)" if standing["passed"] else "not passed")
        ),
        "standing": standing,
        "supersedes_id": row["supersedes_id"],
        "correction_reason": row["correction_reason"],
        "current": current,
        "recorded_by": row["recorded_by"],
        "recorded_at": row["recorded_at"],
    }


def _link_protocol_assessment(
    connection, blueprint_id: str, assessment_id: str | None, case_key: str, enrolment_id: str,
) -> None:
    if not assessment_id:
        return
    row = connection.execute(
        "SELECT session_id, case_key FROM protocol_assessments WHERE id=? AND blueprint_id=?",
        (assessment_id, blueprint_id),
    ).fetchone()
    if row is None:
        raise ApiProblem(422, "invalid_reference", "That protocol assessment is not in this notebook.")
    if row["case_key"] != case_key:
        raise ApiProblem(422, "case_mismatch", "That protocol assessment is for a different case.")
    owners = _grade_owners(
        connection, blueprint_id, _current_ids(connection, "field_first_day", blueprint_id),
        _current_ids(connection, "field_transfer_attempts", blueprint_id),
    )
    if owners.get((row["session_id"], case_key), set()) - {enrolment_id}:
        raise ApiProblem(
            409, "assessment_in_use", "That assessment or an amendment is already linked to another learner.",
        )


def _link_pretest(
    connection, blueprint_id: str, assessment_id: str | None, case_key: str, enrolment, started_at: str
) -> None:
    """A pretest is this learner's own recorded assessment of the case, taken before the first day.

    It must carry the same learner as the enrolment's learning record (an assessment with no
    learner is refused), have been recorded on or before the first day's date, and not be the
    pretest or the graded assessment of anyone else's record.
    """
    if not assessment_id:
        return
    row = connection.execute(
        "SELECT case_key, learner, learner_ref, created_at, observed_at, rubric_version FROM assessments WHERE id=? AND blueprint_id=?",
        (assessment_id, blueprint_id),
    ).fetchone()
    if row is None:
        raise ApiProblem(422, "invalid_reference", "That pretest is not in this notebook.")
    if row["rubric_version"] in PRACTICE_RUBRICS:
        raise ApiProblem(422, "practice_not_eligible", "Synthetic practice cannot be a field pretest.")
    if row["case_key"] != case_key:
        raise ApiProblem(422, "case_mismatch", "That pretest is for a different case.")
    owner = connection.execute(
        "SELECT learner, learner_ref FROM learning_records WHERE id=? AND blueprint_id=?",
        (enrolment["learning_id"], blueprint_id),
    ).fetchone()
    owner_name = owner["learner"] if owner else enrolment["participant_label"]
    owner_ref = owner["learner_ref"] if owner else enrolment["participant_ref"]
    if not same_person(row["learner"], owner_name, row["learner_ref"], owner_ref):
        raise ApiProblem(
            422,
            "pretest_not_this_learner",
            "That pretest is not this learner's own: it names "
            + ("another learner." if row["learner"] else "no learner."),
        )
    # W9-R2: judged by when the pretest was taken (observed_at, e.g. paper before the session),
    # falling back to when it was entered for a record that never stated it.
    from datetime import date

    taken_on = date.fromisoformat(str(row["observed_at"] or row["created_at"])[:10])
    from .proof import _parse_instant
    if taken_on > _parse_instant(started_at).date():
        raise ApiProblem(
            422, "pretest_after_first_day", "A pretest is taken on or before the day the first day starts."
        )
    # One assessment is one learner's pretest: it cannot also be another enrolment's. (A graded
    # assessment is a protocol_assessments row, a different table, so no id can collide with it.)
    taken = connection.execute(
        "SELECT 1 FROM field_first_day WHERE pretest_assessment_id=? AND enrolment_id<>?",
        (assessment_id, enrolment["id"]),
    ).fetchone()
    if taken is not None:
        raise ApiProblem(
            422, "pretest_already_used", "That assessment is already another record's pretest."
        )


def record_first_day(db, blueprint_id: str, payload: dict) -> dict:
    """The first-day study of one learner on one case (M7.2). The result is read, not typed."""
    started_at = _instant(payload.get("started_at"), "started_at")
    case_key = _text(payload.get("case_key"), "case_key", 120)
    if not isinstance(payload.get("practitioner_exception"), bool):
        raise ApiProblem(
            422, "invalid_record", "Say whether a practitioner prepared the unseen exception (yes or no)."
        )
    omissions = _text(payload.get("omissions"), "omissions", 1000)
    clock_start, clock_end = _clock_times(payload)
    confidence = payload.get("learner_confidence")
    if confidence is not None and (
        isinstance(confidence, bool) or not isinstance(confidence, int) or not 0 <= confidence <= 100
    ):
        raise ApiProblem(422, "invalid_record", "A learner's confidence is a whole number from 0 to 100.")
    help_used = [str(item).strip()[:200] for item in payload.get("help_used") or [] if str(item).strip()]
    record_id = _new("ffd")
    with db.write() as connection:
        _blueprint_or_404(connection, blueprint_id)
        enrolment = _gate(connection, blueprint_id, str(payload.get("enrolment_id") or ""), ("learner",))
        cohort = _cohort(connection, blueprint_id, enrolment["cohort_id"])
        if cohort["kind"] != "learning":
            raise ApiProblem(422, "wrong_role", "A first-day record belongs to a learning cohort.")
        delay = int(cohort["declared_delay_days"])
        due = (date.fromisoformat(started_at[:10]) + timedelta(days=delay)).isoformat()
        _link_protocol_assessment(
            connection, blueprint_id, payload.get("protocol_assessment_id"), case_key, payload["enrolment_id"],
        )
        _link_pretest(connection, blueprint_id, payload.get("pretest_assessment_id"), case_key, enrolment, started_at)
        supersedes, reason = _correction(connection, "field_first_day", blueprint_id, payload)
        _require_supersede(
            connection, "field_first_day", "enrolment_id=? AND case_key=?",
            (payload["enrolment_id"], case_key), supersedes,
        )
        try:
            connection.execute(
                """INSERT INTO field_first_day(
                     id, blueprint_id, enrolment_id, case_key, started_at, whole_session_minutes,
                     explanation_minutes, pretest_assessment_id, protocol_assessment_id,
                     frozen_run_id, practitioner_exception, help_used_json, omissions,
                     declared_delay_days, return_due_on, supersedes_id, correction_reason,
                     recorded_by, started_clock, ended_clock, learner_confidence)
                   VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)""",
                (
                    record_id,
                    blueprint_id,
                    payload["enrolment_id"],
                    case_key,
                    started_at,
                    payload.get("whole_session_minutes"),
                    payload.get("explanation_minutes"),
                    payload.get("pretest_assessment_id") or None,
                    payload.get("protocol_assessment_id") or None,
                    payload.get("frozen_run_id") or None,
                    1 if payload["practitioner_exception"] else 0,
                    json.dumps(help_used),
                    omissions,
                    delay,
                    due,
                    supersedes,
                    reason,
                    _text(payload.get("recorded_by"), "recorded_by", 120),
                    clock_start,
                    clock_end,
                    confidence,
                ),
            )
        except sqlite3.IntegrityError as error:
            raise _refusal(error) from error
        return _first_day_view(
            connection, connection.execute("SELECT * FROM field_first_day WHERE id=?", (record_id,)).fetchone(), True
        )


# ---------------------------------------------------------------- transfer
def transfer_result(connection, row, *, first=None, as_of: str | None = None, owners: dict | None = None) -> dict:
    """How a return attempt stands. It is graded only by a protocol assessment a human made.

    * `not graded`: no protocol assessment is linked; no outcome is invented for it;
    * `not independent`: the key was shown, a hint was used, or it came before the declared
      delay; the attempt is kept but supplies no independent transfer result;
    * `passed` / `not passed`: the 4/5 rule on the linked assessment's marks.
    """
    if first is None:
        # A transfer pins the original first-day row for audit. Its delay, however,
        # follows the current correction of that same learner and case.
        first = connection.execute(
            """SELECT d.* FROM field_first_day d JOIN field_first_day original
                 ON original.enrolment_id=d.enrolment_id AND original.case_key=d.case_key
               WHERE original.id=? AND NOT EXISTS (SELECT 1 FROM field_first_day n WHERE n.supersedes_id=d.id)""",
            (row["first_day_id"],),
        ).fetchone()
    standing = assessment_standing(connection, row["protocol_assessment_id"], as_of=as_of, owners=owners)
    early = row["attempted_at"][:10] < first["return_due_on"]
    reasons = []
    if row["key_shown"]:
        reasons.append("the earlier answer key was shown")
    if (row["hints_used"] or "").strip():
        reasons.append("a hint was used")
    if early:
        reasons.append(f"it was before the declared return date {first['return_due_on']}")
    if reasons:
        result = "not independent"
    elif standing is None:
        result = "not graded"
    else:
        result = "passed" if standing["passed"] else "not passed"
    return {
        "result": result,
        "counts_as_transfer": not reasons and standing is not None,
        "not_independent_because": reasons,
        "standing": standing,
    }


def _transfer_view(connection, row, current: bool, *, owners: dict | None = None) -> dict:
    result = transfer_result(connection, row, owners=owners)
    changes = connection.execute(
        "SELECT * FROM field_transfer_changes WHERE transfer_id=? ORDER BY rowid", (row["id"],)
    ).fetchall()
    return {
        "id": row["id"],
        "blueprint_id": row["blueprint_id"],
        "enrolment_id": row["enrolment_id"],
        "first_day_id": row["first_day_id"],
        "transfer_case_key": row["transfer_case_key"],
        "attempted_at": row["attempted_at"],
        "started_clock": row["started_clock"],
        "ended_clock": row["ended_clock"],
        "blind": not row["key_shown"] and not (row["hints_used"] or "").strip(),
        "key_shown": bool(row["key_shown"]),
        "hints_used": row["hints_used"],
        "changed_surface": row["changed_surface"],
        "changed_resource": row["changed_resource"],
        "changed_authority": row["changed_authority"],
        "latency_minutes": row["latency_minutes"],
        "reasoning": row["reasoning"],
        "justified_hold": row["justified_hold"],
        "protocol_assessment_id": row["protocol_assessment_id"],
        **result,
        "qualification": qualification(connection, row, result["standing"], current=current),
        "changes": [
            {
                "id": change["id"],
                "change_kind": change["change_kind"],
                "what_changed": change["what_changed"],
                "recorded_by": change["recorded_by"],
                "recorded_at": change["recorded_at"],
            }
            for change in changes
        ],
        "supersedes_id": row["supersedes_id"],
        "correction_reason": row["correction_reason"],
        "current": current,
        "recorded_by": row["recorded_by"],
        "recorded_at": row["recorded_at"],
    }


def record_transfer(db, blueprint_id: str, payload: dict) -> dict:
    """A return attempt on a different case (M7.3), graded separately from the first day."""
    attempted_at = _instant(payload.get("attempted_at"), "attempted_at")
    case_key = _text(payload.get("transfer_case_key"), "transfer_case_key", 120)
    if not isinstance(payload.get("key_shown"), bool):
        raise ApiProblem(422, "invalid_record", "Say whether the earlier answer key was shown (yes or no).")
    clock_start, clock_end = _clock_times(payload)
    record_id = _new("fta")
    with db.write() as connection:
        _blueprint_or_404(connection, blueprint_id)
        _gate(connection, blueprint_id, str(payload.get("enrolment_id") or ""), ("learner",))
        first = connection.execute(
            "SELECT * FROM field_first_day WHERE id=? AND blueprint_id=?", (payload.get("first_day_id"), blueprint_id)
        ).fetchone()
        if first is None or first["enrolment_id"] != payload["enrolment_id"]:
            raise ApiProblem(422, "invalid_reference", "That first-day record is not this participant's.")
        if connection.execute(
            "SELECT 1 FROM field_first_day WHERE supersedes_id=?", (first["id"],)
        ).fetchone():
            raise ApiProblem(409, "superseded", "That first-day record was corrected; use the current one.")
        if case_key == first["case_key"]:
            raise ApiProblem(
                422,
                "invalid_transfer",
                "A transfer attempt is a different case from the first day; the same case supplies no transfer result.",
            )
        _link_protocol_assessment(
            connection, blueprint_id, payload.get("protocol_assessment_id"), case_key, payload["enrolment_id"],
        )
        supersedes, reason = _correction(connection, "field_transfer_attempts", blueprint_id, payload)
        # A correction to the first day must neither open a second attempt nor
        # make the existing one impossible to correct. Preserve its physical FK.
        day_id = first["id"]
        if supersedes:
            prior = connection.execute(
                """SELECT t.first_day_id FROM field_transfer_attempts t
                   JOIN field_first_day d ON d.id=t.first_day_id
                   WHERE t.id=? AND d.enrolment_id=? AND d.case_key=? AND t.transfer_case_key=?""",
                (supersedes, first["enrolment_id"], first["case_key"], case_key),
            ).fetchone()
            if prior is None:
                raise ApiProblem(422, "invalid_reference", "That correction belongs to another transfer.")
            day_id = prior["first_day_id"]
        else:
            _require_supersede(
                connection, "field_transfer_attempts",
                "first_day_id IN (SELECT id FROM field_first_day WHERE enrolment_id=? AND case_key=?) "
                "AND transfer_case_key=?",
                (first["enrolment_id"], first["case_key"], case_key), supersedes,
            )
        try:
            connection.execute(
                """INSERT INTO field_transfer_attempts(
                     id, blueprint_id, enrolment_id, first_day_id, transfer_case_key, attempted_at,
                     key_shown, hints_used, changed_surface, changed_resource, changed_authority,
                     latency_minutes, reasoning, justified_hold, protocol_assessment_id,
                     supersedes_id, correction_reason, recorded_by, started_clock, ended_clock)
                   VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)""",
                (
                    record_id,
                    blueprint_id,
                    payload["enrolment_id"],
                    day_id,
                    case_key,
                    attempted_at,
                    1 if payload["key_shown"] else 0,
                    _optional(payload.get("hints_used"), "hints_used", 500),
                    _text(payload.get("changed_surface"), "changed_surface", 300),
                    _text(payload.get("changed_resource"), "changed_resource", 300),
                    _text(payload.get("changed_authority"), "changed_authority", 300),
                    payload.get("latency_minutes"),
                    _text(payload.get("reasoning"), "reasoning", 2000),
                    payload.get("justified_hold"),
                    payload.get("protocol_assessment_id") or None,
                    supersedes,
                    reason,
                    _text(payload.get("recorded_by"), "recorded_by", 120),
                    clock_start,
                    clock_end,
                ),
            )
        except sqlite3.IntegrityError as error:
            raise _refusal(error) from error
        return _transfer_view(
            connection,
            connection.execute("SELECT * FROM field_transfer_attempts WHERE id=?", (record_id,)).fetchone(),
            True,
        )


def record_transfer_change(db, transfer_id: str, payload: dict) -> dict:
    """What changed after a transfer that did not pass. Only a failed transfer has one."""
    kind = payload.get("change_kind")
    if kind not in CHANGE_KINDS:
        raise ApiProblem(422, "invalid_change", "A change is one of " + ", ".join(CHANGE_KINDS) + ".")
    with db.write() as connection:
        row = connection.execute("SELECT * FROM field_transfer_attempts WHERE id=?", (transfer_id,)).fetchone()
        if row is None:
            raise ApiProblem(404, "not_found", "That transfer attempt does not exist.")
        standing = transfer_result(connection, row)["result"]
        if standing != "not passed":
            raise ApiProblem(
                409,
                "not_failed",
                f"What changed is logged after a transfer that did not pass; this one is {standing}.",
            )
        try:
            connection.execute(
                """INSERT INTO field_transfer_changes(
                     id, blueprint_id, transfer_id, change_kind, what_changed, recorded_by)
                   VALUES(?,?,?,?,?,?)""",
                (
                    _new("ftc"),
                    row["blueprint_id"],
                    transfer_id,
                    kind,
                    _text(payload.get("what_changed"), "what_changed", 1000),
                    _text(payload.get("recorded_by"), "recorded_by", 120),
                ),
            )
        except sqlite3.IntegrityError as error:
            raise _refusal(error) from error
        return _transfer_view(connection, row, True)


# ------------------------------------------------------------ field-use (M8.1)
def _use_decision_view(connection, row, current: bool) -> dict:
    enrolment = connection.execute(
        """SELECT e.synthetic, e.eligibility, e.role, e.consent, c.kind,
                  EXISTS(SELECT 1 FROM field_enrolment_events v WHERE v.enrolment_id=e.id AND v.kind='withdrew') AS withdrawn
           FROM field_enrolments e
           JOIN field_cohorts c ON c.id=e.cohort_id WHERE e.id=?""", (row["enrolment_id"],),
    ).fetchone()
    trial = (
        connection.execute("SELECT id, basis FROM trials WHERE id=?", (row["trial_id"],)).fetchone()
        if row["trial_id"]
        else None
    )
    if enrolment["synthetic"]:
        closes, why = False, "a rehearsal participant: a simulated pass cannot close this ticket"
    elif enrolment["eligibility"] != "eligible" or enrolment["kind"] != "field_use":
        closes, why = False, "the participant is outside the eligible field-use cohort"
    elif enrolment["role"] not in ("operator", "lead") or enrolment["consent"] != "granted" or enrolment["withdrawn"]:
        closes, why = False, "a current consenting operator or lead is required"
    elif not current:
        closes, why = False, "this decision was superseded"
    elif row["decided_on"] > _now()[:10]:
        closes, why = False, "the operator decision is dated in the future"
    elif trial is not None and trial["basis"] != "live_trial":
        closes, why = False, f"the trial is {trial['basis'].replace('_', ' ')}, not live: a simulated pass cannot close this ticket"
    else:
        closes, why = True, "a dated operator decision with its evidence (a refusal or no access is valid)"
    return {
        "id": row["id"],
        "blueprint_id": row["blueprint_id"],
        "enrolment_id": row["enrolment_id"],
        "decided_on": row["decided_on"],
        "started_clock": row["started_clock"],
        "ended_clock": row["ended_clock"],
        "decision": row["decision"],
        "decision_ref": row["decision_ref"],
        "model_corrections": row["model_corrections"],
        "trial_id": row["trial_id"],
        "trial_basis": trial["basis"] if trial else None,
        "refusal_reason": row["refusal_reason"],
        "missing_observation": row["missing_observation"],
        "missing_observation_reason": row["missing_observation_reason"],
        "evidence_held_at": row["evidence_held_at"],
        "closes_ticket": closes,
        "closes_ticket_because": why,
        "supersedes_id": row["supersedes_id"],
        "correction_reason": row["correction_reason"],
        "current": current,
        "recorded_by": row["recorded_by"],
        "recorded_at": row["recorded_at"],
    }


def record_use_decision(db, blueprint_id: str, payload: dict) -> dict:
    decision = payload.get("decision")
    if decision not in DECISIONS:
        raise ApiProblem(422, "invalid_decision", "A decision is one of " + ", ".join(DECISIONS) + ".")
    decided_on = _day(payload.get("decided_on"), "decided_on")
    trial_id = payload.get("trial_id") or None
    refusal = _optional(payload.get("refusal_reason"), "refusal_reason", 1000)
    if decision == "bounded_trial" and not trial_id:
        raise ApiProblem(422, "trial_required", "A bounded trial names the declared trial.")
    if decision != "bounded_trial" and trial_id:
        raise ApiProblem(422, "invalid_decision", "A refusal or no access has no trial.")
    if decision != "bounded_trial" and not refusal:
        raise ApiProblem(
            422, "reason_required", "A refusal or no access states why; a refusal with a reason is a valid result."
        )
    clock_start, clock_end = _clock_times(payload)
    record_id = _new("fud")
    with db.write() as connection:
        _blueprint_or_404(connection, blueprint_id)
        _gate(connection, blueprint_id, str(payload.get("enrolment_id") or ""), ("operator", "lead", "other"))
        if trial_id and connection.execute(
            "SELECT 1 FROM trials WHERE id=? AND blueprint_id=?", (trial_id, blueprint_id)
        ).fetchone() is None:
            raise ApiProblem(422, "invalid_reference", "That trial is not in this notebook.")
        supersedes, reason = _correction(connection, "field_use_decisions", blueprint_id, payload)
        _require_supersede(
            connection, "field_use_decisions", "enrolment_id=? AND decision_ref=?",
            (payload["enrolment_id"], _text(payload.get("decision_ref"), "decision_ref", 300)), supersedes,
        )
        try:
            connection.execute(
                """INSERT INTO field_use_decisions(
                     id, blueprint_id, enrolment_id, decided_on, decision, decision_ref,
                     model_corrections, trial_id, refusal_reason, missing_observation,
                     missing_observation_reason, evidence_held_at, supersedes_id,
                     correction_reason, recorded_by, started_clock, ended_clock)
                   VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)""",
                (
                    record_id,
                    blueprint_id,
                    payload["enrolment_id"],
                    decided_on,
                    decision,
                    _text(payload.get("decision_ref"), "decision_ref", 300),
                    _text(payload.get("model_corrections"), "model_corrections", 2000),
                    trial_id,
                    refusal,
                    _text(payload.get("missing_observation"), "missing_observation", 1000),
                    _text(payload.get("missing_observation_reason"), "missing_observation_reason", 1000),
                    _text(payload.get("evidence_held_at"), "evidence_held_at", 300),
                    supersedes,
                    reason,
                    _text(payload.get("recorded_by"), "recorded_by", 120),
                    clock_start,
                    clock_end,
                ),
            )
        except sqlite3.IntegrityError as error:
            raise _refusal(error) from error
        return _use_decision_view(
            connection, connection.execute("SELECT * FROM field_use_decisions WHERE id=?", (record_id,)).fetchone(), True
        )


# ------------------------------------------------------ destination proof (M8.2)
def _proof_view(connection, row, current: bool) -> dict:
    amount = currency = artifact_kind = None
    if row["commercial_artifact_id"]:
        artifact = connection.execute(
            "SELECT kind, amount_minor, currency FROM commercial_artifacts WHERE id=?",
            (row["commercial_artifact_id"],),
        ).fetchone()
        amount, currency, artifact_kind = artifact["amount_minor"], artifact["currency"], artifact["kind"]
    return {
        "id": row["id"],
        "blueprint_id": row["blueprint_id"],
        "enrolment_id": row["enrolment_id"],
        "destination": row["destination"],
        "outcome": row["outcome"],
        "support_kind": row["support_kind"],
        "commercial_artifact_id": row["commercial_artifact_id"],
        "commercial_artifact_kind": artifact_kind,
        "trial_measurement_id": row["trial_measurement_id"],
        # Read from the linked receipt; never typed into this record.
        "amount_minor": amount,
        "currency": currency,
        "observed_on": row["observed_on"],
        "started_clock": row["started_clock"],
        "ended_clock": row["ended_clock"],
        "note": row["note"],
        "approved_scope": row["approved_scope"],
        "retention_basis": row["retention_basis"],
        "archive_location": row["archive_location"],
        "supersedes_id": row["supersedes_id"],
        "correction_reason": row["correction_reason"],
        "current": current,
        "recorded_by": row["recorded_by"],
        "recorded_at": row["recorded_at"],
    }


def measurement_verified(connection, measurement_id: str) -> bool:
    """A current measurement with a standing independent acceptance that reproduced its figure."""
    return connection.execute(
        """SELECT 1 FROM trial_measurements m
           JOIN review_events r ON r.subject_type='trial_measurement' AND r.subject_id=m.id
           WHERE m.id=? AND r.decision='accepted' AND r.independence='checked' AND r.value_match=1
             AND NOT EXISTS (SELECT 1 FROM review_events n WHERE n.supersedes_review_id = r.id)
             AND NOT EXISTS (SELECT 1 FROM trial_measurements x WHERE x.supersedes_id = m.id)""",
        (measurement_id,),
    ).fetchone() is not None


def record_destination_proof(db, blueprint_id: str, payload: dict) -> dict:
    destination, outcome = payload.get("destination"), payload.get("outcome")
    if destination not in DESTINATIONS:
        raise ApiProblem(422, "invalid_destination", "A destination is one of " + ", ".join(DESTINATIONS) + ".")
    if outcome not in DESTINATIONS[destination]:
        raise ApiProblem(
            422,
            "outcome_not_for_destination",
            f"A {destination.replace('_', ' ')} outcome is one of "
            + ", ".join(DESTINATIONS[destination])
            + "; no record substitutes for another destination's.",
        )
    observed_on = _day(payload.get("observed_on"), "observed_on")
    artifact_id = payload.get("commercial_artifact_id") or None
    measurement_id = payload.get("trial_measurement_id") or None
    needs_artifact = outcome in ("paid", "refunded", "assessed")
    if needs_artifact and not artifact_id:
        raise ApiProblem(
            422,
            "evidence_required",
            {
                "paid": "A payment needs the buyer's cash receipt; a signed agreement or an invoice is not cash.",
                "refunded": "A refund needs the buyer-track refund record.",
                "assessed": "An assessment needs the hiring reviewer's own interview feedback.",
            }[outcome],
        )
    if not needs_artifact and artifact_id:
        raise ApiProblem(422, "substitution_refused", f"A {outcome.replace('_', ' ')} outcome carries no receipt.")
    if outcome == "measured" and not measurement_id:
        raise ApiProblem(422, "evidence_required", "A process result needs the operator's recorded measurement.")
    if outcome != "measured" and measurement_id:
        raise ApiProblem(422, "substitution_refused", "Only a process result is backed by an operator measurement.")
    scope = _optional(payload.get("approved_scope"), "approved_scope", 500)
    basis = _optional(payload.get("retention_basis"), "retention_basis", 500)
    location = _optional(payload.get("archive_location"), "archive_location", 300)
    if location and not (scope and basis):
        raise ApiProblem(
            422, "scope_required", "Archive only with an approved scope and a retention basis."
        )
    clock_start, clock_end = _clock_times(payload)
    record_id = _new("fdp")
    with db.write() as connection:
        _blueprint_or_404(connection, blueprint_id)
        enrolment = _gate(connection, blueprint_id, str(payload.get("enrolment_id") or ""))
        if enrolment["role"] != SPEAKER_FOR[destination]:
            speaker_label = SPEAKER_FOR[destination].replace("_", " ")
            role_label = enrolment["role"].replace("_", " ")
            article = "an" if speaker_label[:1].lower() in {"a", "e", "i", "o", "u"} else "a"
            role_article = "an" if role_label[:1].lower() in {"a", "e", "i", "o", "u"} else "a"
            raise ApiProblem(
                422,
                "substitution_refused",
                f"Only {article} {speaker_label} speaks for {destination.replace('_', ' ')}; "
                f"this participant is {role_article} {role_label}.",
            )
        if artifact_id:
            artifact = connection.execute(
                "SELECT kind, track, synthetic FROM commercial_artifacts WHERE id=? AND blueprint_id=?",
                (artifact_id, blueprint_id),
            ).fetchone()
            if artifact is None:
                raise ApiProblem(422, "invalid_reference", "That record is not in this notebook.")
            wanted = {"paid": "cash_receipt", "refunded": "refund", "assessed": "interview_feedback"}[outcome]
            if artifact["kind"] != wanted:
                raise ApiProblem(
                    422,
                    "substitution_refused",
                    f"{outcome.replace('_', ' ')} is supported by a {wanted.replace('_', ' ')}, "
                    f"not a {artifact['kind'].replace('_', ' ')}.",
                )
            if bool(artifact["synthetic"]) != bool(enrolment["synthetic"]):
                raise ApiProblem(
                    422,
                    "substitution_refused",
                    "A synthetic record cannot back a real participant's outcome, or the reverse.",
                )
            # W9-R1: one record backs one participant's outcome, so the same cash is never counted twice.
            if connection.execute(
                """SELECT 1 FROM field_destination_proofs p
                   WHERE p.commercial_artifact_id=? AND p.enrolment_id<>?
                     AND NOT EXISTS (SELECT 1 FROM field_destination_proofs n WHERE n.supersedes_id = p.id)""",
                (artifact_id, payload.get("enrolment_id")),
            ).fetchone():
                raise ApiProblem(
                    422, "receipt_already_used", "That record already backs another participant's proof."
                )
        if measurement_id:
            measurement = connection.execute(
                "SELECT role FROM trial_measurements m WHERE id=? AND blueprint_id=? AND status='observed'",
                (measurement_id, blueprint_id),
            ).fetchone()
            if measurement is None:
                raise ApiProblem(
                    422, "invalid_reference", "That measurement is not an observed measurement in this notebook."
                )
            if measurement["role"] != "intervention":
                raise ApiProblem(
                    422, "measurement_not_verified", "A process result is the after-the-change figure, not a baseline."
                )
            if not measurement_verified(connection, measurement_id):
                raise ApiProblem(
                    422,
                    "measurement_not_verified",
                    "A process result cites a measurement an independent reviewer reproduced and accepted.",
                )
        supersedes, reason = _correction(connection, "field_destination_proofs", blueprint_id, payload)
        _require_supersede(
            connection, "field_destination_proofs", "enrolment_id=? AND destination=?",
            (payload["enrolment_id"], destination), supersedes,
        )
        try:
            connection.execute(
                """INSERT INTO field_destination_proofs(
                     id, blueprint_id, enrolment_id, destination, outcome, support_kind,
                     commercial_artifact_id, trial_measurement_id, observed_on, note,
                     approved_scope, retention_basis, archive_location, supersedes_id,
                     correction_reason, recorded_by, started_clock, ended_clock)
                   VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)""",
                (
                    record_id,
                    blueprint_id,
                    payload["enrolment_id"],
                    destination,
                    outcome,
                    SUPPORT_FOR.get(outcome),
                    artifact_id,
                    measurement_id,
                    observed_on,
                    _optional(payload.get("note"), "note", 1000),
                    scope,
                    basis,
                    location,
                    supersedes,
                    reason,
                    _text(payload.get("recorded_by"), "recorded_by", 120),
                    clock_start,
                    clock_end,
                ),
            )
        except sqlite3.IntegrityError as error:
            raise _refusal(error) from error
        return _proof_view(
            connection,
            connection.execute("SELECT * FROM field_destination_proofs WHERE id=?", (record_id,)).fetchone(),
            True,
        )


# ------------------------------------------------------------- usability
def _usability_view(connection, row, current: bool) -> dict:
    tasks = connection.execute(
        "SELECT * FROM field_usability_tasks WHERE session_id=? ORDER BY rowid", (row["id"],)
    ).fetchall()
    reviews = connection.execute(
        "SELECT * FROM field_usability_reviews WHERE session_id=? ORDER BY rowid", (row["id"],)
    ).fetchall()
    by_key = {task["task_key"]: task for task in tasks}
    return {
        "id": row["id"],
        "blueprint_id": row["blueprint_id"],
        "enrolment_id": row["enrolment_id"],
        "participant_role": row["participant_role"],
        "facilitator": row["facilitator"],
        "prior_familiarity": row["prior_familiarity"],
        "device": row["device"],
        "accommodations": row["accommodations"],
        "app_version": row["app_version"],
        "data_basis": row["data_basis"],
        "started_at": row["started_at"],
        "ended_at": row["ended_at"],
        "started_clock": row["started_clock"],
        "ended_clock": row["ended_clock"],
        "artifact_ref": row["artifact_ref"],
        "active_minutes": row["active_minutes"],
        "started_unaided": bool(row["started_unaided"]),
        "outcome": row["outcome"],
        "tasks": [
            {
                "task_key": key,
                "result": by_key[key]["result"] if key in by_key else "not recorded",
                "started_at": by_key[key]["started_at"] if key in by_key else None,
                "ended_at": by_key[key]["ended_at"] if key in by_key else None,
                "interventions": by_key[key]["interventions"] if key in by_key else 0,
                "intervention_note": by_key[key]["intervention_note"] if key in by_key else None,
                "first_wrong_turn": by_key[key]["first_wrong_turn"] if key in by_key else None,
                "errors": by_key[key]["errors"] if key in by_key else None,
                "participant_words": by_key[key]["participant_words"] if key in by_key else None,
            }
            for key in TASK_KEYS
        ],
        "reviews": [
            {
                "id": review["id"],
                "enrolment_id": review["enrolment_id"],
                "blind_to_method": bool(review["blind_to_method"]),
                "decision_would_make": review["decision_would_make"],
                "fact_to_verify_first": review["fact_to_verify_first"],
                "recorded_by": review["recorded_by"],
                "recorded_at": review["recorded_at"],
            }
            for review in reviews
        ],
        "supersedes_id": row["supersedes_id"],
        "correction_reason": row["correction_reason"],
        "current": current,
        "recorded_by": row["recorded_by"],
        "recorded_at": row["recorded_at"],
    }


def _check_outcome(outcome: str, started_unaided: bool, tasks: list[dict]) -> None:
    """The session outcome cannot claim more than the logged tasks show."""
    results = {task["task_key"]: task["result"] for task in tasks}
    if outcome == "completed":
        if not started_unaided or any(results.get(key) != "completed" for key in TASK_KEYS):
            raise ApiProblem(
                422,
                "outcome_overclaim",
                "A session is completed only when it started unaided and all five tasks are logged as "
                "completed; log it as assisted or abandoned otherwise.",
            )


def _task_sort(value: str):
    """Order two task times of the same kind: minutes and seconds, or the instant."""
    if _TASK_OFFSET.fullmatch(value):
        minutes, seconds = value.split(":")
        return int(minutes) * 60 + int(seconds)
    from .proof import _parse_instant

    return _parse_instant(value).timestamp()


def record_usability(db, blueprint_id: str, payload: dict) -> dict:
    """One moderated session with a person who did not build the app (UX-11)."""
    role = payload.get("participant_role")
    if role not in USABILITY_ROLES:
        raise ApiProblem(422, "invalid_session", "A participant is " + ", ".join(USABILITY_ROLES) + ".")
    if payload.get("data_basis") not in ("seeded", "field"):
        raise ApiProblem(422, "invalid_session", "Say whether the data was seeded or field data.")
    if not isinstance(payload.get("started_unaided"), bool):
        raise ApiProblem(422, "invalid_session", "Say whether the participant started unaided from the landing screen.")
    if payload.get("outcome") not in ("completed", "assisted", "abandoned"):
        raise ApiProblem(422, "invalid_session", "Log the outcome the facilitator observed: completed, assisted or abandoned.")
    started_at = _instant(payload.get("started_at"), "started_at")
    ended_at = _instant(payload["ended_at"], "ended_at") if payload.get("ended_at") else None
    if ended_at and ended_at < started_at:
        raise ApiProblem(422, "invalid_period", "The session ends before it starts.")
    clock_start, clock_end = _clock_times(payload)
    artifact_ref = _optional(payload.get("artifact_ref"), "artifact_ref", 300)
    tasks = payload.get("tasks") or []
    seen = [task.get("task_key") for task in tasks]
    if len(set(seen)) != len(seen) or any(key not in TASK_KEYS for key in seen):
        raise ApiProblem(422, "invalid_session", "Log each of the five tasks at most once.")
    for task in tasks:
        if task.get("result") not in TASK_RESULTS:
            raise ApiProblem(422, "invalid_session", "A task is completed, assisted, abandoned or not attempted.")
        if task["result"] == "assisted" and not (
            int(task.get("interventions") or 0) >= 1 and _optional(task.get("intervention_note"), "intervention_note", 1000)
        ):
            raise ApiProblem(
                422,
                "intervention_required",
                "An assisted task logs the intervention: how many times and what the facilitator did.",
            )
        if task["result"] == "completed" and int(task.get("interventions") or 0) != 0:
            raise ApiProblem(422, "invalid_session", "A task with an intervention is assisted, not completed.")
        task["started_at"] = _task_time(task.get("started_at"), "task started_at")
        task["ended_at"] = _task_time(task.get("ended_at"), "task ended_at")
        if (task["started_at"] is None) != (task["ended_at"] is None):
            raise ApiProblem(422, "invalid_period", "Give both the task start and the task end, or neither.")
        if task["started_at"] is not None and (
            bool(_TASK_OFFSET.fullmatch(task["started_at"])) != bool(_TASK_OFFSET.fullmatch(task["ended_at"]))
        ):
            raise ApiProblem(422, "invalid_period", "A task's start and end are both mm:ss or both timestamps.")
        if task["started_at"] is not None and _task_sort(task["ended_at"]) < _task_sort(task["started_at"]):
            raise ApiProblem(422, "invalid_period", "A task ends before it starts.")
    if payload["outcome"] == "completed" and not artifact_ref:
        raise ApiProblem(
            422,
            "artifact_required",
            "A completed session names the artifact the participant produced (free text: an export id "
            "or a file reference; the app cannot check it exists).",
        )
    if clock_start is not None:
        # W9-R1: with clocks, a task's mm:ss offsets, ISO task durations, and active minutes fit inside the session's length.
        length = (int(clock_end[:2]) * 60 + int(clock_end[3:])) - (int(clock_start[:2]) * 60 + int(clock_start[3:]))
        if payload.get("active_minutes") is not None and int(payload["active_minutes"]) > length:
            raise ApiProblem(
                422, "invalid_period", "Active minutes exceed the session length stated by the clock times."
            )
        for task in tasks:
            if task["ended_at"] is not None:
                if _TASK_OFFSET.fullmatch(task["ended_at"]):
                    if _task_sort(task["ended_at"]) > length * 60:
                        raise ApiProblem(
                            422, "invalid_period", "A task runs past the end of the session (the clock times say how long it was)."
                        )
                elif task["started_at"] is not None and (_task_sort(task["ended_at"]) - _task_sort(task["started_at"])) > length * 60:
                    raise ApiProblem(
                        422, "invalid_period", "A task runs longer than the session clock length."
                    )
    _check_outcome(payload["outcome"], payload["started_unaided"], tasks)
    session_id = _new("fus")
    with db.write() as connection:
        _blueprint_or_404(connection, blueprint_id)
        _gate(connection, blueprint_id, str(payload.get("enrolment_id") or ""), ("usability_participant", "buyer", "hiring_reviewer", "other"))
        supersedes, reason = _correction(connection, "field_usability_sessions", blueprint_id, payload)
        _require_supersede(
            connection, "field_usability_sessions", "enrolment_id=?", (payload["enrolment_id"],), supersedes
        )
        try:
            connection.execute(
                """INSERT INTO field_usability_sessions(
                     id, blueprint_id, enrolment_id, participant_role, facilitator, prior_familiarity,
                     device, accommodations, app_version, data_basis, started_at, ended_at,
                     active_minutes, started_unaided, outcome, supersedes_id, correction_reason,
                     recorded_by, started_clock, ended_clock, artifact_ref)
                   VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)""",
                (
                    session_id,
                    blueprint_id,
                    payload["enrolment_id"],
                    role,
                    _text(payload.get("facilitator"), "facilitator", 120),
                    _text(payload.get("prior_familiarity"), "prior_familiarity", 500),
                    _text(payload.get("device"), "device", 200),
                    _text(payload.get("accommodations"), "accommodations", 500),
                    _text(payload.get("app_version"), "app_version", 80),
                    payload["data_basis"],
                    started_at,
                    ended_at,
                    payload.get("active_minutes"),
                    1 if payload["started_unaided"] else 0,
                    payload["outcome"],
                    supersedes,
                    reason,
                    _text(payload.get("recorded_by"), "recorded_by", 120),
                    clock_start,
                    clock_end,
                    artifact_ref,
                ),
            )
            for task in tasks:
                connection.execute(
                    """INSERT INTO field_usability_tasks(
                         id, blueprint_id, session_id, task_key, result, started_at, ended_at,
                         interventions, intervention_note, first_wrong_turn, errors, participant_words)
                       VALUES(?,?,?,?,?,?,?,?,?,?,?,?)""",
                    (
                        _new("fut"),
                        blueprint_id,
                        session_id,
                        task["task_key"],
                        task["result"],
                        task.get("started_at"),
                        task.get("ended_at"),
                        int(task.get("interventions") or 0),
                        _optional(task.get("intervention_note"), "intervention_note", 1000),
                        _optional(task.get("first_wrong_turn"), "first_wrong_turn", 1000),
                        _optional(task.get("errors"), "errors", 1000),
                        _optional(task.get("participant_words"), "participant_words", 2000),
                    ),
                )
        except sqlite3.IntegrityError as error:
            raise _refusal(error) from error
        return _usability_view(
            connection, connection.execute("SELECT * FROM field_usability_sessions WHERE id=?", (session_id,)).fetchone(), True
        )


def record_usability_review(db, session_id: str, payload: dict) -> dict:
    """A reviewer inspects the artifact, blind to its method where feasible (UX-11)."""
    if not isinstance(payload.get("blind_to_method"), bool):
        raise ApiProblem(422, "invalid_review", "Say whether the reviewer was blind to how the artifact was made.")
    with db.write() as connection:
        session = connection.execute("SELECT * FROM field_usability_sessions WHERE id=?", (session_id,)).fetchone()
        if session is None:
            raise ApiProblem(404, "not_found", "That usability session does not exist.")
        if payload.get("enrolment_id") == session["enrolment_id"]:
            raise ApiProblem(
                422, "reviewer_is_participant", "The reviewer of an artifact is not the participant who made it."
            )
        _gate(connection, session["blueprint_id"], str(payload.get("enrolment_id") or ""), ("buyer", "hiring_reviewer", "operator", "other"))
        try:
            connection.execute(
                """INSERT INTO field_usability_reviews(
                     id, blueprint_id, session_id, enrolment_id, blind_to_method,
                     decision_would_make, fact_to_verify_first, recorded_by)
                   VALUES(?,?,?,?,?,?,?,?)""",
                (
                    _new("fur"),
                    session["blueprint_id"],
                    session_id,
                    payload["enrolment_id"],
                    1 if payload["blind_to_method"] else 0,
                    _text(payload.get("decision_would_make"), "decision_would_make", 1000),
                    _text(payload.get("fact_to_verify_first"), "fact_to_verify_first", 1000),
                    _text(payload.get("recorded_by"), "recorded_by", 120),
                ),
            )
        except sqlite3.IntegrityError as error:
            raise _refusal(error) from error
        return _usability_view(connection, session, True)


# ------------------------------------------------------------ denominators
def _rate(numerator: int, denominator: int) -> dict:
    return {
        "numerator": numerator,
        "denominator": denominator,
        "text": f"{numerator} of {denominator}",
        # A rate is shown beside its counts, and is absent (not zero) over an empty denominator.
        "rate": round(numerator / denominator, 3) if denominator else None,
    }


def _learning_non_return(connection, learning_id: str | None, as_of: str) -> bool:
    """A learner whose learning record was due for return and then declined or went missing.

    Only the events recorded by `as_of` count: a later decline does not rewrite an earlier date.
    """
    if not learning_id:
        return False
    states = [
        row["state"]
        for row in connection.execute(
            "SELECT state, recorded_at FROM learning_events WHERE learning_id=? ORDER BY seq",
            (learning_id,),
        ).fetchall()
        if _counted(row["recorded_at"], as_of)
    ]
    return "due_for_return" in states and bool(states) and states[-1] in ("declined", "missing")


def _learning_section(connection, blueprint_id: str, enrolled: list, events: dict, as_of: str) -> dict:
    current_first = _current_ids(connection, "field_first_day", blueprint_id, as_of)
    current_transfer = _current_ids(connection, "field_transfer_attempts", blueprint_id, as_of)
    owners = _grade_owners(connection, blueprint_id, current_first, current_transfer)
    assessed = unaided_passes = independent_passes = help_used = 0
    due = returned = non_returns = due_open = not_yet_due = 0
    retention_assessed = retention_passes = not_independent = not_graded = first_day_recorded = 0
    qualified = qualified_passes = 0
    excluded: dict[str, int] = {}
    for person in enrolled:
        first = None
        for row in connection.execute(
            "SELECT * FROM field_first_day WHERE enrolment_id=? ORDER BY recorded_at, rowid", (person["id"],)
        ).fetchall():
            if row["id"] in current_first and _counted(row["recorded_at"], as_of):
                first = row
                break
        if first is None:
            continue
        first_day_recorded += 1
        standing = assessment_standing(connection, first["protocol_assessment_id"], as_of=as_of, owners=owners)
        if standing is not None:
            assessed += 1
            if standing["passed"]:
                unaided_passes += 1
                if standing["reviewer_role"] == "independent":
                    independent_passes += 1
        if json.loads(first["help_used_json"]):
            help_used += 1
        attempts = [
            row
            for row in connection.execute(
                """SELECT t.* FROM field_transfer_attempts t JOIN field_first_day d ON d.id=t.first_day_id
                   WHERE d.enrolment_id=? AND d.case_key=? ORDER BY t.rowid""",
                (first["enrolment_id"], first["case_key"]),
            ).fetchall()
            if row["id"] in current_transfer and _counted(row["attempted_at"], as_of)
        ]
        nonreturn = "did_not_return" in events.get(person["id"], set()) or _learning_non_return(
            connection, person["learning_id"], as_of
        )
        if not (first["return_due_on"] <= as_of or attempts or nonreturn):
            not_yet_due += 1
            continue
        due += 1  # a non-return is still due: it stays in the denominator
        if attempts:
            returned += 1
            # The first distinct task is the transfer endpoint; a later
            # retest cannot silently replace it. Follow amendments to it.
            first_task = connection.execute(
                """SELECT t.transfer_case_key FROM field_transfer_attempts t JOIN field_first_day d ON d.id=t.first_day_id
                   WHERE d.enrolment_id=? AND d.case_key=? AND substr(t.recorded_at,1,10)<=?
                   AND substr(t.attempted_at,1,10)<=? ORDER BY t.rowid LIMIT 1""",
                (first["enrolment_id"],first["case_key"],as_of,as_of),
            ).fetchone()
            primary = next(t for t in attempts if t["transfer_case_key"] == first_task["transfer_case_key"])
            grade = assessment_standing(connection,primary["protocol_assessment_id"],as_of=as_of,owners=owners)
            check = qualification(connection,primary,grade,first=first,as_of=as_of)
            qualified += int(check["assessed"])
            qualified_passes += int(check["passed"])
            for reason in check["reasons"]:
                excluded[reason] = excluded.get(reason,0) + 1
            outcome = transfer_result(connection, attempts[-1], first=first, as_of=as_of, owners=owners)["result"]
            if outcome in ("passed", "not passed"):
                retention_assessed += 1
                if outcome == "passed":
                    retention_passes += 1
            elif outcome == "not independent":
                not_independent += 1
            else:
                not_graded += 1
        elif nonreturn:
            non_returns += 1
        else:
            due_open += 1
    return {
        "first_day": {
            "recorded": first_day_recorded,
            "assessed": assessed,
            "unaided_passes": unaided_passes,
            "independent_passes": independent_passes,
            "help_used": help_used,
            "passes_over_enrolled": _rate(unaided_passes, len(enrolled)),
            "passes_over_assessed": _rate(unaided_passes, assessed),
            "enrolled_not_assessed": len(enrolled) - assessed,
        },
        "qualified_retention": {
            "version": "transfer/2", "due": due, "returned": returned, "non_returns": non_returns,
            "due_open": due_open, "returned_unqualified": returned - qualified, "assessed": qualified,
            "passes": qualified_passes, "failures": qualified - qualified_passes,
            "passes_over_due": _rate(qualified_passes,due),
            "passes_over_assessed": _rate(qualified_passes,qualified),
            "excluded_reasons": excluded,
        },
        "retention": {
            "due": due,
            "not_yet_due": not_yet_due,
            "returned": returned,
            "non_returns": non_returns,
            "due_open": due_open,
            "assessed": retention_assessed,
            "passes": retention_passes,
            "returned_not_independent": not_independent,
            "returned_not_graded": not_graded,
            "passes_over_due": _rate(retention_passes, due),
            "passes_over_assessed": _rate(retention_passes, retention_assessed),
        },
    }


def _cohort_report(connection, cohort, as_of: str) -> dict:
    enrolments = [
        row
        for row in connection.execute(
            "SELECT * FROM field_enrolments WHERE cohort_id=? ORDER BY enrolled_at, rowid",
            (cohort["id"],),
        ).fetchall()
        if _counted(row["enrolled_at"], as_of)
    ]
    real = [row for row in enrolments if not row["synthetic"]]
    events: dict[str, set[str]] = {}
    for row in connection.execute(
        "SELECT enrolment_id, kind, recorded_at FROM field_enrolment_events WHERE blueprint_id=?",
        (cohort["blueprint_id"],),
    ).fetchall():
        if _counted(row["recorded_at"], as_of):
            events.setdefault(row["enrolment_id"], set()).add(row["kind"])
    # Everyone who consented and was not found ineligible is enrolled; a person whose
    # eligibility is still unknown stays in (the larger denominator is the cautious one).
    enrolled = [row for row in real if row["consent"] == "granted" and row["eligibility"] != "ineligible"]
    report: dict = {
        "cohort": _cohort_view(cohort),
        "approached": len(real),
        "consented": sum(1 for row in real if row["consent"] == "granted"),
        "refused": sum(1 for row in real if row["consent"] == "declined"),
        "consent_not_recorded": sum(1 for row in real if row["consent"] == "not_recorded"),
        "ineligible": sum(1 for row in real if row["eligibility"] == "ineligible"),
        "eligibility_unknown": sum(1 for row in real if row["eligibility"] == "unknown"),
        "enrolled": len(enrolled),
        "withdrew": sum(1 for row in enrolled if "withdrew" in events.get(row["id"], ())),
        "no_show": sum(1 for row in enrolled if "no_show" in events.get(row["id"], ())),
        "rehearsal_excluded": len(enrolments) - len(real),
        "as_of": as_of,
    }
    if cohort["kind"] == "learning":
        report.update(_learning_section(connection, cohort["blueprint_id"], enrolled, events, as_of))
    elif cohort["kind"] == "usability":
        current = _current_ids(connection, "field_usability_sessions", cohort["blueprint_id"], as_of)
        sessions = [
            row
            for person in enrolled
            for row in connection.execute(
                "SELECT * FROM field_usability_sessions WHERE enrolment_id=?", (person["id"],)
            ).fetchall()
            if row["id"] in current and _counted(row["recorded_at"], as_of)
        ]
        counts = {key: sum(1 for row in sessions if row["outcome"] == key) for key in ("completed", "assisted", "abandoned")}
        report["usability"] = {
            "sessions": len(sessions),
            **counts,
            "enrolled_without_session": len(enrolled) - len(sessions),
            "completed_over_enrolled": _rate(counts["completed"], len(enrolled)),
        }
    elif cohort["kind"] == "interview":
        current = _current_ids(connection, "field_interviews", cohort["blueprint_id"], as_of)
        interviews = [
            row
            for person in enrolled
            for row in connection.execute(
                "SELECT * FROM field_interviews WHERE enrolment_id=?", (person["id"],)
            ).fetchall()
            if row["id"] in current and _counted(row["recorded_at"], as_of)
        ]
        report["interview"] = {
            "interviews": len(interviews),
            "enrolled_without_interview": len(enrolled) - len(interviews),
        }
    elif cohort["kind"] == "field_use":
        current = _current_ids(connection, "field_use_decisions", cohort["blueprint_id"], as_of)
        rows = [
            row
            for person in enrolled
            for row in connection.execute(
                "SELECT * FROM field_use_decisions WHERE enrolment_id=?", (person["id"],)
            ).fetchall()
            if row["id"] in current and _counted(row["recorded_at"], as_of)
        ]
        report["field_use"] = {
            "decisions": len(rows),
            **{key: sum(1 for row in rows if row["decision"] == key) for key in DECISIONS},
            "enrolled_without_decision": len(enrolled) - len({row["enrolment_id"] for row in rows}),
        }
    elif cohort["kind"] == "destination":
        current = _current_ids(connection, "field_destination_proofs", cohort["blueprint_id"], as_of)
        rows = [
            row
            for person in enrolled
            for row in connection.execute(
                "SELECT * FROM field_destination_proofs WHERE enrolment_id=?", (person["id"],)
            ).fetchall()
            if row["id"] in current and _counted(row["recorded_at"], as_of)
        ]
        outcomes: dict[str, int] = {}
        for row in rows:
            key = f"{row['destination']}:{row['outcome']}"
            outcomes[key] = outcomes.get(key, 0) + 1
        report["destination"] = {
            "proofs": len(rows),
            "outcomes": outcomes,
            "enrolled_without_proof": len(enrolled) - len(rows),
        }
    return report


UNKNOWN_EVENT_PERIOD = "unknown"
PERIOD_BASIS = "month the event happened (occurred_on)"
PERIOD_BASIS_UNKNOWN = "event date unknown: the record states none, so it is not assigned a month"


def _pilots_and_cash(connection, blueprint_id: str, as_of: str | None = None) -> tuple[dict, list[dict]]:
    """Pilot chains and cash buckets as they stood on `as_of` (a YYYY-MM-DD day).

    A record counts only if its event date (`occurred_on`) AND the day it was entered are on
    or before `as_of`, so a back-dated entry made later never changes an earlier report. A
    record with no stated event date cannot be placed by it, so it is admitted by the
    day it was entered and reported in the `unknown` bucket, never assigned a month."""
    rows = connection.execute(
        """SELECT engagement_id, seq, kind, amount_minor, currency, synthetic, created_at,
                  occurred_on
             FROM commercial_artifacts WHERE blueprint_id=? AND track='buyer'
             ORDER BY engagement_id, seq""",
        (blueprint_id,),
    ).fetchall()
    engagements: dict[str, list[sqlite3.Row]] = {}
    for row in rows:
        if as_of is not None and (
            (row["occurred_on"] or row["created_at"])[:10] > as_of or row["created_at"][:10] > as_of
        ):
            continue
        engagements.setdefault(row["engagement_id"], []).append(row)
    pilots = {
        "offered": 0,
        "started": 0,
        "declined": 0,
        "no_response": 0,
        "offered_open": 0,
        "synthetic_excluded": 0,
    }
    unknown_dates = 0
    cash: dict[tuple[str, str], dict[str, int]] = {}
    for chain in engagements.values():
        if chain[0]["synthetic"]:
            pilots["synthetic_excluded"] += 1
            continue
        kinds = [row["kind"] for row in chain]
        if "scoped_offer" in kinds:
            pilots["offered"] += 1
            if "signed_order" in kinds:
                pilots["started"] += 1
            elif kinds[-1] == "declined":
                pilots["declined"] += 1
            elif kinds[-1] == "no_response":
                pilots["no_response"] += 1
            else:
                pilots["offered_open"] += 1
        for row in chain:
            if row["kind"] in ("invoice", "cash_receipt", "refund") and row["amount_minor"]:
                if row["synthetic"]:
                    # A rehearsal record states no real money, whatever chain it sits in: it is
                    # listed apart and adds nothing to a real total.
                    pilots["synthetic_excluded"] += 1
                    continue
                # The EVENT period: the month the invoice, payment or refund happened, not
                # the month it was typed in. A row with no stated event date (written before
                # schema 37) is never given its entry month; it is its own bucket.
                period = row["occurred_on"][:7] if row["occurred_on"] else UNKNOWN_EVENT_PERIOD
                unknown_dates += period == UNKNOWN_EVENT_PERIOD
                bucket = cash.setdefault((row["currency"], period), {"invoiced": 0, "collected": 0, "refunded": 0})
                key = {"invoice": "invoiced", "cash_receipt": "collected", "refund": "refunded"}[row["kind"]]
                bucket[key] += int(row["amount_minor"])
    pilots["started_over_offered"] = _rate(pilots["started"], pilots["offered"])
    pilots["cash_event_date_unknown"] = unknown_dates
    cash_rows = [
        {
            "currency": currency,
            "period": period,
            "period_basis": PERIOD_BASIS_UNKNOWN if period == UNKNOWN_EVENT_PERIOD else PERIOD_BASIS,
            "event_date_known": period != UNKNOWN_EVENT_PERIOD,
            "invoiced_minor": str(bucket["invoiced"]),
            "collected_minor": str(bucket["collected"]),
            "refunded_minor": str(bucket["refunded"]),
            "net_collected_minor": str(bucket["collected"] - bucket["refunded"]),
        }
        for (currency, period), bucket in sorted(cash.items())
    ]
    return pilots, cash_rows


def _trial_counts(connection, blueprint_id: str, as_of: str | None = None) -> dict:
    """Independence is counted from the standing review events, never from the gate state.

    An operator's own review is not an independent one, so an operator's inconclusive review
    is not "independently reviewed"; an independent rejection is the clearest negative result
    and is counted as one, not left in `disputed` uncounted.
    """
    trials = connection.execute(
        "SELECT id, operator_verdict FROM trials WHERE blueprint_id=? AND basis='live_trial'"
        " AND (? IS NULL OR substr(created_at,1,10) <= ?)",
        (blueprint_id, as_of, as_of),
    ).fetchall()
    states: dict[str, int] = {}
    positive = negative = pending = inconclusive = 0
    for trial in trials:
        state = trial_gate(connection, trial["id"])["state"]
        states[state] = states.get(state, 0) + 1
        decisions = standing_reviews(connection, trial["id"], as_of)
        independent = [
            review
            for reviews in decisions.values()
            for review in reviews
            if review["independence"] == "checked"
        ]
        if any(review["decision"] == "rejected" for review in independent):
            negative += 1
        elif any(review["decision"] == "inconclusive" for review in independent):
            inconclusive += 1
        elif independently_accepted(decisions):
            if trial["operator_verdict"] == "retain":
                positive += 1
            elif trial["operator_verdict"] in ("retire", "revise"):
                negative += 1
            else:
                pending += 1
    reviewed = positive + negative + pending
    return {
        "eligible_live_trials": len(trials),
        "states": states,
        "independently_reviewed_positive": positive,
        "independently_reviewed_negative": negative,
        "independently_reviewed_verdict_pending": pending,
        "independently_reviewed_inconclusive": inconclusive,
        "reviewed_over_eligible": _rate(reviewed + inconclusive, len(trials)),
        "mapping": (
            "positive = retain; negative = revise, retire or an independent rejection; "
            "inconclusive is its own review decision, counted only when the standing review "
            "is independent"
        ),
    }


def denominators(db, blueprint_id: str, as_of: str | None = None) -> dict:
    """The UX-12 report: counts first, rates beside them, and nobody dropped.

    First-day passes are shown over everyone enrolled and over everyone assessed;
    retention passes over everyone due (the non-returns included) and over everyone
    assessed on return; pilot starts over offers (declines and silences included); cash by
    currency and period; independently reviewed trials over eligible trials.

    `as_of` is the date the report is counted on: a record entered (an enrolment, a first-day
    record, an event, a trial, a review) or dated (an event, a transfer attempt) after it
    contributes to nothing, so a back-dated entry never changes an earlier report. (A trial's
    gate state and operator verdict are read as stored now, not as they stood on that date.)
    """
    today = _day(as_of, "as_of") if as_of else _now()[:10]
    with db.connection() as connection:
        _blueprint_or_404(connection, blueprint_id)
        cohorts = connection.execute(
            "SELECT * FROM field_cohorts WHERE blueprint_id=? ORDER BY created_at, rowid", (blueprint_id,)
        ).fetchall()
        pilots, cash = _pilots_and_cash(connection, blueprint_id, today)
        return {
            "as_of": today,
            "cohorts": [_cohort_report(connection, cohort, today) for cohort in cohorts],
            "pilots": pilots,
            "cash": cash,
            "cash_period_basis": PERIOD_BASIS,
            "cash_event_date_unknown": pilots["cash_event_date_unknown"],
            "trials": _trial_counts(connection, blueprint_id, today),
            "claim_limits": list(CLAIM_LIMITS),
        }


def overview(db, blueprint_id: str, as_of: str | None = None) -> dict:
    """Everything the field panel shows, in one read."""
    with db.connection() as connection:
        _blueprint_or_404(connection, blueprint_id)

        def rows(table: str, order: str = "recorded_at, rowid"):
            return connection.execute(
                f"SELECT * FROM {table} WHERE blueprint_id=? ORDER BY {order}", (blueprint_id,)
            ).fetchall()

        interview_current = _current_ids(connection, "field_interviews", blueprint_id)
        interviews = [_interview_view(connection, row, row["id"] in interview_current) for row in rows("field_interviews")]
        first_current = _current_ids(connection, "field_first_day", blueprint_id)
        transfer_current = _current_ids(connection, "field_transfer_attempts", blueprint_id)
        owners = _grade_owners(connection, blueprint_id, first_current, transfer_current)
        use_current = _current_ids(connection, "field_use_decisions", blueprint_id)
        proof_current = _current_ids(connection, "field_destination_proofs", blueprint_id)
        usability_current = _current_ids(connection, "field_usability_sessions", blueprint_id)
        data = {
            "cohorts": [_cohort_view(row) for row in rows("field_cohorts", "created_at, rowid")],
            "enrolments": [_enrolment_view(connection, row) for row in rows("field_enrolments", "enrolled_at, rowid")],
            "interviews": interviews,
            "exceptions": _exceptions(connection, blueprint_id, interviews),
            "first_day": [
                _first_day_view(connection, row, row["id"] in first_current, owners=owners)
                for row in rows("field_first_day")
            ],
            "transfers": [
                _transfer_view(connection, row, row["id"] in transfer_current, owners=owners)
                for row in rows("field_transfer_attempts")
            ],
            "use_decisions": [_use_decision_view(connection, row, row["id"] in use_current) for row in rows("field_use_decisions")],
            "destination_proofs": [_proof_view(connection, row, row["id"] in proof_current) for row in rows("field_destination_proofs")],
            "usability": [_usability_view(connection, row, row["id"] in usability_current) for row in rows("field_usability_sessions")],
        }
    data["denominators"] = denominators(db, blueprint_id, as_of)
    return data


# ------------------------------------------------------------------- routes
@router.post("/blueprints/{blueprint_id}/field/cohorts", status_code=201)
def post_cohort(blueprint_id: str, payload: CohortIn, request: Request) -> dict:
    return create_cohort(_db(request), blueprint_id, payload.model_dump())


@router.post("/blueprints/{blueprint_id}/field/enrolments", status_code=201)
def post_enrolment(blueprint_id: str, payload: EnrolmentIn, request: Request) -> dict:
    return create_enrolment(_db(request), blueprint_id, payload.model_dump())


@router.post("/field/enrolments/{enrolment_id}/events", status_code=201)
def post_enrolment_event(enrolment_id: str, payload: EnrolmentEventIn, request: Request) -> dict:
    return record_enrolment_event(_db(request), enrolment_id, payload.model_dump())


@router.post("/blueprints/{blueprint_id}/field/interviews", status_code=201)
def post_interview(blueprint_id: str, payload: InterviewIn, request: Request) -> dict:
    return record_interview(_db(request), blueprint_id, payload.model_dump())


@router.post("/field/interviews/{interview_id}/cases", status_code=201)
def post_interview_case(interview_id: str, payload: InterviewCaseIn, request: Request) -> dict:
    return add_interview_case(_db(request), interview_id, payload.model_dump())


@router.post("/field/interviews/{interview_id}/accounts", status_code=201)
def post_account(interview_id: str, payload: AccountIn, request: Request) -> dict:
    return record_account(_db(request), interview_id, payload.model_dump())


@router.post("/blueprints/{blueprint_id}/field/account-disagreements", status_code=201)
def post_disagreement(blueprint_id: str, payload: DisagreementIn, request: Request) -> dict:
    return record_disagreement(_db(request), blueprint_id, payload.model_dump())


@router.post("/blueprints/{blueprint_id}/field/first-day", status_code=201)
def post_first_day(blueprint_id: str, payload: FirstDayIn, request: Request) -> dict:
    return record_first_day(_db(request), blueprint_id, payload.model_dump())


@router.post("/blueprints/{blueprint_id}/field/transfers", status_code=201)
def post_transfer(blueprint_id: str, payload: TransferIn, request: Request) -> dict:
    return record_transfer(_db(request), blueprint_id, payload.model_dump())


@router.post("/field/transfers/{transfer_id}/changes", status_code=201)
def post_transfer_change(transfer_id: str, payload: TransferChangeIn, request: Request) -> dict:
    return record_transfer_change(_db(request), transfer_id, payload.model_dump())


@router.post("/blueprints/{blueprint_id}/field/use-decisions", status_code=201)
def post_use_decision(blueprint_id: str, payload: UseDecisionIn, request: Request) -> dict:
    return record_use_decision(_db(request), blueprint_id, payload.model_dump())


@router.post("/blueprints/{blueprint_id}/field/destination-proofs", status_code=201)
def post_destination_proof(blueprint_id: str, payload: DestinationProofIn, request: Request) -> dict:
    return record_destination_proof(_db(request), blueprint_id, payload.model_dump())


@router.post("/blueprints/{blueprint_id}/field/usability", status_code=201)
def post_usability(blueprint_id: str, payload: UsabilityIn, request: Request) -> dict:
    return record_usability(_db(request), blueprint_id, payload.model_dump())


@router.post("/field/usability/{session_id}/reviews", status_code=201)
def post_usability_review(session_id: str, payload: UsabilityReviewIn, request: Request) -> dict:
    return record_usability_review(_db(request), session_id, payload.model_dump())


@router.get("/blueprints/{blueprint_id}/field")
def get_field(blueprint_id: str, request: Request, as_of: str | None = None) -> dict:
    return overview(_db(request), blueprint_id, as_of)


@router.get("/blueprints/{blueprint_id}/field/denominators")
def get_denominators(blueprint_id: str, request: Request, as_of: str | None = None) -> dict:
    return denominators(_db(request), blueprint_id, as_of)


__all__ = [
    "assessment_standing",
    "create_cohort",
    "create_enrolment",
    "denominators",
    "overview",
    "record_account",
    "record_destination_proof",
    "record_disagreement",
    "record_enrolment_event",
    "record_first_day",
    "record_interview",
    "record_transfer",
    "record_transfer_change",
    "record_usability",
    "record_usability_review",
    "record_use_decision",
    "transfer_result",
]
