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

from .replay import PLAN_ENGINES, VERSION_BY_ENGINE, RUNNER_V7


def is_plan(graph: dict | str) -> bool:
    raw = json.loads(graph) if isinstance(graph, str) else graph
    return raw.get("schema_version") in VERSION_BY_ENGINE.values()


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
    explicit = fork and source + 1 == target and VERSION_BY_ENGINE.get(upgrade) == target
    advanced = source in VERSION_BY_ENGINE.values() or target in VERSION_BY_ENGINE.values()
    if ((advanced and source != target) or upgrade is not None) and not explicit:
        raise ApiProblem(409, "graph_upgrade_requires_fork",
                         "Upgrade one version at a time on a named fork. Save the original at its own version.")
    if target not in VERSION_BY_ENGINE.values():
        return
    if synthesis:
        raise ApiProblem(422, "unsupported_plan_operation",
                         "This synthesis does not support two-decision plans.")
    if graph is None:
        return
    if target == 4:
        _check_resources(graph)
        if any(n.data.family == "process" and n.data.retryEvents for n in graph.nodes):
            case_set(graph.model_dump(mode="json"))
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
    if run["engine_version"] in PLAN_ENGINES:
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
    if graph["schema_version"] == 4:
        _check_attempts(graph, nodes, (first, second))
    return cells


def _check_resources(graph):
    """A reference is never a free or implicit pool; the compiler prices it."""
    pools: dict[str, list[str]] = {}
    for node in graph.nodes:
        if node.data.family == "constraint" and node.data.resourceId:
            pools.setdefault(node.data.resourceId, []).append(node.id)
    wires = {(e.source, e.target) for e in graph.edges if e.relation == "uses_resource"}
    for node in graph.nodes:
        if node.data.family != "process":
            continue
        for claim in node.data.extraResources:
            sources = pools.get(claim.resourceId, [])
            if len(sources) != 1 or (sources[0], node.id) in wires:
                raise ApiProblem(422, "plan_resource",
                                 "Name one distinct existing capacity pool per simultaneous claim.")


def _check_attempts(graph, nodes, decisions):
    """Bind an event to its ordinal AND id AND traversed process.

    Only nine joint paths exist. Gates and shortages can still stop a case
    earlier: the engine charges a retry only after actual first-attempt work.
    """
    assignments = [(key, d["retryEvents"]) for key, d in nodes.items() if d.get("retryEvents")]
    if not assignments:
        return
    if len(assignments) != 1 or graph["schema_version"] != 4:
        raise invalid_draft()
    target, events = assignments[0]
    a, b = (nodes[key] for key in decisions)
    if a.get("observedCases") is not None:
        cases = [(x["id"], x["route"][0] + y["route"][0])
                 for x, y in zip(a["observedCases"], b["observedCases"])]
    else:
        left = "se" if a["order"] == "standard_first" else "es"
        right = "se" if b["order"] == "standard_first" else "es"
        cases = [(f"{i}{j}-{n+1}", i+j) for i in left for j in right
                 for n in range(b["jointCounts"][i+j])]
    flow = {(e["source"], e.get("sourceHandle") or "volume_out"): e["target"]
            for e in graph["edges"] if e["relation"] == "flows_to"}
    demand = next(k for k, d in nodes.items() if d["family"] == "demand")
    paths = {}
    previous = 0
    for event in events:
        ordinal = event["ordinal"]
        if not previous < ordinal <= len(cases):
            raise invalid_draft()
        previous = ordinal
        expected, code = cases[ordinal-1]
        if code not in paths:
            cursor = demand
            path = set()
            while cursor in nodes and cursor not in path:
                path.add(cursor)
                port = "volume_out"
                if cursor in decisions:
                    route = code[decisions.index(cursor)]
                    if route == "u" and nodes[cursor]["missing"] == "hold":
                        break
                    port = "standard_out" if route == "s" else "exception_out"
                cursor = flow.get((cursor, port))
            paths[code] = path
        if event["caseId"] != expected or target not in paths[code]:
            raise ApiProblem(422, "plan_retry",
                             "Reconfirm the case, ordinal and step after changing the cohort or order.")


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

    def scope(self, tx, *, archived=False) -> str:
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
        version = json.loads(child["graph_json"])["schema_version"]
        engine = next(key for key,value in VERSION_BY_ENGINE.items() if value == version)
        runner = RUNNER_V7 if archived else replay.RUNNER_VERSION
        material = ["plan-policy/1", engine, runner, self.blueprint_id]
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


def require_current(tx, row, *, for_recheck=False):
    from . import replay

    engine = row["engine_version"]
    if engine not in PLAN_ENGINES:
        return
    pair = Pair(row["blueprint_id"],row["baseline_branch_id"],row["baseline_rev"],
                row["candidate_branch_id"],row["candidate_rev"])
    contract = json.loads(row["contract_json"] or "{}")
    verification = json.loads(row["verification_json"] or "{}")
    binding = verification.get("binding") or {}
    archived = for_recheck and engine == replay.PLAN_ENGINE and verification.get("runner") == RUNNER_V7
    if (pair.scope(tx, archived=archived) != contract.get("plan_scope_sha256")
            or binding.get("engine") != engine):
        raise stale()
    if archived:
        # A /7 receipt may only be compared against a new replay. Neither
        # its original runner nor its old scope can be reused to freeze /8.
        if (row["verification_status"] != "verified" or binding.get("runner") != RUNNER_V7
                or binding.get("candidate_schema") != 3 or binding.get("baseline_schema") not in (2, 3)
                or binding.get("result_sha256") != replay.digest(json.loads(row["output_json"]))
                or any(binding.get(f"{side}_sha256") != replay.digest(json.loads(row[f"{side}_snapshot_json"]))
                       for side in ("candidate","baseline"))
                or any(not re.fullmatch("[0-9a-f]{64}", str(binding.get(key, "")))
                       for key in ("wrapper_sha256","bundle_sha256"))):
            raise stale()
    else:
        require_build(verification)


def require_build(verification: dict):
    from . import replay

    binding = verification.get("binding") or {}
    try:
        current = replay.build_identity()
    except replay.ReplayProblem:
        raise ApiProblem(503, "replay_unavailable", "The pinned plan runner is unavailable.") from None
    if (binding.get("engine") not in PLAN_ENGINES or binding.get("runner") != replay.RUNNER_VERSION
            or current != (binding.get("wrapper_sha256"),binding.get("bundle_sha256"))):
        raise stale()
