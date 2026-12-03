"""M3.1 — harden cursor-based event replay.

The VERIFY clause, turned into assertions:

  "Drop, duplicate and reorder captured events; after catch-up the normalized
   client graph equals a fresh snapshot."

  * `test_dropped_duplicated_and_reordered_frames_converge` mangles a captured
    window three ways and compares the replayed graph with a fresh snapshot.
  * `test_replay_window_normalizes_to_a_fresh_snapshot` pins the ordinary case
    across every row kind (nodes, edges, proposals, layouts, runs).

  "A subscriber joins during a commit without losing that commit."

  * `test_a_subscriber_joining_during_an_uncommitted_commit_loses_nothing` writes
    a commit on one connection, reads from another before and after COMMIT, and
    shows the commit is absent, then whole, never partial.
  * `test_a_subscriber_never_gaps_while_commits_land` pages while a writer
    publishes and asserts every page begins at cursor + 1.

The BUILD clauses get their own tests: heartbeats and transient run progress are
frames without an id, Last-Event-ID wins over the query cursor, and a cursor
below the retention floor answers 410 with snapshot guidance instead of silently
restarting at zero.
"""

from __future__ import annotations

import asyncio
import json
import threading
import time
from uuid import UUID, uuid4

import psycopg
from psycopg.rows import dict_row

from axiom.api import events as replay
from axiom.api.routes_notebooks import _cursor_from
from axiom.domain import commands as C
from axiom.domain.errors import AxiomError
from axiom.storage import writer
from axiom.storage.db import Database
from axiom.storage.snapshots import build_snapshot, normalize_snapshot
from conftest import node


def _ids(created: dict) -> tuple[str, str]:
    return created["notebook_id"], created["branch_id"]


def _revision(snapshot: dict, node_id: str) -> int:
    return next(n["revision"] for b in snapshot["branches"] for n in b["nodes"]
                if n["node_id"] == node_id)


def _events(actor, notebook_id: str, after: int) -> dict:
    response = actor.client.get(f"/v1/notebooks/{notebook_id}/events",
                                params={"after": after})
    assert response.status_code == 200, response.text
    return response.json()


def _all_nodes(snapshot: dict) -> dict[str, dict]:
    return {n["node_id"]: n for b in snapshot["branches"] for n in b["nodes"]}


def _graph_difference(left, right, path: str = "") -> str | None:
    """First structural difference, with its path, for an actionable failure."""
    if type(left) is not type(right):
        return f"{path}: {type(left).__name__} != {type(right).__name__}"
    if isinstance(left, dict):
        for key in sorted(set(left) | set(right)):
            if key not in left:
                return f"{path}/{key}: missing on the left ({right[key]!r})"
            if key not in right:
                return f"{path}/{key}: missing on the right ({left[key]!r})"
            found = _graph_difference(left[key], right[key], f"{path}/{key}")
            if found:
                return found
        return None
    if isinstance(left, list):
        if len(left) != len(right):
            return f"{path}: {len(left)} items != {len(right)} items"
        for index, (first, second) in enumerate(zip(left, right)):
            found = _graph_difference(first, second, f"{path}[{index}]")
            if found:
                return found
        return None
    if left != right:
        return f"{path}: {left!r} != {right!r}"
    return None


def assert_same_graph(actual: dict, expected: dict) -> None:
    difference = _graph_difference(actual, expected)
    assert difference is None, f"normalized graphs differ at {difference}"



