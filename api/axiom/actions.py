"""Five bounded actions: strict request/response contracts, budget, previews only.

A request never mutates a branch. It may cite only a source span that belongs
to the same blueprint, and the server checks the exact quoted characters. An
invalid provider response falls back to a labeled local template; both paths
leave the graph untouched.
"""

from __future__ import annotations

import hashlib
import json
import threading
from datetime import datetime, timezone
from typing import Annotated, Any, Literal, Union

from fastapi import APIRouter, Request
from pydantic import Field

from . import fixtures, store
from .config import Settings
from .errors import ApiProblem
from .grounding import locate_quote
from .llm import FixtureProvider, provider_for
from .schemas import StrictModel

router = APIRouter(prefix="/api")

FIXTURE_MICROUSD = 1_000
# One generation at a time per local app. A second click waits here instead of
# opening a second provider call.
_GENERATION_LOCK = threading.Lock()


class PreviewCache:
    """In-memory replay for repeated request ids, scoped to one app instance."""

    MAX_ENTRIES = 50

    def __init__(self) -> None:
        self._lock = threading.Lock()
        self._items: dict[str, tuple[str, dict[str, Any]]] = {}

    def get(self, request_id: str) -> tuple[str, dict[str, Any]] | None:
        with self._lock:
            return self._items.get(request_id)

    def put(self, request_id: str, request_hash: str, response: dict[str, Any]) -> None:
        with self._lock:
            if request_id not in self._items and len(self._items) >= self.MAX_ENTRIES:
                oldest = next(iter(self._items))
                self._items.pop(oldest, None)
            self._items[request_id] = (request_hash, response)


class SourceSpanIn(StrictModel):
    source_id: str = Field(min_length=1, max_length=64)
    start: int = Field(ge=0)
    end: int = Field(ge=0)


class ActionBase(StrictModel):
    request_id: str = Field(min_length=1, max_length=80)
    blueprint_id: str = Field(min_length=1, max_length=64)
    branch_id: str = Field(min_length=1, max_length=64)
    base_rev: int = Field(ge=0)
    target_id: str | None = Field(default=None, max_length=64)
    source_spans: list[SourceSpanIn] = Field(default_factory=list, max_length=6)


class DeconstructArgs(StrictModel):
    topic: str = Field(min_length=1, max_length=2_000)
    mode: Literal["business", "career", "workflow"] = "business"


class EmptyArgs(StrictModel):
    pass


class RewireArgs(StrictModel):
    desired_outcome: str | None = Field(default=None, max_length=500)


class DrillArgs(StrictModel):
    phase: Literal["mechanism", "transfer"] = "mechanism"


class BattleCardArgs(StrictModel):
    format: Literal["interview", "pilot"] = "interview"


class DeconstructIn(ActionBase):
    args: DeconstructArgs


class ChallengeIn(ActionBase):
    args: EmptyArgs = Field(default_factory=EmptyArgs)


class RewireIn(ActionBase):
    args: RewireArgs = Field(default_factory=RewireArgs)


class DrillIn(ActionBase):
    args: DrillArgs = Field(default_factory=DrillArgs)


class BattleCardIn(ActionBase):
    args: BattleCardArgs = Field(default_factory=BattleCardArgs)


class DeconstructStep(StrictModel):
    key: str = Field(min_length=1, max_length=64)
    title: str = Field(min_length=1, max_length=160)
    actor: str = Field(min_length=1, max_length=120)
    tag: Literal["Unstructured Intake", "Rule Check", "Human Liability", "Physical Cap"]


class CitationOut(StrictModel):
    source_id: str = Field(min_length=1, max_length=64)
    quote: str = Field(min_length=8, max_length=240)


class DeconstructOut(StrictModel):
    payer: str = Field(max_length=200)
    trigger: str = Field(max_length=200)
    outcome: str = Field(max_length=200)
    steps: list[DeconstructStep] = Field(max_length=40)
    open_question: str = Field(max_length=500)
    citations: list[CitationOut] = Field(default_factory=list, max_length=6)


class ChallengeOut(StrictModel):
    target_id: str = Field(min_length=1, max_length=64)
    rival: str = Field(min_length=1, max_length=500)
    prediction: str = Field(min_length=1, max_length=500)
    question: str = Field(min_length=1, max_length=500)
    failure_if_ignored: str = Field(min_length=1, max_length=500)


class SetActiveSeconds(StrictModel):
    op: Literal["set_active_seconds"]
    target_id: str = Field(min_length=1, max_length=64)
    seconds: int = Field(ge=0, le=86_400)


class InsertStep(StrictModel):
    op: Literal["insert_step"]
    target_id: str = Field(min_length=1, max_length=64)
    title: str = Field(min_length=1, max_length=120)
    seconds: int = Field(ge=0, le=86_400)


RewireEdit = Annotated[Union[SetActiveSeconds, InsertStep], Field(discriminator="op")]


