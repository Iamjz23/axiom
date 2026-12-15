"""HTTP routes: twelve operations, no accounts, one operator on loopback."""

from __future__ import annotations

import hashlib
import re
from typing import Annotated, Any, Literal

from fastapi import APIRouter, Request
from pydantic import Field, field_validator

from . import (
    ENGINE_VERSION,
    assessments,
    RELEASE_VERSION,
    __version__,
    decisions,
    outcomes,
    protocol,
    replay,
    store,
    trials,
)
from .db import SCHEMA_VERSION
from .errors import ApiProblem
from .graph import GRAPH_SCHEMA_VERSION, LEGACY_GRAPH_SCHEMA_VERSIONS, GraphIn
from .grounding import locate_quote
from .imports import batches
from .schemas import StrictModel
from .studio_api import _AtomicStore
from .synthesis import GhostInput

router = APIRouter(prefix="/api")


def _db(request: Request):
    return request.app.state.database


class IntentFields(StrictModel):
    """UX-01: what a board is for, declared before the work starts.

    The length bounds live here and again in the store, because the store is
    callable without FastAPI. Evidence is at most eight short entries; a board
    that has more than that to show should be split, not pasted.
    """

    path: Literal["role", "workflow", "offer"]
    decision: str = Field(min_length=1, max_length=500)
    decision_owner: str = Field(min_length=1, max_length=120)
    evidence: list[Annotated[str, Field(max_length=500)]] = Field(default_factory=list, max_length=8)
    day_end_artifact: str = Field(min_length=1, max_length=300)
    start_mode: Literal["sample", "private", "blank"]
    pack_id: str | None = Field(default=None, max_length=64)
    source_id: str | None = Field(default=None, max_length=80)


class BlueprintIn(StrictModel):
    title: str = Field(min_length=1, max_length=120)
    mode: Literal["business", "career", "workflow"] = "business"
    graph: GraphIn | None = None
    blueprint_id: str | None = Field(default=None, max_length=64)
    branch_id: str | None = Field(default=None, max_length=64)
    # Optional: a legacy payload without it still creates a board with no intent.
    intent: IntentFields | None = None


class IntentIn(IntentFields):
    # The revision the caller read; null when no intent exists yet.
    base_rev: int | None = None


class IntentSeenIn(StrictModel):
    branch_id: str = Field(min_length=1, max_length=64)
    rev: int = Field(ge=0)
    run_id: str | None = Field(default=None, max_length=64)


class BranchSaveIn(StrictModel):
    base_rev: int = Field(ge=0, le=2**63 - 1)
    graph: GraphIn
    command_id: str | None = Field(default=None, pattern=r"^[0-9a-f]{32}$", max_length=32)

    @field_validator("command_id")
    @classmethod
    def valid_command(cls, key: str | None) -> str:
        if key is None:
            raise ValueError("Omit a legacy command key; do not pass null.")
        return key


class ForkIn(StrictModel):
    child_id: str = Field(min_length=1, max_length=64)
    name: str = Field(min_length=1, max_length=120)
    base_rev: int = Field(ge=0, le=2**63 - 1)
    graph: GraphIn | None = None
    synthesis: GhostInput | None = None
    upgrade: Literal["routed-week/2", "routed-week/3"] | None = None

    @field_validator("upgrade")
    @classmethod
    def explicit_upgrade(cls, value):
        if value is None:
            raise ValueError("Omit upgrade on an ordinary fork.")
        return value


class BlueprintPatch(StrictModel):
    title: str = Field(min_length=1, max_length=120)


class SourceIn(StrictModel):
    # Paired only for a new project's initial paste; old versioned adds omit both.
    branch_id: str | None = Field(default=None, min_length=1, max_length=64)
    base_rev: int | None = Field(default=None, ge=0, le=2**53-1)
    title: str = Field(min_length=1, max_length=200)
    text: str = Field(min_length=1, max_length=200_000)
    author: str | None = Field(default=None, max_length=120)
    source_type: str = Field(default="pasted", min_length=1, max_length=40)
    captured_at: str | None = Field(default=None, max_length=40)
    as_of: str | None = Field(default=None, max_length=40)
    url: str | None = Field(default=None, max_length=2000)
    share_scope: Literal["private", "shareable"] = "private"
    source_key: str | None = Field(default=None, max_length=64)
    source_id: str | None = Field(default=None, max_length=64)
    # DATA-3: collection context, so the source can be judged against a period
    # and a place rather than only read.
    purpose: str | None = Field(default=None, max_length=300)
    region: str | None = Field(default=None, max_length=120)
    applicable_period: str | None = Field(default=None, max_length=120)
    owner_role: str | None = Field(default=None, max_length=120)
    refresh_policy: str | None = Field(default=None, max_length=200)


class LocateIn(StrictModel):
    start: int = Field(ge=0)
    end: int = Field(ge=0)
    quote: str = Field(min_length=0, max_length=240)


class ShareIn(StrictModel):
    share_scope: Literal["private", "shareable"]


class LogShareIn(StrictModel):
    share_scope: Literal["private", "shareable"]


class LogVerdictIn(StrictModel):
    verdict: Literal["supported", "contradicted", "unresolved"]


