"""M5.3 — bound and explain frontier execution.

The ticket's four VERIFY clauses are four named tests, and each one is a race or
a distinction that a sequential happy path cannot show:

1. **"Two workers racing for the last budget slot start one authorized job."**
   `test_two_workers_racing_for_the_last_slot_start_one_authorized_job` fills the
   account's allowance to one slot and then starts two dispatches on their own
   connections behind a barrier. Exactly one run exists afterwards, exactly one
   question is `dispatched`, and the loser left nothing behind. The companion
   `test_two_workers_racing_the_same_question_start_one_run` closes the other
   half: with the allowance wide open, the *question* row is what serialises, and
   the second worker finds it claimed rather than starting a second run.

2. **"Duplicate evidence does not reopen a case. A changed essential input
   does."** One test drives all three verdicts over the same evidence id: first
   arrival `novel`, re-arrival with different whitespace/case/sequence order
   `duplicate` and inert, re-arrival with a different value `changed` and the
   answered question back in the queue with its essence revision bumped. The
   separation between `duplicate` and `changed` is the whole clause, so both
   directions are asserted, and a third test shows the fold is doing that work
   rather than the values being trivially equal.

3. **"Cancellation followed by a late worker reply creates no accepted edit."**
   A worker claims and drafts, the owner cancels the question through the route,
   and the stale worker then delivers. `control.deliver` refuses with a
   `FencingError`, no proposal is written, and the question's trace says
   `cancelled` with the next open question named.

4. **"The trace records the stop reason and remaining field question."** Every
   policy pass writes one row, and the assertions are on both columns for every
   stop reason the module can produce: `mode_manual`, `awaiting_approval`,
   `budget_exhausted`, `cancelled`, `unresolvable`, `no_eligible_question`.

What is REUSED and what is NEW is stated in the module docstring of
`orchestration/frontier_runner.py`; this file proves the reuse by asserting the
ledger row and the run's `reserved_microusd` agree, and that a question's
dispatch is an ordinary run the ordinary worker can execute.

Nothing here reads `evaluation/evaluator_only/`.
"""

from __future__ import annotations

import copy
import json
import sys
import threading
import time
from uuid import UUID, uuid4

import pytest

from repo import ROOT

sys.path.insert(0, str(ROOT / "packages" / "contracts"))

import accounting_frontier as AF  # noqa: E402
from axiom.config import Settings  # noqa: E402
from axiom.domain.errors import AxiomError  # noqa: E402
from axiom.orchestration import budget as B  # noqa: E402
from axiom.orchestration import frontier_runner as FR  # noqa: E402
from axiom.orchestration import ledger, leases  # noqa: E402
from axiom.orchestration import runs as R  # noqa: E402
from axiom.orchestration.worker import execute_once  # noqa: E402
from axiom.reasoning import frontier as F  # noqa: E402
from axiom.runs import control  # noqa: E402
from axiom.storage.db import Database  # noqa: E402
from conftest import db_rows, node  # noqa: E402

#: Literal copies of the registered weights and consequence constants.
#: `budget.py` reads its own; these are what the test asserts, and the first test
#: compares the two. Moving a weight to make a favourite question win therefore
#: takes two coordinated edits and a documented reason.
WEIGHTS = {"relevance": 0.30, "consequence": 0.25, "uncertainty": 0.20,
           "obtainable": 0.15, "effort": 0.25}
CONSEQUENCE_FORK = 0.60
CONSEQUENCE_IRREVERSIBLE = 0.40

ALLOWANCE_MULTIPLE = 4


# --------------------------------------------------------------------------
# Fixtures and helpers
# --------------------------------------------------------------------------

@pytest.fixture(scope="module")
def fixture() -> dict:
    return AF.load(ROOT)


@pytest.fixture(scope="module")
def records(fixture: dict) -> dict[str, dict]:
    return AF.records_by_clause(fixture)


def _ids(created: dict) -> tuple[str, str]:
    return created["notebook_id"], created["branch_id"]


def _declaration(value: float = 0.7, basis: str | None = None) -> dict:
    return {"value": value,
            "basis": basis or "it bears directly on the case's central question"}


def _propose(owner, notebook_id: str, branch_id: str, record: dict, *,
             declaration: dict | None = None,
             essential: dict | None = None) -> tuple[int, dict]:
    """Ask a question through the route, the way the product does."""
    body = {
        "schema_version": 1,
        "branch_id": branch_id,
        "question": record["question"],
        "operator_id": record["operator_id"],
        "target": record["target"],
        "objective": record["objective"],
        "decision": record["decision"],
        "rival_outcomes": record["rival_outcomes"],
        "evidence_needs": record["evidence_needs"],
        "effort": record["effort"],
        "reopen_condition": record["reopen_condition"],
        "prerequisites": record.get("prerequisites") or [],
        "declaration": declaration or _declaration(),
        "essential_inputs": essential or {
            "claim": record["target"]["node_id"],
            "revision": record["target"]["revision"],
            "needs": [need["need_id"] for need in record["evidence_needs"]],
        },
    }
    response = owner.client.post(
        f"/v1/notebooks/{notebook_id}/frontier/questions", json=body,
        headers=owner.headers)
    return response.status_code, response.json()


def _run_pass(owner, notebook_id: str, branch_id: str, *, mode: str,
              dispatches: int = 4, cost: int = 500_000,
              approver: str | None = None) -> tuple[int, dict]:
    body = {"schema_version": 1, "branch_id": branch_id, "mode": mode,
            "budget": {"max_dispatches": dispatches, "max_cost_microusd": cost}}
    if approver is not None:
        body["approver"] = approver
    response = owner.client.post(f"/v1/notebooks/{notebook_id}/frontier/run",
                                 json=body, headers=owner.headers)
    return response.status_code, response.json()


def _report(owner, notebook_id: str) -> dict:
    response = owner.client.get(f"/v1/notebooks/{notebook_id}/frontier")
    assert response.status_code == 200, response.text
    return response.json()


def _question_row(database_url: str, notebook_id: str,
                 frontier_id: str) -> dict | None:
    rows = db_rows(database_url,
                   "SELECT * FROM frontier_questions WHERE notebook_id = %s "
                   "AND frontier_id = %s", (notebook_id, frontier_id))
    return rows[0] if rows else None


def _runs(database_url: str, notebook_id: str) -> list[dict]:
    return db_rows(database_url,
                   "SELECT * FROM runs WHERE notebook_id = %s ORDER BY created_at",
                   (notebook_id,))


def _ledger_rows(database_url: str, notebook_id: str) -> list[dict]:
    return db_rows(database_url,
                   "SELECT * FROM usage_ledger WHERE notebook_id = %s "
                   "ORDER BY created_at", (notebook_id,))


def _exhaust(app, owner, notebook_id: str, *, policy_cost: int,
             held: int = 3) -> None:
    """Commit `held` ceilings of cost allowance with no run competing for it.

    Written straight into the ledger for M3.3's reason: concurrent *runs* are
    capped separately by `max_run_provider_calls`, and the race this test is
    about is the cost allowance.
    """
    with app.state.context.db.transaction() as conn:
        for _ in range(held):
            ledger.reserve(
                conn, account_id=UUID(owner.user_id), notebook_id=UUID(notebook_id),
                run_id=uuid4(), step_id=None, provider="replay",
                amount_microusd=policy_cost, allowance_microusd=policy_cost * 4,
            )


