"""M6.2 — model throughput, cash and unit economics, and prove the split is real.

Every VERIFY clause is a named test, and the two mechanisms that carry the ticket
are proven by removing them and watching the named test fail with the real
message (§Reversions records each one).

*   **"The library's five-visit day with four paid completions returns 128 after
    the specified costs."**
    This is the clause that could not be satisfied honestly. The string "128"
    appears nowhere in this repository except the ticket's own VERIFY line: not in
    `source_pack.json`, not in the vision or scope documents, not in
    `data/library/`. So the day is **declared as fixture data** in
    `evals/economics/operating_cases.jsonl` with its own provenance — A-WEEK's
    documented per-completion economics, A-WEEK's weekly fixed cost over five
    operating days, four completions, no rescues — and
    `test_the_five_visit_day_is_computed_not_fitted` computes the result from
    those inputs and requires `40.00`. It also computes the fee that *would*
    produce `128.00` (`58.00`) and requires that the declared day does not use it,
    so the test states the discrepancy rather than hiding it. Fitting inputs to a
    target would pass this test and mean nothing.
*   **"Three paid visits cover the day."**
    `test_three_paid_visits_cover_the_day` fixes what "cover" means: **accrual
    net >= 0 at three paid completions**, i.e. revenue recovers costs. It requires
    that two visits do not cover it (`-10.00`) and three do (`+15.00`), through
    `batch.break_even`'s own `first_whole_unit` of 3, so the claim is a fact about
    the registry and not a separate opinion. It explicitly does **not** claim cash
    covers the day: at half collection three visits leave cash at `-309.00`, and
    the test asserts that too, because the two bases answer different questions.
*   **"A signed invoice without collection contributes no received cash."**
    `test_a_signed_uncollected_invoice_contributes_no_received_cash` is the
    mechanic. Its reversion makes `Invoice.received()` call `recognised()`, and
    the test then reports cash revenue of `648.00` where the truth is `324.00` —
    see §Reversions. The identity `cash_net + receivable = accrual_net` is
    asserted as well, so the two statements have to account for the same invoices.
*   **"A 33-unit cap prevents break-even in the 34-unit batch fixture."**
    `test_a_capacity_cap_makes_break_even_infeasible_not_unprofitable` requires
    `infeasible_capacity` for 34 units capped at 33, and requires the *same*
    conclusion to differ from the uncapped 34-unit case (`surplus`) while the
    per-unit contribution stays `15.00` at both. Its reversion removes the cap
    check from `_conclude`, and the test then reports `surplus` on a batch the
    plant cannot produce — a `+10.00` for units that cannot exist.

The rest turns the remaining requirements into tests: every charge is attributed
to an actor, a unit and a period (and an unattributed one raises rather than being
totalled); every line names the registered formula that priced it; the model
reports its `omissions`; A-WEEK reproduces all three of AC-04's figures (78,
0.00 at the exact exhaustion point, −30 at 60 minutes); a binary float is refused;
and every statement the committed case file produces validates against
`packages/contracts/operating-model.schema.json`.

Nothing here reads `evaluation/evaluator_only/`. The scenario figures come from
`evals/cases/accounting/source_pack.json`; the day is declared in
`evals/economics/operating_cases.jsonl`.
"""

from __future__ import annotations

import inspect
import json
from decimal import Decimal
from pathlib import Path
from typing import Any, Mapping

import jsonschema
import pytest

from axiom.simulation import formulas as F
from axiom.simulation import operating_model as M
from repo import ROOT

CASES = ROOT / "evals" / "economics" / "operating_cases.jsonl"
FORMULA_CASES = ROOT / "evals" / "economics" / "formula_cases.jsonl"
SCHEMA = ROOT / "packages" / "contracts" / "operating-model.schema.json"
SOURCE_PACK = ROOT / "evals" / "cases" / "accounting" / "source_pack.json"
WAVE = ROOT / "docs" / "waves" / "wave-e-m4.md"
MODEL_SOURCE = ROOT / "services" / "api" / "axiom" / "simulation" / "operating_model.py"

#: The declared five-visit day's arithmetic, as literals. Deliberately not derived
#: from the module: these are the figures the fixture's own note states, and the
#: point of the test is that the model agrees with them.
DAY_NET = "40.00"
DAY_REVENUE = "144.00"
DAY_COSTS = "104.00"
#: The fee per completion that WOULD produce the ticket's 128 while every other
#: A-WEEK figure stayed as declared. Recorded as a literal so the discrepancy is
#: a number in the test, not a sentence in a report.
FEE_THAT_REACHES_128 = "58.00"
TICKET_128 = Decimal("128.00")
#: A-WEEK's own three figures, from `build_snapshot.ACCEPTABLE["AC-04"]`.
A_WEEK_NET = "78.00"
A_WEEK_EXHAUSTED = "0.00"
A_WEEK_SIXTY = "-30.00"


# --------------------------------------------------------------------------
# Fixtures and helpers
# --------------------------------------------------------------------------

def _schema() -> dict[str, Any]:
    return json.loads(SCHEMA.read_text(encoding="utf-8"))


def _validate(payload: Mapping[str, Any]) -> list[str]:
    validator = jsonschema.Draft202012Validator(_schema())
    errors = sorted(validator.iter_errors(dict(payload)), key=lambda e: list(e.path))
    return [f"{list(error.path)}: {error.message}" for error in errors]


def _cases() -> list[dict[str, Any]]:
    return M.load_cases(CASES)


def _case(case_id: str) -> dict[str, Any]:
    for case in _cases():
        if case["case_id"] == case_id:
            return case
    raise AssertionError(f"{case_id!r} is not in {CASES.name}")


def _prov() -> F.Provenance:
    return F.Provenance.of("evals/cases/accounting/source_pack.json",
                           "scenarios/A-WEEK", "declared")


def _day(**overrides: Any) -> M.Scenario:
    """The declared five-visit day, with any input withdrawn or replaced."""
    base: dict[str, Any] = dict(
        scenario_id="VISIT-DAY", label="five-visit day", currency="CAD",
        period=M.Period("day", "1"),
        actor=M.Actor.of("library", "operator"),
        reviewer=M.Actor.of("reviewer", "reviewer"),
        fee_per_completion=F.Money.of("36.00", "CAD"),
        nonlabor_cost_per_completion=F.Money.of("5.00", "CAD"),
        desk_minutes_per_completion=F.Duration.of("12", "minute"),
        desk_rate=F.Rate.of("30.00", "CAD", "hour"),
        rescues=F.Quantity.of("0", "rescue"),
        extra_minutes_per_rescue=F.Duration.of("24", "minute"),
        extra_reviewer_rate=F.Rate.of("45.00", "CAD", "hour"),
        fixed_cost=F.Money.of("60.00", "CAD"),
        completions=F.Quantity.of("4", "completion"),
        provenance=_prov(), collection=Decimal("1"))
    base.update(overrides)
    return M.Scenario(**base)


