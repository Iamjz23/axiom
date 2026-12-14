"""Routes for the PROOF-1 records (W3a).

The request models are strict and forbid unknown fields, like the rest of the API.
An exact figure is an integer or a decimal string, never a float (a float is not
exact), so a JSON number with a fraction is a 422 rather than a rounded value.
"""

from __future__ import annotations

from typing import Literal

from fastapi import APIRouter, Request
from pydantic import Field

from . import engagements, ledger, offers, proof, protocol
from .schemas import StrictModel

router = APIRouter(prefix="/api")


def _db(request: Request):
    return request.app.state.database


Exact = int | str


class DefinitionIn(StrictModel):
    definition_key: str = Field(min_length=1, max_length=80)
    kind: Literal[
        "cash_collected",
        "customer_time",
        "handling_time",
        "calendar_delay",
        "contribution",
        "conversion",
        "throughput",
    ]
    unit: str | None = Field(default=None, max_length=60)
    minor_currency: str | None = Field(default=None, min_length=3, max_length=3)
    direction: Literal["higher_is_better", "lower_is_better", "neutral"]
    eligible_population: str = Field(min_length=1, max_length=500)
    aggregation: Literal["sum", "mean", "median", "count", "ratio", "min", "max"] | None = None
    inclusion: str = Field(min_length=1, max_length=500)
    exclusion: str = Field(default="", max_length=500)
    time_window: str = Field(min_length=1, max_length=200)
    missing_data: Literal[
        "exclude_and_report", "report_unknown", "carry_forward", "fail_measurement"
    ]
    created_by: str | None = Field(default=None, max_length=120)


class SourceRef(StrictModel):
    source_id: str = Field(min_length=1, max_length=64)
    row_locator: str = Field(min_length=1, max_length=200)


class MeasurementIn(StrictModel):
    definition_id: str = Field(min_length=1, max_length=64)
    role: Literal["baseline", "intervention"]
    period_start: str = Field(min_length=10, max_length=40)
    period_end: str = Field(min_length=10, max_length=40)
    status: Literal["observed", "unknown"] = "observed"
    quantity: Exact | None = None
    numerator: Exact | None = None
    denominator: Exact | None = None
    unknown_reason: str | None = Field(default=None, max_length=500)
    uncertainty_method: str | None = Field(default=None, max_length=120)
    uncertainty_low: Exact | None = None
    uncertainty_high: Exact | None = None
    attribution_limits: str = Field(min_length=1, max_length=1000)
    sources: list[SourceRef] = Field(default_factory=list, max_length=40)
    supersedes_id: str | None = Field(default=None, max_length=64)
    recorded_by: str | None = Field(default=None, max_length=120)
    recorded_by_ref: str | None = Field(default=None, max_length=120)


class ReviewIn(StrictModel):
    subject_type: Literal["trial_measurement", "trial_observation", "commercial_artifact"]
    subject_id: str = Field(min_length=1, max_length=64)
    subject_revision: int | None = Field(default=None, ge=1)
    proposed_verdict: str = Field(min_length=1, max_length=200)
    reviewer_role: Literal["operator", "independent"]
    reviewer: str = Field(min_length=1, max_length=120)
    reviewer_ref: str | None = Field(default=None, max_length=120)
    signed_off_scope: str = Field(min_length=1, max_length=500)
    rationale: str = Field(min_length=1, max_length=2000)
    contrary_evidence: str | None = Field(default=None, max_length=2000)
    decision: Literal["accepted", "rejected", "inconclusive"]
    reproduced_quantity: Exact | None = None
    reproduced_numerator: Exact | None = None
    reproduced_denominator: Exact | None = None
    mismatch_note: str | None = Field(default=None, max_length=500)
    supersedes_review_id: str | None = Field(default=None, max_length=64)


class ArtifactIn(StrictModel):
    """One evidence record. Omit `engagement_id` to start an engagement."""

    track: Literal["buyer", "career"] | None = None
    engagement_id: str | None = Field(default=None, max_length=64)
    kind: Literal[
        "customer_problem",
        "budget_owner_interview",
        "sample_shared",
        "scoped_offer",
        "signed_order",
        "invoice",
        "cash_receipt",
        "refund",
        "submission",
        "sample_reviewed",
        "interview_feedback",
        "invitation",
        "offer",
        "acceptance",
        "no_response",
        "declined",
    ]
    scope: str = Field(min_length=1, max_length=500)
    trial_id: str | None = Field(default=None, max_length=64)
    evidence_source_id: str | None = Field(default=None, max_length=64)
    evidence_label: str | None = Field(default=None, max_length=500)
    permitted_excerpt: str | None = Field(default=None, max_length=1000)
    excerpt_permitted_by: str | None = Field(default=None, max_length=120)
    amount_minor: Exact | None = None
    currency: str | None = Field(default=None, max_length=3)
    synthetic: bool = False
    created_by: str | None = Field(default=None, max_length=120)
    # UX-12: the day the event happened; required for an invoice, a payment and a refund.
    occurred_on: str | None = Field(default=None, max_length=40)
    observed_on: str | None = Field(default=None, max_length=40)


