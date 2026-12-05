"""M6.1 — execute typed, inspectable formulas, or refuse with a reason.

What "typed" buys, in this module
---------------------------------

A number is not an answer. `500` is not money, `12` is not a duration and `33` is
not a batch until something says so, and the one failure this ticket exists to
prevent is a confident number that was never entitled to exist. So every input
here is a **value object with its dimension welded on**:

* `Money(amount, currency)` — a `Decimal` and a currency label. `Currency` is a
  label, not an ISO code: see *Currencies are labels* below;
* `Quantity(amount, unit, whole)` — a count or an amount, with its unit and
  whether the dimension admits fractions;
* `Duration(amount, basis)` — a span tagged `hour` or `minute`. There is no
  constructor for an untagged span and no default basis, so "12" cannot become
  twelve hours by omission;
* `Rate(amount, currency, per)` — money per unit of time, with the time basis
  required. `Rate.cost_over(duration)` is the only multiplication, and it
  converts *through* the tags, recording the conversion in the result's
  conditions;
* `Provenance(source, locator, kind)` — where the number came from, required for
  every input. A figure with no provenance is a figure nobody can check;
* `RoundingMode` — a required call-site argument. Not a default, because a
  default here silently chooses between `20.00` and `20.01`.

The registry is an **allowlist**: five formulas, each with a declared version, a
declared input list and a declared output dimension. An id that is not in
`SUPPORTED_FORMULAS` raises `UnknownFormula` — a caller error, not a data
condition — and no code path computes anything from a formula object that was not
registered at import.

The four refusals
-----------------

Each is a **typed result**, never an exception string, an infinity or a zero.

1. **Zero output has undefined unit cost.** `unit.cost` over `quantity = 0`
   returns `undefined` with reason `zero_quantity`, and the message names the
   denominator. Division by zero is undefined; `0.00` would be a cost per unit of
   nothing, and `Infinity` would be a number a display would happily format.
2. **Positive setup with nonpositive per-unit contribution has no finite
   break-even.** With `setup > 0` and `contribution <= 0` there is no quantity at
   which the setup is recovered — and the two cases are told apart:
   `no_finite_break_even_zero_contribution` (every unit returns nothing, so the
   setup is never recovered) and `no_finite_break_even_negative_contribution`
   (every unit digs deeper, so the gap grows with volume). Collapsing them into
   one reason would lose the only actionable difference between them.
3. **A missing cost cannot silently become a numeric answer.** `_bind` builds the
   bound arguments only from keys that are present. A required input that is
   absent produces `missing_input` naming every absent field, and the result has
   `value = None`. There is no `dict.get(name, 0)` anywhere in this file and no
   input has a default value: the registry has **no optional inputs at all**, so a
   caller who means zero says zero.
4. **Mixed currencies cannot silently become a numeric answer.** `Money.plus` and
   `Money.minus` raise `CurrencyMismatch` when the labels differ, and `run()`
   converts that into `mixed_currency` naming both labels. CAD against
   `unspecified dollars` is refused exactly as CAD against USD is.

Rounding is explicit, and it is load-bearing
-------------------------------------------

`run()` requires `rounding=` with no default. Money is quantized to the formula's
declared `places` (2 for money, 4 for a break-even quantity, 0 for a whole-unit
count) with the caller's mode. The mode changes results at a half: `12.625` to two
places is `12.63` under `half_up` and `12.62` under `half_even`, and
`test_rounding_mode_changes_the_answer` computes both through the registry rather
than asserting the `Decimal` behaviour in isolation.

Time basis is enforced by construction
--------------------------------------

The A-WEEK scenario's desk cost is `30.00` per hour against `12` minutes per
completion. Read as hours, 18 completions cost `6480.00`; read as minutes, `108.00`
— a 60× error that looks like a business insight. `Duration` carries its own
basis and `Rate.cost_over` converts with the factor the tags imply, writing
"12 minute(s) -> 0.2 hour(s) at 60 minutes per hour" into the result's
conditions. So the conversion is visible, and the wrong reading is not expressible
without writing `Duration(12, "hour")` — a typed lie rather than a typo, and the
input echo shows it.

Currencies are labels, and that is the honest type
--------------------------------------------------

The Accounting packet prices A-WEEK in `CAD` and B-BATCH in `unspecified dollars`.
A registry that insisted on `^[A-Z]{3}$` would have to reject the scenario the
gate is built on, and one that coerced the label to a default would be inventing a
unit. So `Currency` carries the label the source wrote, plus `iso_shaped` — true
only when the label has the *shape* of an ISO-4217 code. Shape is not membership:
no currency table ships here, so nothing claims `CAD` is a real code. Two labels
combine only when they are **identical after stripping surrounding whitespace**,
never case-folded. That is stricter than a lookup table and cannot drift: a
mistyped code can never merge with a real one, and `cad` against `CAD` is refused
rather than guessed at.

The arithmetic gate, verified by hand before this file existed
-------------------------------------------------------------

| quantity | contribution 25 − 10 | 33 units         | 34 units        | 50 units         |
| -------- | -------------------- | ---------------- | --------------- | ---------------- |
| q × 15 − 500 | 15               | **−5.00**        | **+10.00**      | **+250.00**      |

break-even `500 / 15 = 33.333…` so the first whole unit is **34**; unit cost at 50
is `(500 + 50 × 10) / 50 = 20.00`. The implementation is required to agree with
those; if it does not, the implementation is wrong.

Proof by reversion
------------------

Each mechanism below was removed, the named test re-run, and the real failure
message recorded in `test_m6_1.py` §Reversions. The file was restored after each.

| mechanism removed | test that must fail |
| --- | --- |
| `_bind` substitutes `Decimal(0)` for an absent input | `test_a_missing_cost_is_refused_not_defaulted` |
| `unit.cost` returns `0` when quantity is zero | `test_zero_output_has_an_undefined_unit_cost` |
| `break_even` returns `0` when contribution is nonpositive | `test_a_nonpositive_contribution_has_no_finite_break_even` |
| `Currency.combines_with` always returns true | `test_mixed_currencies_are_refused` |
| `Rate.cost_over` ignores the duration's basis | `test_the_time_basis_is_load_bearing` |
| `_bind` skips the provenance requirement | `test_an_input_without_provenance_returns_no_number` |

Run it
------

    env -u PYTHONPATH uv run --project services/api python services/api/axiom/simulation/formulas.py
"""

from __future__ import annotations

import argparse
import json
import re
import sys
from dataclasses import dataclass
from decimal import ROUND_DOWN, ROUND_HALF_EVEN, ROUND_HALF_UP, Decimal
from enum import StrEnum
from pathlib import Path
from typing import Any, Callable, Mapping, Sequence

SCHEMA_VERSION = 1

HERE = Path(__file__).resolve()
ROOT = HERE.parents[4]
DEFAULT_CASES = ROOT / "evals" / "economics" / "formula_cases.jsonl"

#: The closed set of reasons a metric can be undefined. Declared as a tuple of
#: literals so `packages/contracts/generate.py` can read it by AST and compare it
#: with `calculation.schema.json`'s `reason` enum — the same trick M5.5 uses for
#: `resolve.STOP_REASONS`, so a reason added here and not to the contract (or the
#: reverse) is a contract failure rather than a schema that permits a string
#: nothing computes.
UNDEFINED_REASONS: tuple[str, ...] = (
    "missing_input",
    "unknown_input",
    "input_not_typed",
    "missing_provenance",
    "negative_input",
    "non_integer_quantity",
    "mixed_currency",
    "zero_quantity",
    "no_finite_break_even_zero_contribution",
    "no_finite_break_even_negative_contribution",
)