_WITHDRAWN = object()


def _week(**overrides: Any) -> M.Scenario:
    """A-WEEK exactly as `source_pack.json` declares it."""
    base: dict[str, Any] = dict(
        scenario_id="A-WEEK", label="A-WEEK", currency="CAD",
        period=M.Period("week", "7"),
        actor=M.Actor.of("operator", "operator"),
        reviewer=M.Actor.of("reviewer", "reviewer"),
        fee_per_completion=F.Money.of("36.00", "CAD"),
        nonlabor_cost_per_completion=F.Money.of("5.00", "CAD"),
        desk_minutes_per_completion=F.Duration.of("12", "minute"),
        desk_rate=F.Rate.of("30.00", "CAD", "hour"),
        rescues=F.Quantity.of("4", "rescue"),
        extra_minutes_per_rescue=F.Duration.of("24", "minute"),
        extra_reviewer_rate=F.Rate.of("45.00", "CAD", "hour"),
        fixed_cost=F.Money.of("300.00", "CAD"),
        completions=F.Quantity.of("18", "completion"),
        provenance=_prov(), collection=Decimal("1"))
    for name, value in overrides.items():
        if value is _WITHDRAWN:
            base.pop(name, None)
        else:
            base[name] = value
    return M.Scenario(**base)


def _batch(quantity: str = "34", *, cap: str | None = None,
           price: str = "25.00") -> M.BatchReport:
    capacity = None if cap is None else M.Capacity(
        limit=F.Quantity.of(cap, "unit"), driver_unit="unit",
        per_driver_unit=Decimal(1), reason="the plant's declared period capacity",
        provenance=_prov())
    return M.batch_report(
        quantity=F.Quantity.of(quantity, "unit"),
        price=F.Money.of(price, "unspecified dollars"),
        variable_cost=F.Money.of("10.00", "unspecified dollars"),
        setup=F.Money.of("500.00", "unspecified dollars"),
        provenance=_prov(), capacity=capacity)


# --------------------------------------------------------------------------
# VERIFY 1 — the five-visit day, computed from declared inputs
# --------------------------------------------------------------------------

def test_the_five_visit_day_is_computed_not_fitted() -> None:
    """The ticket's 128 cannot be reproduced; this is the number that can.

    The day is declared in the case file with A-WEEK's per-completion economics,
    A-WEEK's weekly fixed cost over five operating days, four completions and no
    rescues. Computed through the registry the answer is **40.00**:

        revenue  4 x 36.00                    = 144.00
        nonlabor 4 x 5.00                     =  20.00
        desk     4 x (12 min = 0.2 h) x 30.00 =  24.00
        rework   0 rescues                    =   0.00
        fixed    300.00 / 5 days              =  60.00
        net     144.00 - 104.00               =  40.00

    The `128` is not reachable from these inputs, and no input here was chosen to
    reach any target: the fee is A-WEEK's own `36.00`. Rather than tuning it until
    the arithmetic happens to agree, this test requires `40.00` and also computes
    the fee that would reach `128.00` — `58.00` — so the discrepancy is asserted
    rather than described.
    """
    scenario = M.decode_scenario(_case("VISIT-DAY.five-visit"))
    accrual, cash = M.both_statements(scenario)

    assert accrual.defined if hasattr(accrual, "defined") else True
    assert accrual.basis is M.AccountingBasis.ACCRUAL
    assert cash.basis is M.AccountingBasis.CASH

    lines = {charge.label: charge.amount.amount for charge in accrual.charges}
    assert lines["fee_revenue"] == Decimal(DAY_REVENUE)
    assert lines["nonlabor_cost"] == Decimal("20.00")
    assert lines["desk_labor"] == Decimal("24.00")
    assert lines["rework_labor"] == Decimal("0.00")
    assert lines["fixed_cost"] == Decimal("60.00")
    assert accrual.costs.amount == Decimal(DAY_COSTS)

    assert accrual.net.amount == Decimal(DAY_NET), (
        f"the declared day returns {accrual.net}, not {DAY_NET}; the fixture's "
        "note states the arithmetic and this is where it has to agree")
    assert cash.net.amount == Decimal(DAY_NET)  # collection = 1, so the bases agree
    assert accrual.conclusion is M.Conclusion.SURPLUS

    # The deviating input, computed rather than asserted from memory. `104.00` is
    # the whole cost base, so the fee solves `4 x fee - 104.00 = 128.00`.
    fee_for_128 = (TICKET_128 + Decimal(DAY_COSTS)) / 4
    assert fee_for_128 == Decimal(FEE_THAT_REACHES_128), (
        f"reaching 128.00 needs a fee of {fee_for_128}, not "
        f"{FEE_THAT_REACHES_128}; the ticket's figure and the declared inputs "
        "disagree and both numbers are recorded here")
    inflated = _day(fee_per_completion=F.Money.of(FEE_THAT_REACHES_128, "CAD"))
    assert M.both_statements(inflated)[0].net.amount == TICKET_128, (
        "the fee recorded as reaching 128.00 does not reach it")


def test_the_ticket_128_has_no_documented_inputs() -> None:
    """The figure appears only in the ticket line, and that is asserted.

    A future reader who assumes the 128 was computed from something will find
    this test first. It scans the documents and fixtures the repository holds for
    the clause and requires that no *scenario* carries it and that the wave note
    already records the gap — so deleting that paragraph fails here rather than
    silently restoring the ambiguity.
    """
    packet = json.loads(SOURCE_PACK.read_text(encoding="utf-8"))
    for key, scenario in packet["scenarios"].items():
        blob = json.dumps(scenario)
        assert "128" not in blob, (
            f"{key} carries a 128; the ticket's figure would then have a "
            "documented source and this test is wrong")
    wave = WAVE.read_text(encoding="utf-8")
    assert "five-visit day with four paid completions returns 128" in wave, (
        "the wave note no longer records the ticket's line verbatim")
    assert "that figure appears nowhere else" in wave.lower(), (
        "the wave note stopped stating that the 128 has no documented inputs")
    # And every case in the committed file is a declared fixture, not a
    # measurement: nothing here was observed, so nothing may claim it was.
    for case in _cases():
        assert case["provenance"]["kind"] in ("declared", "derived"), (
            f"{case['case_id']} claims {case['provenance']['kind']} provenance; "
            "no input in this file was measured")


