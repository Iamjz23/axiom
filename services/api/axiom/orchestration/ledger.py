"""Reservations, settlement and versioned checkpoints.

Money is the part of a run that cannot be redone. Three rules, each enforced in
SQL rather than by the caller being careful:

* **Reserve once, atomically.** Admission takes a per-account advisory lock
  before it reads the exposure and inserts, so two dispatches racing for the
  last of an allowance serialise; exactly one is admitted and the loser gets a
  typed `budget_limit`, never a 500 and never a silent over-spend.
* **Settle at most once.** Settlement is a compare-and-set from `reserved`, and
  the run's `charged_microusd` moves only when that CAS affected a row. The
  ledger also refuses to reuse another run's `provider_request_id`, so a
  continuation cannot pay for the same provider response twice.
* **Record uncertainty, never guess.** A call that may or may not have been
  billed becomes `uncertain` at its *reserved* amount (it still consumes
  allowance, because the money may already be gone). Reconciliation moves it to
  `settled` once, from an observation, and a second reconciliation with a
  different amount is refused rather than silently overwriting the first.

Checkpoints are the durable record of "this step already did that". They live in
`run_steps.output_ref`, are versioned, and every write is fenced by the same
lease as the graph writer, so a worker that lost its lease cannot advance the
checkpoint either.
"""

from __future__ import annotations

from dataclasses import dataclass
from datetime import datetime, timezone
from typing import Any
from uuid import UUID, uuid4

from psycopg import Connection

from ..domain.errors import AxiomError, budget_limit, invalid_operation

RESERVED = "reserved"
SETTLED = "settled"
UNCERTAIN = "uncertain"
RELEASED = "released"

# A deployment may commit at most this many run ceilings at once. It is a
# multiple of the per-run ceiling so ordinary parallel work is unaffected, and it
# is the number a dispatch race is fought over: with one ceiling left, two
# simultaneous dispatches must produce exactly one run.
ALLOWANCE_MULTIPLE = 4


def allowance_for(policy_cost_microusd: int) -> int:
    return int(policy_cost_microusd) * ALLOWANCE_MULTIPLE


def _now() -> datetime:
    return datetime.now(timezone.utc)


def _iso(value: datetime) -> str:
    return value.isoformat().replace("+00:00", "Z")


@dataclass(frozen=True)
class Reservation:
    ledger_id: UUID
    account_id: UUID
    notebook_id: UUID
    run_id: UUID
    step_id: UUID | None
    provider: str
    amount_microusd: int
    state: str

    @property
    def created(self) -> bool:
        return self.state == RESERVED


@dataclass(frozen=True)
class Exposure:
    """What an account has already committed, in millionths of USD."""

    settled_microusd: int
    held_microusd: int

    @property
    def total(self) -> int:
        return self.settled_microusd + self.held_microusd


def exposure(conn: Connection, account_id: UUID) -> Exposure:
    row = conn.execute(
        """SELECT
             coalesce(sum(charged_microusd) FILTER (WHERE state = 'settled'), 0) AS settled,
             coalesce(sum(reservation_microusd) FILTER (WHERE state IN ('reserved', 'uncertain')), 0)
               AS held
           FROM usage_ledger
           WHERE account_id = %s""",
        (account_id,),
    ).fetchone()
    return Exposure(settled_microusd=int(row["settled"]), held_microusd=int(row["held"]))


