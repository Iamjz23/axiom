"""The control plane: dispatch, cancel, continue, deliver, reconcile.

Every transition here is an ownership decision, and each one writes the fence
that makes the previous owner unable to act:

* `dispatch` reserves before it admits, under a per-account lock, so two
  dispatches racing for the last of an allowance produce one run and one typed
  `budget_limit` refusal.
* `cancel` bumps the cancel generation *and* the lease fence in one UPDATE, then
  decides the reservation's fate from what the worker actually did: money that
  may already have been spent becomes `uncertain`, never `released`.
* `resume` never edits the parent. It creates a child run, links it durably,
  carries the parent's last checkpoint, and reconciles any uncertain parent
  charge from that checkpoint instead of calling the provider again.
* `deliver` is the only door from a drafted response to the graph, and it opens
  only for the live lease, the current cancel generation and a held reservation.

The worker is a caller of this module, not a peer of it.
"""

from __future__ import annotations

from typing import Any
from uuid import UUID

from psycopg import Connection

from ..domain.errors import AxiomError, invalid_operation, not_found
from ..orchestration import ledger, leases
from ..orchestration import runs as R
from ..storage.db import Database

# A deployment may commit at most this many run budgets at once. It is a multiple
# of the per-run ceiling so ordinary parallel work is unaffected, and it is the
# number the dispatch race is fought over. The constant itself lives in
# `orchestration.ledger` so admission and the ledger cannot disagree.
ALLOWANCE_MULTIPLE = ledger.ALLOWANCE_MULTIPLE


def allowance_for(policy_cost_microusd: int) -> int:
    return ledger.allowance_for(policy_cost_microusd)


def dispatch(
    conn: Connection,
    *,
    notebook_id: UUID,
    branch_id: UUID,
    owner_id: UUID,
    run_id: UUID,
    objective: str,
    selected_node_ids: list[str],
    budget: R.RunLimits,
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
    """Admit one run, reserving its ceiling first.

    Admission and reservation are one transaction: a run that cannot reserve is
    not admitted, and a reservation that cannot be linked to a run cannot exist.
    """
    return R.admit_run(
        conn, notebook_id=notebook_id, branch_id=branch_id, owner_id=owner_id,
        run_id=run_id, objective=objective, selected_node_ids=selected_node_ids,
        budget=budget, scope_kind=scope_kind, action=action, user_text=user_text,
        provider=provider, model=model, policy_calls=policy_calls,
        policy_cost=policy_cost, policy_seconds=policy_seconds,
        allowance_microusd=(allowance_for(policy_cost) if allowance_microusd is None
                            else allowance_microusd),
        parent_run_id=parent_run_id,
    )


def cancel(conn: Connection, *, notebook_id: UUID, run_id: UUID, owner_id: UUID,
           command_id: UUID) -> dict[str, Any]:
    """Cancel a run and kill every token it ever issued."""
    row = conn.execute(
        "SELECT * FROM runs WHERE notebook_id = %s AND run_id = %s FOR UPDATE",
        (notebook_id, run_id),
    ).fetchone()
    if row is None or row["owner_id"] != owner_id:
        raise not_found()
    if row["state"] in {"completed", "cancelled", "failed"}:
        return dict(row)
    prior = conn.execute(
        "SELECT 1 FROM commands WHERE notebook_id = %s AND actor_id = %s AND command_id = %s",
        (notebook_id, owner_id, command_id),
    ).fetchone()
    if prior is not None:
        return dict(row)

    # A cancellation is not a refund by default. If the worker had already put a
    # request on the wire, the provider may have billed it; releasing the
    # reservation would erase a real charge, so it is held as uncertain and
    # reconciled from evidence later.
    in_flight = _charge_in_flight(conn, notebook_id=notebook_id, run_id=run_id)
    if in_flight:
        conn.execute(
            """UPDATE usage_ledger SET state = 'uncertain',
                                      provider_request_id = coalesce(provider_request_id, %s)
               WHERE notebook_id = %s AND run_id = %s AND state = 'reserved'""",
            (_in_flight_request_id(conn, notebook_id=notebook_id, run_id=run_id),
             notebook_id, run_id),
        )
    else:
        conn.execute(
            """UPDATE usage_ledger SET state = 'released'
               WHERE notebook_id = %s AND run_id = %s AND state = 'reserved'""",
            (notebook_id, run_id),
        )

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
        """UPDATE run_steps SET status = 'skipped', lease_fence = lease_fence + 1,
                               lease_expires_at = NULL, updated_at = now()
           WHERE notebook_id = %s AND run_id = %s AND status IN ('pending', 'running')""",
        (notebook_id, run_id),
    )
    R._emit_run_event(conn, updated, actor_id=owner_id, actor_kind="owner",
                      command_id=command_id, event_kind="run_updated")
    conn.execute(
        """INSERT INTO commands (notebook_id, actor_id, command_id, branch_id,
                                 payload_hash, receipt, affected, committed_seq)
           VALUES (%s, %s, %s, %s, %s, %s, '[]'::jsonb,
                   (SELECT max(seq) FROM notebook_events WHERE notebook_id = %s))
           ON CONFLICT DO NOTHING""",
        (notebook_id, owner_id, command_id, row["branch_id"], "cancel",
         _json({"schema_version": 1, "notebook_id": str(notebook_id),
                "branch_id": str(row["branch_id"]), "command_id": str(command_id),
                "seq": 0}), notebook_id),
    )
    return dict(updated)


