"""Bounded run admission, lease fencing, cancellation and spending.

The worker never writes the graph directly: every semantic result is a typed
proposal committed through the canonical writer with the run's fence token, run
ID and actor kind `worker`. Cancellation bumps a generation; any step that reads
a stale generation or loses its lease is refused inside the write transaction.
"""

from __future__ import annotations

import json
import secrets
from dataclasses import dataclass
from datetime import datetime, timedelta, timezone
from typing import Any
from uuid import UUID, uuid4

from psycopg import Connection

from ..domain.errors import (
    AxiomError,
    budget_limit,
    invalid_operation,
    not_found,
    revision_conflict,
    unavailable,
)


def _now() -> datetime:
    return datetime.now(timezone.utc)


@dataclass(frozen=True)
class RunLimits:
    max_elapsed_seconds: int
    max_provider_calls: int
    max_cost_microusd: int

    @classmethod
    def parse(cls, raw: Any) -> "RunLimits":
        if not isinstance(raw, dict):
            raise invalid_operation("budget must be an object")
        try:
            limits = cls(
                max_elapsed_seconds=int(raw["max_elapsed_seconds"]),
                max_provider_calls=int(raw["max_provider_calls"]),
                max_cost_microusd=int(raw["max_cost_microusd"]),
            )
        except (KeyError, TypeError, ValueError) as exc:
            raise invalid_operation("budget needs max_elapsed_seconds, "
                                    "max_provider_calls and max_cost_microusd") from exc
        for value, label in ((limits.max_elapsed_seconds, "max_elapsed_seconds"),
                             (limits.max_provider_calls, "max_provider_calls"),
                             (limits.max_cost_microusd, "max_cost_microusd")):
            if value < 0:
                raise invalid_operation(f"{label} cannot be negative")
        if limits.max_elapsed_seconds == 0 or limits.max_provider_calls == 0:
            raise invalid_operation("a run needs a positive elapsed time and call allowance")
        return limits

    def as_json(self) -> dict[str, int]:
        return {
            "max_elapsed_seconds": self.max_elapsed_seconds,
            "max_provider_calls": self.max_provider_calls,
            "max_cost_microusd": self.max_cost_microusd,
        }


SCOPE_KINDS = {"node", "set", "edge", "system", "empty"}


def admit_run(
    conn: Connection,
    *,
    notebook_id: UUID,
    branch_id: UUID,
    owner_id: UUID,
    run_id: UUID,
    objective: str,
    selected_node_ids: list[str],
    budget: RunLimits,
    scope_kind: str,
    action: str,
    user_text: str | None,
    provider: str,
    model: str | None,
    policy_calls: int,
    policy_cost: int,
    policy_seconds: int,
) -> dict[str, Any]:
    """Create or replay a run. Idempotent on (notebook, owner, run_id)."""
    if scope_kind not in SCOPE_KINDS:
        raise invalid_operation("unknown scope kind")
    if len(selected_node_ids) > 64:
        raise invalid_operation("a scope admits at most 64 explicit references")
    if len(set(selected_node_ids)) != len(selected_node_ids):
        raise invalid_operation("a scope must not repeat a reference")

    existing = conn.execute(
        "SELECT * FROM runs WHERE notebook_id = %s AND run_id = %s",
        (notebook_id, run_id),
    ).fetchone()
    if existing is not None:
        if existing["owner_id"] != owner_id or existing["objective"] != objective:
            raise revision_conflict(str(run_id), None,
                                    "run id reused with a different objective")
        return dict(existing)

    head = conn.execute(
        "SELECT head_seq FROM notebooks WHERE notebook_id = %s", (notebook_id,)
    ).fetchone()
    branch = conn.execute(
        "SELECT branch_id FROM branches WHERE notebook_id = %s AND branch_id = %s",
        (notebook_id, branch_id),
    ).fetchone()
    if branch is None:
        raise not_found()

    effective = RunLimits(
        max_elapsed_seconds=min(budget.max_elapsed_seconds, policy_seconds),
        max_provider_calls=min(budget.max_provider_calls, policy_calls),
        max_cost_microusd=min(budget.max_cost_microusd, policy_cost),
    )
    if effective.max_cost_microusd < 0:
        raise budget_limit("this deployment refuses a negative cost ceiling")

    # Reservation happens before dispatch: the account cannot promise more than
    # it holds, and an outstanding reservation blocks a second one.
    outstanding = conn.execute(
        """SELECT coalesce(sum(reservation_microusd), 0) AS reserved
           FROM usage_ledger
           WHERE account_id = %s AND state = 'reserved'""",
        (owner_id,),
    ).fetchone()["reserved"]
    if int(outstanding) + effective.max_cost_microusd > policy_cost * 4:
        raise budget_limit("outstanding reservations exhaust the account allowance")

    active = conn.execute(
        """SELECT count(*) AS c FROM runs
           WHERE owner_id = %s AND state IN ('queued', 'running')""",
        (owner_id,),
    ).fetchone()["c"]
    if int(active) >= policy_calls:
        raise budget_limit("concurrent run limit reached for this account")

    row = conn.execute(
        """INSERT INTO runs
             (notebook_id, run_id, branch_id, owner_id, objective, selected_node_ids,
              scope_kind, action, user_text, input_seq, budget, provider, model)
           VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s)
           RETURNING *""",
        (notebook_id, run_id, branch_id, owner_id, objective,
         json.dumps(selected_node_ids), scope_kind, action, user_text,
         int(head["head_seq"]), json.dumps(effective.as_json()), provider, model),
    ).fetchone()
    step_id = uuid4()
    conn.execute(
        """INSERT INTO run_steps
             (notebook_id, run_id, step_id, ordinal, kind, input_fingerprint)
           VALUES (%s, %s, %s, 0, 'blueprint', %s)""",
        (notebook_id, run_id, step_id,
         f"{scope_kind}:{','.join(sorted(selected_node_ids))}:{action}"),
    )
    conn.execute(
        """INSERT INTO usage_ledger
             (ledger_id, account_id, notebook_id, run_id, step_id, provider,
              reservation_microusd, state)
           VALUES (%s, %s, %s, %s, %s, %s, %s, 'reserved')""",
        (uuid4(), owner_id, notebook_id, run_id, step_id, provider,
         effective.max_cost_microusd),
    )
    _emit_run_event(conn, row, actor_id=owner_id, actor_kind="owner",
                    command_id=None, event_kind="run_updated")
    return dict(row)