class FieldLogIn(StrictModel):
    base_rev: int = Field(ge=0)
    node_id: str = Field(min_length=1, max_length=64)
    input_key: str | None = Field(default=None, max_length=64)
    source_id: str | None = Field(default=None, max_length=64)
    observed_at: str = Field(min_length=1, max_length=40)
    contact_role: str | None = Field(default=None, max_length=120)
    question_id: str | None = Field(default=None, max_length=64)
    source_type: Literal["synthetic", "public_document", "operator_report", "observed_record"]
    sample_scope: str = Field(min_length=1, max_length=500)
    observation: str = Field(min_length=1, max_length=4000)
    value_text: str | None = Field(default=None, max_length=200)
    unit: str | None = Field(default=None, max_length=40)
    numerator: int | None = Field(default=None, ge=0)
    denominator: int | None = Field(default=None, gt=0)
    verdict: Literal["supported", "contradicted", "unresolved"]
    share_scope: Literal["private", "shareable"] = "private"


class DrillIn(StrictModel):
    base_rev: int = Field(ge=0)
    node_id: str = Field(min_length=1, max_length=64)
    source_id: str | None = Field(default=None, max_length=64)
    phase: Literal["mechanism", "transfer"]
    family: str = Field(min_length=1, max_length=64)
    variant_id: str = Field(min_length=1, max_length=128)
    input_fingerprint: str = Field(min_length=1, max_length=256)
    answers: list[str | int] = Field(min_length=1, max_length=8)
    score: int = Field(ge=0, le=2)
    assisted: bool = False
    # Handbook 8: captured before the answer is revealed.
    confidence: Literal["guess", "unsure", "fairly", "certain"] | None = None
    practice_case_id: str | None = Field(default=None, max_length=200)
    explanation: str | None = Field(default=None, max_length=2000)


from .import_depth_api import ImportMappingIn, _mapping


class ImportPreviewIn(StrictModel):
    text: str = Field(min_length=1, max_length=5_000_000)
    mapping: ImportMappingIn


class ImportCommitIn(ImportPreviewIn):
    preview_fingerprint: str = Field(min_length=64, max_length=64)


class StagedPreviewIn(StrictModel):
    """A staged file already holds the bytes, so only the mapping travels."""

    mapping: ImportMappingIn


class StagedCommitIn(StagedPreviewIn):
    preview_fingerprint: str = Field(min_length=64, max_length=64)


@router.get("/health")
def health(request: Request) -> dict[str, Any]:
    settings = request.app.state.settings
    return {
        "ok": True,
        # "version" is kept for clients written against the old payload; it is
        # the release dimension, named explicitly on the line below so a reader
        # cannot mistake the schema number for the product version.
        "version": __version__,
        "release_version": RELEASE_VERSION,
        "schema_version": SCHEMA_VERSION,
        "engine_version": ENGINE_VERSION,
        "mode": settings.mode,
        # "fixture" or "<provider>:<model>"; never the credential.
        "provider": settings.provider_label,
        # D-13: the dimensions that move independently are named independently.
        # Web-owned versions (pack catalogue, import mapping screen, prompts) live
        # in their own artifacts; the service reports only what it owns. A schema
        # migration must not read as an engine change, and vice versa.
        "versions": {
            "release": RELEASE_VERSION,
            "schema": SCHEMA_VERSION,
            "graph": {
                "current": GRAPH_SCHEMA_VERSION,
                "legacy": list(LEGACY_GRAPH_SCHEMA_VERSIONS),
            },
            "engines": {
                "serial": ENGINE_VERSION,
                "routed": replay.ROUTED_ENGINE,
                "plan": replay.PLAN_ENGINE,
                "vector": replay.VECTOR_ENGINE,
            },
            "replay_runner": replay.RUNNER_VERSION,
            "decision_policy": store.POLICY_VERSION,
            "provider": settings.provider_label,
        },
    }


@router.get("/state")
def get_state(request: Request) -> dict:
    return store.get_state(_db(request))


@router.get("/blueprints")
def list_blueprints(request: Request) -> dict:
    return store.list_blueprints(_db(request))


@router.post("/blueprints", status_code=201)
def create_blueprint(payload: BlueprintIn, request: Request) -> dict:
    return store.create_blueprint(
        _db(request),
        title=payload.title,
        mode=payload.mode,
        graph=payload.graph or GraphIn(),
        blueprint_id=payload.blueprint_id,
        branch_id=payload.branch_id,
        intent=payload.intent.model_dump() if payload.intent is not None else None,
    )


@router.get("/blueprints/{blueprint_id}")
def read_blueprint(blueprint_id: str, request: Request) -> dict:
    return store.get_blueprint(_db(request), blueprint_id)


@router.patch("/blueprints/{blueprint_id}")
def rename_blueprint(
    blueprint_id: str, payload: BlueprintPatch, request: Request
) -> dict:
    return store.rename_blueprint(_db(request), blueprint_id, payload.title)


@router.delete("/blueprints/{blueprint_id}")
def delete_blueprint(blueprint_id: str, request: Request) -> dict:
    store.delete_blueprint(_db(request), blueprint_id)
    return {"deleted": blueprint_id}


@router.get("/blueprints/{blueprint_id}/intent")
def read_intent(blueprint_id: str, request: Request) -> dict:
    return store.get_intent(_db(request), blueprint_id)


@router.put("/blueprints/{blueprint_id}/intent")
def save_intent(blueprint_id: str, payload: IntentIn, request: Request) -> dict:
    return store.save_intent(_db(request), blueprint_id, payload.model_dump())


@router.put("/blueprints/{blueprint_id}/intent/seen")
def mark_intent_seen(blueprint_id: str, payload: IntentSeenIn, request: Request) -> dict:
    return store.mark_intent_seen(_db(request), blueprint_id, payload.model_dump())