#: The rounding modes this registry will execute. `down` is present because
#: truncation is a real policy for a conservative floor; `half_up` and
#: `half_even` are the two that disagree at a half and therefore must both exist.
ROUNDING_MODES: tuple[str, ...] = ("half_up", "half_even", "down")

#: The dimensions a result can carry. A result whose unit is not one of these
#: does not exist, because a display has to know whether to prefix a currency.
RESULT_UNITS: tuple[str, ...] = ("money", "money_per_unit", "quantity")

#: A decimal literal: no exponent, no thousands separator, no sign in the middle.
#: `NaN` and `Infinity` fail it, which is the point — `Decimal("NaN")` propagates
#: through every comparison as false and would silently poison a result.
_DECIMAL = re.compile(r"^-?(?:0|[1-9][0-9]*)(?:\.[0-9]+)?$")

#: An ISO-4217 code has three uppercase letters. This checks *shape* only; see the
#: module docstring on why no currency table ships here.
_ISO_SHAPE = re.compile(r"^[A-Z]{3}$")


# --------------------------------------------------------------------------
# Errors and states
# --------------------------------------------------------------------------

class FormulaRefused(RuntimeError):
    """A call that cannot produce a result, as opposed to a metric being undefined."""


class TypedInputRefused(FormulaRefused):
    """An input value that cannot exist, carrying the reason the registry reports.

    A value object can refuse at construction (a fractional batch size, a blank
    currency). When that happens while decoding a committed case, the refusal is
    still a *typed result*: `run_case()` turns this into an undefined result with
    this reason instead of letting the exception escape into a caller's log.
    """

    def __init__(self, reason: "UndefinedReason", message: str) -> None:
        super().__init__(message)
        self.reason = reason
        self.message = message


class UnknownFormula(FormulaRefused):
    """An id that is not on the allowlist. A caller error, never a data condition."""


class CurrencyMismatch(FormulaRefused):
    """Two amounts in different currencies met an operation that adds them."""

    def __init__(self, left: str, right: str, operation: str) -> None:
        super().__init__(
            f"cannot {operation} {left!r} and {right!r}: an amount in one currency "
            "is not an amount in another, and converting would need a rate this "
            "registry does not have")
        self.left = left
        self.right = right
        self.operation = operation


class FormulaResultRefused(FormulaRefused):
    """A caller asked an undefined result for its number."""

    def __init__(self, formula_id: str, reason: UndefinedReason, message: str) -> None:
        super().__init__(f"{formula_id} is undefined ({reason}): {message}")
        self.formula_id = formula_id
        self.reason = reason
        self.message = message


class ResultStatus(StrEnum):
    """Whether a result carries a number. Two values, and `undefined` has none."""

    DEFINED = "defined"
    UNDEFINED = "undefined"


class UndefinedReason(StrEnum):
    """Why a metric is undefined. One member per reason in `UNDEFINED_REASONS`."""

    MISSING_INPUT = "missing_input"
    UNKNOWN_INPUT = "unknown_input"
    INPUT_NOT_TYPED = "input_not_typed"
    MISSING_PROVENANCE = "missing_provenance"
    NEGATIVE_INPUT = "negative_input"
    NON_INTEGER_QUANTITY = "non_integer_quantity"
    MIXED_CURRENCY = "mixed_currency"
    ZERO_QUANTITY = "zero_quantity"
    NO_FINITE_BREAK_EVEN_ZERO_CONTRIBUTION = "no_finite_break_even_zero_contribution"
    NO_FINITE_BREAK_EVEN_NEGATIVE_CONTRIBUTION = (
        "no_finite_break_even_negative_contribution")


class RoundingMode(StrEnum):
    """How a Decimal is cut to the formula's declared number of places."""

    HALF_UP = "half_up"
    HALF_EVEN = "half_even"
    DOWN = "down"


class TimeBasis(StrEnum):
    """The basis a duration is measured in and a rate is charged per."""

    HOUR = "hour"
    MINUTE = "minute"


class InputKind(StrEnum):
    """The typed dimensions a formula can declare. Nothing untyped is accepted."""

    MONEY = "money"
    QUANTITY = "quantity"
    DURATION = "duration"
    RATE = "rate"


class ProvenanceKind(StrEnum):
    """How the figure came to exist. `declared` is an assumption, said out loud."""

    MEASURED = "measured"
    DECLARED = "declared"
    DERIVED = "derived"


# The enum and the tuple must be one edit apart, in both directions.
assert set(UNDEFINED_REASONS) == {member.value for member in UndefinedReason}, (
    "UNDEFINED_REASONS and UndefinedReason disagree; the contract check reads the "
    "tuple and the code produces the enum")
assert tuple(member.value for member in RoundingMode) == ROUNDING_MODES
assert tuple(member.value for member in TimeBasis) == ("hour", "minute")

_ROUNDING: dict[RoundingMode, str] = {
    RoundingMode.HALF_UP: ROUND_HALF_UP,
    RoundingMode.HALF_EVEN: ROUND_HALF_EVEN,
    RoundingMode.DOWN: ROUND_DOWN,
}

#: Minutes in each basis, used to convert one to the other. The factor lives here
#: and nowhere else: a second copy is how a 60 becomes a 24.
_MINUTES_PER_BASIS: dict[TimeBasis, Decimal] = {
    TimeBasis.HOUR: Decimal(60),
    TimeBasis.MINUTE: Decimal(1),
}


def decimal_of(value: Any, *, field: str) -> Decimal:
    """Parse a decimal, and refuse a binary float rather than absorb its error.

    `Decimal(0.1)` is 0.1000000000000000055511151231257827; every sum built on one
    carries that. A float reaching this registry is a caller mistake, so it is
    named instead of converted.
    """
    if isinstance(value, bool):
        raise FormulaRefused(f"{field}: a boolean is not a quantity")
    if isinstance(value, float):
        raise FormulaRefused(
            f"{field}: {value!r} is a binary float. Money and quantities are "
            "Decimal or a decimal string; Decimal(0.1) is not one tenth and a "
            "sum built on it is wrong in the last places where rounding happens")
    if isinstance(value, Decimal):
        parsed = value
    elif isinstance(value, int):
        parsed = Decimal(value)
    elif isinstance(value, str):
        text = value.strip()
        if not _DECIMAL.match(text):
            raise FormulaRefused(
                f"{field}: {value!r} is not a decimal literal (digits, an optional "
                "single decimal point, an optional leading minus)")
        parsed = Decimal(text)
    else:
        raise FormulaRefused(
            f"{field}: expected a Decimal, an int or a decimal string, got "
            f"{type(value).__name__}")
    if not parsed.is_finite():
        raise FormulaRefused(f"{field}: {value!r} is not a finite number")
    return parsed


def quantize(value: Decimal, places: int, mode: RoundingMode) -> Decimal:
    """Cut a Decimal to `places` with the caller's mode, exactly."""
    if places < 0 or places > 12:
        raise FormulaRefused(f"places must be 0..12, got {places}")
    exponent = Decimal(1).scaleb(-places)
    return value.quantize(exponent, rounding=_ROUNDING[mode])


def decimal_string(value: Decimal) -> str:
    """A Decimal as JSON carries it: exact, plain, never a float.

    `format(value, "f")` keeps trailing zeros (`20.00`) and never produces an
    exponent, so a consumer parsing it back gets the same Decimal.
    """
    return format(value, "f")


