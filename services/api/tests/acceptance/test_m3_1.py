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
        # Insert at the HEAD of the siblings, not the tail. `child` already sits at
        # order 0 under `root`, so this displaces it to 10 and makes the renumber
        # loop run. Every move in this seed used `before_node_id=None`, which is
        # always the last position: the loop never executed, so a writer that
        # renumbered silently, or never renumbered, both read as green. That is
        # why the unemitted-renumber defect shipped.
        {"kind": "move_outline", "node_id": later, "expected_revision": 1,
         "parent_id": root, "before_node_id": child},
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
        # Publish placement as well as content. A snapshot read mid-run must agree
        # with replay about where every node sits, and the reviewer showed those
        # two could disagree because placement was not versioned. Creating without
        # placing leaves the whole placement axis untested under concurrency.
        previous: str | None = None
        try:
            for index in range(10):
                fresh = str(uuid4())
                envelope = C.parse_envelope({
                    "schema_version": 1, "command_id": str(uuid4()),
                    "branch_id": branch_id,
                    "operations": [
                        {"kind": "create_node", "node_id": fresh,
                         "node_type": "note", "title": f"Racing {index}",
                         "body": "", "epistemic_status": "unknown"},
                        {"kind": "move_outline", "node_id": fresh,
                         "expected_revision": 1, "parent_id": None,
                         "before_node_id": previous},
                    ],
                })
                with db.transaction() as conn:
                    writer.commit_command(conn, notebook_id=UUID(notebook_id),
                                          principal_id=UUID(owner.user_id),
                                          actor_kind="owner", envelope=envelope)
                previous = fresh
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


# --------------------------------------------------------------------------
# Review findings on M3.1: the replay equality claim was false on the ordinary
# drag-reorder, and `at_seq` was not the oracle the docstring said it was. Each
# test below fails on the M3.1 commit and passes with the fix.
# --------------------------------------------------------------------------


def _node_row(snapshot: dict, branch_id: str, node_id: str) -> dict:
    branch = next(b for b in snapshot["branches"]
                  if b["branch"]["branch_id"] == branch_id)
    return next(n for n in branch["nodes"] if n["node_id"] == node_id)


def _graph_edges(snapshot: dict) -> dict[str, dict]:
    return {e["edge_id"]: e for b in snapshot["branches"] for e in b["edges"]}


def test_reordering_siblings_emits_the_displaced_rows_and_replay_agrees(owner):
    """[P0] A drag-reorder renumbers siblings; those rows must be changes.

    The move inserts at the HEAD, so the renumber loop runs. M3.1 renumbered the
    displaced siblings with a bare `UPDATE object_heads`, emitting nothing: the
    database read (0,10,20) while the replaying client still held (0,10,1). Both
    `childrenOf` and the outline sort by `outline_order`, so that is a notebook
    that renders in the wrong order until a full snapshot — on the commonest edit
    there is.
    """
    created = owner.create_notebook("Sibling reorder")
    notebook_id, branch_id = _ids(created)
    a, b, c = str(uuid4()), str(uuid4()), str(uuid4())
    status, body = owner.command(notebook_id, branch_id,
                                 [node(a, "Gather"), node(b, "Assess"), node(c, "Decide")])
    assert status == 200, body
    base = owner.snapshot(notebook_id)
    assert [(_node_row(base, branch_id, n)["outline_order"]) for n in (a, b, c)] == [0, 1, 2]

    # Move the tail to the front. Under M3.1 a renumbers 0 -> 10 and b 1 -> 20 by
    # silent UPDATE, so only c's event is emitted and the replaying client keeps
    # a=0, b=1, c=0 — three nodes in an order the server does not have.
    status, body = owner.command(notebook_id, branch_id, [{
        "kind": "move_outline", "node_id": c, "expected_revision": 1,
        "parent_id": None, "before_node_id": a,
    }])
    assert status == 200, body
    fresh = owner.snapshot(notebook_id)
    assert fresh["seq"] == base["seq"] + 1, "a reorder is one commit"

    # The database renumbered the displaced rows; without this the test would
    # pass vacuously against a writer that never renumbered at all.
    assert _node_row(fresh, branch_id, a)["outline_order"] == 10
    assert _node_row(fresh, branch_id, b)["outline_order"] == 20
    assert _node_row(fresh, branch_id, c)["outline_order"] == 0
    branch = next(br for br in fresh["branches"] if br["branch"]["branch_id"] == branch_id)
    assert [n["node_id"] for n in branch["nodes"] if n.get("parent_id") is None] == [c, a, b]

    frames = _events(owner, notebook_id, base["seq"])["events"]
    assert len(frames) == 1, frames
    model = replay.ClientGraph(base)
    plan = model.apply_all(frames)
    assert plan["applied"] == 1 and plan["stop"] is None, plan
    assert_same_graph(model.normalized(), normalize_snapshot(fresh))
    emitted = {change["value"]["node_id"]
               for change in frames[0]["changes"] if change["kind"] == "node_upsert"}
    assert emitted == {a, b, c}, (
        "a reorder must emit every sibling whose order changed, not only the moved "
        f"node; emitted {sorted(emitted)} of {{{a}, {b}, {c}}}")

    # Named explicitly: the normalized diff above also catches it, but the field
    # that lies is what a reader needs to see.
    replayed = model.branches[branch_id]["nodes"]
    assert replayed[a]["outline_order"] == 10, (
        f"the client kept outline_order {replayed[a].get('outline_order')!r} for "
        f"{a}; the snapshot says 10, so the outline renders in the wrong order")
    assert replayed[b]["outline_order"] == 20
    assert replayed[c]["outline_order"] == 0


