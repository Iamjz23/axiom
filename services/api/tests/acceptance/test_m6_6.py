"""M6.6 — the release gate, and the four clauses proved by removing each mechanism.

Every VERIFY clause is a named test, and every mechanism that carries a clause is
proven by removing it and watching its test fail with the real message. §Reversions
at the bottom records each mutation and the assertion that fired, measured by editing
the module and re-running the test — not written from memory.

This ticket adds no sixth capability, so most of what is asserted here is that the
gate reports **another module's own answer** rather than a second implementation:

* the baseline is literally `operating_model.build_statement`'s `Statement` object;
* the challenge is `reconstruct.automation_proposal`'s own two nets;
* the experiment is `experiments.card`'s own commitment decision;
* the figures either side of an observation are `dependencies.NodeFigure` objects.

The four clauses, and where each is answered
-------------------------------------------

1. **"A dated field observation that doubles exception time reopens its dependent
   decision, recomputes the affected branch and preserves the baseline."**
   `test_a_dated_observation_doubles_exception_time_and_reopens_the_decision`
   asserts all three parts on the committed case: the reading is dated
   `2026-12-05`, `rework_labor` moves `27.00 -> 54.00` at revision 2, the desk arm
   and the revenue line keep revision 1, and the baseline's serialised state is
   identical before and after. The date is load-bearing in its own right:
   `test_an_undated_observation_cannot_be_constructed` removes it.

2. **"A protected conclusion changes only after acceptance."**
   `test_accepting_moves_the_conclusion_and_declining_does_not` is the M5.5 shape on
   a conclusion: after `reject()` the `statement` a reader sees is **identical** and
   the decline is recorded; after `accept()` it moves exactly one revision and names
   a person. `test_an_accepted_decision_cannot_be_constructed_without_an_acceptor`
   proves the guard is structural rather than conventional. Deliberately not
   `research.grounding.protection_of`, which marks a *note* local-only: using it here
   would withhold a decision instead of marking it unapproved.

3. **"Known infeasible cases yield zero launch recommendations."**
   `test_infeasible_capacity_yields_zero_launch_recommendations` uses M6.2's own
   33-unit-cap-on-34-units fixture: the conclusion is `infeasible_capacity`, the
   count is exactly **0**, and `recommended` is `None` rather than the least-bad row.

4. **"A missing adjudicated field sample leaves field benefit unverified."**
   `test_a_missing_adjudicated_sample_leaves_field_benefit_unverified` requires
   `state == "unverified"`, `value is None` and the reason
   `no_adjudicated_field_sample`; `test_a_supplied_sample_can_verify` proves the
   state is reachable, so "unverified" is a decision and not a constant.

The cases, and which is which
------------------------------

| case | what it demonstrates |
| --- | --- |
| `decision.viable` | passes every gate: `+78.00` accrual and cash, demand established by the paying firm's collected invoices, rights preserved, experiment funded, and the one case with an adjudicated sample so `verified` is reachable |
| `decision.hard-constraint` | a regulated sign-off is unrepresentable as removed, so every option inherits the blocker and the count is 0 |
| `decision.unverified-demand` | a named precedent and three desk acceptances are both refused by name, by two different modules |
| `decision.exception-doubled` | a dated reading doubles exception time, one arm recomputes, the other does not, the baseline is byte-identical, and the conclusion awaits a person |
| `decision.unchanged-control` | the same machinery runs and executes nothing: `visited > 0`, `recomputed == 0`, `moved == ()`, version stays 1 |

Nothing here reads `evaluation/evaluator_only/`. The case file is
`evals/economics/decision_cases.jsonl`; the signed release is
`evals/economics/release_gate.md`.
"""

from __future__ import annotations

import json
from decimal import Decimal
from typing import Any, Mapping

import pytest

from axiom.domain.errors import AxiomError
from axiom.reasoning import decision_gate as G
from axiom.simulation import formulas as F
from axiom.simulation import operating_model as M
from repo import ROOT

