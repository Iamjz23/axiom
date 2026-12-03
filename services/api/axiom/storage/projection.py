"""Projection helpers: turn stored version rows into wire objects.

A node's live projection at sequence S is the highest revision committed at or
before S, paired with its placement (containment, outline order, tombstone) as
of S. The same function serves current snapshots, historical forks and event
changes.

Content and placement are versioned separately and for different reasons. A
revision in `object_versions` is content: it carries a revision number a client
guards its next edit with. Placement moves without a content change (a sibling
can be renumbered by someone else's drag, a tombstone can be undone), so
`object_placements` records every placement write with the sequence that made it
and no revision number. Presence is read from the newest placement row at or
before the cut — never from the head's current flag, which describes only today.
"""

from __future__ import annotations

from typing import Any
from uuid import UUID

from psycopg import Connection


def _iso(value: Any) -> str:
    return value.isoformat().replace("+00:00", "Z") if value is not None else ""


def node_row(row: dict[str, Any]) -> dict[str, Any]:
    data = row["data"]
    citations = data.get("citations") or []
    return {
        "node_id": str(row["object_id"]),
        "revision": row["revision"],
        "node_type": data["node_type"],
        "title": data["title"],
        "body": data.get("body", ""),
        "epistemic_status": row["epistemic_status"],
        "citations": [
            {"source_version_id": c["source_version_id"], "passage_id": c["passage_id"],
             "stance": c["stance"]}
            for c in citations
        ],
        "actor_kind": row["actor_kind"],
        "actor_id": str(row["actor_id"]),
        "recorded_at": _iso(row["recorded_at"]),
        **({"parent_id": str(row["parent_id"])} if row.get("parent_id") else {}),
        **({"outline_order": row["outline_order"]}
           if row.get("outline_order") is not None else {}),
    }


def edge_row(row: dict[str, Any]) -> dict[str, Any]:
    data = row["data"]
    return {
        "edge_id": str(row["object_id"]),
        "revision": row["revision"],
        "from_node_id": data["from_node_id"],
        "to_node_id": data["to_node_id"],
        "relation": data["relation"],
        "epistemic_status": row["epistemic_status"],
        "citations": [
            {"source_version_id": c["source_version_id"], "passage_id": c["passage_id"],
             "stance": c["stance"]}
            for c in (data.get("citations") or [])
        ],
        "actor_kind": row["actor_kind"],
        "actor_id": str(row["actor_id"]),
        "recorded_at": _iso(row["recorded_at"]),
    }


def proposal_row(row: dict[str, Any]) -> dict[str, Any]:
    data = row["data"]
    patch = data.get("patch") or {}
    return {
        "proposal_id": str(row["object_id"]),
        "revision": row["revision"],
        "node_id": data["node_id"],
        "target_revision": data["target_revision"],
        "patch": {k: v for k, v in patch.items() if k in
                  {"title", "body", "epistemic_status", "citations"}},
        "rationale": data["rationale"],
        "status": data["status"],
        "actor_kind": row["actor_kind"],
        "actor_id": str(row["actor_id"]),
        "recorded_at": _iso(row["recorded_at"]),
    }


def layout_row(row: dict[str, Any]) -> dict[str, Any]:
    return {
        "view_id": str(row["view_id"]),
        "device_id": str(row["device_id"]),
        "node_id": str(row["node_id"]),
        "revision": row["revision"],
        "x": row["x"],
        "y": row["y"],
        "pinned": row["pinned"],
    }


LIVE_AT = """
SELECT DISTINCT ON (v.object_id)
       v.notebook_id, v.branch_id, v.object_id, v.object_kind, v.revision,
       v.data, v.epistemic_status, v.actor_id, v.actor_kind, v.recorded_at,
       p.parent_id, p.outline_order, p.tombstoned
FROM object_versions v
JOIN (
    SELECT DISTINCT ON (object_id)
           notebook_id, branch_id, object_id, parent_id, outline_order, tombstoned
    FROM object_placements
    WHERE notebook_id = %(notebook)s AND branch_id = %(branch)s
      AND placement_seq <= %(at)s
    ORDER BY object_id, placement_seq DESC
) p
  ON p.notebook_id = v.notebook_id AND p.branch_id = v.branch_id
 AND p.object_id = v.object_id
WHERE v.notebook_id = %(notebook)s AND v.branch_id = %(branch)s
  AND v.committed_seq <= %(at)s
  -- Presence and placement come from the placement history, not the head: a
  -- tombstone written after the cut must not hide the object from it, and an
  -- undo of that tombstone must not resurrect the object before the cut.
  AND p.tombstoned = false
ORDER BY v.object_id, v.revision DESC
"""


def live_objects(conn: Connection, notebook_id: UUID, branch_id: UUID,
                 at_seq: int | None = None) -> list[dict[str, Any]]:
    at = at_seq if at_seq is not None else 2**62
    return conn.execute(LIVE_AT, {"notebook": notebook_id, "branch": branch_id,
                                  "at": at}).fetchall()


def branch_state(conn: Connection, notebook_id: UUID, branch_id: UUID, at_seq: int) -> dict:
    branch = conn.execute(
        "SELECT branch_id, name, parent_branch_id, fork_seq FROM branches "
        "WHERE notebook_id = %s AND branch_id = %s",
        (notebook_id, branch_id),
    ).fetchone()
    rows = live_objects(conn, notebook_id, branch_id, at_seq)
    nodes = [node_row(r) for r in rows if r["object_kind"] == "node"]
    nodes.sort(key=lambda n: (n.get("outline_order", 10**9), n["node_id"]))
    edges = [edge_row(r) for r in rows if r["object_kind"] == "edge"]
    edges.sort(key=lambda e: e["edge_id"])
    proposals = [proposal_row(r) for r in rows if r["object_kind"] == "proposal"]
    proposals.sort(key=lambda p: p["proposal_id"])
    layouts = [
        layout_row(r) for r in conn.execute(
            """SELECT * FROM layouts
               WHERE notebook_id = %s AND branch_id = %s AND updated_seq <= %s
               ORDER BY node_id, view_id, device_id""",
            (notebook_id, branch_id, at_seq),
        ).fetchall()
    ]
    return {
        "branch": {
            "branch_id": str(branch["branch_id"]),
            "name": branch["name"],
            "parent_branch_id": str(branch["parent_branch_id"]) if branch["parent_branch_id"] else None,
            "base_seq": branch["fork_seq"],
        },
        "nodes": nodes,
        "edges": edges,
        "proposals": proposals,
        "layouts": layouts,
    }


def run_row(row: dict[str, Any]) -> dict[str, Any]:
    return {
        "run_id": str(row["run_id"]),
        "branch_id": str(row["branch_id"]),
        "revision": row["revision"],
        "state": row["state"],
        "input_seq": row["input_seq"],
        "objective": row["objective"],
        "selected_node_ids": [str(x) for x in (row["selected_node_ids"] or [])],
        "budget": row["budget"],
        "stop_reason": row["stop_reason"],
        "updated_at": _iso(row["updated_at"]),
        "resumed_from_run_id": str(row["parent_run_id"]) if row.get("parent_run_id") else None,
    }