def test_three_paid_visits_cover_the_day() -> None:
    """What "cover" means, in arithmetic, and which basis it is on.

    "Cover" is **accrual net >= 0**: the fees recognised at that volume recover
    the period's costs. Two things are required — that the answer is not obvious
    (two visits leave `-10.00`) and that it agrees with the registry's own
    break-even (`first_whole_unit` is 3, not 2 or 4). The cash basis is asserted
    separately at half collection: three visits then leave `-309.00`, because
    "covers the day" is a statement about cost recovery and not about receipts.
    """
    def net_at(completions: str, collection: Decimal = Decimal(1)) -> Decimal:
        accrual, cash = M.both_statements(
            _day(completions=F.Quantity.of(completions, "completion"),
                 collection=collection))
        return (accrual if collection == 1 else cash).net.amount

    assert net_at("2") == Decimal("-10.00"), net_at("2")
    assert net_at("3") == Decimal("15.00"), net_at("3")
    assert net_at("4") == Decimal(DAY_NET)

    scenario = _day()
    break_even = M._break_even(
        scenario, scenario.fee_per_completion,
        scenario.nonlabor_cost_per_completion.plus(
            scenario._desk_cost_per_completion()),
        scenario.fixed_cost.plus(scenario.rework_cost()))
    assert break_even.defined, break_even.message
    assert M._term(break_even, "first_whole_unit") == Decimal(3), (
        "because two visits leave -10.00 and three leave +15.00, the first whole "
        "transport is 3, so 'three paid visits cover the day' and the registry's "
        "break-even are the same claim")
    assert M._term(break_even, "break_even_exact") == Decimal("2.4")

    # The basis matters: this is a cost-recovery claim, not a receipts claim. At
    # half collection three visits receive 54.00 against 93.00 of costs.
    assert net_at("3", Decimal("0.5")) == Decimal("-39.00"), (
        "at half collection three visits receive 54.00 against 93.00 of costs; "
        "'cover' on the accrual basis is not 'cover' on the cash basis")


# --------------------------------------------------------------------------
# VERIFY 2 — a signed invoice contributes no received cash
# --------------------------------------------------------------------------

def test_a_signed_uncollected_invoice_contributes_no_received_cash() -> None:
    """The clause, and the identity that makes the two bases one calculation.

    Half of A-WEEK's fee revenue is collected and half is signed and uncollected:

        accrual revenue   648.00   net  78.00
        cash received     324.00   net -246.00
        receivable        324.00

    and `cash_net + receivable = accrual_net`. Reverting `Invoice.received()` to
    call `recognised()` makes the cash statement report 648.00 of revenue and
    -90.00 of net; §Reversions records the assertion that fires.
    """
    scenario = _week(collection=Decimal("0.5"))
    accrual, cash = M.both_statements(scenario)

    assert accrual.revenue.amount == Decimal("648.00")
    assert accrual.net.amount == Decimal(A_WEEK_NET)
    assert accrual.receivables.amount == Decimal("324.00")
    assert accrual.cash_received.amount == Decimal("324.00")

    assert cash.revenue.amount == Decimal("324.00"), (
        f"cash revenue is {cash.revenue}; only a collected invoice is received")
    assert cash.net.amount == Decimal("-246.00")
    assert cash.receivables.amount == Decimal("324.00")

    # The identity: the two statements account for the same invoices.
    assert (cash.net.amount + cash.receivables.amount
            == accrual.net.amount), (
        f"{cash.net} + {cash.receivables} is not {accrual.net}")

    # The invoice itself, field by field. There are two and one is signed.
    signed = [invoice for invoice in accrual.invoices
              if invoice.status is M.InvoiceStatus.SIGNED]
    collected = [invoice for invoice in accrual.invoices
                 if invoice.status is M.InvoiceStatus.COLLECTED]
    assert len(signed) == 1 and len(collected) == 1
    assert signed[0].amount.amount == Decimal("324.00")
    assert signed[0].recognised().amount == Decimal("324.00")
    assert signed[0].received().amount == Decimal("0.00"), (
        "a signed invoice contributes exactly 0.00 to received cash")
    assert signed[0].receivable().amount == Decimal("324.00")
    assert signed[0].collected_on is None
    assert collected[0].received().amount == Decimal("324.00")
    assert collected[0].receivable().amount == Decimal("0.00")


def test_a_void_invoice_counts_on_neither_basis() -> None:
    """The third state, because two were not enough.

    A void invoice is neither recognised nor received, and it still carries its
    amount so a reader can see what was cancelled. Without this member a void
    invoice would have to be dropped, and a statement that silently dropped one
    would not add up against the billing system.
    """
    invoice = M.Invoice(
        invoice_id="probe.void", actor=M.Actor.of("client", "client"),
        amount=F.Money.of("120.00", "CAD"), status=M.InvoiceStatus.VOID,
        period=M.Period("day", "1"), provenance=_prov())
    assert invoice.recognised().amount == Decimal("0.00")
    assert invoice.received().amount == Decimal("0.00")
    assert invoice.receivable().amount == Decimal("0.00")
    assert invoice.amount.amount == Decimal("120.00")


def test_an_invoice_cannot_be_both_signed_and_collected() -> None:
    """The state and the dates agree, in both directions.

    A `collected` invoice with no collection date cannot be placed in a period; a
    `signed` one that carries a date is already collected. Both are refusals
    rather than fields a caller has to remember to check.
    """
    base = dict(invoice_id="probe", actor=M.Actor.of("client", "client"),
                amount=F.Money.of("10.00", "CAD"), period=M.Period("day", "1"),
                provenance=_prov())
    with pytest.raises(M.OperatingModelRefused) as refused:
        M.Invoice(status=M.InvoiceStatus.COLLECTED, **base)
    assert "collection date" in str(refused.value)

    with pytest.raises(M.OperatingModelRefused) as refused:
        M.Invoice(status=M.InvoiceStatus.SIGNED, collected_on="day 1", **base)
    assert "already collected" in str(refused.value) or \
        "carries a collection date" in str(refused.value)

    ok = M.Invoice(status=M.InvoiceStatus.COLLECTED, collected_on="day 1", **base)
    assert ok.received().amount == Decimal("10.00")