class DecisionRunIn(StrictModel):
    baseline_branch_id: str = Field(min_length=1, max_length=64)
    baseline_rev: int = Field(ge=0)
    candidate_branch_id: str = Field(min_length=1, max_length=64)
    candidate_rev: int = Field(ge=0)
    metric: Literal["weekly_contribution_delta", "review_minutes_released", "throughput"] = (
        "weekly_contribution_delta"
    )
    engine_version: str = Field(min_length=1, max_length=40)
    output: dict[str, Any]
    # The contract, the case set and the evidence manifest are frozen alongside
    # the arithmetic so the run can be re-read without the live branches.
    contract: dict[str, Any] | None = None
    # M1.3-gap: a list of `evidence.EvidenceEntry` ({kind: source|field_log|
    # evidence_card, id, version?, sha256?}). The server resolves each against its
    # own records and stores ITS list; an older free-form list is kept as
    # submitted and can never be labelled verified. Parsed in `evidence.parse_manifest`.
    evidence_manifest: list[Any] | None = None
    case_set: list[int] | None = None
    # M1.3: the fingerprint the displayed screen actually showed, and a retry
    # key. A caller can never label its own output "verified"; only a replay can.
    # D-02: required in practice. Omitting it is a 422 `fingerprint_required`
    # unless the caller declares `legacy_unchecked`, which records that the stale
    # check was skipped (`verification.stale_check == "unchecked"`).
    expected_input_fingerprint: str | None = Field(default=None, min_length=64, max_length=64)
    legacy_unchecked: bool = False
    # D-09: the policy the preview ran under. A different one is a 409
    # `policy_mismatch`, here and again where the run is committed.
    expected_policy_version: str | None = Field(default=None, min_length=1, max_length=64)
    request_key: str | None = Field(default=None, min_length=8, max_length=64)


class DecisionRunPreviewIn(StrictModel):
    """The read-only half of a freeze: resolve the pair and its fingerprint."""

    baseline_branch_id: str = Field(min_length=1, max_length=64)
    baseline_rev: int = Field(ge=0)
    candidate_branch_id: str = Field(min_length=1, max_length=64)
    candidate_rev: int = Field(ge=0)
    metric: Literal["weekly_contribution_delta", "review_minutes_released", "throughput"] = (
        "weekly_contribution_delta"
    )
    engine_version: str = Field(min_length=1, max_length=40)
    contract: dict[str, Any] | None = None
    evidence_manifest: list[Any] | None = None
    case_set: list[int] | None = None


@router.post("/blueprints/{blueprint_id}/decision-runs/preview")
def preview_decision_run(blueprint_id: str, payload: DecisionRunPreviewIn, request: Request) -> dict:
    return decisions.preview_decision_run(
        _db(request),
        blueprint_id,
        baseline_branch_id=payload.baseline_branch_id,
        baseline_rev=payload.baseline_rev,
        candidate_branch_id=payload.candidate_branch_id,
        candidate_rev=payload.candidate_rev,
        metric=payload.metric,
        engine_version=payload.engine_version,
        contract=payload.contract,
        evidence_manifest=payload.evidence_manifest,
        case_set=payload.case_set,
    )


@router.post("/blueprints/{blueprint_id}/decision-runs", status_code=201)
def create_decision_run(blueprint_id: str, payload: DecisionRunIn, request: Request) -> dict:
    # R1-5: skipping the stale check is an operator decision, not a request flag.
    if payload.legacy_unchecked and not request.app.state.settings.allow_legacy_unchecked:
        raise ApiProblem(
            422,
            "legacy_unchecked_disabled",
            "This server does not accept freezes without the displayed fingerprint. "
            "Send expected_input_fingerprint from the preview.",
        )
    return decisions.create_decision_run(
        _db(request),
        blueprint_id,
        baseline_branch_id=payload.baseline_branch_id,
        baseline_rev=payload.baseline_rev,
        candidate_branch_id=payload.candidate_branch_id,
        candidate_rev=payload.candidate_rev,
        metric=payload.metric,
        engine_version=payload.engine_version,
        output=payload.output,
        contract=payload.contract,
        evidence_manifest=payload.evidence_manifest,
        case_set=payload.case_set,
        expected_input_fingerprint=payload.expected_input_fingerprint,
        expected_policy_version=payload.expected_policy_version,
        request_key=payload.request_key,
        legacy_unchecked=payload.legacy_unchecked,
    )


@router.get("/blueprints/{blueprint_id}/decision-runs")
def list_decision_runs(blueprint_id: str, request: Request) -> dict:
    return store.list_decision_runs(_db(request), blueprint_id)


@router.post("/decision-runs/{run_id}/replay")
def replay_decision_run(run_id: str, request: Request) -> dict:
    """Re-check a saved run from its snapshots, e.g. after a restart (M1.3)."""
    return store.replay_decision_run(_db(request), run_id)


@router.get("/branches/{branch_id}")
def read_branch(branch_id: str, request: Request) -> dict:
    return store.get_branch(_db(request), branch_id)


@router.put("/branches/{branch_id}")
def save_branch(branch_id: str, payload: BranchSaveIn, request: Request) -> dict:
    return store.save_branch(_db(request), branch_id, payload.base_rev, payload.graph, command_id=payload.command_id)


@router.post("/branches/{branch_id}/fork", status_code=201)
def fork_branch(branch_id: str, payload: ForkIn, request: Request) -> dict:
    return store.fork_branch(
        _db(request),
        branch_id,
        child_id=payload.child_id,
        name=payload.name,
        base_rev=payload.base_rev,
        graph=payload.graph,
        synthesis=payload.synthesis,
        upgrade=payload.upgrade,
    )