class LedgerEntryIn(StrictModel):
    """A cost or an assumption. There is no field for a total: the ledger is read."""

    entry_kind: Literal["external_cost", "imputed_labor"]
    category: str = Field(min_length=1, max_length=200)
    amount_minor: Exact | None = None
    currency: str = Field(min_length=3, max_length=3)
    incurred_on: str | None = Field(default=None, max_length=40)
    evidence_source_id: str | None = Field(default=None, max_length=64)
    labor_minutes: Exact | None = None
    labor_rate_minor_per_hour: Exact | None = None
    assumption_note: str | None = Field(default=None, max_length=1000)
    paid_costs_include_labor: bool | None = None
    supersedes_id: str | None = Field(default=None, max_length=64)
    correction_reason: str | None = Field(default=None, max_length=1000)
    created_by: str | None = Field(default=None, max_length=120)


class OfferIn(StrictModel):
    shape: Literal["diagnostic", "workflow_fix", "recurring"]
    payer: str = Field(min_length=1, max_length=200)
    paid_unit: str = Field(min_length=1, max_length=200)
    buyer_alternative: str = Field(min_length=1, max_length=500)
    switching_cost: str = Field(min_length=1, max_length=500)
    purchase_authority: str = Field(min_length=1, max_length=500)
    quoted_scope: str = Field(min_length=1, max_length=500)
    kill_question: str = Field(min_length=1, max_length=500)
    fee_minor: Exact | None = None
    currency: str | None = Field(default=None, min_length=3, max_length=3)
    engagement_id: str | None = Field(default=None, max_length=64)
    supersedes_id: str | None = Field(default=None, max_length=64)
    correction_reason: str | None = Field(default=None, max_length=1000)
    created_by: str | None = Field(default=None, max_length=120)


class LearningIn(StrictModel):
    learner: str = Field(min_length=1, max_length=120)
    learner_ref: str | None = Field(default=None, max_length=120)
    case_key: str = Field(min_length=1, max_length=120)
    session_id: str | None = Field(default=None, max_length=80)


class LearningEventIn(StrictModel):
    state: Literal[
        "started",
        "attempted",
        "independently_scored",
        "due_for_return",
        "assessed",
        "declined",
        "missing",
    ]
    attempt_mode: Literal["unaided", "assisted"] | None = None
    due_at: str | None = Field(default=None, max_length=40)
    assessment_id: str | None = Field(default=None, max_length=64)
    note: str | None = Field(default=None, max_length=500)


class DraftCancelIn(StrictModel):
    session_id: str = Field(min_length=1, max_length=80)
    case_key: str | None = Field(default=None, max_length=120)


class FinalizeIn(StrictModel):
    session_id: str = Field(min_length=1, max_length=80)
    case_key: str = Field(min_length=1, max_length=120)
    branch_id: str | None = Field(default=None, max_length=64)
    decision_run_id: str | None = Field(default=None, max_length=64)
    reviewer_role: Literal["self", "operator", "independent", "practitioner"]
    observed_at: str = Field(min_length=10, max_length=40)
    consent: Literal["granted", "not_granted", "not_recorded"]
    evidence_visibility: Literal["private", "shareable", "unknown"]
    prompts: list[str] = Field(default_factory=list, max_length=20)
    expected_version: int | None = Field(default=None, ge=1)
    request_key: str | None = Field(default=None, max_length=80)
    supersedes_id: str | None = Field(default=None, max_length=64)
    recorded_by: str | None = Field(default=None, max_length=120)


class TrialJoinIn(StrictModel):
    trial_id: str = Field(min_length=1, max_length=64)
    joined_by: str | None = Field(default=None, max_length=120)


@router.post("/blueprints/{blueprint_id}/measurement-definitions", status_code=201)
def create_definition(blueprint_id: str, payload: DefinitionIn, request: Request) -> dict:
    return proof.create_definition(_db(request), blueprint_id, payload.model_dump())


@router.get("/blueprints/{blueprint_id}/measurement-definitions")
def list_definitions(blueprint_id: str, request: Request) -> dict:
    return proof.list_definitions(_db(request), blueprint_id)


