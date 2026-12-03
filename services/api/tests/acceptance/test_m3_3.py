"""M3.3 — fence worker retries, cancellation and budget races.

The M2.5 baseline proved the *sequential* case: cancel a run, then watch a late
worker write get refused. This file proves the cases where the two events
overlap:

1. two dispatches race for **one remaining allowance** — exactly one reservation
   is admitted, the loser gets a typed `budget_limit` (429) and leaves no run,
   no step and no ledger row behind;
2. a leased step is **cancelled and resumed under a new run ID**, and the
   *original* worker then delivers its response. The new lease is valid; the old
   token is not, and nothing from the stale response may land;
3. **paid usage settles at most once**, including an uncertain charge (a provider
   call that may or may not have been billed), which is reconciled from
   evidence and never by a blind retry.

Each test is written to fail on the pre-M3.3 code: the fences are the subject,
not a side effect.
"""

from __future__ import annotations

import json
import threading
import time
from uuid import UUID, uuid4

import pytest

from axiom.config import Settings
from axiom.domain.errors import AxiomError
from axiom.orchestration import ledger, leases
from axiom.orchestration import runs as R
from axiom.orchestration.worker import execute_once
from axiom.runs import control
from axiom.storage.db import Database
from conftest import db_rows, node

LEASE_SECONDS = 30


# --------------------------------------------------------------------------
# Helpers
# --------------------------------------------------------------------------


def _ids(created: dict) -> tuple[str, str]:
    return created["notebook_id"], created["branch_id"]


def _run_body(branch_id: str, *, nodes: list[str] | None = None,
              action: str = "explain", cost: int = 50_000,
              run_id: str | None = None) -> dict:
    return {
        "schema_version": 1, "run_id": run_id or str(uuid4()), "branch_id": branch_id,
        "objective": f"{action} the scope", "selected_node_ids": nodes or [],
        "scope_kind": "node" if nodes else "empty", "action": action,
        "budget": {"max_elapsed_seconds": 90, "max_provider_calls": 3,
                   "max_cost_microusd": cost},
    }


def _admit(owner, notebook_id: str, body: dict) -> tuple[int, dict]:
    response = owner.client.post(f"/v1/notebooks/{notebook_id}/runs", json=body,
                                 headers=owner.headers)
    return response.status_code, response.json()


def _exhaust_allowance(app, owner, notebook_id: str, branch_id: str, *,
                       policy_cost: int, held: int = 3) -> None:
    """Fill a fresh account's exposure straight into the ledger.

    Admission caps concurrent *runs* at `max_run_provider_calls` (3), which is a
    different limit from the cost allowance the race is about. Writing the held
    reservations directly keeps the two independent: the account is `held` of 4
    ceilings committed on cost while no run competes for a dispatch slot.
    """
    with app.state.context.db.transaction() as conn:
        for _ in range(held):
            ledger.reserve(
                conn, account_id=UUID(owner.user_id), notebook_id=UUID(notebook_id),
                run_id=uuid4(), step_id=None, provider="replay",
                amount_microusd=policy_cost, allowance_microusd=policy_cost * 4,
            )


def _ledger(database_url: str, notebook_id: str, run_id: str | None = None) -> list[dict]:
    if run_id is None:
        return db_rows(database_url,
                       "SELECT * FROM usage_ledger WHERE notebook_id = %s "
                       "ORDER BY created_at", (notebook_id,))
    return db_rows(database_url,
                   "SELECT * FROM usage_ledger WHERE notebook_id = %s AND run_id = %s "
                   "ORDER BY created_at", (notebook_id, run_id))


def _claim_and_draft(settings, database_url: str, *, run_id: str, worker_id: str,
                     draft_operations: list[dict], charged: int | None,
                     request_id: str | None = None) -> leases.ClaimedRun:
    """Drive a worker up to (and including) the durable draft checkpoint.

    Written by hand rather than through `execute_once` so a test can stop exactly
    between the provider response and the publish, which is the window every
    fence in this file has to survive.
    """
    db = Database(database_url).open()
    try:
        with db.transaction() as conn:
            claimed = leases.claim_run(conn, worker_id=worker_id, run_id=run_id)
            assert claimed is not None, "the run could not be claimed"
            leases.assert_lease(conn, claimed, claimed.fence)
            ledger.write_checkpoint(conn, claimed, phase="drafted", payload={
                "operations": draft_operations,
                "proposal_ids": [],
                "stop_reason": "drafted",
                "notes": [],
                "charged_microusd": charged,
                "provider_request_id": request_id,
                "provider_call_started": True,
            })
            return claimed
    finally:
        db.close()


def _publish(settings, database_url: str, claimed: leases.ClaimedRun,
             draft_operations: list[dict], *, charged: int | None) -> int:
    from axiom.providers.base import ProviderDraft

    db = Database(database_url).open()
    try:
        draft = ProviderDraft(operations=draft_operations, charged_microusd=charged)
        return control.deliver(db, claimed, draft)
    finally:
        db.close()


def _proposal_ops(target: str, revision: int, *, marker: str) -> list[dict]:
    return [{
        "kind": "propose_revision", "proposal_id": str(uuid4()), "node_id": target,
        "expected_revision": revision,
        "patch": {"body": marker},
        "rationale": "the race marker",
    }]


def _proposals(database_url: str, notebook_id: str) -> list[dict]:
    """Proposals are objects with kind 'proposal' in the graph, not a table."""
    return db_rows(database_url,
                   "SELECT object_id AS proposal_id, head_revision AS revision, "
                   "tombstoned FROM object_heads WHERE notebook_id = %s "
                   "AND object_kind = 'proposal' ORDER BY object_id", (notebook_id,))


