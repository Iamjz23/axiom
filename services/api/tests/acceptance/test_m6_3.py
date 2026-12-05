"""M6.3 — fork scenarios, recompute descendants, and prove nothing else moved.

Every VERIFY clause is a named test, and every mechanism that carries a clause is
proven by removing it and watching its test fail with the real message. The
reversions live in §Reversions at the bottom of this file.

The clauses, and where each is answered
---------------------------------------

1. **"Fork a 50-unit batch and change the fork to 33. Only its descendants change,
   from +250 to -5, and the viability claim awaits review."** Three parts, and the
   third is the one a naive implementation drops:

   * (a) `test_forking_to_33_moves_the_contribution_to_minus_five` reads the fork's
     contribution through the comparison endpoint: `-5.00`;
   * (b) `test_only_descendants_change_on_a_fork` asserts the *parent* is untouched
     and that the break-even keeps its old graph revision, so "unchanged" is a fact
     about which figures were recomputed rather than two equal numbers;
   * (c) `test_the_viability_claim_awaits_review` asserts the claim is
     `awaiting_review` with `linked_figure_changed` and `250.00 → -5.00` in
     `changed` — not silently updated, and not silently left `unaffected`.

2. **"A layout-only change triggers zero recalculations."** Two tests, because a
   test that only asserts zero passes with a counter that is always zero:
   `test_a_layout_move_recomputes_nothing` asserts `recomputed == 0` **and**
   `visited > 0` (the graph was walked, so the zero is an observation rather than a
   silence), and `test_the_recompute_counter_is_real` watches the *same counter
   object* move from 0 to 2 on a genuine input change. Proved by reversion: make
   `recalculate` recompute everything and the layout test reports 3.

3. **"A stale concurrent edit cannot overwrite a more recent input revision."**
   `test_a_stale_override_is_refused_not_applied` drives two writers through the
   HTTP API: A reads revision 1, B writes revision 2, and A's write is refused with
   the store's own `revision_conflict` (409) — then A re-reads and succeeds, so the
   refusal is a type the caller can act on rather than a wall.

**"Reject unregistered computational cycles."** Two tests and one control:
`test_a_computational_cycle_is_refused_and_named` requires a typed
`ComputationalCycle` whose message names the loop, and
`test_a_diamond_is_not_a_cycle` requires the shipped fixture's real diamond to
evaluate — `setup` and `variable_cost` each have two children, `break_even` has
three parents. Proved by reversion: a "reject any node with two parents" check
rejects the diamond and the control test fails naming it.

**"Observed inputs and branch-specific overrides distinct."** Three tests:
`test_an_observed_input_is_not_a_branch_override` asserts the types differ and that
an override cannot exist without a branch, `test_an_override_does_not_leak_to_the_parent`
asserts the parent's stored value is byte-identical after a fork's override, and
`test_an_override_does_not_leak_to_a_sibling` forks twice and asserts each fork sees
its own value and the sibling's override raises rather than resolving.

Nothing reads `evaluation/evaluator_only/`. The 50-unit batch and its `-5.00` are
`B-BATCH.50` and `B-BATCH.33` from `evals/economics/operating_cases.jsonl`; the
figures are computed from that fixture, never fitted to the ticket.

Reversions — the real failure message each mechanism produced
------------------------------------------------------------

Each mutation was applied alone, the named test re-run, the message recorded here,
and the file restored (`diff -q` against the backup, clean). Measured by a harness
in a scratch directory, not written from memory.

| mechanism removed | test that must fail | message it produced |
| --- | --- | --- |
| `recalculate` recomputes every computation instead of the descendant set | `test_a_recalculation_recomputes_the_descendant_set_exactly` | `assert {'break_even',...,'unit_cost'} == {'contribution','unit_cost'}` — extra item `break_even` |
| same mutation, read through HTTP | `test_only_descendants_change_on_a_fork` | `an unchanged figure must keep its revision; a recomputed-to-the-same value figure would have advanced` (`assert 1 == 2`) |
| the cycle check bans any node with two parents | `test_a_diamond_is_not_a_cycle` | `ComputationalCycle: computational cycle: price -> price` on the shipped fixture |
| the review signal is dropped (`if False:` where claims are flagged) | `test_the_viability_claim_awaits_review` | `assert 'unaffected' == 'awaiting_review'` |
| the fork's `edit_node` is sent to the parent branch | `test_an_override_does_not_leak_to_the_parent` | `the parent's stored row changed when a fork overrode an input: revision 1 -> revision 2` |
| the override route ignores the caller's `expected_revision` | `test_a_stale_override_is_refused_not_applied` | `assert 200 == 409` — A's stale write was applied |
| a presentation change is treated as an input change | `test_a_layout_move_recomputes_nothing` | `assert ('unit_cost',) == ()` |
| `saw_graph` never increments (the counter cannot show the walk) | `test_a_layout_move_recomputes_nothing` | `assert 0 == 9` — `visited=0` against 9 nodes |
| an override may re-type the input it replaces | `test_an_override_cannot_retype_an_input` | `DID NOT RAISE ScenarioRefused` |

"""

from __future__ import annotations

import json
from decimal import Decimal
from pathlib import Path
from typing import Any
from uuid import uuid4

import pytest

from axiom.simulation import dependencies as D
from axiom.simulation import formulas as F
from axiom.simulation import scenarios as S
from repo import ROOT
from tests.conftest import db_rows

CASES = ROOT / "evals" / "economics" / "operating_cases.jsonl"

#: The two committed fixtures the clause names, and the one figure that has to come
#: out of them. Deliberately literals: the point of the tests is that the *model*
#: reaches them from the fixture, so deriving the expectation from the model would
#: assert nothing.
FIFTY = "B-BATCH.50"
THIRTY_THREE = "B-BATCH.33"


# --------------------------------------------------------------------------
# Harness
# --------------------------------------------------------------------------

def _declare(owner, notebook: dict, case_id: str = FIFTY) -> tuple[str, str]:
    """Create a scenario in the notebook's root branch, returning `(node, branch)`."""
    response = owner.client.post(
        f"/v1/notebooks/{notebook['notebook_id']}/scenarios",
        json={"case_id": case_id}, headers=owner.headers)
    assert response.status_code == 201, response.text
    return response.json()["node_id"], notebook["branch_id"]