def _seed(owner) -> tuple[str, str, dict, str, str]:
    """A notebook with containment, a typed edge, a layout and a proposal."""
    created = owner.create_notebook("Replay equality")
    notebook_id, branch_id = _ids(created)
    root, child, other, edge = str(uuid4()), str(uuid4()), str(uuid4()), str(uuid4())
    status, body = owner.command(notebook_id, branch_id, [
        node(root, "Client intake", node_type="process"),
        node(child, "Completeness check"),
        {"kind": "move_outline", "node_id": child, "expected_revision": 1,
         "parent_id": root, "before_node_id": None},
        node(other, "Fee approval"),
        {"kind": "connect_nodes", "edge_id": edge, "from_node_id": child,
         "to_node_id": other, "relation": "depends_on",
         "epistemic_status": "inference"},
    ])
    assert status == 200, body
    status, body = owner.command(notebook_id, branch_id, [
        {"kind": "set_layout", "node_id": child, "view_id": str(uuid4()),
         "device_id": str(uuid4()), "expected_revision": 0,
         "x": 224.0, "y": 96.0, "pinned": True},
        {"kind": "propose_revision", "proposal_id": str(uuid4()), "node_id": other,
         "expected_revision": 1, "patch": {"body": "Check the portal key width."},
         "rationale": "The stored key and the portal disagree."},
    ])
    assert status == 200, body
    return notebook_id, branch_id, created, root, child


def test_replay_window_normalizes_to_a_fresh_snapshot(owner):
    notebook_id, branch_id, _, root, child = _seed(owner)
    base = owner.snapshot(notebook_id)
    assert base["seq"] >= 3

    later, edge = str(uuid4()), str(uuid4())
    status, body = owner.command(notebook_id, branch_id, [
        {"kind": "edit_node", "node_id": child, "expected_revision": 2,
         "patch": {"title": "Completeness check, verified",
                   "body": "Searched for L-9; the portal stores L-09."}},
        node(later, "Evidence gap"),
        {"kind": "move_outline", "node_id": later, "expected_revision": 1,
         "parent_id": root, "before_node_id": None},
        {"kind": "connect_nodes", "edge_id": edge, "from_node_id": later,
         "to_node_id": child, "relation": "supports",
         "epistemic_status": "sourced_report"},
    ])
    assert status == 200, body
    fresh = owner.snapshot(notebook_id)
    assert fresh["seq"] > base["seq"]

    page = _events(owner, notebook_id, base["seq"])
    sequences = [e["seq"] for e in page["events"]]
    assert sequences == list(range(base["seq"] + 1, fresh["seq"] + 1)), (
        f"replay window is not contiguous: {sequences}")

    model = replay.ClientGraph(base)
    result = model.apply_all(page["events"])
    assert result["stop"] is None, result
    assert result["applied"] == len(page["events"])
    assert model.seq == fresh["seq"], (
        f"client ended at {model.seq}, snapshot is {fresh['seq']}")

    before = normalize_snapshot(base)
    after = normalize_snapshot(fresh)
    assert after != before
    assert_same_graph(model.normalized(), after)

    # Node by node, edge by edge: the explicit checks name what a naive diff hides.
    nodes = model.branches[branch_id]["nodes"]
    assert nodes[child]["title"] == "Completeness check, verified"
    assert nodes[child]["revision"] == _revision(fresh, child) == 3
    # Placement survives an edit: `parent_id`/`outline_order` live on the head, so
    # an event that omitted them would silently re-root a nested node and diverge
    # from every later snapshot.
    assert nodes[child]["parent_id"] == root
    assert nodes[later]["parent_id"] == root
    assert isinstance(nodes[child]["outline_order"], int), (
        "the edit dropped the node's outline position")
    edges = model.branches[branch_id]["edges"]
    assert {e["relation"] for e in edges.values()} == {"depends_on", "supports"}
    assert len(model.branches[branch_id]["layouts"]) == 1
    assert len(model.branches[branch_id]["proposals"]) == 1

    # Replaying the same window again is a no-op: events replace whole rows, so
    # duplicates cannot double-apply a revision or resurrect a removed object.
    again = replay.ClientGraph(fresh)
    repeat = again.apply_all(page["events"])
    assert repeat["applied"] == 0
    assert repeat["duplicates"] == len(page["events"])
    assert_same_graph(again.normalized(), after)