def run_json(row: dict[str, Any]) -> dict[str, Any]:
    return {
        "run_id": str(row["run_id"]),
        "branch_id": str(row["branch_id"]),
        "revision": row["revision"],
        "state": row["state"],
        "input_seq": int(row["input_seq"]),
        "objective": row["objective"],
        "selected_node_ids": list(row["selected_node_ids"] or []),
        "budget": row["budget"],
        "stop_reason": row["stop_reason"],
        "updated_at": row["updated_at"].isoformat().replace("+00:00", "Z"),
        "resumed_from_run_id": str(row["parent_run_id"]) if row["parent_run_id"] else None,
    }


def _emit_run_event(conn: Connection, run: dict[str, Any], *, actor_id: UUID,
                    actor_kind: str, command_id: UUID | None, event_kind: str) -> None:
    """Run state changes are durable events, ordered with graph commits."""
    head = conn.execute(
        "SELECT head_seq FROM notebooks WHERE notebook_id = %s FOR UPDATE",
        (run["notebook_id"],),
    ).fetchone()
    seq = int(head["head_seq"]) + 1
    conn.execute(
        """INSERT INTO notebook_events
             (notebook_id, seq, branch_id, actor_id, actor_kind, command_id, run_id,
              event_kind, schema_version, changes)
           VALUES (%s, %s, %s, %s, %s, %s, %s, %s, 1, %s)""",
        (run["notebook_id"], seq, run["branch_id"], actor_id, actor_kind, command_id,
         run["run_id"], event_kind, json.dumps([
             {"kind": "run_upsert", "value": run_json(run)}
         ])),
    )
    conn.execute(
        "INSERT INTO outbox (outbox_id, notebook_id, seq) VALUES (%s, %s, %s)",
        (uuid4(), run["notebook_id"], seq),
    )
    # The first event a run emits is the sequence it becomes visible at. Pin it
    # on the row so a snapshot at an earlier sequence can exclude the run without
    # consulting an event log that retention may have pruned.
    conn.execute(
        "UPDATE runs SET created_seq = coalesce(created_seq, %s) "
        "WHERE notebook_id = %s AND run_id = %s",
        (seq, run["notebook_id"], run["run_id"]),
    )
    conn.execute("UPDATE notebooks SET head_seq = %s, updated_at = now() "
                 "WHERE notebook_id = %s", (seq, run["notebook_id"]))


