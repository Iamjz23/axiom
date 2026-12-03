"""Durable leases: one worker owns a step, and everyone else is fenced out.

A lease is a row, not a process. `runs.lease_fence` is bumped every time the run
is handed to a worker and again when it is cancelled, so a worker that was
suspended, restarted or simply slow holds a token that can never be reissued.
`assert_writable` re-reads that row *inside the write transaction*: the graph
writer and the ledger are only reached by a worker whose fence, cancel
generation and reservation are all still live.

The fence is per run. Two different runs can legitimately hold fence 1 at the
same time (a fresh run, and the child of a resume), which is why every check is
keyed on `(notebook_id, run_id, fence, cancel_generation)` and never on the
fence integer alone.
"""

from __future__ import annotations

from dataclasses import dataclass, field
from datetime import datetime, timezone
from typing import Any
from uuid import UUID

from psycopg import Connection

from ..domain.errors import AxiomError

LEASE_SECONDS = 30
RUNNABLE_STATES = ("queued", "running")


def _now() -> datetime:
    return datetime.now(timezone.utc)


@dataclass
class ClaimedRun:
    notebook_id: UUID
    run_id: UUID
    step_id: UUID | None
    branch_id: UUID
    owner_id: UUID
    fence: int
    cancel_generation: int
    objective: str
    action: str
    scope_kind: str
    selected_node_ids: list[str]
    user_text: str | None
    input_seq: int
    provider: str
    model: str | None
    budget: dict[str, int]
    reservation: int
    worker_id: str = ""
    attempts: int = 0
    lease_expires_at: datetime | None = None

    @property
    def token(self) -> tuple[UUID, UUID, int, int]:
        """The identity a write must present: run, step, fence, cancel generation."""
        return (self.notebook_id, self.run_id, self.fence, self.cancel_generation)


class FencingError(AxiomError):
    """A worker tried to write with a lease that is no longer current."""

    def __init__(self, message: str) -> None:
        super().__init__("revision_conflict", message, status=409,
                         recovery_action="stop_worker")


def claim_run(conn: Connection, *, worker_id: str, run_id: str | None = None,
              lease_seconds: int | None = None) -> ClaimedRun | None:
    """Claim one runnable run with an expiring lease and a fresh fence.

    A run whose lease expired is reclaimable: its `running` step is returned to
    `pending` and the fence is bumped, so the crashed worker's token dies at the
    same moment the new one is minted. That is what makes a restart safe rather
    than a duplicate.
    """
    seconds = LEASE_SECONDS if lease_seconds is None else int(lease_seconds)
    row = conn.execute(
        """SELECT r.*, l.ledger_id, l.reservation_microusd
           FROM runs r
           JOIN usage_ledger l
             ON l.notebook_id = r.notebook_id AND l.run_id = r.run_id
            AND l.state = 'reserved'
           WHERE r.state IN ('queued', 'running')
             AND r.next_eligible_at <= now()
             AND (r.lease_expires_at IS NULL OR r.lease_expires_at < now())
             AND (%(run_id)s::uuid IS NULL OR r.run_id = %(run_id)s::uuid)
           ORDER BY r.created_at
           LIMIT 1
           FOR UPDATE OF r SKIP LOCKED""",
        {"run_id": run_id},
    ).fetchone()
    if row is None:
        return None

    # An abandoned step belongs to the worker that lost the lease, not to the one
    # presenting the new lease. Hand it back before choosing what to run.
    conn.execute(
        """UPDATE run_steps
           SET status = 'pending', lease_expires_at = NULL, updated_at = now()
           WHERE notebook_id = %s AND run_id = %s AND status = 'running'
             AND (lease_expires_at IS NULL OR lease_expires_at < now())""",
        (row["notebook_id"], row["run_id"]),
    )

    fence = int(row["lease_fence"]) + 1
    updated = conn.execute(
        """UPDATE runs
           SET state = 'running', lease_fence = %s,
               lease_expires_at = now() + make_interval(secs => %s),
               revision = revision + 1, updated_at = now()
           WHERE notebook_id = %s AND run_id = %s
           RETURNING *""",
        (fence, seconds, row["notebook_id"], row["run_id"]),
    ).fetchone()
    step = conn.execute(
        """UPDATE run_steps
           SET status = 'running', lease_fence = %s,
               lease_expires_at = now() + make_interval(secs => %s),
               attempts = attempts + 1, updated_at = now()
           WHERE (notebook_id, run_id, step_id) = (
                 SELECT notebook_id, run_id, step_id FROM run_steps
                 WHERE notebook_id = %s AND run_id = %s AND status = 'pending'
                 ORDER BY ordinal
                 LIMIT 1)
           RETURNING *""",
        (fence, seconds, row["notebook_id"], row["run_id"]),
    ).fetchone()

    from .runs import _emit_run_event  # local: runs.py imports this module

    _emit_run_event(conn, updated, actor_id=row["owner_id"], actor_kind="worker",
                    command_id=None, event_kind="run_updated")
    return ClaimedRun(
        notebook_id=row["notebook_id"], run_id=row["run_id"],
        step_id=step["step_id"] if step else None,
        branch_id=row["branch_id"], owner_id=row["owner_id"], fence=fence,
        cancel_generation=int(row["cancel_generation"]),
        objective=row["objective"], action=row["action"],
        scope_kind=row["scope_kind"],
        selected_node_ids=list(row["selected_node_ids"] or []),
        user_text=row["user_text"], input_seq=int(row["input_seq"]),
        provider=row["provider"], model=row["model"], budget=row["budget"],
        reservation=int(row["reservation_microusd"]),
        worker_id=worker_id,
        attempts=int(step["attempts"]) if step else 0,
        lease_expires_at=updated["lease_expires_at"],
    )