def resume(conn: Connection, *, notebook_id: UUID, parent_run_id: UUID,
           owner_id: UUID, new_run_id: UUID, budget: R.RunLimits,
           policy_calls: int, policy_cost: int, policy_seconds: int) -> dict[str, Any]:
    """Continue a paused, failed or cancelled run under a new run ID.

    The parent is left exactly as it was: that is what makes the audit trail
    readable and the fencing sound. The child inherits the scope, the branch and
    the parent's last checkpoint, and it reconciles whatever the parent left
    uncertain from that checkpoint rather than paying for the same response again.
    """
    parent = conn.execute(
        "SELECT * FROM runs WHERE notebook_id = %s AND run_id = %s FOR UPDATE",
        (notebook_id, parent_run_id),
    ).fetchone()
    if parent is None or parent["owner_id"] != owner_id:
        raise not_found()
    if parent["state"] not in {"paused", "failed", "cancelled"}:
        raise invalid_operation("only a paused, failed or cancelled run can continue")
    if parent_run_id == new_run_id:
        raise invalid_operation("a continuation needs a new run id, not the parent's")

    child = dispatch(
        conn, notebook_id=notebook_id, branch_id=parent["branch_id"],
        owner_id=owner_id, run_id=new_run_id, objective=parent["objective"],
        selected_node_ids=list(parent["selected_node_ids"] or []), budget=budget,
        scope_kind=parent["scope_kind"], action=parent["action"],
        user_text=parent["user_text"], provider=parent["provider"],
        model=parent["model"], policy_calls=policy_calls, policy_cost=policy_cost,
        policy_seconds=policy_seconds, parent_run_id=parent_run_id,
    )
    carried = ledger.carry_checkpoint(
        conn, notebook_id=notebook_id, parent_run_id=parent_run_id,
        child_run_id=new_run_id,
    )
    _reconcile_parent(conn, notebook_id=notebook_id, parent=parent, carried=carried)
    return {**child, "parent_run_id": parent_run_id}


def _reconcile_parent(conn: Connection, *, notebook_id: UUID, parent: dict[str, Any],
                      carried: dict[str, Any] | None) -> None:
    """Settle the parent's uncertain charge from what its checkpoint recorded.

    No checkpoint, or a checkpoint with no priced draft, means there is no
    evidence of a charge: the row stays `uncertain` and is resolved by an operator
    with a provider statement. It is never silently dropped and never re-charged.
    """
    if ledger.ledger_state(conn, notebook_id, parent["run_id"]) != ledger.UNCERTAIN:
        return
    observed = _draft_charge(carried)
    if observed is None:
        return
    ledger.reconcile_uncertain(
        conn, notebook_id=notebook_id, run_id=parent["run_id"],
        observed_microusd=observed,
        provider_request_id=_draft_request_id(carried),
        note="reconciled from the parent's carried checkpoint at continuation",
    )


def _draft_charge(carried: dict[str, Any] | None) -> int | None:
    """What the parent's own checkpoint says its provider call cost, if anything."""
    parent = ((carried or {}).get("payload") or {}).get("parent") or {}
    payload = parent.get("payload") or {}
    charged = payload.get("charged_microusd")
    return int(charged) if isinstance(charged, int) else None


def _draft_request_id(carried: dict[str, Any] | None) -> str | None:
    parent = ((carried or {}).get("payload") or {}).get("parent") or {}
    payload = parent.get("payload") or {}
    request_id = payload.get("provider_request_id")
    return request_id if isinstance(request_id, str) else None


def _charge_in_flight(conn: Connection, *, notebook_id: UUID, run_id: UUID) -> bool:
    """Did this run put a billable request on the wire?"""
    return _in_flight_checkpoint(conn, notebook_id=notebook_id, run_id=run_id) is not None


def _in_flight_request_id(conn: Connection, *, notebook_id: UUID,
                          run_id: UUID) -> str | None:
    document = _in_flight_checkpoint(conn, notebook_id=notebook_id, run_id=run_id)
    if document is None:
        return None
    request_id = (document.get("payload") or {}).get("provider_request_id")
    return request_id if isinstance(request_id, str) else None


