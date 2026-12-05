"""M6.4 — design alternatives to a rational refusal, and prove each clause bites.

Every VERIFY clause is a named test, and every mechanism that carries a clause is
proven by removing it and watching its test fail with the real message. §Reversions
at the bottom records each mutation and the assertion that fired, measured by
editing the module and re-running the test — not written from memory.

The three clauses, and where each is answered
---------------------------------------------

1. **"In Accounting intake, preserving regulated sign-off and charging exception
   review time can overturn an automation proposal."**
   `test_sign_off_and_exception_review_overturn_the_proposal` is the before/after:
   the naive case returns `+36.00`, the disciplined case `-21.00`, and the
   comparison reports `overturned: True`. It also asserts the two omissions
   separately — `+6.00` with only the sign-off charged, `+9.00` with only exception
   review charged — so the clause's *and* is a number rather than a reading. Those
   two figures are what the two reversion rows reproduce when each mechanism is
   removed alone.

2. **"A named precedent alone cannot establish paying demand."**
   `test_a_named_precedent_is_not_paying_demand` supplies the precedent as the only
   demand record and requires `refused`, `established: False`, and a refusal whose
   code is `precedent_is_not_paying_demand`. Its sibling
   `test_segment_evidence_establishes_demand_and_a_precedent_changes_nothing`
   adds a segment record and requires the answer to be identical with and without
   the precedent, so the guard is proven by both directions.

3. **"When the incumbent already serves the segment profitably, keeping or
   improving the current workflow remains eligible."**
   `test_the_current_workflow_is_eligible_and_ranks_first` requires the baseline to
   be present, eligible, and ranked first among the eligible options — with the
   incumbent's own paid invoices as the demand record, so "already serves the
   segment profitably" is a fact in the fixture rather than an assumption.

**"Compare the current workflow, a credible incumbent adjustment and distinct
partner or entrant options."** `test_a_design_carries_exactly_three_structurally_
different_alternatives` requires one of each kind and requires that they differ in
actor and in transformation, not merely in id.

**"Select transformations such as batching, standardizing or redistributing
work."** `test_the_transformations_are_a_closed_enum` requires all three named
kinds plus `none`, and requires the baseline to be the only `none`.

**"Record the payer, actor, control rights, quality floor, cost or liability
transfer, required demand and decision-flipping assumption for each."**
`test_every_alternative_carries_the_seven_fields_typed` reads each field off the
dataclass and asserts its type, and then asserts the same seven are required in
`alternative.schema.json` — so the field cannot be dropped from either side alone.

Nothing here reads `evaluation/evaluator_only/`. The packet figures come from
`evals/cases/accounting/source_pack.json`; the case file is
`evals/economics/reconstruction_cases.jsonl`.
"""

from __future__ import annotations

import ast
import json
from decimal import Decimal
from typing import Any, Mapping

import jsonschema
import pytest

from axiom.domain.commands import EPISTEMIC
from axiom.reasoning import reconstruct as R
from axiom.simulation import formulas as F
from axiom.simulation import operating_model as M
from repo import ROOT

CASES = ROOT / "evals" / "economics" / "reconstruction_cases.jsonl"
SCHEMA = ROOT / "packages" / "contracts" / "alternative.schema.json"
MODULE_SOURCE = (ROOT / "services" / "api" / "axiom" / "reasoning"
                 / "reconstruct.py")
GENERATOR = ROOT / "packages" / "contracts" / "generate.py"

#: The two cases' figures, as literals. Deliberately not derived from the module:
#: the point of the tests is that the module reaches them from the fixture, so
#: deriving the expectation from the code would assert nothing.
NAIVE_NET = Decimal("36.00")
DISCIPLINED_NET = Decimal("-21.00")
SIGN_OFF_ONLY_NET = Decimal("6.00")
EXCEPTION_ONLY_NET = Decimal("9.00")
OMITTED_TOTAL = Decimal("57.00")


# --------------------------------------------------------------------------
# Harness
# --------------------------------------------------------------------------

def _schema() -> dict[str, Any]:
    return json.loads(SCHEMA.read_text(encoding="utf-8"))


def _validate(payload: Mapping[str, Any]) -> list[str]:
    validator = jsonschema.Draft202012Validator(_schema())
    errors = sorted(validator.iter_errors(dict(payload)), key=lambda e: list(e.path))
    return [f"{list(error.path)}: {error.message}" for error in errors]


def _design() -> R.Design:
    return R.accounting_design()


def _cases() -> list[dict[str, Any]]:
    return R.load_cases(CASES)


def _case(case_id: str) -> dict[str, Any]:
    for case in _cases():
        if case["case_id"] == case_id:
            return case
    raise AssertionError(f"{case_id!r} is not in {CASES.name}")