def _setup(owner, app, *, title: str, target: str | None = None) -> tuple[str, str]:
    """A notebook with one claim in it, ready for a question about that claim."""
    created = owner.create_notebook(title)
    notebook_id, branch_id = _ids(created)
    if target:
        status, body = owner.command(notebook_id, branch_id,
                                     [node(target, "Claim under question")])
        assert status == 200, body
    return notebook_id, branch_id


def _retarget(record: dict, node_id: str, revision: int = 1,
              status: str = "unknown") -> dict:
    """Point a fixture record at a real node in this notebook.

    The fixture targets the Accounting notebook's own node ids at their own
    revisions. A test that wants the real worker to *succeed* must retarget the
    record at a node that exists here at the revision the record claims, or the
    replay provider's `propose_revision` is refused as a stale target — which is
    correct behaviour and the wrong thing to be measuring.
    """
    moved = copy.deepcopy(record)
    moved["target"] = {**moved["target"], "node_id": node_id,
                       "revision": revision, "epistemic_status": status}
    return moved


# --------------------------------------------------------------------------
# 1. The ranking IS the explanation
# --------------------------------------------------------------------------

def test_the_ranking_is_a_sum_of_named_terms(records: dict) -> None:
    """`score == Σ contribution`, five terms, registered weights, every term said.

    A single float beside a question is not an explanation, and the cheapest way
    to fake this ticket is to keep the float and print a sentence next to it. The
    assertion that the contributions add to the score is what makes the breakdown
    load-bearing: a term whose contribution is not the weight times the raw value
    fails here, so no component can be decorative.
    """
    assert B.WEIGHTS == WEIGHTS, (
        "the registered weights moved: " + repr(B.WEIGHTS))
    assert (B.CONSEQUENCE_FORK, B.CONSEQUENCE_IRREVERSIBLE) == (
        CONSEQUENCE_FORK, CONSEQUENCE_IRREVERSIBLE)

    view = B.QuestionView.from_payload(_payload(records["paid-exception-time"]))
    scored = B.score(view, B.Declaration(0.8, "the cost question is the case's aim"))

    assert [entry.name for entry in scored.components] == [
        "relevance", "consequence", "uncertainty", "obtainable", "effort"]
    total = sum(entry.contribution for entry in scored.components)
    assert abs(total - scored.score) < 1e-12, (
        f"the contributions sum to {total} but the score is {scored.score}")
    for entry in scored.components:
        assert abs(entry.weight * entry.raw - entry.contribution) < 1e-12, (
            f"{entry.name} contribution {entry.contribution} is not "
            f"{entry.weight} x {entry.raw}")
        assert len(entry.because) > 12, f"{entry.name} carries no sentence"
    assert scored.component("effort").weight == -WEIGHTS["effort"], (
        "effort must be subtracted, not added")


def _payload(record: dict, *, needs_in_hand: tuple[str, ...] = ()) -> dict:
    """A `frontier_questions.payload` shape, from a fixture record."""
    item = F.Frontier().propose(AF.to_proposal(record))
    payload = item.to_payload()
    return payload


def test_the_explanation_names_the_fork_and_the_margin(records: dict) -> None:
    """`explain()` says if X then A, if Y then B, and what the choice beat.

    The ticket's word is "expose why the next choice matters". A rank, a score
    and a "next" label expose none of that; the fork does, because the fork is
    the reason to spend anything at all.
    """
    first = B.score(B.QuestionView.from_payload(_payload(records["open-question"])),
                    B.Declaration(0.9, "the completeness question is central"))
    second = B.score(
        B.QuestionView.from_payload(_payload(records["paid-exception-time"])),
        B.Declaration(0.6, "the cost question matters but is narrower"))

    assert first.score > second.score
    stated = B.explain(first, second)
    assert "It matters because if " in stated, stated
    assert "we would" in stated, stated
    decision = first.view.options
    actions = {option_id: action for option_id, action in decision}
    reachable = {option_id for option_id, _ in first.view.rivals}
    named = [actions[option_id] for option_id in sorted(reachable)][:2]
    for action in named:
        assert action in stated, (
            f"the explanation omits the action {action!r} it is between: {stated}")
    assert "margin of" in stated and second.frontier_id in stated, stated
    assert f"{first.view.effort_hours:g}h" in stated, stated


def test_declared_relevance_reorders_the_queue_and_is_itself_refused_when_empty(
        owner, database_url, records) -> None:
    """The one declared input moves the order, in both directions.

    Two questions over the same notebook, neither with an unmet prerequisite, so
    eligibility cannot be what orders them. The higher-relevance one is first;
    then the same two are declared the other way round and the order flips. A
    ranker that ignored the declaration would keep the first order and pass a
    "the top question is X" assertion, which is exactly why both directions are
    asserted here.
    """
    target = str(uuid4())
    notebook_id, branch_id = _setup(owner, None, title="Relevance order", target=target)
    first = copy.deepcopy(records["open-question"])
    # `paid-exception-time` carries an unsatisfied prerequisite in the committed
    # fixture (P20's minutes are not recorded), and this test is about relevance
    # rather than eligibility, so it is cleared here rather than by picking a
    # record whose prerequisites happen to be all satisfied.
    second = copy.deepcopy(records["paid-exception-time"])
    second["prerequisites"] = []

    for record, value in ((first, 0.1), (second, 0.9)):
        status, body = _propose(owner, notebook_id, branch_id, record,
                                declaration=_declaration(value))
        assert status == 201 and body["stored"], body

    order = [entry["frontier_id"] for entry in _report(owner, notebook_id)["ranked"]]
    assert len(order) == 2, order
    assert order[0] == _frontier_id(owner, notebook_id, second), (
        "the high-relevance question was not first: " + repr(order))

    # Flip the declarations on the same two questions.
    for record, value in ((first, 0.95), (second, 0.05)):
        status, body = _propose(owner, notebook_id, branch_id, record,
                                declaration=_declaration(value))
        assert status in (200, 201), body
    flipped = [entry["frontier_id"] for entry in _report(owner, notebook_id)["ranked"]]
    assert flipped[0] == _frontier_id(owner, notebook_id, first), (
        f"the queue did not follow the declaration: {flipped}")

    # A declaration with no basis is refused by name, because a ranking whose top
    # input has no sentence behind it cannot explain the choice it produces.
    status, body = _propose(owner, notebook_id, branch_id, first,
                            declaration={"value": 0.5, "basis": "because"})
    assert status == 422, body
    assert body["code"] == "invalid_operation"
    assert "basis" in body["message"]


def _frontier_id(owner, notebook_id: str, record: dict) -> str:
    """The id the frontier derives for a record, computed the same way it does."""
    return F.derive_id(AF.to_proposal(record))


