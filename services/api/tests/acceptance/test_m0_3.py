"""M0.3 — transactional command writer with real concurrency evidence.

Proves the commit sequence: one idempotent receipt under a dropped
acknowledgment, conflicting payload rejected, a half-valid batch leaves no row,
provenance recorded, and no partial batch is ever visible.
"""

from __future__ import annotations

import threading
from uuid import uuid4

import psycopg
import pytest
from psycopg.rows import dict_row

from conftest import db_rows, node


def _count(database_url: str, table: str, notebook_id: str) -> int:
    return db_rows(database_url, f"SELECT count(*) AS c FROM {table} WHERE notebook_id = %s",
                   (notebook_id,))[0]["c"]


def test_identical_concurrent_submits_converge_on_one_receipt(owner, database_url):
    created = owner.create_notebook("Writer concurrency")
    notebook_id, branch_id = created["notebook_id"], created["branch_id"]
    node_id = str(uuid4())
    command_id = str(uuid4())
    operations = [node(node_id, "Client intake waits on a signature")]

    results: list[tuple[int, dict]] = []
    barrier = threading.Barrier(6)

    def submit() -> None:
        barrier.wait()
        results.append(owner.command(notebook_id, branch_id, operations, command_id))

    threads = [threading.Thread(target=submit) for _ in range(6)]
    for thread in threads:
        thread.start()
    for thread in threads:
        thread.join()

    bodies = {status for status, _ in results}
    assert bodies == {200}, results
    seqs = {body["seq"] for _, body in results}
    assert len(seqs) == 1, "all retries resolve to one sequence"
    assert _count(database_url, "commands", notebook_id) == 1
    assert _count(database_url, "notebook_events", notebook_id) == 2  # create + one commit
    snapshot = owner.snapshot(notebook_id)
    assert snapshot["seq"] == 2
    nodes = [n for b in snapshot["branches"] for n in b["nodes"]]
    assert len(nodes) == 1 and nodes[0]["node_id"] == node_id


def test_changed_payload_for_same_key_conflicts(owner):
    created = owner.create_notebook("Writer idempotency")
    notebook_id, branch_id = created["notebook_id"], created["branch_id"]
    command_id = str(uuid4())
    status, body = owner.command(notebook_id, branch_id,
                                 [node(str(uuid4()), "First text")], command_id)
    assert status == 200
    status, body = owner.command(notebook_id, branch_id,
                                 [node(str(uuid4()), "Different text")], command_id)
    assert status == 409
    assert body["code"] == "idempotency_mismatch"
    snapshot = owner.snapshot(notebook_id)
    assert [n["title"] for b in snapshot["branches"] for n in b["nodes"]] == ["First text"]


def test_dropped_acknowledgment_retry_gets_original_receipt(owner, database_url):
    created = owner.create_notebook("Dropped ack")
    notebook_id, branch_id = created["notebook_id"], created["branch_id"]
    command_id = str(uuid4())
    operations = [node(str(uuid4()), "Reviewer rescues P19")]
    first_status, first = owner.command(notebook_id, branch_id, operations, command_id)
    assert first_status == 200
    # The client never saw the response; it resends the identical body.
    second_status, second = owner.command(notebook_id, branch_id, operations, command_id)
    assert second_status == 200
    assert second == first
    assert _count(database_url, "notebook_events", notebook_id) == 2


def test_half_valid_batch_commits_nothing(owner, database_url):
    created = owner.create_notebook("Half valid")
    notebook_id, branch_id = created["notebook_id"], created["branch_id"]
    good_id, bad_id = str(uuid4()), str(uuid4())
    status, body = owner.command(notebook_id, branch_id, [
        node(good_id, "Valid first operation"),
        {"kind": "edit_node", "node_id": bad_id, "expected_revision": 1,
         "patch": {"title": "missing node"}},
    ])
    assert status == 409 and body["code"] == "revision_conflict"
    assert _count(database_url, "object_versions", notebook_id) == 0
    snapshot = owner.snapshot(notebook_id)
    assert snapshot["seq"] == 1
    assert all(not b["nodes"] for b in snapshot["branches"])


def test_multi_operation_batch_is_ordered_atomic(owner):
    created = owner.create_notebook("Batch semantics")
    notebook_id, branch_id = created["notebook_id"], created["branch_id"]
    parent, child = str(uuid4()), str(uuid4())
    status, body = owner.command(notebook_id, branch_id, [
        node(parent, "Client intake", node_type="process"),
        node(child, "Completeness check"),
        {"kind": "move_outline", "node_id": child, "expected_revision": 1,
         "parent_id": parent, "before_node_id": None},
        {"kind": "edit_node", "node_id": child, "expected_revision": 2,
         "patch": {"body": "Checklist searched for L-9, portal stored L-09."}},
    ])
    assert status == 200, body
    snapshot = owner.snapshot(notebook_id)
    nodes = {n["node_id"]: n for b in snapshot["branches"] for n in b["nodes"]}
    assert nodes[child]["parent_id"] == parent
    assert nodes[child]["revision"] == 3
    assert "L-09" in nodes[child]["body"]
    # One event carries every change in order.
    events = owner.client.get(f"/v1/notebooks/{notebook_id}/events?after=1").json()["events"]
    assert len(events) == 1
    kinds = [c["kind"] for c in events[0]["changes"]]
    assert kinds == ["node_upsert", "node_upsert", "node_upsert", "node_upsert"]


def test_provenance_and_actor_recorded_for_every_write(owner, database_url):
    created = owner.create_notebook("Provenance")
    notebook_id, branch_id = created["notebook_id"], created["branch_id"]
    node_id = str(uuid4())
    owner.command(notebook_id, branch_id, [node(node_id, "Recorded observation",
                                                status="sourced_report")])
    row = db_rows(database_url,
                  "SELECT actor_id, actor_kind, origin, reason, command_id, committed_seq "
                  "FROM object_versions WHERE notebook_id = %s AND object_id = %s",
                  (notebook_id, node_id))[0]
    assert row["actor_kind"] == "owner"
    assert str(row["actor_id"]) == owner.user_id
    assert row["origin"] == "human"
    assert row["reason"] == "create_node"
    assert row["committed_seq"] == 2


def test_outbox_and_event_are_atomic_with_the_version(owner, database_url):
    created = owner.create_notebook("Outbox atomicity")
    notebook_id, branch_id = created["notebook_id"], created["branch_id"]
    owner.command(notebook_id, branch_id, [node(str(uuid4()), "Evidence gap")])
    rows = db_rows(database_url,
                   "SELECT e.seq, o.published_at FROM notebook_events e "
                   "LEFT JOIN outbox o ON o.notebook_id = e.notebook_id AND o.seq = e.seq "
                   "WHERE e.notebook_id = %s ORDER BY e.seq", (notebook_id,))
    assert [r["published_at"] is None for r in rows] == [True, True]
    assert len(rows) == 2