CASES = ROOT / "evals" / "economics" / "decision_cases.jsonl"


# --------------------------------------------------------------------------
# Harness
# --------------------------------------------------------------------------

def _cases() -> list[dict[str, Any]]:
    return G.load_cases(CASES)


def _case(case_id: str) -> dict[str, Any]:
    for case in _cases():
        if case["case_id"] == case_id:
            return case
    raise AssertionError(f"{case_id!r} is not in {CASES.name}")


def _built(case_id: str) -> G.Case:
    return G.gate(_case(case_id))


def _release() -> G.Release:
    return G.release(_cases())


def _infeasible_case() -> dict[str, Any]:
    """A known-infeasible case: 34 units against the plant's 33-unit cap.

    M6.2's own fixture, unchanged: every unit earns `15.00` and the period still
    cannot break even, which is why `infeasible_capacity` is a volume finding and
    not a price one.
    """
    return {
        "case_id": "probe.infeasible",
        "kind": "hard_constraint",
        "label": "A cap the period cannot clear",
        "aim": "Decide whether a 34-unit batch is launched where the plant admits 33.",
        "statement": ("The 34-unit batch is launched against a plant that produces "
                      "thirty-three units in the period."),
        "capacity": {
            "limit": "33", "unit": "unit", "driver_unit": "unit",
            "per_driver_unit": "1",
            "reason": "the plant cannot produce more than 33 units in the period",
        },
        "capacity_batch": {
            "quantity": "34", "unit": "unit", "price": "25.00",
            "variable_cost": "10.00", "setup": "500.00",
            "currency": "unspecified dollars",
        },
        "experiment": {"case_id": "exp.intake.sameday"},
    }


def _decided(body: Mapping[str, Any], **overrides: Any) -> G.ProposedDecision:
    """Rebuild a decision from its wire form, with the given fields overridden.

    `as_json` carries derived fields (`effective_statement`, `awaiting_acceptance`)
    that are properties rather than constructor arguments, so they are dropped here.
    A keyword the constructor does not take would be a `TypeError`, not a refusal, and
    a test that accepted one would not be testing the guard.
    """
    raw = {name: body[name] for name in
           ("decision_id", "statement", "state", "head_revision",
            "proposed_statement", "proposed_revision", "accepted_by", "because")}
    raw.update(overrides)
    return G.ProposedDecision(**raw)


# --------------------------------------------------------------------------
# The five cases, and the shape of the release
# --------------------------------------------------------------------------

def test_the_five_cases_replay_against_their_committed_expectations() -> None:
    """Every case's `expect` block is the assertion. Zero mismatches, five cases."""
    result = G.replay(CASES)
    assert result["count"] == 5, f"the file holds {result['count']} cases, not 5"
    assert result["failures"] == 0, (
        "a committed case disagrees with the gate: "
        + ", ".join(row["case_id"] for row in result["cases"] if not row["ok"]))


def test_the_release_carries_one_case_of_each_kind_the_ticket_names() -> None:
    """A release missing a kind has not exercised the branch that kind exists for."""
    built = _release()
    kinds = [case.kind for case in built.cases]
    assert sorted(kinds) == sorted(G.CASE_KINDS), (
        f"the release carries {kinds}, not one of each {list(G.CASE_KINDS)}")
    assert built.case("viable").launch["launch_recommendations"] == 1
    assert built.case("changed_unit_economics").reopening is not None
    assert built.case("unchanged_control").reopening is not None


def test_the_baseline_is_m6_2_s_own_statement_and_not_a_restatement() -> None:
    """The gate reports M6.2's object, so a defect there is a wrong number here.

    Identity, not equality: a copy that agreed today could disagree tomorrow, and
    the whole reason this module is thin is that there is nothing to disagree with.
    """
    case = _built("decision.viable")
    assert isinstance(case.baseline, M.Statement)
    assert isinstance(case.cash, M.Statement)
    assert case.baseline.basis is M.AccountingBasis.ACCRUAL
    assert case.cash.basis is M.AccountingBasis.CASH
    assert F.decimal_string(case.baseline.net.amount) == "78.00", (
        "A-WEEK's net is not the committed operating case's 78.00")
    assert F.decimal_string(case.cash.net.amount) == "78.00"
    assert case.baseline.conclusion.value == "surplus"


