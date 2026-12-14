"""Bounded AI actions: strict request/response contracts, budget, previews only.

A request never mutates a branch. It may cite only a source span that belongs
to the same blueprint, and the server checks the exact quoted characters. An
invalid provider response falls back to a labeled local template; both paths
leave the graph untouched.
"""

from __future__ import annotations

import re
import time

import hashlib
import json
import threading
from datetime import datetime, timezone
from typing import Annotated, Any, Callable, Literal, NamedTuple, Union
from urllib.parse import urlsplit

import httpx
from fastapi import APIRouter, Request
from pydantic import Field, ValidationError

from . import envelope as sharing
from . import fixtures, plan_boundary, prompts, retrieval, scrutiny, skills, store
from .config import Settings
from .envelope import read_envelope
from .errors import ApiProblem
from .grounding import locate_issued
from .imports.projection import effective_scope
from .llm import FixtureProvider, ProviderCallError, provider_for, tokens_from_usage, unpack_response
from .schemas import StrictModel

router = APIRouter(prefix="/api")

FIXTURE_MICROUSD = 1_000
MAX_NEIGHBOURS = 6
MAX_EXCERPTS = 3
MAX_EXCERPT_CHARS = 12_000
MAX_PACKET_NODES = 40
# One generation at a time per local app. A second click waits here instead of
# opening a second provider call.
_GENERATION_LOCK = threading.Lock()


class _Preview(NamedTuple):
    request_hash: str
    response: dict[str, Any]
    policy: tuple[str, str, str | None]
    expires_at: str


class PreviewCache:
    """In-memory replay for repeated request ids, scoped to one app instance."""

    MAX_ENTRIES = 50

    def __init__(self) -> None:
        self._lock = threading.Lock()
        # Keep the policy, actual draft and its original expiry indivisible.
        self._items: dict[str, _Preview] = {}

    def get(self, request_id: str) -> _Preview | None:
        with self._lock:
            return self._items.get(request_id)

    def put(self, request_id: str, item: _Preview) -> None:
        with self._lock:
            if request_id not in self._items and len(self._items) >= self.MAX_ENTRIES:
                self._items.pop(next(iter(self._items)))
            self._items[request_id] = item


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
    source_spans: list[SourceSpanIn] = Field(default_factory=list, max_length=MAX_EXCERPTS)


class DeconstructArgs(StrictModel):
    topic: str = Field(min_length=1, max_length=2_000)
    mode: Literal["business", "career", "workflow"] = "business"


class EmptyArgs(StrictModel):
    pass


class RewireArgs(StrictModel):
    desired_outcome: str | None = Field(default=None, max_length=500)
    option: Literal["default", "incumbent_responds", "borrow_mechanism"] = "default"


class DrillArgs(StrictModel):
    phase: Literal["mechanism", "transfer"] = "mechanism"
    families: list[
        Literal[
            "capacity_and_bottleneck",
            "accountable_handoff",
            "missing_input",
            "cross_sector",
        ]
    ] = Field(
        default_factory=lambda: [
            "capacity_and_bottleneck",
            "accountable_handoff",
            "missing_input",
            "cross_sector",
        ],
        min_length=1,
        max_length=4,
    )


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
    #: The issued pair: the source snapshot hash and the excerpt id the server
    #: put in this packet. A citation is resolved by this pair (EVAL-1).
    source_version_id: str | None = Field(default=None, max_length=64)
    excerpt_id: str | None = Field(default=None, max_length=64)
    target_key: str | None = Field(default=None, max_length=64)
    start: int | None = Field(default=None, ge=0)
    end: int | None = Field(default=None, ge=0)
    sha256: str | None = Field(default=None, min_length=64, max_length=64)


class ReasonOut(StrictModel):
    """AI-1: why this response, tied to a packet node and permitted evidence.

    A reason is not prose about confidence. It names a card the packet carried
    and, when the packet issued any, an evidence identifier the server issued
    (an excerpt id or an evidence card id). The server binds and checks both;
    an unissued identifier is rejected like a fabricated citation.
    """

    node_id: str = Field(default="", max_length=64)
    evidence_id: str | None = Field(default=None, max_length=64)
    evidence_kind: Literal["excerpt", "evidence_card"] | None = None
    evidence_state: Literal["bound", "server_bound", "none_permitted"] = "bound"
    text: str = Field(default="", max_length=400)


class ReasonedOut(StrictModel):
    """Every skill response may abstain and must be able to state its reason.

    `reason` stays optional in the strict model because a hosted provider can
    omit it; the server then binds its own. A reason that is present but names
    an unissued node or evidence id is a rejected claim, not a silent pass.
    """

    reason: ReasonOut | None = None
    abstained: bool = False
    abstention_reason: str = Field(default="", max_length=300)


class DeconstructOut(ReasonedOut):
    payer: str = Field(max_length=200)
    trigger: str = Field(max_length=200)
    outcome: str = Field(max_length=200)
    unit_label: str | None = Field(default=None, max_length=40)
    decision_owner: str | None = Field(default=None, max_length=120)
    steps: list[DeconstructStep] = Field(max_length=40)
    open_question: str = Field(max_length=500)
    citations: list[CitationOut] = Field(default_factory=list, max_length=6)


class ChallengeOut(ReasonedOut):
    target_id: str = Field(min_length=1, max_length=64)
    rival: str = Field(min_length=1, max_length=500)
    prediction: str = Field(min_length=1, max_length=500)
    question: str = Field(min_length=1, max_length=500)
    #: D-57: who can answer the question, and the answer that would change the
    #: decision. A challenge that names neither is a topic, not a test.
    answerable_by: str = Field(min_length=1, max_length=160)
    answer_that_changes: str = Field(min_length=1, max_length=500)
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
    resource_id: str | None = Field(default=None, max_length=64)


class SetBatchSize(StrictModel):
    op: Literal["set_batch_size"]
    target_id: str = Field(min_length=1, max_length=64)
    batch_size: int = Field(ge=1, le=10_000)


class SetUnitCents(StrictModel):
    op: Literal["set_unit_cents"]
    target_id: str = Field(min_length=1, max_length=64)
    unit_cents: int = Field(ge=0, le=10**12)


class SetActor(StrictModel):
    op: Literal["set_actor"]
    target_id: str = Field(min_length=1, max_length=64)
    actor: str = Field(min_length=1, max_length=120)


RewireEdit = Annotated[
    Union[SetActiveSeconds, InsertStep, SetBatchSize, SetUnitCents, SetActor],
    Field(discriminator="op"),
]


OperatorId = Literal[
    "collect_earlier",
    "standardize_artifact",
    "batch_compatible",
    "assist_and_review",
    "change_ownership",
    "change_offer",
]


class RewireOut(ReasonedOut):
    name: str = Field(min_length=1, max_length=160)
    target_id: str = Field(min_length=1, max_length=64)
    # Handbook 6.4: every operational change names one of the six typed
    # operators, so the preview can show the countercase that operator owes.
    operator: OperatorId = "assist_and_review"
    edits: list[RewireEdit] = Field(default_factory=list, max_length=8)
    # D-57: an operation names who owns implementing it, as well as the affected
    # field or step, before/after state, burden, guard, evidence requirement and
    # the rollback.
    owner: str = Field(default="", max_length=120)
    before: str = Field(default="", max_length=400)
    after: str = Field(default="", max_length=400)
    burden: str = Field(default="", max_length=400)
    guard: str = Field(default="", max_length=300)
    evidence_requirement: str = Field(default="", max_length=400)
    rollback: str = Field(default="", max_length=400)
    assumption: str = Field(max_length=500)
    new_burden: str = Field(max_length=500)
    risk: str = Field(max_length=500)
    falsifier: str = Field(max_length=500)


class DrillOut(ReasonedOut):
    family: Literal[
        "capacity_and_bottleneck", "accountable_handoff", "missing_input", "cross_sector"
    ]
    phase: Literal["mechanism", "transfer"]
    lead_in: str = Field(min_length=1, max_length=500)


class BattleCardOut(ReasonedOut):
    format: Literal["interview", "pilot"]
    claim_ids: list[str] = Field(default_factory=list, max_length=8)
    risk_ids: list[str] = Field(default_factory=list, max_length=8)
    question_ids: list[str] = Field(default_factory=list, max_length=8)
    experiment_id: str | None = Field(default=None, max_length=64)


