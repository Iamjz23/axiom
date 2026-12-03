"""M1.5 — history binding and undo scope.

Undo takes a `target_command_id`, so the history surface must expose the command
that produced each revision or the button cannot be built. This pins that binding
and the writer's inversion rules the UI is allowed to rely on.

Written before the change: `/history` emits no `command_id` at this commit, so the
first test must fail until the projection carries it.
"""

from __future__ import annotations

from uuid import uuid4

from conftest import node


def _ids(nb: dict) -> tuple[str, str]:
    return nb["notebook_id"], nb["branch_id"]


def _history(actor, notebook_id: str, node_id: str) -> list[dict]:
    response = actor.client.get(
        f"/v1/notebooks/{notebook_id}/history", params={"node": node_id}
    )
    assert response.status_code == 200, response.text
    return response.json()["items"]


def test_history_exposes_the_command_that_made_each_revision(owner):
    created = owner.create_notebook("History binding")
    notebook_id, branch_id = _ids(created)
    nid = str(uuid4())
    owner.command(notebook_id, branch_id, [node(nid, "Original")])

    first = _history(owner, notebook_id, nid)
    assert first, "a created object must appear in history"
    # Without this field the undo action cannot be constructed at all.
    for item in first:
        assert item.get("command_id"), item

    # A second revision came from a different command.
    status, _ = owner.command(notebook_id, branch_id, [{
        "kind": "edit_node", "node_id": nid, "expected_revision": 1,
        "patch": {"body": "Second"},
    }])
    assert status in (200, 201)

    after = _history(owner, notebook_id, nid)
    commands = {item["command_id"] for item in after}
    assert len(commands) == len(after) >= 2, after


def test_undo_of_an_edit_restores_text_as_a_new_revision(owner):
    """Undo is a compensating command, never a rewind."""
    created = owner.create_notebook("Undo edit")
    notebook_id, branch_id = _ids(created)
    nid = str(uuid4())
    owner.command(notebook_id, branch_id, [node(nid, "Note", body="before")])

    edit_command = str(uuid4())
    status, _ = owner.command(notebook_id, branch_id, [{
        "kind": "edit_node", "node_id": nid, "expected_revision": 1,
        "patch": {"body": "after"},
    }], command_id=edit_command)
    assert status in (200, 201)

    status, receipt = owner.command(notebook_id, branch_id, [{
        "kind": "undo_command", "target_command_id": edit_command,
    }])
    assert status in (200, 201), receipt

    current = next(n for n in owner.snapshot(notebook_id)["branches"][0]["nodes"]
                   if n["node_id"] == nid)
    # Text is back, and the revision moved forward rather than rewinding.
    assert current["body"] == "before"
    assert current["revision"] == 3

    # History keeps all three, so the undo itself is inspectable.
    history = _history(owner, notebook_id, nid)
    reasons = [h["reason"] for h in history]
    assert "undo_restore" in reasons, reasons


def test_undo_is_refused_after_a_later_edit(owner):
    """Silently reverting someone else's later work would be data loss."""
    created = owner.create_notebook("Undo refused")
    notebook_id, branch_id = _ids(created)
    nid = str(uuid4())
    owner.command(notebook_id, branch_id, [node(nid, "Note", body="v1")])

    first_command = str(uuid4())
    owner.command(notebook_id, branch_id, [{
        "kind": "edit_node", "node_id": nid, "expected_revision": 1,
        "patch": {"body": "v2"},
    }], command_id=first_command)
    # A later edit by the same person moves the object past the command.
    owner.command(notebook_id, branch_id, [{
        "kind": "edit_node", "node_id": nid, "expected_revision": 2,
        "patch": {"body": "v3"},
    }])

    status, body = owner.command(notebook_id, branch_id, [{
        "kind": "undo_command", "target_command_id": first_command,
    }])
    assert status == 409, body
    assert body.get("code") == "undo_conflict"
    # The message tells the person what to do instead.
    assert "fork" in body.get("message", "").lower(), body

    current = next(n for n in owner.snapshot(notebook_id)["branches"][0]["nodes"]
                   if n["node_id"] == nid)
    assert current["body"] == "v3"


def test_a_second_undo_of_the_same_command_is_refused(owner):
    created = owner.create_notebook("Undo twice")
    notebook_id, branch_id = _ids(created)
    nid = str(uuid4())
    owner.command(notebook_id, branch_id, [node(nid, "Note", body="start")])

    target = str(uuid4())
    owner.command(notebook_id, branch_id, [{
        "kind": "edit_node", "node_id": nid, "expected_revision": 1,
        "patch": {"body": "changed"},
    }], command_id=target)

    first, _ = owner.command(notebook_id, branch_id,
                             [{"kind": "undo_command", "target_command_id": target}])
    assert first in (200, 201)

    second, body = owner.command(notebook_id, branch_id,
                                 [{"kind": "undo_command", "target_command_id": target}])
    assert second == 409, body
    assert body.get("code") == "undo_conflict"


def test_undo_cannot_reach_another_accounts_command(owner, other):
    created = owner.create_notebook("Undo scoping")
    notebook_id, branch_id = _ids(created)
    nid = str(uuid4())
    owner.command(notebook_id, branch_id, [node(nid, "Note")])

    target = str(uuid4())
    owner.command(notebook_id, branch_id, [{
        "kind": "edit_node", "node_id": nid, "expected_revision": 1,
        "patch": {"body": "mine"},
    }], command_id=target)

    # A different account cannot even see the notebook, so the undo is a 404 and
    # never a hint that the command exists.
    response = other.client.post(
        f"/v1/notebooks/{notebook_id}/commands",
        json={"schema_version": 1, "command_id": str(uuid4()), "branch_id": branch_id,
              "operations": [{"kind": "undo_command", "target_command_id": target}]},
        headers=other.headers,
    )
    assert response.status_code == 404, response.text