# --------------------------------------------------------------------------
# Typed values
# --------------------------------------------------------------------------

@dataclass(frozen=True)
class Currency:
    """A currency label, with the shape of an ISO code recorded but not assumed.

    `iso_shaped` is a fact about the spelling, not membership in ISO-4217. Two
    currencies combine only when their labels are identical after stripping
    surrounding whitespace — deliberately not case-folded, because folding would
    merge two labels the source spelled differently and this registry has no
    authority to decide they are the same money.
    """

    label: str
    iso_shaped: bool

    def __post_init__(self) -> None:
        if not self.label.strip():
            raise FormulaRefused("a currency label cannot be blank")
        if self.label != self.label.strip():
            raise FormulaRefused(
                f"currency {self.label!r} has surrounding whitespace; strip it at "
                "the call site so two labels that look alike cannot differ")

    @classmethod
    def of(cls, label: str) -> "Currency":
        if not isinstance(label, str):
            raise FormulaRefused(
                f"a currency label is a string, got {type(label).__name__}")
        text = label.strip()
        if not text:
            raise FormulaRefused("a currency label cannot be blank")
        return cls(label=text, iso_shaped=bool(_ISO_SHAPE.match(text)))

    def combines_with(self, other: "Currency") -> bool:
        """Identical label, and nothing else. Shape is never consulted."""
        return self.label == other.label

    def as_json(self) -> dict[str, Any]:
        return {"label": self.label, "iso_shaped": self.iso_shaped}


@dataclass(frozen=True)
class Money:
    """An amount in one currency. Addition across currencies raises."""

    amount: Decimal
    currency: Currency

    @classmethod
    def of(cls, amount: Any, currency: str | Currency) -> "Money":
        return cls(amount=decimal_of(amount, field="money"),
                   currency=currency if isinstance(currency, Currency)
                   else Currency.of(currency))

    def _check(self, other: "Money", operation: str) -> None:
        if not self.currency.combines_with(other.currency):
            raise CurrencyMismatch(self.currency.label, other.currency.label,
                                   operation)

    def plus(self, other: "Money") -> "Money":
        self._check(other, "add")
        return Money(self.amount + other.amount, self.currency)

    def minus(self, other: "Money") -> "Money":
        self._check(other, "subtract")
        return Money(self.amount - other.amount, self.currency)

    def times(self, factor: Decimal) -> "Money":
        return Money(self.amount * factor, self.currency)

    def __str__(self) -> str:
        return f"{decimal_string(self.amount)} {self.currency.label}"


@dataclass(frozen=True)
class Quantity:
    """A count or an amount, with its unit and whether fractions are allowed."""

    amount: Decimal
    unit: str
    whole: bool = True

    def __post_init__(self) -> None:
        if self.whole and self.amount != self.amount.to_integral_value():
            raise FormulaRefused(
                f"{decimal_string(self.amount)} {self.unit} is not a whole "
                "quantity, and this dimension does not admit fractions")
        if not self.unit.strip():
            raise FormulaRefused("a quantity needs a unit; 'units' is a unit")

    @classmethod
    def of(cls, amount: Any, unit: str = "unit", *, whole: bool = True) -> "Quantity":
        parsed = decimal_of(amount, field=f"quantity[{unit}]")
        if whole and parsed != parsed.to_integral_value():
            # A batch size of 33.5 units is not a smaller batch; it is a figure
            # that does not describe anything. Truncating it to 33 would answer a
            # question nobody asked, so it is refused with its own reason.
            raise TypedInputRefused(
                UndefinedReason.NON_INTEGER_QUANTITY,
                f"{decimal_string(parsed)} {unit}(s) is not a whole quantity, and "
                f"this dimension does not admit fractions (whole=True). A count "
                "is a count")
        return cls(amount=parsed, unit=unit, whole=whole)

    def __str__(self) -> str:
        return f"{decimal_string(self.amount)} {self.unit}"


@dataclass(frozen=True)
class Duration:
    """A span of time, tagged with its basis. There is no untagged constructor.

    Both fields are required and neither has a default: `Duration(12, TimeBasis
    .HOUR)` and `Duration(12, TimeBasis.MINUTE)` are different spans, and the only
    way to get the second is to say so.
    """

    amount: Decimal
    basis: TimeBasis

    @classmethod
    def of(cls, amount: Any, basis: str | TimeBasis) -> "Duration":
        parsed = TimeBasis(basis) if isinstance(basis, str) else basis
        return cls(amount=decimal_of(amount, field=f"duration[{parsed.value}]"),
                   basis=parsed)

    def in_basis(self, basis: TimeBasis) -> tuple[Decimal, str]:
        """This span measured in `basis`, with a sentence saying how.

        The conversion is not silent: the sentence goes into the result's
        conditions, so a reader sees that 12 minutes became 0.2 hours. The factor
        is `minutes_in_self / minutes_in_target`, derived from the two tags — 12
        minutes is `12 x 1 / 60 = 0.2` hours, never 720.
        """
        if self.basis is basis:
            return self.amount, (
                f"{decimal_string(self.amount)} {self.basis.value}(s) already in "
                f"{basis.value}(s)")
        converted = (self.amount * _MINUTES_PER_BASIS[self.basis]
                     / _MINUTES_PER_BASIS[basis])
        return converted, (
            f"{decimal_string(self.amount)} {self.basis.value}(s) -> "
            f"{decimal_string(converted.normalize())} {basis.value}(s) at "
            f"{decimal_string(_MINUTES_PER_BASIS[basis])} "
            f"{self.basis.value}(s) per {basis.value}")

    def __str__(self) -> str:
        return f"{decimal_string(self.amount)} {self.basis.value}(s)"


@dataclass(frozen=True)
class Rate:
    """Money per unit of time, with the basis required.

    `cost_over` is the only place a rate meets a duration, so the conversion
    factor is derived from the two tags rather than supplied by a caller.
    """

    amount: Decimal
    currency: Currency
    per: TimeBasis

    @classmethod
    def of(cls, amount: Any, currency: str | Currency,
           per: str | TimeBasis) -> "Rate":
        parsed = TimeBasis(per) if isinstance(per, str) else per
        return cls(amount=decimal_of(amount, field=f"rate[{parsed.value}]"),
                   currency=currency if isinstance(currency, Currency)
                   else Currency.of(currency),
                   per=parsed)

    def cost_over(self, duration: Duration) -> tuple[Money, str]:
        hours_or_minutes, sentence = duration.in_basis(self.per)
        return Money(self.amount * hours_or_minutes, self.currency), sentence

    def __str__(self) -> str:
        return (f"{decimal_string(self.amount)} {self.currency.label} per "
                f"{self.per.value}")


@dataclass(frozen=True)
class Provenance:
    """Where a number came from, in a form a reader can follow.

    `source` is a path or a document id, `locator` is a pointer inside it, and
    `kind` says whether the figure was measured, declared as an assumption, or
    derived from other figures. There is no default and no blank: a figure whose
    origin cannot be named is a figure nobody can check, and the registry returns
    `missing_provenance` rather than a number built on it.
    """

    source: str
    locator: str
    kind: ProvenanceKind

    def __post_init__(self) -> None:
        for name in ("source", "locator"):
            if not str(getattr(self, name)).strip():
                raise FormulaRefused(f"provenance needs a non-blank {name}")

    @classmethod
    def of(cls, source: str, locator: str,
           kind: str | ProvenanceKind = ProvenanceKind.DECLARED) -> "Provenance":
        return cls(source=source, locator=locator,
                   kind=kind if isinstance(kind, ProvenanceKind)
                   else ProvenanceKind(kind))

    def as_json(self) -> dict[str, Any]:
        return {"source": self.source, "locator": self.locator,
                "kind": self.kind.value}