class StressScenarioIn(StrictModel):
    id: str = Field(min_length=1, max_length=40)
    kind: Literal["spike", "skeptical_buyer", "slow_handoff", "price_cut"]
    magnitude_bps: int = Field(default=0, ge=0, le=100_000)


class FrozenContractIn(StrictModel):
    """The frozen weekly figures a scenario is read against."""

    demand_units: int = Field(ge=0, le=10_000_000)
    capacity_units: int = Field(ge=0, le=10_000_000)


class CandidatePatchIn(StrictModel):
    capacity_delta_bps: int = Field(default=0, ge=-10_000, le=100_000)


class StressBudgetIn(StrictModel):
    max_scenarios: int = Field(ge=0, le=20)


class WillingnessToBuyIn(StrictModel):
    """A sourced constraint: an excerpt issued with this request that states what a buyer pays."""

    excerpt_id: str = Field(min_length=1, max_length=40)


class StressArgs(StrictModel):
    lever: Literal["capacity", "demand", "handoff", "price"] = "capacity"
    magnitude_bps: int = Field(default=2000, ge=500, le=10_000)
    contract: FrozenContractIn | None = None
    candidate_patch: CandidatePatchIn | None = None
    scenarios: list[StressScenarioIn] = Field(default_factory=list, max_length=12)
    budget: StressBudgetIn | None = None
    willingness_to_buy: WillingnessToBuyIn | None = None


class ScenarioResultOut(StrictModel):
    scenario_id: str = Field(min_length=1, max_length=40)
    kind: Literal["spike", "skeptical_buyer", "slow_handoff", "price_cut"]
    outcome: Literal["pass", "fail", "open_question", "skipped_over_budget"]
    detail: str = Field(default="", max_length=300)


class ObstacleOut(StrictModel):
    obstacle_id: str = Field(min_length=1, max_length=60)
    text: str = Field(min_length=1, max_length=300)
    evidence_needed: str = Field(min_length=1, max_length=300)


class StressOut(ReasonedOut):
    target_id: str = Field(min_length=1, max_length=64)
    condition: Literal["capacity", "demand", "handoff", "price"]
    collapse: str = Field(min_length=1, max_length=400)
    prediction: str = Field(min_length=1, max_length=500)
    check: str = Field(min_length=1, max_length=400)
    reversal: str = Field(min_length=1, max_length=400)
    scenario_results: list[ScenarioResultOut] = Field(default_factory=list, max_length=12)
    unmodeled_obstacles: list[ObstacleOut] = Field(default_factory=list, max_length=12)


class AuditStatementIn(StrictModel):
    id: str = Field(min_length=1, max_length=40)
    claim_topic: Literal["wait_time", "cash", "capacity", "demand", "quality", "other"]
    text: str = Field(default="", max_length=300)
    excerpt_id: str = Field(min_length=1, max_length=40)


class AuditDecisionIn(StrictModel):
    id: str = Field(min_length=1, max_length=40)
    decided_rev: int = Field(ge=0)
    text: str = Field(default="", max_length=300)


class AuditArgs(StrictModel):
    scope: Literal["evidence", "gates", "ownership"] = "evidence"
    statements: list[AuditStatementIn] = Field(default_factory=list, max_length=8)
    decisions: list[AuditDecisionIn] = Field(default_factory=list, max_length=8)


class UnsupportedStatementOut(StrictModel):
    statement_id: str = Field(min_length=1, max_length=40)
    claim_topic: Literal["wait_time", "cash", "capacity", "demand", "quality", "other"]
    quote_topics: list[str] = Field(default_factory=list, max_length=6)
    reason: str = Field(default="", max_length=300)


class MissingCheckOut(StrictModel):
    node_id: str = Field(min_length=1, max_length=64)
    check: str = Field(min_length=1, max_length=300)


class StaleDecisionOut(StrictModel):
    decision_id: str = Field(min_length=1, max_length=40)
    decided_rev: int = Field(ge=0)
    current_rev: int = Field(ge=0)


class CorrectionOut(StrictModel):
    target_id: str = Field(min_length=1, max_length=64)
    kind: Literal["statement", "decision", "check"]
    correction: str = Field(min_length=1, max_length=300)


class AuditFindingOut(StrictModel):
    node_id: str = Field(min_length=1, max_length=64)
    decision: Literal["hold", "release"]
    finding: str = Field(min_length=1, max_length=300)
    missing_fact: str = Field(default="", max_length=300)


class AuditOut(ReasonedOut):
    scope: Literal["evidence", "gates", "ownership"]
    findings: list[AuditFindingOut] = Field(default_factory=list, max_length=5)
    hold_count: int = Field(default=0, ge=0, le=5)
    release_count: int = Field(default=0, ge=0, le=5)
    unsupported_statements: list[UnsupportedStatementOut] = Field(default_factory=list, max_length=8)
    missing_checks: list[MissingCheckOut] = Field(default_factory=list, max_length=8)
    stale_decisions: list[StaleDecisionOut] = Field(default_factory=list, max_length=8)
    corrections: list[CorrectionOut] = Field(default_factory=list, max_length=16)


class TeachArgs(StrictModel):
    mode: Literal["teach", "defend"] = "teach"


class TeachOut(ReasonedOut):
    prompt: str = Field(min_length=8, max_length=400)
    model_answer: str = Field(min_length=1, max_length=800)
    rival: str = Field(min_length=1, max_length=500)
    evidence_that_would_change_it: str = Field(min_length=1, max_length=500)
    self_mark: str = Field(min_length=1, max_length=400)


class StressIn(ActionBase):
    args: StressArgs = Field(default_factory=StressArgs)


class AuditIn(ActionBase):
    args: AuditArgs = Field(default_factory=AuditArgs)


class TeachIn(ActionBase):
    args: TeachArgs = Field(default_factory=TeachArgs)


MODELS = {
    "deconstruct": (DeconstructIn, DeconstructOut),
    "challenge": (ChallengeIn, ChallengeOut),
    "rewire": (RewireIn, RewireOut),
    "stress": (StressIn, StressOut),
    "audit": (AuditIn, AuditOut),
    "teach-defend": (TeachIn, TeachOut),
    "drill": (DrillIn, DrillOut),
    "battle-card": (BattleCardIn, BattleCardOut),
}


def _day() -> str:
    return datetime.now(timezone.utc).strftime("%Y-%m-%d")


def _hash(action: str, body: ActionBase, packet: dict[str, Any], destination: str) -> str:
    """Bind retries to their action, destination and the bytes actually offered.

    Keep only the fingerprint in the ledger, not the request, resolved quotes or
    the server's interpretation of a decision from another branch.
    """
    return hashlib.sha256(
        json.dumps([action, destination, body.model_dump(mode="json"), packet], sort_keys=True).encode("utf-8")
    ).hexdigest()


def _resolve_spans(db, body: ActionBase, envelope: dict[str, Any]) -> list[dict[str, Any]]:
    """Resolve at most three shareable spans and at most 12,000 characters.

    The provider envelope decides which sources may leave: a span whose source the
    withdrawal record has withdrawn, or whose scope the envelope does not show as
    shareable, is refused by name before its text is read.
    """
    resolved: list[dict[str, Any]] = []
    total = 0
    withdrawn = {
        item["subject_id"]: item for item in envelope["withdrawn"] if item["subject_kind"] == "source"
    }
    allowed = {source["id"] for source in envelope["sources"] if source["scope"] == "shareable"}
    with db.connection() as connection:
        for index, span in enumerate(body.source_spans[:MAX_EXCERPTS], start=1):
            row = connection.execute(
                "SELECT * FROM sources WHERE id=?", (span.source_id,)
            ).fetchone()
            if row is None or row["blueprint_id"] != body.blueprint_id:
                raise ApiProblem(422, "invalid_reference", "That source is not in this blueprint.")
            if span.source_id in withdrawn:
                raise ApiProblem(
                    422,
                    "withdrawn_source",
                    "That source was withdrawn "
                    f"({withdrawn[span.source_id]['reason']}), so no excerpt of it can go to a provider.",
                )
            if (
                effective_scope(connection, row) != "shareable"
                or span.source_id not in allowed
            ):
                raise ApiProblem(
                    422,
                    "private_source",
                    "That source is private. Mark a shareable version before sending an excerpt.",
                )
            # A historical excerpt can be studied, but it cannot stand in for
            # the current evidence on a buying or review decision.
            if isinstance(body, (StressIn, AuditIn)) and any(
                s["source_key"] == row["source_key"] and s["version"] > row["version"]
                for s in envelope["sources"]
            ):
                raise ApiProblem(409, "superseded_source", "Select the current version of that source.")
            text = row["source_text"]
            if not (0 <= span.start < span.end <= len(text)):
                raise ApiProblem(422, "invalid_span", "The selected span is outside the source.")
            remaining = MAX_EXCERPT_CHARS - total
            if remaining <= 0:
                break
            quote = text[span.start : min(span.end, span.start + remaining)]
            if len(quote) < 8:
                continue
            total += len(quote)
            resolved.append(
                {
                    "excerpt_id": f"ex_{index}",
                    "source_id": span.source_id,
                    # The issued pair: the source snapshot this excerpt came from
                    # and the excerpt id. A citation resolved against anything
                    # else is not anchored to what the server actually sent.
                    "source_version_id": row["sha256"],
                    "start": span.start,
                    "end": span.start + len(quote),
                    "quote": quote,
                    "sha256": row["sha256"],
                }
            )
    return resolved