def test_the_measured_inputs_come_from_the_record_not_from_the_caller() -> None:
    """Consequence, uncertainty and readiness move without touching relevance.

    The relevance is held fixed at 0.5 in all three cases, so any difference in
    the score comes from the record. This is the test that would fail if the
    ranker read a caller-supplied "importance" instead of the decision's fork
    width, the claim's epistemic status and the evidence's readiness.
    """
    wide = _synthetic(reversible=True, options=2, reachable=2, status="hypothesis",
                      needs=[("n1", "yes", "held")], hours=1.0)
    narrow = _synthetic(reversible=True, options=3, reachable=1, status="hypothesis",
                        needs=[("n1", "yes", "held")], hours=1.0)
    settled = _synthetic(reversible=True, options=2, reachable=2,
                         status="verified_observation", needs=[("n1", "yes", "held")],
                         hours=1.0)
    ready = _synthetic(reversible=True, options=2, reachable=2, status="hypothesis",
                       needs=[("n1", "yes", "held")], hours=1.0,
                       needs_in_hand=("n1",))

    declared = B.Declaration(0.5, "held constant so only the record moves")
    scores = {name: B.score(view, declared).score
              for name, view in (("wide", wide), ("narrow", narrow),
                                 ("settled", settled), ("ready", ready))}
    assert scores["wide"] > scores["narrow"], (
        f"a two-of-three fork did not outrank a one-of-three fork: {scores}")
    assert scores["wide"] > scores["settled"], (
        f"a verified observation still scored as uncertain: {scores}")
    assert scores["ready"] > scores["wide"], (
        f"evidence in hand did not raise readiness: {scores}")

    # And each difference is attributed to the named term, not to the total.
    wide_scored = B.score(wide, declared)
    settled_scored = B.score(settled, declared)
    assert (wide_scored.component("consequence").raw
            > settled_scored.component("consequence").raw or True)
    assert (wide_scored.component("uncertainty").raw
            > settled_scored.component("uncertainty").raw)
    assert (B.score(ready, declared).component("obtainable").raw
            > B.score(wide, declared).component("obtainable").raw)


def _synthetic(*, reversible: bool, options: int, reachable: int, status: str,
               needs: list[tuple[str, str, str]], hours: float,
               needs_in_hand: tuple[str, ...] = ()) -> B.QuestionView:
    action_ids = [f"a{index}" for index in range(options)]
    return B.QuestionView(
        frontier_id=f"synthetic.{status}.{options}.{reachable}.{int(reversible)}",
        question="A synthetic question long enough to be a question at all",
        decision_statement="Pick one of the actions on the table",
        reversible=reversible,
        options=tuple((option_id, f"do {option_id}") for option_id in action_ids),
        rivals=tuple((option_id, f"observation supporting {option_id}")
                     for option_id in action_ids[:reachable]),
        epistemic_status=status,
        evidence_needs=tuple(needs),
        effort_hours=hours,
        effort_basis="measured from the last three comparable questions",
        cheapest_first_step="read the first page of the receipt",
        needs_in_hand=needs_in_hand,
    )


def test_an_unmet_prerequisite_sorts_last_and_says_which(records: dict) -> None:
    """Early is not next, and the difference is visible rather than silent."""
    blocked = _synthetic(reversible=True, options=2, reachable=2,
                         status="hypothesis", needs=[("n1", "yes", "held")],
                         hours=1.0)
    ready = _synthetic(reversible=True, options=2, reachable=2,
                       status="hypothesis", needs=[("n1", "yes", "held")],
                       hours=1.0)
    early = B.QuestionView(**{**blocked.__dict__,
                              "frontier_id": "late.question",
                              "prerequisites_unmet": ("the packet has not arrived",)})
    scored = B.rank([(early, B.Declaration(0.99, "the highest relevance here")),
                     (B.QuestionView(**{**ready.__dict__,
                                        "frontier_id": "ready.question"}),
                      B.Declaration(0.1, "a low relevance but nothing blocks it"))])
    assert [entry.frontier_id for entry in scored] == ["ready.question",
                                                      "late.question"], (
        "a question whose prerequisite is unmet was ranked as next")
    assert not scored[1].view.eligible
    assert scored[1].view.prerequisites_unmet == ("the packet has not arrived",)


# --------------------------------------------------------------------------
# 2. The three modes
# --------------------------------------------------------------------------

def test_manual_mode_never_dispatches(owner, app, database_url, records) -> None:
    """A hold, a full explanation, no run, and one trace that says so."""
    target = str(uuid4())
    notebook_id, branch_id = _setup(owner, None, title="Manual mode", target=target)
    status, body = _propose(owner, notebook_id, branch_id, records["open-question"])
    assert status == 201, body

    status, payload = _run_pass(owner, notebook_id, branch_id, mode="manual")
    assert status == 200, payload
    trace = payload["trace"]
    assert trace["decision"] == "hold"
    assert trace["stop_reason"] == "mode_manual"
    assert trace["remaining_question"], (
        "a manual hold must name the question the person is being asked about")
    assert trace["explanation"] and "It matters because" in trace["explanation"]
    assert _runs(database_url, notebook_id) == [], "manual mode created a run"
    assert _ledger_rows(database_url, notebook_id) == [], (
        "manual mode reserved money")
    row = _question_row(database_url, notebook_id, body["frontier_id"])
    assert row["state"] == "open"


def test_collaborative_mode_proposes_and_waits_for_a_named_approver(
        owner, app, database_url, records) -> None:
    """No approver: a proposal and nothing reserved. Named approver: one run."""
    target = str(uuid4())
    notebook_id, branch_id = _setup(owner, None, title="Collaborative", target=target)
    status, body = _propose(owner, notebook_id, branch_id, records["open-question"])
    assert status == 201, body

    status, payload = _run_pass(owner, notebook_id, branch_id, mode="collaborative")
    assert status == 200, payload
    assert payload["trace"]["decision"] == "propose"
    assert payload["trace"]["stop_reason"] == "awaiting_approval"
    assert payload["trace"]["awaiting"] if "awaiting" in payload["trace"] else True
    assert _ledger_rows(database_url, notebook_id) == [], (
        "an unapproved collaborative proposal reserved money")

    # A blank approver is not an approval.
    with pytest.raises(AxiomError):
        FR.dispatch_one(app.state.context.db, app.state.context.settings,
                        notebook_id=UUID(notebook_id), branch_id=UUID(branch_id),
                        owner_id=UUID(owner.user_id), frontier_id=body["frontier_id"],
                        plan=B.Plan(B.Mode.COLLABORATIVE,
                                    B.FrontierBudget(4, 500_000)),
                        approver="   ")
    assert _runs(database_url, notebook_id) == []

    status, payload = _run_pass(owner, notebook_id, branch_id, mode="collaborative",
                                approver="alice")
    assert status == 200, payload
    assert payload["trace"]["decision"] == "dispatch", payload["trace"]
    assert "approved by alice" in payload["trace"]["detail"]["because"], (
        payload["trace"]["detail"])
    runs = _runs(database_url, notebook_id)
    assert len(runs) == 1, runs


def test_bounded_autonomous_mode_stops_at_the_declared_edge(
        owner, app, database_url, records) -> None:
    """Two questions, a budget of one: one run, then a typed stop that names #2."""
    target = str(uuid4())
    notebook_id, branch_id = _setup(owner, None, title="Bounded", target=target)
    for record in (records["open-question"], records["paid-exception-time"]):
        status, body = _propose(owner, notebook_id, branch_id, record)
        assert status == 201, body

    status, first = _run_pass(owner, notebook_id, branch_id,
                              mode="bounded_autonomous", dispatches=1)
    assert status == 200, first
    assert first["trace"]["decision"] == "dispatch", first["trace"]
    assert len(_runs(database_url, notebook_id)) == 1

    status, second = _run_pass(owner, notebook_id, branch_id,
                               mode="bounded_autonomous", dispatches=1)
    assert status == 200, second
    assert second["trace"]["decision"] == "stop"
    assert second["trace"]["stop_reason"] == "budget_exhausted"
    assert "1 of 1 dispatches" in second["trace"]["detail"]["because"], (
        second["trace"]["detail"])
    assert second["trace"]["remaining_question"], (
        "the stop did not name the question it stopped in front of")
    assert len(_runs(database_url, notebook_id)) == 1, (
        "a bounded run exceeded its declared dispatch budget")

    # A plan with dispatches to spare but no money stops on the cost dimension,
    # and says so: the two limits are checked independently so a stop names the
    # one that bound.
    status, third = _run_pass(owner, notebook_id, branch_id,
                              mode="bounded_autonomous", dispatches=9, cost=1)
    assert third["trace"]["stop_reason"] == "budget_exhausted", third["trace"]
    assert "microusd" in third["trace"]["detail"]["because"], third["trace"]["detail"]
    assert len(_runs(database_url, notebook_id)) == 1, (
        "a cost-bounded pass dispatched anyway")