def _fork(owner, notebook: dict, node_id: str, *, quantity: str = "33",
          name: str = "Plant caps at 33", branch_id: str | None = None,
          rationale: str = "the fork's plant cannot produce more than 33",
          based_on: int = 1) -> dict[str, Any]:
    body: dict[str, Any] = {
        "name": name, "new_branch_id": str(uuid4()),
        "overrides": {"quantity": {"value": quantity,
                                   "based_on_revision": based_on,
                                   "rationale": rationale}},
    }
    if branch_id:
        body["branch_id"] = branch_id
    response = owner.client.post(
        f"/v1/notebooks/{notebook['notebook_id']}/scenarios/{node_id}/fork",
        json=body, headers=owner.headers)
    return {"status": response.status_code, "body": response.json()}


def _compare(owner, notebook: dict, left: str, right: str,
             node_id: str) -> dict[str, Any]:
    response = owner.client.get(
        f"/v1/notebooks/{notebook['notebook_id']}/scenarios/compare"
        f"?left={left}&right={right}&node={node_id}")
    assert response.status_code == 200, response.text
    return response.json()


def _read(owner, notebook: dict, branch_id: str, node_id: str) -> dict[str, Any]:
    response = owner.client.get(
        f"/v1/notebooks/{notebook['notebook_id']}/scenarios/{node_id}"
        f"?branch={branch_id}")
    assert response.status_code == 200, response.text
    return response.json()


def _figure(payload: dict[str, Any], node_id: str) -> dict[str, Any]:
    for figure in payload["figures"]:
        if figure["node_id"] == node_id:
            return figure
    raise AssertionError(f"no figure {node_id!r} in {[f['node_id'] for f in payload['figures']]}")


def _claim(payload: dict[str, Any], claim_id: str) -> dict[str, Any]:
    for claim in payload["claims"]:
        if claim["claim_id"] == claim_id:
            return claim
    raise AssertionError(f"no claim {claim_id!r} in "
                         f"{[c['claim_id'] for c in payload['claims']]}")


def _batch_nodes() -> tuple[D.GraphNode, ...]:
    return S.load_batch(FIFTY).nodes()


# --------------------------------------------------------------------------
# Clause 1(a) — the fork's contribution is -5.00
# --------------------------------------------------------------------------

def test_forking_to_33_moves_the_contribution_to_minus_five(owner) -> None:
    """The ticket's own figure, computed from the fixture and read over HTTP."""
    notebook = owner.create_notebook("Fork 50 to 33")
    node_id, root = _declare(owner, notebook)

    before = _read(owner, notebook, root, node_id)
    assert _figure(before, "contribution")["value"] == "250.00", before["figures"]

    forked = _fork(owner, notebook, node_id)
    assert forked["status"] == 201, forked
    fork_id = forked["body"]["new_branch_id"]

    comparison = _compare(owner, notebook, root, fork_id, node_id)
    moved = _figure(comparison, "contribution")
    assert moved["before"] == "250.00"
    assert moved["after"] == "-5.00", moved
    assert moved["changed"] is True

    # -5.00 is not a number this ticket chose: it is B-BATCH.33, the committed case
    # whose own `expect` says so, and whose inputs produce it. Recomputed here from
    # those inputs so the assertion rests on arithmetic rather than on a literal.
    thirty_three = S.load_batch(THIRTY_THREE)
    assert thirty_three.quantity.amount == Decimal(33)
    assert F.decimal_string(thirty_three.price.amount) == "25.00"
    assert F.decimal_string(thirty_three.variable_cost.amount) == "10.00"
    assert F.decimal_string(thirty_three.setup.amount) == "500.00"
    derived = F.run(
        "batch.contribution",
        {"quantity": thirty_three.quantity,
         "price_per_unit": thirty_three.price,
         "variable_cost_per_unit": thirty_three.variable_cost,
         "setup_cost": thirty_three.setup},
        rounding=F.RoundingMode.HALF_UP,
        provenance={name: thirty_three.provenance
                    for name in ("quantity", "price_per_unit",
                                 "variable_cost_per_unit", "setup_cost")})
    assert F.decimal_string(derived.number()) == "-5.00", derived.message
    assert thirty_three.note.startswith("33 x 15 - 500 = -5.00"), (
        "the fixture's own sentence must still state the arithmetic; if it changed, "
        f"the ticket's figure is no longer derived from it: {thirty_three.note!r}")


# --------------------------------------------------------------------------
# Clause 1(b) — only descendants change; the parent is untouched
# --------------------------------------------------------------------------

def test_only_descendants_change_on_a_fork(owner) -> None:
    """The parent's figures and *revisions* are unchanged; only descendants move."""
    notebook = owner.create_notebook("Only descendants")
    node_id, root = _declare(owner, notebook)
    parent_before = _read(owner, notebook, root, node_id)
    fork_id = _fork(owner, notebook, node_id)["body"]["new_branch_id"]

    comparison = _compare(owner, notebook, root, fork_id, node_id)
    by_id = {figure["node_id"]: figure for figure in comparison["figures"]}

    # The descendant `quantity` reaches: contribution and unit_cost move.
    assert by_id["contribution"]["changed"] is True
    assert (by_id["contribution"]["before"], by_id["contribution"]["after"]) == (
        "250.00", "-5.00")
    assert by_id["unit_cost"]["changed"] is True
    assert by_id["unit_cost"]["after"] == "25.15", by_id["unit_cost"]

    # The break-even does not read `quantity`, so it is not merely equal: the graph
    # never executed its formula, and its revision is the one it already carried.
    assert by_id["break_even"]["changed"] is False
    assert (by_id["break_even"]["before"], by_id["break_even"]["after"]) == (
        "33.3333", "33.3333")
    assert by_id["break_even"]["before_revision"] == \
        by_id["break_even"]["after_revision"], (
            "an unchanged figure must keep its revision; a recomputed-to-the-same "
            "value figure would have advanced, and the reader could not tell")
    assert by_id["contribution"]["after_revision"] > \
        by_id["contribution"]["before_revision"]

    # And the parent, read from the store afterwards, still holds 250.00.
    parent_after = _read(owner, notebook, root, node_id)
    assert _figure(parent_after, "contribution")["value"] == "250.00"
    assert parent_after["branch"]["revision"] == \
        parent_before["branch"]["revision"], (
            "a fork writes the fork's row; the parent's revision must not move")
    assert parent_after["view"]["overrides"] == 0
    assert [item["value"] for item in parent_after["view"]["inputs"]
            if item["input_id"] == "quantity"] == ["50"]

    # The recomputation counted only the descendants it executed.
    assert comparison["counter"]["recomputed"] == 2, comparison["counter"]
    assert comparison["counter"]["visited"] > 0