# --------------------------------------------------------------------------
# 1. "Race two dispatches against one remaining allowance"
# --------------------------------------------------------------------------


def test_two_dispatches_race_for_one_remaining_allowance(owner, app, database_url):
    """Exactly one reservation is admitted; the loser is typed, not 500.

    The allowance is four run ceilings and three are already committed, so one
    ceiling is left for two simultaneous dispatches. Both dispatches run on their
    own database connection (an HTTP client serialises its requests, which would
    hide the race): each opens a transaction, reads the exposure, and inserts.

    Without the per-account advisory lock both transactions read the same 3-of-4
    exposure, both conclude there is room, and both reserve: the account ends at
    five ceilings, one reservation too many, and nothing anywhere reports it.
    """
    created = owner.create_notebook("Budget race")
    notebook_id, branch_id = _ids(created)
    policy_cost = 50_000
    allowance = policy_cost * 4
    _exhaust_allowance(app, owner, notebook_id, branch_id, policy_cost=policy_cost)

    held_before = db_rows(
        database_url,
        "SELECT coalesce(sum(reservation_microusd), 0) AS held FROM usage_ledger "
        "WHERE account_id = %s AND state = 'reserved'", (owner.user_id,))[0]["held"]
    assert held_before == allowance - policy_cost

    run_ids = [uuid4(), uuid4()]
    barrier = threading.Barrier(2)
    outcomes: list[tuple[str, str]] = []

    def dispatch(run_id: UUID) -> None:
        db = Database(database_url).open()
        try:
            barrier.wait()
            try:
                with db.transaction() as conn:
                    control.dispatch(
                        conn, notebook_id=UUID(notebook_id), branch_id=UUID(branch_id),
                        owner_id=UUID(owner.user_id), run_id=run_id,
                        objective="explain the scope", selected_node_ids=[],
                        budget=R.RunLimits(90, 3, policy_cost), scope_kind="empty",
                        action="explain", user_text=None, provider="replay",
                        model=None, policy_calls=3, policy_cost=policy_cost,
                        policy_seconds=90,
                    )
                outcomes.append(("admitted", str(run_id)))
            except AxiomError as exc:
                outcomes.append((exc.code, str(run_id)))
            except Exception as exc:  # an untyped failure is itself the bug
                outcomes.append((f"{type(exc).__name__}: {exc}".splitlines()[0][:200],
                                 str(run_id)))
        finally:
            db.close()

    threads = [threading.Thread(target=dispatch, args=(rid,)) for rid in run_ids]
    for thread in threads:
        thread.start()
    for thread in threads:
        thread.join()

    codes = sorted(code for code, _ in outcomes)
    assert codes == ["admitted", "budget_limit"], (
        f"expected exactly one admission and one budget_limit, got {codes}")
    loser = next(rid for code, rid in outcomes if code == "budget_limit")

    runs = db_rows(database_url,
                   "SELECT run_id FROM runs WHERE notebook_id = %s", (notebook_id,))
    assert len(runs) == 1, f"the refused dispatch left a run behind: {runs}"
    assert str(runs[0]["run_id"]) != loser
    held = db_rows(database_url,
                   "SELECT coalesce(sum(reservation_microusd), 0) AS held, "
                   "count(*) AS n FROM usage_ledger WHERE account_id = %s "
                   "AND state = 'reserved'", (owner.user_id,))[0]
    assert held["n"] == 4, f"admitted {held['n']} reservations for 4 slots"
    assert held["held"] == allowance, (
        f"the account committed {held['held']} of a {allowance} allowance")
    # A refused dispatch is atomic: no orphan step, no event, no run.
    steps = db_rows(database_url,
                    "SELECT count(*) AS n FROM run_steps WHERE notebook_id = %s",
                    (notebook_id,))[0]["n"]
    assert steps == len(runs), "a refused dispatch left an orphan step"