def test_dropped_duplicated_and_reordered_frames_converge(owner):
    notebook_id, branch_id, _, _, _ = _seed(owner)
    base = owner.snapshot(notebook_id)
    for index in range(4):
        status, body = owner.command(notebook_id, branch_id, [
            node(str(uuid4()), f"Late object {index}"),
        ])
        assert status == 200, body
    fresh = owner.snapshot(notebook_id)
    frames = _events(owner, notebook_id, base["seq"])["events"]
    assert len(frames) >= 4, frames
    expected = normalize_snapshot(fresh)

    # 1. Duplicates interleaved inside an otherwise ordered delivery. Every
    #    distinct event must apply once and the repeated ones must be ignored.
    duplicated = [frame for frame in frames for _ in (0, 1)]
    model = replay.ClientGraph(base)
    result = model.apply_page(duplicated)
    assert result["stop"] is None
    assert result["applied"] == len(frames)
    assert result["duplicates"] == len(frames)
    assert result["seq"] == fresh["seq"]
    assert_same_graph(model.normalized(), expected)

    # 2. A dropped frame followed by a later one: the client must stop at the
    #    hole, not skip it, and must not apply the frame that arrived early.
    dropped = [frames[0], frames[2], frames[1]] + frames[3:]
    model = replay.ClientGraph(base)
    first_pass = model.apply_page(dropped)
    assert first_pass["stop"] == "gap", first_pass
    assert first_pass["applied"] == 1
    # No event past the hole was applied: the cursor is exactly the last
    # contiguous sequence, so a refetch cannot silently overwrite intermediate
    # edits that the dropped frame carried.
    assert model.seq == base["seq"] + 1
    assert len(model.branches[branch_id]["nodes"]) == len(
        replay.ClientGraph(base).branches[branch_id]["nodes"]) + 1

    # 3. Catch-up: refetch from the applied cursor (not from the head) until the
    #    model reaches the head. This is the recovery the transport performs.
    cursor = model.seq
    for _ in range(10):
        page = _events(owner, notebook_id, cursor)
        assert page["events"], "server claimed a head but served no events"
        assert page["events"][0]["seq"] == cursor + 1, "catch-up page does not start at cursor + 1"
        plan = model.apply_page(page["events"])
        assert plan["stop"] is None, plan
        cursor = model.seq
        if cursor >= page["head_seq"]:
            break
    assert cursor == fresh["seq"]
    assert_same_graph(model.normalized(), expected)

    # 4. Reorder without a drop converges immediately once the missing prefix
    #    is fetched: an early frame is a gap, never an out-of-order write.
    reordered = [frames[-1], *frames[:-1]]
    model = replay.ClientGraph(base)
    plan = model.apply_page(reordered)
    assert plan["stop"] == "gap"
    assert model.seq == base["seq"]
    tail = model.apply_page(_events(owner, notebook_id, model.seq)["events"])
    assert tail["stop"] is None
    assert_same_graph(model.normalized(), expected)


def test_a_subscriber_joining_during_an_uncommitted_commit_loses_nothing(owner, database_url):
    notebook_id, branch_id, _, root, _ = _seed(owner)
    base = owner.snapshot(notebook_id)
    cursor = base["seq"]
    arriving = str(uuid4())
    envelope = C.parse_envelope({
        "schema_version": 1, "command_id": str(uuid4()), "branch_id": branch_id,
        "operations": [{"kind": "create_node", "node_id": arriving,
                        "node_type": "claim", "title": "Committed mid-stream",
                        "body": "", "epistemic_status": "unknown"}],
    })
    publisher = psycopg.connect(database_url, row_factory=dict_row)
    subscriber = psycopg.connect(database_url, row_factory=dict_row)
    try:
        writer.commit_command(publisher, notebook_id=UUID(notebook_id),
                              principal_id=UUID(owner.user_id), actor_kind="owner",
                              envelope=envelope)
        # The commit exists on the publisher's connection and is invisible to
        # everyone else until COMMIT. A subscriber joining now must see the
        # previous consistent state, not half of the next one.
        page = replay.read_page(subscriber, UUID(notebook_id), cursor)
        assert page.head_seq == cursor, "an uncommitted commit leaked into head_seq"
        assert page.events == []
        mid = build_snapshot(subscriber, UUID(notebook_id))
        assert mid["seq"] == cursor
        assert arriving not in _all_nodes(mid)

        publisher.commit()

        page = replay.read_page(subscriber, UUID(notebook_id), cursor)
        assert [e["seq"] for e in page.events] == [cursor + 1]
        assert page.head_seq == cursor + 1
        assert page.events[0]["changes"][0]["value"]["node_id"] == arriving
        whole = build_snapshot(subscriber, UUID(notebook_id))
        assert whole["seq"] == cursor + 1
        assert arriving in _all_nodes(whole)

        model = replay.ClientGraph(base)
        plan = model.apply_all(page.events)
        assert plan["applied"] == 1 and plan["stop"] is None
        assert_same_graph(model.normalized(), normalize_snapshot(whole))
    finally:
        publisher.rollback()
        publisher.close()
        subscriber.close()