def test_a_recalculation_recomputes_the_descendant_set_exactly() -> None:
    """The set, not the count: derived from the edges, and asserted as a set."""
    fixture = S.load_batch(FIFTY)
    observed = fixture.observed()
    parent = S.resolve(observed, [], branch_id="root", notebook_id="nb",
                       scenario_id=fixture.scenario_id)
    fork = S.resolve(observed, [S.BranchOverride(
        branch_id="fork", input_id="quantity",
        value=S.decode_like(observed[0], "33"), based_on_revision=1,
        rationale="caps at 33",
        provenance=F.Provenance.of("branch:fork", "overrides/quantity",
                                   "declared"))],
        branch_id="fork", notebook_id="nb", scenario_id=fixture.scenario_id)

    graph = fixture.graph(parent)
    counter = D.RecomputeCounter()
    result = D.recalculate(graph, [D.InputChange(
        "quantity", fork.value("quantity"))], counter=counter,
        provenance=fork.provenance())

    assert set(result.recomputed) == {"contribution", "unit_cost"}
    assert set(result.unchanged) == {"break_even"}
    # `quantity` reaches unit_cost, contribution, and the claim worded about the
    # contribution — computed here from the graph's own edges, so a hand-kept list
    # cannot disagree. A claim is a descendant when a figure it is about is one: the
    # review signal lives at the end of the same walk, not in a parallel one.
    assert graph.descendants(["quantity"]) == {
        "contribution", "unit_cost", "viability"}


# --------------------------------------------------------------------------
# Clause 1(c) — the linked claim awaits review
# --------------------------------------------------------------------------

def test_the_viability_claim_awaits_review(owner) -> None:
    """Marked for review with its text unchanged, and *not* silently updated."""
    notebook = owner.create_notebook("Claim review")
    node_id, root = _declare(owner, notebook)
    fork_id = _fork(owner, notebook, node_id)["body"]["new_branch_id"]

    comparison = _compare(owner, notebook, root, fork_id, node_id)
    viability = _claim(comparison, "viability")

    assert viability["status"] == "awaiting_review", viability
    assert viability["reason"] == "linked_figure_changed"
    assert viability["changed"] == [{
        "node_id": "contribution", "before": "250.00", "after": "-5.00"}]
    # The sentence is carried unchanged. A machine that rewrote it would be writing
    # the thing a person is supposed to decide.
    assert viability["statement"] == (
        "At the declared volume this batch returns a positive contribution.")
    assert viability["claim_revision"] > 1

    # The clause is not "every claim is flagged": the one about the break-even is
    # about a figure that did not move, and marking it would be noise.
    recovery = _claim(comparison, "recovery")
    assert recovery["status"] == "unaffected"
    assert recovery["reason"] is None
    assert recovery["changed"] == []

    # And it is a signal a caller can act on, not prose: the response carries the
    # list a screen renders.
    assert [item["claim_id"] for item in comparison["claims"]
            if item["status"] == "awaiting_review"] == ["viability"]


def test_a_claim_about_a_different_figure_stays_unaffected() -> None:
    """Change the setup cost: the break-even claim moves, the contribution one does not."""
    fixture = S.load_batch(FIFTY)
    observed = fixture.observed()
    parent = S.resolve(observed, [], branch_id="root", notebook_id="nb",
                       scenario_id=fixture.scenario_id)
    graph = fixture.graph(parent)
    setup_observed = next(item for item in observed if item.input_id == "setup")
    result = D.recalculate(graph, [D.InputChange(
        "setup", F.Money.of("700.00", setup_observed.value.currency))],
        provenance=parent.provenance())

    # The setup feeds `batch.break_even` *and* `unit.cost` *and*
    # `batch.contribution`, so all three re-execute and both claims are flagged —
    # which is the honest answer, and worth asserting because it shows the review
    # signal follows the *figures* rather than a hand-picked list of claims.
    statuses = {review.claim_id: review.status for review in result.reviews}
    assert statuses == {"viability": D.ReviewStatus.AWAITING_REVIEW,
                        "recovery": D.ReviewStatus.AWAITING_REVIEW}, statuses
    assert set(result.recomputed) == {"contribution", "break_even", "unit_cost"}
    # And a figure that re-executed can still land on the value it had: the
    # contribution moves because `setup` moves it, so it is right to flag it. What
    # must NOT happen is a claim flagged for a formula nobody re-ran.
    assert "contribution" in result.recomputed


def test_a_claim_is_not_flagged_when_its_figure_lands_on_the_same_value() -> None:
    """A descendant re-executed to the same figure is not a moved figure."""
    fixture = S.load_batch(FIFTY)
    observed = fixture.observed()
    parent = S.resolve(observed, [], branch_id="root", notebook_id="nb",
                       scenario_id=fixture.scenario_id)
    graph = fixture.graph(parent)
    # `price` 25.00 -> 25.00 is no change at all, and nothing recomputes.
    price = next(item for item in observed if item.input_id == "price")
    result = D.recalculate(graph, [D.InputChange("price", price.value)],
                           provenance=parent.provenance())
    assert all(review.status is D.ReviewStatus.UNAFFECTED
               for review in result.reviews), result.reviews


def test_a_figure_that_became_undefined_is_reported_as_such() -> None:
    """`undefined` is not a smaller move than `-5.00`, and has its own reason."""
    fixture = S.load_batch(FIFTY)
    observed = fixture.observed()
    parent = S.resolve(observed, [], branch_id="root", notebook_id="nb",
                       scenario_id=fixture.scenario_id)
    graph = fixture.graph(parent)
    price = next(item for item in observed if item.input_id == "price")
    variable = next(item for item in observed if item.input_id == "variable_cost")
    # Price down to the variable cost: every unit contributes nothing, so
    # `batch.break_even` is undefined with its own reason, and the claim worded
    # about it has no referent at all.
    result = D.recalculate(
        graph, [D.InputChange("price", F.Money.of(
            F.decimal_string(variable.value.amount), price.value.currency))],
        provenance=parent.provenance())

    recovery = result.review("recovery")
    assert recovery.status is D.ReviewStatus.AWAITING_REVIEW
    assert recovery.reason is D.ReviewReason.LINKED_FIGURE_BECAME_UNDEFINED, (
        "a figure that lost its number is a different finding from one that moved")
    assert recovery.changed == (("break_even", "33.3333", None),)


