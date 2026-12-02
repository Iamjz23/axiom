"""Branches: fork at a committed sequence, accept/reject proposals, undo.

Forking is the product's core reversible move: a new branch pins a historical
projection with the same logical object IDs, so a comparison is between two
readings of one investigation rather than two unrelated notebooks.
"""

from __future__ import annotations

from typing import Any
from uuid import UUID

from psycopg import Connection

from ..domain.errors import not_found
from ..storage.projection import branch_state


def fork_branch(conn: Connection, *, notebook_id: UUID, branch_id: UUID,
                new_branch_id: UUID, name: str, base_seq: int,
                actor_id: UUID, command_id: UUID, run_id: UUID | None = None) -> dict:
    """Fork appears on the wire as a command so it is ordered and replayable."""
    from ..domain import commands as C
    from ..storage.writer import commit_command

    envelope = C.parse_envelope({
        "schema_version": 1,
        "command_id": str(command_id),
        "branch_id": str(branch_id),
        "operations": [{"kind": "fork_branch", "new_branch_id": str(new_branch_id),
                        "name": name, "base_seq": base_seq}],
    })
    return commit_command(conn, notebook_id=notebook_id, principal_id=actor_id,
                          actor_kind="owner", envelope=envelope, run_id=run_id)


def list_branches(conn: Connection, *, notebook_id: UUID) -> list[dict[str, Any]]:
    rows = conn.execute(
        """SELECT b.branch_id, b.name, b.parent_branch_id, b.fork_seq, b.created_seq,
                  (SELECT head_seq FROM notebooks WHERE notebook_id = b.notebook_id) AS head_seq
           FROM branches b WHERE b.notebook_id = %s
           ORDER BY b.created_seq, b.branch_id""",
        (notebook_id,),
    ).fetchall()
    return [{
        "branch_id": str(r["branch_id"]),
        "name": r["name"],
        "parent_branch_id": str(r["parent_branch_id"]) if r["parent_branch_id"] else None,
        "base_seq": r["fork_seq"],
        "created_seq": int(r["created_seq"]),
    } for r in rows]


def compare_branches(conn: Connection, *, notebook_id: UUID, left: UUID,
                     right: UUID) -> dict[str, Any]:
    """A semantic diff between two branches, by logical object ID."""
    def load(branch_id: UUID) -> dict[str, Any]:
        row = conn.execute(
            "SELECT fork_seq FROM branches WHERE notebook_id = %s AND branch_id = %s",
            (notebook_id, branch_id),
        ).fetchone()
        if row is None:
            raise not_found()
        at = conn.execute("SELECT head_seq FROM notebooks WHERE notebook_id = %s",
                          (notebook_id,)).fetchone()["head_seq"]
        return branch_state(conn, notebook_id, branch_id, int(at))

    left_state, right_state = load(left), load(right)
    left_nodes = {n["node_id"]: n for n in left_state["nodes"]}
    right_nodes = {n["node_id"]: n for n in right_state["nodes"]}
    only_left = sorted(set(left_nodes) - set(right_nodes))
    only_right = sorted(set(right_nodes) - set(left_nodes))
    changed = []
    for node_id in sorted(set(left_nodes) & set(right_nodes)):
        if left_nodes[node_id]["revision"] != right_nodes[node_id]["revision"]:
            changed.append({
                "node_id": node_id,
                "left_revision": left_nodes[node_id]["revision"],
                "right_revision": right_nodes[node_id]["revision"],
                "left_title": left_nodes[node_id]["title"],
                "right_title": right_nodes[node_id]["title"],
                "left_body": left_nodes[node_id]["body"],
                "right_body": right_nodes[node_id]["body"],
            })
    left_edges = {e["edge_id"] for e in left_state["edges"]}
    right_edges = {e["edge_id"] for e in right_state["edges"]}
    return {
        "left": left_state["branch"], "right": right_state["branch"],
        "only_left": [left_nodes[n]["title"] for n in only_left],
        "only_right": [right_nodes[n]["title"] for n in only_right],
        "changed": changed,
        "edges_only_left": sorted(left_edges - right_edges),
        "edges_only_right": sorted(right_edges - left_edges),
        "identical": not only_left and not only_right and not changed
                     and left_edges == right_edges,
    }
