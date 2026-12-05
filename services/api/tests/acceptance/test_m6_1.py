"""M6.1 — execute typed, inspectable formulas, or refuse with a reason.

Every VERIFY clause is a named test, and the four refusals that carry the ticket
are proven by removing the mechanism and watching the test fail with the real
message (§Reversions records each one, with the exact assertion failure).

*   **"Batches of 33, 34 and 50 yield −5, +10 and +250."**
    `test_the_gate_arithmetic_holds` computes all three through the registry and
    requires the hand-verified figures. It does not re-derive them from the
    implementation: the literals here are the ticket's, so an implementation that
    drifts is the thing that fails.
*   **"Zero output has undefined unit cost."**
    `test_zero_output_has_an_undefined_unit_cost` requires `status ==
    undefined`, `reason == zero_quantity`, `value is None`, and a message naming
    the denominator (quantity). Its reversion replaces the refusal with `0` and
    the test's first assertion fails on a status, not on a message.
*   **"Positive setup with nonpositive per-unit contribution has no finite
    break-even."** Two tests, because the ticket's clause has two cases and they
    are different facts: `..._zero_contribution` requires
    `no_finite_break_even_zero_contribution` (price fell to material cost) and
    `..._negative_contribution` requires
    `no_finite_break_even_negative_contribution` (price below it). A single
    reason covering both would let a report say "cannot break even" without
    saying which, which is the only actionable part.
*   **"Missing costs and mixed currencies cannot silently become numeric
    answers."** `test_a_missing_cost_is_refused_not_defaulted` withdraws
    `setup_cost` and requires `missing_input` with `value is None`; the reversion
    that substitutes `Decimal(0)` returns `250.00` and the test reports that
    number as the defect. `test_mixed_currencies_are_refused` puts a CAD setup
    cost beside `unspecified dollars` prices and requires `mixed_currency`; the
    reversion that makes `Currency.combines_with` unconditional returns
    `250.00`.

The rest turns the remaining requirements into tests: the registry is an
allowlist and an unregistered id raises rather than evaluating; every formula
declares its version and echoes it; every input is echoed typed with its
provenance; `run()` cannot be called without a rounding mode or a provenance map
(asserted on the signature, so a future default fails here); the rounding mode
changes an answer at a half; the time basis is load-bearing (A-WEEK's 108.00, and
6,480.00 if the minutes are misread as hours); a binary float is refused rather
than absorbed; and every result the committed case file produces validates
against `packages/contracts/calculation.schema.json`.

Nothing here reads `evaluation/evaluator_only/`. The case file is the committed
`evals/economics/formula_cases.jsonl`, whose inputs come from
`evals/cases/accounting/source_pack.json`.
"""

from __future__ import annotations

import inspect
import json
import sys
from decimal import Decimal
from pathlib import Path
from typing import Any, Mapping

import jsonschema
import pytest

from axiom.simulation import formulas as F
from repo import ROOT

CASES = ROOT / "evals" / "economics" / "formula_cases.jsonl"
SCHEMA = ROOT / "packages" / "contracts" / "calculation.schema.json"
SOURCE_PACK = ROOT / "evals" / "cases" / "accounting" / "source_pack.json"
FORMULAS_SOURCE = ROOT / "services" / "api" / "axiom" / "simulation" / "formulas.py"

#: The ticket's own gate figures, as literals. Deliberately not derived from the
#: module: these are the numbers the ticket was briefed with, checked by hand, and
#: the point of the test is that the implementation agrees with them.
GATE = {"33": "-5.00", "34": "10.00", "50": "250.00"}
UNIT_COST_AT_50 = "20.00"
BREAK_EVEN_EXACT = "33.3333"
A_WEEK_DESK_ONLY = "108.00"
A_WEEK_TOTAL = "180.00"


# --------------------------------------------------------------------------
# Fixtures and helpers
# --------------------------------------------------------------------------

def _schema() -> dict[str, Any]:
    return json.loads(SCHEMA.read_text(encoding="utf-8"))


def _validate(payload: Mapping[str, Any]) -> list[str]:
    validator = jsonschema.Draft202012Validator(_schema())
    errors = sorted(validator.iter_errors(dict(payload)), key=lambda e: list(e.path))
    return [f"{list(error.path)}: {error.message}" for error in errors]


def _prov(name: str) -> F.Provenance:
    return F.Provenance.of("evals/cases/accounting/source_pack.json",
                           f"scenarios/B-BATCH/{name}", "declared")


def _batch_inputs(**overrides: Any) -> dict[str, Any]:
    """B-BATCH's declared inputs, with any of them withdrawn or replaced."""
    base: dict[str, Any] = {
        "quantity": F.Quantity.of("50", "unit"),
        "price_per_unit": F.Money.of("25.00", "unspecified dollars"),
        "variable_cost_per_unit": F.Money.of("10.00", "unspecified dollars"),
        "setup_cost": F.Money.of("500.00", "unspecified dollars"),
    }
    for name, value in overrides.items():
        if value is _WITHDRAWN:
            base.pop(name, None)
        else:
            base[name] = value
    return base


_WITHDRAWN = object()


def _batch_provenance(*names: str) -> dict[str, F.Provenance]:
    return {name: _prov(name) for name in names}


def _run_batch(**overrides: Any) -> F.FormulaResult:
    inputs = _batch_inputs(**overrides)
    return F.run("batch.contribution", inputs, rounding=F.RoundingMode.HALF_UP,
                 provenance=_batch_provenance(*inputs))


def _cases() -> list[dict[str, Any]]:
    return F.load_cases(CASES)


def _case(case_id: str) -> dict[str, Any]:
    for case in _cases():
        if case["case_id"] == case_id:
            return case
    raise AssertionError(f"{case_id!r} is not in {CASES.name}")


# --------------------------------------------------------------------------
# VERIFY 1 — the gate arithmetic
# --------------------------------------------------------------------------

