"""Maintain confidence and original observations through normal graph writes."""

from __future__ import annotations

import hashlib
import json

from .errors import ApiProblem
from .graph import GraphIn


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
        for field, tag in entries.items():
            value = values.get(field)
            if originals[node_id][field] != fingerprint(data.family, value):
                tag = {"kind": "missing" if value is None else "base_rate", "modified": True}
                entries[field] = tag
            data.provenance[field] = stored_tag(value, tag["kind"])
    return meta


def prepare_graph_write(connection, bp: str, branch_id: str | None, graph: GraphIn) -> None:
    state = read_state(connection, bp)
    if state is None:
        raise ApiProblem(404, "not_found", "The baseline does not exist.")
    if state["locked"] and branch_id == state["baseline_id"]:
        raise ApiProblem(409, "ground_truth_locked", "Keep Ground Truth intact. Fork a What-If layer to edit.")
    current_metadata(state, graph)