# --------------------------------------------------------------------------
# Input declarations
# --------------------------------------------------------------------------

@dataclass(frozen=True)
class InputSpec:
    """One declared input: its name, its typed kind, and what it means."""

    name: str
    kind: InputKind
    description: str

    def as_json(self) -> dict[str, Any]:
        return {"name": self.name, "kind": self.kind.value,
                "description": self.description}


@dataclass(frozen=True)
class InputEcho:
    """One input as the result reports it, including where it came from.

    Every field is always present so a consumer can read the echo without
    branching on the kind; `unit`, `currency` and `basis` are null where the
    dimension does not apply. `iso_shaped` records that a currency label is
    *spelled* like an ISO-4217 code and nothing more — no currency table ships
    with this product, so membership is not claimed.
    """

    name: str
    kind: InputKind
    value: Decimal
    unit: str | None
    currency: str | None
    basis: str | None
    provenance: Provenance
    iso_shaped: bool | None

    def as_json(self) -> dict[str, Any]:
        return {
            "name": self.name,
            "kind": self.kind.value,
            "value": decimal_string(self.value),
            "unit": self.unit,
            "currency": self.currency,
            "basis": self.basis,
            "iso_shaped": self.iso_shaped,
            "provenance": self.provenance.as_json(),
        }


@dataclass(frozen=True)
class Term:
    """One intermediate figure, named. This is what "inspectable" means.

    A result that says `250.00` and nothing else cannot be argued with. The terms
    are the arithmetic: contribution per unit, gross contribution, setup, the
    converted hours. Only a defined result carries any.
    """

    name: str
    value: Decimal
    unit: str
    currency: str | None = None

    def as_json(self) -> dict[str, Any]:
        return {"name": self.name, "value": decimal_string(self.value),
                "unit": self.unit, "currency": self.currency}


# --------------------------------------------------------------------------
# The result
# --------------------------------------------------------------------------

@dataclass(frozen=True)
class FormulaResult:
    """A formula's answer, or its typed refusal to give one.

    The invariant is in `__post_init__` and it is the whole design: an
    `UNDEFINED` result has **no number anywhere** — `value` is `None`, `terms` is
    empty — and a `DEFINED` result has no reason. There is no field that could
    hold a plausible `0` beside a reason, which is the failure mode the ticket
    names: a numeric field on a refusal is a number somebody eventually prints.
    """

    formula_id: str
    formula_version: int
    status: ResultStatus
    unit: str
    currency: str | None
    value: Decimal | None
    rounding_mode: RoundingMode
    places: int
    inputs: tuple[InputEcho, ...]
    terms: tuple[Term, ...]
    conditions: tuple[str, ...]
    reason: UndefinedReason | None
    message: str

    def __post_init__(self) -> None:
        if not self.message.strip():
            raise FormulaRefused(
                f"{self.formula_id}: a result with no message is indistinguishable "
                "from a default")
        if not self.conditions:
            raise FormulaRefused(
                f"{self.formula_id}: a result must carry the conditions it was "
                "computed under; an unconditional number is a number without a "
                "scope")
        if self.unit not in RESULT_UNITS:
            raise FormulaRefused(
                f"{self.formula_id}: result unit {self.unit!r} is not one of "
                f"{list(RESULT_UNITS)}")
        if self.status is ResultStatus.UNDEFINED:
            if self.value is not None:
                raise FormulaRefused(
                    f"{self.formula_id}: an undefined result carries a value "
                    f"({decimal_string(self.value)}); a refusal with a number in it "
                    "is the one thing this ticket forbids")
            if self.reason is None:
                raise FormulaRefused(
                    f"{self.formula_id}: an undefined result must name its reason")
            if self.terms:
                raise FormulaRefused(
                    f"{self.formula_id}: an undefined result carries terms; an "
                    "intermediate figure is still a figure")
        else:
            if self.value is None:
                raise FormulaRefused(f"{self.formula_id}: a defined result has no value")
            if self.reason is not None:
                raise FormulaRefused(
                    f"{self.formula_id}: a defined result carries a reason "
                    f"({self.reason}); the two are exclusive")
        if self.status is ResultStatus.DEFINED and self.unit.startswith("money") \
                and not self.currency:
            # Only a defined money result must name its currency. An undefined one
            # may have no money input at all (every input was absent), and forcing
            # a label there would invent the very thing the refusal is about.
            raise FormulaRefused(
                f"{self.formula_id}: a money result must name its currency")

    @property
    def defined(self) -> bool:
        return self.status is ResultStatus.DEFINED

    def number(self) -> Decimal:
        """The value, or a raise. The only path from a result to a number.

        Mirrors `ablation.Attribution.claim()`: a caller that wants a figure has
        to go through the check, so there is no code path that formats a number
        while skipping the reason.
        """
        if self.status is not ResultStatus.DEFINED or self.value is None:
            raise FormulaResultRefused(self.formula_id,
                                       self.reason or UndefinedReason.MISSING_INPUT,
                                       self.message)
        return self.value

    def as_json(self) -> dict[str, Any]:
        return {
            "schema_version": SCHEMA_VERSION,
            "formula_id": self.formula_id,
            "formula_version": self.formula_version,
            "status": self.status.value,
            "unit": self.unit,
            "currency": self.currency,
            "value": None if self.value is None else decimal_string(self.value),
            "rounding": {"mode": self.rounding_mode.value, "places": self.places},
            "inputs": [item.as_json() for item in self.inputs],
            "terms": [term.as_json() for term in self.terms],
            "conditions": list(self.conditions),
            "reason": None if self.reason is None else self.reason.value,
            "message": self.message,
        }


# --------------------------------------------------------------------------
# Internal control flow
# --------------------------------------------------------------------------

class _Undefined(Exception):
    """Raised inside a `compute` when the metric has no value. Typed at the edge."""

    def __init__(self, reason: UndefinedReason, message: str) -> None:
        super().__init__(message)
        self.reason = reason
        self.message = message


@dataclass(frozen=True)
class _Outcome:
    value: Decimal
    unit: str
    currency: Currency | None
    terms: tuple[Term, ...]


@dataclass(frozen=True)
class Formula:
    """One registered formula: its declared interface and its arithmetic."""

    formula_id: str
    version: int
    milestone: str
    summary: str
    inputs: tuple[InputSpec, ...]
    output_unit: str
    output_places: int
    #: The conditions the arithmetic assumes, stated on every result. They are not
    #: decoration: a contribution figure is only a contribution under the coverage
    #: the scenario declares, and a reader has to see that scope next to the number.
    coverage: tuple[str, ...]
    compute: Callable[[Mapping[str, Any], RoundingMode, list[str]], _Outcome]

    def as_json(self) -> dict[str, Any]:
        return {
            "formula_id": self.formula_id,
            "formula_version": self.version,
            "milestone": self.milestone,
            "summary": self.summary,
            "inputs": [item.as_json() for item in self.inputs],
            "output": {"unit": self.output_unit, "places": self.output_places,
                       "currency": self.output_unit.startswith("money")},
            "coverage": list(self.coverage),
        }


# --------------------------------------------------------------------------
# The three ticket formulas, plus the A-WEEK labour formula that makes the
# time basis load-bearing
# --------------------------------------------------------------------------