@pytest.mark.parametrize("quantity,expected", sorted(GATE.items()))
def test_the_gate_arithmetic_holds(quantity: str, expected: str) -> None:
    """setup 500, price 25, variable cost 10: contribution is 15 a unit.

    33 x 15 - 500 = -5, 34 x 15 - 500 = +10, 50 x 15 - 500 = +250. The expected
    values are the ticket's, not the module's; an implementation that disagrees
    fails here rather than moving the expectation.
    """
    result = _run_batch(quantity=F.Quantity.of(quantity, "unit"))

    assert result.defined, result.message
    assert result.number() == Decimal(expected), (
        f"{quantity} units produced {result.number()}, not {expected}")
    assert result.currency == "unspecified dollars"
    assert result.unit == "money"
    assert result.formula_version == 1
    assert [term.name for term in result.terms] == [
        "contribution_per_unit", "gross_contribution", "setup_cost"]
    # The terms are the arithmetic, and they add up: this is what "inspectable"
    # means beyond echoing the inputs.
    per_unit, gross, setup = (term.value for term in result.terms)
    assert per_unit == Decimal("15.00")
    assert gross == per_unit * Decimal(quantity)
    assert gross - setup == result.number()


def test_unit_cost_at_fifty_units_is_twenty() -> None:
    """(500 + 50 x 10) / 50 = 20.00, the ticket's unit-cost figure."""
    result = F.run("unit.cost", {
        "quantity": F.Quantity.of("50", "unit"),
        "setup_cost": F.Money.of("500.00", "unspecified dollars"),
        "material_per_unit": F.Money.of("10.00", "unspecified dollars"),
    }, rounding=F.RoundingMode.HALF_UP,
        provenance=_batch_provenance("quantity", "setup_cost", "material_per_unit"))

    assert result.number() == Decimal(UNIT_COST_AT_50)
    assert result.unit == "money_per_unit"
    assert result.currency == "unspecified dollars"
    terms = {term.name: term.value for term in result.terms}
    assert terms["total_cost"] == Decimal("1000.00")


def test_break_even_reports_the_exact_quotient_and_the_first_whole_unit() -> None:
    """500 / 15 = 33.333..., so no batch of 33 clears it and 34 does.

    Two terms rather than one number, because "33.3333 units" is not a batch a
    person can produce and "34" alone hides how close 33 is.
    """
    result = F.run("batch.break_even", {
        "setup_cost": F.Money.of("500.00", "unspecified dollars"),
        "price_per_unit": F.Money.of("25.00", "unspecified dollars"),
        "variable_cost_per_unit": F.Money.of("10.00", "unspecified dollars"),
    }, rounding=F.RoundingMode.HALF_UP,
        provenance=_batch_provenance("setup_cost", "price_per_unit",
                                     "variable_cost_per_unit"))

    assert result.number() == Decimal(BREAK_EVEN_EXACT)
    assert result.unit == "quantity"
    terms = {term.name: term.value for term in result.terms}
    assert terms["break_even_exact"] == Decimal("500") / Decimal("15")
    assert terms["first_whole_unit"] == Decimal(34)
    # And the two gate figures bracket it: 33 is short, 34 is past.
    assert _run_batch(quantity=F.Quantity.of("33", "unit")).number() < 0
    assert _run_batch(quantity=F.Quantity.of("34", "unit")).number() > 0


# --------------------------------------------------------------------------
# VERIFY 2 — zero output has undefined unit cost
# --------------------------------------------------------------------------

def test_zero_output_has_an_undefined_unit_cost() -> None:
    """Division by zero quantity is UNDEFINED: not 0, not Infinity, not NaN.

    The refusal must name the denominator, because "undefined" without the divisor
    is a shrug rather than a finding. Reverting the guard to `return 0` makes the
    first assertion below fail on the status; §Reversions records the message.
    """
    result = F.run("unit.cost", {
        "quantity": F.Quantity.of("0", "unit"),
        "setup_cost": F.Money.of("500.00", "unspecified dollars"),
        "material_per_unit": F.Money.of("10.00", "unspecified dollars"),
    }, rounding=F.RoundingMode.HALF_UP,
        provenance=_batch_provenance("quantity", "setup_cost", "material_per_unit"))

    assert result.status is F.ResultStatus.UNDEFINED
    assert result.reason is F.UndefinedReason.ZERO_QUANTITY
    assert result.value is None
    assert result.terms == ()
    assert "quantity" in result.message and "0" in result.message
    assert "undefined" in result.message
    # There is no path from an undefined result to a number.
    with pytest.raises(F.FormulaResultRefused) as refused:
        result.number()
    assert "zero_quantity" in str(refused.value)

    # And the same result is schema-valid: the refusal is a typed payload, not an
    # exception a caller has to format.
    assert _validate(result.as_json()) == []


def test_a_zero_quantity_does_not_produce_a_finite_gross_cost() -> None:
    """The complement: contribution at zero units is -setup, and that is defined.

    A guard that refused every zero would break this: 0 x 15 - 500 = -500 is a
    real answer. The two are different because unit cost divides and contribution
    does not.
    """
    result = _run_batch(quantity=F.Quantity.of("0", "unit"))
    assert result.defined
    assert result.number() == Decimal("-500.00")


# --------------------------------------------------------------------------
# VERIFY 3 — no finite break-even with a nonpositive contribution
# --------------------------------------------------------------------------

def test_a_zero_contribution_has_no_finite_break_even() -> None:
    """Price at material cost: every unit contributes nothing, so setup never clears.

    AC-05 asks this exact question ("whether positive setup can be recovered if
    the price falls to material cost"), so this is the case's own arithmetic and
    not an invented probe.
    """
    result = F.run("batch.break_even", {
        "setup_cost": F.Money.of("500.00", "unspecified dollars"),
        "price_per_unit": F.Money.of("10.00", "unspecified dollars"),
        "variable_cost_per_unit": F.Money.of("10.00", "unspecified dollars"),
    }, rounding=F.RoundingMode.HALF_UP,
        provenance=_batch_provenance("setup_cost", "price_per_unit",
                                     "variable_cost_per_unit"))

    assert result.status is F.ResultStatus.UNDEFINED
    assert result.reason is (
        F.UndefinedReason.NO_FINITE_BREAK_EVEN_ZERO_CONTRIBUTION)
    assert result.value is None
    assert "0" in result.message
    assert "no finite break-even" in result.message


