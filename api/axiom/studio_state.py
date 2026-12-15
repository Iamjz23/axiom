"""Maintain confidence and original observations through normal graph writes."""

from __future__ import annotations

import hashlib
import json
from collections import Counter

from .errors import ApiProblem
from .graph import GraphIn

PRACTICE_VERSION = "ap-practice/1"


def fingerprint(family: str, value) -> str:
    encoded = json.dumps([family, value], ensure_ascii=False, sort_keys=True, separators=(",", ":"))
    return hashlib.sha256(encoded.encode("utf-8")).hexdigest()


def stored_tag(value, kind: str) -> str:
    if value is None:
        return "unknown"
    return "observed" if kind == "quoted" else "assumed"


def read_state(connection, bp: str):
    return connection.execute(
        """SELECT b.id AS baseline_id, s.metadata_json, s.fingerprints_json,
                  json_extract(s.metadata_json,'$.practice') AS practice,
                  EXISTS (SELECT 1 FROM studio_ground_truth WHERE branch_id=b.id) AS locked
           FROM branches b LEFT JOIN studio_imports s ON s.blueprint_id=b.blueprint_id
           WHERE b.blueprint_id=? AND b.parent_id IS NULL""", (bp,),
    ).fetchone()


def current_metadata(state, graph: GraphIn):
    """Compare with the original at every read/save, including a supplied fork graph."""
    if not state["metadata_json"]:
        return None
    meta = json.loads(state["metadata_json"])
    originals = json.loads(state["fingerprints_json"])
    tags = meta["confidence"]
    by_id = {node.id: node.data for node in graph.nodes}
    for node_id, entries in list(tags.items()):
        if node_id not in by_id:
            del tags[node_id]
            continue
        data = by_id[node_id]
        values = data.model_dump(mode="json")
        for field, tag in list(entries.items()):
            value = values.get(field)
            if (field == "observedCases" and tag["kind"] == "missing" and value
                    and data.provenance.get(field) == "observed"):
                # Newly confirmed on this board, not a quote from the imported
                # packet. Never reinstate the obsolete missing tag or invent a citation.
                del entries[field]
                continue
            # An explicit assumption (including a synthesized work estimate)
            # cannot inherit an old quotation just because the numbers collide.
            if (originals[node_id][field] != fingerprint(data.family, value)
                    or (tag["kind"] == "quoted" and data.provenance.get(field) == "assumed")):
                tag = {"kind": "missing" if value is None else "base_rate", "modified": True}
                entries[field] = tag
            data.provenance[field] = stored_tag(value, tag["kind"])
    return meta


def check_confirmed_cohort(graph: GraphIn) -> None:
    """Never strand a malformed draft behind an immutable baseline lock."""
    demand = [n.data.requestedUnits for n in graph.nodes if n.data.family == "demand"]
    for node in graph.nodes:
        data = node.data
        if data.family != "decision" or not data.observedCases:
            continue
        cases = data.observedCases
        tag = data.provenance.get("observedCases")
        if tag != "observed" and (tag is not None or not any((c.source or "").strip() for c in cases)):
            continue
        keys = {c.id.strip() for c in cases}
        actual = Counter(c.route for c in cases)
        stated = (data.standardCases, data.exceptionCases, data.missingCases)
        if (data.order != "observed" or demand != [len(cases)] or "" in keys or len(keys) != len(cases)
                or (actual["unknown"] and not data.missing)
                or any(n is not None and n != actual[k]
                       for n, k in zip(stated, ("standard", "exception", "unknown")))):
            raise ApiProblem(
                422, "invalid_observations",
                "Check unique case IDs, arrival order, route counts, missing disposition and demand before confirming.",
            )


def prepare_graph_write(connection, bp: str, branch_id: str | None, graph: GraphIn) -> None:
    state = read_state(connection, bp)
    if state is None:
        raise ApiProblem(404, "not_found", "The baseline does not exist.")
    if state["practice"] == PRACTICE_VERSION and branch_id == state["baseline_id"]:
        raise ApiProblem(409, "practice_baseline_locked", "Keep the practice baseline intact. Edit a What-If layer.")
    if state["locked"] and branch_id == state["baseline_id"]:
        raise ApiProblem(409, "ground_truth_locked", "Keep Ground Truth intact. Fork a What-If layer to edit.")
    current_metadata(state, graph)
    if branch_id == state["baseline_id"]:
        check_confirmed_cohort(graph)
