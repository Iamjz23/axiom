"""Five bounded actions: strict request/response contracts, budget, previews only.

A request never mutates a branch. It may cite only a source span that belongs
to the same blueprint, and the server checks the exact quoted characters. An
invalid provider response falls back to a labeled local template; both paths
leave the graph untouched.
"""

from __future__ import annotations

import time

import hashlib
import json
import threading
from datetime import datetime, timezone
from typing import Annotated, Any, Literal, Union

import httpx
from fastapi import APIRouter, Request
from pydantic import Field, ValidationError

from . import fixtures, prompts, retrieval, store
from .config import Settings
from .envelope import read_envelope
from .errors import ApiProblem
from .grounding import bind_quote
from .llm import FixtureProvider, ProviderCallError, provider_for, unpack_response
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


class PreviewCache:
    """In-memory replay for repeated request ids, scoped to one app instance."""

    MAX_ENTRIES = 50

    def __init__(self) -> None:
        self._lock = threading.Lock()
        self._items: dict[str, tuple[str, dict[str, Any]]] = {}
        # The policy identity each preview was made under (D-55: the cache key
        # carries the policy revision and the permitted-packet fingerprint).
        self._policy: dict[str, tuple[str, str]] = {}

    def get(self, request_id: str) -> tuple[str, dict[str, Any]] | None:
        with self._lock:
            return self._items.get(request_id)

    def policy(self, request_id: str) -> tuple[str, str] | None:
        with self._lock:
            return self._policy.get(request_id)

    def put(
        self,
        request_id: str,
        request_hash: str,
        response: dict[str, Any],
        policy: tuple[str, str] | None = None,
    ) -> None:
        with self._lock:
            if request_id not in self._items and len(self._items) >= self.MAX_ENTRIES:
                oldest = next(iter(self._items))
                self._items.pop(oldest, None)
                self._policy.pop(oldest, None)
            self._items[request_id] = (request_hash, response)
            if policy is not None:
                self._policy[request_id] = policy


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
    excerpt_id: str | None = Field(default=None, max_length=64)
    target_key: str | None = Field(default=None, max_length=64)
    start: int | None = Field(default=None, ge=0)
    end: int | None = Field(default=None, ge=0)
    sha256: str | None = Field(default=None, min_length=64, max_length=64)


class DeconstructOut(StrictModel):
    payer: str = Field(max_length=200)
    trigger: str = Field(max_length=200)
    outcome: str = Field(max_length=200)
    unit_label: str | None = Field(default=None, max_length=40)
    decision_owner: str | None = Field(default=None, max_length=120)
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


class RewireOut(StrictModel):
    name: str = Field(min_length=1, max_length=160)
    target_id: str = Field(min_length=1, max_length=64)
    # Handbook 6.4: every operational change names one of the six typed
    # operators, so the preview can show the countercase that operator owes.
    operator: OperatorId = "assist_and_review"
    edits: list[RewireEdit] = Field(default_factory=list, max_length=8)
    # Handbook 6.4: an operation names the affected field or step, before/after
    # state, the person responsible, implementation burden, the affected guard,
    # the evidence requirement and the rollback.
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


class DrillOut(StrictModel):
    family: Literal[
        "capacity_and_bottleneck", "accountable_handoff", "missing_input", "cross_sector"
    ]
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