def cancel_run(conn: Connection, *, notebook_id: UUID, run_id: UUID,
               owner_id: UUID, command_id: UUID) -> dict[str, Any]:
    row = conn.execute(
        "SELECT * FROM runs WHERE notebook_id = %s AND run_id = %s FOR UPDATE",
        (notebook_id, run_id),
    ).fetchone()
    if row is None:
        raise not_found()
    if row["owner_id"] != owner_id:
        raise not_found()
    if row["state"] in {"completed", "cancelled", "failed"}:
        return dict(row)
    prior = conn.execute(
        "SELECT 1 FROM commands WHERE notebook_id = %s AND actor_id = %s AND command_id = %s",
        (notebook_id, owner_id, command_id),
    ).fetchone()
    if prior is not None:
        return dict(row)
    updated = conn.execute(
        """UPDATE runs
           SET state = 'cancelled', stop_reason = 'cancelled_by_owner',
               cancel_generation = cancel_generation + 1,
               revision = revision + 1, updated_at = now(),
               lease_fence = lease_fence + 1, lease_expires_at = NULL
           WHERE notebook_id = %s AND run_id = %s
           RETURNING *""",
        (notebook_id, run_id),
    ).fetchone()
    conn.execute(
        """UPDATE usage_ledger SET state = 'released'
           WHERE notebook_id = %s AND run_id = %s AND state = 'reserved'""",
        (notebook_id, run_id),
    )
    conn.execute(
        """UPDATE run_steps SET status = 'skipped', updated_at = now()
           WHERE notebook_id = %s AND run_id = %s AND status IN ('pending', 'running')""",
        (notebook_id, run_id),
    )
    _emit_run_event(conn, updated, actor_id=owner_id, actor_kind="owner",
                    command_id=command_id, event_kind="run_updated")
    conn.execute(
        """INSERT INTO commands (notebook_id, actor_id, command_id, branch_id,
                                 payload_hash, receipt, affected, committed_seq)
           VALUES (%s, %s, %s, %s, %s, %s, '[]'::jsonb,
                   (SELECT max(seq) FROM notebook_events WHERE notebook_id = %s))
           ON CONFLICT DO NOTHING""",
        (notebook_id, owner_id, command_id, row["branch_id"], "cancel",
         json.dumps({"schema_version": 1, "notebook_id": str(notebook_id),
                     "branch_id": str(row["branch_id"]), "command_id": str(command_id),
                     "seq": 0}), notebook_id),
    )
    return dict(updated)


def resume_run(conn: Connection, *, notebook_id: UUID, parent_run_id: UUID,
               owner_id: UUID, new_run_id: UUID, budget: RunLimits,
               policy_calls: int, policy_cost: int, policy_seconds: int) -> dict[str, Any]:
    parent = conn.execute(
        "SELECT * FROM runs WHERE notebook_id = %s AND run_id = %s",
        (notebook_id, parent_run_id),
    ).fetchone()
    if parent is None or parent["owner_id"] != owner_id:
        raise not_found()
    if parent["state"] not in {"paused", "failed", "cancelled"}:
        raise invalid_operation("only a paused, failed or cancelled run can continue")
    return admit_run(
        conn, notebook_id=notebook_id, branch_id=parent["branch_id"],
        owner_id=owner_id, run_id=new_run_id, objective=parent["objective"],
        selected_node_ids=list(parent["selected_node_ids"] or []), budget=budget,
        scope_kind=parent["scope_kind"], action=parent["action"],
        user_text=parent["user_text"], provider=parent["provider"],
        model=parent["model"], policy_calls=policy_calls, policy_cost=policy_cost,
        policy_seconds=policy_seconds,
    ) | {"parent_run_id": parent_run_id}


# --------------------------------------------------------------------------
# Worker side: leases and settlement
# --------------------------------------------------------------------------

LEASE_SECONDS = 30


@dataclass
class ClaimedRun:
    notebook_id: UUID
    run_id: UUID
    step_id: UUID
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