def _code(source: str) -> str:
    """The module's source with its docstrings removed (M6.2's helper, reused).

    The docstrings discuss what the module does NOT do and name the very words a
    scan for those behaviours looks for, so a scan has to read the code.
    """
    lines = source.splitlines()
    drop: set[int] = set()
    for node in ast.walk(ast.parse(source)):
        if not isinstance(node, (ast.Module, ast.ClassDef, ast.FunctionDef,
                                 ast.AsyncFunctionDef)):
            continue
        body = getattr(node, "body", [])
        if not body:
            continue
        first = body[0]
        if (isinstance(first, ast.Expr) and isinstance(first.value, ast.Constant)
                and isinstance(first.value.value, str)):
            start = first.lineno - 1
            end = getattr(first, "end_lineno", start + 1)
            drop.update(range(start, end))
    return "\n".join(line for number, line in enumerate(lines)
                     if number not in drop)


# --------------------------------------------------------------------------
# VERIFY 1 — sign-off preserved AND exception review charged
# --------------------------------------------------------------------------

def test_sign_off_and_exception_review_overturn_the_proposal() -> None:
    """The before/after: `+36.00` naively, `-21.00` once the two costs are priced.

    The naive case is what an automation proposal assumes: desk entry is gone, a
    `2.00` licence per packet replaces it, exception review costs nothing because
    "the automation handles it", and the regulated sign-off is not a line at all.

        4 x 36.00 revenue                         = 144.00
        licence 4 x 2.00                          =   8.00
        fixed                                     = 100.00
        net                                       =  36.00

    The disciplined case keeps the same desk and licence and adds the two lines:

        sign-off   4 x 10 min = 0.667 h x 45.00   =  30.00
        exceptions 2 x 18 min = 0.600 h x 45.00   =  27.00
        cost                                      = 138.00
        net                                       =  -21.00

    Neither omission alone overturns it, and the test asserts that too: the case
    stands at `+6.00` with only the sign-off charged and `+9.00` with only
    exception review charged. That is the clause's `and`, as arithmetic.
    """
    proposal = R.automation_proposal()

    assert proposal.naive.net == NAIVE_NET, (
        f"the naive case returns {proposal.naive.net}, not {NAIVE_NET}")
    assert proposal.disciplined.net == DISCIPLINED_NET, (
        f"the disciplined case returns {proposal.disciplined.net}, not "
        f"{DISCIPLINED_NET}")
    assert proposal.overturned is True, (
        "the proposal was not overturned: the disciplined case is "
        f"{proposal.disciplined.net} and the naive one {proposal.naive.net}")

    # The two costs the proposal omitted, each measured on its own statement.
    assert proposal.disciplined.sign_off_labour == Decimal("30.00"), (
        "the preserved sign-off is not charged: a right that must be signed is "
        "not labour that can be removed")
    assert proposal.disciplined.exception_labour == Decimal("27.00"), (
        "exception review is not charged: two exceptions at 18 other-staff minutes "
        "each is 36 minutes, which is real labour that moved")
    assert proposal.naive.sign_off_labour == Decimal("0.00")
    assert proposal.naive.exception_labour == Decimal("0.00")
    assert (proposal.disciplined.sign_off_labour
            + proposal.disciplined.exception_labour) == OMITTED_TOTAL, (
        "the two omissions no longer total 57.00; the fixture's figures and the "
        "test's constant have diverged")

    # The clause says "and", so each alone must leave the proposal standing.
    sign_off_only = R.automation_proposal(exception_minutes="0")
    exception_only = R.automation_proposal(sign_off_minutes="0")
    assert sign_off_only.disciplined.net == SIGN_OFF_ONLY_NET, (
        f"charging only the sign-off returns {sign_off_only.disciplined.net}, not "
        f"{SIGN_OFF_ONLY_NET}")
    assert exception_only.disciplined.net == EXCEPTION_ONLY_NET, (
        f"charging only exception review returns {exception_only.disciplined.net}, "
        f"not {EXCEPTION_ONLY_NET}")
    assert sign_off_only.overturned is False
    assert exception_only.overturned is False

    # A control right cannot be recorded as removed, so "the system signs it" is
    # not expressible rather than merely discouraged.
    with pytest.raises(Exception) as removed:
        R.ControlRight("regulated_sign_off", "reviewer", preserved=False)
    assert "cannot be recorded as removed" in str(removed.value)