def test_a_snapshot_cut_between_a_delete_and_its_undo_reports_the_delete(owner, database_url):
    """[P1] Remove at seq N, undo the removal at N+1: a cut at N must not have it.

    M3.1 encoded one transition, `tombstoned = false OR updated_seq > at`, which
    cannot express "deleted then restored": after the undo the head is
    `tombstoned = false` with a later `updated_seq`, so a cut at the delete's own
    sequence returned an object that was deleted there.
    """
    created = owner.create_notebook("Delete then restore")
    notebook_id, branch_id = _ids(created)
    left, right, edge = str(uuid4()), str(uuid4()), str(uuid4())
    status, body = owner.command(notebook_id, branch_id, [
        node(left, "Payer"), node(right, "Payee"),
        {"kind": "connect_nodes", "edge_id": edge, "from_node_id": left,
         "to_node_id": right, "relation": "depends_on",
         "epistemic_status": "unknown"},
    ])
    assert status == 200, body
    alive = owner.snapshot(notebook_id)["seq"]

    status, body = owner.command(notebook_id, branch_id, [{
        "kind": "remove_edge", "edge_id": edge, "expected_revision": 1,
    }])
    assert status == 200, body
    removal_command = body["command_id"]
    deleted_at = owner.snapshot(notebook_id)["seq"]
    assert edge not in _graph_edges(owner.snapshot(notebook_id)), "the removal did not land"

    # Restore: undo the removal. Undo is a compensating revision, not a rewind.
    status, body = owner.command(notebook_id, branch_id, [{
        "kind": "undo_command", "target_command_id": removal_command,
    }])
    assert status == 200, body
    restored_at = owner.snapshot(notebook_id)["seq"]
    assert restored_at > deleted_at
    assert edge in _graph_edges(owner.snapshot(notebook_id)), (
        "the undo of the removal did not restore the edge")

    with Database(database_url).connection() as conn:
        before_delete = build_snapshot(conn, UUID(notebook_id), at_seq=alive)
        at_delete = build_snapshot(conn, UUID(notebook_id), at_seq=deleted_at)
        at_restore = build_snapshot(conn, UUID(notebook_id), at_seq=restored_at)
    assert edge in _graph_edges(before_delete)
    assert edge not in _graph_edges(at_delete), (
        "a snapshot cut at the removal's own sequence returned an object deleted "
        "there: the later undo made the head look live, and the cut read the head")
    assert edge in _graph_edges(at_restore)