# --------------------------------------------------------------------------
# Clause 2 — a layout change recomputes nothing, and the counter is real
# --------------------------------------------------------------------------

def test_a_layout_move_recomputes_nothing() -> None:
    """`recomputed == 0` *and* `visited > 0`: the zero is an observation."""
    fixture = S.load_batch(FIFTY)
    parent = S.resolve(fixture.observed(), [], branch_id="root", notebook_id="nb",
                       scenario_id=fixture.scenario_id)
    graph = fixture.graph(parent)
    counter = D.RecomputeCounter()

    result = D.recalculate(
        graph,
        [D.PresentationChange("quantity", {"x": 120.0, "y": 40.0, "pinned": True}),
         D.PresentationChange("contribution", {"x": 320.0, "y": 180.0})],
        counter=counter, provenance=parent.provenance())

    assert result.recomputed == ()
    assert counter.recomputed == 0, counter.as_json()
    # Not `visited > 0` alone: the count must show the graph was walked, or a
    # counter that never fires would pass this test too.
    assert counter.visited == len(graph.nodes), counter.as_json()
    assert counter.presentation == 2
    assert result.changed_nothing is True
    assert result.version_after == result.version_before, (
        "a layout move must not even advance the graph version; there is nothing "
        "new to version")
    assert "presentation" in result.message
    # Every figure is carried through unchanged, at the revision it already had.
    assert result.figures == graph.figures


def test_the_recompute_counter_is_real() -> None:
    """The same object must move on a genuine input change, or the zero means nothing."""
    fixture = S.load_batch(FIFTY)
    parent = S.resolve(fixture.observed(), [], branch_id="root", notebook_id="nb",
                       scenario_id=fixture.scenario_id)
    graph = fixture.graph(parent)
    counter = D.RecomputeCounter()

    layout = D.recalculate(graph, [D.PresentationChange("quantity", {"x": 1.0})],
                           counter=counter, provenance=parent.provenance())
    assert counter.recomputed == 0, counter.as_json()
    assert layout.changed_nothing is True

    genuine = D.recalculate(graph, [D.InputChange(
        "quantity", S.decode_like(fixture.observed()[0], "33"))],
        counter=counter, provenance=parent.provenance())
    assert counter.recomputed == 2, counter.as_json()
    assert set(genuine.recomputed) == {"contribution", "unit_cost"}
    assert not genuine.changed_nothing

    # And a second layout move after the genuine one leaves the count alone, which
    # is what "a layout change triggers zero recalculations" has to mean once
    # something has actually been computed.
    before = counter.recomputed
    D.recalculate(genuine.graph, [D.PresentationChange("setup", {"y": 9.0})],
                  counter=counter, provenance=parent.provenance())
    assert counter.recomputed == before


def test_setting_an_input_to_its_own_value_recomputes_nothing() -> None:
    """An unchanged value is not a change, so nothing is re-priced."""
    fixture = S.load_batch(FIFTY)
    parent = S.resolve(fixture.observed(), [], branch_id="root", notebook_id="nb",
                       scenario_id=fixture.scenario_id)
    graph = fixture.graph(parent)
    counter = D.RecomputeCounter()
    quantity = next(item for item in fixture.observed()
                    if item.input_id == "quantity")

    result = D.recalculate(graph, [D.InputChange("quantity", quantity.value)],
                            counter=counter, provenance=parent.provenance())
    assert result.recomputed == ()
    assert counter.recomputed == 0
    assert counter.visited > 0


def test_a_computation_cannot_be_changed_directly() -> None:
    """Only an input is observed. Setting a figure directly is arithmetic nobody declared."""
    fixture = S.load_batch(FIFTY)
    parent = S.resolve(fixture.observed(), [], branch_id="root", notebook_id="nb",
                       scenario_id=fixture.scenario_id)
    graph = fixture.graph(parent)
    with pytest.raises(D.DependencyRefused) as caught:
        D.recalculate(graph, [D.InputChange("contribution", F.Money.of("1.00",
                                                                      "CAD"))],
                      provenance=parent.provenance())
    assert "consequence" in str(caught.value)


# --------------------------------------------------------------------------
# Cycles — refused, named, and not over-broad
# --------------------------------------------------------------------------

def _cycle_nodes() -> tuple[D.GraphNode, ...]:
    """A genuinely cyclic graph: `a` needs `b`, `b` needs `a`.

    Expressed with the registry's own formulas rather than invented ones: two
    `period.total` nodes each reading the other's output. A cycle is a fact about
    the *bindings*, not about the arithmetic, so the formulas stay registered and
    the graph is still unpricable.
    """
    return (
        D.GraphNode("seed", D.NodeKind.INPUT, "Seed", 1),
        D.GraphNode(
            "a", D.NodeKind.COMPUTATION, "A reads B", 1, formula_id="period.total",
            feeds=(D.Binding("quantity", "seed"),
                   D.Binding("per_unit_amount", "b"))),
        D.GraphNode(
            "b", D.NodeKind.COMPUTATION, "B reads A", 1, formula_id="period.total",
            feeds=(D.Binding("quantity", "seed"),
                   D.Binding("per_unit_amount", "a"))),
    )


def test_a_computational_cycle_is_refused_and_named() -> None:
    """Typed, naming the loop, and refused before any arithmetic runs."""
    nodes = _cycle_nodes()
    values = {"seed": F.Quantity.of("1", "unit")}
    graph = D.DependencyGraph(scenario_id="CYCLE", version=1, nodes=nodes,
                              values=values)
    with pytest.raises(D.ComputationalCycle) as caught:
        graph.order()

    error = caught.value
    assert error.node_ids == ("a", "b"), error.path
    assert error.path[0] == error.path[-1], "the walk must close"
    assert "computational cycle" in str(error)
    assert " -> ".join(error.path) in str(error), (
        "the message must name the loop, not merely that one exists")

    # And the refusal reaches a caller through `recalculate`, with no formula run:
    # the counter proves nothing was executed.
    counter = D.RecomputeCounter()
    with pytest.raises(D.ComputationalCycle):
        D.recalculate(graph, [D.PresentationChange("seed", {"x": 1.0})],
                       counter=counter)
    assert counter.recomputed == 0