def _in_flight_checkpoint(conn: Connection, *, notebook_id: UUID,
                          run_id: UUID) -> dict[str, Any] | None:
    """The newest checkpoint that says a provider call had started."""
    row = conn.execute(
        """SELECT output_ref FROM run_steps
           WHERE notebook_id = %s AND run_id = %s AND output_ref IS NOT NULL
           ORDER BY updated_at DESC LIMIT 1""",
        (notebook_id, run_id),
    ).fetchone()
    if row is None:
        return None
    document = dict(row["output_ref"] or {})
    if document.get("phase") in {"drafted", "published"}:
        return document
    if (document.get("payload") or {}).get("provider_call_started"):
        return document
    return None


# --------------------------------------------------------------------------
# Worker-facing writes
# --------------------------------------------------------------------------


def deliver(db: Database, claimed: leases.ClaimedRun, draft: Any) -> int:
    """Publish a drafted response — only under a live lease and reservation.

    One transaction, fence checked first, checkpoint advanced last. A response
    that arrives after a cancellation, after a re-lease, or after the reservation
    was released never reaches `commit_command`: it raises `FencingError` with
    nothing written.
    """
    from ..domain import commands as C
    from ..storage.writer import commit_command

    if not draft.operations:
        return 0
    with db.transaction() as conn:
        leases.assert_writable(conn, claimed)
        envelope = C.parse_envelope({
            "schema_version": 1,
            "command_id": str(__import__("uuid").uuid4()),
            "branch_id": str(claimed.branch_id),
            "operations": draft.operations,
        })
        commit_command(conn, notebook_id=claimed.notebook_id,
                       principal_id=claimed.owner_id, actor_kind="worker",
                       envelope=envelope, run_id=claimed.run_id)
        for proposal_id in draft.proposal_ids:
            conn.execute(
                """INSERT INTO proposals_meta
                     (notebook_id, branch_id, proposal_id, run_id, confidence, evidence_ids)
                   VALUES (%s, %s, %s, %s, %s, %s)
                   ON CONFLICT DO NOTHING""",
                (claimed.notebook_id, claimed.branch_id, UUID(proposal_id),
                 claimed.run_id, getattr(draft, "confidence", "draft"),
                 _json(getattr(draft, "evidence_ids", []))),
            )
        ledger.write_checkpoint(
            conn, claimed, phase="published",
            payload={"operations": len(draft.operations),
                     "proposal_ids": list(draft.proposal_ids),
                     "stop_reason": draft.stop_reason,
                     "charged_microusd": draft.charged_microusd,
                     "provider_request_id": draft.provider_request_id},
        )
    return len(draft.operations)


def settle_run(conn: Connection, claimed: leases.ClaimedRun, *, state: str,
               stop_reason: str | None, charged_microusd: int | None,
               provider_request_id: str | None = None) -> str:
    """Settle the run's reservation at most once, then move the run.

    The ledger decides the money; this function decides the state. If the
    reservation was already settled or released (a cancelled run), the ledger
    reports that and the run still moves to its terminal state — but the charge
    is not counted twice.
    """
    outcome = ledger.settle(
        conn, notebook_id=claimed.notebook_id, run_id=claimed.run_id,
        charged_microusd=charged_microusd,
        provider_request_id=provider_request_id,
    )
    row = conn.execute(
        """UPDATE runs
           SET state = %s, stop_reason = %s, revision = revision + 1,
               lease_expires_at = NULL, updated_at = now(),
               provider_calls = provider_calls + 1
           WHERE notebook_id = %s AND run_id = %s
           RETURNING *""",
        (state, stop_reason, claimed.notebook_id, claimed.run_id),
    ).fetchone()
    if claimed.step_id is not None:
        conn.execute(
            """UPDATE run_steps SET status = %s, lease_expires_at = NULL,
                                   updated_at = now()
               WHERE notebook_id = %s AND run_id = %s AND step_id = %s""",
            ("done" if state == "completed" else
             ("skipped" if state == "cancelled" else "failed"),
             claimed.notebook_id, claimed.run_id, claimed.step_id),
        )
    if row is not None:
        R._emit_run_event(conn, row, actor_id=claimed.owner_id, actor_kind="worker",
                          command_id=None, event_kind="run_updated")
    return outcome


def reconcile(conn: Connection, *, notebook_id: UUID, run_id: UUID,
              observed_microusd: int | None,
              provider_request_id: str | None = None,
              note: str | None = None) -> dict[str, Any]:
    """Resolve an uncertain charge from an observation, never by retrying."""
    row = conn.execute(
        "SELECT owner_id FROM runs WHERE notebook_id = %s AND run_id = %s",
        (notebook_id, run_id),
    ).fetchone()
    if row is None:
        raise not_found()
    return ledger.reconcile_uncertain(
        conn, notebook_id=notebook_id, run_id=run_id,
        observed_microusd=observed_microusd,
        provider_request_id=provider_request_id, note=note,
    )


def _json(value: Any) -> str:
    import json

    return json.dumps(value, separators=(",", ":"), default=str)


__all__ = [
    "AxiomError", "ALLOWANCE_MULTIPLE", "allowance_for", "cancel", "deliver",
    "dispatch", "reconcile", "resume", "settle_run",
]