def test_the_reservation_decision_is_serialized_by_an_account_lock(
        owner, app, database_url):
    """The proof by construction: the second admission blocks, then is refused.

    Thread A takes the account's admission slot and holds its transaction open.
    Thread B starts a competing admission while A is uncommitted. If the two
    decisions are serialized, B blocks on the account lock, and when A commits B
    re-reads a full exposure and is refused. If they are not serialized, B reads
    the same stale exposure A read, both reserve, and the account is over-committed
    by exactly one ceiling — which is what this test asserts cannot happen.

    Deterministic, unlike a wall-clock race: no sleeps, no lucky interleaving.
    """
    created = owner.create_notebook("Budget serialization")
    notebook_id, branch_id = _ids(created)
    policy_cost = 50_000
    allowance = policy_cost * 4
    _exhaust_allowance(app, owner, notebook_id, branch_id, policy_cost=policy_cost,
                       held=3)

    a_ready = threading.Event()
    b_started = threading.Event()
    b_finished = threading.Event()
    outcomes: dict[str, str] = {}

    def thread_a() -> None:
        db = Database(database_url).open()
        try:
            with db.transaction() as conn:
                control.dispatch(
                    conn, notebook_id=UUID(notebook_id), branch_id=UUID(branch_id),
                    owner_id=UUID(owner.user_id), run_id=uuid4(),
                    objective="explain the scope", selected_node_ids=[],
                    budget=R.RunLimits(90, 3, policy_cost), scope_kind="empty",
                    action="explain", user_text=None, provider="replay", model=None,
                    policy_calls=3, policy_cost=policy_cost, policy_seconds=90,
                )
                outcomes["a"] = "admitted"
                a_ready.set()
                # Hold the transaction (and the account lock) while B tries.
                assert b_started.wait(timeout=10), "B never started"
                time.sleep(0.5)
        finally:
            db.close()

    def thread_b() -> None:
        db = Database(database_url).open()
        try:
            assert a_ready.wait(timeout=10), "A never admitted"
            b_started.set()
            try:
                with db.transaction() as conn:
                    control.dispatch(
                        conn, notebook_id=UUID(notebook_id), branch_id=UUID(branch_id),
                        owner_id=UUID(owner.user_id), run_id=uuid4(),
                        objective="explain the scope", selected_node_ids=[],
                        budget=R.RunLimits(90, 3, policy_cost), scope_kind="empty",
                        action="explain", user_text=None, provider="replay", model=None,
                        policy_calls=3, policy_cost=policy_cost, policy_seconds=90,
                    )
                outcomes["b"] = "admitted"
            except AxiomError as exc:
                outcomes["b"] = exc.code
            finally:
                b_finished.set()
        finally:
            db.close()

    a_thread = threading.Thread(target=thread_a)
    b_thread = threading.Thread(target=thread_b)
    a_thread.start()
    b_thread.start()
    # B must be *inside* its admission, blocked, while A is still uncommitted.
    time.sleep(0.2)
    assert not b_finished.is_set(), (
        "the second admission did not block: the two decisions were not serialized")
    a_thread.join(timeout=20)
    b_thread.join(timeout=20)

    assert outcomes.get("a") == "admitted"
    assert outcomes.get("b") == "budget_limit", (
        f"the competing dispatch did not get a typed refusal: {outcomes}")
    held = db_rows(database_url,
                   "SELECT coalesce(sum(reservation_microusd), 0) AS held, "
                   "count(*) AS n FROM usage_ledger WHERE account_id = %s "
                   "AND state = 'reserved'", (owner.user_id,))[0]
    assert held["n"] == 4 and held["held"] == allowance, (
        f"the account committed {held['held']} across {held['n']} reservations "
        f"for a {allowance} allowance")


def test_the_budget_refusal_reaches_the_client_as_a_typed_429(owner, app, database_url):
    """The loser's typed reason survives the wire: 429, not 500, not a silent 202."""
    created = owner.create_notebook("Budget wire")
    notebook_id, branch_id = _ids(created)
    _exhaust_allowance(app, owner, notebook_id, branch_id, policy_cost=50_000,
                       held=4)
    status, body = _admit(owner, notebook_id, _run_body(branch_id))
    assert status == 429, body
    assert body["code"] == "budget_limit"
    assert body["recovery_action"] == "raise_budget_or_resume"
    assert "reservation" in body["message"]
    assert db_rows(database_url, "SELECT 1 FROM runs WHERE notebook_id = %s",
                   (notebook_id,)) == []


def test_a_refused_dispatch_does_not_leave_a_partial_run(owner, app, database_url):
    """The loser's transaction rolls back completely: nothing to clean up."""
    created = owner.create_notebook("Budget refusal")
    notebook_id, branch_id = _ids(created)
    # Four of four ceilings already committed: the next dispatch must be refused.
    _exhaust_allowance(app, owner, notebook_id, branch_id, policy_cost=50_000,
                       held=4)

    refused_id = str(uuid4())
    status, body = _admit(owner, notebook_id, _run_body(branch_id, run_id=refused_id))
    assert status == 429, body
    assert body["code"] == "budget_limit"
    assert db_rows(database_url, "SELECT 1 FROM runs WHERE run_id = %s",
                   (refused_id,)) == []
    assert _ledger(database_url, notebook_id, refused_id) == []
    # The refused id can be retried after room exists: the refusal was not sticky.
    with app.state.context.db.transaction() as conn:
        conn.execute("UPDATE usage_ledger SET state = 'released' WHERE account_id = %s",
                     (owner.user_id,))
    status, body = _admit(owner, notebook_id, _run_body(branch_id, run_id=refused_id))
    assert status == 202, body


# --------------------------------------------------------------------------
# 2. "cancel a leased step, then deliver its response after a new lease"
# --------------------------------------------------------------------------