def reserve(
    conn: Connection,
    *,
    account_id: UUID,
    notebook_id: UUID,
    run_id: UUID,
    step_id: UUID | None,
    provider: str,
    amount_microusd: int,
    allowance_microusd: int,
) -> Reservation:
    """Reserve `amount` against `allowance`, or refuse with `budget_limit`.

    The advisory lock is what makes the check-and-insert one decision. Without it
    two dispatches read the same exposure, both conclude there is room, and both
    insert: the account is over-committed by exactly one reservation. The lock is
    per account and transaction-scoped, so it costs nothing at rest and cannot
    leak on error.
    """
    if amount_microusd < 0:
        raise invalid_operation("a reservation cannot be negative")
    conn.execute("SELECT pg_advisory_xact_lock(hashtextextended(%s, 0))",
                 (str(account_id),))

    # Reserve once per run: a replayed admission returns the standing row rather
    # than minting a second reservation for the same work.
    existing = conn.execute(
        """SELECT * FROM usage_ledger
           WHERE notebook_id = %s AND run_id = %s
           ORDER BY created_at LIMIT 1""",
        (notebook_id, run_id),
    ).fetchone()
    if existing is not None:
        return _reservation(existing)

    current = exposure(conn, account_id)
    if current.total + amount_microusd > allowance_microusd:
        raise budget_limit(
            f"this dispatch needs {amount_microusd} microusd but only "
            f"{max(allowance_microusd - current.total, 0)} of the account allowance "
            f"({allowance_microusd}) remains after {current.total} already committed; "
            "no reservation was made")

    row = conn.execute(
        """INSERT INTO usage_ledger
             (ledger_id, account_id, notebook_id, run_id, step_id, provider,
              reservation_microusd, state)
           VALUES (%s, %s, %s, %s, %s, %s, %s, 'reserved')
           RETURNING *""",
        (uuid4(), account_id, notebook_id, run_id, step_id, provider,
         amount_microusd),
    ).fetchone()
    conn.execute(
        "UPDATE runs SET reserved_microusd = %s WHERE notebook_id = %s AND run_id = %s",
        (amount_microusd, notebook_id, run_id),
    )
    return _reservation(row)


def _reservation(row: dict[str, Any]) -> Reservation:
    return Reservation(
        ledger_id=row["ledger_id"], account_id=row["account_id"],
        notebook_id=row["notebook_id"], run_id=row["run_id"],
        step_id=row["step_id"], provider=row["provider"],
        amount_microusd=int(row["reservation_microusd"]), state=row["state"],
    )


def ledger_state(conn: Connection, notebook_id: UUID, run_id: UUID) -> str | None:
    row = conn.execute(
        """SELECT state FROM usage_ledger
           WHERE notebook_id = %s AND run_id = %s
           ORDER BY created_at DESC LIMIT 1""",
        (notebook_id, run_id),
    ).fetchone()
    return None if row is None else row["state"]


def settle(
    conn: Connection,
    *,
    notebook_id: UUID,
    run_id: UUID,
    charged_microusd: int | None,
    provider_request_id: str | None = None,
) -> str:
    """Settle the standing reservation exactly once. Returns the final state.

    `charged_microusd is None` means "a call may have happened and we cannot
    price it": the row becomes `uncertain` and keeps holding its reservation.
    A second settlement of an already-settled row changes nothing and reports the
    state it found, which is what makes a duplicated worker report harmless.
    """
    if charged_microusd is not None and provider_request_id is not None:
        clash = conn.execute(
            """SELECT notebook_id, run_id FROM usage_ledger
               WHERE provider_request_id = %s
                 AND NOT (notebook_id = %s AND run_id = %s)""",
            (provider_request_id, notebook_id, run_id),
        ).fetchone()
        if clash is not None:
            raise AxiomError(
                "idempotency_mismatch",
                f"provider request {provider_request_id} was already accounted to run "
                f"{clash['run_id']}; refusing to settle it a second time under "
                f"run {run_id}",
                status=409, recovery_action="reconcile_with_provider",
            )

    if charged_microusd is None:
        updated = conn.execute(
            """UPDATE usage_ledger SET state = 'uncertain'
               WHERE notebook_id = %s AND run_id = %s AND state = 'reserved'
               RETURNING state""",
            (notebook_id, run_id),
        ).fetchone()
        if updated is not None:
            return UNCERTAIN
        return ledger_state(conn, notebook_id, run_id) or RELEASED

    # Compare-and-set: the WHERE clause is the "at most once" guarantee. A second
    # settler blocks on the row lock, then finds state <> 'reserved' and applies
    # nothing, so charged_microusd below cannot be incremented twice.
    updated = conn.execute(
        """UPDATE usage_ledger
           SET state = 'settled', charged_microusd = %s,
               provider_request_id = coalesce(%s, provider_request_id),
               settled_at = now()
           WHERE notebook_id = %s AND run_id = %s AND state = 'reserved'
           RETURNING ledger_id""",
        (charged_microusd, provider_request_id, notebook_id, run_id),
    ).fetchone()
    if updated is None:
        return ledger_state(conn, notebook_id, run_id) or RELEASED
    conn.execute(
        """UPDATE runs
           SET charged_microusd = charged_microusd + %s
           WHERE notebook_id = %s AND run_id = %s""",
        (charged_microusd, notebook_id, run_id),
    )
    return SETTLED