def _require_non_negative(*values: tuple[str, Decimal]) -> None:
    for name, amount in values:
        if amount < 0:
            raise _Undefined(
                UndefinedReason.NEGATIVE_INPUT,
                f"{name} is {decimal_string(amount)}, which is negative. This "
                "formula's domain is non-negative amounts: a negative cost is "
                "usually a sign error, and answering with a number would hide it")


def _compute_contribution(bound: Mapping[str, Any], rounding: RoundingMode,
                          conditions: list[str]) -> _Outcome:
    """q × (price − variable) − setup. The ticket's -5 / +10 / +250."""
    price: Money = bound["price_per_unit"]
    variable: Money = bound["variable_cost_per_unit"]
    setup: Money = bound["setup_cost"]
    quantity: Quantity = bound["quantity"]
    _require_non_negative(("setup_cost", setup.amount),
                          ("price_per_unit", price.amount),
                          ("variable_cost_per_unit", variable.amount),
                          ("quantity", quantity.amount))
    per_unit = price.minus(variable)
    gross = per_unit.times(quantity.amount)
    contribution = gross.minus(setup)
    conditions.append(
        f"{decimal_string(quantity.amount)} {quantity.unit}(s) x "
        f"({decimal_string(price.amount)} - {decimal_string(variable.amount)}) - "
        f"{decimal_string(setup.amount)} in {setup.currency.label}")
    return _Outcome(
        value=contribution.amount, unit="money", currency=contribution.currency,
        terms=(
            Term("contribution_per_unit", per_unit.amount, "money_per_unit",
                 price.currency.label),
            Term("gross_contribution", gross.amount, "money", price.currency.label),
            Term("setup_cost", setup.amount, "money", setup.currency.label),
        ))


def _compute_unit_cost(bound: Mapping[str, Any], rounding: RoundingMode,
                       conditions: list[str]) -> _Outcome:
    """(setup + material × q) / q. Undefined at q = 0, and 0 is not the answer."""
    setup: Money = bound["setup_cost"]
    material: Money = bound["material_per_unit"]
    quantity: Quantity = bound["quantity"]
    _require_non_negative(("setup_cost", setup.amount),
                          ("material_per_unit", material.amount),
                          ("quantity", quantity.amount))
    if quantity.amount == 0:
        # The refusal names the denominator, because "undefined" without the
        # divisor is a shrug rather than a finding.
        raise _Undefined(
            UndefinedReason.ZERO_QUANTITY,
            f"unit cost divides by quantity, and quantity is 0 "
            f"{quantity.unit}(s). A cost per unit of nothing is undefined: 0.00 "
            "would claim the batch was free and an infinity is not a number a "
            "ledger can hold")
    total = material.times(quantity.amount).plus(setup)
    per_unit = total.amount / quantity.amount
    conditions.append(
        f"({decimal_string(setup.amount)} + {decimal_string(material.amount)} x "
        f"{decimal_string(quantity.amount)}) / {decimal_string(quantity.amount)} = "
        f"{decimal_string(total.amount)} / {decimal_string(quantity.amount)} in "
        f"{setup.currency.label}")
    return _Outcome(
        value=per_unit, unit="money_per_unit", currency=total.currency,
        terms=(
            Term("total_cost", total.amount, "money", total.currency.label),
            Term("quantity", quantity.amount, "quantity", None),
        ))


def _compute_break_even(bound: Mapping[str, Any], rounding: RoundingMode,
                        conditions: list[str]) -> _Outcome:
    """setup / (price − variable), and the first whole unit that clears it.

    Two refusals live here and they are deliberately distinct. `setup == 0` is
    defined: break-even is 0 units, already recovered. With `setup > 0` and
    contribution `<= 0` no quantity recovers it — at zero contribution each unit
    adds nothing, at negative contribution each unit makes the gap larger — and
    those are different facts about the business, so they are different reasons.
    """
    setup: Money = bound["setup_cost"]
    price: Money = bound["price_per_unit"]
    variable: Money = bound["variable_cost_per_unit"]
    _require_non_negative(("setup_cost", setup.amount),
                          ("price_per_unit", price.amount),
                          ("variable_cost_per_unit", variable.amount))
    contribution = price.minus(variable)
    if setup.amount == 0:
        conditions.append(
            "setup is 0, so the batch is recovered at 0 units: break-even is a "
            "fact about setup, not a division")
        return _Outcome(
            value=Decimal(0), unit="quantity", currency=None,
            terms=(Term("first_whole_unit", Decimal(0), "quantity", None),
                   Term("contribution_per_unit", contribution.amount,
                        "money_per_unit", price.currency.label)))
    if contribution.amount == 0:
        raise _Undefined(
            UndefinedReason.NO_FINITE_BREAK_EVEN_ZERO_CONTRIBUTION,
            f"setup is {decimal_string(setup.amount)} {setup.currency.label} and "
            f"every unit contributes 0 "
            f"({decimal_string(price.amount)} price - "
            f"{decimal_string(variable.amount)} variable cost). No quantity "
            "recovers the setup: volume adds nothing to what has been recovered, "
            "so there is no finite break-even")
    if contribution.amount < 0:
        raise _Undefined(
            UndefinedReason.NO_FINITE_BREAK_EVEN_NEGATIVE_CONTRIBUTION,
            f"setup is {decimal_string(setup.amount)} {setup.currency.label} and "
            f"every unit contributes {decimal_string(contribution.amount)} "
            f"({decimal_string(price.amount)} price - "
            f"{decimal_string(variable.amount)} variable cost). Every unit sold "
            "moves further from recovery, so the break-even does not exist at any "
            "quantity and the gap grows with volume")
    exact = setup.amount / contribution.amount
    first_whole = int(exact.to_integral_value(rounding="ROUND_CEILING"))
    conditions.append(
        f"{decimal_string(setup.amount)} / "
        f"({decimal_string(price.amount)} - {decimal_string(variable.amount)}) = "
        f"{decimal_string(exact)} units exactly; the first whole unit is "
        f"{first_whole}, which is the ceiling of the exact quotient and not of the "
        "rounded one")
    return _Outcome(
        value=exact, unit="quantity", currency=None,
        terms=(
            Term("contribution_per_unit", contribution.amount, "money_per_unit",
                 price.currency.label),
            Term("break_even_exact", exact, "quantity", None),
            Term("first_whole_unit", Decimal(first_whole), "quantity", None),
        ))


def _compute_labor(bound: Mapping[str, Any], rounding: RoundingMode,
                   conditions: list[str]) -> _Outcome:
    """Desk time plus rescue time, priced by the hour. The A-WEEK formula.

    This is the formula that makes the time basis load-bearing rather than
    decorative: `desk_minutes_per_completion` is a Duration tagged in minutes and
    `desk_rate` is a Rate tagged per hour, so the 12 becomes 0.2 hours through the
    tags and the conversion is written into the conditions.
    """
    completions: Quantity = bound["completions"]
    desk_duration: Duration = bound["desk_minutes_per_completion"]
    desk_rate: Rate = bound["desk_rate"]
    rescues: Quantity = bound["rescues"]
    rescue_duration: Duration = bound["extra_minutes_per_rescue"]
    rescue_rate: Rate = bound["extra_reviewer_rate"]
    _require_non_negative(("completions", completions.amount),
                          ("desk_minutes_per_completion", desk_duration.amount),
                          ("rescues", rescues.amount),
                          ("extra_minutes_per_rescue", rescue_duration.amount))
    total_desk = Duration.of(desk_duration.amount * completions.amount,
                             desk_duration.basis)
    total_rescue = Duration.of(rescue_duration.amount * rescues.amount,
                               rescue_duration.basis)
    desk_hours, _ = total_desk.in_basis(desk_rate.per)
    rescue_hours, _ = total_rescue.in_basis(rescue_rate.per)
    desk_cost, desk_sentence = desk_rate.cost_over(total_desk)
    rescue_cost, rescue_sentence = rescue_rate.cost_over(total_rescue)
    conditions.append(f"desk: {desk_sentence}")
    conditions.append(f"rescues: {rescue_sentence}")
    conditions.append(
        f"{decimal_string(completions.amount)} completion(s) x "
        f"{decimal_string(desk_duration.amount)} "
        f"{desk_duration.basis.value}(s); {decimal_string(rescues.amount)} "
        f"rescue(s) x {decimal_string(rescue_duration.amount)} "
        f"{rescue_duration.basis.value}(s) of additional reviewer time")
    total = desk_cost.plus(rescue_cost)
    return _Outcome(
        value=total.amount, unit="money", currency=total.currency,
        terms=(
            Term("desk_hours", desk_hours, "quantity", None),
            Term("desk_cost", desk_cost.amount, "money", desk_cost.currency.label),
            Term("rescue_hours", rescue_hours, "quantity", None),
            Term("rescue_cost", rescue_cost.amount, "money",
                 rescue_cost.currency.label),
        ))