def test_the_disciplined_case_is_the_same_statement_plus_a_line() -> None:
    """Both cases are M6.2 statements, and the sign-off is a priced line in one.

    This is what stops the comparison being two hand-written nets: the disciplined
    statement's costs are the naive statement's costs plus exactly one charge, and
    that charge names `labor.cost` as the formula that produced it.
    """
    proposal = R.automation_proposal()
    naive, disciplined = proposal.naive.statement, proposal.disciplined.statement

    assert naive.basis is M.AccountingBasis.ACCRUAL
    assert disciplined.basis is M.AccountingBasis.ACCRUAL
    assert naive.revenue == disciplined.revenue
    assert len(disciplined.charges) == len(naive.charges) + 1

    added = [charge for charge in disciplined.charges
             if charge.label not in naive.labels()]
    assert [charge.label for charge in added] == ["sign_off_labour"]
    assert added[0].formula_id == "labor.cost"
    assert added[0].actor.actor_id == "reviewer"

    # The disciplined statement is the naive one with two changes: the sign-off
    # line added, and the exception line charged instead of zero. Nothing else
    # differs, so the comparison is between two statements of one workflow rather
    # than between two hand-written totals.
    naive_lines = {charge.label: charge.amount for charge in naive.charges}
    disciplined_lines = {charge.label: charge.amount for charge in disciplined.charges}
    moved = {label for label in disciplined_lines
             if naive_lines.get(label) != disciplined_lines[label]}
    assert moved == {"sign_off_labour", "rework_labor"}, (
        f"more than the two omissions moved between the cases: {sorted(moved)}")
    assert disciplined.costs == naive.costs.plus(added[0].amount).plus(
        disciplined_lines["rework_labor"])

    # And the difference is exactly the two omissions, not one.
    assert naive.net.amount - disciplined.net.amount == OMITTED_TOTAL


# --------------------------------------------------------------------------
# VERIFY 2 — a named precedent is not paying demand
# --------------------------------------------------------------------------

def test_a_named_precedent_is_not_paying_demand() -> None:
    """The precedent alone: refused, recorded, and never counted.

    This is the exact mistake M4.5's `library_is_not_target_evidence` refuses, one
    level up: Northgate Legal automated its desk and reported a 40% reduction. That
    is evidence about Northgate's segment. It is not evidence that this segment
    will pay, and the refusal says so by name rather than reporting "insufficient
    evidence".
    """
    precedent = R.DemandRecord(
        ref="precedent.northgate-intake", basis="named_precedent",
        statement=("Northgate Legal automated its intake desk in 2024 and reported "
                   "a 40% reduction in desk minutes."),
        quantity=F.Quantity.of("40", "completion"))
    assessment = R.assess_demand([precedent], claimed_status="sourced_report")

    assert assessment.decision == "refused"
    assert assessment.established is False
    assert assessment.accepted == ()
    codes = {item["code"] for item in assessment.refused}
    assert "precedent_is_not_paying_demand" in codes, (
        f"a precedent was not refused by name; the codes were {sorted(codes)}")
    assert "no_segment_evidence" in codes
    assert assessment.ceiling == "unknown", (
        "a precedent raised the demand ceiling: it is evidence about another "
        "setting and cannot establish this segment's willingness to pay")
    assert assessment.precedent_contribution == "none"
    assert assessment.effective_status == "unknown"


def test_segment_evidence_establishes_demand_and_a_precedent_changes_nothing() -> None:
    """The equality: the same answer with the precedent present and stripped."""
    records = list(R.accounting_intake_demand())
    proof = R.precedent_refusal(records, claimed_status="assumption")

    assert proof["agrees"] is True, (
        "adding a named precedent changed the demand answer; it must be a rule that "
        "cannot be counted rather than a fact that happens to be outweighed")
    assert proof["precedent_contribution"] == "none"
    assert (proof["with_precedent"]["ceiling"]
            == proof["without_precedent"]["ceiling"])
    assert (proof["with_precedent"]["established"]
            == proof["without_precedent"]["established"])

    # With a segment record present, demand IS established — so the refusal above
    # is about the precedent, not about the assessor refusing everything.
    assessment = R.assess_demand(records, claimed_status="assumption")
    assert assessment.established is True
    assert assessment.decision == "established"
    # The ceiling is the strongest SEGMENT record's, and the fixture carries the
    # incumbent's collected invoices — a `paid_invoice` supports
    # `verified_observation`, which is what "already serves the segment
    # profitably" means. The survey alone would cap it at `sourced_report`.
    assert assessment.ceiling == "verified_observation"
    survey_only = R.assess_demand(
        [record for record in records if record.basis == "segment_survey"],
        claimed_status="assumption")
    assert survey_only.ceiling == "sourced_report", (
        "a survey of intent is not a paid invoice and cannot reach "
        "verified_observation")
    assert assessment.effective_status == "assumption"


def test_an_assumption_is_not_demand_either() -> None:
    """The second refusal code, so the gate refuses both non-evidence kinds."""
    assumed = R.DemandRecord(
        ref="assumption.they-will-pay", basis="assumed",
        statement="We assume this segment will pay because the problem is painful.")
    assessment = R.assess_demand([assumed], claimed_status="hypothesis")
    assert assessment.established is False
    assert {item["code"] for item in assessment.refused} == {
        "assumption_is_not_demand", "no_segment_evidence"}


# --------------------------------------------------------------------------
# VERIFY 3 — eligibility is not novelty
# --------------------------------------------------------------------------