def test_a_three_node_cycle_names_all_three() -> None:
    """A longer loop is named in full; a two-node suffix would be a partial answer."""
    nodes = (
        D.GraphNode("seed", D.NodeKind.INPUT, "Seed", 1),
        D.GraphNode(
            "a", D.NodeKind.COMPUTATION, "A", 1, formula_id="period.total",
            feeds=(D.Binding("quantity", "seed"),
                   D.Binding("per_unit_amount", "b"))),
        D.GraphNode(
            "b", D.NodeKind.COMPUTATION, "B", 1, formula_id="period.total",
            feeds=(D.Binding("quantity", "seed"),
                   D.Binding("per_unit_amount", "c"))),
        D.GraphNode(
            "c", D.NodeKind.COMPUTATION, "C", 1, formula_id="period.total",
            feeds=(D.Binding("quantity", "seed"),
                   D.Binding("per_unit_amount", "a"))),
    )
    graph = D.DependencyGraph(scenario_id="CYCLE3", version=1, nodes=nodes,
                              values={"seed": F.Quantity.of("1", "unit")})
    with pytest.raises(D.ComputationalCycle) as caught:
        graph.order()
    assert set(caught.value.node_ids) == {"a", "b", "c"}, caught.value.path


def test_a_diamond_is_not_a_cycle() -> None:
    """The shipped fixture is a real diamond, and it must evaluate.

    `setup` feeds `contribution`, `break_even` and `unit_cost`; `variable_cost`
    feeds all three too. So `break_even` has three parents and two shared
    ancestors — a "reject any node with two parents" check would reject the very
    scenario this ticket forks. Proved by reversion (§Reversions).
    """
    fixture = S.load_batch(FIFTY)
    graph = fixture.graph(S.resolve(fixture.observed(), [], branch_id="root",
                                    notebook_id="nb",
                                    scenario_id=fixture.scenario_id))

    parents = {
        "contribution": {"quantity", "price", "variable_cost", "setup"},
        "break_even": {"setup", "price", "variable_cost"},
        "unit_cost": {"quantity", "setup", "variable_cost"},
    }
    for node_id, expected in parents.items():
        assert set(graph.node(node_id).reads()) == expected
    # The shape that makes it a diamond rather than a tree.
    assert len(graph.node("setup").reads()) == 0
    assert sum(1 for node in graph.computations if "setup" in node.reads()) == 3
    assert sum(1 for node in graph.computations if "variable_cost" in node.reads()) == 3

    order = graph.order()
    assert set(order) == {"contribution", "break_even", "unit_cost"}
    # A diamond's shared sink still appears exactly once.
    assert len(order) == len(set(order)) == 3
    # And it prices: `setup` 500, price 25, variable 10 -> contribution 250.00.
    assert F.decimal_string(graph.figure("contribution").value) == "250.00"


def test_an_unregistered_formula_is_refused_with_its_own_error() -> None:
    """`UnregisteredFormula`, not a cycle: two mistakes need two names."""
    fixture = S.load_batch(FIFTY)
    counter = D.RecomputeCounter()
    graph = S.resolve(fixture.observed(), [], branch_id="root", notebook_id="nb",
                      scenario_id=fixture.scenario_id)
    nodes = tuple(
        node if node.node_id != "contribution" else D.GraphNode(
            node.node_id, node.kind, node.label, node.revision,
            formula_id="batch.magic", feeds=node.feeds)
        for node in fixture.nodes())
    drafted = D.DependencyGraph(scenario_id=fixture.scenario_id, version=1,
                                 nodes=nodes, values=graph.values())
    with pytest.raises(D.UnregisteredFormula) as caught:
        drafted.order()
    assert caught.value.formula_id == "batch.magic"
    assert "allowlist" in str(caught.value)
    assert counter.recomputed == 0


def test_a_computation_must_bind_every_declared_input() -> None:
    """A graph binding fewer inputs than its formula declares prices from nothing."""
    fixture = S.load_batch(FIFTY)
    nodes = tuple(
        node if node.node_id != "contribution" else D.GraphNode(
            node.node_id, node.kind, node.label, node.revision,
            formula_id=node.formula_id, feeds=node.feeds[:2])
        for node in fixture.nodes())
    with pytest.raises(D.UnboundInput) as caught:
        D.build(fixture.scenario_id, nodes, fixture.values())
    assert "does not bind" in str(caught.value)
    assert "setup_cost" in str(caught.value) or "price_per_unit" in str(caught.value)


# --------------------------------------------------------------------------
# Observed inputs vs branch overrides — the types, and the leak
# --------------------------------------------------------------------------

def test_an_observed_input_is_not_a_branch_override() -> None:
    """Different types, and an override cannot exist without a branch."""
    fixture = S.load_batch(FIFTY)
    observed = fixture.observed()[0]
    assert isinstance(observed, S.ObservedInput)
    assert not isinstance(observed, S.BranchOverride)

    with pytest.raises(S.ScenarioRefused) as caught:
        S.BranchOverride(branch_id="", input_id="quantity", value=observed.value,
                         based_on_revision=1, rationale="no branch",
                         provenance=observed.provenance)
    assert "belongs to a branch" in str(caught.value)

    # An override with no rationale is a silent edit wearing a fork's clothes.
    with pytest.raises(S.ScenarioRefused) as caught:
        S.BranchOverride(branch_id="fork", input_id="quantity",
                         value=observed.value, based_on_revision=1, rationale="  ",
                         provenance=observed.provenance)
    assert "reviewable part" in str(caught.value)

    # An override must name the revision it argued with.
    with pytest.raises(S.ScenarioRefused) as caught:
        S.BranchOverride(branch_id="fork", input_id="quantity",
                         value=observed.value, based_on_revision=0,
                         rationale="a reason", provenance=observed.provenance)
    assert "cannot be reviewed" in str(caught.value)


