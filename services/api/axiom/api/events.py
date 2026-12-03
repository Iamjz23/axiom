"""Cursor-based durable replay.

The notebook sequence is notebook-wide, gapless while retained, and owned by the
writer. A cursor names the last sequence the client has **applied** to its model;
the server never advances it on a client's behalf, and a socket receipt is not an
application. This module owns four things the route used to improvise:

* the retention floor, and the snapshot-recovery guidance returned when a cursor
  has fallen behind it (`410 cursor_expired`, never a silent 0);
* contiguous ordered pages, with a head read *after* the rows so `head_seq` can
  never be smaller than a sequence the page already contains;
* SSE frames: durable events carry `id` + `event: notebook_event`; transient run
  progress carries an `event:` name but never an `id`; heartbeats are comments.
  A transient frame can therefore never consume a sequence or move a cursor;
* `ClientGraph`, a reference reducer that mirrors `apps/web/src/sync/model.ts` so
  an acceptance test can compare a replayed graph with a fresh snapshot without
  a browser. The TypeScript reducer is pinned by the web unit suite.
"""

from __future__ import annotations

import asyncio
import json
from dataclasses import dataclass
from typing import Any, AsyncIterator, Awaitable, Callable
from uuid import UUID

from psycopg import Connection

from ..domain.errors import cursor_expired, invalid_request
from ..storage.snapshots import normalize_snapshot

DEFAULT_PAGE_LIMIT = 500
DURABLE_EVENT = "notebook_event"


@dataclass(frozen=True)
class ReplayPage:
    """One contiguous slice of the durable log, plus the sequence it lives at."""

    after: int
    head_seq: int
    retained_from_seq: int
    events: list[dict[str, Any]]

    @property
    def last_seq(self) -> int:
        return int(self.events[-1]["seq"]) if self.events else self.after

    @property
    def has_more(self) -> bool:
        """True when a bounded page stopped short of the head the caller must reach."""
        return self.last_seq < self.head_seq


def event_json(row: dict[str, Any]) -> dict[str, Any]:
    return {
        "schema_version": 1,
        "notebook_id": str(row["notebook_id"]),
        "branch_id": str(row["branch_id"]),
        "seq": int(row["seq"]),
        "event_kind": row["event_kind"],
        "command_id": str(row["command_id"]) if row["command_id"] else None,
        "run_id": str(row["run_id"]) if row["run_id"] else None,
        "actor_kind": row["actor_kind"],
        "actor_id": str(row["actor_id"]),
        "recorded_at": row["recorded_at"].isoformat().replace("+00:00", "Z"),
        "changes": row["changes"],
    }


def retained_from_seq(conn: Connection, notebook_id: UUID, head: int | None = None) -> int:
    """First sequence still replayable.

    When the log is empty every event has been pruned, so only the current head
    is a resumable cursor and `head + 1` is the honest floor. `MIN(seq)` is the
    retention window: no bookkeeping row can drift from the rows themselves.
    """
    row = conn.execute(
        "SELECT min(seq) AS floor FROM notebook_events WHERE notebook_id = %s",
        (notebook_id,),
    ).fetchone()
    floor = row["floor"] if row else None
    if floor is None:
        return (head if head is not None else _head(conn, notebook_id)) + 1
    return int(floor)


def _head(conn: Connection, notebook_id: UUID) -> int:
    row = conn.execute(
        "SELECT head_seq FROM notebooks WHERE notebook_id = %s", (notebook_id,)
    ).fetchone()
    return int(row["head_seq"])


def require_resumable(conn: Connection, notebook_id: UUID, after: int) -> int:
    """Validate one cursor before any page or SSE header is produced.

    Returns the notebook head. Raises 400 for a malformed/ahead cursor and 410
    with snapshot guidance for one that predates retention. A cursor equal to
    `retained_from - 1` is still resumable: the next event is the first retained
    one, and no sequence in between is missing.
    """
    if after < 0:
        raise invalid_request("cursor must be zero or a positive sequence")
    head = _head(conn, notebook_id)
    if after > head:
        raise invalid_request(
            f"cursor {after} is ahead of the notebook head {head}; "
            "resume from a sequence you have actually received"
        )
    floor = retained_from_seq(conn, notebook_id, head)
    if after + 1 < floor:
        raise cursor_expired(str(notebook_id), after, floor, head)
    return head