def test_the_current_workflow_is_eligible_and_ranks_first() -> None:
    """The incumbent serves the segment profitably, so the baseline stays eligible.

    A generator that only emitted the exciting options would have made "do
    nothing" ineligible without ever saying so. Here the baseline is present, it is
    eligible for the same four reasons as everything else, and it ranks first on
    the only ordering this module has — net benefit — because the incumbent's
    margin is the largest of the three.
    """
    design = _design()

    assert len(design.alternatives) == 3
    current = design.current
    assert current.kind == "current_workflow"
    ok, reasons = design.eligibility(current)
    assert ok is True, f"the current workflow is ineligible: {reasons}"
    assert reasons == ()

    assert design.current_rank() == 1, (
        f"the baseline ranked {design.current_rank()} of "
        f"{len(design.eligible_alternatives())}; an incumbent that already earns "
        "must not be relegated to last by construction")

    # Not last, asserted independently of the rank, and the ordering is by net.
    ordered = design.eligible_alternatives()
    assert ordered[0] is current
    assert ordered[-1] is not current
    assert [item.net_benefit.amount for item in ordered] == sorted(
        (item.net_benefit.amount for item in ordered), reverse=True)

    # Its economics are priced lines, not a declared figure: the margin is
    # revenue minus charges, each of which names its formula.
    assert current.economics.revenue.amount == Decimal("648.00")
    assert current.economics.costs.amount == Decimal("597.00")
    assert current.net_benefit.amount == Decimal("51.00")
    for charge in current.economics.charges:
        assert charge.formula_id in F.SUPPORTED_FORMULAS

    # The incumbent's own paid invoices are the demand record that makes
    # "already serves this segment profitably" a fact rather than a premise.
    bases = {record.basis for record in design.demand.accepted}
    assert "paid_invoice" in bases
    assert "segment_survey" in bases


def test_eligibility_reads_no_novelty_signal() -> None:
    """The function's own source, with docstrings removed, names none of them.

    A comment cannot be checked and a docstring can be aspirational; this reads the
    code. `kind`, `transformation` and the word `novel` are absent from `eligible`,
    so a future edit that gated on them would fail here rather than quietly
    preferring the entrant.
    """
    source = MODULE_SOURCE.read_text(encoding="utf-8")
    tree = ast.parse(source)
    function = next(node for node in tree.body
                    if isinstance(node, ast.FunctionDef) and node.name == "eligible")
    body = ast.get_source_segment(source, function) or ""
    code = _code(body)
    for banned in (".kind", ".transformation", "novel", "current_workflow"):
        assert banned not in code, (
            f"eligible() reads {banned!r}; eligibility must not depend on how "
            "unusual an option is")

    # Every reason it can produce is a fact about the case, and the set is closed.
    assert set(R.INELIGIBILITY_REASONS) == {
        "demand_not_established", "quality_floor_unmet",
        "control_right_violated", "capacity_exceeded"}

    # A novel option with unmet facts is ineligible, and an unoriginal one with
    # met facts is eligible — the two directions, on real objects.
    design = _design()
    partner = design.by_kind("partner_or_entrant")
    assert design.eligibility(partner)[0] is True
    unestablished = R.generate(
        case_id="unestablished",
        refusal="no segment evidence",
        demand=R.assess_demand([
            R.DemandRecord(ref="p", basis="named_precedent",
                           statement="A named competitor did this and reported "
                                     "a 40% reduction in desk minutes.")]))
    for alternative in unestablished.alternatives:
        ok, reasons = unestablished.eligibility(alternative)
        assert ok is False
        assert reasons == ("demand_not_established",), (
            "ineligibility must name the fact, not report a bare false")


# --------------------------------------------------------------------------
# The three-way comparison, and the seven fields
# --------------------------------------------------------------------------

def test_a_design_carries_exactly_three_structurally_different_alternatives() -> None:
    """One of each kind, differing in actor and transformation — not just in id."""
    design = _design()
    kinds = sorted(item.kind for item in design.alternatives)
    assert kinds == sorted(R.ALTERNATIVE_KINDS)

    current = design.by_kind("current_workflow")
    incumbent = design.by_kind("incumbent_adjustment")
    partner = design.by_kind("partner_or_entrant")

    # The baseline performs nothing; both others perform something.
    assert current.transformation == "none"
    assert incumbent.transformation != "none"
    assert partner.transformation != "none"

    # The incumbent adjustment is the SAME actor; the partner is a different one.
    assert incumbent.actor == current.actor
    assert partner.actor != current.actor
    assert partner.multi_actor is True
    assert len(set(partner.actors)) >= 2

    # And the two non-baseline options differ from each other in transformation.
    assert incumbent.transformation != partner.transformation

    # A design missing a kind is refused, not quietly produced.
    with pytest.raises(Exception) as missing:
        R.Design(case_id="broken", refusal="x",
                 alternatives=(current, partner), demand=design.demand)
    assert "alternative" in str(missing.value), (
        f"a two-alternative design was accepted, or refused for the wrong reason: "
        f"{missing.value}")

    # And two options of one kind with the baseline present is refused too: three
    # alternatives is not the requirement, one of EACH kind is.
    with pytest.raises(Exception) as duplicated:
        R.Design(case_id="broken", refusal="x",
                 alternatives=(current, partner, partner), demand=design.demand)
    assert "one of each alternative kind" in str(duplicated.value), (
        f"a design with two entrants and no incumbent adjustment was accepted: "
        f"{duplicated.value}")