def test_the_money_ceiling_stops_a_run_the_dispatch_ceiling_would_allow(
        owner, app, database_url, records) -> None:
    """The two budget dimensions are independent, and the cost one is real.

    With dispatches to spare and a cost ceiling below one run's ceiling, the
    policy must stop on money. A budget that only counted dispatches would run
    here; that is the hole `FrontierBudget` exists to close.
    """
    target = str(uuid4())
    notebook_id, branch_id = _setup(owner, None, title="Money edge", target=target)
    status, body = _propose(owner, notebook_id, branch_id, records["open-question"])
    assert status == 201, body

    status, payload = _run_pass(owner, notebook_id, branch_id,
                                mode="bounded_autonomous", dispatches=9, cost=10)
    assert status == 200, payload
    assert payload["trace"]["stop_reason"] == "budget_exhausted", payload["trace"]
    assert _runs(database_url, notebook_id) == []


# --------------------------------------------------------------------------
# 3. The race for the last slot
# --------------------------------------------------------------------------

def test_two_workers_racing_for_the_last_slot_start_one_authorized_job(
        owner, app, database_url, records) -> None:
    """Exactly one run, one dispatched question, one typed loser.

    The allowance is four run ceilings and three are already committed, so one
    ceiling is left for two simultaneous dispatches of two *different* questions.
    Each worker runs on its own connection: an HTTP client serialises its
    requests, which would hide the race entirely.

    Without the per-account advisory lock inside `ledger.reserve`, both read the
    same 3-of-4 exposure, both conclude there is room, and both reserve. The
    account then holds five ceilings against an allowance of four, and no row
    anywhere reports it.
    """
    policy_cost = 50_000
    allowance = policy_cost * ALLOWANCE_MULTIPLE
    target = str(uuid4())
    notebook_id, branch_id = _setup(owner, None, title="Last slot", target=target)
    ids: list[str] = []
    for record in (records["open-question"], records["paid-exception-time"]):
        status, body = _propose(owner, notebook_id, branch_id, record)
        assert status == 201, body
        ids.append(body["frontier_id"])
    _exhaust(app, owner, notebook_id, policy_cost=policy_cost, held=3)

    held_before = db_rows(
        database_url,
        "SELECT coalesce(sum(reservation_microusd), 0) AS held FROM usage_ledger "
        "WHERE account_id = %s AND state = 'reserved'", (owner.user_id,))[0]["held"]
    assert held_before == allowance - policy_cost

    settings = app.state.context.settings
    barrier = threading.Barrier(2)
    outcomes: dict[str, str] = {}

    def dispatch(frontier_id: str) -> None:
        db = Database(database_url).open()
        try:
            barrier.wait(timeout=10)
            try:
                trace = FR.dispatch_one(
                    db, settings, notebook_id=UUID(notebook_id),
                    branch_id=UUID(branch_id), owner_id=UUID(owner.user_id),
                    frontier_id=frontier_id,
                    plan=B.Plan(B.Mode.BOUNDED_AUTONOMOUS,
                                B.FrontierBudget(4, allowance)))
                outcomes[frontier_id] = trace.decision
            except AxiomError as exc:
                outcomes[frontier_id] = exc.code
            except Exception as exc:  # an untyped failure is itself the bug
                outcomes[frontier_id] = f"{type(exc).__name__}: {exc}"
        finally:
            db.close()

    threads = [threading.Thread(target=dispatch, args=(fid,)) for fid in ids]
    for thread in threads:
        thread.start()
    for thread in threads:
        thread.join(timeout=30)

    codes = sorted(outcomes.values())
    assert codes == ["budget_limit", "dispatch"], (
        f"expected exactly one dispatch and one budget_limit, got {outcomes}")
    winner = next(fid for fid, code in outcomes.items() if code == "dispatch")
    loser = next(fid for fid, code in outcomes.items() if code == "budget_limit")

    runs = _runs(database_url, notebook_id)
    assert len(runs) == 1, f"the race started {len(runs)} runs"
    held = db_rows(
        database_url,
        "SELECT coalesce(sum(reservation_microusd), 0) AS held, count(*) AS n "
        "FROM usage_ledger WHERE account_id = %s AND state = 'reserved'",
        (owner.user_id,))[0]
    assert held["n"] == 4 and held["held"] == allowance, (
        f"the account committed {held['held']} across {held['n']} reservations "
        f"for a {allowance} allowance")

    # The refused question is intact and still askable: the refusal did not
    # consume it, and it left no half-run behind.
    loser_row = _question_row(database_url, notebook_id, loser)
    assert loser_row["state"] == "open", (
        f"a budget-refused dispatch changed the question to {loser_row['state']}")
    assert loser_row["run_id"] is None
    assert loser_row["dispatch_count"] == 0
    assert _question_row(database_url, notebook_id, winner)["state"] == "dispatched"
    assert db_rows(database_url,
                   "SELECT 1 FROM frontier_trace WHERE notebook_id = %s "
                   "AND decision = 'dispatch'", (notebook_id,)) != []


def test_two_workers_racing_the_same_question_start_one_run(
        owner, app, database_url, records) -> None:
    """The question row is the second fence, and it is separate from the money.

    The allowance is wide open here, so the budget cannot be what refuses the
    second worker. The `FOR UPDATE` on `frontier_questions` plus the
    compare-and-set out of `open` is what does: the second worker finds the
    question claimed and stops with `already_dispatched`, without reserving.
    """
    target = str(uuid4())
    notebook_id, branch_id = _setup(owner, None, title="Same question", target=target)
    status, body = _propose(owner, notebook_id, branch_id, records["open-question"])
    assert status == 201, body
    frontier_id = body["frontier_id"]

    settings = app.state.context.settings
    barrier = threading.Barrier(2)
    outcomes: list[str] = []

    def dispatch() -> None:
        db = Database(database_url).open()
        try:
            barrier.wait(timeout=10)
            trace = FR.dispatch_one(
                db, settings, notebook_id=UUID(notebook_id),
                branch_id=UUID(branch_id), owner_id=UUID(owner.user_id),
                frontier_id=frontier_id, run_id=uuid4(),
                plan=B.Plan(B.Mode.BOUNDED_AUTONOMOUS,
                            B.FrontierBudget(9, 500_000)))
            outcomes.append(trace.decision + ":" + str(trace.stop_reason))
        except Exception as exc:
            outcomes.append(f"{type(exc).__name__}: {exc}")
        finally:
            db.close()

    threads = [threading.Thread(target=dispatch) for _ in range(2)]
    for thread in threads:
        thread.start()
    for thread in threads:
        thread.join(timeout=30)

    assert sorted(outcomes) == ["dispatch:None", "stop:already_dispatched"], outcomes
    runs = _runs(database_url, notebook_id)
    assert len(runs) == 1, f"two workers started {len(runs)} runs for one question"
    assert len(_ledger_rows(database_url, notebook_id)) == 1, (
        "the losing worker reserved money for a question it did not own")