def _compute_period_total(bound: Mapping[str, Any], rounding: RoundingMode,
                          conditions: list[str]) -> _Outcome:
    """quantity x per_unit_amount. The primitive a revenue or cost line needs.

    Added by M6.2, not guessed at by it: the operating model must price paid
    completions, non-labour cost, rework and a fixed period cost, and every one of
    those is `a per-unit amount charged for a quantity`. Without this formula the
    only registered way to multiply is `batch.contribution`, which would label a
    revenue line "contribution" — a number wearing the wrong name.

    Zero is defined (0 units at 25.00 is 0.00, not undefined): nothing here
    divides. A negative amount is refused, because a negative price or cost is
    usually a sign error.
    """
    quantity: Quantity = bound["quantity"]
    per_unit: Money = bound["per_unit_amount"]
    _require_non_negative(("quantity", quantity.amount),
                          ("per_unit_amount", per_unit.amount))
    total = per_unit.times(quantity.amount)
    conditions.append(
        f"{decimal_string(quantity.amount)} {quantity.unit}(s) x "
        f"{decimal_string(per_unit.amount)} = {decimal_string(total.amount)} "
        f"{total.currency.label}")
    return _Outcome(
        value=total.amount, unit="money", currency=total.currency,
        terms=(
            Term("per_unit_amount", per_unit.amount, "money_per_unit",
                 per_unit.currency.label),
            Term("quantity", quantity.amount, "quantity", None),
        ))


FORMULAS: tuple[Formula, ...] = (
    Formula(
        formula_id="period.total",
        version=1,
        milestone="M6.2",
        summary=("Total of a per-unit amount over a quantity: quantity x "
                 "per_unit_amount"),
        inputs=(
            InputSpec("quantity", InputKind.QUANTITY,
                      "Units the per-unit amount is charged for; a whole count"),
            InputSpec("per_unit_amount", InputKind.MONEY,
                      "Amount charged or incurred for one unit, in the scenario's "
                      "currency"),
        ),
        output_unit="money",
        output_places=2,
        coverage=(
            "The per-unit amount is charged for every unit in the period: no "
            "tiering, no minimum, no allowance and no volume discount.",
            "A per-unit amount is money. An hourly rate is not one — pricing a "
            "rate over time is `labor.cost`'s job, and the two are not "
            "interchangeable.",
        ),
        compute=_compute_period_total,
    ),
    Formula(
        formula_id="batch.contribution",
        version=1,
        milestone="M6.1",
        summary=("Contribution of one batch: quantity x (price - variable cost) - "
                 "setup cost"),
        inputs=(
            InputSpec("quantity", InputKind.QUANTITY,
                      "Units produced and sold in the batch; a whole count"),
            InputSpec("price_per_unit", InputKind.MONEY,
                      "Selling price of one unit, in the scenario's currency"),
            InputSpec("variable_cost_per_unit", InputKind.MONEY,
                      "Material or other cost incurred per unit produced"),
            InputSpec("setup_cost", InputKind.MONEY,
                      "Cost incurred once for the batch, recovered by contribution"),
        ),
        output_unit="money",
        output_places=2,
        coverage=(
            "Every unit in the batch is produced and sold at the stated price.",
            "Only setup and per-unit variable cost are included; no overhead, tax "
            "or financing is netted off.",
        ),
        compute=_compute_contribution,
    ),
    Formula(
        formula_id="unit.cost",
        version=1,
        milestone="M6.1",
        summary="Cost per unit: (setup cost + material per unit x quantity) / quantity",
        inputs=(
            InputSpec("quantity", InputKind.QUANTITY,
                      "Units produced; the denominator of the division"),
            InputSpec("setup_cost", InputKind.MONEY,
                      "Cost incurred once for the batch"),
            InputSpec("material_per_unit", InputKind.MONEY,
                      "Cost incurred per unit produced"),
        ),
        output_unit="money_per_unit",
        output_places=2,
        coverage=(
            "The batch is produced in one run, so the whole setup is attributable "
            "to these units.",
            "Only setup and material are included; labour and overhead are outside "
            "this cost.",
        ),
        compute=_compute_unit_cost,
    ),
    Formula(
        formula_id="batch.break_even",
        version=1,
        milestone="M6.1",
        summary=("Break-even quantity: setup cost / (price - variable cost), with "
                 "the first whole unit that clears it"),
        inputs=(
            InputSpec("setup_cost", InputKind.MONEY,
                      "Cost that must be recovered before the batch is profitable"),
            InputSpec("price_per_unit", InputKind.MONEY,
                      "Selling price of one unit"),
            InputSpec("variable_cost_per_unit", InputKind.MONEY,
                      "Cost incurred per unit produced"),
        ),
        output_unit="quantity",
        output_places=4,
        coverage=(
            "Setup is recovered by per-unit contribution and by nothing else.",
            "Break-even is a quantity, not a date: no sales rate is assumed.",
        ),
        compute=_compute_break_even,
    ),
    Formula(
        formula_id="labor.cost",
        version=1,
        milestone="M6.1",
        summary=("Labour cost of a week: desk time plus rescue time, each priced by "
                 "its hourly rate"),
        inputs=(
            InputSpec("completions", InputKind.QUANTITY,
                      "Paid completions in the period; a whole count"),
            InputSpec("desk_minutes_per_completion", InputKind.DURATION,
                      "Desk labour per completion, tagged with its time basis"),
            InputSpec("desk_rate", InputKind.RATE,
                      "Desk labour cost per hour, tagged with its time basis"),
            InputSpec("rescues", InputKind.QUANTITY,
                      "Completions that needed additional reviewer time"),
            InputSpec("extra_minutes_per_rescue", InputKind.DURATION,
                      "Additional reviewer time per rescue, tagged with its basis"),
            InputSpec("extra_reviewer_rate", InputKind.RATE,
                      "Reviewer cost per hour, tagged with its time basis"),
        ),
        output_unit="money",
        output_places=2,
        coverage=(
            "All paid completions incur desk time; only rescues incur additional "
            "reviewer time.",
            "Minutes are converted to the rate's basis at 60 minutes per hour, and "
            "the conversion is written into the conditions.",
        ),
        compute=_compute_labor,
    ),
)