def test_a_partner_option_must_name_a_different_actor() -> None:
    """An entrant whose actor is the incumbent is an adjustment wearing its name."""
    design = _design()
    partner = design.by_kind("partner_or_entrant")
    with pytest.raises(Exception) as fused:
        R.Alternative(
            alternative_id=partner.alternative_id, label=partner.label,
            kind=partner.kind, transformation=partner.transformation,
            payer=partner.payer, actor=design.current.actor,
            control_rights=partner.control_rights,
            quality_floor=partner.quality_floor,
            cost_or_liability_transfer=partner.cost_or_liability_transfer,
            required_demand=partner.required_demand,
            decision_flipping_assumption=partner.decision_flipping_assumption,
            economics=partner.economics, actors=(design.current.actor,))
    assert "names one actor" in str(fused.value)


def test_every_alternative_carries_the_seven_fields_typed() -> None:
    """The seven fields the ticket names, as fields with types — on all three."""
    design = _design()
    names = ("payer", "actor", "control_rights", "quality_floor",
             "cost_or_liability_transfer", "required_demand",
             "decision_flipping_assumption")
    expected = {
        "payer": str,
        "actor": str,
        "control_rights": tuple,
        "quality_floor": R.QualityFloor,
        "cost_or_liability_transfer": tuple,
        "required_demand": R.RequiredDemand,
        "decision_flipping_assumption": str,
    }
    for alternative in design.alternatives:
        for name in names:
            assert hasattr(alternative, name), (
                f"{alternative.alternative_id} has no {name}")
            value = getattr(alternative, name)
            assert isinstance(value, expected[name]), (
                f"{alternative.alternative_id}.{name} is "
                f"{type(value).__name__}, not {expected[name].__name__}")
        assert alternative.control_rights
        for right in alternative.control_rights:
            assert isinstance(right, R.ControlRight)
        assert len(alternative.decision_flipping_assumption) >= 24

    # And the same seven are required by the contract, so one side cannot drop a
    # field without the other failing.
    schema = _schema()
    required = set(schema["$defs"]["Alternative"]["required"])
    assert set(names) <= required, (
        f"the contract does not require {sorted(set(names) - required)}")
    assert "required_demand" in required
    assert "decision_flipping_assumption" in required


def test_the_transformations_are_a_closed_enum() -> None:
    """All three named kinds, plus `none` for the baseline alone."""
    assert R.TRANSFORMATIONS == ("none", "batching", "standardizing",
                                 "redistributing")
    assert set(R.TRANSFORMATIONS) == (
        {"batching", "standardizing", "redistributing"} | {"none"})

    schema = _schema()
    assert schema["$defs"]["Alternative"]["properties"]["transformation"][
        "enum"] == list(R.TRANSFORMATIONS)

    design = _design()
    used = {item.transformation for item in design.alternatives}
    assert "none" in used
    assert used - {"none"} == {"standardizing", "redistributing"}
    # `batching` is in the enum and not in this design: the fixture describes the
    # work the packet documents, and it does not batch. The enum is still closed.
    with pytest.raises(Exception) as bad:
        R.Alternative(
            alternative_id="alt.bad", label="x", kind="partner_or_entrant",
            transformation="outsourcing", payer="paying-firm", actor="bureau",
            control_rights=design.current.control_rights,
            quality_floor=design.by_kind("partner_or_entrant").quality_floor,
            cost_or_liability_transfer=(),
            required_demand=design.current.required_demand,
            decision_flipping_assumption="the price falls by half",
            economics=design.by_kind("partner_or_entrant").economics,
            actors=("bureau", "reviewer"))
    assert "transformation must be one of" in str(bad.value)