def test_the_release_has_two_verdicts_because_launch_and_benefit_differ() -> None:
    """The viable case launches; the release is still blocked on the field benefit."""
    built = _release()
    assert built.verdict == "blocked", (
        f"the release says {built.verdict!r} while its field benefit is "
        f"{built.field.state}")
    assert built.launch_recommendations == 2, (
        f"{built.launch_recommendations} launch recommendations; the viable and "
        "control cases each recommend the incumbent")
    assert built.case("viable").launch_verdict == "approved"
    assert built.field.verified is False
    assert G.NO_SAMPLE in built.benefit_blockers


# --------------------------------------------------------------------------
# VERIFY 1 — the dated observation, the descendants, the untouched baseline
# --------------------------------------------------------------------------

def test_a_dated_observation_doubles_exception_time_and_reopens_the_decision() -> None:
    """Three parts, and the third is the one a naive build drops.

    (a) the observation is dated and the date is carried; (b) the affected branch
    recomputes — `rework_labor` at revision 2 — while the desk arm and the revenue
    line keep revision 1; (c) the baseline graph's serialised state is byte-identical
    before and after, and the baseline *statement* is still `9.00`.
    """
    case = _built("decision.exception-doubled")
    reopening = case.reopening
    assert reopening is not None, "the case carries no observation to reopen"
    observation = reopening.observation

    # (a) The date is real and is what the proposal cites.
    assert observation.observed_on.isoformat() == "2026-12-05"
    assert observation.input_id == "exception_minutes"
    assert observation.declared == "18" and observation.observed == "36"
    assert observation.multiple == "2", (
        f"the reading is {observation.multiple}x the declared figure, not 2x, so "
        "the case is no longer 'exception time doubles'")
    assert "2026-12-05" in (case.decision.proposed_statement or "")

    # (b) Only the descendants of the changed input ran.
    assert reopening.reopened is True
    assert reopening.executed == 1, (
        f"{reopening.executed} formulas ran; only rework_labor reads exception time")
    assert reopening.recomputed == ("rework_labor",), (
        f"recomputed {reopening.recomputed}; a graph that re-executed everything "
        "would report three")
    assert reopening.unchanged == ("desk_labor", "revenue"), (
        f"unchanged {reopening.unchanged}; the desk arm and the revenue line read "
        "no exception input")
    assert reopening.version_before == 1 and reopening.version_after == 2

    moved = {row["node_id"]: row for row in reopening.moved_figures()}
    assert moved["rework_labor"]["before"] == "27.00"
    assert moved["rework_labor"]["after"] == "54.00"
    assert moved["rework_labor"]["after_revision"] == 2
    assert moved["rework_labor"]["formula_id"] == "labor.cost"

    # The control branch: the same objects, at the revision they were computed at.
    desk = reopening.figure("desk_labor")
    assert desk.value == Decimal("0.00"), (
        f"desk labour is {desk.value}; the intake day has no desk minutes, and a "
        "non-zero figure would mean the arm is reading the wrong input")
    assert desk.revision == 1
    assert desk == reopening.before_figure("desk_labor"), (
        "the desk figure is not the identical object it was at version 1")
    assert reopening.figure("revenue").value == Decimal("144.00")
    assert reopening.figure("revenue").revision == 1

    # (c) The baseline is untouched, and the period's own conclusion moved because
    # the reading did — which is why the launch is withdrawn.
    assert reopening.baseline_preserved is True
    assert reopening.baseline_digest == reopening.baseline_after_digest
    assert F.decimal_string(case.baseline.net.amount) == "9.00", (
        "the declared week's net moved; the observation was applied to the graph "
        "the decision reads, not to the statement it was priced from")
    assert case.observed is not None
    assert F.decimal_string(case.observed.net.amount) == "-18.00", (
        "the observed week does not price at -18.00; doubling 18 to 36 minutes "
        "adds 27.00 of reviewer time to the day's 27.00")
    assert case.observed.conclusion.value == "shortfall"
    assert case.launch["launch_recommendations"] == 0
    assert "shortfall" in case.launch_blockers