def test_a_snapshot_at_a_sequence_reports_the_placement_of_that_sequence(owner, database_url):
    """[P1] `at_seq` must not report today's parent, nor today's outline order."""
    created = owner.create_notebook("Placement history")
    notebook_id, branch_id = _ids(created)
    root, sibling, nested = str(uuid4()), str(uuid4()), str(uuid4())
    status, body = owner.command(notebook_id, branch_id,
                                 [node(root, "Root"), node(sibling, "Sibling")])
    assert status == 200, body
    status, body = owner.command(notebook_id, branch_id, [node(nested, "Nested")])
    assert status == 200, body
    # Nest it under `sibling`: at the cut, `nested` is a child in the outline.
    status, body = owner.command(notebook_id, branch_id, [{
        "kind": "move_outline", "node_id": nested, "expected_revision": 1,
        "parent_id": sibling, "before_node_id": None,
    }])
    assert status == 200, body
    cut = owner.snapshot(notebook_id)["seq"]
    at_cut_live = _node_row(owner.snapshot(notebook_id), branch_id, nested)
    assert at_cut_live["parent_id"] == sibling and at_cut_live["outline_order"] == 0

    # Now change placement only, after the cut: pull `nested` out to the tail of
    # the roots. That renumbers `sibling` from 1 to 10 and leaves `nested` last.
    status, body = owner.command(notebook_id, branch_id, [{
        "kind": "move_outline", "node_id": nested, "expected_revision": 2,
        "parent_id": None, "before_node_id": None,
    }])
    assert status == 200, body
    now = _node_row(owner.snapshot(notebook_id), branch_id, nested)
    assert now.get("parent_id") is None and now["outline_order"] == 20
    assert _node_row(owner.snapshot(notebook_id), branch_id, sibling)["outline_order"] == 10

    with Database(database_url).connection() as conn:
        earlier = build_snapshot(conn, UUID(notebook_id), at_seq=cut)
    at_cut = _node_row(earlier, branch_id, nested)
    assert at_cut.get("parent_id") == sibling, (
        f"a snapshot cut at seq {cut} reported parent {at_cut.get('parent_id')!r} "
        f"for a node nested under {sibling} there: that is the parent it has now, "
        "not the one it had then")
    assert at_cut["outline_order"] == 0, (
        f"the cut reported outline_order {at_cut['outline_order']!r}; it was 0 at "
        f"seq {cut} and only became {now['outline_order']} afterwards")
    # The sibling's order is historical too: it was renumbered after the cut.
    assert _node_row(earlier, branch_id, sibling)["outline_order"] == 1
    assert _node_row(earlier, branch_id, root)["outline_order"] == 0
    # `branch_state` sorts the branch by exactly these values, so a cut that
    # reported today's numbers would render today's order.
    cut_branch = next(b for b in earlier["branches"]
                      if b["branch"]["branch_id"] == branch_id)
    live_branch = next(b for b in owner.snapshot(notebook_id)["branches"]
                       if b["branch"]["branch_id"] == branch_id)
    assert sorted(n["outline_order"] for n in cut_branch["nodes"]) == [0, 0, 1], (
        "the historical branch was sorted by today's outline_order: "
        f"{[(n['node_id'], n['outline_order']) for n in cut_branch['nodes']]}")
    assert sorted(n["outline_order"] for n in live_branch["nodes"]) == [0, 10, 20]