def test_a_subscriber_never_gaps_while_commits_land(owner, database_url):
    notebook_id, _, _, _, _ = _seed(owner)
    base = owner.snapshot(notebook_id)
    failures: list[BaseException] = []

    def publish() -> None:
        db = Database(database_url).open()
        try:
            for index in range(8):
                envelope = C.parse_envelope({
                    "schema_version": 1, "command_id": str(uuid4()),
                    "branch_id": base["branches"][0]["branch"]["branch_id"],
                    "operations": [{
                        "kind": "create_node", "node_id": str(uuid4()),
                        "node_type": "note", "title": f"Concurrent {index}",
                        "body": "", "epistemic_status": "unknown",
                    }],
                })
                with db.transaction() as conn:
                    writer.commit_command(conn, notebook_id=UUID(notebook_id),
                                          principal_id=UUID(owner.user_id),
                                          actor_kind="owner", envelope=envelope)
                time.sleep(0.01)
        except BaseException as exc:  # noqa: BLE001 - surfaced below
            failures.append(exc)
        finally:
            db.close()

    thread = threading.Thread(target=publish)
    thread.start()
    reader = psycopg.connect(database_url, row_factory=dict_row, autocommit=True)
    model = replay.ClientGraph(base)
    cursor = base["seq"]
    deadline = time.time() + 15
    last: replay.ReplayPage | None = None
    try:
        while time.time() < deadline:
            last = replay.read_page(reader, UUID(notebook_id), cursor)
            if last.events:
                assert last.events[0]["seq"] == cursor + 1, (
                    f"page starts at {last.events[0]['seq']}, cursor is {cursor}")
                for earlier, later in zip(last.events, last.events[1:]):
                    assert later["seq"] == earlier["seq"] + 1, "page is not contiguous"
                assert last.last_seq <= last.head_seq, (
                    f"head {last.head_seq} is behind the page's last seq {last.last_seq}")
                plan = model.apply_all(last.events)
                assert plan["stop"] is None, plan
                cursor = model.seq
            if not thread.is_alive() and last is not None and cursor >= last.head_seq:
                break
            time.sleep(0.005)
    finally:
        reader.close()
        thread.join(timeout=20)
    assert not failures, failures
    assert not thread.is_alive(), "publisher did not finish"
    fresh = owner.snapshot(notebook_id)
    assert cursor == fresh["seq"], f"subscriber stopped at {cursor}, head is {fresh['seq']}"
    assert_same_graph(model.normalized(), normalize_snapshot(fresh))


async def _noop(_: float) -> None:
    return None


def _collect_stream(events: list[dict], head: int, *, after: int,
                    progress: dict | None = None) -> list[str]:
    def load(cursor: int) -> tuple[list[dict], int]:
        return [e for e in events if e["seq"] > cursor], head

    async def collect() -> list[str]:
        frames: list[str] = []
        async for frame in replay.replay_frames(
            after=after, load=load, notebook_id="nb",
            load_progress=(lambda: progress) if progress else None,
            sleep=_noop, heartbeat_seconds=0.25, progress_seconds=0.5,
            poll_seconds=0.25, stop_after_idle_polls=3,
        ):
            frames.append(frame)
        return frames

    return asyncio.run(collect())