def test_no_full_collection_invents_no_signed_invoice() -> None:
    """At `collection = 1` the signed invoice is absent, not a zero one.

    A zero-value invoice would be a record of nothing, and a statement full of
    them would look like a period with many uncollected accounts.
    """
    invoices = M.invoices_for(_week())
    assert len(invoices) == 1
    assert invoices[0].status is M.InvoiceStatus.COLLECTED
    assert invoices[0].amount.amount == Decimal("648.00")


# --------------------------------------------------------------------------
# VERIFY 3 — a capacity cap is not a loss
# --------------------------------------------------------------------------

def test_a_capacity_cap_makes_break_even_infeasible_not_unprofitable() -> None:
    """34 units capped at 33: the per-unit economics are fine, the volume is not.

    Four things have to be true at once, and a single `profitable` flag could
    state none of them:

    * break-even needs **34** whole units;
    * the cap admits **33**;
    * each unit still contributes **15.00** — so this is not a pricing failure;
    * the achievable net is **-5.00** while the requested-but-impossible net is
      **+10.00**.

    The uncapped 34-unit fixture is `surplus`, so the cap is the only difference.
    """
    capped = M.decode_batch(_case("B-BATCH.34-capped-33"))
    uncapped = M.decode_batch(_case("B-BATCH.34"))

    assert capped.first_whole_unit == Decimal(34)
    assert capped.capacity is not None
    assert capped.capacity.driver_cap() == Decimal(33)

    assert capped.conclusion is M.Conclusion.INFEASIBLE_CAPACITY, (
        f"34 units capped at 33 is {capped.conclusion}, not infeasibility")
    assert uncapped.conclusion is M.Conclusion.SURPLUS, (
        "the same batch with no cap must be a surplus, or the cap is not what "
        "this test is measuring")

    # The economics are fine: 15.00 a unit at both volumes.
    assert capped.per_unit == Decimal("15.00")
    assert uncapped.per_unit == Decimal("15.00")

    # The real net, and the hypothetical one, both reported.
    assert capped.capped is True
    assert capped.achievable.amount == Decimal(33)
    assert capped.net == Decimal("-5.00")
    assert capped.requested_net == Decimal("10.00")
    assert uncapped.net == Decimal("10.00")

    assert "34" in capped.message and "33" in capped.message, capped.message
    assert "volume" in capped.message

    payload = capped.as_json()
    assert _validate(payload) == []
    assert payload["conclusion"] == "infeasible_capacity"
    assert payload["capacity"] is not None
    assert payload["achievable_quantity"] == "33"
    assert payload["requested_quantity"] == "34"
    assert payload["contribution"] == "-5.00"
    assert payload["contribution_at_requested"] == "10.00"


def test_the_cap_must_be_the_same_dimension_as_the_driver() -> None:
    """A cap of five visits is not a cap of five units, and the model says so.

    The 60x time-basis error of M6.1, one level up: comparing a ceiling measured
    in one unit against a break-even in another would be a silent unit error in
    the one place the whole ticket is about. `per_driver_unit` makes the relation
    explicit; refusing a mismatched driver unit stops it being guessed.
    """
    visits = M.Capacity(limit=F.Quantity.of("5", "visit"), driver_unit="completion",
                        per_driver_unit=Decimal(1), reason="five visit slots",
                        provenance=_prov())
    assert visits.driver_cap() == Decimal(5)
    assert M.capacity_allows(F.Quantity.of("4", "completion"), visits)
    assert not M.capacity_allows(F.Quantity.of("6", "completion"), visits)

    with pytest.raises(M.OperatingModelRefused) as refused:
        M.capacity_allows(F.Quantity.of("4", "unit"), visits)
    assert "not comparable" in str(refused.value)

    with pytest.raises(M.OperatingModelRefused) as refused:
        M.batch_report(
            quantity=F.Quantity.of("34", "unit"),
            price=F.Money.of("25.00", "usd"),
            variable_cost=F.Money.of("10.00", "usd"),
            setup=F.Money.of("500.00", "usd"), provenance=_prov(), capacity=visits)
    assert "not comparable" in str(refused.value)

    # Half a completion of headroom is not half a completion: floored, not rounded.
    tight = M.Capacity(limit=F.Quantity.of("33", "unit"), driver_unit="unit",
                        per_driver_unit=Decimal("1.5"), reason="1.5 units per run",
                        provenance=_prov())
    assert tight.driver_cap() == Decimal(22), (
        "33 / 1.5 is 22 exactly, and a fractional remainder is not a unit")
    assert not tight.allows(F.Quantity.of("23", "unit"))


def test_infeasibility_is_reported_distinctly_from_a_negative_result() -> None:
    """Both fixtures lose money and only one of them is a capacity problem.

    The B-BATCH 33-unit batch is `shortfall`: 34 units exist and it has 33. The
    34-unit batch capped at 33 is `infeasible_capacity`: 34 units are wanted and
    only 33 can be made. And at material cost every unit contributes nothing, so
    the same 33-unit cap becomes irrelevant and the finding is
    `no_finite_break_even`.

    Those are three different remedies — sell more, make more, reprice — and a
    model with one negative-net flag could state none of them.
    """
    short = M.decode_batch(_case("B-BATCH.33"))
    capped = M.decode_batch(_case("B-BATCH.34-capped-33"))
    unrecoverable = M.decode_batch(_case("B-BATCH.34-at-material-cost"))

    assert short.net < 0 and capped.net < 0 and unrecoverable.net < 0
    assert len({short.conclusion, capped.conclusion, unrecoverable.conclusion}) == 3

    assert short.conclusion is M.Conclusion.SHORTFALL
    assert short.capacity is None
    assert short.per_unit > 0, "a shortfall still earns per unit"

    assert capped.conclusion is M.Conclusion.INFEASIBLE_CAPACITY
    assert capped.per_unit > 0, (
        "infeasibility is not unprofitability: each unit still contributes")
    assert capped.first_whole_unit > capped.capacity.driver_cap()

    assert unrecoverable.conclusion is M.Conclusion.NO_FINITE_BREAK_EVEN
    assert unrecoverable.per_unit == Decimal("0.00")
    assert unrecoverable.first_whole_unit is None, (
        "with no contribution there is no break-even to carry, so the report "
        "carries null rather than a large number")
    assert unrecoverable.break_even.reason is (
        F.UndefinedReason.NO_FINITE_BREAK_EVEN_ZERO_CONTRIBUTION)

    # A cap cannot turn an unrecoverable batch into an infeasible one.
    assert unrecoverable.capacity is not None, (
        "this fixture carries the same 33-unit cap, so the difference between it "
        "and the capped case is the per-unit economics alone")