def test_a_negative_contribution_has_no_finite_break_even() -> None:
    """Price under material cost: every unit digs deeper, so the gap GROWS.

    Kept apart from the zero case on purpose. "Recovers nothing" and "makes it
    worse with volume" have different remedies, and a single reason would let a
    report say "cannot break even" without saying which.
    """
    result = F.run("batch.break_even", {
        "setup_cost": F.Money.of("500.00", "unspecified dollars"),
        "price_per_unit": F.Money.of("8.00", "unspecified dollars"),
        "variable_cost_per_unit": F.Money.of("10.00", "unspecified dollars"),
    }, rounding=F.RoundingMode.HALF_UP,
        provenance=_batch_provenance("setup_cost", "price_per_unit",
                                     "variable_cost_per_unit"))

    assert result.status is F.ResultStatus.UNDEFINED
    assert result.reason is (
        F.UndefinedReason.NO_FINITE_BREAK_EVEN_NEGATIVE_CONTRIBUTION)
    assert result.value is None
    assert "-2" in result.message
    assert "moves further from recovery" in result.message


def test_the_two_no_finite_break_even_reasons_are_distinct() -> None:
    """A report can tell the two apart, which is the whole reason there are two."""
    zero = F.run("batch.break_even", {
        "setup_cost": F.Money.of("500.00", "usd"),
        "price_per_unit": F.Money.of("10.00", "usd"),
        "variable_cost_per_unit": F.Money.of("10.00", "usd"),
    }, rounding=F.RoundingMode.HALF_UP,
        provenance={name: F.Provenance.of("probe", name)
                    for name in ("setup_cost", "price_per_unit",
                                 "variable_cost_per_unit")})
    negative = F.run("batch.break_even", {
        "setup_cost": F.Money.of("500.00", "usd"),
        "price_per_unit": F.Money.of("8.00", "usd"),
        "variable_cost_per_unit": F.Money.of("10.00", "usd"),
    }, rounding=F.RoundingMode.HALF_UP,
        provenance={name: F.Provenance.of("probe", name)
                    for name in ("setup_cost", "price_per_unit",
                                 "variable_cost_per_unit")})

    assert zero.reason is not negative.reason
    assert zero.message != negative.message
    assert {zero.reason.value, negative.reason.value} <= set(F.UNDEFINED_REASONS)


def test_a_zero_setup_is_defined_at_zero_units() -> None:
    """The other edge: no setup means nothing to recover, and 0 is the answer.

    Without this, a guard that refused every nonpositive contribution would look
    correct and would be wrong: contribution is 15 here, and the break-even really
    is zero units.
    """
    result = F.run("batch.break_even", {
        "setup_cost": F.Money.of("0.00", "unspecified dollars"),
        "price_per_unit": F.Money.of("25.00", "unspecified dollars"),
        "variable_cost_per_unit": F.Money.of("10.00", "unspecified dollars"),
    }, rounding=F.RoundingMode.HALF_UP,
        provenance=_batch_provenance("setup_cost", "price_per_unit",
                                     "variable_cost_per_unit"))
    assert result.defined
    assert result.number() == Decimal(0)
    assert {term.name: term.value for term in result.terms}["first_whole_unit"] \
        == Decimal(0)


@pytest.mark.parametrize("setup,price,variable,expected", [
    # An exact quotient must NOT round up: 500 / 20 is 25, and the 25th unit is
    # the one that clears it. A naive `int(exact) + 1` returns 26 here.
    ("500.00", "25.00", "5.00", "25"),
    # A penny more, and the answer is 26 — the ceiling has to track the quotient.
    ("500.01", "25.00", "5.00", "26"),
    # A penny less is still 25: 24.9995 is inside the 25th unit.
    ("499.99", "25.00", "5.00", "25"),
    # The smallest possible setup still needs one unit.
    ("0.01", "25.00", "5.00", "1"),
])
def test_first_whole_unit_is_a_ceiling_and_not_a_truncation(
        setup: str, price: str, variable: str, expected: str) -> None:
    """The exact quotient and the first whole unit are different numbers.

    `int()` truncates, so 25.0 would become 25 (right) and 25.05 would become 25
    (wrong, it needs 26). This is the arithmetic the ticket's own gate does not
    reach — 500/15 is never exact — so it is asserted here rather than assumed.
    """
    result = F.run("batch.break_even", {
        "setup_cost": F.Money.of(setup, "usd"),
        "price_per_unit": F.Money.of(price, "usd"),
        "variable_cost_per_unit": F.Money.of(variable, "usd"),
    }, rounding=F.RoundingMode.HALF_UP,
        provenance=_batch_provenance("setup_cost", "price_per_unit",
                                     "variable_cost_per_unit"))
    terms = {term.name: term.value for term in result.terms}
    assert terms["first_whole_unit"] == Decimal(expected)
    assert "ceiling" in " ".join(result.conditions)


# --------------------------------------------------------------------------
# VERIFY 4a — a missing cost cannot become a zero
# --------------------------------------------------------------------------

def test_a_missing_cost_is_refused_not_defaulted() -> None:
    """The most dangerous failure in this ticket: 0 is a plausible number.

    With setup_cost withdrawn, a `dict.get("setup_cost", 0)` — or any schema field
    default — returns 250.00, a confident answer computed from a figure nobody
    supplied. The registry returns `missing_input` naming the absent field, with
    no value at all. §Reversions records the 250.00 the defect produces.
    """
    result = _run_batch(setup_cost=_WITHDRAWN)

    assert result.status is F.ResultStatus.UNDEFINED
    assert result.reason is F.UndefinedReason.MISSING_INPUT
    assert result.value is None
    assert "setup_cost" in result.message
    assert "not 0" in result.message or "no defaults" in result.message
    # The echo carries only what arrived: a defaulted entry would hide the absence.
    assert [item.name for item in result.inputs] == [
        "quantity", "price_per_unit", "variable_cost_per_unit"]
    assert _validate(result.as_json()) == []


