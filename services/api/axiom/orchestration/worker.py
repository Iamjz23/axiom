"""The worker: claim one run, execute one skill, propose typed operations.

It runs the same package as the API and writes only through the canonical
writer. Before any semantic write it re-checks the lease fence, the cancel
generation and the reservation inside the transaction.

M3.3 made the worker resumable. A claim is a durable lease with an expiring
fence; a draft is a versioned checkpoint; a settlement is a compare-and-set. A
worker that dies between the provider call and the publish leaves the draft in
the checkpoint, so the next worker publishes *that* instead of paying for the
same response again: one call, one charge, however many times the process
restarts.
"""

from __future__ import annotations

import sys
import time
from dataclasses import dataclass
from typing import Any
from uuid import uuid4

from ..config import Settings
from ..domain.errors import AxiomError
from ..research import citation_index
from ..storage.db import Database
from . import ledger, leases
from . import runs as R


@dataclass
class WorkerOutcome:
    run_id: str
    state: str
    stop_reason: str | None
    operations: int
    charged_microusd: int | None
    notes: list[str]


class _ProviderFailure(Exception):
    """A draft that will never exist: the run fails with a recorded charge basis."""

    def __init__(self, stop_reason: str, charged_microusd: int | None, note: str) -> None:
        super().__init__(note)
        self.stop_reason = stop_reason
        self.charged_microusd = charged_microusd
        self.note = note


def _log_worker_event(kind: str, detail: str, worker_id: str) -> None:
    """Record a worker-loop event on stderr, then keep serving.

    Deliberately plain `print(file=sys.stderr)` rather than a logging config: the worker
    is launched as a bare process by infra/scripts/worker.py, whose stdout/stderr are
    discarded, so a logging handler would need configuring to be seen at all. This is
    visible when the worker is run in the foreground, which is when someone is debugging
    exactly this.
    """
    stamp = time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime())
    print(f"[worker {worker_id} {stamp}] {kind}: {detail}", file=sys.stderr, flush=True)


def run_worker_loop(settings: Settings, *, once: bool = False,
                    poll_seconds: float = 1.0, run_id: str | None = None) -> int:
    db = Database(settings.database_url)
    db.open()
    worker_id = f"worker-{uuid4().hex[:8]}"
    try:
        while True:
            try:
                outcome = execute_once(settings, db, worker_id=worker_id, run_id=run_id)
            except leases.FencingError as exc:
                # A fenced step is NORMAL: a run was cancelled or re-leased while this
                # worker held it. Losing the lease is the designed outcome, not a fault,
                # and it must not take the process down. Before this was caught here,
                # one fenced run killed the worker for the rest of the session and every
                # subsequent drafted run sat queued — which surfaced as eight phone specs
                # timing out at ~45s and looked like a regression in unrelated code.
                _log_worker_event("fenced", str(exc), worker_id)
                if once:
                    return 0
                time.sleep(max(poll_seconds, 0.1))
                continue
            except Exception as exc:  # noqa: BLE001 - a worker loop must outlive one run
                # Anything else is unexpected, but a long-lived worker that dies on a
                # single bad run converts one failure into a dead queue. Record it and
                # keep serving; the run itself has already been left in a recoverable
                # state by execute_once's own handlers.
                _log_worker_event("error", f"{type(exc).__name__}: {exc}", worker_id)
                if once:
                    return 1
                time.sleep(max(poll_seconds, 0.1))
                continue
            if once:
                return 0
            if outcome is None:
                time.sleep(max(poll_seconds, 0.1))
            elif run_id:
                return 0
    except KeyboardInterrupt:  # pragma: no cover - operator interrupt
        return 0
    finally:
        db.close()


