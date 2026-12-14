"""Explicit version boundary for the bounded decision plan.

Saving a draft is not permission to execute, export, or certify it. The only
upgrade is a named fork; neither a missing split nor a stale client can make a
plan fall through to one of the older projection/permission paths.
"""
from __future__ import annotations

import json
import re
from dataclasses import dataclass
from datetime import datetime, timezone

from .errors import ApiProblem
from .graph import GraphIn

ENGINE = "routed-week/2"


def is_plan(graph: dict | str) -> bool:
    raw = json.loads(graph) if isinstance(graph, str) else graph
    return raw.get("schema_version") == 3


def require_legacy(graph: dict | str) -> None:
    if is_plan(graph):
        raise ApiProblem(422, "unsupported_plan_operation",
                         "This operation cannot interpret a two-decision plan. Open its parent instead.")


def guard_transition(
    previous: str | None, graph: GraphIn | None, *, fork: bool = False,
    upgrade: str | None = None, synthesis: bool = False,
) -> None:
    old = json.loads(previous) if previous else {}
    source = old.get("schema_version", 1)
    target = graph.schema_version if graph is not None else source
    explicit = fork and source == 2 and target == 3 and upgrade == ENGINE
    if ((source == 3) != (target == 3) or upgrade is not None) and not explicit:
        raise ApiProblem(409, "graph_upgrade_requires_fork",
                         "Opt in to the plan engine on a fork from schema 2. Keep a saved plan on schema 3.")
    if target != 3:
        return
    if synthesis:
        raise ApiProblem(422, "unsupported_plan_operation",
                         "This synthesis does not support two-decision plans.")
    if graph is None:
        return
    # A global gate must not be downgraded to a local exception test. A
    # pre-existing scoped gate belongs to that decision, not a new stage.
    global_ids = {g["id"].strip() for n in old.get("nodes", []) for g in n["data"].get("gates", [])}
    owners = {(n["data"].get("holdGate") or "").strip(): n["id"] for n in old.get("nodes", [])
              if n["data"].get("family") == "decision" and n["data"].get("holdGate")}
    global_ids.difference_update(owners)
    taken = set()
    for node in graph.nodes:
        if node.data.family != "decision":
            continue
        gate = (node.data.holdGate or "").strip()
        if not gate:
            continue
        if (gate in taken or gate == "delivery_window" or gate in global_ids
                or (gate in owners and node.id != owners[gate])):
            raise ApiProblem(409, "plan_gate_scope",
                             "Keep each existing release rule in its original scope; use a distinct stage gate.")
        taken.add(gate)


def require_legacy_run(connection, blueprint_id, run_id):
    if not run_id:
        return
    run = connection.execute(
        "SELECT engine_version FROM decision_runs WHERE id=? AND blueprint_id=?", (run_id, blueprint_id)
    ).fetchone()
    if run is None:
        raise ApiProblem(422, "invalid_reference", "That frozen run is not in this notebook.")
    if run["engine_version"] == ENGINE:
        raise ApiProblem(422, "unsupported_plan_operation",
                         "A single-plan arithmetic receipt is not a trial comparison.")


def invalid_draft():
    return ApiProblem(422, "plan_draft",
                      "Complete both connected decisions and the exact joint counts or ordered observations.")


def case_set(graph: dict) -> list[int]:
    """Derive SS, SE, SU, ES, EE, EU, US, UE, UU. Never multiply marginals.

    Follow typed flow order, not array position. Topology beyond the first
    split, resource feasibility and step execution belong to the compiler.
    """
    nodes = {n["id"]: n["data"] for n in graph["nodes"]}
    demand = [k for k, d in nodes.items() if d["family"] == "demand"]
    splits = {k for k, d in nodes.items() if d["family"] == "decision"}
    if len(demand) != 1 or len(splits) != 2 or not is_plan(graph):
        raise invalid_draft()
    volume = nodes[demand[0]].get("requestedUnits")
    if type(volume) is not int or not 0 <= volume <= 10_000:
        raise invalid_draft()
    flow = {e["source"]: e["target"] for e in graph["edges"] if e["relation"] == "flows_to"}
    first = flow.get(demand[0])
    visited = set()
    while first in nodes and nodes[first]["family"] == "process":
        if first in visited:
            raise invalid_draft()
        visited.add(first)
        first = flow.get(first)
    if first not in splits:
        raise invalid_draft()
    second, = splits - {first}
    a, b = nodes[first], nodes[second]
    if a.get("jointCounts") is not None or any(d.get("missing") not in ("hold", "exception") for d in (a,b)):
        raise invalid_draft()
    left, right = a.get("observedCases"), b.get("observedCases")
    counts = b.get("jointCounts")
    observed = left is not None or right is not None
    if observed:
        if (counts is not None or not left or not right or len(left) != volume or len(right) != volume
                or a.get("order") != "observed" or b.get("order") != "observed"):
            raise invalid_draft()
        cells = [0] * 9
        seen = set()
        routes = {"standard":0, "exception":1, "unknown":2}
        for one, two in zip(left,right):
            key = one["id"]
            if not key or key.strip().strip("\ufeff") != key or key in seen or key != two["id"]:
                raise invalid_draft()
            seen.add(key)
            cells[3 * routes[one["route"]] + routes[two["route"]]] += 1
    else:
        if not counts or any(d.get("order") not in ("standard_first","exception_first") for d in (a,b)):
            raise invalid_draft()
        cells = [counts["ss"], counts["se"], 0, counts["es"], counts["ee"], 0, 0, 0, 0]
    if sum(cells) != volume:
        raise invalid_draft()
    for decision, totals in ((a, [sum(cells[i:i+3]) for i in (0,3,6)]),
                             (b, [sum(cells[i::3]) for i in range(3)])):
        for field, total in zip(("standardCases","exceptionCases","missingCases"), totals):
            value = decision.get(field)
            if value is None and (observed or field=="missingCases"):
                continue
            if type(value) is not int or value != total:
                raise invalid_draft()
    return cells