@router.get("/blueprints/{blueprint_id}/sources")
def list_sources(blueprint_id: str, request: Request) -> dict:
    return store.list_sources(_db(request), blueprint_id)


def _paste_conflict():
    return ApiProblem(409, "paste_changed", "The project or source changed. Check the saved sources.")


def _paste_row(tx, blueprint_id: str, payload: SourceIn, values: dict):
    # Only the first paste on the just-created root can be retried. An id
    # collision is not proof, even when the visible text happens to match.
    if (payload.base_rev != 0
            or not tx.execute("SELECT 1 FROM branches WHERE blueprint_id=? AND id=? AND rev=0 AND parent_id IS NULL",
                              (blueprint_id, payload.branch_id)).fetchone()
            or store.is_private_case(tx, blueprint_id)
            or tx.execute("SELECT 1 FROM withdrawals WHERE blueprint_id=?", (blueprint_id,)).fetchone()):
        raise _paste_conflict()
    rows = tx.execute("SELECT * FROM sources WHERE blueprint_id=? LIMIT 2", (blueprint_id,)).fetchall()
    if not rows:
        return None
    row = rows[0]
    if (len(rows) != 1 or row["version"] != 1 or row["id"] != payload.source_id
            or row["source_text"] != payload.text
            or row["sha256"] != hashlib.sha256(payload.text.encode("utf-8")).hexdigest()
            or any(row[k] != v for k, v in values.items() if k not in {"text", "source_id", "captured_at"})):
        raise _paste_conflict()
    return store._source_meta(row)


@router.post("/blueprints/{blueprint_id}/sources", status_code=201)
def add_source(blueprint_id: str, payload: SourceIn, request: Request) -> dict:
    if payload.source_type == "case_record":
        raise ApiProblem(422, "case_source", "Create a private case through its intake.")
    db = _db(request)
    scope = {"base_rev", "branch_id"}
    values = payload.model_dump(exclude=scope)
    if not (payload.model_fields_set & scope):
        return store.add_source(db, blueprint_id, **values)
    if (payload.base_rev is None or not payload.branch_id or not payload.source_id or not payload.source_key
            or payload.source_type not in {"pasted", "public_document"} or payload.captured_at is not None):
        raise ApiProblem(422, "invalid_paste", "Use the original project and paste identity.")
    with db.write() as tx:
        if _paste_row(tx, blueprint_id, payload, values) is None:
            store.add_source(_AtomicStore(tx), blueprint_id, **values)
    with db.connection() as tx:
        tx.execute("BEGIN")
        saved = _paste_row(tx, blueprint_id, payload, values)
        if not saved:
            raise _paste_conflict()
        return saved


@router.get("/sources/{source_id}")
def read_source(source_id: str, request: Request) -> dict:
    return store.get_source(_db(request), source_id)


@router.patch("/sources/{source_id}/share")
def share_source(source_id: str, payload: ShareIn, request: Request) -> dict:
    return store.set_source_share(_db(request), source_id, payload.share_scope)


@router.patch("/logs/{log_id}/share")
def share_log(log_id: str, payload: LogShareIn, request: Request) -> dict:
    return store.set_log_share(_db(request), log_id, payload.share_scope)


@router.patch("/logs/{log_id}")
def set_log_verdict(log_id: str, payload: LogVerdictIn, request: Request) -> dict:
    return store.set_log_verdict(_db(request), log_id, payload.verdict)


@router.delete("/logs/{log_id}")
def delete_log(log_id: str, request: Request) -> dict:
    store.delete_field_log(_db(request), log_id)
    return {"deleted": log_id}


@router.delete("/branches/{branch_id}/drill-attempts/{attempt_id}")
def delete_drill(branch_id: str, attempt_id: str, request: Request) -> dict:
    store.delete_drill_attempt(_db(request), branch_id, attempt_id)
    return {"deleted": attempt_id}


_SENTENCE = re.compile(r"(?<=[.!?])\s+")


def _sentence_window(text: str, start: int, end: int, sentences: int = 2) -> tuple[str, str, str]:
    """The exact match plus up to two surrounding sentences on each side."""
    before = [match.end() for match in _SENTENCE.finditer(text[:start])]
    prefix_start = before[-sentences - 1] if len(before) > sentences else 0
    after = [match.end() for match in _SENTENCE.finditer(text[end:])]
    suffix_end = (
        end + after[sentences - 1] if len(after) >= sentences else len(text)
    )
    prefix = text[max(prefix_start, start - 300) : start]
    suffix = text[end:suffix_end][:300]
    return prefix, text[start:end], suffix


@router.post("/sources/{source_id}/locate")
def locate(source_id: str, payload: LocateIn, request: Request) -> dict:
    source = store.get_source(_db(request), source_id)
    text = source["text"]
    status, span = locate_quote(text, payload.start, payload.end, payload.quote)
    if status != "matched" or span is None:
        return {
            "status": status,
            "source_id": source_id,
            "source_sha256": source["sha256"],
            "context": None,
        }
    start, end = span
    prefix, match, suffix = _sentence_window(text, start, end)
    return {
        "status": "matched",
        "source_id": source_id,
        "source_sha256": source["sha256"],
        "span": {"start": start, "end": end},
        "context": {
            "prefix": prefix,
            "match": match,
            "suffix": suffix,
        },
    }


# `_mapping` is imported from `.import_depth_api` so standard and depth routes share one validator.