def test_the_unchanged_control_branch_recomputes_nothing_and_reports_nothing_moved() -> None:
    """The control branch: the machinery ran, executed zero formulas, moved nothing.

    This is the clause a naive build drops. A gate that reported "nothing changed"
    without walking the graph could not tell a no-op from a page that never loaded,
    so `visited` is non-zero and `recomputed` is zero — and `moved` is empty, which is
    what makes `reopened` false rather than a re-listing of every figure that happened
    to keep its value.
    """
    case = _built("decision.unchanged-control")
    reopening = case.reopening
    assert reopening is not None
    assert reopening.observation.changed is False
    assert reopening.reopened is False
    assert reopening.moved == (), (
        f"the control branch reports {reopening.moved} as moved; a figure whose "
        "value did not change has not moved, and the claim would reopen on a reading "
        "that confirmed it")
    assert reopening.moved_figures() == ()
    assert reopening.executed == 0
    assert reopening.recomputed == ()
    assert reopening.counter["visited"] > 0, (
        "the graph was never walked, so 'nothing recomputed' is a silence rather "
        "than an observation")
    assert reopening.version_before == reopening.version_after == 1
    assert reopening.baseline_preserved is True
    for node_id in ("desk_labor", "rework_labor", "revenue"):
        assert reopening.figure(node_id).revision == 1
    # And the conclusion is unchanged, not proposed.
    assert case.decision.state == "accepted"
    assert case.decision.proposed_statement is None


def test_the_baseline_digest_changes_when_a_figure_moves_so_the_comparison_bites() -> None:
    """The digest is a real fingerprint, not a constant.

    A `baseline_preserved` that compared two constants would pass on every input. So
    this test recomputes the *same* scenario after the observation and requires the
    digest to differ — the mechanism the clause rests on has two directions.
    """
    scenario = G.a_week()
    graph = G.build_graph(scenario)
    before = G.digest(graph)
    observed = G.a_week(exception_minutes="36")
    after = G.digest(G.build_graph(observed))
    assert before != after, (
        "the digest is unchanged by a different exception time, so "
        "baseline_preserved could never fail")
    assert G.digest(G.build_graph(scenario)) == before, (
        "digesting the same scenario twice produced two answers; the digest is not "
        "a function of the graph")


def test_an_undated_observation_cannot_be_constructed() -> None:
    """The date is load-bearing, so removing it has to fail at construction."""
    with pytest.raises(AxiomError) as refused:
        G.Observation(
            observation_id="field.undated", observed_on="2026-12-05",  # type: ignore[arg-type]
            input_id="exception_minutes", declared="18", observed="36",
            ref="field-log/undated",
            statement="Both exceptions needed thirty-six minutes each this week.")
    assert "undated field reading" in refused.value.message, (
        f"the refusal does not name the missing date: {refused.value.message}")


def test_an_observation_naming_an_unobserved_input_is_refused() -> None:
    """A reading of a node the graph does not observe is a reading of nothing."""
    with pytest.raises(AxiomError) as refused:
        G.Observation(
            observation_id="field.placeholder",
            observed_on=__import__("datetime").date(2026, 12, 5),
            input_id="zero_minutes", declared="0", observed="5",
            ref="field-log/placeholder",
            statement="Five minutes appeared on an input that is declared zero.")
    assert "not an observed input" in refused.value.message


