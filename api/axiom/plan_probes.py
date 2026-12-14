"""Immutable advanced-plan scenarios; a pin is never permission or a recommendation.

Persist a single scalar recipe plus anonymous counts and cryptographic bindings.
No client result is accepted. Recheck the same parent, graph, /8 build and
all-input authorization after replay, immediately before a write or reuse.
"""
from __future__ import annotations

import copy
import json
import sqlite3
from dataclasses import dataclass
from typing import Literal

from fastapi import APIRouter, Query, Request
from pydantic import Field
from starlette.concurrency import run_in_threadpool

from . import plan_boundary, replay, studio_export
from .errors import ApiProblem
from .schemas import StrictModel

router = APIRouter(prefix="/api")
MAX_REV = 2**63 - 1
MAX_PINS = 32
MAX_BODY = 4096
POLICY = "plan-probe/1"


def _invalid():
    return ApiProblem(422, "invalid_plan_probe",
                      "Choose one known capacity or work time on a fully resolved saved plan.")


def _stale():
    return ApiProblem(409, "plan_probe_stale",
                      "The saved plan, parent, permissions or replay changed. Refresh and check again.")


def _unavailable():
    return ApiProblem(503, "plan_probe_unavailable", "The local plan replay is unavailable.")


class Axis(StrictModel):
    kind: Literal["capacity", "primary", "secondary"]
    node_id: str = Field(pattern=r"^[A-Za-z0-9_-]{1,64}$")
    secondary_index: int | None = Field(ge=0, le=2)


class Recipe(StrictModel):
    version: int = Field(ge=1, le=1)
    engine_version: Literal["routed-week/2", "routed-week/3"]
    base_rev: int = Field(ge=0, le=MAX_REV)
    axis: Axis
    value_seconds: int = Field(ge=0, le=10**9)
    target: int = Field(ge=1, le=10_000)


class Summary(StrictModel):
    arrived: int = Field(ge=1, le=10_000)
    completed: int = Field(ge=0, le=10_000)
    held: int = Field(ge=0, le=0)
    rejected: int = Field(ge=0, le=0)
    deferred: int = Field(ge=0, le=10_000)
    capacityUnknown: int = Field(ge=0, le=0)
    retryAttempts: int = Field(ge=0, le=10_000)


class Counts(StrictModel):
    before: Summary
    after: Summary


@dataclass(frozen=True)
class Scope:
    blueprint_id: str
    branch_id: str
    rev: int
    graph: dict
    build: tuple[str, str]
    digest: str


def _read(tx, branch_id, rev) -> Scope:
    row = tx.execute("SELECT * FROM branches WHERE id=?", (branch_id,)).fetchone()
    if row is None or row["rev"] != rev:
        raise _stale()
    graph = json.loads(row["graph_json"])
    if not plan_boundary.is_plan(graph):
        raise _invalid()
    bp = row["blueprint_id"]
    parent = tx.execute("SELECT * FROM branches WHERE blueprint_id=? AND id=?",
                        (bp, row["parent_id"])).fetchone()
    if parent is None or parent["rev"] != row["parent_rev"]:
        raise _stale()
    info = tx.execute("SELECT metadata_json FROM studio_imports WHERE blueprint_id=?", (bp,)).fetchone()
    meta = json.loads(info["metadata_json"]) if info else None
    change = tx.execute("SELECT id FROM withdrawals WHERE blueprint_id=? ORDER BY rowid DESC LIMIT 1",
                        (bp,)).fetchone()
    build = replay.build_identity()
    material = [POLICY, bp, replay.RUNNER_VERSION, build, meta, change[0] if change else None]
    try:
        for side in (parent, row):
            grant = studio_export.advanced_grant(tx, side, meta)
            material.append([side["id"], side["rev"], replay.digest(json.loads(side["graph_json"])), grant])
    except (ApiProblem, KeyError, TypeError, ValueError, AttributeError):
        raise _stale() from None
    # The envelope identifies versions/scopes. Bind their immutable content
    # too: a restored notebook could reuse an ID and version for other bytes.
    material.append([tuple(s) for s in tx.execute(
        "SELECT id,sha256 FROM sources WHERE blueprint_id=? ORDER BY id", (bp,),
    )])
    return Scope(bp, branch_id, rev, graph, build, replay.digest(material))