@router.post("/blueprints/{blueprint_id}/imports/preview")
def preview_import(blueprint_id: str, payload: ImportPreviewIn, request: Request) -> dict:
    return batches.preview_import(_db(request), blueprint_id, payload.text, _mapping(payload.mapping))


@router.post("/blueprints/{blueprint_id}/imports", status_code=201)
def commit_import(blueprint_id: str, payload: ImportCommitIn, request: Request) -> dict:
    return batches.commit_import(
        _db(request),
        blueprint_id,
        payload.text,
        _mapping(payload.mapping),
        payload.preview_fingerprint,
    )


@router.get("/blueprints/{blueprint_id}/imports")
def list_imports(blueprint_id: str, request: Request) -> dict:
    return batches.list_imports(_db(request), blueprint_id)


class TrialIn(StrictModel):
    id: str | None = Field(default=None, max_length=64)
    decision_run_id: str | None = Field(default=None, max_length=64)
    basis: Literal["synthetic_example", "operator_replay", "live_trial"] = "synthetic_example"
    owner_role: str = Field(min_length=1, max_length=120)
    question: str = Field(min_length=1, max_length=500)
    eligible: str = Field(min_length=1, max_length=500)
    excluded: str = Field(default="", max_length=500)
    sample_rule: str = Field(min_length=1, max_length=500)
    prediction: str = Field(min_length=1, max_length=1000)
    rival: str = Field(min_length=1, max_length=1000)
    measures: list[str] = Field(min_length=1, max_length=8)
    stop_if: str = Field(min_length=1, max_length=500)
    next_review: str | None = Field(default=None, max_length=40)
    # Handbook 8: "agree on who can approve it, who can stop it, the period,
    # exception handling, success measure and rollback."
    approver: str | None = Field(default=None, max_length=120)
    stopper: str | None = Field(default=None, max_length=120)
    period: str | None = Field(default=None, max_length=120)
    exception_handling: str | None = Field(default=None, max_length=1000)
    rollback: str | None = Field(default=None, max_length=1000)
    # M6.1: preregistration, required before a live trial starts.
    threshold: str | None = Field(default=None, max_length=300)
    baseline: str | None = Field(default=None, max_length=500)
    comparison_method: str | None = Field(default=None, max_length=500)
    schedule: str | None = Field(default=None, max_length=300)
    data_custodian: str | None = Field(default=None, max_length=120)
    shifted_burden: str | None = Field(default=None, max_length=500)


class ClaimDependencyIn(StrictModel):
    """Handbook section 4: claim or calculation ID, typed parent, field path,
    reviewed scope and permission."""

    branch_id: str | None = Field(default=None, max_length=64)
    child_kind: Literal["field", "calculation", "document", "selection"]
    child_id: str = Field(min_length=1, max_length=120)
    child_path: str = Field(default="", max_length=200)
    parent_kind: Literal["field_log", "source", "source_span", "field", "calculation"]
    parent_id: str = Field(min_length=1, max_length=120)
    parent_field: str | None = Field(default=None, max_length=120)
    reviewed_scope: Literal["private", "shareable", "unknown"] | None = None
    permission: Literal["private", "shareable", "unknown"] = "private"
    reviewer: str | None = Field(default=None, max_length=120)
    note: str = Field(default="", max_length=1000)


class TrialMeasurement(StrictModel):
    name: str = Field(min_length=1, max_length=80)
    value: float | int | str | None = None
    unit: str | None = Field(default=None, max_length=40)
    denominator: str | None = Field(default=None, max_length=80)


class TrialProvenance(StrictModel):
    source_id: str | None = Field(default=None, max_length=64)
    sha256: str | None = Field(default=None, max_length=64)
    label: str | None = Field(default=None, max_length=200)
    kind: Literal["source", "log", "import", "manual"] = "manual"


class TrialAmendmentIn(StrictModel):
    """A dated correction to a frozen preregistered field (D-43)."""

    field: Literal[
        "threshold",
        "baseline",
        "comparison_method",
        "schedule",
        "data_custodian",
        "shifted_burden",
        "next_review",
        "approver",
        "stopper",
        "period",
        "exception_handling",
        "rollback",
    ]
    value: str = Field(min_length=1, max_length=1000)
    reason: str = Field(min_length=1, max_length=500)
    # R3-2: a correction names its owner; a blank name is refused by the store.
    amended_by: str = Field(min_length=1, max_length=120)


class TrialPatch(StrictModel):
    observed: str | None = Field(default=None, max_length=2000)
    operator_verdict: Literal["pending", "retain", "revise", "retire"] | None = None
    next_review: str | None = Field(default=None, max_length=40)
    # M6.2: typed observation, its denominator and provenance.
    status: Literal[
        "pending", "failure", "inconclusive", "stopped", "corrected", "verified", "disputed"
    ] | None = None
    measurements: list[TrialMeasurement] | None = Field(default=None, max_length=40)
    provenance: list[TrialProvenance] | None = Field(default=None, max_length=40)
    recorded_by: str | None = Field(default=None, max_length=120)
    # R5-3: no `reviewer`/`review_note` here; a review goes through the review endpoint.
    supersedes: str | None = Field(default=None, max_length=64)
    # A live trial's preregistration is frozen; a correction is appended here.
    amendments: list[TrialAmendmentIn] | None = Field(default=None, max_length=12)