SUPPORTED_FORMULAS: tuple[str, ...] = (
    "period.total", "batch.contribution", "unit.cost", "batch.break_even",
    "labor.cost")

FORMULA_BY_ID: dict[str, Formula] = {formula.formula_id: formula for formula in FORMULAS}

assert tuple(formula.formula_id for formula in FORMULAS) == SUPPORTED_FORMULAS, (
    "the allowlist and the registry disagree; `supported()` is what a caller sees")
assert set(SUPPORTED_FORMULAS) == set(FORMULA_BY_ID), "duplicate formula id"

_EXPECTED: dict[InputKind, type] = {
    InputKind.MONEY: Money,
    InputKind.QUANTITY: Quantity,
    InputKind.DURATION: Duration,
    InputKind.RATE: Rate,
}

#: Per-kind accessors for the echo. Kept next to the types they read so adding a
#: kind is one edit rather than three.
_ECHO_FIELDS: dict[InputKind, Callable[[Any], tuple[str | None, str | None,
                                                    str | None, bool | None]]] = {
    InputKind.MONEY: lambda value: (None, value.currency.label, None,
                                    value.currency.iso_shaped),
    InputKind.QUANTITY: lambda value: (value.unit, None, None, None),
    InputKind.DURATION: lambda value: (None, None, value.basis.value, None),
    InputKind.RATE: lambda value: (f"per_{value.per.value}",
                                   value.currency.label, value.per.value,
                                   value.currency.iso_shaped),
}


# --------------------------------------------------------------------------
# Binding: the guard that stops a missing input becoming a zero
# --------------------------------------------------------------------------

def _bind(formula: Formula, inputs: Mapping[str, Any],
          provenance: Mapping[str, Provenance]
          ) -> tuple[list[InputEcho], dict[str, Any], _Undefined | None]:
    """Bind declared inputs, or say exactly which are absent.

    There is no default here and no `dict.get` with a fallback. A name that is
    declared but absent produces `missing_input` naming every absent field, so a
    forgotten cost returns a refusal rather than a confident answer computed from
    an invented 0. A name supplied but not declared is `unknown_input`, because a
    typo is otherwise indistinguishable from a cost the formula ignores.
    """
    declared = {spec.name: spec for spec in formula.inputs}
    supplied = set(inputs)
    echoes: list[InputEcho] = []
    bound: dict[str, Any] = {}

    unknown = sorted(supplied - set(declared))
    if unknown:
        return echoes, bound, _Undefined(
            UndefinedReason.UNKNOWN_INPUT,
            f"{formula.formula_id} does not declare {unknown}; its inputs are "
            f"{sorted(declared)}. An unrecognised name is refused rather than "
            "ignored, so a misspelled cost cannot be silently dropped")

    # Bind what arrived before checking for what did not, so the echo reports the
    # inputs the caller actually supplied. A refusal that echoes nothing is a
    # refusal a reader cannot compare against what they sent.
    for spec in formula.inputs:
        if spec.name not in supplied:
            continue
        value = inputs[spec.name]
        expected = _EXPECTED[spec.kind]
        if not isinstance(value, expected):
            return echoes, bound, _Undefined(
                UndefinedReason.INPUT_NOT_TYPED,
                f"{spec.name} is declared {spec.kind.value} and received "
                f"{type(value).__name__}. A bare number carries no dimension, so "
                f"the registry cannot tell 12 minutes from 12 hours or 500 from "
                f"500 {spec.kind.value}")
        entry = provenance.get(spec.name)
        if entry is None:
            return echoes, bound, _Undefined(
                UndefinedReason.MISSING_PROVENANCE,
                f"{spec.name} has no provenance. Every figure must name where it "
                "came from; a number whose origin cannot be stated is not an "
                "input this registry will compute with")
        if not isinstance(entry, Provenance):
            return echoes, bound, _Undefined(
                UndefinedReason.MISSING_PROVENANCE,
                f"{spec.name} carries {type(entry).__name__} where a Provenance is "
                "required")
        unit, currency, basis, iso_shaped = _ECHO_FIELDS[spec.kind](value)
        echoes.append(InputEcho(name=spec.name, kind=spec.kind,
                                value=value.amount, unit=unit, currency=currency,
                                basis=basis, provenance=entry,
                                iso_shaped=iso_shaped))
        bound[spec.name] = value

    missing = [spec.name for spec in formula.inputs if spec.name not in supplied]
    if missing:
        return echoes, bound, _Undefined(
            UndefinedReason.MISSING_INPUT,
            f"{formula.formula_id} requires {missing} and no value was supplied. "
            "The registry has no optional inputs and no defaults: a missing cost "
            "is not 0, and substituting 0 here would produce a confident answer "
            "from a figure nobody supplied")
    return echoes, bound, None


# --------------------------------------------------------------------------
# Execution
# --------------------------------------------------------------------------

def _undefined(formula: Formula, echoes: Sequence[InputEcho], rounding: RoundingMode,
               refusal: _Undefined) -> FormulaResult:
    conditions = list(formula.coverage)
    conditions.append(
        f"no value is reported: {refusal.reason.value}. The inputs below are what "
        "was supplied, not what the metric would have needed")
    # A currency is reported only for a money output. A undefined break-even is a
    # quantity, and a quantity carrying a currency label would read as an amount of
    # money — the schema refuses that pairing in both directions.
    currency = None
    if formula.output_unit.startswith("money"):
        currency = next((item.currency for item in echoes if item.currency), None)
    return FormulaResult(
        formula_id=formula.formula_id, formula_version=formula.version,
        status=ResultStatus.UNDEFINED, unit=formula.output_unit,
        currency=currency,
        value=None, rounding_mode=rounding, places=formula.output_places,
        inputs=tuple(echoes), terms=(), conditions=tuple(conditions),
        reason=refusal.reason, message=refusal.message)


def run(formula_id: str, inputs: Mapping[str, Any], *,
        rounding: RoundingMode, provenance: Mapping[str, Provenance]) -> FormulaResult:
    """Execute one allowlisted formula, or return its typed refusal.

    `rounding` and `provenance` are keyword-only and have **no defaults**: a call
    that does not say how to round and where its figures came from does not
    compile into a result. `UnknownFormula` is raised for an unregistered id,
    because that is a caller error rather than a condition of the data — every
    data condition returns a `FormulaResult`.
    """
    formula = FORMULA_BY_ID.get(formula_id)
    if formula is None:
        raise UnknownFormula(
            f"{formula_id!r} is not a registered formula. The allowlist is "
            f"{list(SUPPORTED_FORMULAS)}; arithmetic is not executed for an id "
            "that was not declared, because an open registry is an expression "
            "evaluator with extra steps")
    if not isinstance(rounding, RoundingMode):
        raise FormulaRefused(
            f"rounding must be a RoundingMode, got {rounding!r}; a string here is "
            "how a default gets chosen by accident")

    echoes, bound, refusal = _bind(formula, inputs, provenance)
    if refusal is not None:
        return _undefined(formula, echoes, rounding, refusal)

    conditions = list(formula.coverage)
    try:
        outcome = formula.compute(bound, rounding, conditions)
    except CurrencyMismatch as mismatch:
        return _undefined(
            formula, echoes, rounding,
            _Undefined(UndefinedReason.MIXED_CURRENCY,
                       f"{mismatch.left!r} and {mismatch.right!r} cannot be "
                       f"{mismatch.operation}ed. Adding an amount in one currency "
                       "to an amount in another needs a rate and a date; without "
                       "both, the only honest answer is no answer"))
    except _Undefined as refusal:
        return _undefined(formula, echoes, rounding, refusal)

    value = quantize(outcome.value, formula.output_places, rounding)
    conditions.append(
        f"rounded {rounding.value} to {formula.output_places} place(s); the exact "
        f"value was {decimal_string(outcome.value)}")
    return FormulaResult(
        formula_id=formula.formula_id, formula_version=formula.version,
        status=ResultStatus.DEFINED, unit=outcome.unit,
        currency=None if outcome.currency is None else outcome.currency.label,
        value=value, rounding_mode=rounding, places=formula.output_places,
        inputs=tuple(echoes), terms=outcome.terms, conditions=tuple(conditions),
        reason=None,
        message=(f"{formula.formula_id} v{formula.version}: "
                 f"{decimal_string(value)}"
                 + (f" {outcome.currency.label}" if outcome.currency else "")))


