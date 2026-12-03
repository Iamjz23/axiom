"""Seed a large notebook so the workspace can be profiled honestly.

The M1.6 profile needs a repeatable phone/laptop case with 100 seeded nodes and a
documented visible-node count. Rows inserted straight into the tables would prove
nothing about the workspace — the interesting cost is the command path, the
projection and the outline walk — so this drives `commit_command`, the same entry
point the API uses.

The shape is deliberately tree-like and shallow: a real investigation has a few
roots, chapters beneath them, and leaves that carry the bulk. That is what makes
"visible" different from "total", which is exactly what the profile must record.
"""

from __future__ import annotations

import uuid
from typing import Any
from uuid import UUID, uuid5

from ..config import Settings
from ..domain import commands as C
from ..storage.access import ensure_user
from ..storage.db import Database
from ..storage.writer import commit_command, create_notebook

SCALE_NAMESPACE = UUID("c1c2c3d4-5e6f-4a7b-8c9d-0e1f2a3b4c5d")


def seed_notebook_id(handle: str, nodes: int) -> UUID:
    return uuid5(SCALE_NAMESPACE, f"scale:{handle}:{nodes}")


# Root titles are the first thing a reader sees, so they read like an investigation
# rather than "Node 1".
ROOTS = [
    "Intake",
    "Evidence",
    "Analysis",
    "Decisions",
    "Open questions",
]
SECTIONS = ["Scope", "Constraints", "Owners", "Timeline", "Findings", "Risks"]


def build_plan(nodes: int) -> list[dict[str, Any]]:
    """Deterministic plan: roots, then sections, then leaves, up to `nodes`."""
    plan: list[dict[str, Any]] = []
    for index, title in enumerate(ROOTS):
        plan.append({"key": f"root-{index}", "title": title, "parent": None,
                     "type": "assumption"})
    if nodes <= len(plan):
        return plan[:nodes]

    # Roots first, then sections spread across those roots, so the tree has the
    # shape a real investigation has: a few chapters, each with leaves beneath.
    root_keys = [entry["key"] for entry in plan]
    section_index = 0
    while len(plan) < nodes and section_index < len(SECTIONS) * 4:
        parent_key = root_keys[section_index % len(root_keys)]
        title = SECTIONS[section_index % len(SECTIONS)]
        plan.append({
            "key": f"section-{section_index}",
            "title": f"{title} {section_index // len(SECTIONS) + 1}",
            "parent": parent_key,
            "type": "concept",
        })
        section_index += 1
    if nodes <= len(plan):
        return plan[:nodes]

    leaf_index = 0
    section_keys = [entry["key"] for entry in plan if entry["type"] == "concept"]
    while len(plan) < nodes:
        # Spread leaves across sections so the tree is wide, not one long chain: a
        # single chain would give a misleadingly small visible-node count.
        parent_key = section_keys[leaf_index % len(section_keys)] if section_keys else root_keys[0]
        plan.append({
            "key": f"leaf-{leaf_index}",
            "title": f"Observation {leaf_index + 1}",
            "parent": parent_key,
            "type": "note",
        })
        leaf_index += 1
    return plan


def seed_scale_notebook(settings: Settings, *, handle: str, nodes: int = 100) -> dict[str, Any]:
    if nodes < 1:
        raise ValueError("nodes must be at least 1")

    plan = build_plan(nodes)
    notebook_id = seed_notebook_id(handle, nodes)
    db = Database(settings.database_url).open()
    try:
        with db.transaction() as conn:
            principal = ensure_user(conn, handle)
            user_id = principal.user_id
            existing = conn.execute(
                "SELECT 1 FROM notebooks WHERE notebook_id = %s", (notebook_id,)
            ).fetchone()
            if existing is None:
                create_notebook(
                    conn,
                    notebook_id=notebook_id,
                    owner_id=user_id,
                    title=f"Scale profile ({nodes} objects)",
                )
            branch = conn.execute(
                "SELECT branch_id FROM branches WHERE notebook_id = %s "
                "ORDER BY created_at LIMIT 1",
                (notebook_id,),
            ).fetchone()
            if branch is None:
                raise RuntimeError("notebook has no branch")
            branch_id = branch["branch_id"]

            # Count the ids this seeder would create, not every live node: a notebook
            # the user has added objects to must not report "reused" while seeded
            # nodes are still missing.
            seeded_ids = [uuid5(SCALE_NAMESPACE, f"{notebook_id}:{e['key']}") for e in plan]
            already = conn.execute(
                "SELECT count(*) AS n FROM object_heads WHERE notebook_id = %s AND branch_id = %s "
                "AND object_kind = 'node' AND tombstoned = false AND object_id = ANY(%s)",
                (notebook_id, branch_id, seeded_ids),
            ).fetchone()["n"]
            if already >= len(seeded_ids):
                return {
                    "ok": True,
                    "notebook_id": str(notebook_id),
                    "branch_id": str(branch_id),
                    "nodes": already,
                    "created": 0,
                    "reused": True,
                }

            key_to_id: dict[str, UUID] = {}
            created = 0
            # One command per node keeps each batch small and realistic; a single
            # 100-operation envelope would not exercise what the UI actually sends.
            for entry in plan:
                if len(key_to_id) >= nodes:
                    break
                node_id = uuid5(SCALE_NAMESPACE, f"{notebook_id}:{entry['key']}")
                # Resumable: a run that died partway must not restart from plan index 0
                # and hit "node already exists", which rolled back the whole transaction
                # and made the documented re-run advice impossible to follow.
                already_there = conn.execute(
                    "SELECT 1 FROM object_heads WHERE notebook_id = %s AND branch_id = %s "
                    "AND object_id = %s",
                    (notebook_id, branch_id, node_id),
                ).fetchone()
                if already_there is not None:
                    key_to_id[entry["key"]] = node_id
                    continue
                parent_id = key_to_id.get(entry["parent"]) if entry["parent"] else None
                # create_node has no parent field: containment belongs to the
                # outline, so nesting is a second move_outline operation in the
                # same atomic batch, exactly as the UI does it.
                operations: list[Any] = [
                    C.CreateNode(
                        kind="create_node",
                        node_id=str(node_id),
                        title=entry["title"],
                        body=f"Seeded object for the {nodes}-node profile.",
                        node_type=entry["type"],
                        epistemic_status="assumption",
                    )
                ]
                if parent_id is not None:
                    operations.append(
                        C.MoveOutline(
                            kind="move_outline",
                            node_id=str(node_id),
                            expected_revision=1,
                            parent_id=str(parent_id),
                            before_node_id=None,
                        )
                    )
                envelope = C.CommandEnvelope(
                    schema_version=1,
                    command_id=str(uuid.uuid4()),
                    branch_id=str(branch_id),
                    operations=operations,
                )
                commit_command(
                    conn,
                    notebook_id=notebook_id,
                    principal_id=user_id,
                    actor_kind="owner",
                    envelope=envelope,
                )
                key_to_id[entry["key"]] = node_id
                created += 1

            return {
                "ok": True,
                "notebook_id": str(notebook_id),
                "branch_id": str(branch_id),
                "nodes": len(key_to_id),
                "created": created,
                "reused": False,
                "roots": sum(1 for e in plan if e["parent"] is None),
            }
    finally:
        db.close()