def _hash(body: StrictModel, spans: list[dict[str, Any]]) -> str:
    """The request fingerprint binds the resolved spans, not just their ids.

    Re-versioning a source changes its span hash, so the same request id can no
    longer replay a preview that quoted different bytes.
    """
    payload = body.model_dump(mode="json")
    payload["resolved_spans"] = [
        {key: span[key] for key in ("source_id", "start", "end", "sha256")}
        for span in spans
    ]
    return hashlib.sha256(
        json.dumps(payload, sort_keys=True).encode("utf-8")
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
            if row["share_scope"] != "shareable" or span.source_id not in allowed:
                raise ApiProblem(
                    422,
                    "private_source",
                    "That source is private. Mark a shareable version before sending an excerpt.",
                )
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


# Fields a Field Log can write. Each one may name the observation that produced
# it; a private or vanished observation keeps that value out of a provider packet.
LINEAGE_FIELDS = {
    "requestedUnits",
    "unitPriceCents",
    "fixedWeeklyCents",
    "availableSeconds",
    "activeSeconds",
    "setupSeconds",
}


def _private_lineage(db, nodes: list[dict[str, Any]]) -> tuple[set[tuple[str, str]], list[str]]:
    """Drop every field whose recorded observation is private or missing.

    A preview that sent the value would launder a private measurement into a
    public-looking number. The rest of the card still travels; only the field
    with unresolved lineage is withheld, and the response says how many.
    """
    claims: dict[str, list[tuple[str, str]]] = {}
    for node in nodes:
        data = node.get("data") or {}
        meta = data.get("fieldMeta")
        if not isinstance(meta, dict):
            continue
        for field, entry in meta.items():
            if field not in LINEAGE_FIELDS or not isinstance(entry, dict):
                continue
            claim = entry.get("claimId")
            if isinstance(claim, str) and claim:
                claims.setdefault(claim, []).append((str(node.get("id")), field))
    if not claims:
        return set(), []
    placeholders = ",".join("?" for _ in claims)
    with db.connection() as connection:
        rows = connection.execute(
            f"SELECT id, share_scope FROM field_logs WHERE id IN ({placeholders})",
            tuple(claims),
        ).fetchall()
    scope = {row["id"]: row["share_scope"] for row in rows}
    dropped: set[tuple[str, str]] = set()
    withheld: list[str] = []
    for claim, targets in claims.items():
        if scope.get(claim) == "shareable":
            continue
        for node_id, field in targets:
            dropped.add((node_id, field))
            withheld.append(f"{node_id}.{field}")
    return dropped, sorted(withheld)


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


def _bind_citations(
    action: str, payload: StrictModel, packet: dict[str, Any]
) -> list[str]:
    """Attach server spans to accepted citations; drop any unbindable one.

    A model that cites a source it was never given has produced an unsupported
    claim. The claim is discarded, the rest of the draft is kept, and the caller
    names the loss. Raising here threw away a whole draft for one bad reference,
    which is how a live preview turned into a template every time a case carried
    an evidence card but no source.
    """
    if action != "deconstruct":
        return []
    spans = {span["source_id"]: span for span in packet["spans"]}
    kept = []
    dropped: list[str] = []
    for citation in payload.citations:  # type: ignore[attr-defined]
        span = spans.get(citation.source_id)
        bound = bind_quote(span, citation.quote) if span is not None else None
        if bound is None:
            dropped.append(citation.source_id)
            continue
        citation.excerpt_id = bound.excerpt_id
        citation.start = bound.start
        citation.end = bound.end
        citation.sha256 = bound.source_hash
        kept.append(citation)
    payload.citations = kept  # type: ignore[attr-defined]
    return dropped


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
    dropped = _bind_citations(action, fallback, packet)
    return fallback, dropped, len(attempted)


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
    if action == "challenge":
        if payload.target_id not in node_ids:  # type: ignore[attr-defined]
            raise ValueError("challenge target is not in the branch")
        if families.get(payload.target_id) != "process":  # type: ignore[attr-defined]
            raise ValueError("challenge target is not a process card")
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

    nodes = branch["graph"]["nodes"]
    pools = {
        node["id"] for node in nodes if node["data"].get("family") == "constraint"
    } | {
        str(node["data"].get("resourceId"))
        for node in nodes
        if node["data"].get("family") == "constraint" and node["data"].get("resourceId")
    }
    if body.target_id:
        target = next((node for node in nodes if node["id"] == body.target_id), None)
        if target is None:
            raise ApiProblem(422, "invalid_target", "That target is not in this branch.")
        if action in {"challenge", "rewire"} and target["data"].get("family") != "process":
            raise ApiProblem(422, "invalid_target", "Challenge and Re-Wire target a process card.")

    # Raw Field Logs, private drill answers and evidence prose never enter the
    # packet: nodes are filtered to the target's neighbourhood and stripped.
    # D-55 / W3c: the packet is composed from the provider envelope. It is read
    # once, here, and a withdrawn or blocked card, claim or source span is refused
    # by name before anything is assembled.
    envelope = read_envelope(db, body.blueprint_id, "provider", body.branch_id)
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
    spans = _resolve_spans(db, body, envelope)
    withheld_fields, withheld_labels = _private_lineage(db, nodes)
    private_sources, private_logs = _restriction(envelope)
    restricted = envelope["restricted"] or private_sources > 0 or private_logs > 0
    policy = (envelope["policy_revision"], envelope["permitted_fingerprint"])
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
        "args": body.args.model_dump(mode="json"),
    }
    # Reviewed ordering, not a wider corpus: the packet's contents are unchanged,
    # only which permitted facts lead. A private span never reaches this call.
    args = body.args.model_dump(mode="json")
    query = " ".join(
        part for part in (args.get("topic"), args.get("desired_outcome")) if isinstance(part, str)
    )
    packet["retrieval"] = {
        "query": query,
        "nodes": retrieval.rank_nodes(packet["nodes"], query),
        "spans": retrieval.rank_spans(spans, query),
    }
    packet["target"] = _target(packet, body)

    request_hash = _hash(body, spans)
    cache: PreviewCache = request.app.state.preview_cache
    cached = cache.get(body.request_id)
    if cached is not None:
        prior_policy = cache.policy(body.request_id)
        if prior_policy is not None and prior_policy[0] != policy[0]:
            raise ApiProblem(
                409,
                "policy_changed",
                "The sharing state changed after this preview was made, so it is not replayed. "
                "Ask again with a new request id.",
            )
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
    # Counted before binding can filter: a fabricated reference costs the
    # attempt even when the delivered document carries no invalid quote.
    attempted_citations: list[Any] = []
    fallback_attempts = 0
    # M1.5: a parse failure, a schema failure and a reference rejection are
    # different stages; each is counted where it happened.
    parse_failures = 0
    schema_failures = 0
    reference_failures = 0
    try:
        with _GENERATION_LOCK:
            # The usage that settles THIS request travels with THIS call's
            # response. Reading it from the provider after the lock is released
            # let a concurrent request overwrite it (D-58).
            raw, call_usage = unpack_response(
                provider.generate(action, packet, prompts.schema_for(action))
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
        try:
            _validate_refs(action, payload, packet, pools)
        except (ValueError, ApiProblem):
            # A referential contract failure (an off-packet target or citation)
            # is the reference stage; a programming error is not.
            reference_failures = 1
            raise
        dropped_citations = _bind_citations(action, payload, packet)
        # The stage fails once if any citation cannot be bound; the number of
        # dropped citations stays on `rejected_citations`.
        reference_failures = 1 if dropped_citations else 0
    except (httpx.TimeoutException, TimeoutError) as error:
        # An ambiguous timeout keeps the reserved maximum, never refunds it.
        status, charged = "uncertain", amount
        payload, dropped_citations, fallback_attempts = _fallback_payload(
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
        origin = "template"
        charged = 0 if isinstance(provider, FixtureProvider) else amount
        detail = str(error).strip().replace("\n", " ")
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
                f"({type(error).__name__}: {detail[:240]})"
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
        payload, dropped_citations, fallback_attempts = _fallback_payload(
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
    # The gateway reports the actual charge for the request; when it does, that
    # is what the ledger settles. A flat reservation cannot be an invoice.
    if dropped_citations:
        warnings.append(
            f"{len(dropped_citations)} citation(s) were dropped because the source was not "
            "sent with this preview: " + ", ".join(sorted(set(dropped_citations))) + "."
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
    # score - a valid draft, surviving and unsupported claims, latency and charge -
    # so a release decision reads one shape whether the provider was live or local.
    elapsed_ms = (time.perf_counter() - started) * 1000
    from .evaluation import score_response

    measures = score_response(
        action=action,
        case_key=body.request_id,
        payload=payload.model_dump(mode="json"),
        packet=packet,
        latency_ms=int(round(elapsed_ms)),
        charge_microusd=charged,
        charge_state=charge_state,
        origin=origin,
        attempted_citations=(
            len(attempted_citations) if attempted_citations else fallback_attempts
        ),
        rejected_citations=len(dropped_citations),
        delivered_citations=len(getattr(payload, "citations", []) or []),
        parse_failures=parse_failures,
        schema_failures=schema_failures,
        reference_failures=reference_failures,
    )
    response = {
        "request_id": body.request_id,
        "branch_id": body.branch_id,
        "base_rev": body.base_rev,
        "origin": origin,
        "payload": payload.model_dump(mode="json"),
        "warnings": warnings,
        "measures": {
            "action": measures.action,
            "valid_draft": measures.valid_draft,
            "usable": measures.usable,
            "criteria_met": measures.criteria_met,
            "criteria_missing": measures.criteria_missing,
            "surviving_claims": measures.surviving_claims,
            "unsupported_claims": measures.unsupported_claims,
            "preserved_conditions": measures.preserved_conditions,
            "conditions_offered": measures.conditions_offered,
            "dropped_conditions": measures.dropped_conditions,
            "actionable_questions": measures.actionable_questions,
            "attempted_citations": measures.attempted_citations,
            "rejected_citations": measures.rejected_citations,
            "delivered_citations": measures.delivered_citations,
            "excerpts_offered": measures.excerpts_offered,
            "origin": measures.origin,
            "fallback": measures.fallback,
            "latency_ms": measures.latency_ms,
            "charge_microusd": measures.charge_microusd,
            "charge_state": measures.charge_state,
            "parse_failures": measures.parse_failures,
            "schema_failures": measures.schema_failures,
            "reference_failures": measures.reference_failures,
        },
    }
    response["policy"] = {
        "envelope_id": envelope["envelope_id"],
        "policy_revision": envelope["policy_revision"],
        "permitted_fingerprint": envelope["permitted_fingerprint"],
        "withheld_cards": sorted(blocked_cards),
    }
    cache.put(body.request_id, request_hash, response, policy)
    return response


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
        "provider": "fixture" if isinstance(request.app.state.provider, FixtureProvider) else "live",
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