def assert_lease(conn: Connection, claimed: ClaimedRun, fence: int | None = None) -> dict[str, Any]:
    """Re-read the run inside the write transaction and refuse a stale worker.

    Four things must still be true at write time: this exact run, this exact
    fence, this exact cancel generation, and a lease that has not expired. Any
    one of them failing means the work in hand is a duplicate or a resurrection.
    """
    expected = claimed.fence if fence is None else int(fence)
    row = conn.execute(
        "SELECT * FROM runs WHERE notebook_id = %s AND run_id = %s FOR UPDATE",
        (claimed.notebook_id, claimed.run_id),
    ).fetchone()
    if row is None:
        raise FencingError("run disappeared")
    if int(row["lease_fence"]) != expected:
        raise FencingError(
            f"lease {expected} is stale: run {claimed.run_id} is held at fence "
            f"{row['lease_fence']}")
    if int(row["cancel_generation"]) != claimed.cancel_generation:
        raise FencingError(
            f"run {claimed.run_id} was cancelled after this step started "
            f"(cancel generation {claimed.cancel_generation} -> "
            f"{row['cancel_generation']}); refusing to publish")
    if row["lease_expires_at"] is None or row["lease_expires_at"] < _now():
        raise FencingError("lease expired; refusing to publish")
    if row["state"] != "running":
        raise FencingError(f"run is {row['state']}, not running")
    return dict(row)


def assert_writable(conn: Connection, claimed: ClaimedRun) -> dict[str, Any]:
    """The graph-writer guard: lease, cancel generation and reservation at once.

    Cancellation releases the reservation and bumps the generation in the same
    transaction, so a worker that passes the lease check but whose reservation is
    gone is still refused. Two independent fences, both keyed on this run.
    """
    row = assert_lease(conn, claimed, claimed.fence)
    ledger = conn.execute(
        """SELECT state FROM usage_ledger
           WHERE notebook_id = %s AND run_id = %s
           ORDER BY created_at DESC LIMIT 1""",
        (claimed.notebook_id, claimed.run_id),
    ).fetchone()
    if ledger is None or ledger["state"] != "reserved":
        raise FencingError(
            f"the reservation for run {claimed.run_id} is "
            f"{ledger['state'] if ledger else 'missing'}, not reserved; "
            "a released reservation cannot publish")
    return row


def renew_lease(conn: Connection, claimed: ClaimedRun,
                lease_seconds: int | None = None) -> datetime:
    """Extend a live lease. A worker that lost it must stop, not continue."""
    seconds = LEASE_SECONDS if lease_seconds is None else int(lease_seconds)
    row = conn.execute(
        """UPDATE runs
           SET lease_expires_at = now() + make_interval(secs => %s), updated_at = now()
           WHERE notebook_id = %s AND run_id = %s AND lease_fence = %s
             AND cancel_generation = %s AND state = 'running'
           RETURNING lease_expires_at""",
        (seconds, claimed.notebook_id, claimed.run_id, claimed.fence,
         claimed.cancel_generation),
    ).fetchone()
    if row is None:
        raise FencingError(
            f"cannot renew lease {claimed.fence} on run {claimed.run_id}: it is no "
            "longer the current holder")
    conn.execute(
        """UPDATE run_steps
           SET lease_expires_at = now() + make_interval(secs => %s), updated_at = now()
           WHERE notebook_id = %s AND run_id = %s AND step_id = %s
             AND lease_fence = %s""",
        (seconds, claimed.notebook_id, claimed.run_id, claimed.step_id,
         claimed.fence),
    )
    claimed.lease_expires_at = row["lease_expires_at"]
    return row["lease_expires_at"]


def release_lease(conn: Connection, claimed: ClaimedRun) -> None:
    """Drop the lease only if this worker is still the holder."""
    conn.execute(
        """UPDATE runs SET lease_expires_at = NULL, updated_at = now()
           WHERE notebook_id = %s AND run_id = %s AND lease_fence = %s""",
        (claimed.notebook_id, claimed.run_id, claimed.fence),
    )
    if claimed.step_id is not None:
        conn.execute(
            """UPDATE run_steps SET lease_expires_at = NULL, updated_at = now()
               WHERE notebook_id = %s AND run_id = %s AND step_id = %s
                 AND lease_fence = %s""",
            (claimed.notebook_id, claimed.run_id, claimed.step_id, claimed.fence),
        )