def reconcile_uncertain(
    conn: Connection,
    *,
    notebook_id: UUID,
    run_id: UUID,
    observed_microusd: int | None,
    provider_request_id: str | None = None,
    note: str | None = None,
) -> dict[str, Any]:
    """Resolve an uncertain charge from an observation, at most once.

    This is the "no blind retry" path. If there is no observation, the charge
    stays uncertain and is *reported*, not dropped and not re-charged. If there
    is one, the row moves to `settled` with exactly that amount. A later attempt
    with a different amount is refused instead of overwriting the first, because
    overwriting a settled charge is how an account silently loses money.
    """
    row = conn.execute(
        """SELECT * FROM usage_ledger
           WHERE notebook_id = %s AND run_id = %s
           ORDER BY created_at DESC LIMIT 1
           FOR UPDATE""",
        (notebook_id, run_id),
    ).fetchone()
    if row is None:
        raise invalid_operation("no ledger row exists for this run")
    if row["state"] == RESERVED:
        if observed_microusd is None:
            updated = conn.execute(
                """UPDATE usage_ledger SET state = 'uncertain'
                   WHERE ledger_id = %s AND state = 'reserved' RETURNING *""",
                (row["ledger_id"],),
            ).fetchone()
            return _reconciled(updated, note=note, changed=True)
        updated = conn.execute(
            """UPDATE usage_ledger
               SET state = 'settled', charged_microusd = %s,
                   provider_request_id = coalesce(%s, provider_request_id),
                   settled_at = now()
               WHERE ledger_id = %s AND state = 'reserved' RETURNING *""",
            (observed_microusd, provider_request_id, row["ledger_id"]),
        ).fetchone()
        account_charge(conn, notebook_id, run_id, int(observed_microusd))
        return _reconciled(updated, note=note, changed=True)

    if row["state"] == UNCERTAIN:
        if observed_microusd is None:
            return _reconciled(row, note=note, changed=False)
        updated = conn.execute(
            """UPDATE usage_ledger
               SET state = 'settled', charged_microusd = %s,
                   provider_request_id = coalesce(%s, provider_request_id),
                   settled_at = now()
               WHERE ledger_id = %s AND state = 'uncertain' RETURNING *""",
            (observed_microusd, provider_request_id, row["ledger_id"]),
        ).fetchone()
        if updated is None:  # another reconciler won; report what they chose
            return reconcile_uncertain(
                conn, notebook_id=notebook_id, run_id=run_id,
                observed_microusd=observed_microusd,
                provider_request_id=provider_request_id, note=note)
        account_charge(conn, notebook_id, run_id, int(observed_microusd))
        return _reconciled(updated, note=note, changed=True)

    if row["state"] == SETTLED:
        already = int(row["charged_microusd"] or 0)
        if observed_microusd is not None and observed_microusd != already:
            raise AxiomError(
                "idempotency_mismatch",
                f"run {run_id} is already settled at {already} microusd; refusing to "
                f"restate it as {observed_microusd}",
                status=409, recovery_action="reconcile_with_provider",
            )
        return _reconciled(row, note=note, changed=False)

    raise AxiomError(
        "invalid_operation",
        f"run {run_id} is {row['state']}; there is no charge to reconcile",
        status=422,
    )


def account_charge(conn: Connection, notebook_id: UUID, run_id: UUID,
                   amount_microusd: int) -> None:
    conn.execute(
        """UPDATE runs SET charged_microusd = charged_microusd + %s
           WHERE notebook_id = %s AND run_id = %s""",
        (amount_microusd, notebook_id, run_id),
    )


def _reconciled(row: dict[str, Any] | None, *, note: str | None,
                changed: bool) -> dict[str, Any]:
    if row is None:
        raise invalid_operation("the ledger row changed under this reconciler")
    return {
        "state": row["state"],
        "charged_microusd": (int(row["charged_microusd"])
                             if row["charged_microusd"] is not None else None),
        "provider_request_id": row["provider_request_id"],
        "changed": changed,
        "note": note,
    }


# --------------------------------------------------------------------------
# Versioned checkpoints
# --------------------------------------------------------------------------

CHECKPOINT_PHASES = {"claimed", "drafted", "published", "carried", "settled"}


def read_checkpoint(conn: Connection, *, notebook_id: UUID, run_id: UUID,
                    step_id: UUID | None) -> dict[str, Any] | None:
    if step_id is None:
        return None
    row = conn.execute(
        """SELECT output_ref FROM run_steps
           WHERE notebook_id = %s AND run_id = %s AND step_id = %s""",
        (notebook_id, run_id, step_id),
    ).fetchone()
    if row is None or not row["output_ref"]:
        return None
    return dict(row["output_ref"])