def test_stream_heartbeats_and_transient_progress_never_consume_a_sequence(owner):
    notebook_id, _, _, _, _ = _seed(owner)
    head = owner.snapshot(notebook_id)["seq"]
    events = _events(owner, notebook_id, 0)["events"]
    progress = {
        "schema_version": 1, "notebook_id": notebook_id, "kind": "run_progress",
        "runs": [{"run_id": str(uuid4()), "state": "running",
                  "steps_done": 1, "steps_total": 3}],
    }
    frames = _collect_stream(events, head, after=0, progress=progress)

    durable = [f for f in frames if f.startswith("id: ")]
    heartbeats = [f for f in frames if f.startswith(": heartbeat")]
    transient = [f for f in frames if f.startswith("event: progress")]
    assert len(durable) == head, f"expected {head} durable frames, got {len(durable)}"
    assert heartbeats, "an idle stream emitted no heartbeat"
    assert transient, "an in-flight run emitted no transient progress"
    assert len(durable) + len(heartbeats) + len(transient) == len(frames)

    durable_ids = [int(f.split("\n", 1)[0].removeprefix("id: ")) for f in durable]
    assert durable_ids == list(range(1, head + 1)), durable_ids
    for expected_seq, frame in zip(durable_ids, durable):
        assert "event: notebook_event\n" in frame
        payload = json.loads(frame.split("data: ", 1)[1])
        assert payload["seq"] == expected_seq

    for frame in heartbeats:
        lines = frame.strip().split("\n")
        assert len(lines) == 1 and lines[0].startswith(": heartbeat seq=")
        assert "data:" not in frame

    for frame in transient:
        lines = frame.strip().split("\n")
        assert not any(line.startswith("id: ") for line in lines), (
            "a transient progress frame carried a sequence id")
        payload = json.loads(frame.split("data: ", 1)[1])
        assert "seq" not in payload
        assert payload["kind"] == "run_progress"

    # Resume after a reconnect: only events after the supplied cursor are sent.
    resumed = _collect_stream(events, head, after=head - 1)
    resumed_ids = [int(f.split("\n", 1)[0].removeprefix("id: "))
                   for f in resumed if f.startswith("id: ")]
    assert resumed_ids == [head], resumed_ids


def test_the_stream_route_replays_in_order_and_resumes_from_last_event_id(owner, app):
    """The real route, not just the frame builder: auth, cursor, loader, close."""
    from axiom.api.routes_notebooks import stream_events
    from axiom.storage.access import Principal
    from fastapi.responses import StreamingResponse

    notebook_id, _, _, _, _ = _seed(owner)
    head = owner.snapshot(notebook_id)["seq"]
    principal = Principal(user_id=UUID(owner.user_id), handle="alice",
                          display_name="Alice")
    ctx = app.state.context

    class _Request:
        async def is_disconnected(self) -> bool:
            return False

    request: object = _Request()

    async def read(after: str | None, last_event_id: str | None,
                   want: int) -> tuple[StreamingResponse, list[str]]:
        response = await stream_events(notebook_id, request,  # type: ignore[arg-type]
                                       principal, ctx, after=after,
                                       last_event_id=last_event_id)
        frames: list[str] = []
        iterator = response.body_iterator
        try:
            async for frame in iterator:
                frames.append(frame if isinstance(frame, str) else frame.decode())
                if sum(1 for f in frames if f.startswith("id: ")) >= want:
                    break
                if len(frames) > 200:  # a runaway heartbeat/progress loop
                    break
        finally:
            close = getattr(iterator, "aclose", None)
            if close is not None:
                await close()
        return response, frames

    response, frames = asyncio.run(read("0", None, head))
    assert response.headers["x-notebook-seq"] == str(head)
    ids = [int(frame.split("\n", 1)[0][len("id: "):])
           for frame in frames if frame.startswith("id: ")]
    assert ids == list(range(1, head + 1)), ids
    assert all("event: notebook_event\n" in frame
               for frame in frames if frame.startswith("id: "))

    # Last-Event-ID takes precedence: a resume after the head-1 is asked for
    # only the last event, even though the query cursor (absent) differs.
    _, resumed = asyncio.run(read(None, str(head - 1), 1))
    resumed_ids = [int(frame.split("\n", 1)[0][len("id: "):])
                   for frame in resumed if frame.startswith("id: ")]
    assert resumed_ids == [head], resumed_ids