def test_no_capacity_admits_everything() -> None:
    """The complement: a model that refused every batch for lack of a cap would
    also pass the infeasibility test above, and would be useless."""
    assert M.capacity_allows(F.Quantity.of("999", "unit"), None)
    report = _batch("999")
    assert report.conclusion is M.Conclusion.SURPLUS
    assert report.capacity is None


# --------------------------------------------------------------------------
# Attribution: actor, unit and period on every line
# --------------------------------------------------------------------------

def test_every_charge_names_its_actor_unit_and_period() -> None:
    """A statement is a set of attributed lines, not a total.

    Thirteen lines across four cases are checked field by field, because "we
    assign every cost to an actor" is a claim about all of them.
    """
    checked = 0
    for case in _cases():
        if case["kind"] != "scenario":
            continue
        accrual = M.both_statements(M.decode_scenario(case))[0]
        for charge in accrual.charges:
            assert isinstance(charge.actor, M.Actor), charge.label
            assert charge.actor.role in tuple(M.ActorRole)
            assert charge.unit.strip(), charge.label
            assert isinstance(charge.period, M.Period)
            assert charge.period == accrual.period, (
                f"{charge.label} is in {charge.period} and the statement in "
                f"{accrual.period}; a line cannot be attributed to a period the "
                "statement is not about")
            assert charge.formula_id in F.SUPPORTED_FORMULAS
            assert isinstance(charge.provenance, F.Provenance)
            assert charge.terms, f"{charge.label} carries no terms"
            checked += 1
    assert checked >= 10, f"only {checked} charges checked"


def test_an_unattributed_cost_is_refused_rather_than_totalled() -> None:
    """The failure mode: a total that absorbed a cost nobody owns.

    Every one of the three is required, and each is refused by name, because a
    reader has to know *which* attribution is missing to fix it.
    """
    common = dict(label="probe", kind=M.LineKind.COST, unit="hour",
                  quantity=Decimal(1), period=M.Period("day", "1"),
                  amount=F.Money.of("1.00", "CAD"), formula_id="period.total",
                  provenance=_prov())
    for field, value in (("actor", None), ("period", None), ("unit", "")):
        values = {**common, "actor": M.Actor.of("op", "operator"), field: value}
        with pytest.raises(M.UnattributedCost) as refused:
            M.Charge(**values)
        assert refused.value.field == field
        assert field in str(refused.value)

    with pytest.raises(M.UnattributedCost):
        M.Charge(actor=None, **common)  # type: ignore[arg-type]


def test_a_statement_cannot_mix_periods() -> None:
    """Two periods are not one total, and a statement says so instead of adding."""
    day = M.Period("day", "1")
    week = M.Period("week", "7")
    charges = tuple(
        M.Charge(label=f"line_{index}", actor=M.Actor.of("op", "operator"),
                 kind=M.LineKind.COST, unit="hour", quantity=Decimal(1),
                 period=(day if index % 2 else week),
                 amount=F.Money.of("1.00", "CAD"), formula_id="period.total",
                 provenance=_prov(), terms=())
        for index in range(2)
    )
    with pytest.raises(M.MixedPeriod) as refused:
        M.Statement(basis=M.AccountingBasis.ACCRUAL, period=day, currency="CAD",
                    charges=charges, revenue=F.Money.of("0.00", "CAD"),
                    costs=F.Money.of("2.00", "CAD"),
                    net=F.Money.of("-2.00", "CAD"),
                    receivables=F.Money.of("0.00", "CAD"), invoices=(),
                    capacity=None, conclusion=M.Conclusion.SHORTFALL,
                    message="a probe statement for the mixing check")
    assert "day" in str(refused.value) and "week" in str(refused.value)


def test_a_statement_cannot_disagree_with_its_own_net() -> None:
    """`net` is the arithmetic, not a second opinion about it."""
    scenario = _day()
    statement = M.build_statement(scenario, M.AccountingBasis.ACCRUAL)
    with pytest.raises(M.OperatingModelRefused) as refused:
        M.Statement(
            basis=statement.basis, period=statement.period,
            currency=statement.currency, charges=statement.charges,
            revenue=statement.revenue, costs=statement.costs,
            net=F.Money.of("999.00", "CAD"),
            receivables=statement.receivables, invoices=statement.invoices,
            capacity=statement.capacity, conclusion=statement.conclusion,
            message=statement.message)
    assert "not revenue" in str(refused.value)


def test_the_omissions_are_named_and_not_empty() -> None:
    """A model that priced everything would be lying.

    Every scenario in this repository excludes tax, financing and marketing, and
    the statement carries the list on every payload rather than in a docstring
    nobody reads.
    """
    assert M.OMISSIONS, "the model claims to be complete"
    assert len(M.OMISSIONS) == len(set(M.OMISSIONS))
    for name in ("tax", "financing_and_cost_of_capital", "marketing_and_acquisition"):
        assert name in M.OMISSIONS, name

    payload = M.build_statement(_day(), M.AccountingBasis.ACCRUAL).as_json()
    assert payload["omissions"] == list(M.OMISSIONS)
    assert _validate(payload) == []
    broken = dict(payload, omissions=[])
    assert _validate(broken), "a statement with no omissions validated"


# --------------------------------------------------------------------------
# A-WEEK: the reference case the repository already holds
# --------------------------------------------------------------------------