def test_a_cost_that_moves_is_priced_with_its_counter_charge() -> None:
    """The partner's transfer: what the bureau charges for carrying the liability.

    `amount` is the moved cost and `charge` is the counter-charge; a reader sees
    `effective_cost`, which is the sum. The test requires the charge to be nonzero
    on the partner option, because a liability carried for nothing is the
    arithmetic an overturn exists to price.
    """
    design = _design()
    partner = design.by_kind("partner_or_entrant")
    assert len(partner.cost_or_liability_transfer) == 1
    transfer = partner.cost_or_liability_transfer[0]
    assert transfer.direction == "to_partner"
    assert transfer.to_actor == "intake-bureau"
    assert transfer.amount.amount == Decimal("144.00")
    assert transfer.charge.amount == Decimal("36.00"), (
        "the bureau carries the bounce liability for nothing")
    assert transfer.effective_cost().amount == Decimal("180.00")
    assert partner.total_transfer().amount == Decimal("180.00")

    # The incumbent retains its cost, so its counter-charge is legitimately zero —
    # and the payload still reports the effective cost rather than omitting it.
    incumbent = design.by_kind("incumbent_adjustment")
    retained = incumbent.cost_or_liability_transfer[0]
    assert retained.direction == "retained"
    assert retained.charge.amount == Decimal("0.00")
    assert retained.effective_cost().amount == Decimal("120.00")

    # The baseline moves nothing, and says so with an empty list rather than a
    # zero-amount transfer that would read as a movement.
    assert design.current.cost_or_liability_transfer == ()
    assert design.current.total_transfer().amount == Decimal("0.00")

    # A transfer with no liability named is refused: a moved number with nothing
    # behind it is a reclassification.
    with pytest.raises(Exception) as anonymous:
        R.CostTransfer(direction="to_partner", to_actor="bureau", liability="",
                       amount=F.Money.of("10.00", "CAD"),
                       charge=F.Money.of("1.00", "CAD"),
                       provenance=transfer.provenance)
    assert "must name the liability" in str(anonymous.value)


def test_required_demand_is_compared_with_a_capacity_and_not_across_units() -> None:
    """Demand is priced and compared the way `batch_report` compares a batch."""
    design = _design()
    demand = design.current.required_demand

    assert demand.quantity.amount == Decimal("18")
    assert demand.revenue().amount == Decimal("648.00"), (
        "required demand is not priced through period.total")

    capacious = M.Capacity(
        limit=F.Quantity.of("24", "completion"), driver_unit="completion",
        per_driver_unit=Decimal(1), reason="two desks",
        provenance=demand.provenance)
    comparison = demand.compare_with(capacious)
    assert comparison["admitted"] is True
    assert comparison["shortfall"] == "0"

    tight = M.Capacity(
        limit=F.Quantity.of("12", "completion"), driver_unit="completion",
        per_driver_unit=Decimal(1), reason="one desk, part time",
        provenance=demand.provenance)
    comparison = demand.compare_with(tight)
    assert comparison["admitted"] is False
    assert comparison["shortfall"] == "6"

    # A cap in another unit is refused rather than compared: 18 completions
    # against 18 visits is the 60x error one level up.
    wrong_unit = M.Capacity(
        limit=F.Quantity.of("18", "visit"), driver_unit="visit",
        per_driver_unit=Decimal(1), reason="five-visit day",
        provenance=demand.provenance)
    with pytest.raises(Exception) as mismatch:
        demand.compare_with(wrong_unit)
    assert "not comparable" in str(mismatch.value)


# --------------------------------------------------------------------------
# The committed case file, the contract, and the code's own limits
# --------------------------------------------------------------------------

def test_every_committed_case_reproduces_its_expectation() -> None:
    """The JSONL is the artifact: each case and each expectation is replayed."""
    cases = _cases()
    assert {case["case_id"] for case in cases} >= {
        "acct.intake.base", "acct.intake.sign-off-dropped",
        "acct.intake.exception-dropped", "acct.intake.precedent-only",
        "acct.intake.capacity-12"}

    for case in cases:
        proposal = R.automation_proposal(
            **{name: str(value)
               for name, value in (case.get("proposal") or {}).items()})
        design = R.accounting_design(case)
        expected = case["expect"]
        assert proposal.overturned is expected["overturned"], (
            f"{case['case_id']}: overturned is {proposal.overturned}, not "
            f"{expected['overturned']}")
        assert design.current_rank() == expected["current_rank"], (
            f"{case['case_id']}: the baseline ranked {design.current_rank()}")
        assert design.demand.established is expected["demand_established"], (
            f"{case['case_id']}: demand established is "
            f"{design.demand.established}")


def test_a_capacity_that_binds_is_reported_not_dropped() -> None:
    """Ineligibility is a finding, so the alternatives stay in the payload."""
    design = R.accounting_design(_case("acct.intake.capacity-12"))
    assert design.capacity is not None
    assert design.capacity.driver_cap() == Decimal("12")

    payload = design.as_json()
    assert len(payload["alternatives"]) == 3
    for row in payload["alternatives"]:
        assert row["eligible"] is False
        assert "capacity_exceeded" in row["ineligible_because"]
    # The economics are still stated: a volume constraint is not a pricing failure.
    assert design.current.net_benefit.amount == Decimal("51.00")


def test_every_design_and_proposal_validates_against_the_contract() -> None:
    """Real payloads against the schema, not against the code that produced them."""
    design = _design()
    assert _validate(design.as_json()) == []
    assert _validate(R.automation_proposal().as_json()) == []

    for case in _cases():
        assert _validate(R.accounting_design(case).as_json()) == [], (
            f"{case['case_id']} produced a payload the contract refuses")


