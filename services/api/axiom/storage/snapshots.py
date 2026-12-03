"""The authoritative read: one sequence and one database snapshot.

A client's whole trust in replay rests on this module. The `seq` in a Snapshot
must name exactly the state the Snapshot contains, so replaying events after
that seq can never double-apply a commit or miss one. Rows carry their commit
sequence, but placement and tombstones live on `object_heads`, which holds only
the current head. Read under READ COMMITTED, a snapshot can pair a previous
`head_seq` with a later placement or tombstone. A repeatable-read transaction
is therefore the mechanism that makes the promise true, not an optimisation.

`build_snapshot` is also used directly by the M3.1 acceptance test to cut a
snapshot at a named sequence and compare it with a replay window.
"""

from __future__ import annotations

from typing import Any
from uuid import UUID

from psycopg import Connection

from .projection import branch_state, run_row

SNAPSHOT_ISOLATION = "SET TRANSACTION ISOLATION LEVEL REPEATABLE READ"


def _has_runs_table(conn: Connection) -> bool:
    return conn.execute("SELECT to_regclass('public.runs') AS t").fetchone()["t"] is not None


def head_seq(conn: Connection, notebook_id: UUID) -> int:
    row = conn.execute(
        "SELECT head_seq FROM notebooks WHERE notebook_id = %s", (notebook_id,)
    ).fetchone()
    return int(row["head_seq"])


def build_snapshot(conn: Connection, notebook_id: UUID,
                   at_seq: int | None = None) -> dict[str, Any]:
    """Project the notebook as of `at_seq` (default: the current head).

    Callers serve this inside a repeatable-read transaction. The per-row filters
    are the second line of defence: a branch, an object version or a placement
    row committed after the chosen sequence is excluded even if the reader's
    isolation is weaker than it should be.

    Every fact this returns is filtered by a sequence, placement included. That
    is the part that used to be false: content came from `object_versions` under
    `committed_seq <= at`, but containment, outline order and the tombstone flag
    were read from `object_heads`, which holds only the present. A cut at an
    earlier sequence therefore reported a node's *current* parent and sorted the
    branch by its *current* position. Placement is now versioned in
    `object_placements` and read under the same predicate, so `at_seq` is an
    oracle for the whole row rather than for its text alone.
    """
    seq = head_seq(conn, notebook_id) if at_seq is None else int(at_seq)
    branches = conn.execute(
        """SELECT branch_id FROM branches
           WHERE notebook_id = %s AND created_seq <= %s
           ORDER BY created_seq, branch_id""",
        (notebook_id, seq),
    ).fetchall()
    states = [branch_state(conn, notebook_id, b["branch_id"], seq) for b in branches]
    # A run becomes part of the notebook at the sequence it was first emitted
    # at; `created_seq` is written in the same transaction as that event. Using
    # the column (not the event row) keeps a snapshot correct after retention has
    # pruned the event that admitted the run.
    runs = conn.execute(
        """SELECT r.* FROM runs r
           WHERE r.notebook_id = %s
             AND (r.created_seq IS NULL OR r.created_seq <= %s)
           ORDER BY r.created_at, r.run_id""",
        (notebook_id, seq),
    ).fetchall() if _has_runs_table(conn) else []
    return {
        "schema_version": 1,
        "notebook_id": str(notebook_id),
        "title": conn.execute(
            "SELECT title FROM notebooks WHERE notebook_id = %s", (notebook_id,)
        ).fetchone()["title"],
        "seq": seq,
        "branches": states,
        "runs": [run_row(r) for r in runs],
    }


def layout_key(row: dict[str, Any]) -> str:
    return f"{row['node_id']}|{row['view_id']}|{row['device_id']}"


def normalize_snapshot(snapshot: dict[str, Any]) -> dict[str, Any]:
    """Canonical, order-independent graph used as the replay equality oracle.

    Two representations are equal when their normalized forms are equal: a
    client model built by applying events and a fresh snapshot of the same
    sequence. Map order is irrelevant (dicts compare by content), array order is
    irrelevant (keyed by id), and a missing `parent_id` equals an explicit null
    so the projection's "omit when root" rule cannot masquerade as a difference.
    """
    branches: dict[str, Any] = {}
    for state in snapshot["branches"]:
        header = state["branch"]
        branches[header["branch_id"]] = {
            "branch": {
                "branch_id": header["branch_id"],
                "name": header["name"],
                "parent_branch_id": header.get("parent_branch_id"),
                "base_seq": header.get("base_seq"),
            },
            "nodes": {
                node["node_id"]: {
                    "node_id": node["node_id"],
                    "revision": node["revision"],
                    "node_type": node["node_type"],
                    "title": node["title"],
                    "body": node.get("body", ""),
                    "epistemic_status": node["epistemic_status"],
                    "citations": sorted(
                        (
                            {
                                "source_version_id": c["source_version_id"],
                                "passage_id": c["passage_id"],
                                "stance": c["stance"],
                            }
                            for c in node.get("citations", [])
                        ),
                        key=lambda c: (c["source_version_id"], c["passage_id"], c["stance"]),
                    ),
                    "parent_id": node.get("parent_id"),
                    "outline_order": node.get("outline_order"),
                }
                for node in state["nodes"]
            },
            "edges": {
                edge["edge_id"]: {
                    "edge_id": edge["edge_id"],
                    "revision": edge["revision"],
                    "from_node_id": edge["from_node_id"],
                    "to_node_id": edge["to_node_id"],
                    "relation": edge["relation"],
                    "epistemic_status": edge["epistemic_status"],
                }
                for edge in state["edges"]
            },
            "proposals": {
                proposal["proposal_id"]: {
                    "proposal_id": proposal["proposal_id"],
                    "revision": proposal["revision"],
                    "node_id": proposal["node_id"],
                    "target_revision": proposal["target_revision"],
                    "patch": proposal.get("patch") or {},
                    "rationale": proposal["rationale"],
                    "status": proposal["status"],
                }
                for proposal in state["proposals"]
            },
            "layouts": {
                layout_key(row): {
                    "node_id": row["node_id"],
                    "view_id": row["view_id"],
                    "device_id": row["device_id"],
                    "revision": row["revision"],
                    "x": row["x"],
                    "y": row["y"],
                    "pinned": row["pinned"],
                }
                for row in state["layouts"]
            },
        }
    return {
        "notebook_id": snapshot["notebook_id"],
        "title": snapshot["title"],
        "seq": snapshot["seq"],
        "branches": branches,
        "runs": {
            run["run_id"]: {
                "run_id": run["run_id"],
                "branch_id": run["branch_id"],
                "revision": run["revision"],
                "state": run["state"],
                "input_seq": run["input_seq"],
                "objective": run["objective"],
                "selected_node_ids": sorted(run.get("selected_node_ids") or []),
                "stop_reason": run.get("stop_reason"),
                "resumed_from_run_id": run.get("resumed_from_run_id"),
            }
            for run in snapshot["runs"]
        },
    }
