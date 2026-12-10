"""W6b / M5.2: the durable failure-seeking loop (drift D-41).

The loop itself runs in the client against one frozen baseline; this module is the
record it must not lose across a reload. A run names the baseline it replayed
against, stores that baseline's bytes with a server-computed digest, and keeps a
settlement ledger in which a replay is charged at most once.

Ownership is by construction: every path starts at the notebook, so a run of
another blueprint is simply not there (404), never a 403 that admits it exists.
"""

from __future__ import annotations

from typing import Any, Literal

from fastapi import APIRouter, Request
from pydantic import Field

from . import store
from .schemas import StrictModel

router = APIRouter(prefix="/api")


def _db(request: Request):
    return request.app.state.database


class LoopBudgetIn(StrictModel):
    max_replays: int = Field(ge=0, le=1000)
    max_minutes: float = Field(ge=0, le=100_000)


class LoopMetricsIn(StrictModel):
    # Strict mode: a float field would reject 5, and the client sends whole minutes.
    units: int | float | None = None
    minutes: int | float | None = Field(default=None, ge=0)


class LoopProposalIn(StrictModel):
    proposal_id: str = Field(min_length=1, max_length=80)
    # The round the settlement belongs to; the advance route stamps its own round.
    round: int = Field(default=1, ge=1, le=store.LOOP_MAX_ROUNDS)
    title: str = Field(min_length=1, max_length=200)
    semantic_fingerprint: str = Field(min_length=1, max_length=160)
    # A revision names both its parent and the failure it answers, or neither.
    parent_proposal_id: str | None = Field(default=None, max_length=80)
    addresses: str | None = Field(default=None, max_length=500)
    status: Literal[
        "pending",
        "accepted",
        "rejected",
        "dominated",
        "unresolved",
        "blocked_pending_evidence",
    ] = "pending"
    reason: str = Field(default="", max_length=1000)
    hard_failure: str | None = Field(default=None, max_length=1000)
    blocked_on: list[str] = Field(default_factory=list, max_length=20)
    counterexamples: list[str] = Field(default_factory=list, max_length=40)
    new_costs: list[str] = Field(default_factory=list, max_length=40)
    metrics: LoopMetricsIn | None = None
    cost_minutes: float = Field(default=0, ge=0, le=100_000)
    charged: bool | None = None


class LoopRunIn(StrictModel):
    branch_id: str = Field(min_length=1, max_length=64)
    # The caller's name for the frozen baseline (a decision run id, a branch@rev, a token).
    baseline_run_id: str = Field(min_length=1, max_length=120)
    # The frozen baseline itself: what the rounds replayed against, not the live graph.
    baseline: dict[str, Any]
    objective: str = Field(min_length=1, max_length=500)
    policy_version: str = Field(default=store.LOOP_POLICY_VERSION, min_length=1, max_length=40)
    max_proposals: int = Field(ge=1, le=store.LOOP_MAX_PROPOSALS)
    max_rounds: int = Field(ge=1, le=store.LOOP_MAX_ROUNDS)
    budget: LoopBudgetIn
    semantic_fingerprint: str = Field(min_length=1, max_length=160)
    status: Literal["running", "paused", "stopped", "done", "no_acceptable_redesign"] = "running"
    stopping_reason: str | None = Field(default=None, max_length=1000)
    parent_proposal_id: str | None = Field(default=None, max_length=80)
    counterexamples: list[str] = Field(default_factory=list, max_length=40)
    new_costs: list[str] = Field(default_factory=list, max_length=40)
    unresolved_evidence: list[str] = Field(default_factory=list, max_length=40)
    round: int = Field(default=1, ge=1, le=store.LOOP_MAX_ROUNDS)
    proposals: list[LoopProposalIn] = Field(default_factory=list, max_length=store.LOOP_MAX_PROPOSALS)
    run_id: str | None = Field(default=None, min_length=1, max_length=80)


class LoopAdvanceIn(StrictModel):
    """One round: the verdicts it settles and the state the run is left in.

    A resume may restate the budget it is advancing under. The run's budget is
    frozen with its baseline, so the server accepts only that value and returns
    it: the screen cannot promise a round the ledger will refuse. A different
    budget is a new run, not a resume. Omitting it keeps the stored budget.
    """

    round: int = Field(ge=1, le=store.LOOP_MAX_ROUNDS)
    status: Literal["running", "paused", "stopped", "done", "no_acceptable_redesign"]
    budget: LoopBudgetIn | None = None
    stopping_reason: str | None = Field(default=None, max_length=1000)
    parent_proposal_id: str | None = Field(default=None, max_length=80)
    semantic_fingerprint: str | None = Field(default=None, min_length=1, max_length=160)
    counterexamples: list[str] | None = Field(default=None, max_length=40)
    new_costs: list[str] | None = Field(default=None, max_length=40)
    unresolved_evidence: list[str] | None = Field(default=None, max_length=40)
    proposals: list[LoopProposalIn] = Field(default_factory=list, max_length=store.LOOP_MAX_PROPOSALS)


class LoopStopIn(StrictModel):
    reason: str = Field(min_length=1, max_length=300)


@router.post("/blueprints/{blueprint_id}/loop-runs", status_code=201)
def create_loop_run(blueprint_id: str, payload: LoopRunIn, request: Request) -> dict:
    return store.create_loop_run(_db(request), blueprint_id, payload.model_dump())


@router.get("/blueprints/{blueprint_id}/loop-runs")
def list_loop_runs(blueprint_id: str, request: Request, limit: int = 50) -> dict:
    return store.list_loop_runs(_db(request), blueprint_id, limit)


@router.get("/blueprints/{blueprint_id}/loop-runs/{run_id}")
def read_loop_run(blueprint_id: str, run_id: str, request: Request) -> dict:
    return store.get_loop_run(_db(request), blueprint_id, run_id)


@router.post("/blueprints/{blueprint_id}/loop-runs/{run_id}/advance")
def advance_loop_run(blueprint_id: str, run_id: str, payload: LoopAdvanceIn, request: Request) -> dict:
    return store.advance_loop_run(_db(request), blueprint_id, run_id, payload.model_dump())


@router.post("/blueprints/{blueprint_id}/loop-runs/{run_id}/stop")
def stop_loop_run(blueprint_id: str, run_id: str, payload: LoopStopIn, request: Request) -> dict:
    return store.stop_loop_run(_db(request), blueprint_id, run_id, payload.model_dump())