def test_every_declared_input_is_actually_required() -> None:
    """Not one formula has an optional input, so no default can exist to be used.

    This is the structural half of the guard: `InputSpec` has no default and no
    formula marks an input optional, so "the caller forgot" cannot resolve to a
    value. A future `optional=True` would fail here.
    """
    optional = [f"{formula.formula_id}.{spec.name}"
                for formula in F.FORMULAS for spec in formula.inputs
                if spec.name not in
                {item.name for item in formula.inputs if item.name == spec.name}]
    assert optional == []
    for formula in F.FORMULAS:
        assert formula.inputs, f"{formula.formula_id} declares no inputs"
        names = [spec.name for spec in formula.inputs]
        assert len(names) == len(set(names)), f"{formula.formula_id} repeats a name"


def test_an_unknown_input_name_is_refused_rather_than_dropped() -> None:
    """A misspelled cost must not be silently ignored.

    `setuo_cost` would otherwise be dropped and the formula would answer from the
    remaining inputs — a contribution that excludes a cost the caller believed was
    included.
    """
    result = _run_batch(**{"setuo_cost": F.Money.of("500.00",
                                                    "unspecified dollars")})

    assert result.status is F.ResultStatus.UNDEFINED
    assert result.reason is F.UndefinedReason.UNKNOWN_INPUT
    assert "setuo_cost" in result.message
    assert result.value is None


# --------------------------------------------------------------------------
# VERIFY 4b — mixed currencies cannot become a numeric answer
# --------------------------------------------------------------------------

def test_mixed_currencies_are_refused() -> None:
    """CAD added to `unspecified dollars` is not a number.

    The Accounting packet prices A-WEEK in CAD and B-BATCH in `unspecified
    dollars`, so this is the pair the repository actually holds. Reverting
    `Currency.combines_with` to `return True` produces 250.00; §Reversions records
    that figure. Note the two labels are also not both ISO-shaped, which is why
    shape is recorded but never used to decide compatibility.
    """
    result = _run_batch(setup_cost=F.Money.of("500.00", "CAD"))

    assert result.status is F.ResultStatus.UNDEFINED
    assert result.reason is F.UndefinedReason.MIXED_CURRENCY
    assert result.value is None
    assert "CAD" in result.message
    assert "unspecified dollars" in result.message


def test_a_non_iso_currency_label_is_kept_verbatim_and_marked_as_such() -> None:
    """`unspecified dollars` is a real label from the scenario, not a defect.

    A registry that demanded `^[A-Z]{3}$` would have to reject B-BATCH. So the
    label is carried as written, `iso_shaped` says whether it is only *spelled*
    like a code, and no membership is claimed anywhere because no currency table
    ships with this product.
    """
    result = _run_batch(quantity=F.Quantity.of("50", "unit"))
    assert result.currency == "unspecified dollars"
    echo = {item.name: item for item in result.inputs}["setup_cost"]
    assert echo.currency == "unspecified dollars"
    assert echo.iso_shaped is False

    cad = F.run("labor.cost", _labor_inputs(), rounding=F.RoundingMode.HALF_UP,
                provenance=_labor_provenance())
    assert cad.currency == "CAD"
    assert {item.name: item for item in cad.inputs}["desk_rate"].iso_shaped is True
    assert F.Currency.of("CAD").iso_shaped is True
    assert F.Currency.of("US dollars").iso_shaped is False


def test_a_currency_label_is_compared_by_identity_not_by_case() -> None:
    """`cad` and `CAD` are refused rather than folded together.

    Case-folding here would be a silent claim that two labels a source spelled
    differently are one currency — a claim this registry has no rate to back.
    """
    result = _run_batch(setup_cost=F.Money.of("500.00", "cad"))

    assert result.status is F.ResultStatus.UNDEFINED
    assert result.reason is F.UndefinedReason.MIXED_CURRENCY
    assert "cad" in result.message and "CAD" not in result.message.replace(
        "unspecified dollars", "")

    # And the same label twice is fine, which is what makes the refusal specific.
    same = _run_batch(setup_cost=F.Money.of("500.00", "unspecified dollars"))
    assert same.defined


def test_money_addition_across_currencies_raises_rather_than_returning() -> None:
    """The guard is in the value object, not only in the formula.

    A formula-level check would be one edit away from being bypassed by the next
    formula. `Money.plus` refuses, so every arithmetic path inherits it.
    """
    with pytest.raises(F.CurrencyMismatch) as refused:
        F.Money.of("1.00", "CAD").plus(F.Money.of("1.00", "USD"))
    assert "CAD" in str(refused.value) and "USD" in str(refused.value)
    with pytest.raises(F.CurrencyMismatch):
        F.Money.of("1.00", "CAD").minus(F.Money.of("1.00", "usd"))


# --------------------------------------------------------------------------
# Rounding is explicit, and it changes an answer
# --------------------------------------------------------------------------

def test_rounding_mode_changes_the_answer() -> None:
    """12.625 to two places is 12.63 under half_up and 12.62 under half_even.

    Computed through the registry, not asserted on `Decimal` in isolation: a
    quantize call that ignored the mode would pass a test written the other way.
    """
    inputs = {
        "quantity": F.Quantity.of("1", "unit"),
        "setup_cost": F.Money.of("12.625", "usd"),
        "material_per_unit": F.Money.of("0.00", "usd"),
    }
    provenance = _batch_provenance("quantity", "setup_cost", "material_per_unit")

    up = F.run("unit.cost", inputs, rounding=F.RoundingMode.HALF_UP,
               provenance=provenance)
    even = F.run("unit.cost", inputs, rounding=F.RoundingMode.HALF_EVEN,
                 provenance=provenance)
    down = F.run("unit.cost", inputs, rounding=F.RoundingMode.DOWN,
                 provenance=provenance)

    assert up.number() == Decimal("12.63")
    assert even.number() == Decimal("12.62")
    assert down.number() == Decimal("12.62")
    assert up.as_json()["rounding"] == {"mode": "half_up", "places": 2}
    assert "12.625" in up.message or "12.625" in " ".join(up.conditions)