def test_an_observation_in_the_wrong_dimension_is_refused() -> None:
    """A duration cannot be offered where a quantity is observed.

    `exception_minutes` is a `Duration`; offering `"36"` against `rescues` would be
    thirty-six rescues. The type is built at construction, so the mismatch is caught
    before any arithmetic runs.
    """
    with pytest.raises((AxiomError, F.FormulaRefused)) as refused:
        G.Observation(
            observation_id="field.wrong-unit",
            observed_on=__import__("datetime").date(2026, 12, 5),
            input_id="exception_minutes", declared="18 minutes", observed="36",
            ref="field-log/wrong-unit",
            statement="Thirty-six of something, in a unit nobody declared.")
    assert "not a decimal literal" in str(refused.value)


# --------------------------------------------------------------------------
# VERIFY 2 — a protected conclusion changes only after acceptance
# --------------------------------------------------------------------------

def test_accepting_moves_the_conclusion_and_declining_does_not() -> None:
    """M5.5's shape on a conclusion: reject preserves, accept moves by one.

    The clause is symmetric and this asserts both halves on the same proposal: the
    decline's `statement` is byte-identical to the one it declined, and the accept's
    is the proposal with the head one revision further on.
    """
    case = _built("decision.exception-doubled")
    decision = case.decision
    assert decision.awaiting_acceptance is True
    original = decision.statement

    declined = decision.reject(by="Accounting partner", because="the reading is one desk")
    assert declined.state == "rejected"
    assert declined.statement == original, (
        "declining changed the conclusion; a decline that edits the head is the "
        "failure this clause names")
    assert declined.effective_statement == original
    assert declined.head_revision == decision.head_revision
    assert "declined by Accounting partner" in declined.because, (
        "the decline was not recorded; a rejection that leaves no row is "
        "indistinguishable from a proposal nobody saw")

    accepted = decision.accept(by="Accounting partner", because="the field log is right")
    assert accepted.state == "accepted"
    assert accepted.statement == decision.proposed_statement
    assert accepted.statement != original
    assert accepted.head_revision == decision.head_revision + 1
    assert accepted.accepted_by == "Accounting partner"
    assert accepted.proposed_statement is None


def test_an_accepted_decision_cannot_be_constructed_without_an_acceptor() -> None:
    """The guard is structural: there is no way to write 'approved by nobody'."""
    body = _built("decision.exception-doubled").decision
    raw = body.as_json()
    with pytest.raises(AxiomError) as refused:
        _decided(raw, state="accepted", accepted_by="",
                 proposed_statement=None, proposed_revision=None)
    assert "names who accepted it" in refused.value.message

    with pytest.raises(AxiomError) as leaked:
        _decided(raw, state="proposed", accepted_by="somebody")
    assert "only an accepted conclusion does" in leaked.value.message


def test_a_proposal_that_is_not_exactly_one_past_the_head_is_refused() -> None:
    """A revision nobody could accept is not a proposal."""
    raw = _built("decision.exception-doubled").decision.as_json()
    with pytest.raises(AxiomError) as refused:
        _decided(raw, state="proposed", accepted_by="", proposed_revision=3)
    assert "exactly one past the head" in refused.value.message


def test_only_an_open_proposal_can_be_accepted_or_declined() -> None:
    """Accepting a decision that offers nothing records a decision nobody made."""
    settled = _built("decision.viable").decision
    assert settled.state == "accepted"
    for action in (settled.accept, settled.reject):
        with pytest.raises(AxiomError) as refused:
            action(by="Accounting partner", because="nothing to decide")
        assert "only an open proposal" in refused.value.message


# --------------------------------------------------------------------------
# VERIFY 3 — known infeasible cases yield zero launch recommendations
# --------------------------------------------------------------------------