class ProtocolSessionIn(StrictModel):
    """F09: the seven-step field protocol saved as a session record."""

    session_id: str = Field(min_length=1, max_length=80)
    branch_id: str | None = Field(default=None, max_length=64)
    answers: dict[str, str] = Field(default_factory=dict)
    marks: dict[str, bool] = Field(default_factory=dict)
    notes: dict[str, str] = Field(default_factory=dict)
    unanswered: str = Field(default="", max_length=1000)
    next_evidence: str = Field(default="", max_length=1000)
    outcome: str = Field(default="not yet observed", max_length=120)
    record: dict | None = None
    expected_version: int | None = Field(default=None, ge=1)
    rubric_version: str | None = Field(default=None, max_length=40)
    # UX-09: the practice context of the draft and whether this save is an autosave.
    context: dict | None = None
    autosave: bool = False
    # Schema 36: one draft per case, and the practice context as typed fields. A save
    # that names none of them keeps the pre-schema-36 contract (one draft per session).
    case_key: str | None = Field(default=None, max_length=120)
    observer: str | None = Field(default=None, max_length=120)
    started_at: str | None = Field(default=None, max_length=40)
    active_ms: int | None = Field(default=None, ge=0)
    assistance: list[str] | None = Field(default=None, max_length=20)
    evidence_source_ids: list[str] | None = Field(default=None, max_length=20)


class AssessmentIn(StrictModel):
    """M7.1: one case's answer, rubric and revision, attributable to its session."""

    id: str | None = Field(default=None, max_length=64)
    branch_id: str | None = Field(default=None, max_length=64)
    session_id: str = Field(min_length=1, max_length=80)
    case_key: str = Field(min_length=1, max_length=120)
    question: str = Field(min_length=1, max_length=1000)
    answer: str = Field(min_length=1, max_length=80)
    answer_label: str | None = Field(default=None, max_length=300)
    outcome_selected: str | None = Field(default=None, max_length=120)
    score: int | None = Field(default=None, ge=0, le=5)
    binding_correct: bool = False
    rubric_version: str | None = Field(default=None, max_length=40)
    revision: int = Field(default=0, ge=0)
    help_used: list[str] = Field(default_factory=list, max_length=8)
    follow_up: Literal["pending", "returned", "expired", "absent"] = "pending"
    # D-46: who answered, so an assessor can be checked against the learner.
    learner: str | None = Field(default=None, max_length=120)
    learner_ref: str | None = Field(default=None, max_length=120)
    # W9-R2: when the answer was given, if before it was entered (a paper pretest).
    observed_at: str | None = Field(default=None, max_length=40)


class AssessmentPatch(StrictModel):
    answer: str | None = Field(default=None, max_length=80)
    answer_label: str | None = Field(default=None, max_length=300)
    outcome_selected: str | None = Field(default=None, max_length=120)
    score: int | None = Field(default=None, ge=0, le=5)
    binding_correct: bool | None = None
    help_used: list[str] | None = Field(default=None, max_length=8)
    follow_up: Literal["pending", "returned", "expired", "absent"] | None = None
    # An amendment appends a version; these name who made it and the version read.
    amended_by: str | None = Field(default=None, max_length=120)
    reason: str | None = Field(default=None, max_length=500)
    expected_version: int | None = Field(default=None, ge=1)


class AssessmentReviewIn(StrictModel):
    assessor: str = Field(min_length=1, max_length=120)
    assessor_ref: str | None = Field(default=None, max_length=120)
    assessment_version: int | None = Field(default=None, ge=1)
    decision: Literal["accepted", "revised", "rejected", "inconclusive"]
    note: str | None = Field(default=None, max_length=1000)


class OutcomePatternIn(StrictModel):
    """M6.3: a reviewed abstraction that can travel; no amounts or names."""

    trial_id: str | None = Field(default=None, max_length=64)
    title: str = Field(min_length=1, max_length=200)
    mechanism: str = Field(min_length=1, max_length=120)
    sector: str = Field(min_length=1, max_length=120)
    cohort: str = Field(min_length=1, max_length=300)
    unit: str = Field(min_length=1, max_length=80)
    scale: str = Field(min_length=1, max_length=120)
    constraint: str = Field(min_length=1, max_length=200)
    proof_level: Literal["reviewed", "observed", "assumed", "inferred"] = "observed"
    outcome: Literal["failed", "inconclusive", "favorable"]
    pattern: str = Field(min_length=1, max_length=2000)
    applicability_questions: list[str] = Field(default_factory=list, max_length=8)
    transferable: bool = False
    limitations: str = Field(default="", max_length=1000)
    # PROOF-3: the sample behind the result, so rates pool by numerator and denominator.
    numerator: int | None = Field(default=None, ge=0)
    denominator: int | None = Field(default=None, ge=1)
    measure_key: str = Field(default="", max_length=120)
    period: str = Field(default="", max_length=120)
    sample_note: str = Field(default="", max_length=500)
    adverse_cases: str = Field(default="", max_length=1000)


class OutcomeReviewIn(StrictModel):
    reviewer: str = Field(min_length=1, max_length=120)


class TrialReviewIn(StrictModel):
    reviewer: str = Field(min_length=1, max_length=120)
    reviewer_ref: str | None = Field(default=None, max_length=120)
    decision: Literal["verified", "disputed", "inconclusive"]
    # The scope the reviewer signs off; a review states what it covers.
    scope: str | None = Field(default=None, max_length=500)
    reproduced: float | int | None = None
    unit: str | None = Field(default=None, max_length=40)
    denominator: str | None = Field(default=None, max_length=80)
    measurements: list[TrialMeasurement] | None = Field(default=None, max_length=40)
    note: str | None = Field(default=None, max_length=1000)


