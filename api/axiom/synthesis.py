"""Validate and persist atomic synthesis inputs. No verdict, badge, proof or ledger is accepted."""

from __future__ import annotations

import json
import math
import sqlite3
import re
from typing import Literal

from fastapi import APIRouter, Query, Request
from pydantic import Field, ValidationError, model_validator

from .errors import ApiProblem
from .graph import EdgeIn, GraphIn, NodeIn, load_graph
from .schemas import StrictModel

router = APIRouter(prefix="/api")


class GhostInput(StrictModel):
    version: int = Field(ge=1, le=1)
    engine_version: Literal["serial-week/1", "routed-week/1"]
    kind: Literal["standardize", "prefill", "assist"]
    node_id: str = Field(pattern=r"^[A-Za-z0-9_-]{1,64}$")
    active_seconds: int = Field(ge=1, le=10**7)
    review_seconds: int | None = Field(ge=0, le=10**7)
    auto_pass_bps: int | None = Field(ge=0, le=10_000)
    escape_bps: int | None = Field(ge=0, le=10_000)
    escaped_error_cents: int | None = Field(ge=0, le=10**12)
    gross_savings_cents: int | None = Field(ge=0, le=10**12)
    review_rate_cents_per_hour: int | None = Field(ge=0, le=10**12)
    automation_fee_cents: int | None = Field(ge=0, le=10**12)
    fallback_owner: str | None = Field(min_length=1, max_length=120)

    @model_validator(mode="after")
    def check_inputs(self):
        if self.fallback_owner is not None:
            name = self.fallback_owner
            if not name.strip() or name.strip() != name or not name.isprintable():
                raise ValueError("Use a non-empty fallback role or null.")
        if self.kind == "assist":
            if self.auto_pass_bps is None or self.review_seconds is None:
                raise ValueError("State both the pass share and review time.")
            if self.auto_pass_bps < 10_000 and not self.review_seconds:
                raise ValueError("A nonzero review share needs positive manual time.")
        else:
            if any(v is not None for v in (
                self.auto_pass_bps, self.escape_bps, self.escaped_error_cents,
                self.gross_savings_cents, self.review_rate_cents_per_hour, self.automation_fee_cents,
            )):
                raise ValueError("Only draft assistance accepts automation assumptions.")
            if (self.kind == "standardize" and self.review_seconds is not None
                    or self.kind == "prefill" and not self.review_seconds):
                raise ValueError("Prefill needs review time. Standardize changes one process time only.")
        return self

    def burden(self) -> int:
        if self.kind != "assist":
            return self.review_seconds or 0
        return ((10_000 - self.auto_pass_bps) * self.review_seconds + 9999) // 10_000


def _reject():
    return ApiProblem(422, "invalid_synthesis", "Rebuild the proposal from this revision. Keep its original review, release and evidence boundaries.")


def _matching_review_id(graph):
    occupied = {item.id for item in [*graph.nodes, *graph.edges]}
    for i in range(1, len(occupied) + 2):
        reserved = f"sx-review-{i}", f"sx-in-{i}", f"sx-pool-{i}"
        if occupied.isdisjoint(reserved):
            return reserved
    raise _reject()


def _layout_safe(position):
    return all(math.isfinite(v) and abs(v) <= 1_000_000_000 for v in (position.x, position.y))


def _matching_pool(graph, source):
    cards = [n for n in graph.nodes if n.data.family == "constraint"]
    links = [edge.source for edge in graph.edges if edge.relation == "uses_resource" and edge.target == source.id]
    matches = [n for n in cards if n.id in links] if links else [
        n for n in cards if (n.data.resourceId or n.id) == source.data.resourceId
    ]
    if len(links) > 1 or len(matches) != 1:
        raise _reject()
    pool = matches[0]
    rid = pool.id if pool.data.resourceId is None else pool.data.resourceId
    if not rid or (source.data.resourceId and source.data.resourceId != rid):
        raise _reject()
    if sum((n.data.resourceId or n.id) == rid for n in cards) != 1:
        raise _reject()
    return pool.id, rid


def _validation_step(graph, source, successor, after, inputs, seconds, pool):
    if len(after.nodes) != len(graph.nodes) + 1:
        raise _reject()
    position = after.nodes[-1].position
    if not _layout_safe(position):
        raise _reject()
    pool_id, resource = pool
    key, work_edge, pool_edge = _matching_review_id(graph)
    fields = {
        "activeSeconds": seconds, "setupSeconds": 0, "batchSize": 1, "reworkBps": 0,
        "unitCents": 0, "repeatCents": 0, "setupCents": 0, "rateCentsPerHour": source.data.rateCentsPerHour,
    }
    node = NodeIn(id=key, position=position, data={
        "family": "process", "tag": "Assumed", "resourceId": resource, **fields,
        "title": "Verify prepared inputs" if inputs.kind == "prefill" else "Human draft review",
        "provenance": {k: ("unknown" if v is None else "assumed") for k, v in fields.items()},
    })
    successor.source = key
    graph.nodes.append(node)
    graph.edges.extend([
        EdgeIn(id=work_edge, source=source.id, target=key, relation="flows_to",
               sourceHandle="volume_out", targetHandle="volume_in"),
        EdgeIn(id=pool_edge, source=pool_id, target=key, relation="uses_resource",
               sourceHandle="resource_out", targetHandle="resource_in"),
    ])


