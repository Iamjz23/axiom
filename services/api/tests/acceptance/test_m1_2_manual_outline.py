"""M1.2 — edit the manual outline and relationships.

A human must be able to create, rename, group and connect objects without a model
run, and those writes must be revisions with an author, not a privileged path.
The UI drives these commands; this pins the behaviour it depends on.

The containment rule matters most: a cycle in containment is refused with an
explanation and the outline is left intact, because otherwise a reorder could
make the tree unrenderable.
"""

from __future__ import annotations

from uuid import uuid4

import pytest
from conftest import node

# The API answers an operation it cannot apply with 422 and a named code; 400 is
# reserved for a malformed request body.
UNPROCESSABLE = 422


def _ids(notebook: dict) -> tuple[str, str]:
    return notebook["notebook_id"], notebook["branch_id"]


def _by_title(branch: dict) -> dict[str, dict]:
    return {n["title"]: n for n in branch["nodes"]}


def _one(branch: dict, node_id: str) -> dict:
    return next(n for n in branch["nodes"] if n["node_id"] == node_id)


def test_a_human_can_add_rename_group_and_connect(owner):
    created = owner.create_notebook("Manual editing")
    notebook_id, branch_id = _ids(created)

    # Three intake steps, each a plain human note.
    steps = [node(str(uuid4()), title) for title in
             ("Collect the packet", "Check completeness", "Approve the fee")]
    status, receipt = owner.command(notebook_id, branch_id, steps)
    assert status in (200, 201), receipt

    snapshot = owner.snapshot(notebook_id)
    branch = snapshot["branches"][0]
    nodes = branch["nodes"]
    assert len(nodes) == 3
    # Human authorship is recorded, not implied.
    assert all(n["actor_kind"] == "owner" for n in nodes)
    assert all(n["epistemic_status"] == "unknown" for n in nodes)

    by_title = _by_title(branch)

    # Rename one, guarded by the revision we read.
    step = by_title["Check completeness"]
    status, receipt = owner.command(notebook_id, branch_id, [{
        "kind": "edit_node", "node_id": step["node_id"],
        "expected_revision": step["revision"],
        "patch": {"title": "Check the packet is complete", "body": "By the reviewer, before cutoff."},
    }])
    assert status in (200, 201), receipt

    after = owner.snapshot(notebook_id)["branches"][0]
    renamed = _one(after, step["node_id"])
    assert renamed["title"] == "Check the packet is complete"
    assert renamed["revision"] == step["revision"] + 1
    assert renamed["actor_kind"] == "owner"

    # Nesting goes through move_outline: the outline owns containment, and only
    # that path can prove the tree stays acyclic. The revision must be the one
    # after the rename — a move against the old revision is refused as stale.
    status, receipt = owner.command(notebook_id, branch_id, [{
        "kind": "move_outline",
        "node_id": renamed["node_id"],
        "expected_revision": renamed["revision"],
        "parent_id": by_title["Collect the packet"]["node_id"],
        "before_node_id": None,
    }])
    assert status in (200, 201), receipt

    # And a dependency, which is a different relation on the same pair.
    status, receipt = owner.command(notebook_id, branch_id, [{
        "kind": "connect_nodes", "edge_id": str(uuid4()),
        "from_node_id": by_title["Approve the fee"]["node_id"],
        "to_node_id": by_title["Check completeness"]["node_id"],
        "relation": "depends_on", "epistemic_status": "unknown",
    }])
    assert status in (200, 201), receipt

    final = owner.snapshot(notebook_id)["branches"][0]
    # Containment produced a tree relationship, not a typed edge.
    assert [e["relation"] for e in final["edges"]] == ["depends_on"]
    child = _one(final, renamed["node_id"])
    assert child.get("parent_id") == by_title["Collect the packet"]["node_id"]
    depends = final["edges"][0]
    assert depends["from_node_id"] == by_title["Approve the fee"]["node_id"]
    assert depends["to_node_id"] == renamed["node_id"]


