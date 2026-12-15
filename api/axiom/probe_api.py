"""Revision-bound, local-only Probe recipes. A digest is not proof of a result."""

from __future__ import annotations

import json
from typing import Literal
from uuid import uuid4

from fastapi import APIRouter, Query, Request
from pydantic import Field
from starlette.concurrency import run_in_threadpool

from .errors import ApiProblem
from .graph import load_graph
from .plan_boundary import require_legacy
from .schemas import StrictModel

router = APIRouter(prefix="/api")
MAX_REV = 2**63 - 1
MAX_PINS = 32
MAX_BYTES = 8192


class Fault(StrictModel):
    kind: Literal[
        "load_40", "coupled_mix", "shift_exception", "half_capacity", "reviewer_absent",
        "missing_capacity", "malformed_capacity", "delayed_approval",
    ]
    node_id: str = Field(pattern=r"^[A-Za-z0-9_-]{1,64}$")


class ProbeRecipe(StrictModel):
    version: int = Field(ge=1, le=1)
    base_rev: int = Field(ge=0, le=MAX_REV)
    engine_version: Literal["serial-week/1", "routed-week/1"]
    library_version: Literal["stress-library/3"]
    faults: list[Fault] = Field(min_length=1, max_length=3)
    result_digest: str = Field(pattern=r"^[a-f0-9]{16}$")


def _invalid():
    return ApiProblem(422, "invalid_probe", "Check the fault targets, patch order, versions and replay digest.")


def _no_duplicates(pairs):
    parsed = dict(pairs)
    if len(parsed) != len(pairs):
        raise _invalid()
    return parsed


def _branch(tx, branch_id, base_rev):
    row = tx.execute("SELECT blueprint_id,rev,graph_json FROM branches WHERE id=?", (branch_id,)).fetchone()
    if row is None:
        raise ApiProblem(404, "not_found", "That branch does not exist.")
    if row["rev"] != base_rev:
        raise ApiProblem(409, "revision_conflict", "Refresh this branch and replay the probe before pinning it.")
    require_legacy(row["graph_json"])
    return row


def _check_targets(graph, recipe):
    nodes = {n.id: n.data for n in graph.nodes}
    decisions = [d for d in nodes.values() if d.family == "decision"]
    engine = "routed-week/1" if decisions else "serial-week/1"
    if recipe.engine_version != engine or len(decisions) > 1:
        raise _invalid()
    observed = any(d.observedCases or d.order == "observed" for d in decisions)
    cohorts = {"load_40": "demand", "coupled_mix": "decision", "shift_exception": "decision"}
    demand = [d.requestedUnits for d in nodes.values() if d.family == "demand"]
    if len(demand) != 1:
        raise _invalid()
    units = demand[0] or 0
    affected_pools = set()
    changed_cohort = delayed = False
    for fault in recipe.faults:
        data = nodes.get(fault.node_id)
        if data is None:
            raise _invalid()
        if fault.kind in cohorts:
            if changed_cohort or observed or data.family != cohorts[fault.kind]:
                raise _invalid()
            # Admission bounds only. No scenario result is calculated or trusted here.
            if fault.kind == "load_40" and (not units or 7 * units > 5 * 10_000):
                raise _invalid()
            if fault.kind == "coupled_mix" and (units > 9_998 or not 0 < (data.exceptionCases or 0) < units):
                raise _invalid()
            if fault.kind == "shift_exception" and not data.standardCases:
                raise _invalid()
            changed_cohort = True
        elif fault.kind == "delayed_approval":
            if delayed or data.family not in ("decision", "demand", "process", "economics"):
                raise _invalid()
            candidates = [data.holdGate] if data.family == "decision" else [g.id for g in data.gates]
            # The same gate may be recorded on multiple cards. One dissenting
            # carrier blocks it, matching the compiler's strictest-state merge.
            states = {}
            for card in nodes.values():
                for gate in card.gates:
                    states[gate.id] = states.get(gate.id, True) and gate.state == "pass"
            if not any(states.get(gate_id) for gate_id in candidates):
                raise _invalid()
            delayed = True
        else:
            if data.family != "constraint" or (fault.kind == "malformed_capacity" and len(recipe.faults) > 1):
                raise _invalid()
            if fault.kind != "malformed_capacity" and (
                data.availableSeconds is None or (data.availableSeconds == 0 and fault.kind != "missing_capacity")
            ):
                raise _invalid()
            pool = data.resourceId or fault.node_id
            if pool in affected_pools:
                raise _invalid()
            affected_pools.add(pool)