# Same refusal terms as mechanisms.ts. A fallback owner never overrides
# the issuer or authorizes a release. A draft is not a gate.
_MACHINE = re.compile(r"\b(machine|machines|machine-assisted|automated|automation|algorithm|model|ai)\b", re.I | re.A)
_DENIES = re.compile(
    r"\b(forbid\w*|forbidden|prohibit\w*|may not|must not|cannot|can not|not permitted|no machine|never)\b",
    re.I | re.A,
)
_RELEASE = re.compile(r"\breleas\w*", re.I | re.A)


def _forbids(graph):
    for node in graph.nodes:
        data = node.data
        if data.family == "evidence" and data.review != "contradicted":
            text = " ".join(filter(None, (data.quote, data.subject, data.direction, data.detail)))
            if _MACHINE.search(text) and _DENIES.search(text) and _RELEASE.search(text):
                return True
    return False


def validate_synthesis(parent_json: str, proposed: GraphIn | None, inputs: GhostInput) -> None:
    """Rebuild only the permitted structural delta, not an economic result."""
    expected = load_graph(parent_json)
    nodes = {n.id: n for n in expected.nodes}
    routed = [n for n in expected.nodes if n.data.family == "decision"]
    engine = "routed-week/1" if routed else "serial-week/1"
    if proposed is None or inputs.engine_version != engine or len(routed) > 1:
        raise _reject()
    target = nodes.get(inputs.node_id)
    demands = [n.data.requestedUnits for n in expected.nodes if n.data.family == "demand"]
    if (len(demands) != 1 or not demands[0] or target is None or target.data.family != "process"
            or target.data.provenance.get("activeSeconds") == "disputed" or not _layout_safe(target.position)):
        raise _reject()
    pool = _matching_pool(expected, target)
    prior = target.data.activeSeconds
    limit = 86_400 if routed else 10**7
    if not prior or not inputs.active_seconds < prior <= limit or (inputs.review_seconds or 0) > limit:
        raise _reject()
    if inputs.kind == "assist" and _forbids(expected) and (inputs.auto_pass_bps != 0 or not inputs.review_seconds):
        raise _reject()
    edges = [e for e in expected.edges if e.source == inputs.node_id and e.relation == "flows_to"]
    if len(edges) != 1:
        raise _reject()
    successor = edges[0]
    seconds = inputs.active_seconds
    burden = inputs.burden()
    if nodes[successor.target].data.family == "decision":
        # The routed intake is a single step. Keep manual review in its pool.
        seconds += burden
        if seconds == prior or seconds > limit:
            raise _reject()
    elif burden:
        _validation_step(expected, target, successor, proposed, inputs, burden, pool)
    target.data.activeSeconds = seconds
    target.data.provenance["activeSeconds"] = "assumed"
    target.data.fieldMeta.pop("activeSeconds", None)
    # This check includes every gate, quote link, amount, arrival and wire.
    if expected.model_dump(mode="json") != proposed.model_dump(mode="json"):
        raise _reject()


def identical_inputs(tx, branch_id, synthesis):
    row = tx.execute("SELECT inputs_json FROM synthesis_lineage WHERE branch_id=?", (branch_id,)).fetchone()
    if row is None:
        return synthesis is None
    return synthesis is not None and json.loads(row["inputs_json"]) == synthesis.model_dump()


def save_lineage(tx, blueprint_id, parent_id, parent_rev, child_id, synthesis):
    try:
        tx.execute(
            """INSERT INTO synthesis_lineage
               (blueprint_id,branch_id,parent_id,parent_rev,child_rev,inputs_json)
               VALUES(?,?,?,?,0,?)""",
            (blueprint_id, child_id, parent_id, parent_rev, synthesis.model_dump_json()),
        )
    except sqlite3.IntegrityError:
        # Raising from inside Database.write rolls back the branch too.
        raise ApiProblem(409, "synthesis_conflict", "Could not save the proposal and its assumptions together.") from None


@router.get("/branches/{branch_id}/synthesis")
def synthesis_history(branch_id: str, request: Request, base_rev: int = Query(ge=0, le=2**63-1)) -> dict:
    with request.app.state.database.connection() as tx:
        row = tx.execute(
            """SELECT b.rev,b.parent_id,b.parent_rev,b.graph_json,p.rev AS parent_now,p.graph_json AS before_json,
                      s.inputs_json,s.child_rev,s.parent_id AS from_id,s.parent_rev AS from_rev
               FROM branches b LEFT JOIN branches p ON b.parent_id=p.id AND b.blueprint_id=p.blueprint_id
               LEFT JOIN synthesis_lineage s ON b.id=s.branch_id AND b.blueprint_id=s.blueprint_id
               WHERE b.id=?""", (branch_id,),
        ).fetchone()
        if row is None:
            raise ApiProblem(404, "not_found", "That branch does not exist.")
        if row["rev"] != base_rev:
            raise ApiProblem(409, "revision_conflict", "Refresh the branch before checking its synthesis.")
        result = {"branch_id": branch_id, "base_rev": base_rev, "parent_id": row["parent_id"],
                  "parent_rev": row["parent_rev"], "synthesis": None, "stale": False}
        if row["inputs_json"] is None:
            return result
        if (row["child_rev"] != base_rev or row["parent_now"] != row["from_rev"]
                or row["parent_id"] != row["from_id"] or row["parent_rev"] != row["from_rev"]):
            return {**result, "stale": True}
        try:
            inputs = GhostInput.model_validate_json(row["inputs_json"])
            validate_synthesis(row["before_json"], load_graph(row["graph_json"]), inputs)
        except (ApiProblem, ValidationError):
            return {**result, "stale": True}
        return {**result, "synthesis": inputs.model_dump()}