def _neighbourhood(
    nodes: list[dict[str, Any]],
    edges: list[dict[str, Any]],
    target_id: str | None,
) -> list[dict[str, Any]]:
    """The target and up to six one-hop neighbours, or the whole small graph."""
    if not target_id:
        return nodes[:MAX_PACKET_NODES]
    target = next((node for node in nodes if node["id"] == target_id), None)
    if target is None:
        return nodes[:MAX_PACKET_NODES]
    neighbours: list[dict[str, Any]] = []
    seen = {target["id"]}
    for edge in edges:
        if edge.get("source") == target_id:
            other = edge.get("target")
        elif edge.get("target") == target_id:
            other = edge.get("source")
        else:
            continue
        if not other or other in seen:
            continue
        node = next((candidate for candidate in nodes if candidate["id"] == other), None)
        if node is None:
            continue
        neighbours.append(node)
        seen.add(other)
        if len(neighbours) >= MAX_NEIGHBOURS:
            break
    return [target, *neighbours]


def _target(packet: dict[str, Any], body: ActionBase) -> dict[str, Any] | None:
    nodes = packet["nodes"]
    if body.target_id:
        return next((node for node in nodes if node["id"] == body.target_id), None)
    return next(
        (node for node in nodes if node["data"].get("family") == "process"),
        None,
    )


PUBLIC_CARD_FIELDS = {
    "family",
    "title",
    "subtitle",
    "actor",
    "tag",
    "verb",
    "requestedUnits",
    "unitPriceCents",
    "promisedDays",
    "buyerMaxDays",
    "cohort",
    "unitOfWork",
    "period",
    "committedLoad",
    "qualityFloor",
    "unitLabel",
    "decisionOwner",
    "artifactIn",
    "artifactOut",
    "owner",
    "activeSeconds",
    "setupSeconds",
    "batchSize",
    "reworkBps",
    "rateCentsPerHour",
    "unitCents",
    "repeatCents",
    "setupCents",
    "resourceId",
    "resourceLabel",
    "availableSeconds",
    "fixedWeeklyCents",
    "currency",
    "perspective",
    "actualCashCents",
    "assumedBenefitCents",
    "measuredResultCents",
}


def _private_lineage(
    envelope: dict[str, Any], nodes: list[dict[str, Any]]
) -> tuple[set[tuple[str, str]], list[str]]:
    """A log ID by itself never conveys permission to a different field or branch."""
    withdrawn = {w["subject_id"] for w in envelope["withdrawn"] if w["subject_kind"] == "source"}
    sources = {s["id"] for s in envelope["sources"] if s["scope"] == "shareable"} - withdrawn
    allowed = {
        (log["id"], log["node_id"], log["input_key"])
        for log in envelope["logs"]
        if log["branch_id"] == envelope["branch_id"] and log["scope"] == "shareable"
        and (log["source_id"] is None or log["source_id"] in sources)
    }
    dropped = set()
    for node in nodes:
        for field, meta in (node["data"].get("fieldMeta") or {}).items():
            claim = meta.get("claimId")
            if (field in PUBLIC_CARD_FIELDS and claim is not None
                    and (claim, node["id"], field) not in allowed):
                dropped.add((node["id"], field))
    return dropped, sorted(f"{node_id}.{field}" for node_id, field in dropped)


# Every modeled quantity. When restricted evidence exists anywhere in the
# blueprint, none of these may leave the machine for a provider, because any of
# them can be derived from the record that may not be shared.
RESTRICTED_QUANTITIES = {
    "requestedUnits",
    "unitPriceCents",
    "promisedDays",
    "buyerMaxDays",
    "fixedWeeklyCents",
    "availableSeconds",
    "activeSeconds",
    "setupSeconds",
    "rateCentsPerHour",
    "unitCents",
    "repeatCents",
    "setupCents",
    "batchSize",
    "reworkBps",
    "actualCashCents",
    "assumedBenefitCents",
    "measuredResultCents",
}


def _restriction(envelope: dict[str, Any]) -> tuple[int, int]:
    """Private material anywhere in the blueprint, not just on this branch.

    Counted from the provider envelope, so the figure the warning states and the
    decision to withhold quantities come from the same read.
    """
    sources = sum(1 for source in envelope["sources"] if source["scope"] == "private")
    logs = sum(1 for log in envelope["logs"] if log["scope"] == "private")
    return sources, logs


def _blocked_cards(nodes: list[dict[str, Any]], envelope: dict[str, Any]) -> dict[str, str]:
    """Card ids the provider envelope forbids, each with the reason to name.

    A claim the withdrawal record withdrew, and any card the dependency reader
    blocks (a private, missing, cyclic or withdrawn ancestor), is dropped from the
    packet entirely. Keyed on the envelope, never on a second read of the tables.
    """
    withdrawn = {
        item["subject_id"]: item for item in envelope["withdrawn"] if item["subject_kind"] == "claim"
    }
    blocked: dict[str, str] = {}
    for node in nodes:
        node_id = str(node.get("id"))
        if node_id in withdrawn:
            blocked[node_id] = f"withdrawn: {withdrawn[node_id]['reason']}"
            continue
        for kind in ("field", "calculation", "document", "selection"):
            reasons = envelope["reasons"].get(f"{kind}:{node_id}")
            if reasons:
                blocked[node_id] = reasons[0]
                break
    return blocked


def _public_nodes(
    nodes: list[dict[str, Any]],
    withheld_fields: set[tuple[str, str]] | None = None,
    restricted: bool = False,
) -> list[dict[str, Any]]:
    """Allowlist the model fields that may leave the machine for a provider.

    The previous denylist failed open: any new prose field (quoteContext,
    failure, claim titles) would be sent until someone remembered to add it.
    Evidence is reduced to its review state because its text belongs to the
    source, and only explicitly selected spans are sent separately.
    """
    cleaned: list[dict[str, Any]] = []
    withheld_fields = withheld_fields or set()
    for node in nodes:
        data = node.get("data") or {}
        family = data.get("family")
        withheld_here = {
            field for (node_id, field) in withheld_fields if node_id == node.get("id")
        }
        if family == "evidence":
            public = {"family": "evidence", "review": data.get("review") or "assumed"}
        else:
            public = {
                key: value
                for key, value in data.items()
                if key in PUBLIC_CARD_FIELDS
                and key != "provenance"
                and key not in withheld_here
                and not (restricted and key in RESTRICTED_QUANTITIES)
            }
            if isinstance(data.get("gates"), list):
                public["gates"] = [
                    {"id": gate.get("id"), "state": gate.get("state")}
                    for gate in data["gates"]
                    if isinstance(gate, dict)
                ]
            if isinstance(data.get("candidates"), list):
                public["candidates"] = [
                    {"id": item.get("id"), "mechanism": item.get("mechanism")}
                    for item in data["candidates"]
                    if isinstance(item, dict) and item.get("id")
                ]
        cleaned.append({"id": node.get("id"), "type": node.get("type", "card"), "data": public})
    return cleaned