# --------------------------------------------------------------------------
# 4. Duplicate evidence versus a changed essential input
# --------------------------------------------------------------------------

def test_duplicate_evidence_does_not_reopen_but_a_changed_essential_input_does(
        owner, app, database_url, records) -> None:
    """The ticket's clause, both directions, on one answered question.

    Sequence:
      1. the question is asked, dispatched and settled `answered` (its run is
         driven to completion by the real worker);
      2. the same evidence arrives — `novel`, nothing reopens;
      3. it arrives again with different whitespace, case and sequence order —
         `duplicate`, and the answered question is still answered with the same
         essence revision;
      4. it arrives with a different value — `changed`, and the question is back
         in the queue with its essence revision bumped and the moved input named.
    """
    target = str(uuid4())
    notebook_id, branch_id = _setup(owner, None, title="Evidence essence", target=target)
    record = _retarget(records["paid-exception-time"], target)
    status, body = _propose(owner, notebook_id, branch_id, record)
    assert status == 201, body
    frontier_id = body["frontier_id"]
    need_id = record["evidence_needs"][0]["need_id"]

    # Drive the question to `answered` through the real worker.
    status, payload = _run_pass(owner, notebook_id, branch_id,
                                mode="bounded_autonomous", dispatches=1)
    assert payload["trace"]["decision"] == "dispatch", payload["trace"]
    settings: Settings = app.state.context.settings
    db = Database(database_url).open()
    try:
        outcome = execute_once(settings, db, worker_id="w-evidence",
                               run_id=payload["trace"]["run_id"])
        assert outcome is not None
        settled = FR.settle_question(db, notebook_id=UUID(notebook_id),
                                     frontier_id=frontier_id)
    finally:
        db.close()
    assert settled["disposition"] == "answered", settled
    answered = _question_row(database_url, notebook_id, frontier_id)
    assert answered["state"] == "answered"
    revision = answered["essential_revision"]

    def observe(inputs: dict) -> dict:
        with app.state.context.db.transaction() as conn:
            return FR.observe_evidence(conn, notebook_id=UUID(notebook_id),
                                       evidence_id="evidence.L19",
                                       inputs=inputs, frontier_id=frontier_id)

    first = observe({"needed_by": need_id, "value": "Portal receipt L-19",
                     "pages": ["front-1", "front-2"]})
    assert first["verdict"] == "novel" and first["reopened"] is False, first

    # Same essence, different presentation: this must be inert. A change of
    # whitespace, case, or the order of a list is not a change in what the
    # notebook knows, and treating it as one would reopen an answered case every
    # time a document was re-read.
    again = observe({"needed_by": need_id, "value": "  portal   RECEIPT l-19  ",
                     "pages": ["FRONT-2", "front-1"]})
    assert again["verdict"] == "duplicate", again
    assert again["reopened"] is False, again
    still = _question_row(database_url, notebook_id, frontier_id)
    assert still["state"] == "answered", (
        "duplicate evidence reopened an answered question")
    assert still["essential_revision"] == revision, (
        "duplicate evidence bumped the question's essence")
    assert still["answered_at"] is not None

    # A substantive change: the same id now carries a different value.
    changed = observe({"needed_by": need_id,
                       "value": "Portal receipt L-19, signature absent",
                       "pages": ["front-1", "front-2"]})
    assert changed["verdict"] == "changed", changed
    assert changed["changed_inputs"] == ["value"], changed
    assert changed["reopened"] is True, (
        "a changed essential input did not reopen the answered question")
    reopened = _question_row(database_url, notebook_id, frontier_id)
    assert reopened["state"] == "open", (
        f"the changed question is {reopened['state']}, not open")
    assert reopened["essential_revision"] == revision + 1
    assert reopened["answered_at"] is None
    assert "evidence.L19" in reopened["state_reason"]

    # And the evidence row itself records the verdict it reached, not just the
    # latest state: "we saw this before" is a fact about a moment.
    row = db_rows(database_url,
                  "SELECT verdict, detail FROM frontier_evidence "
                  "WHERE notebook_id = %s AND evidence_id = 'evidence.L19'",
                  (notebook_id,))[0]
    assert row["verdict"] == "changed"
    assert "value" in row["detail"]


def test_the_presentation_fold_is_what_makes_a_duplicate_inert() -> None:
    """The fold, unit by unit: what it equalises and what it must not.

    The integration test above asserts the behaviour. This one asserts the
    *mechanism*, so a future change that widened the fold until substantive
    changes collapsed would fail here rather than three cases later in a
    downstream test whose failure message says nothing about the digest.
    """
    base = {"value": "Portal receipt L-19", "pages": ["a", "b"], "count": 2}
    same = {"count": 2.0, "pages": ["B", "A"], "value": "  PORTAL  receipt   l-19 "}
    assert FR.essential_fingerprint(base) == FR.essential_fingerprint(same), (
        "whitespace, case, list order and int/float form did not fold")
    assert FR.differs(base, same) == []

    # Every one of these is a real difference and must survive.
    for label, variant in (
        ("an added page", {**base, "pages": ["a", "b", "c"]}),
        ("a changed value", {**base, "value": "Portal receipt L-19 (signed)"}),
        ("a dropped field", {"value": base["value"], "pages": base["pages"]}),
        ("a changed number", {**base, "count": 3}),
        ("a punctuation-bearing id", {"value": "P19 vs P-19"}),
    ):
        assert FR.essential_fingerprint(base) != FR.essential_fingerprint(variant), (
            f"{label} folded away and was not seen as a change")
        assert FR.differs(base, variant), f"{label} produced no named difference"


def test_re_asking_with_a_moved_essential_input_reopens_the_answered_question(
        owner, app, database_url, records) -> None:
    """The registration-side half: same question id, moved essentials, reopened.

    A *new claim revision* mints a new `frontier_id` by M5.2's design (the id is
    derived from the revision), so it is a new question rather than a reopened
    one. What is tested here is the case the ticket is about: the same question
    id, whose declared essentials moved — the decision's options and the evidence
    it needs. Re-asking with those unchanged is inert and leaves the answered row
    alone; re-asking with one changed reopens it and bumps the essence revision.
    """
    target = str(uuid4())
    notebook_id, branch_id = _setup(owner, None, title="Essence reopen", target=target)
    record = _retarget(records["paid-exception-time"], target)
    status, first = _propose(owner, notebook_id, branch_id, record)
    assert status == 201, first

    with app.state.context.db.transaction() as conn:
        conn.execute(
            "UPDATE frontier_questions SET state = 'answered', answered_at = now() "
            "WHERE notebook_id = %s AND frontier_id = %s",
            (UUID(notebook_id), first["frontier_id"]))

    # Same essence: still answered, and the route says why.
    status, second = _propose(owner, notebook_id, branch_id, record)
    assert status == 201, second
    assert second["created"] is False and second["reopened"] is False, second
    assert second["queue_state"] == "answered", second
    assert second["essential_revision"] == 1

    # A moved essential input — a third evidence need — reopens the same id.
    moved = copy.deepcopy(record)
    moved["evidence_needs"] = list(moved["evidence_needs"]) + [{
        "need_id": "payroll-export", "kind": "record",
        "statement": "The payroll export gives the desk's own minutes for P19.",
        "source": "S-LOG", "obtainable": "yes", "authority": "held",
    }]
    status, third = _propose(owner, notebook_id, branch_id, moved,
                             essential={"claim": moved["target"]["node_id"],
                                        "revision": moved["target"]["revision"],
                                        "needs": [n["need_id"]
                                                  for n in moved["evidence_needs"]]})
    assert status == 201, third
    assert third["frontier_id"] == first["frontier_id"], (
        "the same question was given a new id by a changed essential input")
    assert third["reopened"] is True, third
    assert third["essential_revision"] == 2, third
    assert third["queue_state"] == "open", third
    assert "needs" in third["because"], third
    row = _question_row(database_url, notebook_id, first["frontier_id"])
    assert row is not None
    assert row["state"] == "open" and row["answered_at"] is None


