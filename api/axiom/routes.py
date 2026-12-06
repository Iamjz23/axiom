"""HTTP routes: twelve operations, no accounts, one operator on loopback."""

from __future__ import annotations

from typing import Any, Literal

from fastapi import APIRouter, Request
from pydantic import Field

from . import store
from .errors import ApiProblem
from .graph import GraphIn
from .grounding import locate_quote
from .schemas import StrictModel

router = APIRouter(prefix="/api")


def _db(request: Request):
    return request.app.state.database


class BlueprintIn(StrictModel):
    title: str = Field(min_length=1, max_length=120)
    mode: Literal["business", "career", "workflow"] = "business"
    graph: GraphIn | None = None
    blueprint_id: str | None = Field(default=None, max_length=64)
    branch_id: str | None = Field(default=None, max_length=64)


class BranchSaveIn(StrictModel):
    base_rev: int = Field(ge=0)
    graph: GraphIn


class ForkIn(StrictModel):
    child_id: str = Field(min_length=1, max_length=64)
    name: str = Field(min_length=1, max_length=120)
    base_rev: int = Field(ge=0)
    graph: GraphIn | None = None


class SourceIn(StrictModel):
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


class LocateIn(StrictModel):
    start: int = Field(ge=0)
    end: int = Field(ge=0)
    quote: str = Field(min_length=0, max_length=240)


class ShareIn(StrictModel):
    share_scope: Literal["private", "shareable"]


class LogShareIn(StrictModel):
    share_scope: Literal["private", "shareable"]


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


@router.get("/health")
def health(request: Request) -> dict[str, Any]:
    settings = request.app.state.settings
    return {
        "ok": True,
        "version": "3.0.0",
        "schema_version": 1,
        "engine_version": "serial-week/1",
        "mode": settings.mode,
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
    )


@router.get("/blueprints/{blueprint_id}")
def read_blueprint(blueprint_id: str, request: Request) -> dict:
    return store.get_blueprint(_db(request), blueprint_id)


@router.get("/branches/{branch_id}")
def read_branch(branch_id: str, request: Request) -> dict:
    return store.get_branch(_db(request), branch_id)


@router.put("/branches/{branch_id}")
def save_branch(branch_id: str, payload: BranchSaveIn, request: Request) -> dict:
    return store.save_branch(_db(request), branch_id, payload.base_rev, payload.graph)


@router.post("/branches/{branch_id}/fork", status_code=201)
def fork_branch(branch_id: str, payload: ForkIn, request: Request) -> dict:
    return store.fork_branch(
        _db(request),
        branch_id,
        child_id=payload.child_id,
        name=payload.name,
        base_rev=payload.base_rev,
        graph=payload.graph,
    )


@router.get("/blueprints/{blueprint_id}/sources")
def list_sources(blueprint_id: str, request: Request) -> dict:
    return store.list_sources(_db(request), blueprint_id)


@router.post("/blueprints/{blueprint_id}/sources", status_code=201)
def add_source(blueprint_id: str, payload: SourceIn, request: Request) -> dict:
    return store.add_source(
        _db(request),
        blueprint_id,
        title=payload.title,
        text=payload.text,
        author=payload.author,
        source_type=payload.source_type,
        captured_at=payload.captured_at,
        as_of=payload.as_of,
        url=payload.url,
        share_scope=payload.share_scope,
        source_key=payload.source_key,
        source_id=payload.source_id,
    )


@router.get("/sources/{source_id}")
def read_source(source_id: str, request: Request) -> dict:
    return store.get_source(_db(request), source_id)


@router.patch("/sources/{source_id}/share")
def share_source(source_id: str, payload: ShareIn, request: Request) -> dict:
    return store.set_source_share(_db(request), source_id, payload.share_scope)


@router.patch("/logs/{log_id}/share")
def share_log(log_id: str, payload: LogShareIn, request: Request) -> dict:
    return store.set_log_share(_db(request), log_id, payload.share_scope)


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
    return {
        "status": "matched",
        "source_id": source_id,
        "source_sha256": source["sha256"],
        "span": {"start": start, "end": end},
        "context": {
            "prefix": text[max(0, start - 90) : start],
            "match": text[start:end],
            "suffix": text[end : end + 90],
        },
    }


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