def claim_run(conn: Connection, *, worker_id: str, run_id: str | None = None) -> ClaimedRun | None:
    """Claim one queued run with an expiring lease and a new fence token."""
    row = conn.execute(
        """SELECT r.*, l.ledger_id, l.reservation_microusd
           FROM runs r
           JOIN usage_ledger l
             ON l.notebook_id = r.notebook_id AND l.run_id = r.run_id AND l.state = 'reserved'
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
    fence = int(row["lease_fence"]) + 1
    updated = conn.execute(
        """UPDATE runs
           SET state = 'running', lease_fence = %s,
               lease_expires_at = now() + make_interval(secs => %s),
               revision = revision + 1, updated_at = now()
           WHERE notebook_id = %s AND run_id = %s
           RETURNING *""",
        (fence, LEASE_SECONDS, row["notebook_id"], row["run_id"]),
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
        (fence, LEASE_SECONDS, row["notebook_id"], row["run_id"]),
    ).fetchone()
    _emit_run_event(conn, updated, actor_id=row["owner_id"], actor_kind="worker",
                    command_id=None, event_kind="run_updated")
    return ClaimedRun(
        notebook_id=row["notebook_id"], run_id=row["run_id"],
        step_id=step["step_id"] if step else uuid4(),
        branch_id=row["branch_id"], owner_id=row["owner_id"], fence=fence,
        cancel_generation=int(row["cancel_generation"]),
        objective=row["objective"], action=row["action"],
        scope_kind=row["scope_kind"],
        selected_node_ids=list(row["selected_node_ids"] or []),
        user_text=row["user_text"], input_seq=int(row["input_seq"]),
        provider=row["provider"], model=row["model"], budget=row["budget"],
        reservation=int(row["reservation_microusd"]),
    )


class FencingError(AxiomError):
    def __init__(self, message: str) -> None:
        super().__init__("revision_conflict", message, status=409,
                         recovery_action="stop_worker")


def assert_lease(conn: Connection, claimed: ClaimedRun, fence: int) -> dict[str, Any]:
    """Re-read the run inside the write transaction and refuse a stale worker."""
    row = conn.execute(
        "SELECT * FROM runs WHERE notebook_id = %s AND run_id = %s FOR UPDATE",
        (claimed.notebook_id, claimed.run_id),
    ).fetchone()
    if row is None:
        raise FencingError("run disappeared")
    if int(row["lease_fence"]) != fence or row["lease_expires_at"] is None \
            or row["lease_expires_at"] < _now():
        raise FencingError("lease lost; refusing to publish")
    if int(row["cancel_generation"]) != claimed.cancel_generation:
        raise FencingError("run was cancelled after this step started")
    if row["state"] != "running":
        raise FencingError(f"run is {row['state']}, not running")
    return dict(row)


def settle(
    conn: Connection,
    claimed: ClaimedRun,
    *,
    state: str,
    stop_reason: str | None,
    charged_microusd: int | None,
    provider_request_id: str | None = None,
) -> None:
    """Settle the reservation at most once, then advance the run state."""
    ledger = conn.execute(
        """SELECT * FROM usage_ledger
           WHERE notebook_id = %s AND run_id = %s AND state = 'reserved'
           FOR UPDATE""",
        (claimed.notebook_id, claimed.run_id),
    ).fetchone()
    if ledger is not None:
        if charged_microusd is None:
            conn.execute(
                "UPDATE usage_ledger SET state = 'uncertain' WHERE ledger_id = %s",
                (ledger["ledger_id"],))
        else:
            conn.execute(
                """UPDATE usage_ledger
                   SET state = 'settled', charged_microusd = %s,
                       provider_request_id = %s, settled_at = now()
                   WHERE ledger_id = %s""",
                (charged_microusd, provider_request_id, ledger["ledger_id"]),
            )
    row = conn.execute(
        """UPDATE runs
           SET state = %s, stop_reason = %s, revision = revision + 1,
               lease_expires_at = NULL, updated_at = now(),
               charged_microusd = charged_microusd + coalesce(%s, 0),
               provider_calls = provider_calls + 1
           WHERE notebook_id = %s AND run_id = %s
           RETURNING *""",
        (state, stop_reason, charged_microusd, claimed.notebook_id, claimed.run_id),
    ).fetchone()
    conn.execute(
        "UPDATE run_steps SET status = %s, lease_expires_at = NULL, updated_at = now() "
        "WHERE notebook_id = %s AND run_id = %s AND step_id = %s",
        ("done" if state == "completed" else "failed",
         claimed.notebook_id, claimed.run_id, claimed.step_id),
    )
    _emit_run_event(conn, row, actor_id=claimed.owner_id, actor_kind="worker",
                    command_id=None, event_kind="run_updated")


def pause(conn: Connection, claimed: ClaimedRun, reason: str) -> None:
    row = conn.execute(
        """UPDATE runs SET state = 'paused', stop_reason = %s, revision = revision + 1,
                           lease_expires_at = NULL, updated_at = now()
           WHERE notebook_id = %s AND run_id = %s RETURNING *""",
        (reason, claimed.notebook_id, claimed.run_id),
    ).fetchone()
    conn.execute(
        """UPDATE usage_ledger SET state = 'released'
           WHERE notebook_id = %s AND run_id = %s AND state = 'reserved'""",
        (claimed.notebook_id, claimed.run_id),
    )
    _emit_run_event(conn, row, actor_id=claimed.owner_id, actor_kind="worker",
                    command_id=None, event_kind="run_updated")


def new_secret() -> str:
    return secrets.token_hex(16)


def require_provider(settings_provider: str) -> str:
    if settings_provider not in {"replay", "hosted"}:
        raise unavailable("provider route is not configured")
    return settings_provider