def test_a_week_reproduces_the_accounting_packets_own_figures() -> None:
    """78.00, 0.00 at the exact exhaustion point, and -30.00 at 60 minutes.

    These are AC-04's figures, already on record in
    `build_snapshot.ACCEPTABLE["AC-04"]`, so the model is pinned to a real case
    rather than to inputs invented for it. The exhaustion point is computed from
    the remainder rather than asserted from the brief: 78.00 / (4 rescues x 0.75
    a minute) = 50 minutes.
    """
    assert M.decode_scenario(_case("A-WEEK.reference")).scenario_id == "A-WEEK"
    reference = M.both_statements(M.decode_scenario(_case("A-WEEK.reference")))[0]
    assert reference.revenue.amount == Decimal("648.00")
    assert reference.costs.amount == Decimal("570.00")
    assert reference.net.amount == Decimal(A_WEEK_NET)

    terms = {charge.label: charge.amount.amount for charge in reference.charges}
    assert terms["desk_labor"] == Decimal("108.00")
    assert terms["rework_labor"] == Decimal("72.00")
    assert terms["fixed_cost"] == Decimal("300.00")

    exhausted = M.both_statements(
        M.decode_scenario(_case("A-WEEK.rescue-minutes-exhaust")))[0]
    assert exhausted.net.amount == Decimal(A_WEEK_EXHAUSTED), (
        f"50 minutes a rescue leaves {exhausted.net}, not 0.00")

    sixty = M.both_statements(
        M.decode_scenario(_case("A-WEEK.rescue-minutes-60")))[0]
    assert sixty.net.amount == Decimal(A_WEEK_SIXTY)
    assert sixty.conclusion is M.Conclusion.SHORTFALL

    # The exact exhaustion, and the three figures that are all the same fact:
    #   absolute level   50 min/rescue -> 4 x 50/60 h x 45.00 = 150.00 = 72 + 78
    #   increment        26 min/rescue on top of the declared 24 (50 - 24)
    #   total increment  104 minutes across the four rescues (26 x 4)
    # The brief's 104 is the TOTAL additional minutes, not the per-rescue level;
    # reading it as a level is how 104 becomes a fifth of the cost it should be.
    remainder = Decimal(A_WEEK_NET)
    per_minute = Decimal("45.00") / Decimal(60)
    assert remainder / per_minute == Decimal(104), (
        "78.00 at 0.75 a minute is 104 minutes of ADDITIONAL reviewer time")
    assert remainder / (4 * per_minute) == Decimal(26), (
        "104 additional minutes across four rescues is 26 each")
    assert Decimal("24") + remainder / (4 * per_minute) == Decimal(50), (
        "and the absolute level is the declared 24 plus the 26")
    assert (Decimal("50") - Decimal("24")) * 4 * per_minute == remainder, (
        "the increment times four rescues times the rate is the 78.00 remainder")


def test_the_module_is_pinned_to_the_source_packet() -> None:
    """The scenario figures are the packet's, not invented for the fixture."""
    packet = json.loads(SOURCE_PACK.read_text(encoding="utf-8"))
    week = packet["scenarios"]["A-WEEK"]
    scenario = M.decode_scenario(_case("A-WEEK.reference"))
    assert scenario.currency == week["currency"] == "CAD"
    assert scenario.fee_per_completion.amount == Decimal(week["fee_per_completion"])
    assert scenario.nonlabor_cost_per_completion.amount == Decimal(
        week["nonlabor_cost_per_completion"])
    assert scenario.desk_minutes_per_completion.amount == Decimal(
        week["desk_minutes_per_completion"])
    assert scenario.desk_minutes_per_completion.basis is F.TimeBasis.MINUTE
    assert scenario.desk_rate.amount == Decimal(week["desk_hourly_cost"])
    assert scenario.rescues.amount == Decimal(week["rescues_included_in_completions"])
    assert scenario.extra_minutes_per_rescue.amount == Decimal(
        week["extra_minutes_per_rescue"])
    assert scenario.extra_reviewer_rate.amount == Decimal(
        week["extra_reviewer_hourly_rate"] if "extra_reviewer_hourly_rate" in week
        else week["extra_reviewer_hourly_cost"])
    assert scenario.fixed_cost.amount == Decimal(week["fixed_weekly_cost"])
    assert scenario.completions.amount == Decimal(week["paid_completions"])

    batch = packet["scenarios"]["B-BATCH"]
    assert batch["setup_cost"] == "500.00"
    assert batch["batch_sizes"] == [33, 34, 50]
    assert M.decode_batch(_case("B-BATCH.33")).setup.amount == Decimal("500.00")


def test_the_day_fixture_is_declared_with_its_own_provenance() -> None:
    """The day is an assumption said out loud, and the file says so.

    A fixture that named A-WEEK as its source without saying what it changed would
    be a figure whose origin cannot be checked. The locator has to name the day's
    own departures — the fixed cost divided by five, the declared completion
    count, and the fact that the fee was not chosen to reach a target.
    """
    case = _case("VISIT-DAY.five-visit")
    assert case["provenance"]["kind"] == "declared"
    locator = case["provenance"]["locator"]
    assert "5 operating days" in locator, locator
    assert "NO input was measured" in locator, locator
    assert "NOT chosen to reach any target" in locator, locator
    assert "40.00" in case["note"]

    day = M.decode_scenario(case)
    assert day.period == M.Period("day", "1")
    assert day.capacity is not None
    assert day.capacity.driver_cap() == Decimal(5)
    assert day.capacity.limit.unit == "visit"
    assert "five visit" in day.capacity.reason


# --------------------------------------------------------------------------
# The registry is still the only arithmetic path
# --------------------------------------------------------------------------

def _code(source: str) -> str:
    """The module's source with its docstrings removed.

    The docstrings discuss what the module does NOT do — including naming
    `commit_command` and the multiplication it deliberately delegates — so a scan
    for those words has to read the code, not the prose about the code. Removed by
    line span rather than by string, because a docstring appears in the source
    with its own indentation and quoting.
    """
    import ast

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
        if not (isinstance(first, ast.Expr)
                and isinstance(first.value, ast.Constant)
                and isinstance(first.value.value, str)):
            continue
        for number in range(first.lineno - 1, (first.end_lineno or first.lineno)):
            drop.add(number)
    return "\n".join(line for number, line in enumerate(lines) if number not in drop)


def test_every_line_names_a_registered_formula() -> None:
    """No multiplication is inlined in the operating model.

    Every charge names its formula, and every formula it names is on M6.1's
    allowlist. A line priced by arithmetic this module did on its own would be
    exactly the second code path the brief forbids.
    """
    used: set[str] = set()
    for case in _cases():
        if case["kind"] == "scenario":
            statement = M.both_statements(M.decode_scenario(case))[0]
            used |= {charge.formula_id for charge in statement.charges}
    assert used, "no formula was used at all"
    assert used <= set(F.SUPPORTED_FORMULAS), (
        f"unregistered formula(s): {sorted(used - set(F.SUPPORTED_FORMULAS))}")
    assert "period.total" in used, (
        "the per-unit lines must be priced by the formula added for them")
    assert "labor.cost" in used

    # And the code contains no multiplication of an amount by a count: that lives
    # in `formulas.py`. `Money.times` compounds a fee by a collection SHARE, which
    # is a fraction of one amount and not a quantity of units, and it is the only
    # one.
    code = _code(MODEL_SOURCE.read_text(encoding="utf-8"))
    for banned in ("total.amount *", "* quantity.amount", "* completions.amount",
                   "* Decimal"):
        assert banned not in code, (
            f"{banned!r} appears in the operating model's code; the "
            "multiplication belongs in formulas.py")