class RewireOut(StrictModel):
    name: str = Field(min_length=1, max_length=160)
    target_id: str = Field(min_length=1, max_length=64)
    edits: list[RewireEdit] = Field(default_factory=list, max_length=8)
    assumption: str = Field(max_length=500)
    new_burden: str = Field(max_length=500)
    risk: str = Field(max_length=500)
    falsifier: str = Field(max_length=500)


class DrillOut(StrictModel):
    family: Literal["capacity_and_bottleneck"]
    phase: Literal["mechanism", "transfer"]
    lead_in: str = Field(min_length=1, max_length=500)


class BattleCardOut(StrictModel):
    format: Literal["interview", "pilot"]
    claim_ids: list[str] = Field(default_factory=list, max_length=8)
    risk_ids: list[str] = Field(default_factory=list, max_length=8)
    question_ids: list[str] = Field(default_factory=list, max_length=8)
    experiment_id: str | None = Field(default=None, max_length=64)


MODELS = {
    "deconstruct": (DeconstructIn, DeconstructOut),
    "challenge": (ChallengeIn, ChallengeOut),
    "rewire": (RewireIn, RewireOut),
    "drill": (DrillIn, DrillOut),
    "battle-card": (BattleCardIn, BattleCardOut),
}


def _day() -> str:
    return datetime.now(timezone.utc).strftime("%Y-%m-%d")


def _hash(body: StrictModel) -> str:
    return hashlib.sha256(
        json.dumps(body.model_dump(mode="json"), sort_keys=True).encode("utf-8")
    ).hexdigest()


def _resolve_spans(db, body: ActionBase) -> list[dict[str, Any]]:
    resolved: list[dict[str, Any]] = []
    with db.connection() as connection:
        for index, span in enumerate(body.source_spans, start=1):
            row = connection.execute(
                "SELECT * FROM sources WHERE id=?", (span.source_id,)
            ).fetchone()
            if row is None or row["blueprint_id"] != body.blueprint_id:
                raise ApiProblem(422, "invalid_reference", "That source is not in this blueprint.")
            if row["share_scope"] != "shareable":
                raise ApiProblem(
                    422,
                    "private_source",
                    "That source is private. Mark a shareable version before sending an excerpt.",
                )
            text = row["source_text"]
            if not (0 <= span.start < span.end <= len(text)):
                raise ApiProblem(422, "invalid_span", "The selected span is outside the source.")
            quote = text[span.start : span.end]
            resolved.append(
                {
                    "excerpt_id": f"ex_{index}",
                    "source_id": span.source_id,
                    "start": span.start,
                    "end": span.end,
                    "quote": quote,
                    "sha256": row["sha256"],
                }
            )
    return resolved


def _target(packet: dict[str, Any], body: ActionBase) -> dict[str, Any] | None:
    nodes = packet["nodes"]
    if body.target_id:
        return next((node for node in nodes if node["id"] == body.target_id), None)
    return next(
        (node for node in nodes if node["data"].get("family") == "process"),
        None,
    )