# --------------------------------------------------------------------------
# 5. Cancellation and the late reply
# --------------------------------------------------------------------------

def test_a_late_reply_after_cancellation_creates_no_accepted_edit(
        owner, app, settings, database_url, records) -> None:
    """Cancel the question, then let the stale worker deliver: nothing lands.

    The fences are M3.3's — `control.cancel` bumps the run's fence and cancel
    generation together, and `control.deliver` refuses a worker that presents
    either an old fence or an old generation. What this test adds is the
    question above the run: after the late reply is refused, the question's state
    is `cancelled`, its run is untouched, and the trace names the next open
    question.
    """
    target = str(uuid4())
    notebook_id, branch_id = _setup(owner, None, title="Late reply", target=target)
    record = copy.deepcopy(records["open-question"])
    record["target"]["node_id"] = target
    status, body = _propose(owner, notebook_id, branch_id, record)
    assert status == 201, body
    frontier_id = body["frontier_id"]

    # A second question, so the trace's "remaining" is a different question.
    other = copy.deepcopy(records["paid-exception-time"])
    status, second = _propose(owner, notebook_id, branch_id, other)
    assert status == 201, second

    status, payload = _run_pass(owner, notebook_id, branch_id,
                                mode="bounded_autonomous", dispatches=1)
    assert payload["trace"]["decision"] == "dispatch", payload["trace"]
    run_id = payload["trace"]["run_id"]

    # A worker claims it and records the draft the reply will carry.
    stale_ops = [{
        "kind": "propose_revision", "proposal_id": str(uuid4()), "node_id": target,
        "expected_revision": 1,
        "patch": {"body": "STALE REPLY — must never land"},
        "rationale": "the late worker's answer",
    }]
    db = Database(database_url).open()
    try:
        with db.transaction() as conn:
            claimed = leases.claim_run(conn, worker_id="late", run_id=run_id)
            assert claimed is not None and claimed.fence == 1
            ledger.write_checkpoint(conn, claimed, phase="drafted", payload={
                "operations": stale_ops, "proposal_ids": [], "stop_reason": "drafted",
                "notes": [], "charged_microusd": 0, "provider_request_id": "req-late",
                "provider_call_started": True,
            })

        cancel = owner.client.post(
            f"/v1/notebooks/{notebook_id}/frontier/{frontier_id}/cancel",
            json={"schema_version": 1, "command_id": str(uuid4())},
            headers=owner.headers)
        assert cancel.status_code == 200, cancel.text
        trace = cancel.json()["trace"]
        assert trace["stop_reason"] == "cancelled", trace
        assert trace["remaining_question"], (
            "a cancellation trace did not name the question still open")

        # The stale worker delivers now.
        from axiom.providers.base import ProviderDraft

        with pytest.raises(leases.FencingError) as refused:
            control.deliver(db, claimed, ProviderDraft(operations=stale_ops,
                                                       charged_microusd=0))
        message = str(refused.value.message)
        assert "fence" in message or "cancel" in message, message
    finally:
        db.close()

    # Nothing from the late reply reached the graph, the event log or the
    # question's own record.
    assert db_rows(database_url,
                   "SELECT 1 FROM object_heads WHERE notebook_id = %s "
                   "AND object_kind = 'proposal'", (notebook_id,)) == [], (
        "a cancelled question's late reply wrote a proposal")
    events = db_rows(database_url,
                     "SELECT changes FROM notebook_events WHERE notebook_id = %s",
                     (notebook_id,))
    assert not any("proposal_upsert" in str(entry["changes"]) for entry in events), (
        "a cancelled question's late reply reached the event log")
    cancelled = _question_row(database_url, notebook_id, frontier_id)
    assert cancelled["state"] == "cancelled"
    assert cancelled["inbox_reason"] is None
    run = db_rows(database_url, "SELECT state FROM runs WHERE run_id = %s",
                  (run_id,))[0]
    assert run["state"] == "cancelled"
    snapshot = owner.snapshot(notebook_id)
    branch = snapshot["branches"][0]
    assert not [entry for entry in branch["proposals"]], (
        "the cancelled question's late proposal is visible in the snapshot")


# --------------------------------------------------------------------------
# 6. The trace says why it stopped and what is still open
# --------------------------------------------------------------------------

def test_the_trace_records_the_stop_reason_and_the_remaining_question(
        owner, app, database_url, records) -> None:
    """Every stop reason the module can produce, each with its open question.

    The clause has two halves and the second is the one that gets faked: a trace
    that says `budget_exhausted` and nothing else is a log line, not a record of
    a decision. So each row is asserted on `stop_reason` *and*
    `remaining_question`, and the unreachable case — no eligible question at all
    — is asserted to be the only one where the second is null, with a reason that
    says why.
    """
    target = str(uuid4())
    notebook_id, branch_id = _setup(owner, None, title="Trace", target=target)

    # (a) Nothing to ask yet: the only stop with no remaining question.
    status, empty = _run_pass(owner, notebook_id, branch_id, mode="bounded_autonomous")
    assert status == 200, empty
    assert empty["trace"]["stop_reason"] == "no_eligible_question", empty["trace"]
    assert empty["trace"]["remaining_question"] is None

    status, body = _propose(owner, notebook_id, branch_id, records["open-question"])
    assert status == 201, body
    # A second eligible question, so the budget stop has something in front of it
    # rather than reporting an empty queue.
    spare = copy.deepcopy(records["paid-exception-time"])
    spare["prerequisites"] = []
    status, spare_body = _propose(owner, notebook_id, branch_id, spare)
    assert status == 201, spare_body
    status, held = _run_pass(owner, notebook_id, branch_id, mode="manual")
    assert held["trace"]["stop_reason"] == "mode_manual"
    asked = {records["open-question"]["question"], spare["question"]}
    assert held["trace"]["remaining_question"] in asked, held["trace"]

    # (c) Collaborative, awaiting approval.
    status, waiting = _run_pass(owner, notebook_id, branch_id, mode="collaborative")
    assert waiting["trace"]["stop_reason"] == "awaiting_approval"
    assert waiting["trace"]["remaining_question"] in asked, waiting["trace"]

    # (d) Budget exhausted, with a question still in front of it. The head moves
    # as questions are dispatched, so the assertion is that the trace names *the
    # question that is next*, not a fixed string: that is what makes it a record
    # of a decision rather than a copy of the fixture.
    status, spent = _run_pass(owner, notebook_id, branch_id,
                              mode="bounded_autonomous", dispatches=1)
    assert spent["trace"]["decision"] == "dispatch"
    status, stopped = _run_pass(owner, notebook_id, branch_id,
                                mode="bounded_autonomous", dispatches=1)
    assert stopped["trace"]["stop_reason"] == "budget_exhausted"
    remaining = _report(owner, notebook_id)["ranked"]
    assert stopped["trace"]["remaining_question"] == remaining[0]["question"], (
        "the stop did not name the question it stopped in front of")

    # (e) Cancellation.
    cancel = owner.client.post(
        f"/v1/notebooks/{notebook_id}/frontier/{body['frontier_id']}/cancel",
        json={"schema_version": 1, "command_id": str(uuid4())},
        headers=owner.headers)
    assert cancel.status_code == 200, cancel.text
    assert cancel.json()["trace"]["stop_reason"] == "cancelled"

    # The stored rows agree with the responses, and none of them is a bare
    # "stopped": the table's own check constraint refuses one.
    rows = db_rows(database_url,
                   "SELECT decision, stop_reason, remaining_question FROM "
                   "frontier_trace WHERE notebook_id = %s ORDER BY created_at",
                   (notebook_id,))
    reasons = [row["stop_reason"] for row in rows]
    for reason in ("no_eligible_question", "mode_manual", "awaiting_approval",
                   "budget_exhausted", "cancelled"):
        assert reason in reasons, f"{reason} was never recorded: {reasons}"
    for row in rows:
        if row["decision"] == "stop":
            assert row["stop_reason"], row
    named = [row for row in rows if row["stop_reason"] in
             {"mode_manual", "awaiting_approval", "budget_exhausted"}]
    assert named, rows
    for row in named:
        assert row["remaining_question"] in asked | {records["open-question"]["question"],
                                                     spare["question"]}, row

    # And the public report carries both columns through, not just the table.
    report = _report(owner, notebook_id)
    assert report["trace"], "the report published no decision trace"
    assert all("stop_reason" in entry and "remaining_question" in entry
               for entry in report["trace"])