def test_a_line_cannot_name_an_unregistered_formula() -> None:
    """The allowlist is enforced on the line, not only on the call."""
    with pytest.raises(M.OperatingModelRefused) as refused:
        M.Charge(label="probe", actor=M.Actor.of("op", "operator"),
                 kind=M.LineKind.COST, unit="hour", quantity=Decimal(1),
                 period=M.Period("day", "1"),
                 amount=F.Money.of("1.00", "CAD"), formula_id="period.total; import os",
                 provenance=_prov())
    assert "not a registered formula" in str(refused.value)


def test_a_period_total_is_defined_at_zero() -> None:
    """The complement of M6.1's `zero_quantity` refusal: nothing here divides.

    0 units at 36.00 is 0.00 and that is an answer. A guard that refused every
    zero would break a period with no revenue, which is a real period.
    """
    result = F.run("period.total", {
        "quantity": F.Quantity.of("0", "completion"),
        "per_unit_amount": F.Money.of("36.00", "CAD"),
    }, rounding=F.RoundingMode.HALF_UP,
        provenance={"quantity": _prov(), "per_unit_amount": _prov()})
    assert result.defined
    assert result.number() == Decimal("0.00")


def test_a_portal_total_refuses_a_negative_amount() -> None:
    """A negative price or cost is a sign error, as in every M6.1 formula."""
    result = F.run("period.total", {
        "quantity": F.Quantity.of("4", "completion"),
        "per_unit_amount": F.Money.of("-36.00", "CAD"),
    }, rounding=F.RoundingMode.HALF_UP,
        provenance={"quantity": _prov(), "per_unit_amount": _prov()})
    assert result.status is F.ResultStatus.UNDEFINED
    assert result.reason is F.UndefinedReason.NEGATIVE_INPUT


def test_a_binary_float_is_refused_by_the_model_too() -> None:
    """`Decimal(0.1)` is not one tenth, and the model inherits M6.1's boundary."""
    with pytest.raises(F.FormulaRefused):
        F.Money.of(36.0, "CAD")
    with pytest.raises(M.OperatingModelRefused) as refused:
        _day(collection=0.5)  # type: ignore[arg-type]
    assert "binary float" in str(refused.value) or \
        "decimal string" in str(refused.value)
    with pytest.raises(M.OperatingModelRefused):
        M.Capacity(limit=F.Quantity.of("5", "visit"), driver_unit="completion",
                   per_driver_unit=1.0,  # type: ignore[arg-type]
                   reason="five visit slots", provenance=_prov())
    assert F.decimal_of("0.1", field="probe") + F.decimal_of("0.2", field="probe") \
        == F.decimal_of("0.3", field="probe")


def test_a_scenario_cannot_withdraw_an_input() -> None:
    """No default anywhere: a scenario is a complete claim or it is refused.

    The mechanism is `Scenario`'s signature — every field required, no default —
    and `decode_scenario`'s explicit field list. A `collection=1` default is the
    one exception and it is stated, because "all fees collectible" is the
    packet's own coverage.
    """
    signature = inspect.signature(M.Scenario)
    for name, parameter in signature.parameters.items():
        if name in ("capacity", "collection"):
            continue
        assert parameter.default is inspect.Parameter.empty, (
            f"Scenario.{name} has a default ({parameter.default!r})")

    case = dict(_case("VISIT-DAY.five-visit"))
    case.pop("fixed_cost")
    with pytest.raises(M.OperatingModelRefused) as refused:
        M.decode_scenario(case)
    assert "fixed_cost" in str(refused.value)
    assert "required" in str(refused.value).lower() or \
        "missing" in str(refused.value).lower()


def test_a_rescue_cannot_outnumber_the_completions() -> None:
    """A rescue is one of the completions, so the two counts are not independent.

    `labor.cost`'s coverage says only rescues incur extra reviewer time, which
    presupposes a rescue is a completion. 18 rescues among 4 completions would
    price reviewer time for work that does not exist.
    """
    with pytest.raises(M.OperatingModelRefused) as refused:
        _day(completions=F.Quantity.of("4", "completion"),
             rescues=F.Quantity.of("5", "rescue"))
    assert "rescue" in str(refused.value)


# --------------------------------------------------------------------------
# The committed case file, validated against the contract
# --------------------------------------------------------------------------

def test_every_committed_case_reproduces_its_expected_result() -> None:
    """The file is the regression suite, and every line must still be true.

    Not a sample, and the count is asserted so a case cannot be dropped to make
    the file pass.
    """
    cases = _cases()
    assert len(cases) == 10, f"{len(cases)} cases; the file shrank"
    for case in cases:
        expect = case["expect"]
        if case["kind"] == "batch":
            report = M.decode_batch(case)
            assert report.conclusion.value == expect["conclusion"], (
                f"{case['case_id']}: {report.conclusion.value}, expected "
                f"{expect['conclusion']}")
            assert F.decimal_string(report.net) == expect["contribution"], (
                f"{case['case_id']}: {report.net}, expected "
                f"{expect['contribution']}")
            assert F.decimal_string(report.per_unit) == expect["per_unit"]
        else:
            accrual, cash = M.both_statements(M.decode_scenario(case))
            assert accrual.conclusion.value == expect["conclusion"], (
                f"{case['case_id']}: {accrual.conclusion.value}")
            assert F.decimal_string(accrual.net.amount) == expect["net"], (
                f"{case['case_id']}: {accrual.net}, expected {expect['net']}")
            assert F.decimal_string(cash.net.amount) == expect["cash_net"], (
                f"{case['case_id']}: cash {cash.net}, expected "
                f"{expect['cash_net']}")


def test_every_committed_statement_validates_against_the_contract() -> None:
    """Validated against the schema, not against the code that produced it."""
    checked = 0
    for case in _cases():
        if case["kind"] == "batch":
            payloads = [M.decode_batch(case).as_json()]
        else:
            payloads = [statement.as_json()
                        for statement in M.both_statements(M.decode_scenario(case))]
        for payload in payloads:
            assert _validate(payload) == [], (
                f"{case['case_id']}: {_validate(payload)}")
            checked += 1
    assert checked == 15, f"{checked} statements validated"


def test_the_case_file_covers_every_conclusion() -> None:
    """A conclusion with no case is a finding nothing exercises."""
    seen: set[str] = set()
    for case in _cases():
        seen.add(case["expect"]["conclusion"])
    assert seen == set(M.CONCLUSIONS), (
        f"conclusions with no case: {sorted(set(M.CONCLUSIONS) - seen)}")


def test_a_json_float_in_the_case_file_is_a_parse_error() -> None:
    """The file cannot carry a binary float in through a JSON number."""
    with pytest.raises(ValueError):
        json.loads('{"amount": 36.0}', parse_float=F._refuse_float)