def _changed(scope, recipe):
    graph = copy.deepcopy(scope.graph)
    version = graph["schema_version"]
    if (replay.VERSION_BY_ENGINE[recipe.engine_version] != version
            or recipe.target > sum(plan_boundary.case_set(graph))):
        raise _invalid()

    # Do not hide an unresolved authority or verification behind an earlier shortage.
    nodes = {node["id"]:node["data"] for node in graph["nodes"]}
    gates = [g for d in nodes.values() for g in d.get("gates", [])]
    names = {g["id"] for g in gates}
    if (any("disputed" in d.get("provenance", {}).values() for d in nodes.values())
            or any(g["state"] != "pass" for g in gates)
            or any(d.get("holdGate") and d["holdGate"] not in names for d in nodes.values())
            or any(e["secondOutcome"] != "pass" for d in nodes.values() for e in d.get("retryEvents", []))):
        raise _invalid()
    demand = next(d for d in nodes.values() if d["family"] == "demand")
    promise, limit = demand.get("promisedDays"), demand.get("buyerMaxDays")
    if promise is not None or limit is not None or "delivery_window" in names:
        if type(promise) is not int or type(limit) is not int or promise > limit:
            raise _invalid()

    axis = recipe.axis
    node = nodes.get(axis.node_id)
    if node is None or (axis.kind == "secondary") != (axis.secondary_index is not None):
        raise _invalid()
    if axis.kind == "capacity":
        if node["family"] != "constraint":
            raise _invalid()
        pool_id = node.get("resourceId") or axis.node_id
        assigned = any(edge["relation"] == "uses_resource" and edge["source"] == axis.node_id
                       for edge in graph["edges"])
        claimed = any(d.get("resourceId") == pool_id or
                      any(c["resourceId"] == pool_id for c in d.get("extraResources", []))
                      for d in nodes.values() if d["family"] == "process")
        if not (assigned or claimed):
            raise _invalid()
        field = "availableSeconds"
    else:
        if node["family"] != "process" or not 1 <= recipe.value_seconds <= 86_400:
            raise _invalid()
        if axis.kind == "secondary":
            claims = node.get("extraResources", [])
            if version != 4 or axis.secondary_index >= len(claims):
                raise _invalid()
            node = claims[axis.secondary_index]
        field = "activeSeconds"
    previous = node.get(field)
    if type(previous) is not int or previous == recipe.value_seconds:
        raise _invalid()
    node[field] = recipe.value_seconds
    return graph


def _run(graph, build):
    result = studio_export.replay_plan(graph, build)
    ledger = result["ledgers"]["candidate"]
    summary = Summary.model_validate({
        **{k:ledger[k] for k in Summary.model_fields if k != "retryAttempts"},
        "retryAttempts": ledger["retryAttempts"] if graph["schema_version"] == 4 else 0,
    })
    if (summary.arrived != result["requested_units"]
            or summary.completed + summary.deferred != summary.arrived
            or ledger.get("completedKnown") is not True
            or any(p["availableSeconds"] is None for p in ledger["pools"])):
        raise _invalid()
    return summary, replay.digest(result)


def _pin(scope, recipe, witness, counts):
    payload = {**recipe.model_dump(), "branch_id":scope.branch_id, **counts.model_dump()}
    return {**payload, "receipt": replay.digest([scope.digest, payload, witness])}


def _existing(tx, scope, recipe):
    return tx.execute(
        """SELECT * FROM plan_probes
           WHERE branch_id=? AND base_rev=? AND scope_digest=? AND recipe_json=?""",
        (scope.branch_id, scope.rev, scope.digest, replay.canonical(recipe.model_dump())),
    ).fetchone()


def _stored(scope, row):
    recipe = Recipe.model_validate_json(row["recipe_json"])
    counts = Counts.model_validate_json(row["summary_json"])
    result = _pin(scope, recipe, row["witness_digest"], counts)
    if result["receipt"] != row["receipt"]:
        raise _stale()
    return result


