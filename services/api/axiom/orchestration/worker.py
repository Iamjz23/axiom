"""The worker: claim one run, execute one skill, propose typed operations.

It runs the same package as the API and writes only through the canonical
writer. Before any semantic write it re-checks the lease fence, the cancel
generation and every target revision inside the transaction.
"""

from __future__ import annotations

import json
import time
from dataclasses import dataclass
from typing import Any
from uuid import UUID, uuid4

from ..config import Settings
from ..domain import commands as C
from ..domain.errors import AxiomError
from ..research import citation_index
from ..storage.db import Database
from ..storage.writer import commit_command
from . import runs as R


@dataclass
class WorkerOutcome:
    run_id: str
    state: str
    stop_reason: str | None
    operations: int
    charged_microusd: int | None
    notes: list[str]


def run_worker_loop(settings: Settings, *, once: bool = False,
                    poll_seconds: float = 1.0, run_id: str | None = None) -> int:
    db = Database(settings.database_url)
    db.open()
    worker_id = f"worker-{uuid4().hex[:8]}"
    try:
        while True:
            outcome = execute_once(settings, db, worker_id=worker_id, run_id=run_id)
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
    from ..providers.base import ProviderContext
    from ..providers.registry import provider_for

    with db.transaction() as conn:
        claimed = R.claim_run(conn, worker_id=worker_id, run_id=run_id)
        if claimed is None:
            latest = conn.execute(
                "SELECT * FROM runs WHERE (%(run_id)s::uuid IS NULL OR run_id = %(run_id)s::uuid) "
                "ORDER BY created_at DESC LIMIT 1", {"run_id": run_id},
            ).fetchone() if run_id else None
            if latest is not None and latest["state"] in {"cancelled", "completed", "failed"}:
                return WorkerOutcome(str(latest["run_id"]), latest["state"],
                                     latest["stop_reason"], 0, None,
                                     ["run is no longer claimable; nothing was written"])
            return None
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
    context = ProviderContext(
        run_id=str(claimed.run_id),
        objective=claimed.objective,
        action=claimed.action,
        scope_kind=claimed.scope_kind,
        selected_node_ids=claimed.selected_node_ids,
        user_text=claimed.user_text,
        budget=claimed.budget,
        model=claimed.model,
        citation_refs=citation_refs,
        target_revisions=target_revisions,
        allowed_passage_ids=[ref["passage_id"] for ref in citation_refs.values()],
    )
    try:
        draft = provider_for(settings, claimed.provider).complete(context)
    except AxiomError as exc:
        with db.transaction() as conn:
            R.assert_lease(conn, claimed, claimed.fence)
            R.settle(conn, claimed, state="failed", stop_reason=exc.code,
                     charged_microusd=0)
        return WorkerOutcome(str(claimed.run_id), "failed", exc.code, 0, 0, [exc.message])
    except Exception as exc:  # provider fault, never silently replayed
        with db.transaction() as conn:
            R.assert_lease(conn, claimed, claimed.fence)
            R.settle(conn, claimed, state="failed", stop_reason="provider_error",
                     charged_microusd=None)
        return WorkerOutcome(str(claimed.run_id), "failed", "provider_error", 0, None,
                             [str(exc)])

    notes = list(draft.notes)
    operations_written = 0
    for attempt in range(2):
        try:
            operations_written = _publish(settings, db, claimed, draft)
            break
        except AxiomError as exc:
            if attempt == 1 or exc.code not in {"invalid_operation", "revision_conflict"}:
                with db.transaction() as conn:
                    R.assert_lease(conn, claimed, claimed.fence)
                    R.settle(conn, claimed, state="paused",
                             stop_reason=_pause_reason(draft, exc),
                             charged_microusd=draft.charged_microusd)
                return WorkerOutcome(str(claimed.run_id), "paused",
                                     _pause_reason(draft, exc), 0,
                                     draft.charged_microusd, notes + [exc.message])
            draft = draft.repaired(exc)
            notes.append(f"repair: {exc.message[:200]}")
    with db.transaction() as conn:
        R.assert_lease(conn, claimed, claimed.fence)
        R.settle(conn, claimed, state="completed",
                 stop_reason=draft.stop_reason, charged_microusd=draft.charged_microusd,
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


def _publish(settings: Settings, db: Database, claimed: R.ClaimedRun, draft: Any) -> int:
    """Commit the proposal batch under the run's fence, in one transaction."""
    if not draft.operations:
        return 0
    with db.transaction() as conn:
        R.assert_lease(conn, claimed, claimed.fence)
        envelope = C.parse_envelope({
            "schema_version": 1,
            "command_id": str(uuid4()),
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
                 json.dumps(getattr(draft, "evidence_ids", []))),
            )
    return len(draft.operations)