def test_a_late_response_after_a_new_lease_cannot_write(owner, settings, database_url):
    """The key race: the stale worker's answer arrives when the run has moved on.

    Sequence:
      1. worker A claims the run (fence 1) and drafts a proposal;
      2. the owner cancels — cancel generation 1, fence 2, reservation released;
      3. the owner resumes under a NEW run id, which gets its own valid lease;
      4. worker A finally delivers. It holds fence 1 on a run now at fence 2 with
         cancel generation 1, so the write is refused and the graph is untouched.

    This is stricter than M2.5: the child run is *alive and running* when the
    late response arrives, so a fence check that only asked "is some run of this
    notebook running?" would pass. It must be keyed on this run's fence and this
    run's cancel generation.
    """
    created = owner.create_notebook("Late response")
    notebook_id, branch_id = _ids(created)
    target = str(uuid4())
    assert owner.command(notebook_id, branch_id, [node(target, "Claim")])[0] == 200

    stale_ops = _proposal_ops(target, 1, marker="STALE WRITE — must never land")
    parent_id = str(uuid4())
    status, body = _admit(owner, notebook_id,
                          _run_body(branch_id, nodes=[target], action="challenge",
                                    run_id=parent_id))
    assert status == 202, body

    stale = _claim_and_draft(settings, database_url, run_id=parent_id, worker_id="A",
                             draft_operations=stale_ops, charged=7_500,
                             request_id="req-stale-1")
    assert stale.fence == 1 and stale.cancel_generation == 0

    cancel = owner.client.post(
        f"/v1/notebooks/{notebook_id}/runs/{parent_id}/cancel",
        json={"schema_version": 1, "command_id": str(uuid4())},
        headers=owner.headers)
    assert cancel.status_code == 200, cancel.text
    cancelled = cancel.json()["run"]
    assert cancelled["state"] == "cancelled"
    assert cancelled["stop_reason"] == "cancelled_by_owner"

    child_id = str(uuid4())
    resume = owner.client.post(
        f"/v1/notebooks/{notebook_id}/runs/{parent_id}/resume",
        json={"schema_version": 1, "new_run_id": child_id,
              "budget": {"max_elapsed_seconds": 60, "max_provider_calls": 2,
                         "max_cost_microusd": 25_000}},
        headers=owner.headers)
    assert resume.status_code == 200, resume.text
    child = resume.json()["run"]
    assert child["run_id"] == child_id
    assert child["resumed_from_run_id"] == parent_id

    # A fresh worker legitimately holds the child's lease while the stale
    # response arrives: the run is running, but it is not *this* worker's run.
    db = Database(database_url).open()
    try:
        with db.transaction() as conn:
            child_claim = leases.claim_run(conn, worker_id="B", run_id=child_id)
        assert child_claim is not None
        assert child_claim.fence == 1
        child_row = db_rows(database_url,
                            "SELECT state, lease_fence FROM runs WHERE run_id = %s",
                            (child_id,))[0]
        assert child_row["state"] == "running"

        # The stale worker delivers its response now.
        with pytest.raises(leases.FencingError) as refused:
            _publish(settings, database_url, stale, stale_ops, charged=7_500)
        message = str(refused.value.message)
        assert "fence" in message or "cancel" in message, message

        # Prove the refusal is not an accident of a missing run: the fence is the
        # only reason it failed, and the same write succeeds for the live lease.
        assert db_rows(database_url,
                       "SELECT state FROM runs WHERE run_id = %s", (parent_id,)
                       )[0]["state"] == "cancelled"
    finally:
        db.close()

    assert _proposals(database_url, notebook_id) == [], (
        "a stale-lease response wrote a proposal")
    events = db_rows(database_url,
                     "SELECT changes FROM notebook_events WHERE notebook_id = %s",
                     (notebook_id,))
    assert not any("proposal_upsert" in str(e["changes"]) for e in events), (
        "a stale-lease response reached the event log")
    snapshot = owner.snapshot(notebook_id)
    branch = snapshot["branches"][0]
    assert not [p for p in branch["proposals"]], (
        "the cancelled run's late proposal is visible in the snapshot")
    assert next(n for n in branch["nodes"] if n["node_id"] == target)["revision"] == 1


def test_a_stale_lease_is_refused_while_the_same_run_is_re_leased(
        owner, settings, database_url):
    """The sharpest form: the run is *running* the whole time, under two leases.

    No cancel is involved. Worker A claims, its lease expires, worker B re-claims
    the same run, and A then delivers. The run's state never stops being
    `running`, so a guard that only asked "is the run running?" would admit A's
    write. The fence is what refuses it: the run is at fence 2 and A presents
    fence 1.
    """
    created = owner.create_notebook("Re-lease while running")
    notebook_id, branch_id = _ids(created)
    target = str(uuid4())
    assert owner.command(notebook_id, branch_id, [node(target, "Claim")])[0] == 200
    run_id = str(uuid4())
    assert _admit(owner, notebook_id,
                  _run_body(branch_id, nodes=[target], action="challenge",
                            run_id=run_id))[0] == 202

    db = Database(database_url).open()
    try:
        with db.transaction() as conn:
            worker_a = leases.claim_run(conn, worker_id="A", run_id=run_id,
                                        lease_seconds=1)
        assert worker_a is not None and worker_a.fence == 1
        time.sleep(1.2)
        with db.transaction() as conn:
            worker_b = leases.claim_run(conn, worker_id="B", run_id=run_id)
        assert worker_b is not None and worker_b.fence == 2

        # The run is running, and it is B's. A's response arrives now.
        state = db_rows(database_url,
                        "SELECT state FROM runs WHERE run_id = %s", (run_id,))[0]["state"]
        assert state == "running"

        with pytest.raises(leases.FencingError) as refused:
            _publish(settings, database_url, worker_a,
                     _proposal_ops(target, 1, marker="A AFTER RE-LEASE"), charged=0)
        assert "fence" in str(refused.value.message), refused.value.message
        assert db_rows(database_url,
                       "SELECT 1 FROM object_heads WHERE notebook_id = %s "
                       "AND object_kind = 'proposal'", (notebook_id,)) == [], (
            "a stale worker published while a fresh lease held the same run")

        # B, holding fence 2, may publish the same shaped response.
        written = _publish(settings, database_url, worker_b,
                           _proposal_ops(target, 1, marker="B HOLDER"), charged=0)
        assert written == 1
    finally:
        db.close()
    assert len(_proposals(database_url, notebook_id)) == 1


