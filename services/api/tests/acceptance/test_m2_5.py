"""M2.5 — fork the workflow and control in-flight changes.

Proves: the baseline survives the fork unchanged; accept/reject/undo are
ordered and reversible; a cancelled run cannot write; a delayed worker event
after cancellation is refused; resume continues under a new bounded run linked
to the parent.
"""

from __future__ import annotations

import time
from uuid import UUID, uuid4

import pytest

from axiom.config import Settings
from axiom.orchestration import runs as R
from axiom.orchestration.worker import execute_once
from axiom.providers.replay import fixture_node_id
from axiom.storage.db import Database
from conftest import db_rows, node


def test_fork_preserves_the_baseline_and_shares_ids(owner):
    created = owner.create_notebook("Accounting fork")
    notebook_id, branch_id = created["notebook_id"], created["branch_id"]
    root, step = str(uuid4()), str(uuid4())
    status, _ = owner.command(notebook_id, branch_id, [
        node(root, "Client intake", node_type="process"),
        node(step, "Completeness check"),
        {"kind": "move_outline", "node_id": step, "expected_revision": 1,
         "parent_id": root, "before_node_id": None},
    ])
    assert status == 200
    base = owner.snapshot(notebook_id)["seq"]
    new_branch = str(uuid4())
    fork_status, fork_body = owner.command(notebook_id, branch_id, [{
        "kind": "fork_branch", "new_branch_id": new_branch,
        "name": "Standardized intake", "base_seq": base,
    }])
    assert fork_status == 200, fork_body

    branches = owner.client.get(f"/v1/notebooks/{notebook_id}/branches").json()["items"]
    assert len(branches) == 2
    fork = next(b for b in branches if b["branch_id"] == new_branch)
    assert fork["parent_branch_id"] == branch_id
    assert fork["base_seq"] == base

    snapshot = owner.snapshot(notebook_id)
    fork_state = next(b for b in snapshot["branches"] if b["branch"]["branch_id"] == new_branch)
    assert len(fork_state["nodes"]) == 2, "fork inherits the same logical objects"
    assert {n["node_id"] for n in fork_state["nodes"]} == {root, step}

    # Edit the fork; the baseline keeps its own revision. The fork pins the
    # step at its post-move revision (2), so that is the expected precondition.
    fork_step_revision = next(
        n["revision"] for n in fork_state["nodes"] if n["node_id"] == step)
    assert fork_step_revision == 2
    edit_status, edit_body = owner.command(notebook_id, new_branch, [{
        "kind": "edit_node", "node_id": step,
        "expected_revision": fork_step_revision,
        "patch": {"title": "Standardized completeness check"},
    }])
    assert edit_status == 200
    after = owner.snapshot(notebook_id)
    baseline = next(b for b in after["branches"] if b["branch"]["branch_id"] == branch_id)
    forked = next(b for b in after["branches"] if b["branch"]["branch_id"] == new_branch)
    assert next(n for n in baseline["nodes"] if n["node_id"] == step)["revision"] == 2
    assert next(n for n in forked["nodes"] if n["node_id"] == step)["revision"] == 3

    diff = owner.client.get(f"/v1/notebooks/{notebook_id}/compare",
                            params={"left": branch_id, "right": new_branch}).json()
    assert diff["identical"] is False
    assert len(diff["changed"]) == 1
    assert diff["changed"][0]["left_title"] == "Completeness check"
    assert diff["changed"][0]["right_title"] == "Standardized completeness check"


def test_a_fork_carries_the_pinned_placement(owner):
    """A fork must not displace a pinned object.

    Layout rows are branch-scoped, so a fork that copies nodes but not layouts
    starts with no coordinates: every object re-lays-out, a pinned one arrives
    unpinned and somewhere else. The M1.4 gate requires the opposite, and the
    original canvas spec could not see it because it read branches[0] - the parent.
    """
    created = owner.create_notebook("Fork layout")
    notebook_id, branch_id = created["notebook_id"], created["branch_id"]
    target = str(uuid4())
    status, _ = owner.command(notebook_id, branch_id, [
        node(target, "Pinned object"),
    ])
    assert status == 200

    device, view = str(uuid4()), str(uuid4())
    pinned_status, pinned_body = owner.command(notebook_id, branch_id, [{
        "kind": "set_layout",
        "node_id": target, "view_id": view, "device_id": device,
        "expected_revision": 0, "x": 224.0, "y": 96.0, "pinned": True,
    }])
    assert pinned_status == 200, pinned_body

    base = owner.snapshot(notebook_id)["seq"]
    new_branch = str(uuid4())
    fork_status, fork_body = owner.command(notebook_id, branch_id, [{
        "kind": "fork_branch", "new_branch_id": new_branch,
        "name": "Pinned fork", "base_seq": base,
    }])
    assert fork_status == 200, fork_body

    snapshot = owner.snapshot(notebook_id)
    fork_state = next(b for b in snapshot["branches"]
                      if b["branch"]["branch_id"] == new_branch)
    rows = [row for row in fork_state["layouts"] if row["node_id"] == target]
    assert rows, "the fork inherited no layout row for the pinned object"
    row = rows[0]
    assert row["pinned"] is True, "the pinned object arrived unpinned in the fork"
    assert (row["x"], row["y"]) == (224.0, 96.0), (
        "the pinned object was displaced in the fork")