def _pin(row):
    recipe = ProbeRecipe(
        base_rev=row["base_rev"], version=row["version"], engine_version=row["engine_version"],
        library_version=row["library_version"], faults=json.loads(row["faults_json"]),
        result_digest=row["result_digest"],
    )
    return {"id": row["id"], "branch_id": row["branch_id"], **recipe.model_dump()}


@router.get("/branches/{branch_id}/probes")
def read_probes(branch_id: str, request: Request, base_rev: int = Query(ge=0, le=MAX_REV)) -> dict:
    with request.app.state.database.connection() as tx:
        tx.execute("BEGIN")
        _branch(tx, branch_id, base_rev)
        rows = tx.execute(
            "SELECT * FROM probe_pins WHERE branch_id=? AND base_rev=? ORDER BY rowid",
            (branch_id, base_rev),
        )
        pins = [_pin(row) for row in rows]
        stale = tx.execute(
            "SELECT count(*) FROM probe_pins WHERE branch_id=? AND base_rev<>?", (branch_id, base_rev),
        ).fetchone()[0]
        return {"branch_id": branch_id, "base_rev": base_rev, "pins": pins, "stale_count": stale}


def _persist(db, branch_id, recipe):
    ordered = json.dumps([f.model_dump() for f in recipe.faults], sort_keys=True, separators=(",", ":"))
    key = (branch_id, recipe.base_rev)
    with db.write() as tx:
        branch = _branch(tx, *key)
        _check_targets(load_graph(branch["graph_json"]), recipe)
        existing = tx.execute(
            "SELECT * FROM probe_pins WHERE branch_id=? AND base_rev=? AND faults_json=?", (*key, ordered),
        ).fetchone()
        if existing is not None:
            if existing["result_digest"] != recipe.result_digest:
                raise ApiProblem(409, "probe_digest_conflict", "This pin replays differently. Check its inputs.")
            return _pin(existing)
        count = tx.execute("SELECT count(*) FROM probe_pins WHERE branch_id=? AND base_rev=?", key).fetchone()[0]
        if count >= MAX_PINS:
            raise ApiProblem(409, "probe_limit", "This revision already has 32 pinned recipes.")
        pin_id = "pin_" + uuid4().hex
        tx.execute(
            """INSERT INTO probe_pins
               (id,blueprint_id,branch_id,base_rev,version,engine_version,library_version,faults_json,result_digest)
               VALUES(?,?,?,?,?,?,?,?,?)""",
            (pin_id, branch["blueprint_id"], *key, recipe.version, recipe.engine_version,
             recipe.library_version, ordered, recipe.result_digest),
        )
        return {"id": pin_id, "branch_id": branch_id, **recipe.model_dump()}


@router.post("/branches/{branch_id}/probes", status_code=201)
async def pin_probe(branch_id: str, request: Request) -> dict:
    if request.headers.get("content-type", "").split(";", 1)[0].strip().lower() != "application/json":
        raise ApiProblem(415, "invalid_content_type", "Supply a JSON probe recipe.")
    body = bytearray()
    async for part in request.stream():
        if len(body) + len(part) > MAX_BYTES:
            raise ApiProblem(413, "probe_too_large", "Send the fault recipe only, not the graph or results.")
        body.extend(part)
    # Reject extra keys, duplicate keys and invalid types without echoing private input.
    try:
        data = json.loads(body.decode("utf8"), object_pairs_hook=_no_duplicates)
        recipe = ProbeRecipe.model_validate(data)
    except (ValueError, RecursionError):
        raise _invalid() from None
    return await run_in_threadpool(_persist, request.app.state.database, branch_id, recipe)