def read_page(conn: Connection, notebook_id: UUID, after: int,
              limit: int = DEFAULT_PAGE_LIMIT) -> ReplayPage:
    """Read `seq > after` in ascending order and a head that is never behind it.

    The rows are read first on purpose. Reading `head_seq` first and the rows
    second lets a commit land in between, so the page can contain a sequence
    greater than the head it reports; a client trusting that head would believe
    it had caught up while holding an event the server says does not exist.
    Reading the rows first and taking `max(head, last_seq)` makes the pair
    monotone under concurrent commits.
    """
    if limit < 1:
        raise invalid_request("limit must be positive")
    rows = conn.execute(
        """SELECT * FROM notebook_events
           WHERE notebook_id = %s AND seq > %s
           ORDER BY seq LIMIT %s""",
        (notebook_id, after, limit),
    ).fetchall()
    events = [event_json(r) for r in rows]
    head = max(_head(conn, notebook_id), int(events[-1]["seq"]) if events else after)
    return ReplayPage(after=after, head_seq=head,
                      retained_from_seq=retained_from_seq(conn, notebook_id, head),
                      events=events)


def prune_events(conn: Connection, notebook_id: UUID, keep_from_seq: int) -> int:
    """Drop events below `keep_from_seq`; the retention window moves forward.

    The outbox row is removed by its foreign key in the same statement. Pruning is
    an operator action, never a substitute for a snapshot: a cursor below the new
    floor is told to recover from a snapshot rather than served a hole.
    """
    if keep_from_seq < 1:
        raise invalid_request("keep_from_seq must be at least 1")
    result = conn.execute(
        "DELETE FROM notebook_events WHERE notebook_id = %s AND seq < %s",
        (notebook_id, keep_from_seq),
    )
    return result.rowcount or 0


def progress_snapshot(conn: Connection, notebook_id: UUID) -> dict[str, Any]:
    """Transient view of in-flight runs. Never persisted, never sequenced.

    This is the only channel for "a run is working": it is derived from live
    rows, carries no `seq`, and is not an Event. A dropped progress frame costs a
    later refresh of a progress bar, never a graph change.
    """
    rows = conn.execute(
        """SELECT r.run_id, r.state,
                  count(s.step_id) FILTER (
                      WHERE s.status IN ('done', 'failed', 'skipped')) AS steps_done,
                  count(s.step_id) AS steps_total
           FROM runs r
           LEFT JOIN run_steps s
             ON s.notebook_id = r.notebook_id AND s.run_id = r.run_id
           WHERE r.notebook_id = %s AND r.state IN ('queued', 'running')
           GROUP BY r.run_id, r.state
           ORDER BY r.run_id""",
        (notebook_id,),
    ).fetchall()
    return {
        "schema_version": 1,
        "notebook_id": str(notebook_id),
        "kind": "run_progress",
        "runs": [
            {
                "run_id": str(row["run_id"]),
                "state": row["state"],
                "steps_done": int(row["steps_done"]),
                "steps_total": int(row["steps_total"]),
            }
            for row in rows
        ],
    }


def durable_frame(event: dict[str, Any]) -> str:
    """A committed change: the only frame allowed to carry a sequence id."""
    return (f"id: {int(event['seq'])}\n"
            f"event: {DURABLE_EVENT}\n"
            f"data: {json.dumps(event, separators=(',', ':'))}\n\n")


def progress_frame(payload: dict[str, Any]) -> str:
    """Transient progress: deliberately no `id`, so no client can advance on it."""
    return (f"event: progress\n"
            f"data: {json.dumps(payload, separators=(',', ':'))}\n\n")


def heartbeat_frame(cursor: int) -> str:
    """A comment frame. Comments are ignored by EventSource parsers."""
    return f": heartbeat seq={cursor}\n\n"