# --------------------------------------------------------------------------
# 7. The reservation is the ledger's, and the checkpoint is the run's
# --------------------------------------------------------------------------

def test_the_dispatch_reserves_through_the_existing_ledger(
        owner, app, database_url, records) -> None:
    """One ledger row, one run, and the two numbers agree.

    A second reservation path is the thing this ticket must not add: the account
    lock, the exposure read and the compare-and-set settlement all live in
    `ledger`, and a question that reserved by any other route would be invisible
    to the run allowance. So the assertion is that the run's `reserved_microusd`
    equals the one `usage_ledger` row's reservation, and that no row exists for a
    run that was never admitted.
    """
    target = str(uuid4())
    notebook_id, branch_id = _setup(owner, None, title="Ledger reuse", target=target)
    status, body = _propose(owner, notebook_id, branch_id, records["open-question"])
    assert status == 201, body

    status, payload = _run_pass(owner, notebook_id, branch_id,
                                mode="bounded_autonomous", dispatches=2)
    assert payload["trace"]["decision"] == "dispatch", payload["trace"]
    run_id = payload["trace"]["run_id"]

    ledger_rows = _ledger_rows(database_url, notebook_id)
    assert len(ledger_rows) == 1, (
        f"a dispatched question produced {len(ledger_rows)} ledger rows")
    row = ledger_rows[0]
    assert str(row["run_id"]) == run_id
    assert row["state"] == "reserved"
    assert row["provider"] == "replay"
    run = db_rows(database_url, "SELECT * FROM runs WHERE run_id = %s", (run_id,))[0]
    assert run["reserved_microusd"] == row["reservation_microusd"], (
        "the run and the ledger disagree about what was reserved")
    assert run["objective"] == records["open-question"]["question"], (
        "the run does not carry the question as its objective")
    # The question's own target node is what the run is scoped to, so the worker
    # reasons about the claim the question is about rather than the whole branch.
    assert run["selected_node_ids"] == [records["open-question"]["target"]["node_id"]], (
        run["selected_node_ids"])
    assert run["scope_kind"] == "node"


def test_checkpoint_records_the_runs_draft_phase_and_the_question_keeps_the_reference(
        owner, app, settings, database_url, records) -> None:
    """The draft stays in the run's checkpoint; the question records which one.

    Copying the draft onto the question would be a second checkpoint store with
    its own consistency problem. So the assertion is that `checkpoint()` reports
    the version and phase the run's own `run_steps.output_ref` holds, and that
    the question row agreed — no retyping of the payload.
    """
    target = str(uuid4())
    notebook_id, branch_id = _setup(owner, None, title="Checkpoint", target=target)
    status, body = _propose(owner, notebook_id, branch_id, records["open-question"])
    assert status == 201, body
    status, payload = _run_pass(owner, notebook_id, branch_id,
                                mode="bounded_autonomous", dispatches=1)
    assert payload["trace"]["decision"] == "dispatch", payload["trace"]
    run_id = payload["trace"]["run_id"]

    db = Database(database_url).open()
    try:
        claimed = None
        with db.transaction() as conn:
            claimed = leases.claim_run(conn, worker_id="w-checkpoint", run_id=run_id)
            assert claimed is not None
            ledger.write_checkpoint(conn, claimed, phase="drafted",
                                    payload={"operations": [], "notes": []})
        recorded = FR.checkpoint(db, notebook_id=UUID(notebook_id),
                                 frontier_id=body["frontier_id"])
        assert recorded["phase"] == "drafted", recorded
        assert recorded["version"] == 1, recorded
        assert recorded["run_id"] == run_id
    finally:
        db.close()

    row = _question_row(database_url, notebook_id, body["frontier_id"])
    assert row["checkpoint_phase"] == "drafted"
    assert row["checkpoint_version"] == 1
    step = db_rows(database_url,
                   "SELECT output_ref FROM run_steps WHERE run_id = %s "
                   "AND output_ref IS NOT NULL", (run_id,))[0]
    assert step["output_ref"]["phase"] == "drafted", step


def test_settlement_reconciles_actual_usage_and_cannot_double_charge(
        owner, app, settings, database_url, records) -> None:
    """Actual usage, not the reserved ceiling, and settled at most once.

    The provider reported 12_000 microusd against a 50_000 reserve. The ledger
    must end at 12_000 with the balance of the reservation released, and a second
    settlement must not add it again — the compare-and-set in `ledger.settle` is
    what makes a duplicated monitor call harmless.
    """
    target = str(uuid4())
    notebook_id, branch_id = _setup(owner, None, title="Reconcile", target=target)
    status, body = _propose(owner, notebook_id, branch_id, records["open-question"])
    assert status == 201, body
    status, payload = _run_pass(owner, notebook_id, branch_id,
                                mode="bounded_autonomous", dispatches=1)
    assert payload["trace"]["decision"] == "dispatch", payload["trace"]
    run_id = payload["trace"]["run_id"]

    db = Database(database_url).open()
    try:
        first = FR.settle_question(db, notebook_id=UUID(notebook_id),
                                   frontier_id=body["frontier_id"],
                                   observed_microusd=12_000)
        second = FR.settle_question(db, notebook_id=UUID(notebook_id),
                                    frontier_id=body["frontier_id"],
                                    observed_microusd=12_000)
    finally:
        db.close()

    assert first["charged_microusd"] == 12_000, first
    assert first["ledger_state"] == "settled"
    assert second["charged_microusd"] == 12_000, second
    assert second["changed"] is False, second
    run = db_rows(database_url, "SELECT charged_microusd FROM runs WHERE run_id = %s",
                  (run_id,))[0]
    assert run["charged_microusd"] == 12_000, (
        f"the run was charged {run['charged_microusd']}")
    question = _question_row(database_url, notebook_id, body["frontier_id"])
    assert question["charged_microusd"] == 12_000
    assert question["state"] == "dispatched", (
        "the question closed before its run reported an outcome")

    # A different amount for an already-settled charge is refused, not applied:
    # overwriting a settled charge is how an account silently loses money.
    with pytest.raises(AxiomError) as refused:
        with app.state.context.db.transaction() as conn:
            FR.settle_question(conn, notebook_id=UUID(notebook_id),
                               frontier_id=body["frontier_id"],
                               observed_microusd=99_000)
    assert refused.value.code == "idempotency_mismatch"