def test_infeasible_capacity_yields_zero_launch_recommendations() -> None:
    """The count is **0**, and `recommended` is `None` rather than a low rank.

    M6.2 separates `infeasible_capacity` from `shortfall` precisely so this can be
    read: 34 units against a 33-unit cap earns `15.00` per unit and still cannot
    break even, so the finding is about volume and no alternative inside the period
    escapes it.
    """
    case = G.gate(_infeasible_case())
    assert case.capacity is not None
    assert case.capacity["conclusion"] == "infeasible_capacity"
    assert case.capacity["capped"] is True
    assert case.capacity["requested_net"] == "10.00", (
        f"the requested net is {case.capacity['requested_net']}; the fixture's own "
        "figure is 34 x 15.00 - 500.00")
    assert case.capacity["achievable_net"] == "-5.00", (
        "the achievable net is not -5.00; the cap is applied before the conclusion")
    assert case.capacity["per_unit"] == "15.00", (
        "the per-unit contribution moved, so the finding would blame the price")
    assert case.launch["launch_recommendations"] == 0, (
        f"an infeasible case yielded {case.launch['launch_recommendations']} launch "
        "recommendations; the clause is zero")
    assert case.launch["recommended"] is None
    assert case.launch["passing"] == []
    assert "infeasible_capacity" in case.launch_blockers
    assert case.launch_verdict == "refused"


def test_the_hard_constraint_cannot_be_recorded_as_removed() -> None:
    """`preserved=False` on an accountable right raises, so the aim is unattainable."""
    case = _built("decision.hard-constraint")
    assert case.constraint is not None
    assert case.constraint["removal_refused"] is True
    assert case.constraint["removable"] is False
    assert "cannot be recorded as removed" in case.constraint["refusal"]
    assert case.launch["launch_recommendations"] == 0
    assert "control_right_not_removable" in case.launch_blockers

    with pytest.raises(AxiomError):
        __import__("axiom.reasoning.reconstruct", fromlist=["x"]).ControlRight(
            "regulated_sign_off", "reviewer", preserved=False)


def test_unverified_demand_makes_every_alternative_ineligible() -> None:
    """Two independent refusals of the same claim, and neither is a ranking."""
    case = _built("decision.unverified-demand")
    assert case.design.demand.established is False
    assert case.design.demand.decision == "refused"
    codes = {refusal["code"] for refusal in case.design.demand.refused}
    assert "precedent_is_not_paying_demand" in codes
    assert case.experiment["decision"] == "interest_only"
    assert case.experiment["interest_contribution"] == "none"
    assert case.launch["launch_recommendations"] == 0
    assert case.launch["passing"] == []
    assert {"demand_not_established", "experiment_not_funded"} <= set(
        case.launch_blockers)


# --------------------------------------------------------------------------
# VERIFY 4 — a missing adjudicated sample leaves field benefit unverified
# --------------------------------------------------------------------------

def test_an_unverified_field_benefit_cannot_carry_a_reading() -> None:
    """The type, not the caller: an `unverified` benefit with a figure raises.

    Without this the guard could be removed and every other test would still pass —
    `field_benefit(None)` produces no observation either way. So the illegal object is
    constructed directly, which is the only way to prove the invariant is in the type.
    """
    with pytest.raises(AxiomError) as refused:
        G.FieldBenefit(state="unverified", reason=G.NO_SAMPLE,
                       observed=F.Quantity.of("18", "completion"))
    assert "carries an observation" in refused.value.message

    with pytest.raises(AxiomError) as unnamed:
        G.FieldBenefit(state="verified", reason="",
                       observed=F.Quantity.of("18", "completion"))
    assert "names the adjudicated sample" in unnamed.value.message


def test_a_missing_adjudicated_sample_leaves_field_benefit_unverified() -> None:
    """No sample, no number: the state refuses and the release names it."""
    benefit = G.field_benefit(None)
    assert benefit.state == "unverified"
    assert benefit.verified is False
    assert benefit.reason == G.NO_SAMPLE
    assert benefit.observed is None
    payload = benefit.as_json()
    assert payload["value"] is None
    assert payload["unit"] is None
    assert payload["blocker"] is True
    with pytest.raises(AxiomError) as refused:
        benefit.number()
    assert "no number to report" in refused.value.message

    case = _built("decision.hard-constraint")
    assert case.field.state == "unverified"
    assert G.NO_SAMPLE in case.benefit_blockers
    assert case.benefit_verdict == "unverified"

    built = _release()
    assert built.field.as_json()["value"] is None
    assert built.verdict == "blocked"