async def replay_frames(
    *,
    after: int,
    load: Callable[[int], tuple[list[dict[str, Any]], int]],
    notebook_id: str = "",
    load_progress: Callable[[], list[dict[str, Any]] | dict[str, Any]] | None = None,
    is_disconnected: Callable[[], Awaitable[bool]] | None = None,
    sleep: Callable[[float], Awaitable[None]] = asyncio.sleep,
    poll_seconds: float = 0.25,
    heartbeat_seconds: float = 15.0,
    progress_seconds: float = 1.0,
    stop_after_idle_polls: int | None = None,
) -> AsyncIterator[str]:
    """Replay to the head, then tail. Shared by the route and the acceptance test.

    `load(cursor)` returns `(events, head)` and is required to be ordered and
    contiguous. A page that does not reach the head is drained before the loop
    sleeps, so a writer publishing faster than the poll interval cannot make the
    stream fall permanently behind. Progress and heartbeats are emitted only
    while idle and never move `cursor`.
    """
    cursor = after
    idle = 0.0
    until_progress = progress_seconds
    last_progress: str | None = None
    idle_polls = 0
    while True:
        if is_disconnected is not None and await is_disconnected():
            break
        events, _ = load(cursor)
        if events:
            for event in events:
                cursor = int(event["seq"])
                yield durable_frame(event)
            idle = 0.0
            until_progress = progress_seconds
            # Drain to the head before sleeping; a writer publishing faster than
            # the poll interval must not make the stream fall permanently behind.
            # `sleep(0)` yields to the loop without adding latency.
            await sleep(0)
            continue
        idle += poll_seconds
        until_progress -= poll_seconds
        if load_progress is not None and until_progress <= 0:
            until_progress = progress_seconds
            progress = load_progress()
            if isinstance(progress, dict):
                payload = progress
            else:
                payload = {
                    "schema_version": 1,
                    "notebook_id": notebook_id,
                    "kind": "run_progress",
                    "runs": progress,
                }
            key = json.dumps(payload, sort_keys=True, default=str)
            if payload.get("runs") and key != last_progress:
                last_progress = key
                yield progress_frame(payload)
        if idle >= heartbeat_seconds:
            idle = 0.0
            yield heartbeat_frame(cursor)
        await sleep(poll_seconds)
        idle_polls += 1
        if stop_after_idle_polls is not None and idle_polls >= stop_after_idle_polls:
            break


# --------------------------------------------------------------------------
# Reference reducer — mirrors apps/web/src/sync/model.ts
# --------------------------------------------------------------------------