def test_the_schema_rejects_the_payloads_this_ticket_forbids() -> None:
    """Each failure mode is unrepresentable in the contract, not merely unused."""
    payload = _design().as_json()
    assert _validate(payload) == []

    # Two alternatives: the baseline dropped.
    assert _validate({**payload,
                      "alternatives": payload["alternatives"][:2]}), (
        "a design with two alternatives validated")

    # Four alternatives: a second entrant, so the baseline competes against two.
    extra = dict(payload["alternatives"][1])
    extra["alternative_id"] = "alt.extra"
    assert _validate({**payload,
                      "alternatives": payload["alternatives"] + [extra]})

    # The baseline performing a transformation.
    broken = [dict(row) for row in payload["alternatives"]]
    for row in broken:
        if row["kind"] == "current_workflow":
            row["transformation"] = "standardizing"
    assert _validate({**payload, "alternatives": broken})

    # A partner option naming one actor.
    for row in broken:
        if row["kind"] == "partner_or_entrant":
            row["actors"] = [row["actor"]]
    assert _validate({**payload, "alternatives": broken})

    # A regulated sign-off recorded as removed.
    broken = [dict(row) for row in payload["alternatives"]]
    broken[0] = {**broken[0], "control_rights": [
        {**broken[0]["control_rights"][0], "preserved": False}]}
    assert _validate({**payload, "alternatives": broken}), (
        "an alternative that removed the regulated sign-off validated")

    # A precedent admitted as paying demand.
    precedent = {"ref": "precedent.x", "basis": "named_precedent",
                 "statement": "A named competitor did this.",
                 "admissible": True}
    assert _validate({**payload, "demand": {**payload["demand"],
                                            "accepted": [precedent]}}), (
        "a named precedent validated as admissible demand")

    # A precedent raising the demand ceiling.
    assert _validate({**payload, "demand": {**payload["demand"],
                                            "ceiling": "verified_observation",
                                            "precedent_contribution": "some"}})

    # A money field as a JSON number.
    assert _validate({**payload, "current_workflow_rank": 1,
                      "alternatives": [{**payload["alternatives"][0],
                                        "net_benefit": 51.0}]
                      + payload["alternatives"][1:]})


def test_the_precedent_refusal_codes_are_the_contracts_enum() -> None:
    """One vocabulary, compared from the module — as M4.5's codes are."""
    schema = _schema()
    assert schema["$defs"]["DemandRefusal"]["properties"]["code"][
        "enum"] == list(R.REFUSAL_CODES)
    assert schema["$defs"]["Alternative"]["properties"]["kind"][
        "enum"] == list(R.ALTERNATIVE_KINDS)
    assert schema["$defs"]["Alternative"]["properties"]["transformation"][
        "enum"] == list(R.TRANSFORMATIONS)
    assert schema["$defs"]["Alternative"]["properties"]["ineligible_because"][
        "items"]["enum"] == list(R.INELIGIBILITY_REASONS)
    assert schema["$defs"]["ControlRight"]["properties"]["right"][
        "enum"] == list(R.CONTROL_RIGHTS)
    assert schema["$defs"]["QualityFloor"]["properties"]["basis"][
        "enum"] == list(R.QUALITY_FLOORS)
    assert schema["$defs"]["CostTransfer"]["properties"]["direction"][
        "enum"] == list(R.TRANSFER_DIRECTIONS)
    assert schema["$defs"]["DemandRecord"]["properties"]["basis"][
        "enum"] == list(R.DEMAND_EVIDENCE_KINDS)
    assert schema["$defs"]["DemandAssessment"]["properties"]["decision"][
        "enum"] == list(R.DEMAND_DECISIONS)


def test_epistemic_is_the_repositorys_own_tuple_not_a_redefinition() -> None:
    """`EPISTEMIC` is imported from `domain/commands.py`, and is that object."""
    assert R.EPISTEMIC is EPISTEMIC, (
        "the module defined its own epistemic order; two vocabularies is how "
        "they start to disagree")
    assert R.EPISTEMIC == ("verified_observation", "sourced_report", "inference",
                           "assumption", "hypothesis", "unknown")
    schema = _schema()
    statuses = schema["$defs"]["DemandAssessment"]["properties"][
        "claimed_status"]["enum"]
    assert statuses == list(EPISTEMIC)


def test_the_contract_check_is_wired_into_the_generator() -> None:
    """The artifact is part of the frozen contract, not left beside it."""
    source = GENERATOR.read_text(encoding="utf-8")
    assert "alternative.schema.json" in source
    assert "check_alternative_schema()" in source
    assert "reconstruct.ALTERNATIVE_KINDS" in source
    assert "reconstruct.TRANSFORMATIONS" in source
    assert "reconstruct.CONTROL_RIGHTS" in source
    assert "reconstruct.DEMAND_DECISIONS" in source

    import sys  # noqa: PLC0415

    contracts = str(ROOT / "packages" / "contracts")
    if contracts not in sys.path:
        sys.path.insert(0, contracts)
    import generate  # noqa: PLC0415 — the generator is the artifact's own check

    assert generate.check_alternative_schema() == []