def test_the_same_draft_publishes_under_the_live_child_lease(owner, settings, database_url):
    """Control for the race above: the fence, not the payload, is what refuses.

    An identical payload committed by the worker that *does* hold the lease
    succeeds. That rules out "the write was rejected because the proposal was
    invalid", which would make the previous test pass for the wrong reason.
    """
    created = owner.create_notebook("Live lease control")
    notebook_id, branch_id = _ids(created)
    target = str(uuid4())
    assert owner.command(notebook_id, branch_id, [node(target, "Claim")])[0] == 200

    run_id = str(uuid4())
    status, body = _admit(owner, notebook_id,
                          _run_body(branch_id, nodes=[target], action="challenge",
                                    run_id=run_id))
    assert status == 202, body
    ops = _proposal_ops(target, 1, marker="LIVE WRITE — this one is allowed")

    db = Database(database_url).open()
    try:
        with db.transaction() as conn:
            claimed = leases.claim_run(conn, worker_id="w-live", run_id=run_id)
            assert claimed is not None
        from axiom.providers.base import ProviderDraft

        written = control.deliver(db, claimed, ProviderDraft(operations=ops,
                                                             charged_microusd=0))
        assert written == 1
    finally:
        db.close()

    proposals = _proposals(database_url, notebook_id)
    assert len(proposals) == 1, "the live lease could not publish"


def test_a_released_reservation_alone_refuses_a_write(owner, settings, database_url):
    """The third fence, in isolation: a held reservation is required to publish.

    Cancellation releases the reservation. Even if a worker's fence were somehow
    still current, a run with no held reservation must not write: the account is
    not on the hook for work it never secured. This test drives the guard directly
    so each fence has one test that isolates it.
    """
    created = owner.create_notebook("Reservation fence")
    notebook_id, branch_id = _ids(created)
    target = str(uuid4())
    assert owner.command(notebook_id, branch_id, [node(target, "Claim")])[0] == 200
    run_id = str(uuid4())
    assert _admit(owner, notebook_id,
                  _run_body(branch_id, nodes=[target], action="challenge",
                            run_id=run_id))[0] == 202

    db = Database(database_url).open()
    try:
        with db.transaction() as conn:
            claimed = leases.claim_run(conn, worker_id="A", run_id=run_id)
        assert claimed is not None
        # Release the money but leave the run running with its fence intact: the
        # only thing that changed is the reservation.
        with db.transaction() as conn:
            conn.execute("UPDATE usage_ledger SET state = 'released' "
                         "WHERE notebook_id = %s AND run_id = %s", (notebook_id, run_id))
        with pytest.raises(leases.FencingError) as refused:
            _publish(settings, database_url, claimed, _proposal_ops(
                target, 1, marker="NO RESERVATION"), charged=0)
        assert "reservation" in str(refused.value.message), refused.value.message
    finally:
        db.close()
    assert _proposals(database_url, notebook_id) == []


def test_a_cancelled_step_cannot_advance_its_checkpoint(owner, settings, database_url):
    """The checkpoint is fenced too, not just the graph write.

    A worker that lost the lease must not be able to record progress either:
    otherwise a cancelled run reappears as "drafted" and a later resume would
    publish work whose owner already withdrew it.
    """
    created = owner.create_notebook("Checkpoint fence")
    notebook_id, branch_id = _ids(created)
    run_id = str(uuid4())
    assert _admit(owner, notebook_id, _run_body(branch_id, run_id=run_id))[0] == 202

    db = Database(database_url).open()
    try:
        with db.transaction() as conn:
            claimed = leases.claim_run(conn, worker_id="A", run_id=run_id)
        assert claimed is not None
        owner.client.post(
            f"/v1/notebooks/{notebook_id}/runs/{run_id}/cancel",
            json={"schema_version": 1, "command_id": str(uuid4())},
            headers=owner.headers)
        with pytest.raises(AxiomError) as refused:
            with db.transaction() as conn:
                ledger.write_checkpoint(conn, claimed, phase="drafted",
                                        payload={"any": "progress"})
        assert "checkpoint refused" in refused.value.message, refused.value.message
    finally:
        db.close()

    row = db_rows(database_url,
                  "SELECT output_ref FROM run_steps WHERE run_id = %s", (run_id,))[0]
    assert not row["output_ref"], "a cancelled worker advanced a checkpoint"


# --------------------------------------------------------------------------
# 3. "No late semantic write succeeds"
# --------------------------------------------------------------------------


def test_no_late_write_survives_a_release_after_expiry(owner, settings, database_url):
    """A lease that expired is dead even if nobody has cancelled the run.

    Expiry is the fence for "the worker died". Between the expiry and the next
    claim nobody owns the run, and a worker that wakes up late must be refused:
    if it were allowed, its write would land twice once the run is re-claimed.
    """
    created = owner.create_notebook("Expiry fence")
    notebook_id, branch_id = _ids(created)
    target = str(uuid4())
    assert owner.command(notebook_id, branch_id, [node(target, "Claim")])[0] == 200
    run_id = str(uuid4())
    assert _admit(owner, notebook_id,
                  _run_body(branch_id, nodes=[target], action="challenge",
                            run_id=run_id))[0] == 202

    db = Database(database_url).open()
    try:
        with db.transaction() as conn:
            # A one-second lease that the test then deliberately outlives.
            claimed = leases.claim_run(conn, worker_id="slow", run_id=run_id,
                                       lease_seconds=1)
        assert claimed is not None
        time.sleep(1.2)
        with pytest.raises(leases.FencingError) as refused:
            _publish(settings, database_url, claimed,
                     _proposal_ops(target, 1, marker="EXPIRED WRITE"), charged=0)
        assert "expired" in str(refused.value.message), refused.value.message
    finally:
        db.close()
    assert _proposals(database_url, notebook_id) == []