class ClientGraph:
    """The durable half of the client model, for normalized-state comparison.

    Rules, kept identical to the TypeScript reducer:
      * `seq <= cursor` is a duplicate and changes nothing;
      * `seq != cursor + 1` is a gap; application stops and a snapshot is needed;
      * a `refresh_snapshot` change is a structural event; application stops;
      * every other change replaces a whole row or removes it, so replaying the
        same event twice cannot double-apply anything.
    """

    def __init__(self, snapshot: dict[str, Any]) -> None:
        self.notebook_id = snapshot["notebook_id"]
        self.title = snapshot["title"]
        self.seq = int(snapshot["seq"])
        self.branches: dict[str, dict[str, Any]] = {}
        for state in snapshot["branches"]:
            header = state["branch"]
            self.branches[header["branch_id"]] = {
                "branch": dict(header),
                "nodes": {n["node_id"]: dict(n) for n in state["nodes"]},
                "edges": {e["edge_id"]: dict(e) for e in state["edges"]},
                "proposals": {p["proposal_id"]: dict(p) for p in state["proposals"]},
                "layouts": {
                    f"{row['node_id']}|{row['view_id']}|{row['device_id']}": dict(row)
                    for row in state["layouts"]
                },
            }
        self.runs: dict[str, dict[str, Any]] = {
            r["run_id"]: dict(r) for r in snapshot["runs"]
        }
        self.stale = False

    def apply(self, event: dict[str, Any]) -> str:
        seq = int(event["seq"])
        if seq <= self.seq:
            return "duplicate"
        if self.stale or seq != self.seq + 1:
            self.stale = True
            return "gap"
        branch_id = event["branch_id"]
        branch = self.branches.get(branch_id) or {
            "branch": {"branch_id": branch_id, "name": "branch",
                       "parent_branch_id": None, "base_seq": None},
            "nodes": {}, "edges": {}, "proposals": {}, "layouts": {},
        }
        self.seq = seq
        for change in event["changes"]:
            kind = change["kind"]
            if kind == "node_upsert":
                branch["nodes"][change["value"]["node_id"]] = change["value"]
            elif kind == "edge_upsert":
                branch["edges"][change["value"]["edge_id"]] = change["value"]
            elif kind == "proposal_upsert":
                branch["proposals"][change["value"]["proposal_id"]] = change["value"]
            elif kind == "layout_upsert":
                row = change["value"]
                branch["layouts"][f"{row['node_id']}|{row['view_id']}|{row['device_id']}"] = row
            elif kind == "run_upsert":
                self.runs[change["value"]["run_id"]] = change["value"]
            elif kind == "remove_object":
                if change["object_type"] == "node":
                    branch["nodes"].pop(change["object_id"], None)
                elif change["object_type"] == "edge":
                    branch["edges"].pop(change["object_id"], None)
                else:
                    branch["proposals"].pop(change["object_id"], None)
            elif kind == "remove_layout":
                branch["layouts"].pop(
                    f"{change['node_id']}|{change['view_id']}|{change['device_id']}", None)
            elif kind == "refresh_snapshot":
                self.branches[branch_id] = branch
                self.stale = True
                return "refresh"
            else:  # pragma: no cover - the contract enumerates every kind
                raise ValueError(f"unknown change kind {kind!r}")
        self.branches[branch_id] = branch
        return "applied"

    def plan(self, events: list[dict[str, Any]]) -> dict[str, Any]:
        """Decide what a page may apply, without touching the model.

        Mirrors `planCatchUp` in `apps/web/src/sync/event_cursor.ts`: duplicates
        are dropped, the contiguous prefix is applied, and a hole stops the page
        without applying anything beyond it. Planning before applying is what
        keeps a dropped frame from leaving the model stale.
        """
        cursor = self.seq
        apply: list[dict[str, Any]] = []
        duplicates = 0
        gap: dict[str, int] | None = None
        for event in events:
            seq = int(event["seq"])
            if seq <= cursor:
                duplicates += 1
                continue
            if seq != cursor + 1:
                gap = {"expected": cursor + 1, "saw": seq}
                break
            apply.append(event)
            cursor = seq
        return {"apply": apply, "duplicates": duplicates, "gap": gap,
                "cursor": cursor}

    def apply_page(self, events: list[dict[str, Any]]) -> dict[str, Any]:
        plan = self.plan(events)
        applied = 0
        stop: str | None = None
        for event in plan["apply"]:
            result = self.apply(event)
            if result == "applied":
                applied += 1
                continue
            if result != "duplicate":
                stop = result
            break
        return {"applied": applied, "duplicates": plan["duplicates"],
                "gap": plan["gap"],
                "stop": stop or ("gap" if plan["gap"] else None),
                "seq": self.seq}

    def apply_all(self, events: list[dict[str, Any]]) -> dict[str, Any]:
        applied = duplicates = 0
        stop: str | None = None
        for event in events:
            result = self.apply(event)
            if result == "applied":
                applied += 1
            elif result == "duplicate":
                duplicates += 1
            else:
                stop = result
                break
        return {"applied": applied, "duplicates": duplicates, "stop": stop,
                "seq": self.seq}

    def to_snapshot(self) -> dict[str, Any]:
        states = []
        for branch in self.branches.values():
            states.append({
                "branch": branch["branch"],
                "nodes": sorted(branch["nodes"].values(),
                                key=lambda n: (n.get("outline_order", 10**9),
                                               n["node_id"])),
                "edges": sorted(branch["edges"].values(), key=lambda e: e["edge_id"]),
                "proposals": sorted(branch["proposals"].values(),
                                    key=lambda p: p["proposal_id"]),
                "layouts": sorted(branch["layouts"].values(),
                                  key=lambda r: (r["node_id"], r["view_id"],
                                                 r["device_id"])),
            })
        return {
            "schema_version": 1,
            "notebook_id": self.notebook_id,
            "title": self.title,
            "seq": self.seq,
            "branches": states,
            "runs": sorted(self.runs.values(), key=lambda r: r["run_id"]),
        }

    def normalized(self) -> dict[str, Any]:
        return normalize_snapshot(self.to_snapshot())