def test_containment_cannot_be_created_as_a_typed_edge(owner):
    """Two ways to say "is inside" would let the tree and the edges disagree."""
    created = owner.create_notebook("Containment ownership")
    notebook_id, branch_id = _ids(created)
    a, b = str(uuid4()), str(uuid4())
    owner.command(notebook_id, branch_id, [node(a, "Parent"), node(b, "Child")])

    status, body = owner.command(notebook_id, branch_id, [{
        "kind": "connect_nodes", "edge_id": str(uuid4()),
        "from_node_id": a, "to_node_id": b, "relation": "contains",
        "epistemic_status": "unknown",
    }])
    assert status == UNPROCESSABLE, body
    assert body.get("code") == "invalid_operation"
    # The refusal names the supported path instead of leaving the client guessing.
    assert "move_outline" in body.get("message", ""), body


def test_a_containment_cycle_is_refused_and_the_outline_survives(owner):
    created = owner.create_notebook("Cycle guard")
    notebook_id, branch_id = _ids(created)

    a, b = str(uuid4()), str(uuid4())
    owner.command(notebook_id, branch_id, [node(a, "Parent"), node(b, "Child")])
    # Parent contains Child through the outline.
    status, _ = owner.command(notebook_id, branch_id, [{
        "kind": "move_outline", "node_id": b, "expected_revision": 1,
        "parent_id": a, "before_node_id": None,
    }])
    assert status in (200, 201)

    before = owner.snapshot(notebook_id)
    seq_before = before["seq"]

    # Reparenting the parent under its own child would make the tree unrenderable.
    status, body = owner.command(notebook_id, branch_id, [{
        "kind": "move_outline", "node_id": a, "expected_revision": 1,
        "parent_id": b, "before_node_id": None,
    }])
    assert status == UNPROCESSABLE, body
    assert body.get("code") == "invalid_operation", body
    # The refusal explains itself in the reader's terms rather than just failing.
    assert "subtree" in body.get("message", "").lower(), body

    after = owner.snapshot(notebook_id)
    assert after["seq"] == seq_before
    # Nothing moved: the parent is still a root, and both objects remain readable.
    # A root node omits parent_id entirely rather than sending null.
    assert _one(after["branches"][0], a).get("parent_id") is None
    assert _one(after["branches"][0], b).get("parent_id") == a


def test_an_edit_against_a_stale_revision_is_refused(owner):
    """Two devices editing one object must not silently overwrite each other."""
    created = owner.create_notebook("Stale edit")
    notebook_id, branch_id = _ids(created)
    nid = str(uuid4())
    owner.command(notebook_id, branch_id, [node(nid, "Shared note")])
    read = _one(owner.snapshot(notebook_id)["branches"][0], nid)

    # Device one saves.
    status, _ = owner.command(notebook_id, branch_id, [{
        "kind": "edit_node", "node_id": nid, "expected_revision": read["revision"],
        "patch": {"body": "First writer"},
    }])
    assert status in (200, 201)

    # Device two still holds the old revision.
    status, body = owner.command(notebook_id, branch_id, [{
        "kind": "edit_node", "node_id": nid, "expected_revision": read["revision"],
        "patch": {"body": "Second writer from before"},
    }])
    assert status == 409, body
    assert body.get("code") == "revision_conflict", body
    # The conflict response names the current revision so the client can recover.
    assert body.get("current_revision") == read["revision"] + 1

    # The first writer's text survived; the stale write did not land.
    final = _one(owner.snapshot(notebook_id)["branches"][0], nid)
    assert final["body"] == "First writer"
    assert final["revision"] == read["revision"] + 1


def test_a_bad_operation_in_a_batch_writes_nothing(owner):
    """A half-valid batch would leave the outline in a state no view can render."""
    created = owner.create_notebook("Atomic batch")
    notebook_id, branch_id = _ids(created)
    before = owner.snapshot(notebook_id)

    status, body = owner.command(notebook_id, branch_id, [
        node(str(uuid4()), "Valid first"),
        {"kind": "connect_nodes", "edge_id": str(uuid4()),
         "from_node_id": str(uuid4()), "to_node_id": str(uuid4()),
         "relation": "contains", "epistemic_status": "unknown"},
    ])
    assert status == UNPROCESSABLE, body
    assert body.get("code") == "invalid_operation"

    after = owner.snapshot(notebook_id)
    assert after["seq"] == before["seq"]
    assert after["branches"][0]["nodes"] == []