def supported() -> tuple[str, ...]:
    """The allowlist, as a caller sees it."""
    return SUPPORTED_FORMULAS


def registry() -> list[dict[str, Any]]:
    """Every registered formula's declaration. What "inspectable" means for a formula."""
    return [formula.as_json() for formula in FORMULAS]


# --------------------------------------------------------------------------
# Decoding the committed case file
# --------------------------------------------------------------------------
#
# `evals/economics/formula_cases.jsonl` stores each input in a tagged form so the
# file itself carries the dimensions. The decoder is the only place that turns
# those payloads into value objects, and it refuses an untyped payload rather than
# guessing: a case with `"amount": "12"` and no basis cannot be replayed.

def decode_input(payload: Mapping[str, Any], *, name: str) -> Any:
    """Turn one tagged JSON input into its value object."""
    if not isinstance(payload, Mapping):
        raise FormulaRefused(
            f"{name}: an input payload must be an object with a kind, got "
            f"{type(payload).__name__}")
    kind = str(payload.get("kind") or "")
    try:
        parsed = InputKind(kind)
    except ValueError:
        raise FormulaRefused(
            f"{name}: kind {kind!r} is not one of "
            f"{[member.value for member in InputKind]}") from None
    if parsed is InputKind.MONEY:
        return Money.of(payload["amount"], payload["currency"])
    if parsed is InputKind.QUANTITY:
        return Quantity.of(payload["amount"], str(payload.get("unit") or "unit"),
                           whole=bool(payload.get("whole", True)))
    if parsed is InputKind.DURATION:
        return Duration.of(payload["amount"], payload["basis"])
    return Rate.of(payload["amount"], payload["currency"], payload["per"])


def decode_provenance(payload: Mapping[str, Any], *, name: str) -> Provenance:
    if not isinstance(payload, Mapping):
        raise FormulaRefused(f"{name}: provenance must be an object")
    return Provenance.of(str(payload.get("source") or ""),
                         str(payload.get("locator") or ""),
                         str(payload.get("kind") or ProvenanceKind.DECLARED.value))


def run_case(case: Mapping[str, Any]) -> FormulaResult:
    """Replay one case from the committed file.

    A value object refusing at construction (a fractional batch, a blank
    currency) is turned into the same typed result an in-registry refusal
    produces, because a committed case must be answerable rather than explosive:
    `core.quantity.33.5` exists in this file precisely so the refusal is recorded
    as a result and not as a traceback.
    """
    formula = FORMULA_BY_ID.get(str(case["formula_id"]))
    if formula is None:
        raise UnknownFormula(
            f"case {case.get('case_id')!r} names {case['formula_id']!r}, which is "
            f"not on the allowlist {list(SUPPORTED_FORMULAS)}")
    rounding = RoundingMode(str(case.get("rounding") or "half_up"))
    echoes: list[InputEcho] = []
    inputs: dict[str, Any] = {}
    provenance_payload = case.get("provenance") or {}
    for name, payload in (case.get("inputs") or {}).items():
        try:
            value = decode_input(payload, name=name)
            entry = (decode_provenance(provenance_payload[name], name=name)
                     if name in provenance_payload else None)
        except TypedInputRefused as refused:
            return _undefined(formula, echoes, rounding,
                              _Undefined(refused.reason, refused.message))
        except FormulaRefused as refused:
            return _undefined(
                formula, echoes, rounding,
                _Undefined(UndefinedReason.INPUT_NOT_TYPED, str(refused)))
        inputs[name] = value
        if entry is not None:
            spec = next((item for item in formula.inputs if item.name == name), None)
            if spec is not None and isinstance(value, _EXPECTED[spec.kind]):
                unit, currency, basis, iso_shaped = _ECHO_FIELDS[spec.kind](value)
                echoes.append(InputEcho(name=name, kind=spec.kind,
                                        value=value.amount, unit=unit,
                                        currency=currency, basis=basis,
                                        provenance=entry, iso_shaped=iso_shaped))
    provenance = {name: decode_provenance(payload, name=name)
                  for name, payload in provenance_payload.items()}
    return run(str(case["formula_id"]), inputs, rounding=rounding,
               provenance=provenance)


def load_cases(path: Path | None = None) -> list[dict[str, Any]]:
    """Read the JSONL case file. Floats are refused at parse time.

    `parse_float` raising is deliberate: the file must not be able to carry a
    binary float into a money figure through the back door, so a `500.0` in the
    JSON is a parse error rather than a Decimal that looks fine.
    """
    target = path or DEFAULT_CASES
    cases: list[dict[str, Any]] = []
    for number, line in enumerate(target.read_text(encoding="utf-8").splitlines(), 1):
        if not line.strip():
            continue
        try:
            cases.append(json.loads(line, parse_float=_refuse_float))
        except ValueError as exc:
            raise FormulaRefused(
                f"{target.name}:{number}: {exc}") from None
    return cases


def _refuse_float(text: str) -> float:
    raise ValueError(
        f"{text} is a JSON float; money and quantities are written as decimal "
        "strings so no binary float can enter a result")


# --------------------------------------------------------------------------
# CLI
# --------------------------------------------------------------------------

def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(
        description=(__doc__ or "M6.1 typed formula registry").splitlines()[0])
    parser.add_argument("--cases", default=str(DEFAULT_CASES),
                        help="JSONL case file to replay")
    parser.add_argument("--json", action="store_true", help="emit results as JSON")
    args = parser.parse_args(argv)

    cases = load_cases(Path(args.cases))
    failures = 0
    rows: list[dict[str, Any]] = []
    for case in cases:
        result = run_case(case)
        expect = case.get("expect") or {}
        ok = (result.status.value == expect.get("status")
              and (expect.get("value") is None
                   or (result.value is not None
                       and decimal_string(result.value) == str(expect["value"])))
              and (expect.get("reason") is None
                   or (result.reason is not None
                       and result.reason.value == expect["reason"])))
        failures += 0 if ok else 1
        rows.append({"case_id": case.get("case_id"), "ok": ok,
                     "result": result.as_json()})
        if args.json:
            continue
        shown = ("undefined/" + str(result.reason)
                 if not result.defined else decimal_string(result.number()))
        print(f"{case.get('case_id'):<34} {result.formula_id:<20} "
              f"{result.status.value:<10} {shown:<42} {'ok' if ok else 'MISMATCH'}")

    if args.json:
        print(json.dumps({"cases": rows, "failures": failures}, indent=2,
                         sort_keys=True))
        return 0 if failures == 0 else 1
    print()
    print(f"{len(cases)} case(s), {failures} mismatch(es), "
          f"{len(SUPPORTED_FORMULAS)} formula(s) registered")
    return 0 if failures == 0 else 1


if __name__ == "__main__":
    sys.exit(main())