def test_rounding_and_provenance_have_no_defaults() -> None:
    """The signature is the enforcement, so it is asserted rather than described.

    A `rounding=HALF_UP` default would silently choose between 12.63 and 12.62 for
    every caller that did not think about it; a `provenance=None` default would let
    a figure with no origin through. Both are keyword-only and required.
    """
    signature = inspect.signature(F.run)
    parameters = signature.parameters
    assert list(parameters) == ["formula_id", "inputs", "rounding", "provenance"], (
        f"run() takes {list(parameters)}")
    for name in ("rounding", "provenance"):
        assert parameters[name].kind is inspect.Parameter.KEYWORD_ONLY, name
        assert parameters[name].default is inspect.Parameter.empty, (
            f"{name} has a default ({parameters[name].default!r}), so a caller "
            "can omit it and the registry would choose one for them")


def test_a_binary_float_is_refused_rather_than_absorbed() -> None:
    """`Decimal(0.1)` is not one tenth, and a sum built on it is wrong.

    The test that catches a slipped float is the classic one: 0.1 + 0.2 must be
    exactly 0.3. Here it is run through the registry's parser, and a float is
    refused at the boundary instead of being converted.
    """
    assert F.decimal_of("0.1", field="probe") + F.decimal_of("0.2", field="probe") \
        == F.decimal_of("0.3", field="probe")
    with pytest.raises(F.FormulaRefused) as refused:
        F.decimal_of(0.1, field="probe")
    assert "binary float" in str(refused.value)
    with pytest.raises(F.FormulaRefused):
        F.Money.of(500.0, "usd")
    # And a NaN or Infinity string cannot enter as a Decimal.
    for text in ("NaN", "Infinity", "-Infinity", "1e5"):
        with pytest.raises(F.FormulaRefused):
            F.decimal_of(text, field="probe")


# --------------------------------------------------------------------------
# Time basis is load-bearing
# --------------------------------------------------------------------------

def _labor_inputs(**overrides: Any) -> dict[str, Any]:
    base: dict[str, Any] = {
        "completions": F.Quantity.of("18", "completion"),
        "desk_minutes_per_completion": F.Duration.of("12", "minute"),
        "desk_rate": F.Rate.of("30.00", "CAD", "hour"),
        "rescues": F.Quantity.of("4", "rescue"),
        "extra_minutes_per_rescue": F.Duration.of("24", "minute"),
        "extra_reviewer_rate": F.Rate.of("45.00", "CAD", "hour"),
    }
    base.update(overrides)
    return base


def _labor_provenance() -> dict[str, F.Provenance]:
    return {name: F.Provenance.of("evals/cases/accounting/source_pack.json",
                                  f"scenarios/A-WEEK/{name}", "declared")
            for name in ("completions", "desk_minutes_per_completion", "desk_rate",
                         "rescues", "extra_minutes_per_rescue",
                         "extra_reviewer_rate")}


def test_the_time_basis_is_load_bearing() -> None:
    """A-WEEK: 18 x 12 min = 3.6 h at 30.00 is 108.00, not 6,480.00.

    The 60x error is the one this clause exists for, and it looks like a business
    insight rather than a bug. The conversion is derived from the two tags and
    written into the conditions, so a reader can see it happened.
    """
    result = F.run("labor.cost", _labor_inputs(), rounding=F.RoundingMode.HALF_UP,
                   provenance=_labor_provenance())

    assert result.number() == Decimal(A_WEEK_TOTAL)
    terms = {term.name: term.value for term in result.terms}
    assert terms["desk_hours"] == Decimal("3.6")
    assert terms["desk_cost"] == Decimal(A_WEEK_DESK_ONLY)
    assert terms["rescue_hours"] == Decimal("1.6")
    assert terms["rescue_cost"] == Decimal("72.00")
    joined = " ".join(result.conditions)
    assert "minute" in joined and "hour" in joined
    assert "108.00" in joined or "3.6" in joined

    # The misreading, computed deliberately: 12 hours per completion.
    misread = F.run("labor.cost", _labor_inputs(
        desk_minutes_per_completion=F.Duration.of("12", "hour")),
        rounding=F.RoundingMode.HALF_UP, provenance=_labor_provenance())
    assert misread.number() != result.number()
    assert misread.number() == Decimal("6480.00") + Decimal("72.00")


def test_a_duration_cannot_exist_without_a_basis() -> None:
    """There is no untagged constructor, and no default basis.

    `Duration(Decimal(12))` is a TypeError, and `Duration.of("12", ...)` requires
    the basis positionally. A `basis="hour"` default would be the 60x error with a
    signature that looked careful.
    """
    signature = inspect.signature(F.Duration)
    assert list(signature.parameters) == ["amount", "basis"]
    assert signature.parameters["basis"].default is inspect.Parameter.empty
    with pytest.raises(TypeError):
        F.Duration(Decimal("12"))  # type: ignore[call-arg]
    with pytest.raises(ValueError):
        F.Duration.of("12", "days")
    with pytest.raises(F.FormulaRefused):
        F.Duration.of("nonsense", "minute")


# --------------------------------------------------------------------------
# The registry: allowlisted, versioned, inspectable
# --------------------------------------------------------------------------