def execute_once(settings: Settings, db: Database, *, worker_id: str,
                 run_id: str | None = None) -> WorkerOutcome | None:
    with db.transaction() as conn:
        claimed = leases.claim_run(conn, worker_id=worker_id, run_id=run_id)
        if claimed is None:
            return _nothing_to_do(conn, run_id)
        carried = ledger.read_checkpoint(
            conn, notebook_id=claimed.notebook_id, run_id=claimed.run_id,
            step_id=claimed.step_id)
        ledger.write_checkpoint(
            conn, claimed, phase="claimed",
            payload={"worker_id": worker_id,
                     "carried_from": (carried or {}).get("carried_from")})
        inputs = _context_inputs(conn, claimed)

    if carried is not None:
        resumed = _resume_from_checkpoint(db, claimed, carried)
        if resumed is not None:
            return resumed

    try:
        draft = _draft(settings, claimed, inputs)
    except _ProviderFailure as failure:
        with db.transaction() as conn:
            leases.assert_lease(conn, claimed, claimed.fence)
            R.settle(conn, claimed, state="failed", stop_reason=failure.stop_reason,
                     charged_microusd=failure.charged_microusd)
        return WorkerOutcome(str(claimed.run_id), "failed", failure.stop_reason, 0,
                             failure.charged_microusd, [failure.note])

    # Record the draft before touching the graph. If this process dies here, the
    # next worker publishes the recorded draft instead of re-calling the provider.
    with db.transaction() as conn:
        leases.assert_lease(conn, claimed, claimed.fence)
        ledger.write_checkpoint(
            conn, claimed, phase="drafted", payload={
                "operations": draft.operations,
                "proposal_ids": list(draft.proposal_ids),
                "stop_reason": draft.stop_reason,
                "notes": list(draft.notes),
                "charged_microusd": draft.charged_microusd,
                "provider_request_id": draft.provider_request_id,
                "provider_call_started": True,
            })

    return _publish_and_settle(db, claimed, draft, notes=list(draft.notes))


def _nothing_to_do(conn: Any, run_id: str | None) -> WorkerOutcome | None:
    if not run_id:
        return None
    latest = conn.execute(
        "SELECT * FROM runs WHERE run_id = %(run_id)s::uuid", {"run_id": run_id},
    ).fetchone()
    if latest is not None and latest["state"] in {"cancelled", "completed", "failed"}:
        return WorkerOutcome(str(latest["run_id"]), latest["state"],
                             latest["stop_reason"], 0, None,
                             ["run is no longer claimable; nothing was written"])
    return None


def _context_inputs(conn: Any, claimed: leases.ClaimedRun) -> dict[str, Any]:
    citation_refs = citation_index.passage_index(conn, claimed.notebook_id)
    target_revisions = {
        str(row["object_id"]): row["revision"]
        for row in conn.execute(
            """SELECT DISTINCT ON (object_id) object_id, revision
               FROM object_versions
               WHERE notebook_id = %s AND branch_id = %s
               ORDER BY object_id, revision DESC""",
            (claimed.notebook_id, claimed.branch_id),
        ).fetchall()
    }
    return {"citation_refs": citation_refs, "target_revisions": target_revisions}


def _resume_from_checkpoint(db: Database, claimed: leases.ClaimedRun,
                            carried: dict[str, Any]) -> WorkerOutcome | None:
    """Continue a carried step without redoing work it already did.

    A parent that published is not republished; a parent that drafted is
    republished from its recorded draft. Either way the provider is not called
    again and no second charge is created.
    """
    parent = (carried.get("payload") or {}).get("parent") or {}
    phase = parent.get("phase")
    parent_payload = parent.get("payload") or {}
    if phase == "published":
        with db.transaction() as conn:
            leases.assert_lease(conn, claimed, claimed.fence)
            R.settle(conn, claimed, state="completed",
                     stop_reason=parent_payload.get("stop_reason") or "carried",
                     charged_microusd=0)
        return WorkerOutcome(str(claimed.run_id), "completed", "carried", 0, 0, [
            "continuation carried an already-published step; nothing was redone"])
    if phase != "drafted":
        return None
    draft = _CarriedDraft(parent_payload)
    if not draft.operations:
        return None
    return _publish_and_settle(db, claimed, draft,
                               notes=["published the parent's recorded draft "
                                      "without a second provider call"])


class _CarriedDraft:
    """A draft rehydrated from a checkpoint; enough to publish, never to bill."""

    def __init__(self, payload: dict[str, Any]) -> None:
        self.operations = list(payload.get("operations") or [])
        self.proposal_ids = list(payload.get("proposal_ids") or [])
        self.stop_reason = payload.get("stop_reason")
        self.notes = list(payload.get("notes") or [])
        # Carried work was already accounted to the parent; the child owes
        # nothing, so it must not present the parent's request id as its own:
        # the ledger would (rightly) refuse to account that request twice.
        self.charged_microusd = 0
        self.provider_request_id = None
        self.confidence = "draft"
        self.evidence_ids: list[str] = []
        self.asks_for_field_evidence = False

    def repaired(self, error: AxiomError) -> "_CarriedDraft":
        return self