@router.post("/blueprints/{blueprint_id}/trials", status_code=201)
def create_trial(blueprint_id: str, payload: TrialIn, request: Request) -> dict:
    return trials.create_trial(_db(request), blueprint_id, payload.model_dump())


@router.get("/blueprints/{blueprint_id}/trials")
def list_trials(blueprint_id: str, request: Request) -> dict:
    return trials.list_trials(_db(request), blueprint_id)


@router.patch("/trials/{trial_id}")
def update_trial(trial_id: str, payload: TrialPatch, request: Request) -> dict:
    body = payload.model_dump(exclude_unset=True)
    return trials.update_trial(_db(request), trial_id, body)


class EvidenceRevisionIn(StrictModel):
    note: str | None = Field(default=None, max_length=1000)


@router.post("/trials/{trial_id}/observations/{observation_id}/revise-evidence", status_code=201)
def revise_trial_observation_evidence(
    trial_id: str, observation_id: str, payload: EvidenceRevisionIn, request: Request
) -> dict:
    return store.revise_observation_evidence(
        _db(request), trial_id, observation_id, payload.model_dump()
    )


@router.post("/trials/{trial_id}/observations/{observation_id}/review", status_code=201)
def review_trial_observation(
    trial_id: str, observation_id: str, payload: TrialReviewIn, request: Request
) -> dict:
    return store.review_observation(
        _db(request), trial_id, observation_id, payload.model_dump()
    )


@router.put("/blueprints/{blueprint_id}/protocol-session")
def save_protocol_session(
    blueprint_id: str, payload: ProtocolSessionIn, request: Request
) -> dict:
    return protocol.save_session(_db(request), blueprint_id, payload.model_dump())


@router.get("/blueprints/{blueprint_id}/protocol-session")
def get_protocol_session(blueprint_id: str, request: Request) -> dict:
    session_id = request.query_params.get("session_id") or ""
    case_key = request.query_params.get("case_key") or None
    return protocol.get_session(_db(request), blueprint_id, session_id, case_key)


@router.post("/blueprints/{blueprint_id}/assessments", status_code=201)
def create_assessment(blueprint_id: str, payload: AssessmentIn, request: Request) -> dict:
    return assessments.create_assessment(_db(request), blueprint_id, payload.model_dump())


@router.get("/blueprints/{blueprint_id}/assessments")
def list_assessments(blueprint_id: str, request: Request) -> dict:
    filters = {
        "session_id": request.query_params.get("session_id"),
        "case_key": request.query_params.get("case_key"),
    }
    return assessments.list_assessments(_db(request), blueprint_id, filters)


@router.patch("/assessments/{assessment_id}")
def update_assessment(assessment_id: str, payload: AssessmentPatch, request: Request) -> dict:
    return assessments.update_assessment(
        _db(request), assessment_id, payload.model_dump(exclude_unset=True)
    )


@router.post("/assessments/{assessment_id}/assessor", status_code=201)
def assess_assessment(assessment_id: str, payload: AssessmentReviewIn, request: Request) -> dict:
    return assessments.assess(_db(request), assessment_id, payload.model_dump())


@router.post("/blueprints/{blueprint_id}/outcomes", status_code=201)
def create_outcome_pattern(
    blueprint_id: str, payload: OutcomePatternIn, request: Request
) -> dict:
    return outcomes.create_pattern(_db(request), blueprint_id, payload.model_dump())


@router.get("/outcomes/search")
def search_outcome_patterns(request: Request, blueprint_id: str | None = None) -> dict:
    """Cross-notebook outcome search (handbook M6.3 / PROOF-3)."""
    params = request.query_params
    filters: dict[str, object] = {
        key: params.get(key)
        for key in (
            "q",
            "mechanism",
            "sector",
            "cohort",
            "unit",
            "scale",
            "constraint",
            "proof_level",
            "outcome",
        )
    }
    filters["reviewed_only"] = params.get("reviewed_only") in {"1", "true"}
    return outcomes.search_patterns(_db(request), filters, blueprint_id)


@router.get("/blueprints/{blueprint_id}/outcomes")
def list_outcome_patterns(blueprint_id: str, request: Request) -> dict:
    filters = {
        key: request.query_params.get(key)
        for key in ("mechanism", "sector", "unit", "constraint", "proof_level", "outcome")
    }
    return outcomes.list_patterns(_db(request), blueprint_id, filters)


@router.post("/outcomes/{pattern_id}/review", status_code=201)
def review_outcome_pattern(
    pattern_id: str, payload: OutcomeReviewIn, request: Request
) -> dict:
    return outcomes.review_pattern(_db(request), pattern_id, payload.reviewer)


@router.get("/outcomes/{pattern_id}/transfer")
def transfer_outcome_pattern(pattern_id: str, request: Request) -> dict:
    return outcomes.transfer_view(_db(request), pattern_id)


@router.post("/blueprints/{blueprint_id}/outcomes/{pattern_id}/hypotheses", status_code=201)
def create_outcome_hypothesis(
    blueprint_id: str, pattern_id: str, request: Request
) -> dict:
    return outcomes.create_hypothesis(_db(request), blueprint_id, pattern_id)


@router.get("/blueprints/{blueprint_id}/hypotheses")
def list_outcome_hypotheses(blueprint_id: str, request: Request) -> dict:
    return outcomes.list_hypotheses(_db(request), blueprint_id)


@router.get("/branches/{branch_id}/logs")
def list_logs(branch_id: str, request: Request) -> dict:
    return store.list_field_logs(_db(request), branch_id)