def _persist(database, branch_id, recipe, expected):
    with database.connection() as tx:
        tx.execute("BEGIN")
        scope = _read(tx, branch_id, recipe.base_rev)
        if expected is not None:
            row = _existing(tx, scope, recipe)
            if row is None or row["receipt"] != expected:
                raise _stale()

    # Never start a local replay subprocess inside a write transaction.
    changed = _changed(scope, recipe)
    before, left = _run(scope.graph, scope.build)
    after, right = _run(changed, scope.build)
    if before.arrived != after.arrived:
        raise _invalid()
    witness = replay.digest([left, replay.digest(changed), right])
    counts = Counts(before=before, after=after)
    result = _pin(scope, recipe, witness, counts)
    with database.write() as tx:
        if _read(tx, branch_id, recipe.base_rev).digest != scope.digest:
            raise _stale()
        row = _existing(tx, scope, recipe)
        if row is not None:
            if _stored(scope, row) != result or (expected is not None and result["receipt"] != expected):
                raise _stale()
            return result
        if expected is not None:
            raise _stale()
        n = tx.execute("SELECT count(*) FROM plan_probes WHERE branch_id=? AND base_rev=?",
                       (branch_id, recipe.base_rev)).fetchone()[0]
        if n >= MAX_PINS:
            raise ApiProblem(409, "plan_probe_limit", "This revision has no free pin slots.")
        tx.execute(
            """INSERT INTO plan_probes
               (receipt,blueprint_id,branch_id,base_rev,scope_digest,recipe_json,witness_digest,summary_json)
               VALUES(?,?,?,?,?,?,?,?)""",
            (result["receipt"], scope.blueprint_id, branch_id, recipe.base_rev, scope.digest,
             replay.canonical(recipe.model_dump()), witness, replay.canonical(counts.model_dump())),
        )
    return result


def _list(database, branch_id, base_rev):
    with database.connection() as tx:
        tx.execute("BEGIN")
        scope = _read(tx, branch_id, base_rev)
        rows = tx.execute(
            """SELECT * FROM plan_probes WHERE branch_id=? AND base_rev=? AND scope_digest=? ORDER BY rowid""",
            (branch_id, base_rev, scope.digest),
        )
        pins = [_stored(scope,row) for row in rows]
        total = tx.execute("SELECT count(*) FROM plan_probes WHERE branch_id=?", (branch_id,)).fetchone()[0]
        return {"branch_id":branch_id, "base_rev":base_rev, "pins":pins, "stale_count":total-len(pins)}


def _guarded(operation, *args):
    try:
        return operation(*args)
    except (replay.ReplayUnavailable, sqlite3.Error):
        raise _unavailable() from None
    except (replay.ReplayProblem, TypeError, ValueError, KeyError, AttributeError, OverflowError):
        raise _invalid() from None


def _unique(pairs):
    data = dict(pairs)
    if len(data) != len(pairs):
        raise _invalid()
    return data


@router.get("/branches/{branch_id}/plan-probes")
def read(branch_id: str, request: Request, base_rev: int = Query(ge=0, le=MAX_REV)):
    if list(request.query_params.multi_items()) != [("base_rev", str(base_rev))]:
        raise _invalid()
    return _guarded(_list, request.app.state.database, branch_id, base_rev)


@router.post("/branches/{branch_id}/plan-probes")
async def pin(branch_id: str, request: Request):
    if request.query_params or request.headers.get("content-type","").split(";",1)[0].strip().lower() != "application/json":
        raise _invalid()
    body = bytearray()
    async for part in request.stream():
        if len(body) + len(part) > MAX_BODY:
            raise _invalid()
        body.extend(part)
    try:
        data = json.loads(body.decode("utf8"), object_pairs_hook=_unique)
        if not isinstance(data, dict):
            raise _invalid()
        expected = None
        if "expected_receipt" in data:
            expected = data.pop("expected_receipt")
            if not isinstance(expected,str) or len(expected)!=64 or any(c not in "0123456789abcdef" for c in expected):
                raise _invalid()
        recipe = Recipe.model_validate(data)
    except (ValueError, RecursionError):
        raise _invalid() from None
    return await run_in_threadpool(_guarded, _persist, request.app.state.database, branch_id, recipe, expected)