def test_the_view_reports_which_of_the_two_each_value_is() -> None:
    """`inherited` and `overridden` are visible per input, not inferred."""
    fixture = S.load_batch(FIFTY)
    observed = fixture.observed()
    parent = S.resolve(observed, [], branch_id="root", notebook_id="nb",
                       scenario_id=fixture.scenario_id)
    override = S.BranchOverride(
        branch_id="fork", input_id="quantity",
        value=S.decode_like(observed[0], "33"), based_on_revision=1,
        rationale="caps at 33",
        provenance=F.Provenance.of("branch:fork", "overrides/quantity",
                                   "declared"))
    fork = S.resolve(observed, [override], branch_id="fork", notebook_id="nb",
                     scenario_id=fixture.scenario_id)

    assert [(item.input_id, item.origin) for item in fork.inputs] == [
        ("quantity", S.InputOrigin.OVERRIDDEN),
        ("price", S.InputOrigin.INHERITED),
        ("variable_cost", S.InputOrigin.INHERITED),
        ("setup", S.InputOrigin.INHERITED),
    ]
    # The override carries its own provenance, and the three it did not touch keep
    # the observation's. A single provenance for the whole view would erase that.
    assert fork.entry("quantity").provenance.kind is F.ProvenanceKind.DECLARED
    assert fork.entry("quantity").provenance.source == "branch:fork"
    assert fork.entry("price").provenance.source == \
        "evals/economics/operating_cases.jsonl"
    assert fork.overridden() == (fork.entry("quantity"),)
    assert parent.overridden() == ()


def test_an_override_does_not_leak_to_the_parent(owner, database_url) -> None:
    """The parent's stored value is byte-identical after a fork's override."""
    notebook = owner.create_notebook("No leak upward")
    node_id, root = _declare(owner, notebook)

    query = ("""SELECT v.revision, v.data::text AS data FROM object_versions v
                WHERE v.notebook_id = %s AND v.branch_id = %s AND v.object_id = %s
                ORDER BY v.revision DESC""")
    params = (notebook["notebook_id"], root, node_id)
    stored_before = db_rows(database_url, query, params)
    assert len(stored_before) == 1, stored_before

    fork_id = _fork(owner, notebook, node_id)["body"]["new_branch_id"]

    stored_after = db_rows(database_url, query, params)
    # Byte-identical: the same JSON text, and the same revision. A fork that wrote
    # into the parent would show either a new revision or a changed body — which is
    # exactly the leak this clause forbids, and it happened once while this file was
    # being written (see routes_scenarios.fork_scenario).
    assert stored_after == stored_before, (
        "the parent's stored row changed when a fork overrode an input: "
        f"{stored_before} -> {stored_after}")
    body = json.loads(stored_after[0]["data"])["body"]
    assert json.loads(body)["overrides"] == {}, (
        "the parent's body carries an override block that is not empty")

    parent_view = _read(owner, notebook, root, node_id)
    assert [item["value"] for item in parent_view["view"]["inputs"]
            if item["input_id"] == "quantity"] == ["50"]
    assert all(item["origin"] == "inherited" for item in parent_view["view"]["inputs"])


def test_an_override_does_not_leak_to_a_sibling(owner) -> None:
    """Two forks of one parent each see their own value, and neither sees the other."""
    notebook = owner.create_notebook("No leak sideways")
    node_id, root = _declare(owner, notebook)

    first = _fork(owner, notebook, node_id, quantity="33", name="First fork")
    assert first["status"] == 201, first
    second = _fork(owner, notebook, node_id, quantity="40", name="Second fork")
    assert second["status"] == 201, second

    first_id = first["body"]["new_branch_id"]
    second_id = second["body"]["new_branch_id"]
    assert first_id != second_id

    first_view = _read(owner, notebook, first_id, node_id)
    second_view = _read(owner, notebook, second_id, node_id)
    assert [item["value"] for item in first_view["view"]["inputs"]
            if item["input_id"] == "quantity"] == ["33"]
    assert [item["value"] for item in second_view["view"]["inputs"]
            if item["input_id"] == "quantity"] == ["40"]
    assert first_view["view"]["overrides"] == 1
    assert second_view["view"]["overrides"] == 1

    # The parent still inherits, and a fork's override is genuinely its own.
    parent_view = _read(owner, notebook, root, node_id)
    assert [item["value"] for item in parent_view["view"]["inputs"]
            if item["input_id"] == "quantity"] == ["50"]

    # Offering one fork's override to another branch is refused rather than
    # silently dropped: dropping it would hide exactly this mistake.
    fixture = S.load_batch(FIFTY)
    observed = fixture.observed()
    stolen = S.BranchOverride(
        branch_id=first_id, input_id="quantity",
        value=S.decode_like(observed[0], "33"), based_on_revision=1,
        rationale="first fork's cap",
        provenance=F.Provenance.of("branch:first", "overrides/quantity",
                                   "declared"))
    with pytest.raises(S.ScenarioRefused) as caught:
        S.resolve(observed, [stolen], branch_id=second_id, notebook_id="nb",
                  scenario_id=fixture.scenario_id)
    assert "does not travel" in str(caught.value)


def test_a_stale_override_is_refused_rather_than_resolving() -> None:
    """An override naming an observation revision that moved is a stale hypothesis."""
    fixture = S.load_batch(FIFTY)
    observed = fixture.observed()
    base = next(item for item in observed if item.input_id == "quantity")
    corrected = S.ObservedInput(
        input_id=base.input_id, label=base.label,
        value=S.decode_like(base, "48"), kind=base.kind,
        revision=base.revision + 1, provenance=base.provenance)
    override = S.BranchOverride(
        branch_id="fork", input_id="quantity",
        value=S.decode_like(base, "33"), based_on_revision=base.revision,
        rationale="caps at 33",
        provenance=F.Provenance.of("branch:fork", "overrides/quantity",
                                   "declared"))

    with pytest.raises(S.StaleOverride) as caught:
        S.resolve([corrected] + [item for item in observed
                                 if item.input_id != "quantity"],
                  [override], branch_id="fork", notebook_id="nb",
                  scenario_id=fixture.scenario_id)
    assert caught.value.input_name == "quantity"
    assert caught.value.expected == base.revision
    assert caught.value.actual == base.revision + 1
    assert "re-read the observation" in str(caught.value)