@router.post("/branches/{branch_id}/logs", status_code=201)
def add_log(branch_id: str, payload: FieldLogIn, request: Request) -> dict:
    try:
        return store.add_field_log(_db(request), branch_id, payload.model_dump())
    except ApiProblem:
        raise


@router.get("/branches/{branch_id}/drill-attempts")
def list_drills(branch_id: str, request: Request) -> dict:
    return store.list_drill_attempts(_db(request), branch_id)


@router.post("/branches/{branch_id}/drill-attempts", status_code=201)
def add_drill(branch_id: str, payload: DrillIn, request: Request) -> dict:
    return store.add_drill_attempt(_db(request), branch_id, payload.model_dump())
@router.post("/blueprints/{blueprint_id}/imports/stage", status_code=201)
async def stage_import(blueprint_id: str, request: Request) -> dict:
    """Stream the request body to a bounded staging file; nothing is parsed.

    The body is spooled (small files stay in memory, large ones spill to a
    temporary file) and then copied into the notebook's staging folder with a
    hard cap. A cancel removes that file; the branch is never touched.
    """
    import tempfile

    # The spool threshold (8 MB in memory) is separate from the upload cap. The
    # cap is enforced WHILE receiving: buffering an unbounded body first and
    # rejecting it afterwards is not a limit.
    limit = store.STAGING_LIMIT_BYTES
    spool = tempfile.SpooledTemporaryFile(max_size=8 * 1024 * 1024)
    total = 0
    try:
        async for chunk in request.stream():
            total += len(chunk)
            if total > limit:
                raise ApiProblem(
                    413,
                    "import_too_large",
                    f"Keep one import under {limit // (1024 * 1024)} MB; "
                    "split the extract or raise the limit deliberately.",
                )
            spool.write(chunk)
        spool.seek(0)
        return store.stage_import(_db(request), blueprint_id, source=spool)
    finally:
        spool.close()


# R5-8: a stage is read and cancelled THROUGH its notebook, like preview and commit.
# The unscoped `/imports/staged/{id}` routes were removed: a stage id from another
# notebook was enough to read or cancel it.
@router.get("/blueprints/{blueprint_id}/imports/staged/{staging_id}")
def read_staged_import(blueprint_id: str, staging_id: str, request: Request) -> dict:
    return store.get_staged_import(_db(request), staging_id, blueprint_id)


@router.delete("/blueprints/{blueprint_id}/imports/staged/{staging_id}")
def cancel_staged_import(blueprint_id: str, staging_id: str, request: Request) -> dict:
    return store.cancel_staged_import(_db(request), staging_id, blueprint_id)


@router.post("/blueprints/{blueprint_id}/imports/staged/{staging_id}/preview")
def preview_staged_import(
    blueprint_id: str, staging_id: str, payload: StagedPreviewIn, request: Request
) -> dict:
    return store.preview_staged(_db(request), staging_id, _mapping(payload.mapping), blueprint_id)


@router.post("/blueprints/{blueprint_id}/imports/staged/{staging_id}/commit", status_code=201)
def commit_staged_import(
    blueprint_id: str, staging_id: str, payload: StagedCommitIn, request: Request
) -> dict:
    return store.commit_staged(
        _db(request),
        staging_id,
        _mapping(payload.mapping),
        payload.preview_fingerprint,
        blueprint_id,
    )


class EventObjectIn(StrictModel):
    """One business object an existing event identifies (DATA-3)."""

    object_type: str = Field(min_length=1, max_length=40)
    object_key: str = Field(min_length=1, max_length=120)
    relationship: str = Field(default="involves", max_length=40)


@router.post("/blueprints/{blueprint_id}/case-events/{event_id}/objects", status_code=201)
def link_event_object(blueprint_id: str, event_id: str, payload: EventObjectIn, request: Request) -> dict:
    return store.link_event_object(
        _db(request),
        blueprint_id,
        event_id,
        object_type=payload.object_type,
        object_key=payload.object_key,
        relationship=payload.relationship,
    )


@router.get("/blueprints/{blueprint_id}/imports/trace/{case_key}")
def read_case_trace(blueprint_id: str, case_key: str, request: Request) -> dict:
    return store.trace_for_case(_db(request), blueprint_id, case_key)


@router.get("/blueprints/{blueprint_id}/imports/sequences")
def read_sequences(blueprint_id: str, request: Request) -> dict:
    """Observed "preceded in this sample" edges, with their coverage (DATA-3)."""
    return store.sequence_evidence(
        _db(request), blueprint_id, request.query_params.get("import_id")
    )


@router.get("/blueprints/{blueprint_id}/imports/{import_id}")
def read_import(blueprint_id: str, import_id: str, request: Request) -> dict:
    """Reopen one receipt with the file it came from (handbook 5 step 7: "a
    reviewer can reopen a source or row behind a claim")."""
    return batches.get_import_detail(_db(request), blueprint_id, import_id)

@router.post("/blueprints/{blueprint_id}/claim-dependencies", status_code=201)
def add_claim_dependency(blueprint_id: str, payload: ClaimDependencyIn, request: Request) -> dict:
    return store.add_claim_dependency(_db(request), blueprint_id, payload.model_dump())


@router.get("/blueprints/{blueprint_id}/claim-dependencies")
def list_claim_dependencies(blueprint_id: str, request: Request) -> dict:
    return store.list_claim_dependencies(_db(request), blueprint_id)


@router.get("/blueprints/{blueprint_id}/outward-blockers")
def outward_blockers(blueprint_id: str, request: Request) -> dict:
    """Which facts an outward page must withhold, by traversing dependencies."""
    return store.outward_blockers(_db(request), blueprint_id)