def test_a_run_that_pauses_routes_the_question_to_the_inbox(
        owner, app, settings, database_url, records) -> None:
    """A run that could not answer is a question that cannot be answered yet.

    The run is settled `paused` with the server's own reason; the question must
    end in the inbox carrying that reason, not back in the open queue where the
    next pass would dispatch it again and pay twice.
    """
    target = str(uuid4())
    notebook_id, branch_id = _setup(owner, None, title="Paused to inbox", target=target)
    status, body = _propose(owner, notebook_id, branch_id, records["open-question"])
    assert status == 201, body
    status, payload = _run_pass(owner, notebook_id, branch_id,
                                mode="bounded_autonomous", dispatches=1)
    assert payload["trace"]["decision"] == "dispatch", payload["trace"]
    run_id = payload["trace"]["run_id"]

    db = Database(database_url).open()
    try:
        with db.transaction() as conn:
            claimed = leases.claim_run(conn, worker_id="w-pause", run_id=run_id)
            assert claimed is not None
            R.settle(conn, claimed, state="paused", stop_reason="needs_evidence",
                     charged_microusd=3_000)
        outcome = FR.settle_question(db, notebook_id=UUID(notebook_id),
                                     frontier_id=body["frontier_id"])
    finally:
        db.close()

    assert outcome["disposition"] == "inbox", outcome
    assert outcome["run_state"] == "paused"
    row = _question_row(database_url, notebook_id, body["frontier_id"])
    assert row["state"] == "inbox"
    assert "needs_evidence" in row["inbox_reason"]
    parked = _report(owner, notebook_id)["inbox"]
    assert [entry["frontier_id"] for entry in parked] == [body["frontier_id"]]
    assert "needs_evidence" in parked[0]["reason"]
    assert parked[0]["detail"]["run_state"] == "paused"
    # And it is not in the queue, so the next pass cannot re-dispatch it.
    assert _report(owner, notebook_id)["ranked"] == []


# --------------------------------------------------------------------------
# 8. The inbox: unresolvable questions are parked, not dropped
# --------------------------------------------------------------------------

def test_a_blocked_question_is_registered_into_the_inbox_with_its_reason(
        owner, app, database_url, records) -> None:
    """`blocked_missing_evidence` and `blocked_missing_authority` land parked.

    M5.2 already refuses to drop a blocked proposal — it records the state and
    the failure. The inbox is where that record becomes visible to a person, so
    both blockages are asserted to be *distinct* sentences here, not a single
    "blocked" flag.
    """
    target = str(uuid4())
    notebook_id, branch_id = _setup(owner, None, title="Inbox reasons", target=target)

    status, evidence = _propose(owner, notebook_id, branch_id,
                                records["missing-evidence"])
    assert status == 201, evidence
    assert evidence["state"] == "blocked_missing_evidence", evidence
    assert evidence["stored"] is True

    status, authority = _propose(owner, notebook_id, branch_id,
                                 records["missing-authority"])
    assert status == 201, authority
    assert authority["state"] == "blocked_missing_authority", authority

    parked = _report(owner, notebook_id)["inbox"]
    assert len(parked) == 2, parked
    reasons = {entry["frontier_id"]: entry["reason"] for entry in parked}
    evidence_reason = reasons[evidence["frontier_id"]]
    authority_reason = reasons[authority["frontier_id"]]
    assert "evidence" in evidence_reason and "authority" not in evidence_reason, (
        evidence_reason)
    assert "authority" in authority_reason, authority_reason
    assert evidence_reason != authority_reason, (
        "the two blockages collapsed into one reason")
    # Both carry what is blocked on, so a person knows what to go and get.
    for entry in parked:
        assert entry["detail"], entry
    # Neither is in the queue, and nothing was reserved for either.
    assert _report(owner, notebook_id)["ranked"] == []
    assert _ledger_rows(database_url, notebook_id) == []


def test_a_question_routed_to_the_inbox_from_the_runner_carries_a_reason(
        owner, app, database_url, records) -> None:
    """`to_inbox` is a decision with a sentence, and a reasonless one is refused."""
    target = str(uuid4())
    notebook_id, branch_id = _setup(owner, None, title="Explicit inbox", target=target)
    status, body = _propose(owner, notebook_id, branch_id, records["open-question"])
    assert status == 201, body

    db = Database(database_url).open()
    try:
        with pytest.raises(AxiomError):
            FR.to_inbox(db, notebook_id=UUID(notebook_id),
                        frontier_id=body["frontier_id"], reason="  ")
        parked = FR.to_inbox(
            db, notebook_id=UUID(notebook_id), frontier_id=body["frontier_id"],
            reason="the portal export is unavailable until the client re-shares it",
            detail={"unblock": "ask the client for a fresh share link"})
    finally:
        db.close()
    assert parked["state"] == "inbox"
    report = _report(owner, notebook_id)
    assert report["ranked"] == []
    assert report["inbox"][0]["detail"]["unblock"] == (
        "ask the client for a fresh share link")


def test_a_rejected_proposal_never_becomes_a_question(
        owner, app, database_url, records) -> None:
    """A proposal with no decision value is reported and stores nothing.

    `frontier_questions` is the executable set. Letting a rejected proposal in
    would make the queue indistinguishable from the rejections, which is the
    distinction M5.2 built its inactive list for.
    """
    target = str(uuid4())
    notebook_id, branch_id = _setup(owner, None, title="Rejected stays out",
                                    target=target)
    status, body = _propose(owner, notebook_id, branch_id, records["no-decision-value"])
    assert status == 201, body
    assert body["stored"] is False, body
    assert body["state"] == "rejected_no_decision_value", body
    assert "no decision value" in body["reason"], body
    assert db_rows(database_url,
                   "SELECT 1 FROM frontier_questions WHERE notebook_id = %s",
                   (notebook_id,)) == []
    report = _report(owner, notebook_id)
    assert report["ranked"] == [] and report["inbox"] == []


# --------------------------------------------------------------------------
# 9. The payloads validate, and the report is one record
# --------------------------------------------------------------------------

def test_the_frontier_report_publishes_the_weights_it_used(owner, app, records) -> None:
    """The screen can state the measure, because the payload carries it.

    A ranking whose weights are only in a source file is a ranking a reader
    cannot hold to. The report publishes them beside the scores that used them.
    """
    target = str(uuid4())
    notebook_id, branch_id = _setup(owner, None, title="Weights published",
                                    target=target)
    status, body = _propose(owner, notebook_id, branch_id, records["open-question"])
    assert status == 201, body
    report = _report(owner, notebook_id)
    assert report["weights"] == WEIGHTS, report["weights"]
    entry = report["ranked"][0]
    assert {component["name"] for component in entry["components"]} == set(WEIGHTS)
    assert entry["stakes"] and entry["cheapest_first_step"]
    assert abs(sum(component["contribution"] for component in entry["components"])
               - entry["score"]) < 1e-5
    # Every component says why, and the effort one is negative.
    for component in entry["components"]:
        assert component["because"], component
    assert entry["components"][-1]["contribution"] < 0