def _reserve(
    db,
    body: ActionBase,
    action: str,
    request_hash: str,
    amount: int,
    daily_limit: int,
    validate: Callable[[Any], None],
) -> None:
    with db.write() as connection:
        # BEGIN IMMEDIATE makes checking authority and reserving one ordered
        # decision. The transaction ends before provider I/O begins.
        validate(connection)
        day = _day()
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


def _reported_microusd(usage: dict[str, Any] | None) -> int | None:
    """The provider's own list cost in micro-USD, when it reports one.

    OpenCode Go returns `usage.opencode.list_cost` in dollars. Reading it here
    keeps the ledger honest without trusting a rate table we would have to keep.
    """
    if not isinstance(usage, dict):
        return None
    opened = usage.get("opencode")
    if not isinstance(opened, dict):
        return None
    cost = opened.get("list_cost")
    if not isinstance(cost, (int, float)) or cost < 0:
        return None
    return max(1, round(float(cost) * 1_000_000))


def _settle(db, request_id: str, charged: int, status: str = "settled") -> None:
    with db.write() as connection:
        if status == "settled":
            connection.execute(
                "UPDATE ai_runs SET status=?, charged_microusd=? WHERE request_id=?",
                (status, charged, request_id),
            )
        else:
            # An uncertain or failed request keeps its reservation and has no
            # settled charge; the daily budget still counts the reserved maximum.
            connection.execute(
                "UPDATE ai_runs SET status=?, charged_microusd=NULL WHERE request_id=?",
                (status, request_id),
            )


#: Only the deconstruction response carries citations today. Keeping the list
#: explicit means a later skill cannot start citing without this seam.
CITING_ACTIONS = frozenset({"deconstruct"})


def _bind_citations(
    action: str, payload: StrictModel, packet: dict[str, Any]
) -> tuple[list[str], list[dict[str, str]]]:
    """Bind citations by the issued (source version, excerpt) pair.

    EVAL-1 / D-58: binding by source id alone let a provider that repeated a
    phrase in two spans bind to whichever came first, so a misleading-but-literal
    quote looked sourced. Every citation is resolved against the excerpt the
    server issued; a missing excerpt id is accepted only when exactly one issued
    excerpt contains the quote once. Anything ambiguous, stale or unissued is
    rejected. Rejections carry identifiers and a reason, never the quote text, so
    the default logs stay free of rejected quotes.

    A model that cites something it was never given has produced an unsupported
    claim. The claim is discarded, the rest of the draft is kept, and the caller
    names the loss.
    """
    if action not in CITING_ACTIONS:
        return [], []
    spans = list(packet.get("spans") or [])
    kept: list[Any] = []
    dropped: list[str] = []
    rejections: list[dict[str, str]] = []
    for citation in payload.citations:  # type: ignore[attr-defined]
        quote = str(citation.quote or "").strip()
        source_id = str(citation.source_id)
        version = citation.source_version_id
        excerpt_id = citation.excerpt_id

        def reject(reason: str) -> None:
            dropped.append(source_id)
            rejections.append(
                {
                    "source_id": source_id,
                    "excerpt_id": excerpt_id or "",
                    "source_version_id": version or "",
                    "reason": reason,
                }
            )

        if not (8 <= len(quote) <= 240):
            reject("quote_length")
            continue
        if excerpt_id:
            issued = [
                span
                for span in spans
                if span.get("excerpt_id") == excerpt_id
                and str(span.get("source_id")) == source_id
            ]
            if not issued:
                reject("unissued_excerpt")
                continue
            span = issued[0]
            if version and version != span.get("source_version_id"):
                reject("source_version_mismatch")
                continue
            status, bound = locate_issued(span, quote)
            if status == "ambiguous":
                reject("ambiguous_quote")
                continue
            if status != "matched" or bound is None:
                reject("quote_not_in_excerpt")
                continue
            citation.excerpt_id = bound.excerpt_id
            citation.source_version_id = str(span.get("source_version_id"))
            citation.start = bound.start
            citation.end = bound.end
            citation.sha256 = bound.source_hash
            kept.append(citation)
            continue

        # No excerpt id: a legacy citation is accepted only when the issued pair
        # is still unambiguous. Two matching excerpts are a rejection, not a
        # coin flip.
        candidates = [
            span
            for span in spans
            if str(span.get("source_id")) == source_id
            and (not version or span.get("source_version_id") == version)
        ]
        matches: list[tuple[dict[str, Any], Any]] = []
        ambiguous = False
        for span in candidates:
            status, bound = locate_issued(span, quote)
            if status == "matched" and bound is not None:
                matches.append((span, bound))
            elif status == "ambiguous":
                ambiguous = True
        if len(matches) == 1 and not ambiguous:
            span, bound = matches[0]
            citation.excerpt_id = bound.excerpt_id
            citation.source_version_id = str(span.get("source_version_id"))
            citation.start = bound.start
            citation.end = bound.end
            citation.sha256 = bound.source_hash
            kept.append(citation)
        elif len(matches) > 1 or ambiguous:
            reject("ambiguous_excerpt" if len(matches) > 1 else "ambiguous_quote")
        else:
            reject("quote_not_issued")
    payload.citations = kept  # type: ignore[attr-defined]
    return dropped, rejections


_REASON_TEXT = {
    "deconstruct": "The draft follows the permitted cards and excerpts in this packet.",
    "challenge": "The rival targets the named process card from this packet.",
    "rewire": "The patch edits the named process card from this packet.",
    "stress": "The stressed condition is read from the named card in this packet.",
    "audit": "The audit holds or releases cards that were in this packet.",
    "teach-defend": "The teach-back and its rival are anchored on the named card.",
    "drill": "The scenario follows the named card's mechanism.",
    "battle-card": "The card selects only permitted identifiers from this packet.",
}


def _permitted_evidence(packet: dict[str, Any]) -> dict[str, str]:
    """Every evidence identifier the server issued, and its kind.

    An issued excerpt id and an evidence card id are different objects; both are
    permitted, and neither may be invented. The dictionary preserves the packet
    order, so a server-bound reason chooses the first excerpt before falling back
    to a card.
    """
    permitted: dict[str, str] = {}
    for span in packet.get("spans") or []:
        identifier = str(span.get("excerpt_id") or "")
        if identifier:
            permitted[identifier] = "excerpt"
    for node in packet.get("nodes") or []:
        data = node.get("data") or {}
        if data.get("family") == "evidence":
            permitted[str(node.get("id"))] = "evidence_card"
    return permitted


def _anchor_node(payload: Any, packet: dict[str, Any]) -> str:
    """The card a server-supplied reason names.

    The reason explains *this* draft, so it is bound to what the draft is
    about: the process card a step describes (the last matching step is the
    handoff the route turns on), else the card a finding or claim already
    names, else the packet's target, else the first process card. A packet with
    no cards returns "", which the caller reports as an explicit
    no-evidence state rather than inventing an id.
    """
    nodes = list(packet.get("nodes") or [])
    by_id = {str(node.get("id")): node for node in nodes}
    processes = [
        node for node in nodes if (node.get("data") or {}).get("family") == "process"
    ]
    process_by_title = {
        str((node.get("data") or {}).get("title") or "").strip(): str(node.get("id"))
        for node in processes
    }
    for step in reversed(list(getattr(payload, "steps", None) or [])):
        title = str(getattr(step, "title", "") or "").strip()
        if title and title in process_by_title:
            return process_by_title[title]
    for attribute in ("findings", "claim_ids", "question_ids", "risk_ids", "edits"):
        for item in reversed(list(getattr(payload, attribute, None) or [])):
            identifier = str(
                getattr(item, "node_id", None)
                or getattr(item, "target_id", None)
                or item
            )
            if identifier in by_id:
                return identifier
    target = packet.get("target") or {}
    if target.get("id") and str(target["id"]) in by_id:
        return str(target["id"])
    if processes:
        return str(processes[0].get("id"))
    return str(nodes[0].get("id")) if nodes else ""