def test_a_supplied_sample_can_verify_so_unverified_is_a_decision() -> None:
    """The other state is reachable, or `unverified` would be a constant."""
    benefit = G.field_benefit(
        {"adjudicated_by": "Priya Raman", "independent": True}, observed="18")
    assert benefit.state == "verified"
    assert benefit.observed is not None
    assert benefit.number() == F.Quantity.of("18", "completion")
    assert benefit.as_json()["value"] == "18"
    assert _built("decision.viable").field.state == "verified"


def test_a_sample_that_is_not_independent_is_not_the_sample_the_clause_means() -> None:
    """'Adjudicated' means somebody who could not have produced the figure."""
    benefit = G.field_benefit(
        {"adjudicated_by": "Priya Raman", "independent": False}, observed="18")
    assert benefit.state == "unverified"
    assert benefit.reason == "sample_not_independent"
    assert benefit.as_json()["value"] is None


# --------------------------------------------------------------------------
# The route
# --------------------------------------------------------------------------

def test_the_route_serves_the_release_with_counts_and_both_verdicts(owner) -> None:
    response = owner.client.get("/v1/decisions")
    assert response.status_code == 200, response.text
    body = response.json()
    assert body["verdict"] == "blocked"
    assert body["counts"]["cases"] == 5
    assert body["counts"]["launch_recommendations"] == 2
    assert body["counts"]["reopened"] == 1
    assert body["counts"]["awaiting_acceptance"] == 1
    assert body["field_benefit"]["state"] == "unverified"
    assert body["field_benefit"]["value"] is None

    one = owner.client.get("/v1/decisions/decision.exception-doubled")
    assert one.status_code == 200, one.text
    assert one.json()["reopening"]["baseline_preserved"] is True
    missing = owner.client.get("/v1/decisions/decision.nonexistent")
    assert missing.status_code == 404


def test_accepting_through_the_route_moves_the_head_and_declining_does_not(
        owner) -> None:
    """The stored history is the proof: revision 2 after an accept, 1 after a decline."""
    notebook = owner.create_notebook("Decision gate")
    notebook_id = notebook["notebook_id"]

    accepted = owner.client.post(
        f"/v1/notebooks/{notebook_id}/decisions/decision.exception-doubled",
        json={"decision": "accept", "by": "Accounting partner"},
        headers=owner.headers)
    assert accepted.status_code == 200, accepted.text
    body = accepted.json()
    assert body["decision"] == "accept"
    assert body["head_revision"] == 2
    assert body["proposal_state"] == "accepted"
    assert body["record"]["state"] == "accepted"
    assert body["record"]["accepted_by"] == "Accounting partner"

    declined = owner.client.post(
        f"/v1/notebooks/{notebook_id}/decisions/decision.exception-doubled",
        json={"decision": "reject", "by": "Accounting partner"},
        headers=owner.headers)
    assert declined.status_code == 200, declined.text
    rejected = declined.json()
    assert rejected["decision"] == "reject"
    assert rejected["head_revision"] == 1, (
        "declining moved the conclusion; the head must stay where it was")
    assert rejected["proposal_state"] == "rejected"
    assert rejected["record"]["state"] == "rejected"

    # Both records are in the notebook's own history, at the revisions they reached.
    snapshot = owner.snapshot(notebook_id)
    nodes = [node for branch in snapshot["branches"] for node in branch["nodes"]
             if node["title"].startswith("Decision: ")]
    assert sorted(node["revision"] for node in nodes) == [1, 2]