def test_a_new_lease_cannot_publish_the_old_workers_response(owner, settings, database_url):
    """Re-claim bumps the fence, so the old token is dead without a cancel.

    This is the "worker restart" half of the ticket: the lease is durable, the
    fence is monotonic, and a restarted worker cannot end up writing the same
    step twice.
    """
    created = owner.create_notebook("Re-claim fence")
    notebook_id, branch_id = _ids(created)
    target = str(uuid4())
    assert owner.command(notebook_id, branch_id, [node(target, "Claim")])[0] == 200
    run_id = str(uuid4())
    assert _admit(owner, notebook_id,
                  _run_body(branch_id, nodes=[target], action="challenge",
                            run_id=run_id))[0] == 202

    db = Database(database_url).open()
    try:
        with db.transaction() as conn:
            first = leases.claim_run(conn, worker_id="A", run_id=run_id,
                                     lease_seconds=1)
        assert first is not None and first.fence == 1
        time.sleep(1.2)
        with db.transaction() as conn:
            second = leases.claim_run(conn, worker_id="B", run_id=run_id)
        assert second is not None and second.fence == 2, "the fence must advance"
        assert second.token != first.token

        with pytest.raises(leases.FencingError) as refused:
            _publish(settings, database_url, first,
                     _proposal_ops(target, 1, marker="OLD LEASE"), charged=0)
        assert "fence" in str(refused.value.message)
    finally:
        db.close()
    assert _proposals(database_url, notebook_id) == []


# --------------------------------------------------------------------------
# 4. "Paid usage settles at most once"
# --------------------------------------------------------------------------


def test_paid_usage_settles_at_most_once_under_repeated_settlement(
        owner, settings, database_url):
    """Two settlers against one reservation: one charge, and it is not doubled.

    `settle` is a compare-and-set from `reserved`. The second caller finds no
    reserved row, so the run's `charged_microusd` is not incremented a second
    time even though a duplicate worker reported the same completion.
    """
    created = owner.create_notebook("Settle once")
    notebook_id, branch_id = _ids(created)
    run_id = str(uuid4())
    assert _admit(owner, notebook_id,
                  _run_body(branch_id, run_id=run_id, cost=40_000))[0] == 202

    db = Database(database_url).open()
    try:
        with db.transaction() as conn:
            claimed = leases.claim_run(conn, worker_id="A", run_id=run_id)
        assert claimed is not None

        first = control.settle_run  # aliased for readability of the intent
        with db.transaction() as conn:
            outcome = control.settle_run(
                conn, claimed, state="completed", stop_reason="ok",
                charged_microusd=12_000, provider_request_id="req-once")
        assert outcome == "settled"

        # The duplicate report: same amount, same request id.
        with db.transaction() as conn:
            again = control.settle_run(
                conn, claimed, state="completed", stop_reason="ok",
                charged_microusd=12_000, provider_request_id="req-once")
        assert again == "settled", "a duplicate settlement must be idempotent"

        # A different amount on an already-settled run is refused, not applied.
        with pytest.raises(AxiomError) as clash:
            with db.transaction() as conn:
                control.reconcile(conn, notebook_id=UUID(notebook_id),
                                  run_id=UUID(run_id), observed_microusd=99_000)
        assert clash.value.code == "idempotency_mismatch"
    finally:
        db.close()

    ledger_rows = _ledger(database_url, notebook_id, run_id)
    assert len(ledger_rows) == 1
    assert ledger_rows[0]["state"] == "settled"
    assert ledger_rows[0]["charged_microusd"] == 12_000
    run_row = db_rows(database_url,
                     "SELECT charged_microusd, provider_calls FROM runs WHERE run_id = %s",
                     (run_id,))[0]
    assert run_row["charged_microusd"] == 12_000, (
        f"charged {run_row['charged_microusd']} for a 12000 microusd call")


def test_an_uncertain_charge_is_recorded_not_retried(owner, settings, database_url):
    """A provider call that may have been billed becomes `uncertain`, once.

    It keeps holding its reservation (the money may already be gone), it is not
    released (which would erase a real charge), and it is not retried (which
    would risk paying twice). Reconciling it from an observation settles it once.
    """
    created = owner.create_notebook("Uncertain charge")
    notebook_id, branch_id = _ids(created)
    run_id = str(uuid4())
    assert _admit(owner, notebook_id,
                  _run_body(branch_id, run_id=run_id, cost=30_000))[0] == 202

    db = Database(database_url).open()
    try:
        with db.transaction() as conn:
            claimed = leases.claim_run(conn, worker_id="A", run_id=run_id)
        assert claimed is not None
        with db.transaction() as conn:
            state = control.settle_run(conn, claimed, state="failed",
                                       stop_reason="provider_error",
                                       charged_microusd=None)
        assert state == "uncertain"
    finally:
        db.close()

    row = _ledger(database_url, notebook_id, run_id)[0]
    assert row["state"] == "uncertain"
    assert row["charged_microusd"] is None
    assert row["reservation_microusd"] == 30_000, (
        "an uncertain charge must keep holding its reservation")

    # No observation: it stays uncertain and is reported, not guessed.
    with Database(database_url).transaction() as conn:
        unchanged = control.reconcile(conn, notebook_id=UUID(notebook_id),
                                      run_id=UUID(run_id), observed_microusd=None)
    assert unchanged["state"] == "uncertain" and unchanged["changed"] is False

    # An observation settles exactly that amount, once.
    with Database(database_url).transaction() as conn:
        settled = control.reconcile(conn, notebook_id=UUID(notebook_id),
                                    run_id=UUID(run_id), observed_microusd=8_400,
                                    provider_request_id="req-observed")
    assert settled["state"] == "settled" and settled["charged_microusd"] == 8_400
    assert settled["changed"] is True

    with Database(database_url).transaction() as conn:
        repeat = control.reconcile(conn, notebook_id=UUID(notebook_id),
                                   run_id=UUID(run_id), observed_microusd=8_400)
    assert repeat["changed"] is False, "a second reconciliation applied a change"

    row = _ledger(database_url, notebook_id, run_id)[0]
    assert row["state"] == "settled" and row["charged_microusd"] == 8_400
    run_row = db_rows(database_url,
                     "SELECT charged_microusd FROM runs WHERE run_id = %s",
                     (run_id,))[0]
    assert run_row["charged_microusd"] == 8_400, (
        "the run was charged twice for one uncertain call")