def test_every_line_names_a_registered_formula() -> None:
    """No alternative prices a figure itself: each charge names its formula."""
    design = _design()
    for alternative in design.alternatives:
        for charge in alternative.economics.charges:
            assert charge.formula_id in F.SUPPORTED_FORMULAS, (
                f"{alternative.alternative_id}.{charge.label} was priced by "
                f"{charge.formula_id!r}")
        assert alternative.economics.net.amount == (
            alternative.economics.revenue.amount
            - alternative.economics.costs.amount)


def test_the_module_writes_nothing() -> None:
    """Analysis, not storage: no table, no migration, no write path."""
    code = _code(MODULE_SOURCE.read_text(encoding="utf-8"))
    assert "commit_command" not in code
    assert "import psycopg" not in code
    assert "from ..storage" not in code and "from axiom.storage" not in code
    for banned in ("def write", "INSERT INTO", "cursor.execute"):
        assert banned not in code, banned

    imported: set[str] = set()
    for line in code.splitlines():
        if line.startswith("from __future__") or line.startswith("import __future__"):
            imported.add("__future__")
            continue
        if line.startswith("from ."):
            imported.add(".")
            continue
        if line.startswith("import ") or line.startswith("from "):
            parts = line.split()
            if len(parts) >= 2:
                imported.add(parts[1].split(".")[0])
    assert imported <= {"__future__", ".", "argparse", "json", "sys",
                        "dataclasses", "decimal", "pathlib", "typing"}, (
        f"unexpected import(s): {sorted(imported - {'__future__', '.', 'argparse', 'json', 'sys', 'dataclasses', 'decimal', 'pathlib', 'typing'})}")


def test_a_binary_float_is_refused_in_the_case_file() -> None:
    """Money never passes through a float, in the fixtures either."""
    tmp = CASES.parent / "_tmp_reconstruction_float.jsonl"
    tmp.write_text('{"case_id": "x", "capacity": {"limit": 12.0}}\n',
                   encoding="utf-8")
    try:
        with pytest.raises(Exception) as refused:
            R.load_cases(tmp)
        assert "float" in str(refused.value).lower()
    finally:
        tmp.unlink(missing_ok=True)


# --------------------------------------------------------------------------
# §Reversions — the real failure messages from runs with each guard removed
# --------------------------------------------------------------------------
#
# Each mechanism below was edited out of `reconstruct.py`, the named test re-run,
# and the message is the real failure from that run — not a paraphrase. Every
# mutation was reverted immediately and the file's digest compared afterwards
# (`sha256sum` identical before and after all six).
#
# | mechanism removed | test that must fail | the failure it produced |
# | --- | --- | --- |
# | `_with_sign_off` builds the statement without the sign-off charge (`charges = statement.charges`) | `test_sign_off_and_exception_review_overturn_the_proposal` | `AssertionError: the disciplined case returns 9.00, not -21.00` / `assert Decimal('9.00') == Decimal('-21.00')` |
# | the exception minutes are priced at zero (`exception_minutes="0"` in the disciplined scenario) | `test_sign_off_and_exception_review_overturn_the_proposal` | `AssertionError: the disciplined case returns 6.00, not -21.00` / `assert Decimal('6.00') == Decimal('-21.00')` |
# | `assess_demand` admits a `named_precedent` (the clause-2 guard removed) | `test_a_named_precedent_is_not_paying_demand` | `AssertionError: assert 'scoped_question' == 'refused'` — the precedent became segment evidence, so the decision softened from a refusal to a question |
# | `eligible()` gates on novelty (`if alternative.kind == "current_workflow": return False, ...`) | `test_the_current_workflow_is_eligible_and_ranks_first` | `AssertionError: the current workflow is ineligible: ('quality_floor_unmet',)` |
# | `rank()` sorts the current workflow last (`(item.kind == "current_workflow", ...)`) | `test_the_current_workflow_is_eligible_and_ranks_first` | `AssertionError: the baseline ranked 3 of 3; an incumbent that already earns must not be relegated to last by construction` / `assert 3 == 1` |
# | `Design.__post_init__` stops requiring one of each kind (`_require(bool(kinds), ...)` in place of the two checks) | `test_a_design_carries_exactly_three_structurally_different_alternatives` | `Failed: DID NOT RAISE <class 'Exception'>` — a design with two entrants and no incumbent adjustment was accepted |
#
# The first two rows are the ones worth reading twice. They are the same clause
# taken apart: removing the sign-off charge returns `+9.00` and removing the
# exception charge returns `+6.00`, so neither omission alone overturns the
# proposal and the test's `-21.00` requires BOTH. That is the ticket's "and"
# proven as arithmetic rather than asserted as a reading, and each of the two
# numbers appears in the test as an assertion of its own.