def _bind_reason(
    action: str, payload: Any, packet: dict[str, Any]
) -> tuple[ReasonOut, str, bool]:
    """Bind the response's reason to a packet node and permitted evidence.

    Returns (reason, origin, rejected). Origin is "provider" when the model's
    own reason was accepted and "server" when the server supplied one; the
    reason's own evidence_state says whether the packet permitted a binding at
    all ("bound" / "server_bound" when an issued excerpt or evidence card is
    named, "none_permitted" when the packet issued none). A reason that names an
    unissued id is rejected, counted as an unsupported claim, and replaced: an
    empty rationale would hide the fabrication.
    """
    permitted = _permitted_evidence(packet)
    node_ids = {str(node.get("id")) for node in packet.get("nodes") or []}
    candidate = getattr(payload, "reason", None)
    rejected = False
    if candidate is not None:
        evidence_id = candidate.evidence_id
        # An empty packet has no node to name. "No node was issued" is a valid
        # reason on a cold start; a non-empty id that is not in the packet is a
        # fabrication and is rejected.
        node_ok = candidate.node_id in node_ids or (not node_ids and not candidate.node_id)
        if evidence_id is None:
            evidence_ok = not permitted
        else:
            evidence_ok = evidence_id in permitted
        if node_ok and evidence_ok and candidate.text.strip():
            return (
                ReasonOut(
                    node_id=candidate.node_id,
                    evidence_id=evidence_id,
                    evidence_kind=permitted.get(evidence_id) if evidence_id else None,
                    # With no issued excerpt or card there is nothing bound; the
                    # state says so instead of claiming a binding that does not
                    # exist.
                    evidence_state="bound" if evidence_id else "none_permitted",
                    text=candidate.text.strip(),
                ),
                "provider",
                False,
            )
        rejected = True

    node_id = _anchor_node(payload, packet)
    evidence_id = next(iter(permitted), None)
    kind = permitted.get(evidence_id) if evidence_id else None
    # "none_permitted" is the packet's fact; "server_bound" says this reason was
    # supplied by the server but still names an issued excerpt/card.
    state = "server_bound" if evidence_id else "none_permitted"
    text = _REASON_TEXT.get(action, "The preview is anchored on the named card.")
    if permitted:
        text = f"{text} It is anchored on {node_id or 'the packet'} and {evidence_id}."
    else:
        text = (
            f"{text} The packet issued no permitted excerpt or evidence card, so the "
            "reason names a card only."
        )
    return (
        ReasonOut(
            node_id=node_id,
            evidence_id=evidence_id,
            evidence_kind=kind,
            evidence_state=state,
            text=text,
        ),
        "server",
        rejected,
    )


def _fallback_payload(
    action: str,
    response_model,
    packet: dict[str, Any],
    *,
    db,
    request_id: str,
    charged: int,
    status: str,
    pools: set[str] | None = None,
    details: dict | None = None,
):
    """The local template, validated exactly like a provider response.

    Handbook F08: "Rewire fixtures fall back on invalid pool references after
    generation." A fallback that cannot reference the branch is not a draft; the
    reservation is settled and the caller gets an actionable unavailable state
    instead of an inapplicable patch.
    """
    fallback = response_model.model_validate(fixtures.payload(action, packet))
    # An abstention makes no reference claim, so it is not sent through the
    # reference contract; its reason is bound below like any other. It must
    # still name the card it cannot support: with no card in the packet there is
    # nothing to abstain *from*, so the caller gets an explicit unavailable
    # state rather than a reason naming no node.
    if getattr(fallback, "abstained", False):
        if not packet.get("nodes"):
            _settle(db, request_id, charged, status)
            raise ApiProblem(
                503,
                "fallback_unavailable",
                "The provider output could not be used and the local template could not name "
                "a card to anchor an abstention on this branch, so no draft was returned. "
                "Nothing was changed; the manual path is still available.",
                details=details,
            )
    else:
        try:
            _validate_refs(action, fallback, packet, pools)
        except ValueError as invalid:
            _settle(db, request_id, charged, status)
            raise ApiProblem(
                503,
                "fallback_unavailable",
                "The provider failed and the local template could not satisfy this branch's "
                "references, so no draft was returned. Nothing was changed; the manual path "
                "is still available.",
                details=details,
            ) from invalid
    attempted = list(getattr(fallback, "citations", []) or [])
    dropped, rejections = _bind_citations(action, fallback, packet)
    return fallback, dropped, len(attempted), rejections


def _validate_refs(
    action: str,
    payload: StrictModel,
    packet: dict[str, Any],
    branch_pools: set[str] | None = None,
) -> None:
    node_ids = {node["id"] for node in packet["nodes"]}
    families = {
        node["id"]: node["data"].get("family") for node in packet["nodes"]
    }
    abstained = bool(getattr(payload, "abstained", False))
    if action in {"challenge", "stress"} and not abstained:
        if packet.get("target") and payload.target_id != packet["target"]["id"]:  # type: ignore[attr-defined]
            raise ValueError("the answer changed the issued target")
    if action == "challenge" and not abstained:
        if payload.target_id not in node_ids:  # type: ignore[attr-defined]
            raise ValueError("challenge target is not in the branch")
        if families.get(payload.target_id) != "process":  # type: ignore[attr-defined]
            raise ValueError("challenge target is not a process card")
    if action == "stress" and not abstained:
        if payload.target_id not in node_ids:  # type: ignore[attr-defined]
            raise ValueError("stress target is not in the branch")
        if families.get(payload.target_id) != "process":  # type: ignore[attr-defined]
            raise ValueError("stress target is not a process card")
        # AI-1: the per-scenario results are deterministic. A provider answers to the same
        # computation the fixture uses; it cannot pass a spike that exceeds capacity or close a
        # demand question that has no sourced willingness-to-buy.
        expected = scrutiny.stress_review(packet["args"], packet.get("spans", []))
        given = [
            (item.scenario_id, item.kind, item.outcome)
            for item in payload.scenario_results  # type: ignore[attr-defined]
        ]
        wanted = [
            (item["scenario_id"], item["kind"], item["outcome"]) for item in expected["results"]
        ]
        if given != wanted:
            raise ValueError("stress scenario results do not match the deterministic suite result")
        obstacle_ids = {item.obstacle_id for item in payload.unmodeled_obstacles}  # type: ignore[attr-defined]
        if not {item["obstacle_id"] for item in expected["obstacles"]} <= obstacle_ids:
            raise ValueError("stress omits an unmodeled obstacle")
    if action == "audit" and not abstained:
        if not isinstance(payload, AuditOut) or payload.scope != packet["args"]["scope"]:
            raise ValueError("audit scope differs from the request")
        held = sum(row.decision == "hold" for row in payload.findings)
        if held != payload.hold_count or len(payload.findings) - held != payload.release_count:
            raise ValueError("audit totals disagree with the decisions")
        cards = {node["id"]: node["data"] for node in packet["nodes"]}
        seen = set()
        for finding in payload.findings:
            if finding.node_id not in cards or finding.node_id in seen:
                raise ValueError("audit finding is not unique to an issued card")
            seen.add(finding.node_id)
            card = cards[finding.node_id]
            if finding.decision == "release":
                gates = card.get("gates") or []
                if card["family"] == "process" and (not gates or any(g["state"] != "pass" for g in gates)):
                    raise ValueError("audit cannot release a step without passing gates")
                if card["family"] == "evidence" and card.get("review") != "supported":
                    raise ValueError("audit cannot release unsupported evidence")
            if finding.decision == "hold" and not finding.missing_fact.strip():
                raise ValueError("audit hold names no missing fact")
        for check in payload.missing_checks:  # type: ignore[attr-defined]
            if check.node_id not in node_ids:
                raise ValueError("audit missing check is not in the branch")
        # AI-1: a statement a quote does not support must be reported unsupported, whatever the
        # provider says; stale decisions are recomputed from the revision. Same code as the fixture.
        expected = scrutiny.audit_review(
            packet["args"], packet.get("spans", []), int(packet.get("base_rev", 0))
        )
        reported = {item.statement_id for item in payload.unsupported_statements}  # type: ignore[attr-defined]
        known = {item["id"] for item in packet["args"].get("statements") or []}
        if not {item["statement_id"] for item in expected["unsupported"]} <= reported:
            raise ValueError("audit accepts a quote that does not support its claim")
        if not reported <= known:
            raise ValueError("audit names a statement that was not supplied")
        stale = {item.decision_id for item in payload.stale_decisions}  # type: ignore[attr-defined]
        if stale != {item["decision_id"] for item in expected["stale"]}:
            raise ValueError("audit stale decisions do not match the branch revision")
        linked = known | {item["id"] for item in packet["args"].get("decisions") or []} | node_ids
        for correction in payload.corrections:  # type: ignore[attr-defined]
            if correction.target_id not in linked:
                raise ValueError("audit correction is not linked to a supplied item")
    if action == "rewire" and abstained:
        # The one documented abstention here is "no process card exists to
        # rewire"; there is nothing to reference.
        return
    if action == "rewire":
        # A pool is named either by the constraint card's node id or by the
        # domain resourceId the engine resolves (resourceId ?? node.id). Reading
        # only node ids rejected a valid domain reference and pushed the rewire
        # onto a template that could not reference the pool either.
        # The pool lives on the branch, not necessarily in the target's packet
        # neighbourhood, so the branch's own pool identifiers are the authority.
        pools = set(branch_pools or set()) | {
            node["id"] for node in packet["nodes"] if families.get(node["id"]) == "constraint"
        } | {
            str(node["data"].get("resourceId"))
            for node in packet["nodes"]
            if families.get(node["id"]) == "constraint" and node["data"].get("resourceId")
        }
        for edit in payload.edits:  # type: ignore[attr-defined]
            if edit.target_id not in node_ids:
                raise ValueError("rewire target is not in the branch")
            resource = getattr(edit, "resource_id", None)
            if resource and resource not in pools:
                raise ValueError("rewire insert references a pool that is not in this branch")
    if action == "drill":
        args = packet["args"]
        if payload.family not in args.get("families", []):  # type: ignore[attr-defined]
            raise ValueError("drill family was not offered")
        if payload.phase != args.get("phase"):  # type: ignore[attr-defined]
            raise ValueError("drill phase changed")
    if action == "battle-card":
        candidates = {
            item.get("id")
            for node in packet["nodes"]
            for item in node["data"].get("candidates", [])
        }
        for claim in payload.claim_ids:  # type: ignore[attr-defined]
            if claim not in node_ids or families.get(claim) != "evidence":
                raise ValueError("battle-card claim is not an evidence card")
        for question in payload.question_ids:  # type: ignore[attr-defined]
            if question not in node_ids or families.get(question) != "action":
                raise ValueError("battle-card question is not an action card")
        for risk in payload.risk_ids:  # type: ignore[attr-defined]
            if risk not in node_ids:
                raise ValueError("battle-card risk is not in the branch")
        experiment = payload.experiment_id  # type: ignore[attr-defined]
        if experiment is not None and experiment not in candidates:
            raise ValueError("battle-card experiment is not a candidate")