def test_a_fork_pins_nesting_it_had_at_its_base_sequence(owner):
    """[P1] Reviewer's case (a): nested at 3, moved to root at 4, forked at 3.

    M3.1 back-filled parent/order from the live head filtered by
    `updated_seq <= base_seq`. Nesting at 3 then re-rooting at 4 leaves the head at
    seq 4, so the filter matched nothing and the fork of seq 3 came back with
    `parent_id = None` for both nodes: the fork rendered flat.
    """
    created = owner.create_notebook("Nesting fork")
    notebook_id, branch_id = _ids(created)
    parent, child = str(uuid4()), str(uuid4())
    status, body = owner.command(notebook_id, branch_id,
                                 [node(parent, "Parent"), node(child, "Child")])
    assert status == 200, body
    status, body = owner.command(notebook_id, branch_id, [{
        "kind": "move_outline", "node_id": child, "expected_revision": 1,
        "parent_id": parent, "before_node_id": None,
    }])
    assert status == 200, body
    base_seq = owner.snapshot(notebook_id)["seq"]
    assert _node_row(owner.snapshot(notebook_id), branch_id, child)["parent_id"] == parent

    # After the fork point: put the child back at the root.
    status, body = owner.command(notebook_id, branch_id, [{
        "kind": "move_outline", "node_id": child, "expected_revision": 2,
        "parent_id": None, "before_node_id": None,
    }])
    assert status == 200, body
    assert _node_row(owner.snapshot(notebook_id), branch_id, child).get("parent_id") is None

    new_branch = str(uuid4())
    status, body = owner.command(notebook_id, branch_id, [{
        "kind": "fork_branch", "new_branch_id": new_branch,
        "name": "Still nested", "base_seq": base_seq,
    }])
    assert status == 200, body

    snapshot = owner.snapshot(notebook_id)
    forked = next(b for b in snapshot["branches"]
                  if b["branch"]["branch_id"] == new_branch)
    forked_nodes = {n["node_id"]: n for n in forked["nodes"]}
    assert set(forked_nodes) == {parent, child}, (
        f"the fork of seq {base_seq} contains {sorted(forked_nodes)}; both nodes "
        "existed then, so a fork that drops one has lost the placement it was "
        "pinning")
    forked_child = forked_nodes[child]
    assert forked_child.get("parent_id") == parent, (
        f"the fork of seq {base_seq} reports parent {forked_child.get('parent_id')!r} "
        f"for a node nested under {parent} at the fork point: the fork renders flat")
    assert forked_nodes[parent].get("parent_id") is None
    # The fork's head must record that hierarchy too, not just its snapshot: a
    # node can only be placed beside `child` inside the fork if `child` is known
    # there as a child of `parent`. A flat fork cannot express the arrangement it
    # was created to preserve.
    added = str(uuid4())
    status, body = owner.command(notebook_id, new_branch, [
        node(added, "Added after the fork"),
        {"kind": "move_outline", "node_id": added, "expected_revision": 1,
         "parent_id": parent, "before_node_id": child},
    ])
    assert status == 200, (
        "a node could not be placed beside the one nested at the fork point: the "
        f"fork's own head lost its containment. {body}")
    # The parent branch keeps its own later placement.
    assert _node_row(snapshot, branch_id, child).get("parent_id") is None


def test_a_fork_does_not_import_placement_written_after_its_base_sequence(owner):
    """[P1] Reviewer's case (b): created at 2, reordered at 3, forked at 2.

    The fork of seq 2 must show orders 0 and 1, not 10/20 from a reorder at seq 3,
    and not `None` (which is what M3.1 produced when the head had already moved).
    """
    created = owner.create_notebook("Reorder fork")
    notebook_id, branch_id = _ids(created)
    a, b = str(uuid4()), str(uuid4())
    status, body = owner.command(notebook_id, branch_id,
                                 [node(a, "Alpha"), node(b, "Beta")])
    assert status == 200, body
    base_seq = owner.snapshot(notebook_id)["seq"]
    assert [_node_row(owner.snapshot(notebook_id), branch_id, n)["outline_order"]
            for n in (a, b)] == [0, 1]

    # After the fork point: swap them. `b` moves to the head, `a` renumbers to 10.
    status, body = owner.command(notebook_id, branch_id, [{
        "kind": "move_outline", "node_id": b, "expected_revision": 1,
        "parent_id": None, "before_node_id": a,
    }])
    assert status == 200, body
    assert [_node_row(owner.snapshot(notebook_id), branch_id, n)["outline_order"]
            for n in (a, b)] == [10, 0]

    new_branch = str(uuid4())
    status, body = owner.command(notebook_id, branch_id, [{
        "kind": "fork_branch", "new_branch_id": new_branch,
        "name": "Before the swap", "base_seq": base_seq,
    }])
    assert status == 200, body

    forked = next(b for b in owner.snapshot(notebook_id)["branches"]
                  if b["branch"]["branch_id"] == new_branch)
    forked_nodes = {n["node_id"]: n for n in forked["nodes"]}
    assert set(forked_nodes) == {a, b}
    orders = {node_id: forked_nodes[node_id].get("outline_order") for node_id in (a, b)}
    assert orders == {a: 0, b: 1}, (
        f"the fork of seq {base_seq} reports outline orders {orders}; they were "
        "{a: 0, b: 1} then, and the swap to (10, 0) happened after the fork point")
    # The live branch is unchanged: reading the past did not rewrite the present.
    live = {node_id: _node_row(owner.snapshot(notebook_id), branch_id, node_id)
            for node_id in (a, b)}
    assert [live[a]["outline_order"], live[b]["outline_order"]] == [10, 0]