@router.post("/trials/{trial_id}/measurements", status_code=201)
def record_measurement(trial_id: str, payload: MeasurementIn, request: Request) -> dict:
    return proof.record_measurement(_db(request), trial_id, payload.model_dump())


@router.get("/trials/{trial_id}/measurements")
def list_measurements(trial_id: str, request: Request) -> dict:
    return proof.list_measurements(_db(request), trial_id)


@router.post("/blueprints/{blueprint_id}/reviews", status_code=201)
def record_review(blueprint_id: str, payload: ReviewIn, request: Request) -> dict:
    return proof.record_review(_db(request), blueprint_id, payload.model_dump())


@router.get("/blueprints/{blueprint_id}/reviews")
def list_reviews(blueprint_id: str, request: Request) -> dict:
    filters = {
        "subject_type": request.query_params.get("subject_type"),
        "subject_id": request.query_params.get("subject_id"),
    }
    return proof.list_reviews(_db(request), blueprint_id, filters)


@router.post("/blueprints/{blueprint_id}/artifacts", status_code=201)
def record_artifact(blueprint_id: str, payload: ArtifactIn, request: Request) -> dict:
    return engagements.record_artifact(_db(request), blueprint_id, payload.model_dump())


@router.get("/blueprints/{blueprint_id}/artifacts")
def list_engagements(blueprint_id: str, request: Request) -> dict:
    return engagements.list_engagements(
        _db(request), blueprint_id, request.query_params.get("track")
    )


@router.get("/engagements/{engagement_id}")
def get_engagement(engagement_id: str, request: Request) -> dict:
    return engagements.get_engagement(_db(request), engagement_id)


@router.post("/engagements/{engagement_id}/ledger-entries", status_code=201)
def record_ledger_entry(engagement_id: str, payload: LedgerEntryIn, request: Request) -> dict:
    return ledger.record_entry(_db(request), engagement_id, payload.model_dump())


@router.get("/engagements/{engagement_id}/ledger-entries")
def list_ledger_entries(engagement_id: str, request: Request) -> dict:
    return ledger.list_entries(_db(request), engagement_id)


@router.get("/engagements/{engagement_id}/value-ledger")
def get_value_ledger(engagement_id: str, request: Request) -> dict:
    return ledger.get_ledger(_db(request), engagement_id)


@router.post("/blueprints/{blueprint_id}/offers", status_code=201)
def record_offer(blueprint_id: str, payload: OfferIn, request: Request) -> dict:
    return offers.record_offer(_db(request), blueprint_id, payload.model_dump())


@router.get("/blueprints/{blueprint_id}/offers")
def list_offers(blueprint_id: str, request: Request) -> dict:
    return offers.list_offers(_db(request), blueprint_id)


@router.post("/blueprints/{blueprint_id}/learning-records", status_code=201)
def create_learning_record(blueprint_id: str, payload: LearningIn, request: Request) -> dict:
    return engagements.create_learning_record(_db(request), blueprint_id, payload.model_dump())


@router.get("/blueprints/{blueprint_id}/learning-records")
def list_learning(blueprint_id: str, request: Request) -> dict:
    return engagements.list_learning(_db(request), blueprint_id)


@router.post("/learning-records/{learning_id}/events", status_code=201)
def advance_learning(learning_id: str, payload: LearningEventIn, request: Request) -> dict:
    return engagements.advance_learning(_db(request), learning_id, payload.model_dump())


@router.post("/blueprints/{blueprint_id}/protocol-session/cancel")
def cancel_protocol_draft(blueprint_id: str, payload: DraftCancelIn, request: Request) -> dict:
    return protocol.cancel_draft(_db(request), blueprint_id, payload.session_id, payload.case_key)


@router.post("/blueprints/{blueprint_id}/protocol-assessments", status_code=201)
def finalize_protocol_session(blueprint_id: str, payload: FinalizeIn, request: Request) -> dict:
    return protocol.finalize_session(_db(request), blueprint_id, payload.model_dump())


@router.get("/blueprints/{blueprint_id}/protocol-assessments")
def list_protocol_assessments(blueprint_id: str, request: Request) -> dict:
    filters = {
        "session_id": request.query_params.get("session_id"),
        "case_key": request.query_params.get("case_key"),
    }
    return protocol.list_assessments(_db(request), blueprint_id, filters)


@router.post("/protocol-assessments/{assessment_id}/trial-links", status_code=201)
def join_protocol_assessment_to_trial(
    assessment_id: str, payload: TrialJoinIn, request: Request
) -> dict:
    return protocol.join_trial(_db(request), assessment_id, payload.model_dump())