def _contract_error_text(error: Exception) -> str:
    """A contract failure with its input values removed.

    Pydantic's default message carries `input_value=...`, and that value can be a
    rejected quote. A default log must not repeat rejected quotes (EVAL-1), so
    only the location, the message and the error type survive.
    """
    if isinstance(error, ValidationError):
        parts: list[str] = []
        for item in error.errors()[:4]:
            location = ".".join(str(part) for part in item.get("loc", ()))
            message = str(item.get("msg", "")).replace("\n", " ")
            kind = str(item.get("type", ""))
            parts.append(f"{location or '<root>'}: {message} ({kind})")
        return "; ".join(parts)[:240]
    text = str(error).replace("\n", " ")
    text = re.sub(r"(input_value|input|quote)=(['\"]).*?\2", r"\1=[redacted]", text)
    return text[:240]


def _provider_changed() -> ApiProblem:
    return ApiProblem(409, "provider_changed", "The provider changed. Review the destination again before sending.")


def _stale() -> ApiProblem:
    return ApiProblem(409, "policy_changed", "The approved context changed or expired. Review and request a new draft.")


def _live(expires_at: str) -> None:
    try:
        if datetime.fromisoformat(expires_at) > sharing._now():
            return
    except (ValueError, TypeError):
        pass
    raise _stale()


def _offer(tx, body: ActionBase):
    """Resolve the board, permission, selected bytes and audit inputs in one snapshot."""
    db = sharing._Pinned(tx)
    branch = store.get_branch(db, body.branch_id)
    if branch["blueprint_id"] != body.blueprint_id:
        raise ApiProblem(404, "not_found", "That branch is not in this blueprint.")
    if branch["rev"] != body.base_rev:
        raise ApiProblem(
            409,
            "revision_conflict",
            f"The branch is at revision {branch['rev']}, not {body.base_rev}.",
        )

    plan_boundary.require_legacy(branch["graph"])
    envelope = read_envelope(db, body.blueprint_id, "provider", body.branch_id)
    if (envelope.get("destination") != "provider" or envelope.get("blueprint_id") != body.blueprint_id
            or envelope.get("branch_id") != body.branch_id or envelope.get("branch_revision") != body.base_rev
            or not all(re.fullmatch(r"[0-9a-f]{64}", envelope.get(k) or "")
                       for k in ("policy_revision", "permitted_fingerprint"))):
        raise _stale()
    _live(envelope.get("expires_at", ""))
    spans = _resolve_spans(db, body, envelope)
    args = body.args.model_dump(mode="json")
    if isinstance(body, AuditIn) and args.get("decisions"):
        # Resolve staleness on both the initial read and any later recheck:
        # an audit may reference a run from another changing branch.
        args["decisions"] = scrutiny.resolve_decisions(
            tx, body.blueprint_id, body.branch_id, body.base_rev, args["decisions"]
        )
    # Restoring a withdrawn source allows a *new* request; it cannot revive
    # consent for an older queued or cached disclosure. Keep this marker local.
    latest = tx.execute(
        "SELECT id FROM withdrawals WHERE blueprint_id=? ORDER BY rowid DESC LIMIT 1",
        (body.blueprint_id,),
    ).fetchone()
    policy = (envelope["policy_revision"], envelope["permitted_fingerprint"], latest["id"] if latest else None)
    return branch, envelope, spans, args, policy