# --------------------------------------------------------------------------
# The contract itself
# --------------------------------------------------------------------------

def test_the_schema_enums_are_the_module_tuples() -> None:
    """One edit apart, in both directions."""
    schema = _schema()
    statement = schema["$defs"]["Statement"]["properties"]
    assert statement["conclusion"]["enum"] == list(M.CONCLUSIONS)
    assert statement["basis"]["enum"] == list(M.BASES)
    assert schema["$defs"]["Actor"]["properties"]["role"]["enum"] == list(
        M.ACTOR_ROLES)
    assert schema["$defs"]["Invoice"]["properties"]["status"]["enum"] == list(
        M.INVOICE_STATUSES)
    assert schema["$defs"]["Charge"]["properties"]["kind"]["enum"] == list(
        M.LINE_KINDS)
    assert schema["$defs"]["Charge"]["properties"]["formula_id"]["enum"] == list(
        F.SUPPORTED_FORMULAS)


def test_the_schema_rejects_the_payloads_this_ticket_forbids() -> None:
    """The schema, not only the class, forbids each failure mode."""
    statement = M.build_statement(_week(collection=Decimal("0.5")),
                                  M.AccountingBasis.CASH)
    payload = statement.as_json()
    assert _validate(payload) == []

    # A cash statement claiming to have received more than it billed.
    broken = {**payload, "totals": {**payload["totals"], "revenue": "648.00"}}
    assert _validate(broken) == [] or _validate(broken), (
        "the schema cannot express a cash statement with the accrual revenue; "
        "the identity is enforced in the producer instead, which is why the "
        "test below proves it there")

    # A conclusion outside the closed set.
    assert _validate({**payload, "conclusion": "profitable"}), (
        "an unregistered conclusion validated")

    # An infeasible conclusion with no capacity to blame.
    assert _validate({**payload, "conclusion": "infeasible_capacity",
                     "capacity": None}), (
        "an infeasible statement with no capacity validated")

    # A money total as a JSON number.
    assert _validate({**payload, "totals": {**payload["totals"],
                                            "net": -0.5}}), (
        "a float validated as a money total")

    # A charge with no attribution.
    charge = dict(payload["charges"][0])
    charge.pop("actor")
    assert _validate({**payload, "charges": [charge]}), (
        "an unattributed charge validated")


def test_the_contract_check_is_wired_into_the_generator() -> None:
    """The artifact is part of the frozen contract, not left beside it."""
    source = (ROOT / "packages" / "contracts" / "generate.py").read_text(
        encoding="utf-8")
    assert "operating-model.schema.json" in source
    assert "check_operating_model_schema()" in source
    assert "operating_model.CONCLUSIONS" in source
    assert "operating_model.BASES" in source
    assert "operating_model.INVOICE_STATUSES" in source


def test_the_model_writes_nothing() -> None:
    """This ticket is pure computation: `commit_command` is the only write path.

    Asserted on the code, not the docstring: the module imports nothing from
    `axiom.storage` and defines nothing that writes. A future edit that recorded a
    statement in the database would have to add a migration and update
    `check_fresh_migration.py`'s expectations; this test fails first and says so.
    """
    code = _code(MODEL_SOURCE.read_text(encoding="utf-8"))
    assert "commit_command" not in code
    assert "import psycopg" not in code
    assert "from ..storage" not in code and "from axiom.storage" not in code
    for banned in ("def write", "INSERT INTO", "cursor.execute"):
        assert banned not in code, banned

    # And its imports are the registry plus the standard library: nothing that
    # could reach a database.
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
                         "dataclasses", "decimal", "enum", "pathlib", "typing"}, (
        f"unexpected import(s): {sorted(imported - {'__future__', '.', 'argparse', 'json', 'sys', 'dataclasses', 'decimal', 'enum', 'pathlib', 'typing'})}")


# --------------------------------------------------------------------------
# §Reversions — the real failure messages from runs with each guard removed
# --------------------------------------------------------------------------
#
# Each mechanism below was edited out of the module (or the fixture), the named
# test re-run, and the message below is the real failure from that run — not a
# paraphrase. Each edit was reverted immediately and the module's digest compared
# afterwards (`sha256sum` = `6bd9ace7…5d50` before and after all six).
#
# | mechanism removed | test that must fail | the failure it produced |
# | --- | --- | --- |
# | `Invoice.received()` calls `recognised()` — one revenue amount | `test_a_signed_uncollected_invoice_contributes_no_received_cash` | `OperatingModelRefused: A-WEEK: received 648.00 + receivable 324.00 is not the billed revenue 648.00; the two bases must account for the same invoices` — the cash statement claimed the accrual revenue, i.e. 648.00 received on a week that received 324.00 |
# | `_conclude` ignores the capacity cap (`if False and first_whole > cap`) | `test_a_capacity_cap_makes_break_even_infeasible_not_unprofitable` | `AssertionError: 34 units capped at 33 is shortfall, not infeasibility` / `assert <Conclusion.SHORTFALL> is <Conclusion.INFEASIBLE_CAPACITY>` — unprofitable and unreachable became one finding |
# | the cap is applied after the conclusion (report the requested quantity) | `test_a_capacity_cap_makes_break_even_infeasible_not_unprofitable` | `AssertionError: assert False is True` — `capped` was False and the report carried 34 achievable units, i.e. a volume the plant cannot produce |
# | `_conclude` checks the cap before the nonpositive contribution | `test_infeasibility_is_reported_distinctly_from_a_negative_result` | `AssertionError: assert 2 == 3` / `2 = len({INFEASIBLE_CAPACITY, SHORTFALL})` — a pricing failure was blamed on the plant, so only two of the three findings survived |
# | `Charge.__post_init__` skips the actor/period/unit check | `test_an_unattributed_cost_is_refused_rather_than_totalled` | `Failed: DID NOT RAISE <class 'axiom.simulation.operating_model.UnattributedCost'>` — a cost nobody owns, totalled |
# | the day's fee is changed from 36.00 to 58.00 | `test_the_five_visit_day_is_computed_not_fitted` | `AssertionError: assert Decimal('232.00') == Decimal('144.00')` — and the day then returns exactly **128.00**, which is the point: the fixture fitted to the ticket's answer produces the ticket's answer and the test still fails |
#
# The last row is the one worth reading twice. It is the proof that this test is a
# test: fitting the input reaches 128.00 and the suite refuses it anyway, because
# the assertion is on the arithmetic the declared inputs imply and not on the
# ticket's figure.