def test_cursor_rules_and_expired_recovery(owner, database_url):
    notebook_id, _, _, _, _ = _seed(owner)
    head = owner.snapshot(notebook_id)["seq"]
    assert head >= 3

    # Last-Event-ID has precedence over the query cursor, and neither is a
    # reason to silently start at zero.
    assert _cursor_from("1", "3") == 3
    assert _cursor_from(None, "2") == 2
    assert _cursor_from("4", None) == 4
    try:
        _cursor_from(None, None)
    except AxiomError as error:
        assert error.code == "invalid_request" and error.status == 400
    else:  # pragma: no cover - the assertion is the point
        raise AssertionError("a handshake with no cursor was accepted")

    no_cursor = owner.client.get(f"/v1/notebooks/{notebook_id}/stream")
    assert no_cursor.status_code == 400
    ahead = owner.client.get(f"/v1/notebooks/{notebook_id}/stream", params={"after": head + 5})
    assert ahead.status_code == 400

    # Advance the retention floor past the client's cursor by pruning the log.
    # `keep_from_seq=head` deletes everything before the current head, so the
    # floor is `head`: cursor 0 has lost events 1..head-1, cursor head-1 has not.
    with Database(database_url).transaction() as conn:
        removed = replay.prune_events(conn, UUID(notebook_id), keep_from_seq=head)
    assert removed == head - 1
    expired_cursor = 0
    for path in ("events", "stream"):
        response = owner.client.get(f"/v1/notebooks/{notebook_id}/{path}",
                                    params={"after": expired_cursor})
        assert response.status_code == 410, (path, response.text)
        body = response.json()
        assert body["code"] == "cursor_expired"
        assert body["current_seq"] == head
        assert "snapshot" in body["recovery_action"]
        assert "snapshot" in body["message"]

    # A cursor exactly at floor - 1 still resumes: its next event is retained.
    boundary = owner.client.get(f"/v1/notebooks/{notebook_id}/events",
                                params={"after": head - 1})
    assert boundary.status_code == 200, boundary.text
    assert [e["seq"] for e in boundary.json()["events"]] == [head]

    # The recovery guidance is usable: a fresh snapshot's seq resumes cleanly.
    snapshot = owner.snapshot(notebook_id)
    clean = owner.client.get(f"/v1/notebooks/{notebook_id}/events",
                             params={"after": snapshot["seq"]})
    assert clean.status_code == 200
    assert clean.json()["events"] == []
    assert clean.json()["head_seq"] == snapshot["seq"]