def _run(action: str, body: ActionBase, request: Request) -> dict[str, Any]:
    request_model, response_model = MODELS[action]
    if not isinstance(body, request_model):
        raise ApiProblem(422, "invalid_action", "The request did not match its action schema.")
    db = request.app.state.database
    settings: Settings = request.app.state.settings
    provider = request.app.state.provider
    destination = _provider_info(provider)["provider_guard"]
    expected = request.headers.get("X-AXIOM-Expected-Provider")
    if expected is not None and (not expected or expected != destination):
        raise _provider_changed()
    with db.connection() as tx:
        tx.execute("BEGIN")
        branch, envelope, spans, args, policy = _offer(tx, body)
    nodes = branch["graph"]["nodes"]
    # A pool is named by the constraint card's id or by the resource identifier
    # the engine resolves (resourceId ?? node.id). A process card's own resource
    # is a real identifier in the branch even when no constraint card models it
    # yet: inserting a step into that same pool is a valid edit, not an invented
    # reference.
    pools = {
        node["id"] for node in nodes if node["data"].get("family") == "constraint"
    } | {
        str(node["data"].get("resourceId"))
        for node in nodes
        if node["data"].get("family") in {"constraint", "process"}
        and node["data"].get("resourceId")
    }
    if body.target_id:
        target = next((node for node in nodes if node["id"] == body.target_id), None)
        if target is None:
            raise ApiProblem(422, "invalid_target", "That target is not in this branch.")
        if action in {"challenge", "rewire", "stress"} and target["data"].get("family") != "process":
            raise ApiProblem(
                422,
                "invalid_target",
                "Challenge, Stress and Re-Wire target a process card.",
            )

    # Raw Field Logs, private drill answers and evidence prose never enter the
    # packet: nodes are filtered to the target's neighbourhood and stripped.
    blocked_cards = _blocked_cards(nodes, envelope)
    if body.target_id and body.target_id in blocked_cards:
        raise ApiProblem(
            422,
            "provider_blocked",
            f"Card {body.target_id} cannot be sent to a provider ({blocked_cards[body.target_id]}).",
        )
    nodes = [node for node in nodes if str(node.get("id")) not in blocked_cards]
    edges = [
        edge
        for edge in branch["graph"]["edges"]
        if str(edge.get("source")) not in blocked_cards and str(edge.get("target")) not in blocked_cards
    ]
    withheld_fields, withheld_labels = _private_lineage(envelope, nodes)
    private_sources, private_logs = _restriction(envelope)
    restricted = envelope["restricted"] or private_sources > 0 or private_logs > 0
    # The Studio Stress form derives these two totals from the board. Node
    # redaction alone does not protect numbers copied into action arguments.
    if isinstance(body, StressIn) and body.args.contract is not None and (
        restricted or withheld_fields or blocked_cards or set(envelope["withheld_fact_ids"]) - {"claims"}
    ):
        raise ApiProblem(422, "provider_blocked", "A restricted input prevents sharing this numeric stress test.")
    packet: dict[str, Any] = {
        "blueprint_id": body.blueprint_id,
        "branch_id": body.branch_id,
        "base_rev": body.base_rev,
        "request_id": body.request_id,
        "nodes": _public_nodes(
            _neighbourhood(nodes, edges, body.target_id),
            withheld_fields,
            restricted,
        ),
        "spans": spans,
        "args": args,
    }
    # Reviewed ordering, not a wider corpus: the packet's contents are unchanged,
    # only which permitted facts lead. A private span never reaches this call.
    query = " ".join(
        part for part in (args.get("topic"), args.get("desired_outcome")) if isinstance(part, str)
    )
    packet["retrieval"] = {
        "query": query,
        "nodes": retrieval.rank_nodes(packet["nodes"], query),
        "spans": retrieval.rank_spans(spans, query),
    }
    packet["target"] = _target(packet, body)

    def validate(tx) -> None:
        # Any change in the waiting room invalidates the original disclosure.
        # Use the original deadline: reading a new envelope cannot renew it.
        latest, grants, selected, resolved, current_policy = _offer(tx, body)
        if (latest != branch or selected != spans or resolved != args
                or current_policy != policy
                or grants["generation_id"] != envelope["generation_id"]):
            raise _stale()
        if request.app.state.provider is not provider or _provider_info(provider)["provider_guard"] != destination:
            raise _provider_changed()
        _live(envelope["expires_at"])

    request_hash = _hash(action, body, packet, destination)
    cache: PreviewCache = request.app.state.preview_cache
    cached = cache.get(body.request_id)
    if cached is not None:
        if cached.policy != policy:
            raise _stale()
        if cached.request_hash != request_hash:
            raise ApiProblem(
                409,
                "request_conflict",
                "That request id already belongs to a different request.",
            )
        with db.connection() as tx:
            tx.execute("BEGIN")
            validate(tx)
            _live(cached.expires_at)
        return cached.response

    amount = FIXTURE_MICROUSD if isinstance(provider, FixtureProvider) else settings.request_budget_microusd
    origin = "fixture" if isinstance(provider, FixtureProvider) else "live"
    warnings: list[str] = []
    if blocked_cards:
        warnings.append(
            f"{len(blocked_cards)} card(s) were withheld from this preview because the sharing "
            "record withdrew or blocks them: " + ", ".join(sorted(blocked_cards)) + "."
        )
    if restricted:
        warnings.append(
            f"Every modeled quantity was withheld from this preview: {private_sources} private "
            f"source(s) and {private_logs} private observation(s) exist for this blueprint. "
            "The cards, owners and relationships still travel so the assistant can ask a question; "
            "mark the evidence shareable before sending numbers."
        )
    if withheld_labels:
        warnings.append(
            f"{len(withheld_labels)} field(s) were withheld from this preview because the "
            "observation that produced them is private or no longer on the branch: "
            + ", ".join(withheld_labels)
            + "."
        )
    started = time.perf_counter()
    status, charged = "settled", amount
    # Usage reported by this call only; stays None when the call failed.
    call_usage: dict[str, Any] | None = None
    dropped_citations: list[str] = []
    citation_rejections: list[dict[str, str]] = []
    # Counted before binding can filter: a fabricated reference costs the
    # attempt even when the delivered document carries no invalid quote.
    attempted_citations: list[Any] = []
    fallback_attempts = 0
    # M1.5: a parse failure, a schema failure and a reference rejection are
    # different stages; each is counted where it happened.
    parse_failures = 0
    schema_failures = 0
    reference_failures = 0
    reserved = False
    schema = prompts.schema_for(action)
    try:
        with _GENERATION_LOCK:
            _reserve(db, body, action, request_hash, amount, settings.daily_budget_microusd, validate)
            reserved = True
            # The usage that settles THIS request travels with THIS call's
            # response. Reading it from the provider after the lock is released
            # let a concurrent request overwrite it (D-58).
            raw, call_usage = unpack_response(
                provider.generate(action, packet, schema)
            )
        try:
            json.loads(raw)
        except (TypeError, ValueError):
            parse_failures = 1
            raise
        try:
            payload = response_model.model_validate_json(raw)
        except ValidationError:
            schema_failures = 1
            raise
        attempted_citations = list(getattr(payload, "citations", []) or [])
        if getattr(payload, "abstained", False):
            # A valid abstention makes no draft claim and must not carry
            # citations: an excerpt would be a claim the skill said it could not
            # support. Count the attempts and reject them by name.
            if attempted_citations:
                citation_rejections = [
                    {
                        "source_id": str(citation.source_id),
                        "excerpt_id": citation.excerpt_id or "",
                        "source_version_id": citation.source_version_id or "",
                        "reason": "abstention_carries_no_claims",
                    }
                    for citation in attempted_citations
                ]
                dropped_citations = [str(citation.source_id) for citation in attempted_citations]
                payload.citations = []  # type: ignore[attr-defined]
        else:
            try:
                _validate_refs(action, payload, packet, pools)
            except (ValueError, ApiProblem):
                # A referential contract failure (an off-packet target or
                # citation) is the reference stage; a programming error is not.
                reference_failures = 1
                raise
            dropped_citations, citation_rejections = _bind_citations(
                action, payload, packet
            )
            # The stage fails once if any citation cannot be bound; the number of
            # dropped citations stays on `rejected_citations`.
            reference_failures = 1 if dropped_citations else 0
    except (httpx.TimeoutException, TimeoutError) as error:
        if not reserved:
            raise
        # An ambiguous timeout keeps the reserved maximum, never refunds it. It
        # is also the one abort the server can witness: the call never settled.
        status, charged = "uncertain", amount
        payload, dropped_citations, fallback_attempts, citation_rejections = _fallback_payload(
            action,
            response_model,
            packet,
            db=db,
            request_id=body.request_id,
            charged=charged,
            status=status,
            pools=pools,
            details={
                "parse_failures": parse_failures,
                "schema_failures": schema_failures,
                "reference_failures": reference_failures,
            },
        )
        origin = "template"
        reference_failures = 1 if dropped_citations else reference_failures
        warnings.append(
            "The provider timed out; the reserved budget is held as uncertain. "
            f"A labeled local template is shown. ({type(error).__name__})"
        )
    except Exception as error:  # noqa: BLE001 - one boundary owns all provider failure
        if not reserved:
            raise  # A denied disclosure is never retried as a local fallback.
        origin = "template"
        charged = 0 if isinstance(provider, FixtureProvider) else amount
        detail = _contract_error_text(error)
        refused = (
            error.response.status_code
            if isinstance(error, httpx.HTTPStatusError)
            else None
        )
        if refused is not None and 400 <= refused < 500:
            # A gateway 4xx means it refused before generating anything, so no
            # tokens were billed. Holding the full reservation for a rejected key
            # or an exhausted allowance drained the daily budget in four tries.
            charged = 0
            warnings.append(
                f"The provider refused this request (HTTP {refused}); nothing was charged "
                "and the reserved budget was released. A labeled local template is shown."
            )
        else:
            warnings.append(
                "The provider output did not satisfy the contract; a labeled local template is shown. "
                f"({type(error).__name__}: {detail})"
            )
            # A response the gateway answered but the contract refused (truncated,
            # empty, an error body) may still have been billed, and it carries
            # that call's own usage. Settle at what it reports (R1-10); with no
            # report the full reservation is held, which is the conservative side.
            # The same holds when the provider answered (its usage rode back with
            # the response) and the text then failed JSON or schema validation.
            failed_usage = error.usage if isinstance(error, ProviderCallError) else call_usage
            reported_failure = _reported_microusd(failed_usage)
            if reported_failure is not None and not isinstance(provider, FixtureProvider):
                call_usage = failed_usage
                charged = reported_failure
        # Validate the fallback AFTER the charge is known, so a refusal settles
        # the reservation it actually owes before the caller is told no draft
        # could be made from this branch.
        payload, dropped_citations, fallback_attempts, citation_rejections = _fallback_payload(
            action,
            response_model,
            packet,
            db=db,
            request_id=body.request_id,
            charged=charged,
            status=status,
            pools=pools,
            details={
                "parse_failures": parse_failures,
                "schema_failures": schema_failures,
                "reference_failures": reference_failures,
            },
        )
        reference_failures = 1 if dropped_citations else reference_failures
    # AI-1: every response states its reason. Binding happens after both paths,
    # so a template abstention and a provider draft are checked the same way.
    bound_reason, reason_origin, reason_rejected = _bind_reason(action, payload, packet)
    payload.reason = bound_reason  # type: ignore[assignment]
    abstained = bool(getattr(payload, "abstained", False))
    if reason_rejected:
        reference_failures = 1
        warnings.append(
            "The assistant's stated reason named a node or evidence id that was not issued "
            "with this packet, so it was rejected and replaced by a reason bound to the packet. "
            "No rejected text is repeated here."
        )
    # The gateway reports the actual charge for the request; when it does, that
    # is what the ledger settles. A flat reservation cannot be an invoice.
    if dropped_citations:
        # Rejections are named by identifier and reason only: a rejected quote
        # must not be repeated into the default log.
        reasons = sorted({item["reason"] for item in citation_rejections}) or ["unbound"]
        warnings.append(
            f"{len(dropped_citations)} citation(s) were dropped "
            f"({', '.join(reasons)}) because the quote was not issued with this "
            "preview in that excerpt: " + ", ".join(sorted(set(dropped_citations))) + "."
        )
    reported = _reported_microusd(call_usage)
    if reported is not None and origin == "live":
        charged = reported
        status = "settled"
    # A legitimate zero, an unpriced reservation and an ambiguous timeout are
    # different facts; a single nullable amount could not say which.
    if status == "uncertain":
        charge_state = "uncertain"
    elif charged == 0:
        charge_state = "zero"
    elif origin == "live" and reported is None:
        charge_state = "reserved"
    else:
        charge_state = "settled"
    _settle(db, body.request_id, charged, status)
    # Handbook 6.6 item 6: every generation reports what the evaluation set will
    # score - a valid draft, an abstention, surviving and unsupported claims,
    # latency, tokens and charge - so a release decision reads one shape whether
    # the provider was live or local.
    elapsed_ms = (time.perf_counter() - started) * 1000
    from .evaluation import score_response

    payload_record = payload.model_dump(mode="json")
    measures = score_response(
        action=action,
        case_key=body.request_id,
        payload=payload_record,
        packet=packet,
        latency_ms=int(round(elapsed_ms)),
        first_preview_ms=int(round(elapsed_ms)),
        aborted=status == "uncertain",
        charge_microusd=charged,
        charge_state=charge_state,
        charge_reserved_microusd=amount,
        charge_reported_microusd=reported,
        origin=origin,
        attempted_citations=(
            len(attempted_citations) if attempted_citations else fallback_attempts
        ),
        rejected_citations=len(dropped_citations),
        delivered_citations=len(getattr(payload, "citations", []) or []),
        citation_rejections=citation_rejections,
        reason_node_id=bound_reason.node_id,
        reason_evidence_id=bound_reason.evidence_id,
        reason_origin=reason_origin,
        reason_rejected=reason_rejected,
        abstained=abstained,
        abstention_reason=str(getattr(payload, "abstention_reason", "") or ""),
        tokens=tokens_from_usage(call_usage),
        parse_failures=parse_failures,
        schema_failures=schema_failures,
        reference_failures=reference_failures,
    )
    # The AI-1 reason and abstention state are response-level fields, not part
    # of the skill's own draft. Keeping them out of the payload preserves the
    # route shape every existing client reads and keeps the draft comparable
    # across providers.
    public_payload = {
        key: value
        for key, value in payload_record.items()
        if key not in {"reason", "abstained", "abstention_reason"}
    }
    response = {
        "request_id": body.request_id,
        "branch_id": body.branch_id,
        "base_rev": body.base_rev,
        "origin": origin,
        # One word a decision reads: validated, abstained, fallback or invalid.
        "outcome": measures.outcome,
        "payload": public_payload,
        # AI-1: the reason is a field of the response, tied to the packet; the
        # contract is returned beside it so the client can show both.
        "reason": bound_reason.model_dump(mode="json"),
        "contract": skills.contract_for(action),
        "citation_rejections": citation_rejections,
        "warnings": warnings,
        "measures": measures.as_record(),
    }
    response["policy"] = {
        "envelope_id": envelope["envelope_id"],
        "policy_revision": envelope["policy_revision"],
        "permitted_fingerprint": envelope["permitted_fingerprint"],
        "withheld_cards": sorted(blocked_cards),
    }
    # A provider can take minutes. Account for the actual call above, but
    # never deliver or cache a draft whose authority expired in the meantime.
    with db.connection() as tx:
        tx.execute("BEGIN")
        validate(tx)
        cache.put(body.request_id, _Preview(request_hash, response, policy, envelope["expires_at"]))
    return response