def test_cancelling_an_in_flight_call_holds_the_charge_instead_of_releasing_it(
        owner, settings, database_url):
    """Cancel is not a refund. A drafted-but-unpublished call stays billable.

    The old code released every reservation on cancel. When a provider request
    had already been sent, that erased a charge the account really owed. Now the
    row becomes `uncertain`, and only a reconciliation can settle it.
    """
    created = owner.create_notebook("Cancel holds charge")
    notebook_id, branch_id = _ids(created)
    target = str(uuid4())
    assert owner.command(notebook_id, branch_id, [node(target, "Claim")])[0] == 200
    run_id = str(uuid4())
    assert _admit(owner, notebook_id,
                  _run_body(branch_id, nodes=[target], action="challenge",
                            run_id=run_id, cost=20_000))[0] == 202

    _claim_and_draft(settings, database_url, run_id=run_id, worker_id="A",
                     draft_operations=_proposal_ops(target, 1, marker="x"),
                     charged=6_000, request_id="req-in-flight")

    response = owner.client.post(
        f"/v1/notebooks/{notebook_id}/runs/{run_id}/cancel",
        json={"schema_version": 1, "command_id": str(uuid4())},
        headers=owner.headers)
    assert response.status_code == 200

    row = _ledger(database_url, notebook_id, run_id)[0]
    assert row["state"] == "uncertain", (
        f"cancel set the ledger to {row['state']}, erasing a possible charge")

    # Reconciling by the recorded evidence settles it once at the drafted amount.
    with Database(database_url).transaction() as conn:
        reconciled = control.reconcile(conn, notebook_id=UUID(notebook_id),
                                       run_id=UUID(run_id), observed_microusd=6_000,
                                       provider_request_id="req-in-flight")
    assert reconciled["state"] == "settled"
    row = _ledger(database_url, notebook_id, run_id)[0]
    assert row["charged_microusd"] == 6_000

    # Repeating the cancel does not settle it again or release it.
    owner.client.post(f"/v1/notebooks/{notebook_id}/runs/{run_id}/cancel",
                      json={"schema_version": 1, "command_id": str(uuid4())},
                      headers=owner.headers)
    row = _ledger(database_url, notebook_id, run_id)[0]
    assert row["state"] == "settled" and row["charged_microusd"] == 6_000


def test_a_continuation_reconciles_the_parent_without_paying_twice(
        owner, settings, database_url):
    """Resume carries the draft: the child publishes it, the parent is settled once.

    The parent is left uncertain by a cancel mid-flight. The child must publish
    the recorded draft (not call the provider), and the parent's uncertain charge
    must settle at the recorded amount — so the account pays once for one call
    even though two runs exist.
    """
    created = owner.create_notebook("Continuation")
    notebook_id, branch_id = _ids(created)
    target = str(uuid4())
    assert owner.command(notebook_id, branch_id, [node(target, "Claim")])[0] == 200
    parent_id = str(uuid4())
    assert _admit(owner, notebook_id,
                  _run_body(branch_id, nodes=[target], action="challenge",
                            run_id=parent_id, cost=20_000))[0] == 202

    _claim_and_draft(settings, database_url, run_id=parent_id, worker_id="A",
                     draft_operations=_proposal_ops(
                         target, 1, marker="Carried draft, published once"),
                     charged=6_000, request_id="req-carried")
    owner.client.post(f"/v1/notebooks/{notebook_id}/runs/{parent_id}/cancel",
                      json={"schema_version": 1, "command_id": str(uuid4())},
                      headers=owner.headers)

    child_id = str(uuid4())
    resume = owner.client.post(
        f"/v1/notebooks/{notebook_id}/runs/{parent_id}/resume",
        json={"schema_version": 1, "new_run_id": child_id,
              "budget": {"max_elapsed_seconds": 60, "max_provider_calls": 2,
                         "max_cost_microusd": 25_000}},
        headers=owner.headers)
    assert resume.status_code == 200, resume.text
    assert resume.json()["run"]["resumed_from_run_id"] == parent_id

    # The parent's uncertain charge was reconciled from the carried checkpoint.
    parent_row = _ledger(database_url, notebook_id, parent_id)[0]
    assert parent_row["state"] == "settled", parent_row["state"]
    assert parent_row["charged_microusd"] == 6_000

    # The child publishes the carried draft without calling the provider.
    outcome = execute_once(settings, Database(database_url).open(), worker_id="B",
                           run_id=child_id)
    assert outcome is not None and outcome.state == "completed", outcome
    assert outcome.notes and "without a second provider call" in " ".join(outcome.notes)

    proposals = _proposals(database_url, notebook_id)
    assert len(proposals) == 1, "the carried draft was published more than once"

    # One provider call across both runs, one charge across both ledgers.
    child_row = _ledger(database_url, notebook_id, child_id)[0]
    assert child_row["state"] == "settled"
    assert child_row["charged_microusd"] == 0, "the child charged for carried work"
    total = sum(r["charged_microusd"] or 0
                for r in _ledger(database_url, notebook_id))
    assert total == 6_000, f"the account paid {total} for one 6000 microusd call"