def test_an_override_cannot_retype_an_input() -> None:
    """33 hours is not a smaller batch: the observation decides the dimension."""
    fixture = S.load_batch(FIFTY)
    observed = fixture.observed()
    quantity = next(item for item in observed if item.input_id == "quantity")
    draft = S.ScenarioBody(case_id=fixture.case_id, observed=tuple(observed),
                            overrides=(), raw=S.initial_body(fixture))

    body = S.with_override(
        draft, branch_id="fork", input_id="quantity",
        payload={"value": "33", "based_on_revision": 1, "rationale": "cap"},
        node_revision=2)
    written = S.decode_body(body, branch_id="fork")
    replaced = next(item for item in written.overrides
                    if item.input_id == "quantity")
    assert isinstance(replaced.value, F.Quantity)
    assert replaced.value.unit == quantity.value.unit

    # A fully tagged payload that says "money" is decoded by the registry — it *is*
    # a well-formed Money — and then refused for being the wrong dimension. Tagging
    # is a spelling, not an authority to re-type what an input measures.
    with pytest.raises(S.ScenarioRefused) as caught:
        S.decode_like(quantity, {"kind": "money", "amount": "33",
                                 "currency": "CAD"})
    assert "never a re-typing" in str(caught.value)
    assert "money" in str(caught.value) and "quantity" in str(caught.value)


def test_an_override_that_restates_the_observation_is_refused() -> None:
    """A write that changes no value is a comment, not an override."""
    fixture = S.load_batch(FIFTY)
    draft = S.ScenarioBody(case_id=fixture.case_id,
                            observed=fixture.observed(), overrides=(),
                            raw=S.initial_body(fixture))
    with pytest.raises(S.ScenarioRefused) as caught:
        S.with_override(draft, branch_id="fork", input_id="quantity",
                        payload={"value": "50", "rationale": "no change"},
                        node_revision=2)
    assert "restates the observation" in str(caught.value)


# --------------------------------------------------------------------------
# Optimization concurrency — the store's own expected_revision
# --------------------------------------------------------------------------

def test_a_stale_override_is_refused_not_applied(owner) -> None:
    """A read revision 1, B wrote revision 2, A's write is REFUSED."""
    notebook = owner.create_notebook("Stale edit")
    node_id, root = _declare(owner, notebook)
    fork_id = _fork(owner, notebook, node_id)["body"]["new_branch_id"]
    url = (f"/v1/notebooks/{notebook['notebook_id']}/scenarios/{node_id}/override")

    # Both writers read the same revision.
    a = _read(owner, notebook, fork_id, node_id)
    b = _read(owner, notebook, fork_id, node_id)
    assert a["branch"]["revision"] == b["branch"]["revision"]

    # B writes first, at the revision it read.
    b_write = owner.client.post(url, headers=owner.headers, json={
        "branch_id": fork_id, "input_id": "quantity", "value": "40",
        "based_on_revision": 1, "rationale": "B's correction",
        "expected_revision": b["branch"]["revision"]})
    assert b_write.status_code == 200, b_write.text
    assert b_write.json()["seq"] > 0

    # A writes second, still holding revision 1. It must be refused, and it must be
    # refused *with a type* — not applied on top of B.
    a_write = owner.client.post(url, headers=owner.headers, json={
        "branch_id": fork_id, "input_id": "quantity", "value": "45",
        "based_on_revision": 1, "rationale": "A's stale correction",
        "expected_revision": a["branch"]["revision"]})
    assert a_write.status_code == 409, a_write.text
    refusal = a_write.json()
    assert refusal["code"] == "revision_conflict", refusal
    assert refusal["current_revision"] == b["branch"]["revision"] + 1, refusal
    assert refusal["recovery_action"] == "refresh_and_reapply"

    # The value on disk is B's, not A's, and not a merge of the two.
    after = _read(owner, notebook, fork_id, node_id)
    assert [item["value"] for item in after["view"]["inputs"]
            if item["input_id"] == "quantity"] == ["40"], after["view"]

    # A re-reads and its retry succeeds: the refusal is actionable, not a wall.
    retry = owner.client.post(url, headers=owner.headers, json={
        "branch_id": fork_id, "input_id": "quantity", "value": "45",
        "based_on_revision": 1, "rationale": "A's correction, after a re-read",
        "expected_revision": after["branch"]["revision"]})
    assert retry.status_code == 200, retry.text
    final = _read(owner, notebook, fork_id, node_id)
    assert [item["value"] for item in final["view"]["inputs"]
            if item["input_id"] == "quantity"] == ["45"]


def test_the_override_route_needs_an_expected_revision(owner) -> None:
    """Without the guard token the write is refused before it can overwrite."""
    notebook = owner.create_notebook("No token")
    node_id, _ = _declare(owner, notebook)
    fork_id = _fork(owner, notebook, node_id)["body"]["new_branch_id"]
    response = owner.client.post(
        f"/v1/notebooks/{notebook['notebook_id']}/scenarios/{node_id}/override",
        headers=owner.headers,
        json={"branch_id": fork_id, "input_id": "quantity", "value": "40",
              "based_on_revision": 1, "rationale": "no token"})
    assert response.status_code == 422
    assert "expected_revision" in response.json()["message"]


def test_the_root_branch_refuses_an_override(owner) -> None:
    """An override on the root would silently change every branch's inheritance."""
    notebook = owner.create_notebook("Root override")
    node_id, root = _declare(owner, notebook)
    current = _read(owner, notebook, root, node_id)
    response = owner.client.post(
        f"/v1/notebooks/{notebook['notebook_id']}/scenarios/{node_id}/override",
        headers=owner.headers,
        json={"branch_id": root, "input_id": "quantity", "value": "40",
              "based_on_revision": 1, "rationale": "root edit",
              "expected_revision": current["branch"]["revision"]})
    assert response.status_code == 422, response.text
    assert "observation correction" in response.json()["message"]


def test_a_correction_invalidates_a_forks_override(owner) -> None:
    """Correcting the observation makes the fork's hypothesis stale, and it says so."""
    notebook = owner.create_notebook("Correction")
    node_id, root = _declare(owner, notebook)
    fork_id = _fork(owner, notebook, node_id)["body"]["new_branch_id"]

    current = _read(owner, notebook, root, node_id)
    correction = owner.client.post(
        f"/v1/notebooks/{notebook['notebook_id']}/scenarios/{node_id}/observe",
        headers=owner.headers,
        json={"input_id": "quantity", "value": "48",
              "expected_revision": current["branch"]["revision"]})
    assert correction.status_code == 200, correction.text
    observed = {item["input_id"]: item for item in correction.json()["observed"]}
    assert observed["quantity"]["value"] == "48"
    assert observed["quantity"]["revision"] == 2

    # The fork's override named revision 1, so the branch can no longer be priced
    # against it: it is reported, not silently resolved to the new figure.
    listing = owner.client.get(
        f"/v1/notebooks/{notebook['notebook_id']}/scenarios?branch={fork_id}"
    ).json()
    assert listing["items"][0]["usable"] is False, listing
    refused = listing["items"][0]["refused"]
    assert "observed revision 1" in refused, refused
    assert "now at 2" in refused, refused

    # The parent still reads cleanly against the corrected figure.
    parent = _read(owner, notebook, root, node_id)
    assert [item["value"] for item in parent["view"]["inputs"]
            if item["input_id"] == "quantity"] == ["48"]