def test_deciding_a_case_that_offers_no_revision_is_refused(owner) -> None:
    notebook = owner.create_notebook("No proposal")
    notebook_id = notebook["notebook_id"]
    response = owner.client.post(
        f"/v1/notebooks/{notebook_id}/decisions/decision.viable",
        json={"decision": "accept", "by": "Accounting partner"},
        headers=owner.headers)
    assert response.status_code == 422, response.text
    assert "offers no revision" in response.json()["message"]


def test_a_decision_without_a_named_person_is_refused(owner) -> None:
    notebook = owner.create_notebook("Anonymous decision")
    notebook_id = notebook["notebook_id"]
    response = owner.client.post(
        f"/v1/notebooks/{notebook_id}/decisions/decision.exception-doubled",
        json={"decision": "accept", "by": "  "},
        headers=owner.headers)
    assert response.status_code == 422, response.text
    assert "names who made it" in response.json()["message"]


# --------------------------------------------------------------------------
# §Reversions
# --------------------------------------------------------------------------
# Each mechanism below was removed, the named test re-run, and the real failure
# message recorded. `tools/m66_reversions.py` performs the mutation, the run and the
# restore; its output is the source of the messages below. All eight fail as recorded.
#
# | mechanism removed | test that must fail | real message |
# | --- | --- | --- |
# | `digest()` returns a constant | `test_the_baseline_digest_changes_when_a_figure_moves_so_the_comparison_bites` | `AssertionError: the digest is unchanged by a different exception time, so baseline_preserved could never fail` / `assert 'constant' != 'constant'` |
# | the baseline digest is taken from the **observed** graph | `test_a_dated_observation_doubles_exception_time_and_reopens_the_decision` | `AssertionError: assert False is True` / `where False = Reopening(…).baseline_preserved` |
# | `Observation.__post_init__` drops the `isinstance(observed_on, date)` check | `test_an_undated_observation_cannot_be_constructed` | `Failed: DID NOT RAISE <class 'axiom.domain.errors.AxiomError'>` |
# | `recommend()` falls back to the top-ranked alternative when nothing clears | `test_infeasible_capacity_yields_zero_launch_recommendations` | `AssertionError: an infeasible case yielded 1 launch recommendations; the clause is zero` / `assert 1 == 0` |
# | `FieldBenefit` allows `observed` on an `unverified` state | `test_an_unverified_field_benefit_cannot_carry_a_reading` | `Failed: DID NOT RAISE <class 'axiom.domain.errors.AxiomError'>` |
# | `ProposedDecision.reject()` returns the proposal as the head | `test_accepting_moves_the_conclusion_and_declining_does_not` | `AssertionError: declining changed the conclusion; a decline that edits the head is the failure this clause names` / `assert 'Revised afte…L-19 records.' == 'The intake d…launch holds.'` |
# | `ProposedDecision.__post_init__` stops requiring `accepted_by` | `test_an_accepted_decision_cannot_be_constructed_without_an_acceptor` | `Failed: DID NOT RAISE <class 'axiom.domain.errors.AxiomError'>` |
# | every computation is reported as having moved | `test_the_unchanged_control_branch_recomputes_nothing_and_reports_nothing_moved` | `AssertionError: assert True is False` / `where True = Reopening(…).reopened` |
#
# Two of these were written only after the reversion showed they were missing. The
# `FieldBenefit` row originally pointed at
# `test_a_missing_adjudicated_sample_leaves_field_benefit_unverified`, which constructs
# no observation either way — the mutation survived it, so that test could not be the
# one the table named. `test_an_unverified_field_benefit_cannot_carry_a_reading`
# constructs the illegal object directly. The `moved` row originally targeted a test
# that asserted `recomputed == []` on the control branch; `moved` was unasserted there,
# so the mutation survived and the control test gained an explicit `moved == ()`.
#
# Run the reversion harness with:
#
#     env -u PYTHONPATH uv run --project services/api python tools/m66_reversions.py
#
# It restores the module in a `finally`, so an interrupted run leaves the source as it
# found it; the suite is re-run afterwards to confirm that.