def test_a_snapshot_taken_during_commits_agrees_with_replay(owner, database_url):
    """The snapshot oracle under real concurrency: seq and rows never disagree."""
    notebook_id, branch_id, _, _, _ = _seed(owner)
    start = owner.snapshot(notebook_id)
    failures: list[BaseException] = []

    def publish() -> None:
        db = Database(database_url).open()
        try:
            for index in range(10):
                envelope = C.parse_envelope({
                    "schema_version": 1, "command_id": str(uuid4()),
                    "branch_id": branch_id,
                    "operations": [{
                        "kind": "create_node", "node_id": str(uuid4()),
                        "node_type": "note", "title": f"Racing {index}",
                        "body": "", "epistemic_status": "unknown",
                    }],
                })
                with db.transaction() as conn:
                    writer.commit_command(conn, notebook_id=UUID(notebook_id),
                                          principal_id=UUID(owner.user_id),
                                          actor_kind="owner", envelope=envelope)
                time.sleep(0.005)
        except BaseException as exc:  # noqa: BLE001
            failures.append(exc)
        finally:
            db.close()

    thread = threading.Thread(target=publish)
    thread.start()
    model = replay.ClientGraph(start)
    readings = 0
    try:
        while thread.is_alive() or readings < 3:
            snapshot = owner.snapshot(notebook_id)
            # A snapshot's seq must name exactly the state it contains. Replay
            # only the prefix at or below that seq, then compare normalized
            # graphs; never let the replay run past the snapshot it is checking.
            if model.seq < snapshot["seq"]:
                page = _events(owner, notebook_id, model.seq)
                window = [e for e in page["events"] if e["seq"] <= snapshot["seq"]]
                assert window, (
                    f"head claimed {snapshot['seq']} but no event was served after {model.seq}")
                plan = model.apply_page(window)
                assert plan["stop"] is None, plan
            if model.seq == snapshot["seq"]:
                assert_same_graph(model.normalized(), normalize_snapshot(snapshot))
            else:
                assert model.seq < snapshot["seq"], (
                    f"client at {model.seq} is ahead of snapshots at {snapshot['seq']}")
            readings += 1
            if readings > 500:  # pragma: no cover - runaway guard
                break
    finally:
        thread.join(timeout=20)
    assert not failures, failures
    final = owner.snapshot(notebook_id)
    while model.seq < final["seq"]:
        page = _events(owner, notebook_id, model.seq)
        assert page["events"], "catch-up stalled before the head"
        plan = model.apply_page(page["events"])
        assert plan["stop"] is None, plan
    assert model.seq == final["seq"]
    assert_same_graph(model.normalized(), normalize_snapshot(final))


def test_a_snapshot_cut_before_a_delete_still_contains_the_object(owner, database_url):
    created = owner.create_notebook("Snapshot history")
    notebook_id, branch_id = _ids(created)
    target = str(uuid4())
    command_id = str(uuid4())
    status, body = owner.command(notebook_id, branch_id,
                                 [node(target, "Temporary claim")], command_id=command_id)
    assert status == 200, body
    created_at = owner.snapshot(notebook_id)["seq"]
    status, body = owner.command(notebook_id, branch_id,
                                 [{"kind": "undo_command", "target_command_id": command_id}])
    assert status == 200, body
    deleted_at = owner.snapshot(notebook_id)["seq"]
    assert deleted_at > created_at

    with Database(database_url).connection() as conn:
        before = build_snapshot(conn, UUID(notebook_id), at_seq=created_at)
        after = build_snapshot(conn, UUID(notebook_id), at_seq=deleted_at)
    assert target in _all_nodes(before), (
        "a snapshot cut before the delete lost the object that existed then")
    assert target not in _all_nodes(after)
    assert target not in _all_nodes(owner.snapshot(notebook_id))


def test_a_snapshot_at_a_sequence_excludes_a_later_run(owner, database_url):
    created = owner.create_notebook("Snapshot runs")
    notebook_id, branch_id = _ids(created)
    base = owner.snapshot(notebook_id)["seq"]
    run_id = str(uuid4())
    response = owner.client.post(
        f"/v1/notebooks/{notebook_id}/runs",
        json={
            "schema_version": 1, "run_id": run_id, "branch_id": branch_id,
            "objective": "explain", "selected_node_ids": [], "scope_kind": "empty",
            "action": "explain",
            "budget": {"max_elapsed_seconds": 90, "max_provider_calls": 3,
                       "max_cost_microusd": 50_000},
        },
        headers=owner.headers,
    )
    assert response.status_code in (200, 202), response.text
    with Database(database_url).connection() as conn:
        earlier = build_snapshot(conn, UUID(notebook_id), at_seq=base)
    assert earlier["runs"] == [], "a run committed after the cut leaked into the snapshot"
    fresh = owner.snapshot(notebook_id)
    assert [r["run_id"] for r in fresh["runs"]] == [run_id]