def _public_nodes(nodes: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """Strip local evidence prose and private notes before any provider call."""
    cleaned: list[dict[str, Any]] = []
    for node in nodes:
        data = dict(node["data"])
        for key in ("quote", "sourceTitle", "detail"):
            data.pop(key, None)
        cleaned.append({**node, "data": data})
    return cleaned


def _reserve(
    db,
    body: ActionBase,
    action: str,
    request_hash: str,
    amount: int,
    daily_limit: int,
) -> None:
    day = _day()
    with db.write() as connection:
        prior = connection.execute(
            "SELECT request_hash FROM ai_runs WHERE request_id=?", (body.request_id,)
        ).fetchone()
        if prior is not None:
            raise ApiProblem(
                409,
                "duplicate_request",
                "That request id already belongs to a request. Use a fresh id for a new attempt.",
            )
        used = connection.execute(
            """SELECT COALESCE(SUM(COALESCE(charged_microusd,reserved_microusd)),0)
               FROM ai_runs WHERE budget_day=?""",
            (day,),
        ).fetchone()[0]
        if used + amount > daily_limit:
            raise ApiProblem(
                402,
                "budget_exceeded",
                f"This request would exceed the {daily_limit} micro-USD daily budget.",
            )
        connection.execute(
            """INSERT INTO ai_runs(request_id,blueprint_id,request_hash,action,budget_day,
                                   reserved_microusd,status)
               VALUES(?,?,?,?,?,?,'reserved')""",
            (body.request_id, body.blueprint_id, request_hash, action, day, amount),
        )


def _settle(db, request_id: str, charged: int) -> None:
    with db.write() as connection:
        connection.execute(
            "UPDATE ai_runs SET status='settled', charged_microusd=? WHERE request_id=?",
            (charged, request_id),
        )


def _validate_refs(action: str, payload: StrictModel, packet: dict[str, Any]) -> None:
    node_ids = {node["id"] for node in packet["nodes"]}
    families = {
        node["id"]: node["data"].get("family") for node in packet["nodes"]
    }
    if action == "deconstruct":
        spans = {span["source_id"]: span for span in packet["spans"]}
        for citation in payload.citations:  # type: ignore[attr-defined]
            span = spans.get(citation.source_id)
            if span is None:
                raise ValueError("citation references a source that was not sent")
            status, _ = locate_quote(span["quote"], 0, len(span["quote"]), citation.quote)
            if status != "matched":
                raise ValueError("citation quote is not an exact substring of its span")
    if action == "challenge":
        if payload.target_id not in node_ids:  # type: ignore[attr-defined]
            raise ValueError("challenge target is not in the branch")
    if action == "rewire":
        for edit in payload.edits:  # type: ignore[attr-defined]
            if edit.target_id not in node_ids:
                raise ValueError("rewire target is not in the branch")
    if action == "battle-card":
        for claim in payload.claim_ids:  # type: ignore[attr-defined]
            if claim not in node_ids or families.get(claim) != "evidence":
                raise ValueError("battle-card claim is not an evidence card")
        for question in payload.question_ids:  # type: ignore[attr-defined]
            if question not in node_ids or families.get(question) != "action":
                raise ValueError("battle-card question is not an action card")


def _run(action: str, body: ActionBase, request: Request) -> dict[str, Any]:
    request_model, response_model = MODELS[action]
    if not isinstance(body, request_model):
        raise ApiProblem(422, "invalid_action", "The request did not match its action schema.")
    db = request.app.state.database
    settings: Settings = request.app.state.settings
    branch = store.get_branch(db, body.branch_id)
    if branch["blueprint_id"] != body.blueprint_id:
        raise ApiProblem(404, "not_found", "That branch is not in this blueprint.")
    if branch["rev"] != body.base_rev:
        raise ApiProblem(
            409,
            "revision_conflict",
            f"The branch is at revision {branch['rev']}, not {body.base_rev}.",
        )
    with db.connection() as connection:
        private_logs = connection.execute(
            "SELECT COUNT(*) FROM field_logs WHERE blueprint_id=? AND share_scope='private'",
            (body.blueprint_id,),
        ).fetchone()[0]
    if private_logs:
        raise ApiProblem(
            422,
            "private_observation",
            "This blueprint has a private Field Log observation. Mark a shareable summary before sending a request.",
        )

    spans = _resolve_spans(db, body)
    packet: dict[str, Any] = {
        "blueprint_id": body.blueprint_id,
        "branch_id": body.branch_id,
        "base_rev": body.base_rev,
        "nodes": _public_nodes(branch["graph"]["nodes"]),
        "spans": spans,
        "args": body.args.model_dump(mode="json"),
    }
    packet["target"] = _target(packet, body)

    request_hash = _hash(body)
    cache: PreviewCache = request.app.state.preview_cache
    cached = cache.get(body.request_id)
    if cached is not None:
        if cached[0] != request_hash:
            raise ApiProblem(
                409,
                "request_conflict",
                "That request id already belongs to a different request.",
            )
        return cached[1]

    provider = request.app.state.provider
    amount = FIXTURE_MICROUSD if isinstance(provider, FixtureProvider) else settings.request_budget_microusd
    _reserve(db, body, action, request_hash, amount, settings.daily_budget_microusd)

    origin = "fixture" if isinstance(provider, FixtureProvider) else "live"
    warnings: list[str] = []
    charged = amount
    try:
        with _GENERATION_LOCK:
            raw = provider.generate(action, packet)
        payload = response_model.model_validate_json(raw)
        _validate_refs(action, payload, packet)
    except Exception as error:  # noqa: BLE001 - one boundary owns all provider failure
        payload = response_model.model_validate(fixtures.payload(action, packet))
        origin = "template"
        charged = 0
        warnings.append(
            "The provider output did not satisfy the contract; a labeled local template is shown. "
            f"({type(error).__name__})"
        )
    _settle(db, body.request_id, charged)
    response = {
        "request_id": body.request_id,
        "branch_id": body.branch_id,
        "base_rev": body.base_rev,
        "origin": origin,
        "payload": payload.model_dump(mode="json"),
        "warnings": warnings,
    }
    cache.put(body.request_id, request_hash, response)
    return response


@router.post("/deconstruct")
def deconstruct(body: DeconstructIn, request: Request) -> dict[str, Any]:
    return _run("deconstruct", body, request)


@router.post("/challenge")
def challenge(body: ChallengeIn, request: Request) -> dict[str, Any]:
    return _run("challenge", body, request)


@router.post("/rewire")
def rewire(body: RewireIn, request: Request) -> dict[str, Any]:
    return _run("rewire", body, request)


@router.post("/drill")
def drill(body: DrillIn, request: Request) -> dict[str, Any]:
    return _run("drill", body, request)


@router.post("/battle-card")
def battle_card(body: BattleCardIn, request: Request) -> dict[str, Any]:
    return _run("battle-card", body, request)