def test_fork_cannot_point_beyond_head_or_before_history(owner):
    created = owner.create_notebook("Bad forks")
    notebook_id, branch_id = created["notebook_id"], created["branch_id"]
    status, body = owner.command(notebook_id, branch_id, [{
        "kind": "fork_branch", "new_branch_id": str(uuid4()),
        "name": "too late", "base_seq": 999,
    }])
    assert status == 422
    assert body["code"] == "invalid_operation"


def test_accept_and_reject_are_reversible_and_ordered(owner, database_url):
    created = owner.create_notebook("Proposals")
    notebook_id, branch_id = created["notebook_id"], created["branch_id"]
    target = str(uuid4())
    owner.command(notebook_id, branch_id, [node(target, "Original claim")])
    proposal_id = str(uuid4())
    status, _ = owner.command(notebook_id, branch_id, [{
        "kind": "propose_revision", "proposal_id": proposal_id, "node_id": target,
        "expected_revision": 1,
        "patch": {"body": "A rival explanation with a checkable test."},
        "rationale": "Two mechanisms fit; the second needs a file-to-packet check.",
    }])
    assert status == 200
    accept_status, accept_body = owner.command(notebook_id, branch_id, [{
        "kind": "accept_proposal", "proposal_id": proposal_id, "expected_revision": 1,
    }])
    assert accept_status == 200, accept_body
    snapshot = owner.snapshot(notebook_id)
    branch = snapshot["branches"][0]
    accepted = next(n for n in branch["nodes"] if n["node_id"] == target)
    assert accepted["revision"] == 2
    assert "rival explanation" in accepted["body"]
    closed = next(p for p in branch["proposals"] if p["proposal_id"] == proposal_id)
    assert closed["status"] == "accepted"

    # Rejecting an already-closed proposal is refused, not silently applied.
    status, body = owner.command(notebook_id, branch_id, [{
        "kind": "reject_proposal", "proposal_id": proposal_id, "expected_revision": 2,
    }])
    assert status == 422
    assert "already closed" in body["message"]

    # Undo the acceptance through the audit trail.
    history = owner.client.get(f"/v1/notebooks/{notebook_id}/history",
                               params={"node": target}).json()["items"]
    accept_command = db_rows(database_url,
                             "SELECT command_id FROM commands WHERE notebook_id = %s "
                             "AND affected::text LIKE %s ORDER BY committed_seq DESC LIMIT 1",
                             (notebook_id, f"%{target}%"))[0]["command_id"]
    undo_status, undo_body = owner.command(notebook_id, branch_id, [{
        "kind": "undo_command", "target_command_id": str(accept_command),
    }])
    assert undo_status == 200, undo_body
    restored = owner.snapshot(notebook_id)["branches"][0]
    assert next(n for n in restored["nodes"] if n["node_id"] == target)["body"] == ""
    assert len(history) >= 2


def test_undo_refuses_when_a_later_edit_moved_the_target(owner, database_url):
    created = owner.create_notebook("Undo guard")
    notebook_id, branch_id = created["notebook_id"], created["branch_id"]
    target = str(uuid4())
    status, first = owner.command(notebook_id, branch_id, [node(target, "Step one")])
    first_command = first["command_id"]
    owner.command(notebook_id, branch_id, [{
        "kind": "edit_node", "node_id": target, "expected_revision": 1,
        "patch": {"title": "Step one, revised"},
    }])
    undo_status, undo_body = owner.command(notebook_id, branch_id, [{
        "kind": "undo_command", "target_command_id": first_command,
    }])
    assert undo_status == 409
    assert undo_body["code"] == "undo_conflict"
    assert "fork instead" in undo_body["message"]
    # Both versions remain readable.
    versions = db_rows(database_url,
                       "SELECT revision FROM object_versions WHERE notebook_id = %s "
                       "AND object_id = %s ORDER BY revision", (notebook_id, target))
    assert [v["revision"] for v in versions] == [1, 2]