def write_checkpoint(conn: Connection, claimed: Any, *, phase: str,
                     payload: dict[str, Any],
                     expected_version: int | None = None) -> dict[str, Any]:
    """Advance a step's checkpoint under the caller's lease.

    The step row is locked, so two workers cannot both advance version N to N+1.
    The lease check is not decorative: a worker whose fence is stale must not be
    able to record "published" for work it no longer owns.
    """
    if phase not in CHECKPOINT_PHASES:
        raise invalid_operation(f"unknown checkpoint phase {phase!r}")
    if claimed.step_id is None:
        raise invalid_operation("a checkpoint needs a claimed step")
    row = conn.execute(
        """SELECT output_ref, lease_fence, status FROM run_steps
           WHERE notebook_id = %s AND run_id = %s AND step_id = %s
           FOR UPDATE""",
        (claimed.notebook_id, claimed.run_id, claimed.step_id),
    ).fetchone()
    if row is None:
        raise AxiomError("revision_conflict", "the step disappeared; refusing to "
                         "advance its checkpoint", status=409,
                         recovery_action="stop_worker")
    if int(row["lease_fence"]) != int(claimed.fence):
        raise AxiomError(
            "revision_conflict",
            f"checkpoint refused: step {claimed.step_id} is fenced at "
            f"{row['lease_fence']}, not {claimed.fence}",
            status=409, recovery_action="stop_worker")
    current = dict(row["output_ref"] or {})
    version = int(current.get("version") or 0)
    if expected_version is not None and version != expected_version:
        raise AxiomError(
            "revision_conflict",
            f"checkpoint conflict: expected version {expected_version}, found {version}",
            status=409, recovery_action="refresh_and_reapply")
    document = {
        "version": version + 1,
        "phase": phase,
        "fence": int(claimed.fence),
        "run_id": str(claimed.run_id),
        "step_id": str(claimed.step_id),
        "written_at": _iso(_now()),
        "carried_from": current.get("carried_from"),
        "payload": payload,
    }
    conn.execute(
        """UPDATE run_steps SET output_ref = %s, updated_at = now()
           WHERE notebook_id = %s AND run_id = %s AND step_id = %s""",
        (_json(document), claimed.notebook_id, claimed.run_id, claimed.step_id),
    )
    return document


def carry_checkpoint(conn: Connection, *, notebook_id: UUID, parent_run_id: UUID,
                     child_run_id: UUID) -> dict[str, Any] | None:
    """Copy a parent's last checkpoint onto a continuation's first step.

    This is what "a resumed step does not redo settled work" means in storage:
    the child starts from the parent's version, with the parent's phase and
    charge recorded, and the worker can therefore publish the recorded draft
    instead of paying for the same response again.
    """
    parent = conn.execute(
        """SELECT step_id, output_ref FROM run_steps
           WHERE notebook_id = %s AND run_id = %s AND output_ref IS NOT NULL
           ORDER BY ordinal DESC, updated_at DESC LIMIT 1""",
        (notebook_id, parent_run_id),
    ).fetchone()
    child = conn.execute(
        """SELECT step_id FROM run_steps
           WHERE notebook_id = %s AND run_id = %s
           ORDER BY ordinal LIMIT 1""",
        (notebook_id, child_run_id),
    ).fetchone()
    if parent is None or child is None:
        return None
    parent_document = dict(parent["output_ref"] or {})
    # Only a phase the child can act on is worth carrying. A parent that merely
    # claimed has nothing to reuse; carrying "claimed" would make the child look
    # resumable when it has no draft.
    if parent_document.get("phase") not in {"drafted", "published"}:
        return None
    document = {
        "version": int(parent_document.get("version") or 0),
        "phase": "carried",
        "fence": 0,
        "run_id": str(child_run_id),
        "step_id": str(child["step_id"]),
        "written_at": _iso(_now()),
        "carried_from": str(parent_run_id),
        "payload": {"parent": parent_document},
    }
    conn.execute(
        """UPDATE run_steps SET output_ref = %s, updated_at = now()
           WHERE notebook_id = %s AND run_id = %s AND step_id = %s""",
        (_json(document), notebook_id, child_run_id, child["step_id"]),
    )
    return document


def _json(document: dict[str, Any]) -> str:
    import json

    return json.dumps(document, separators=(",", ":"), default=str)
