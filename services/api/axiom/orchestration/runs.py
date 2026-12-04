"""Bounded run admission, spending, cancellation and continuation.

Admission decides whether the account can afford a run and records the
reservation under a per-account lock. The worker never writes the graph
directly: `runs.control.deliver` is the only door, and it opens only for a live
lease, the current cancel generation and a held reservation. Cancellation bumps
a generation and a fence together, so a worker that was suspended, restarted or
simply slow holds a token that can never be reissued.
"""

from __future__ import annotations

import json
import secrets
from dataclasses import dataclass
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
from . import ledger, leases
from .leases import ClaimedRun, FencingError, assert_lease, claim_run

__all__ = [
    "ClaimedRun", "FencingError", "RunLimits", "admit_run", "assert_lease",
    "cancel_run", "claim_run", "resume_run", "run_json", "settle",
]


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
    allowance_microusd: int | None = None,
    parent_run_id: UUID | None = None,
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
    # it holds, and an outstanding reservation blocks a second one. The lock and
    # the exposure read live in `ledger.reserve` so admission, continuation and
    # any future door all make the same single decision.
    ceiling = int(ledger.allowance_for(policy_cost) if allowance_microusd is None
                  else allowance_microusd)
    active = conn.execute(
        """SELECT count(*) AS c FROM runs
           WHERE owner_id = %s AND state IN ('queued', 'running')""",
        (owner_id,),
    ).fetchone()["c"]
    if int(active) >= policy_calls:
        raise budget_limit("concurrent run limit reached for this account")

    # Reserve BEFORE the run exists. If the insert came first, its foreign key
    # would take a row lock on the account's exposure by accident, and the
    # serialisation would be a side effect of an unrelated lock rather than a
    # decision this module makes. Doing it here means the allowance check cannot
    # be bypassed by anything that admits a run, and the account lock is the only
    # thing that orders two dispatches.
    step_id = uuid4()
    ledger.reserve(
        conn, account_id=owner_id, notebook_id=notebook_id, run_id=run_id,
        step_id=step_id, provider=provider, amount_microusd=effective.max_cost_microusd,
        allowance_microusd=ceiling,
    )
    row = conn.execute(
        """INSERT INTO runs
             (notebook_id, run_id, branch_id, owner_id, objective, selected_node_ids,
              scope_kind, action, user_text, input_seq, budget, provider, model,
              parent_run_id, reserved_microusd)
           VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s)
           RETURNING *""",
        (notebook_id, run_id, branch_id, owner_id, objective,
         json.dumps(selected_node_ids), scope_kind, action, user_text,
         int(head["head_seq"]), json.dumps(effective.as_json()), provider, model,
         parent_run_id, effective.max_cost_microusd),
    ).fetchone()
    conn.execute(
        """INSERT INTO run_steps
             (notebook_id, run_id, step_id, ordinal, kind, input_fingerprint)
           VALUES (%s, %s, %s, 0, 'blueprint', %s)""",
        (notebook_id, run_id, step_id,
         f"{scope_kind}:{','.join(sorted(selected_node_ids))}:{action}"),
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
    """Cancel a run; see `runs.control.cancel` for the generation/fence rules."""
    from ..runs import control  # local: control imports this module

    return control.cancel(conn, notebook_id=notebook_id, run_id=run_id,
                          owner_id=owner_id, command_id=command_id)


def resume_run(conn: Connection, *, notebook_id: UUID, parent_run_id: UUID,
               owner_id: UUID, new_run_id: UUID, budget: RunLimits,
               policy_calls: int, policy_cost: int, policy_seconds: int) -> dict[str, Any]:
    """Continue under a new run id, carrying the parent's checkpoint."""
    from ..runs import control

    return control.resume(
        conn, notebook_id=notebook_id, parent_run_id=parent_run_id,
        owner_id=owner_id, new_run_id=new_run_id, budget=budget,
        policy_calls=policy_calls, policy_cost=policy_cost,
        policy_seconds=policy_seconds,
    )


# --------------------------------------------------------------------------
# Worker side: thin delegations, so there is exactly one implementation of a
# lease, one of a settlement and one of a checkpoint. `runs.claim_run` and
# friends remain importable for the worker and the existing acceptance tests.
# --------------------------------------------------------------------------

LEASE_SECONDS = leases.LEASE_SECONDS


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
    from ..runs import control

    control.settle_run(conn, claimed, state=state, stop_reason=stop_reason,
                       charged_microusd=charged_microusd,
                       provider_request_id=provider_request_id)


def new_secret() -> str:
    return secrets.token_hex(16)


def require_provider(settings_provider: str) -> str:
    if settings_provider not in {"replay", "hosted"}:
        raise unavailable("provider route is not configured")
    return settings_provider