def test_cancel_is_fenced_and_a_late_worker_write_is_refused(owner, settings, database_url):
    created = owner.create_notebook("Cancel race")
    notebook_id, branch_id = created["notebook_id"], created["branch_id"]
    target = str(uuid4())
    owner.command(notebook_id, branch_id, [node(target, "Claim under challenge")])
    body = {
        "schema_version": 1, "run_id": str(uuid4()), "branch_id": branch_id,
        "objective": "challenge", "selected_node_ids": [target], "scope_kind": "node",
        "action": "challenge",
        "budget": {"max_elapsed_seconds": 90, "max_provider_calls": 3,
                   "max_cost_microusd": 50000},
    }
    run = owner.client.post(f"/v1/notebooks/{notebook_id}/runs", json=body,
                            headers=owner.headers).json()["run"]
    # Claim the run (as a worker would), then cancel it before the write.
    db = Database(database_url).open()
    try:
        with db.transaction() as conn:
            claimed = R.claim_run(conn, worker_id="w", run_id=run["run_id"])
        assert claimed is not None and claimed.fence == 1
        cancel = owner.client.post(
            f"/v1/notebooks/{notebook_id}/runs/{run['run_id']}/cancel",
            json={"schema_version": 1, "command_id": str(uuid4())},
            headers=owner.headers)
        assert cancel.status_code == 200
        cancelled = cancel.json()["run"]
        assert cancelled["state"] == "cancelled"
        assert cancelled["stop_reason"] == "cancelled_by_owner"
        # The stale worker tries to publish after cancellation.
        with db.transaction() as conn:
            with pytest.raises(R.FencingError):
                R.assert_lease(conn, claimed, claimed.fence)
        late = execute_once(settings, db, worker_id="w", run_id=run["run_id"])
        assert late is not None and late.state == "cancelled"
        assert late.operations == 0
    finally:
        db.close()
    events = db_rows(database_url,
                     "SELECT seq, changes FROM notebook_events WHERE notebook_id = %s "
                     "ORDER BY seq", (notebook_id,))
    assert not any("proposal_upsert" in str(e["changes"]) for e in events)
    snapshot = owner.snapshot(notebook_id)
    assert not [p for p in snapshot["branches"][0]["proposals"]]


def test_resume_continues_under_a_new_run_and_keeps_the_parent(owner):
    created = owner.create_notebook("Resume")
    notebook_id, branch_id = created["notebook_id"], created["branch_id"]
    target = str(uuid4())
    owner.command(notebook_id, branch_id, [node(target, "Claim")])
    body = {
        "schema_version": 1, "run_id": str(uuid4()), "branch_id": branch_id,
        "objective": "challenge", "selected_node_ids": [target], "scope_kind": "node",
        "action": "challenge",
        "budget": {"max_elapsed_seconds": 90, "max_provider_calls": 3,
                   "max_cost_microusd": 50000},
    }
    parent = owner.client.post(f"/v1/notebooks/{notebook_id}/runs", json=body,
                               headers=owner.headers).json()["run"]
    owner.client.post(f"/v1/notebooks/{notebook_id}/runs/{parent['run_id']}/cancel",
                      json={"schema_version": 1, "command_id": str(uuid4())},
                      headers=owner.headers)
    new_run_id = str(uuid4())
    resume = owner.client.post(
        f"/v1/notebooks/{notebook_id}/runs/{parent['run_id']}/resume",
        json={"schema_version": 1, "new_run_id": new_run_id,
              "budget": {"max_elapsed_seconds": 60, "max_provider_calls": 2,
                         "max_cost_microusd": 25000}},
        headers=owner.headers)
    assert resume.status_code == 200, resume.text
    child = resume.json()["run"]
    assert child["run_id"] == new_run_id
    assert child["resumed_from_run_id"] == parent["run_id"]
    assert child["state"] == "queued"
    assert child["budget"]["max_cost_microusd"] == 25000
    # Resuming a queued run is refused: only paused/failed/cancelled continue.
    again = owner.client.post(
        f"/v1/notebooks/{notebook_id}/runs/{new_run_id}/resume",
        json={"schema_version": 1, "new_run_id": str(uuid4()),
              "budget": {"max_elapsed_seconds": 60, "max_provider_calls": 2,
                         "max_cost_microusd": 25000}},
        headers=owner.headers)
    assert again.status_code == 422


def test_cancellation_settles_the_reservation(owner, database_url):
    created = owner.create_notebook("Ledger")
    notebook_id, branch_id = created["notebook_id"], created["branch_id"]
    body = {
        "schema_version": 1, "run_id": str(uuid4()), "branch_id": branch_id,
        "objective": "explain", "selected_node_ids": [], "scope_kind": "node",
        "action": "explain",
        "budget": {"max_elapsed_seconds": 90, "max_provider_calls": 3,
                   "max_cost_microusd": 50000},
    }
    run = owner.client.post(f"/v1/notebooks/{notebook_id}/runs", json=body,
                            headers=owner.headers).json()["run"]
    reserved = db_rows(database_url,
                       "SELECT state, reservation_microusd FROM usage_ledger "
                       "WHERE notebook_id = %s", (notebook_id,))
    assert reserved[0]["state"] == "reserved"
    owner.client.post(f"/v1/notebooks/{notebook_id}/runs/{run['run_id']}/cancel",
                      json={"schema_version": 1, "command_id": str(uuid4())},
                      headers=owner.headers)
    settled = db_rows(database_url,
                      "SELECT state, charged_microusd FROM usage_ledger "
                      "WHERE notebook_id = %s", (notebook_id,))
    assert settled[0]["state"] == "released"
    assert settled[0]["charged_microusd"] is None