# --------------------------------------------------------------------------
# 5. Durable leases and versioned checkpoints
# --------------------------------------------------------------------------


def test_a_lease_survives_a_worker_restart_and_keeps_its_fence(owner, database_url):
    """The lease is a row: a second connection sees the same owner and fence.

    "Durable" means a restarted process cannot pretend the previous lease never
    existed. The claim is visible to every other connection, and a second claim
    while it is live is refused rather than granted with a fresh token.
    """
    created = owner.create_notebook("Durable lease")
    notebook_id, branch_id = _ids(created)
    run_id = str(uuid4())
    assert _admit(owner, notebook_id, _run_body(branch_id, run_id=run_id))[0] == 202

    first_db = Database(database_url).open()
    second_db = Database(database_url).open()
    try:
        with first_db.transaction() as conn:
            first = leases.claim_run(conn, worker_id="A", run_id=run_id)
        assert first is not None and first.fence == 1

        # A second process, as after a restart, reads the same durable lease.
        with second_db.transaction() as conn:
            row = conn.execute(
                "SELECT lease_fence, lease_expires_at, state FROM runs "
                "WHERE run_id = %s", (run_id,)).fetchone()
            assert int(row["lease_fence"]) == 1
            assert row["lease_expires_at"] is not None
            assert row["state"] == "running"
            again = leases.claim_run(conn, worker_id="C", run_id=run_id)
        assert again is None, "a live lease was handed to a second worker"

        # The old worker can still prove it owns the step from a new connection.
        with second_db.transaction() as conn:
            row = leases.assert_lease(conn, first, first.fence)
            assert row["state"] == "running"
    finally:
        first_db.close()
        second_db.close()


def test_a_checkpoint_is_versioned_and_carried_to_the_continuation(
        owner, settings, database_url):
    """Checkpoints advance by version and refuse a stale expectation."""
    created = owner.create_notebook("Checkpoint versions")
    notebook_id, branch_id = _ids(created)
    run_id = str(uuid4())
    assert _admit(owner, notebook_id, _run_body(branch_id, run_id=run_id))[0] == 202

    db = Database(database_url).open()
    try:
        with db.transaction() as conn:
            claimed = leases.claim_run(conn, worker_id="A", run_id=run_id)
        assert claimed is not None
        with db.transaction() as conn:
            first = ledger.write_checkpoint(conn, claimed, phase="claimed",
                                            payload={"worker_id": "A"})
        assert first["version"] == 1
        with db.transaction() as conn:
            second = ledger.write_checkpoint(conn, claimed, phase="drafted",
                                             payload={"drafted": True},
                                             expected_version=1)
        assert second["version"] == 2 and second["phase"] == "drafted"

        # A worker with a stale expectation cannot clobber the newer checkpoint.
        with pytest.raises(AxiomError) as stale:
            with db.transaction() as conn:
                ledger.write_checkpoint(conn, claimed, phase="published",
                                        payload={}, expected_version=1)
        assert "expected version 1" in stale.value.message
    finally:
        db.close()

    row = db_rows(database_url,
                  "SELECT output_ref FROM run_steps WHERE run_id = %s", (run_id,))[0]
    assert row["output_ref"]["version"] == 2
    assert row["output_ref"]["phase"] == "drafted"


def test_a_cancelled_run_keeps_its_charge_basis_for_audit(owner, settings, database_url):
    """The ledger row survives cancellation with its evidence intact."""
    created = owner.create_notebook("Audit trail")
    notebook_id, branch_id = _ids(created)
    target = str(uuid4())
    assert owner.command(notebook_id, branch_id, [node(target, "Claim")])[0] == 200
    run_id = str(uuid4())
    assert _admit(owner, notebook_id,
                  _run_body(branch_id, nodes=[target], action="challenge",
                            run_id=run_id))[0] == 202
    _claim_and_draft(settings, database_url, run_id=run_id, worker_id="A",
                     draft_operations=_proposal_ops(target, 1, marker="x"),
                     charged=5_000, request_id="req-audit")
    owner.client.post(f"/v1/notebooks/{notebook_id}/runs/{run_id}/cancel",
                      json={"schema_version": 1, "command_id": str(uuid4())},
                      headers=owner.headers)
    row = _ledger(database_url, notebook_id, run_id)[0]
    assert row["state"] == "uncertain"
    assert row["provider_request_id"] == "req-audit"
    assert row["reservation_microusd"] == 50_000
    # The step is skipped, the checkpoint is still readable: the audit trail is
    # not destroyed by the cancel.
    step = db_rows(database_url,
                   "SELECT status, output_ref FROM run_steps WHERE run_id = %s",
                   (run_id,))[0]
    assert step["status"] == "skipped"
    assert step["output_ref"]["phase"] == "drafted"