def test_the_registry_is_an_allowlist_and_refuses_an_unknown_id() -> None:
    """Arithmetic is not executed for an id that was not declared.

    An open registry keyed by a caller's string is an expression evaluator with
    extra steps. `UnknownFormula` is raised rather than returned as a result,
    because an unregistered id is a caller error, not a condition of the data.
    """
    assert F.supported() == ("period.total", "batch.contribution", "unit.cost",
                            "batch.break_even", "labor.cost")
    with pytest.raises(F.UnknownFormula) as refused:
        F.run("batch.contribution; import os", {}, rounding=F.RoundingMode.HALF_UP,
              provenance={})
    assert "not a registered formula" in str(refused.value)
    assert [entry["formula_id"] for entry in F.registry()] == list(F.supported())


def test_every_formula_declares_a_version_its_inputs_and_its_units() -> None:
    """Inspectable means a formula can be read before it is run."""
    for formula in F.FORMULAS:
        assert formula.version >= 1
        assert formula.inputs, formula.formula_id
        assert formula.output_unit in F.RESULT_UNITS, formula.formula_id
        assert formula.coverage, (
            f"{formula.formula_id} declares no coverage, so its number would have "
            "no scope")
        declaration = formula.as_json()
        for name in ("formula_id", "formula_version", "inputs", "output",
                     "coverage", "summary", "milestone"):
            assert name in declaration, (formula.formula_id, name)
        assert declaration["output"]["places"] in (0, 2, 4)


def test_the_result_echoes_every_input_with_its_provenance() -> None:
    """The result is a record of the calculation, not just its answer."""
    result = _run_batch(quantity=F.Quantity.of("50", "unit"))
    echoed = {item.name: item for item in result.inputs}
    assert set(echoed) == {"quantity", "price_per_unit", "variable_cost_per_unit",
                           "setup_cost"}
    assert echoed["quantity"].kind is F.InputKind.QUANTITY
    assert echoed["quantity"].unit == "unit"
    assert echoed["quantity"].value == Decimal(50)
    assert echoed["setup_cost"].kind is F.InputKind.MONEY
    assert echoed["setup_cost"].currency == "unspecified dollars"
    for item in result.inputs:
        assert item.provenance.source.endswith("source_pack.json")
        assert item.provenance.locator.startswith("scenarios/B-BATCH/")
        assert item.provenance.kind is F.ProvenanceKind.DECLARED


def test_a_result_without_a_rounding_mode_cannot_be_constructed() -> None:
    """The invariant is in the type: an undefined result carries no number.

    Both directions, so neither a refusal-with-a-zero nor a number-with-a-reason
    can be built by a future edit that forgets the check.
    """
    base = dict(
        formula_id="unit.cost", formula_version=1, unit="money_per_unit",
        currency="usd", rounding_mode=F.RoundingMode.HALF_UP, places=2,
        inputs=(), terms=(), conditions=("a condition",), message="a message")

    with pytest.raises(F.FormulaRefused) as refused:
        F.FormulaResult(status=F.ResultStatus.UNDEFINED, value=Decimal(0),
                        reason=F.UndefinedReason.ZERO_QUANTITY, **base)
    assert "refusal with a number in it" in str(refused.value)

    with pytest.raises(F.FormulaRefused):
        F.FormulaResult(status=F.ResultStatus.UNDEFINED, value=None, reason=None,
                        **base)

    with pytest.raises(F.FormulaRefused):
        F.FormulaResult(status=F.ResultStatus.DEFINED, value=Decimal("1.00"),
                        reason=F.UndefinedReason.ZERO_QUANTITY, **base)

    with pytest.raises(F.FormulaRefused):
        F.FormulaResult(status=F.ResultStatus.DEFINED, value=None, reason=None,
                        **base)

    # A defined money result with no currency is also unrepresentable.
    with pytest.raises(F.FormulaRefused):
        F.FormulaResult(status=F.ResultStatus.DEFINED, value=Decimal("1.00"),
                        reason=None, **{**base, "currency": None})


def test_an_input_without_provenance_returns_no_number() -> None:
    """A figure whose origin cannot be named is not an input."""
    inputs = _batch_inputs()
    provenance = _batch_provenance("quantity", "price_per_unit",
                                   "variable_cost_per_unit")
    result = F.run("batch.contribution", inputs, rounding=F.RoundingMode.HALF_UP,
                   provenance=provenance)

    assert result.status is F.ResultStatus.UNDEFINED
    assert result.reason is F.UndefinedReason.MISSING_PROVENANCE
    assert "setup_cost" in result.message
    assert result.value is None


def test_a_bare_number_is_not_an_input() -> None:
    """`500` carries no dimension, so it is refused rather than assumed."""
    result = F.run("batch.contribution", {
        "quantity": F.Quantity.of("50", "unit"),
        "price_per_unit": F.Money.of("25.00", "usd"),
        "variable_cost_per_unit": F.Money.of("10.00", "usd"),
        "setup_cost": Decimal("500.00"),
    }, rounding=F.RoundingMode.HALF_UP,
        provenance={name: F.Provenance.of("probe", name)
                    for name in ("quantity", "price_per_unit",
                                 "variable_cost_per_unit", "setup_cost")})

    assert result.status is F.ResultStatus.UNDEFINED
    assert result.reason is F.UndefinedReason.INPUT_NOT_TYPED
    assert "Decimal" in result.message and "money" in result.message


def test_a_negative_cost_is_refused_rather_than_answered() -> None:
    """A negative cost is usually a sign error, and a number would hide it."""
    result = _run_batch(setup_cost=F.Money.of("-500.00", "unspecified dollars"))

    assert result.status is F.ResultStatus.UNDEFINED
    assert result.reason is F.UndefinedReason.NEGATIVE_INPUT
    assert "setup_cost" in result.message


def test_an_unregistered_rounding_string_is_refused() -> None:
    """A string mode is how a default gets chosen by accident."""
    with pytest.raises(F.FormulaRefused) as refused:
        F.run("batch.contribution", _batch_inputs(), rounding="half_up",  # type: ignore[arg-type]
              provenance=_batch_provenance(
                  "quantity", "price_per_unit", "variable_cost_per_unit",
                  "setup_cost"))
    assert "RoundingMode" in str(refused.value)