def _provider_info(provider) -> dict[str, str]:
    """Only the model label and host are displayed, never credentials or URL paths."""
    from .llm import GeminiProvider, OpenAICompatibleProvider

    fixture = isinstance(provider, FixtureProvider)
    if fixture:
        label, destination = "fixture", "local"
    elif isinstance(provider, (OpenAICompatibleProvider, GeminiProvider)):
        destination = getattr(provider, "base_url", "https://generativelanguage.googleapis.com")
        label = f"{provider.name}:{provider.model}"
    else:
        return {"provider": "live", "provider_label": "", "provider_guard": "", "provider_host": ""}
    try:
        host = "local" if fixture else urlsplit(destination).hostname
    except ValueError:
        host = None
    guard = hashlib.sha256(json.dumps([label, destination]).encode()).hexdigest() if host else ""
    return {"provider": "fixture" if fixture else "live", "provider_label": label,
            "provider_guard": guard, "provider_host": host or ""}


@router.get("/usage")
def usage(request: Request) -> dict[str, Any]:
    """Today's provider ledger: what was reserved, what was charged, what is left.

    A flat reservation is not proof of actual spend. This reports the recorded
    status of every request, including an uncertain charge that is still held.
    """
    db = request.app.state.database
    settings: Settings = request.app.state.settings
    day = _day()
    with db.connection() as connection:
        rows = connection.execute(
            """SELECT status, COUNT(*) AS n,
                      COALESCE(SUM(COALESCE(charged_microusd, reserved_microusd)),0) AS committed,
                      COALESCE(SUM(COALESCE(charged_microusd,0)),0) AS charged
               FROM ai_runs WHERE budget_day=? GROUP BY status""",
            (day,),
        ).fetchall()
    by_status = {
        row["status"]: {
            "requests": row["n"],
            # A settled request counts what it actually charged; an uncertain or
            # failed one still holds its reservation.
            "committed_microusd": row["committed"],
            "charged_microusd": row["charged"],
        }
        for row in rows
    }
    spent = sum(int(item["committed_microusd"]) for item in by_status.values())
    return {
        "day": day,
        "daily_limit_microusd": settings.daily_budget_microusd,
        "spent_or_held_microusd": spent,
        "remaining_microusd": max(0, settings.daily_budget_microusd - spent),
        "by_status": by_status,
        **_provider_info(request.app.state.provider),
    }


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


def run_skill(action: str, body: ActionBase, request: Request) -> dict[str, Any]:
    """The seam the W6c skill routes call (api/axiom/skills_api.py).

    One runner keeps the new skills under the same envelope, budget, cache,
    validation, fallback and measures as the five original actions; a second
    implementation would be a second set of rules.
    """
    if action not in MODELS:
        raise ApiProblem(404, "skill_not_found", f"No skill named {action!r} is served.")
    return _run(action, body, request)