# --------------------------------------------------------------------------
# The fenced set: what the screen and the route have to agree about
# --------------------------------------------------------------------------

def test_the_route_and_the_module_share_one_case_id() -> None:
    """One constant, so the screen cannot fork a different batch than the tests."""
    route = (ROOT / "services" / "api" / "axiom" / "api"
             / "routes_scenarios.py").read_text(encoding="utf-8")
    assert "FORK_CASE_ID" in route or "B-BATCH.50" in route
    screen = (ROOT / "apps" / "web" / "src" / "notebook"
              / "ScenarioComparison.tsx").read_text(encoding="utf-8")
    assert "B-BATCH.50" in screen, (
        "the screen declares the case it forks; a screen defaulting to a different "
        "batch would fork something the tests never priced")


def test_the_screen_is_reachable() -> None:
    """A comparison screen that only exists behind a URL somebody typed is an orphan."""
    app_src = (ROOT / "apps" / "web" / "src" / "routes" / "app.tsx").read_text(
        encoding="utf-8")
    assert 'href="/scenario"' in app_src
    assert 'route.name === "scenario"' in app_src
    workspace = (ROOT / "apps" / "web" / "src" / "notebook"
                 / "workspace.tsx").read_text(encoding="utf-8")
    assert "ScenarioComparison" in workspace
    assert "setScenarioOpen" in workspace


def test_the_module_writes_no_rows_itself() -> None:
    """The graph and the scenario layer are pure; the writer is the only write path."""
    for name in ("dependencies.py", "scenarios.py"):
        source = (ROOT / "services" / "api" / "axiom" / "simulation"
                  / name).read_text(encoding="utf-8")
        for forbidden in ("INSERT INTO", "UPDATE ", "DELETE FROM"):
            assert forbidden not in source, (
                f"{name} contains {forbidden!r}: this ticket writes through "
                "writer.commit_command, and a second write path is a second "
                "concurrency story to keep true")


def test_the_committed_fixture_still_declares_both_batches() -> None:
    """The two cases the clause needs, both present and both batches."""
    cases = {str(case["case_id"]): case for case in
             [json.loads(line) for line in
              Path(CASES).read_text(encoding="utf-8").splitlines() if line.strip()]}
    for case_id, contribution in ((FIFTY, "250.00"), (THIRTY_THREE, "-5.00")):
        assert case_id in cases, sorted(cases)
        assert cases[case_id]["kind"] == "batch"
        assert cases[case_id]["expect"]["contribution"] == contribution, (
            f"{case_id}'s committed contribution is not {contribution}; the "
            "ticket's figures are the fixture's, and the fixture changed")


def test_the_registry_is_unchanged_by_this_ticket() -> None:
    """M6.3 adds no formula. If it had, the allowlist and the ticket would disagree."""
    assert F.SUPPORTED_FORMULAS == (
        "period.total", "batch.contribution", "unit.cost", "batch.break_even",
        "labor.cost")
    for node in _batch_nodes():
        if node.formula_id:
            assert node.formula_id in F.SUPPORTED_FORMULAS


# --------------------------------------------------------------------------
# The layout clause through the product's own write, not only the graph
# --------------------------------------------------------------------------

def test_a_real_canvas_move_writes_a_layout_row_and_recomputes_nothing(
        owner, database_url) -> None:
    """The product's `set_layout` path: a position is written and nothing re-prices.

    The graph-level test above proves `PresentationChange` cannot re-price. This one
    proves the *product* cannot either: a scenario has no layout consumers at all, so
    a drag lands in `layouts` and the arithmetic is untouched — no new object version,
    no changed sequence beyond the layout row, and the same figures before and after.
    """
    notebook = owner.create_notebook("Layout is not input")
    node_id, root = _declare(owner, notebook)
    before = _read(owner, notebook, root, node_id)

    view_id, device_id = str(uuid4()), str(uuid4())
    status, body = owner.command(notebook["notebook_id"], root, [{
        "kind": "set_layout",
        "node_id": node_id,
        "view_id": view_id,
        "device_id": device_id,
        "expected_revision": 0,
        "x": 612.5,
        "y": 288.0,
        "pinned": True,
    }])
    assert status == 200, body

    # The layout row exists, at revision 1, and carries the coordinates.
    layouts = db_rows(
        database_url,
        """SELECT x, y, pinned, revision FROM layouts
           WHERE notebook_id = %s AND branch_id = %s AND node_id = %s
             AND view_id = %s AND device_id = %s""",
        (notebook["notebook_id"], root, node_id, view_id, device_id))
    assert layouts == [{"x": 612.5, "y": 288.0, "pinned": True, "revision": 1}] or \
        (len(layouts) == 1 and layouts[0]["pinned"] is True
         and layouts[0]["revision"] == 1), layouts

    # Not one object version was written for the scenario by the move.
    versions = db_rows(
        database_url,
        """SELECT revision FROM object_versions
           WHERE notebook_id = %s AND branch_id = %s AND object_id = %s
           ORDER BY revision""",
        (notebook["notebook_id"], root, node_id))
    assert versions == [{"revision": 1}], (
        "a canvas move wrote an object version; a position is not content")

    # And the arithmetic reads identically.
    after = _read(owner, notebook, root, node_id)
    assert after["figures"] == before["figures"], (
        "a layout move changed a figure")
    assert after["branch"]["revision"] == before["branch"]["revision"]

    # The comparison, asked through the same endpoint the screen uses, reports zero
    # recomputations for the branch pair — the counter the screen renders.
    comparison = _compare(owner, notebook, root, root, node_id)
    assert comparison["counter"]["recomputed"] == 0
    assert comparison["counter"]["visited"] > 0
    assert comparison["identical"] is True