def stale():
    return ApiProblem(409, "plan_scope_changed",
                      "The parent, revision or evidence permission no longer matches this receipt.")


@dataclass(frozen=True)
class Pair:
    """A single-plan receipt is not a legacy comparison or field proof."""

    blueprint_id: str
    baseline_id: str
    baseline_rev: int
    candidate_id: str
    candidate_rev: int

    def scope(self, tx) -> str:
        from . import envelope, replay

        # Only the actual revision of the direct parent can name this fork.
        rows = tx.execute(
            "SELECT * FROM branches WHERE blueprint_id=? AND id IN (?,?)",
            (self.blueprint_id,self.baseline_id,self.candidate_id),
        ).fetchall()
        indexed = {row["id"]:row for row in rows}
        if len(indexed) != 2:
            raise stale()
        child = indexed[self.candidate_id]
        if (child["parent_id"] != self.baseline_id or child["parent_rev"] != self.baseline_rev
                or not is_plan(child["graph_json"])):
            raise stale()
        material = ["plan-policy/1", ENGINE, replay.RUNNER_VERSION, self.blueprint_id]
        for key, rev in ((self.baseline_id,self.baseline_rev),(self.candidate_id,self.candidate_rev)):
            row = indexed[key]
            p = envelope.read_envelope(envelope._Pinned(tx),self.blueprint_id,"print",key)
            if (row["rev"] != rev or p.get("branch_revision") != rev or p.get("branch_id") != key
                    or p.get("blueprint_id") != self.blueprint_id or p.get("destination") != "print"
                    or p.get("blocked") != [] or p.get("restricted") is not False
                    or p.get("withdrawn") != [] or p.get("withheld_fact_ids") != []
                    or any(not isinstance(p.get(name), list) for name in ("sources", "logs"))
                    or any(not isinstance(s, dict) or s.get("scope") != "shareable"
                           for s in (*p["sources"], *p["logs"]))
                    or any(not isinstance(p.get(name), str) or not re.fullmatch("[0-9a-f]{64}",p[name])
                           for name in ("policy_revision","permitted_fingerprint"))):
                raise stale()
            try:
                if datetime.fromisoformat(p["expires_at"]) <= datetime.now(timezone.utc):
                    raise stale()
            except (KeyError,ValueError,TypeError):
                raise stale() from None
            material.append([key,rev,replay.digest(json.loads(row["graph_json"])),
                             p["policy_revision"],p["permitted_fingerprint"]])
        return replay.digest(material)

    def checked_contract(self, tx, metric, kind, contract):
        if kind != "typed" or metric != "throughput":
            raise ApiProblem(422, "plan_contract",
                             "Use a resolved evidence manifest and the single-plan throughput metric.")
        stamp = self.scope(tx)
        if contract and contract.get("plan_scope_sha256",stamp) != stamp:
            raise stale()
        return {**(contract or {}), "plan_scope_sha256":stamp}


def require_current(tx, row):
    if row["engine_version"] != ENGINE:
        return
    pair = Pair(row["blueprint_id"],row["baseline_branch_id"],row["baseline_rev"],
                row["candidate_branch_id"],row["candidate_rev"])
    contract = json.loads(row["contract_json"] or "{}")
    if pair.scope(tx) != contract.get("plan_scope_sha256"):
        raise stale()

    require_build(json.loads(row["verification_json"] or "{}"))


def require_build(verification: dict):
    from . import replay

    binding = verification.get("binding") or {}
    try:
        current = replay.build_identity()
    except replay.ReplayProblem:
        raise ApiProblem(503, "replay_unavailable", "The pinned plan runner is unavailable.") from None
    if (binding.get("engine") != ENGINE or binding.get("runner") != replay.RUNNER_VERSION
            or current != (binding.get("wrapper_sha256"),binding.get("bundle_sha256"))):
        raise stale()
