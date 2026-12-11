"""D-72: the HTTP surface for friction records and information purchases.

A friction record is one dated observation, its information purchase is the next
question worth buying, and the three alternatives are derived from both. This
module adds three routes under the notebook that owns the record:

* `POST /api/blueprints/{blueprint_id}/friction-records` - record one friction
  observation with its purchase(s);
* `GET /api/blueprints/{blueprint_id}/friction-records` - list this notebook's
  packets, newest first; and
* `GET /api/blueprints/{blueprint_id}/friction-records/{record_id}` - one packet.

Ownership is by construction: every path starts at the notebook, so another
notebook's record is simply not there (404), never a 403 that admits it exists.
Validation belongs to `axiom.friction`, and the store turns its refusal into a
422. Nothing here calls a model.

Register this router in `api/axiom/main.py` with the one line::

    from .friction_api import router as friction_router
    ...
    app.include_router(friction_router)

The router uses `prefix="/api"` like `proof_routes` and `drawer`.
"""

from __future__ import annotations

from typing import Literal

from fastapi import APIRouter, Request
from pydantic import AliasChoices, Field

from . import store
from .schemas import StrictModel

router = APIRouter(prefix="/api")


def _db(request: Request):
    return request.app.state.database


class CandidateOutcomeIn(StrictModel):
    """One possible answer, its stated prior and what it would swing."""

    outcome: str = Field(min_length=1, max_length=1000)
    # Optional: an estimate is deferred until evidence supports it. State a probability for
    # every outcome or for none; when stated, the swing it weights is required.
    probability_bps: int | None = Field(default=None, ge=0, le=10_000)
    decision_swing_cents: int | None = None
    # How this answer changes the next action.
    changes_next_action: str | None = Field(default=None, min_length=1, max_length=1000)


class InformationPurchaseIn(StrictModel):
    """The next question worth buying, with its cost and possible answers."""

    # Optional on the wire: the panel's one purchase names the answerer, cost,
    # outcomes and next action; the store derives a question from the task when
    # this is omitted. A caller may state a more specific one.
    question: str | None = Field(default=None, max_length=1000)
    answerer: str = Field(min_length=1, max_length=1000)
    evidence_cost_minutes: int = Field(gt=0, le=100_000)
    loaded_rate_cents_per_hour: int = Field(
        default=store.FRICTION_DEFAULT_RATE_CENTS_PER_HOUR, ge=0, le=1_000_000
    )
    candidate_outcomes: list[CandidateOutcomeIn] = Field(min_length=1, max_length=20)
    next_action: str = Field(min_length=1, max_length=1000)


class FrictionRecordIn(StrictModel):
    """One dated observation of friction, with the rival still named."""

    actor: str = Field(min_length=1, max_length=200)
    # The storage names are case_ref, paid_by, observed_on and rival; the D-72
    # dataclass calls them case, who_paid, event_time and possible_rival. Accept
    # either spelling on the wire and store one name.
    case_ref: str = Field(
        validation_alias=AliasChoices("case_ref", "case"), min_length=1, max_length=500
    )
    task: str = Field(min_length=1, max_length=500)
    consequence: str = Field(min_length=1, max_length=1000)
    paid_by: str = Field(
        validation_alias=AliasChoices("paid_by", "who_paid"), min_length=1, max_length=200
    )
    source_version: str = Field(min_length=1, max_length=200)
    observed_on: str = Field(
        validation_alias=AliasChoices("observed_on", "event_time"),
        min_length=10,
        max_length=40,
    )
    observation_type: Literal["observed", "reported", "assumed", "measured"]
    rival: str = Field(
        validation_alias=AliasChoices("rival", "possible_rival"),
        min_length=1,
        max_length=1000,
    )
    # D-72: no observation is recorded without the permission of a named person.
    # Empty reaches the store, which refuses it with the permission_required code;
    # a missing field is still a schema-level 422.
    permitted_by: str = Field(max_length=200)
    # Step 1 of the handbook's friction method; all optional, and the packet lists what is missing.
    cost_category: Literal[
        "avoidable_rework", "waiting", "unserved_demand", "compliance_hold", "discretionary_preference"
    ] | None = None
    observed_numerator: int | None = Field(default=None, ge=0, le=1_000_000_000)
    observed_denominator: int | None = Field(default=None, ge=1, le=1_000_000_000)
    observed_period: str | None = Field(default=None, min_length=1, max_length=200)
    incident_ref: str | None = Field(default=None, min_length=1, max_length=200)
    incident_kind: Literal["buyer", "incident"] | None = None
    purchases: list[InformationPurchaseIn] = Field(
        default_factory=list, max_length=store.FRICTION_MAX_PURCHASES
    )


@router.post("/blueprints/{blueprint_id}/friction-records", status_code=201)
def create_friction_record(
    blueprint_id: str, payload: FrictionRecordIn, request: Request
) -> dict:
    return store.create_friction_record(_db(request), blueprint_id, payload.model_dump())


@router.get("/blueprints/{blueprint_id}/friction-records")
def list_friction_records(blueprint_id: str, request: Request) -> dict:
    return store.list_friction_records(_db(request), blueprint_id)


@router.get("/blueprints/{blueprint_id}/friction-records/{record_id}")
def get_friction_record(blueprint_id: str, record_id: str, request: Request) -> dict:
    return store.get_friction_record(_db(request), blueprint_id, record_id)