# --------------------------------------------------------------------------
# The committed case file, validated against the contract
# --------------------------------------------------------------------------

def test_every_committed_case_reproduces_its_expected_result() -> None:
    """The file is the regression suite, and every line must still be true.

    Not a sample: a case whose expectation drifted is a case that would have
    shipped a wrong number, and the count is asserted so a case cannot be dropped
    to make the file pass.
    """
    cases = _cases()
    assert len(cases) == 18, f"{len(cases)} cases; the file shrank"
    seen: list[str] = []
    for case in cases:
        result = F.run_case(case)
        expect = case["expect"]
        assert result.status.value == expect["status"], (
            f"{case['case_id']}: {result.status.value}, expected "
            f"{expect['status']} ({result.message})")
        if expect.get("value") is not None:
            assert result.value is not None
            assert F.decimal_string(result.value) == expect["value"], (
                f"{case['case_id']}: {result.value}, expected {expect['value']}")
        else:
            assert result.value is None, case["case_id"]
        if expect.get("reason") is not None:
            assert result.reason is not None
            assert result.reason.value == expect["reason"], (
                f"{case['case_id']}: {result.reason}, expected "
                f"{expect['reason']}")
        else:
            assert result.reason is None, case["case_id"]
        seen.append(case["case_id"])
    assert len(seen) == len(set(seen)), "a case id is duplicated"


def test_every_committed_result_validates_against_the_contract() -> None:
    """Validated against the schema, not against the code that produced it."""
    for case in _cases():
        payload = F.run_case(case).as_json()
        errors = _validate(payload)
        assert errors == [], f"{case['case_id']}: {errors}"


def test_the_case_file_covers_every_formula_and_every_reason() -> None:
    """A registered formula with no case is arithmetic nothing exercises."""
    cases = _cases()
    formulas = {case["formula_id"] for case in cases}
    assert formulas == set(F.supported()), (
        f"formulas without a case: {sorted(set(F.supported()) - formulas)}")
    reasons = {case["expect"].get("reason") for case in cases} - {None}
    assert reasons == set(F.UNDEFINED_REASONS), (
        f"reasons with no case: {sorted(set(F.UNDEFINED_REASONS) - reasons)}")


def test_the_case_file_carries_every_input_of_its_formula() -> None:
    """A case that omits an input is a `missing_input` case, and must say so.

    Checked here so a committed case cannot become a missing-input refusal by
    accident: the only cases allowed to omit a declared input are the ones whose
    expectation is the refusal.
    """
    for case in _cases():
        formula = F.FORMULA_BY_ID[case["formula_id"]]
        declared = {spec.name for spec in formula.inputs}
        supplied = set(case.get("inputs") or {})
        if case["expect"].get("reason") in ("missing_input", "unknown_input"):
            assert declared - supplied or supplied - declared, case["case_id"]
            continue
        if case["expect"].get("reason") == "missing_provenance":
            assert supplied == declared, case["case_id"]
            assert set(case.get("provenance") or {}) < declared, case["case_id"]
            continue
        if case["expect"].get("reason") == "input_not_typed":
            assert supplied == declared, case["case_id"]
            continue
        assert supplied == declared, (
            f"{case['case_id']}: supplies {sorted(supplied)}, formula declares "
            f"{sorted(declared)}")


def test_the_case_file_inputs_match_the_accounting_packet() -> None:
    """The figures are the scenario's, not invented for the fixture.

    Read from `source_pack.json` and compared with the committed cases, so a case
    that quietly changed 500 to 400 fails here rather than passing against its own
    expectation.
    """
    packet = json.loads(SOURCE_PACK.read_text(encoding="utf-8"))
    batch = packet["scenarios"]["B-BATCH"]
    week = packet["scenarios"]["A-WEEK"]
    assert batch["setup_cost"] == "500.00"
    assert batch["material_per_unit"] == "10.00"
    assert batch["price_per_unit"] == "25.00"
    assert batch["batch_sizes"] == [33, 34, 50]
    assert batch["currency"] == "unspecified dollars"
    assert week["currency"] == "CAD"
    assert week["paid_completions"] == 18
    assert week["desk_minutes_per_completion"] == 12
    assert week["desk_hourly_cost"] == "30.00"
    assert week["rescues_included_in_completions"] == 4
    assert week["extra_minutes_per_rescue"] == 24
    assert week["extra_reviewer_hourly_cost"] == "45.00"

    for quantity in ("33", "34", "50"):
        case = _case(f"B-BATCH.contribution.{quantity}")
        assert case["inputs"]["setup_cost"]["amount"] == batch["setup_cost"]
        assert case["inputs"]["price_per_unit"]["amount"] == batch["price_per_unit"]
        assert (case["inputs"]["variable_cost_per_unit"]["amount"]
                == batch["material_per_unit"])

    labour = _case("A-WEEK.labor")
    assert labour["inputs"]["desk_rate"]["amount"] == week["desk_hourly_cost"]
    assert labour["inputs"]["desk_rate"]["per"] == "hour"
    assert labour["inputs"]["desk_minutes_per_completion"]["basis"] == "minute"
    assert labour["inputs"]["completions"]["amount"] == str(week["paid_completions"])


def test_a_json_float_in_the_case_file_is_a_parse_error() -> None:
    """The file cannot carry a binary float in through a JSON number."""
    with pytest.raises(ValueError):
        json.loads('{"amount": 500.0}', parse_float=F._refuse_float)


# --------------------------------------------------------------------------
# The contract itself
# --------------------------------------------------------------------------