def _draft(settings: Settings, claimed: leases.ClaimedRun,
           inputs: dict[str, Any]) -> Any:
    from ..providers.base import ProviderContext
    from ..providers.registry import provider_for

    context = ProviderContext(
        run_id=str(claimed.run_id),
        objective=claimed.objective,
        action=claimed.action,
        scope_kind=claimed.scope_kind,
        selected_node_ids=claimed.selected_node_ids,
        user_text=claimed.user_text,
        budget=claimed.budget,
        model=claimed.model,
        citation_refs=inputs["citation_refs"],
        target_revisions=inputs["target_revisions"],
        allowed_passage_ids=[ref["passage_id"]
                             for ref in inputs["citation_refs"].values()],
    )
    try:
        return provider_for(settings, claimed.provider).complete(context)
    except AxiomError as exc:
        raise _ProviderFailure(exc.code, 0, exc.message) from exc
    except Exception as exc:  # provider fault, never silently replayed
        # The request may have reached the provider: the charge is recorded as
        # uncertain (None), not as zero, and the call is never retried blindly.
        raise _ProviderFailure("provider_error", None, str(exc)) from exc


def _publish_and_settle(db: Database, claimed: leases.ClaimedRun, draft: Any,
                        *, notes: list[str]) -> WorkerOutcome:
    from ..runs import control

    operations_written = 0
    for attempt in range(2):
        try:
            operations_written = control.deliver(db, claimed, draft)
            break
        except leases.FencingError as exc:
            # The lease, the cancel generation or the reservation moved. Nothing
            # was written and nothing may be written: stop, do not retry.
            return WorkerOutcome(str(claimed.run_id), "cancelled",
                                 "fenced", 0, None,
                                 notes + [f"refused: {exc.message}"])
        except AxiomError as exc:
            if attempt == 1 or exc.code not in {"invalid_operation", "revision_conflict"}:
                reason = _pause_reason(draft, exc)
                try:
                    with db.transaction() as conn:
                        leases.assert_lease(conn, claimed, claimed.fence)
                        R.settle(conn, claimed, state="paused", stop_reason=reason,
                                 charged_microusd=draft.charged_microusd)
                except leases.FencingError as fenced:
                    # The lease moved between the failure and the settle. Recording a
                    # pause would now mean writing through a lease we no longer hold,
                    # so stop instead. This MUST be caught here: it is raised inside a
                    # handler, and letting it escape reaches run_worker_loop, which
                    # catches only KeyboardInterrupt — one fenced run then killed the
                    # worker for the rest of the session, and every later drafted run
                    # sat queued until phone specs timed out at ~45s. A fenced step is
                    # expected and normal; only the process dying is not.
                    return WorkerOutcome(str(claimed.run_id), "cancelled", "fenced", 0,
                                        None, notes + [f"refused: {fenced.message}"])
                return WorkerOutcome(str(claimed.run_id), "paused", reason, 0,
                                     draft.charged_microusd, notes + [exc.message])
            draft = draft.repaired(exc)
            notes.append(f"repair: {exc.message[:200]}")
    with db.transaction() as conn:
        leases.assert_lease(conn, claimed, claimed.fence)
        R.settle(conn, claimed, state="completed", stop_reason=draft.stop_reason,
                 charged_microusd=draft.charged_microusd,
                 provider_request_id=draft.provider_request_id)
    return WorkerOutcome(str(claimed.run_id), "completed", draft.stop_reason,
                         operations_written, draft.charged_microusd, notes)


def _pause_reason(draft: Any, exc: AxiomError) -> str:
    # A stale target is the most actionable reason: the owner changed something
    # and must decide, so it outranks "we need more evidence".
    if exc.code == "revision_conflict":
        return "stale_target"
    if getattr(draft, "asks_for_field_evidence", False):
        return "needs_evidence"
    return "validation_failed"