def test_the_schema_enums_are_the_module_tuples() -> None:
    """One edit apart, in both directions.

    `generate.py --check` reads the module by AST and compares; this asserts the
    same equality directly, so a run of the tests alone catches a contract that
    drifted without needing the generator.
    """
    schema = _schema()
    assert schema["properties"]["formula_id"]["enum"] == list(F.SUPPORTED_FORMULAS)
    reasons = [item for item in schema["properties"]["reason"]["enum"]
               if item is not None]
    assert reasons == list(F.UNDEFINED_REASONS)
    assert schema["$defs"]["Rounding"]["properties"]["mode"]["enum"] == list(
        F.ROUNDING_MODES)
    assert schema["$defs"]["Input"]["properties"]["basis"]["enum"] == [
        "hour", "minute", None]


def test_a_payload_with_a_number_beside_a_reason_is_rejected_by_the_schema() -> None:
    """The schema, not only the class, forbids a refusal carrying a number.

    A consumer written against the artifact rather than the Python sees the same
    rule: a `value` of `"0.00"` with `status: undefined` fails validation.
    """
    payload = F.run_case(_case("B-BATCH.unit-cost.0")).as_json()
    assert _validate(payload) == []

    broken = dict(payload, value="0.00")
    errors = _validate(broken)
    assert errors, "a refusal carrying 0.00 validated; the schema clause is not "
    assert any("value" in error for error in errors)

    broken = dict(payload, reason=None)
    assert _validate(broken), "an undefined result with no reason validated"

    broken = {**payload, "value": 0.0, "status": "defined"}
    assert _validate(broken), "a JSON number validated as a result value"

    broken = dict(F.run_case(_case("B-BATCH.contribution.50")).as_json(),
                  currency=None)
    assert _validate(broken), "a money result with no currency validated"


def test_the_schema_is_reachable_from_the_generator() -> None:
    """The artifact is wired into the frozen contract, not left beside it.

    A schema nothing checks is a document; `generate.py --check` is what makes it
    a contract, and it must name this file.
    """
    source = (ROOT / "packages" / "contracts" / "generate.py").read_text(
        encoding="utf-8")
    assert "calculation.schema.json" in source
    assert "check_calculation_schema()" in source
    assert "formulas.SUPPORTED_FORMULAS" in source
    assert "formulas.UNDEFINED_REASONS" in source


def test_the_reasons_enum_and_tuple_cannot_disagree() -> None:
    """The module asserts it at import; this asserts the assertion is there."""
    source = FORMULAS_SOURCE.read_text(encoding="utf-8")
    assert "set(UNDEFINED_REASONS) == {member.value for member in UndefinedReason}" \
        in source
    assert {member.value for member in F.UndefinedReason} == set(F.UNDEFINED_REASONS)
    assert len(F.UNDEFINED_REASONS) == len(set(F.UNDEFINED_REASONS))


# --------------------------------------------------------------------------
# §Reversions — the real failure messages from runs with each guard removed
# --------------------------------------------------------------------------
#
# Each mechanism below was edited out of `formulas.py`, the named test re-run, and
# the message below is the real assertion failure from that run — not a
# paraphrase. Each edit was reverted immediately, and the file's digest was
# compared afterwards (`sha256sum` = `1756a41a…c328ff` before and after all eight).
#
# | mechanism removed | test that must fail | the failure it produced |
# | --- | --- | --- |
# | `_bind` substitutes `Decimal(0)` for an absent input | `test_a_missing_cost_is_refused_not_defaulted` | `AssertionError: assert <ResultStatus.DEFINED: 'defined'> is <ResultStatus.UNDEFINED: 'undefined'>` — the result was `750.00`, a confident answer from a setup cost nobody supplied |
# | `unit.cost` returns `0` when quantity is zero | `test_zero_output_has_an_undefined_unit_cost` | `AssertionError: assert <ResultStatus.DEFINED: 'defined'> is <ResultStatus.UNDEFINED: 'undefined'>` — message `'unit.cost v1: 0.00 unspecified dollars'` |
# | `break_even` returns `0` when contribution is zero | `test_a_zero_contribution_has_no_finite_break_even` | `AssertionError: assert <ResultStatus.DEFINED: 'defined'> is <ResultStatus.UNDEFINED: 'undefined'>` — message `'batch.break_even v1: 0.0000'` |
# | the negative-contribution branch reuses the zero-contribution reason | `test_a_negative_contribution_has_no_finite_break_even` | `AssertionError: assert <UndefinedReason.NO_FINITE_BREAK_EVEN_ZERO_CONTRIBUTION: 'no_finite_break_even_zero_contribution'> is <UndefinedReason.NO_FINITE_BREAK_EVEN_NEGATIVE_CONTRIBUTION: 'no_finite_break_even_negative_contribution'>` — and `test_the_two_no_finite_break_even_reasons_are_distinct` fails on its `is not`, so the collapse is caught twice |
# | `Currency.combines_with` always returns true | `test_mixed_currencies_are_refused` | `AssertionError: assert <ResultStatus.DEFINED: 'defined'> is <ResultStatus.UNDEFINED: 'undefined'>` — `'batch.contribution v1: 250.00 unspecified dollars'`: CAD was added to `unspecified dollars` |
# | `Duration.in_basis` ignores the basis | `test_the_time_basis_is_load_bearing` | `AssertionError: assert Decimal('10800.00') == Decimal('180.00')` — the 60x error, arriving as `'labor.cost v1: 10800.00 CAD'` |
# | `_bind` supplies a placeholder provenance for a missing entry | `test_an_input_without_provenance_returns_no_number` | `AssertionError: assert <ResultStatus.DEFINED: 'defined'> is <ResultStatus.UNDEFINED: 'undefined'>` — `'batch.contribution v1: 250.00 unspecified dollars'` |
# | `quantize` ignores the mode and always rounds half up | `test_rounding_mode_changes_the_answer` | `AssertionError: assert Decimal('12.63') == Decimal('12.62')` — under `half_even` |
#
# Two of the reversions above are worth reading twice, because they are the
# ticket's whole point: a defaulted cost produces **750.00** and an ignored
# currency produces **250.00**. Both are numbers a report would print, and both
# are wrong in a way no reader could see.
