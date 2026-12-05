"""M6.2 — model throughput, cash and unit economics, and say what it cannot say.

What this module is for
-----------------------

M6.1 priced *one* formula at a time and refused when a metric had no value. This
module prices a **period**: a week of a possible offer, or a declared day of a
library's five-visit service. A period is not a bigger formula, because four
things happen in a period that a single formula cannot express:

1. **Several lines with different drivers.** Revenue is per paid completion,
   non-labour cost is per completion, desk labour is minutes per completion at an
   hourly rate, rework (a rescue) is extra minutes per rescue at a different rate,
   and the fixed cost is once per period. Every one is priced through
   `formulas.run(...)` — this file owns no multiplication, no rate conversion and
   no rounding. `period.total` was added to M6.1's registry for the per-unit
   lines, by M6.2, with its version, rather than inlining `price x count` here.
2. **An actor, a unit and a period on every line.** `Charge` has no default for
   any of the three, so a cost nobody attributes is `UnattributedCost` instead of
   a total that silently absorbed it. That is the difference between a statement
   and a sum.
3. **Accrual is not cash.** A signed invoice is revenue recognised and **zero
   received cash** until it is collected. Two bases, two statements, and the
   identity `cash_net + receivable = accrual_net` is the thing that keeps them
   from being one field. See *The split* below.
4. **Infeasibility is not a negative result.** M6.1 proved break-even needs 34
   whole units. If capacity caps output at 33 the batch does **not** break even
   even though each unit contributes `15.00` — the economics are fine and the
   volume is unavailable. A model with one `profitable: bool` cannot say that, so
   `Conclusion` has four members and `BatchReport` carries both the per-unit
   contribution and the capacity that binds.

What it deliberately does not do
--------------------------------

No writes. `storage/writer.py`'s `commit_command` is the only write path in this
product and this ticket is pure computation over declared inputs, so there is no
new command, no new table and no migration `010`. The model returns values; it
does not record them.

Every figure carries a `Provenance`, and the model reports its `omissions` as a
named, non-empty list. A model that claimed to be complete would be lying: tax,
financing, marketing, idle capacity and depreciation are outside every scenario
in `evals/cases/accounting/source_pack.json`, and the schema requires the list to
say so.

The split: two bases, and the identity that proves it
----------------------------------------------------

An `Invoice` has three states and two questions can be asked of it:

* `recognised()` — accrual. What the period earned. A `signed` invoice counts; a
  `void` one does not.
* `received()` — cash. What arrived. Only a `collected` invoice counts; a `signed`
  one contributes `0.00` and appears as a `receivable` instead.

So the same period has two nets, and they differ by exactly the receivables:

    cash_net + receivable = accrual_net

`test_a_signed_uncollected_invoice_contributes_no_received_cash` asserts that
identity and then the three amounts separately. The mechanism it guards is one
line — `received()` calling `recognised()` — and §Reversions records the failure
that produces: cash revenue of `180.00` where the truth is `135.00`, and a
receivable of `0.00` where the truth is `45.00`. A single `revenue` field cannot
express the difference at all, which is why the two live in separate methods
rather than in a flag on one field.

The four conclusions
--------------------

`Conclusion` is the whole of the distinction the ticket asks for:

| conclusion | meaning | what it is not |
| --- | --- | --- |
| `surplus` | net >= 0 at the declared volume | not a margin: fixed cost is inside it |
| `shortfall` | net < 0, and volume can fix it | not infeasible: more units exist |
| `infeasible_capacity` | the volume needed exceeds the cap | not unprofitable: each unit earns |
| `no_finite_break_even` | each unit earns nothing or less | not a capacity problem |

`infeasible_capacity` and `no_finite_break_even` are computed from **different**
registry facts: the first reads `batch.break_even`'s `first_whole_unit` and
compares it with the cap, the second is M6.1's own refusal surfacing as
`no_finite_break_even_zero_contribution` / `..._negative_contribution`. The
B-BATCH fixture at cap 33 and at price 8 both report a negative surplus and are
*not* the same finding; `test_infeasibility_is_reported_distinctly_from_a_negative_result`
requires the two conclusions to differ and requires the infeasible one to still
report a positive `contribution_per_unit`.

The day is a break-even too
---------------------------

This is what makes the model one arithmetic path rather than a second one. The
five-visit day's *cover point* — the paid completions that recover the period —
is `batch.break_even` with `setup = fixed + rework` and
`price - variable = fee - nonlabor - desk`, and its *net* is
`batch.contribution` with the same three figures. Both are asserted against the
line-by-line statement, so a statement that drifted from the registry fails
rather than quietly becoming a second opinion.

What the ticket's 128 could not be
----------------------------------

The ticket's VERIFY says "the library's five-visit day with four paid completions
returns 128 after the specified costs". That figure appears **nowhere** in this
repository except that line: not in `source_pack.json`, not in the vision or
scope documents, not in `data/library/`. So the day is declared here as fixture
data with its own provenance and the result is computed from it — the figures are
A-WEEK's documented per-unit economics (fee `36.00` is *not* used here; see
`evals/economics/operating_cases.jsonl` for the declared day) and the number that
comes out is reported, not adjusted. §Reversions and `test_m6_2.py` record what
it actually is and what fee would reproduce 128.

Run it
------

    env -u PYTHONPATH uv run --project services/api python \
        services/api/axiom/simulation/operating_model.py
"""

from __future__ import annotations

import argparse
import json
import sys
from dataclasses import dataclass
from decimal import Decimal
from enum import StrEnum
from pathlib import Path
from typing import Any, Iterable, Mapping, Sequence

from . import formulas as F

SCHEMA_VERSION = 1

HERE = Path(__file__).resolve()
ROOT = HERE.parents[4]
DEFAULT_CASES = ROOT / "evals" / "economics" / "operating_cases.jsonl"

#: The closed set of conclusions a period can reach. Declared as a tuple of
#: literals so `packages/contracts/generate.py` can read it by AST and compare it
#: with `operating-model.schema.json` — the same trick M6.1 uses for
#: `UNDEFINED_REASONS`, so a conclusion added to one place and not the other is a
#: contract failure rather than a payload nothing validates.
CONCLUSIONS: tuple[str, ...] = (
    "surplus",
    "shortfall",
    "infeasible_capacity",
    "no_finite_break_even",
)

#: The two accounting bases. A statement is one or the other and never both: a
#: `revenue` field that carried accrual and cash interchangeably is the failure
#: this ticket exists to make unrepresentable.
BASES: tuple[str, ...] = ("accrual", "cash")

#: Who bears a cost or receives a payment. `operator` runs the service and pays
#: its costs; `client` owes the fees; `reviewer` is the scarce second pair of eyes
#: whose minutes are the constrained resource. There is deliberately no `unassigned`
#: member: an unattributed cost is `UnattributedCost`, not a bucket.
ACTOR_ROLES: tuple[str, ...] = ("operator", "client", "reviewer")

#: The three invoice states. `signed` is recognised and uncollected, which is the
#: one state a single-field revenue model cannot represent honestly.
INVOICE_STATUSES: tuple[str, ...] = ("signed", "collected", "void")

#: What a line is. `revenue` is money in, `cost` is money out, and the two are
#: never added without a sign, because a report that nets a cost against a revenue
#: by accident is how a `-5` becomes a `5`.
LINE_KINDS: tuple[str, ...] = ("revenue", "cost")

#: What this model leaves out, by name. Required and non-empty on every statement:
#: the Accounting packet's own coverage says marketing, tax and financing are
#: outside it, and a model that did not say so would read as complete.
OMISSIONS: tuple[str, ...] = (
    "marketing_and_acquisition",
    "tax",
    "financing_and_cost_of_capital",
    "depreciation_of_equipment",
    "idle_time_beyond_the_declared_capacity",
    "demand_response_to_price",
)


# --------------------------------------------------------------------------
# Errors and states
# --------------------------------------------------------------------------

class OperatingModelRefused(RuntimeError):
    """A period that cannot honestly become a statement."""


class UnattributedCost(OperatingModelRefused):
    """A cost with no actor, unit or period. The three are not optional.

    A statement is a set of attributed lines; a total that absorbed an unattributed
    line is a number nobody can act on. So this is an error at construction, not a
    caveat in a report.
    """

    def __init__(self, field: str) -> None:
        super().__init__(
            f"a charge was supplied with no {field}. Every cost and payment is "
            "attributed to an actor, a unit and a period; a line missing one of "
            "the three cannot be attributed and is refused rather than totalled")
        self.field = field


class MixedPeriod(OperatingModelRefused):
    """A statement whose lines belong to different periods."""


class Conclusion(StrEnum):
    """What a period's arithmetic establishes. Four members, four findings."""

    SURPLUS = "surplus"
    SHORTFALL = "shortfall"
    INFEASIBLE_CAPACITY = "infeasible_capacity"
    NO_FINITE_BREAK_EVEN = "no_finite_break_even"


class AccountingBasis(StrEnum):
    """Accrual or cash. A statement names one, and `revenue` means that one."""

    ACCRUAL = "accrual"
    CASH = "cash"


class ActorRole(StrEnum):
    """Who bears a cost or receives a payment."""

    OPERATOR = "operator"
    CLIENT = "client"
    REVIEWER = "reviewer"


class InvoiceStatus(StrEnum):
    """Where an invoice is in the collection cycle."""

    SIGNED = "signed"
    COLLECTED = "collected"
    VOID = "void"


class LineKind(StrEnum):
    """Money in, or money out."""

    REVENUE = "revenue"
    COST = "cost"


# The enum and the tuple must be one edit apart, in both directions.
assert set(CONCLUSIONS) == {member.value for member in Conclusion}, (
    "CONCLUSIONS and Conclusion disagree; the contract check reads the tuple and "
    "the code produces the enum")
assert tuple(member.value for member in AccountingBasis) == BASES
assert tuple(member.value for member in ActorRole) == ACTOR_ROLES
assert tuple(member.value for member in InvoiceStatus) == INVOICE_STATUSES
assert tuple(member.value for member in LineKind) == LINE_KINDS


class Period:
    """A named span a statement covers: `day`, `week`, `month`, `batch`.

    Not a `StrEnum`, because a period is also carried on a line and two periods
    that are not identical are `MixedPeriod` — so identity is what matters, and a
    label plus a declared length is enough. There is no default: a statement with
    no period is a total with no scope.
    """

    __slots__ = ("label", "days")

    def __init__(self, label: str, days: str | Decimal | None = None) -> None:
        if not isinstance(label, str) or not label.strip():
            raise OperatingModelRefused(
                "a period needs a label; 'week' is a label and '' is not")
        self.label = label.strip()
        self.days = None if days is None else F.decimal_of(days, field="period.days")

    def __eq__(self, other: object) -> bool:
        return (isinstance(other, Period) and self.label == other.label
                and self.days == other.days)

    def __hash__(self) -> int:
        return hash((self.label, self.days))

    def __str__(self) -> str:
        return self.label

    def as_json(self) -> dict[str, Any]:
        return {"label": self.label,
                "days": None if self.days is None else F.decimal_string(self.days)}


@dataclass(frozen=True)
class Actor:
    """One economic actor, with the role that says which side of a line it is on."""

    actor_id: str
    role: ActorRole

    def __post_init__(self) -> None:
        if not self.actor_id.strip():
            raise OperatingModelRefused("an actor needs an id")

    @classmethod
    def of(cls, actor_id: str, role: str | ActorRole) -> "Actor":
        return cls(actor_id=actor_id.strip(),
                   role=role if isinstance(role, ActorRole) else ActorRole(role))

    def as_json(self) -> dict[str, Any]:
        return {"actor_id": self.actor_id, "role": self.role.value}


# --------------------------------------------------------------------------
# Invoices: the accrual/cash split, structurally
# --------------------------------------------------------------------------

@dataclass(frozen=True)
class Invoice:
    """One invoice, in one state, with both of its questions answerable.

    `recognised()` and `received()` are separate methods rather than a flag on one
    amount. That is the whole mechanism: a caller cannot get a cash figure by
    reading a field named revenue, because there is no such field. A `signed`
    invoice is fully recognised and contributes `0.00` cash, and
    `receivable()` is what accounts for the gap.
    """

    invoice_id: str
    actor: Actor
    amount: F.Money
    status: InvoiceStatus
    period: Period
    provenance: F.Provenance
    signed_on: str | None = None
    collected_on: str | None = None

    def __post_init__(self) -> None:
        if not self.invoice_id.strip():
            raise OperatingModelRefused("an invoice needs an id")
        if not isinstance(self.amount, F.Money):
            raise OperatingModelRefused(
                f"invoice {self.invoice_id}: amount is "
                f"{type(self.amount).__name__}, not Money")
        if self.amount.amount < 0:
            raise OperatingModelRefused(
                f"invoice {self.invoice_id}: a negative invoice is a credit note "
                "and this model does not price one")
        # The state and the dates must agree, in both directions. A `collected`
        # invoice with no collection date cannot be placed in a period, and a
        # `signed` one that carries a collection date is already collected.
        if self.status is InvoiceStatus.COLLECTED and not self.collected_on:
            raise OperatingModelRefused(
                f"invoice {self.invoice_id} is collected and names no collection "
                "date; cash without a date is a balance, not a receipt")
        if self.status is InvoiceStatus.SIGNED and self.collected_on:
            raise OperatingModelRefused(
                f"invoice {self.invoice_id} is signed and carries a collection "
                f"date ({self.collected_on}); it would then be collected, and the "
                "two states are not the same")

    def recognised(self) -> F.Money:
        """What the period earned. Accrual basis: signed counts, void does not."""
        if self.status is InvoiceStatus.VOID:
            return F.Money.of("0.00", self.amount.currency)
        return self.amount

    def received(self) -> F.Money:
        """What arrived. Cash basis: only a collected invoice counts.

        A `signed` invoice returns exactly `0.00`, not its amount and not
        `None` — the absence of cash is a fact about the period, and the amount
        is still visible through `recognised()` and `receivable()`.
        """
        if self.status is InvoiceStatus.COLLECTED:
            return self.amount
        return F.Money.of("0.00", self.amount.currency)

    def receivable(self) -> F.Money:
        """Signed and not yet collected. The gap between the two bases."""
        if self.status is InvoiceStatus.SIGNED:
            return self.amount
        return F.Money.of("0.00", self.amount.currency)

    def as_json(self, basis: AccountingBasis) -> dict[str, Any]:
        amount = (self.received() if basis is AccountingBasis.CASH
                  else self.recognised())
        return {
            "invoice_id": self.invoice_id,
            "actor": self.actor.as_json(),
            "period": self.period.as_json(),
            "status": self.status.value,
            "amount": F.decimal_string(self.amount.amount),
            "currency": self.amount.currency.label,
            "amount_on_this_basis": F.decimal_string(amount.amount),
            "receivable": F.decimal_string(self.receivable().amount),
            "signed_on": self.signed_on,
            "collected_on": self.collected_on,
            "provenance": self.provenance.as_json(),
        }


# --------------------------------------------------------------------------
# A priced line
# --------------------------------------------------------------------------

@dataclass(frozen=True)
class Charge:
    """One line of a statement: actor, unit, period, amount, and its formula.

    Every field is required. `formula_id` names the registry formula that priced
    the line, so a reader can replay it — a line that no formula produced would be
    arithmetic this module did on its own, which is what M6.1 exists to prevent.
    """

    label: str
    actor: Actor
    kind: LineKind
    unit: str
    quantity: Decimal
    period: Period
    amount: F.Money
    formula_id: str
    provenance: F.Provenance
    terms: tuple[F.Term, ...] = ()

    def __post_init__(self) -> None:
        if not self.label.strip():
            raise OperatingModelRefused("a charge needs a label")
        if not isinstance(self.actor, Actor):
            raise UnattributedCost("actor")
        if not isinstance(self.period, Period):
            raise UnattributedCost("period")
        if not self.unit.strip():
            raise UnattributedCost("unit")
        if not isinstance(self.kind, LineKind):
            raise OperatingModelRefused(
                f"charge {self.label}: kind is {self.kind!r}, not LineKind")
        if not isinstance(self.amount, F.Money):
            raise OperatingModelRefused(
                f"charge {self.label}: amount is {type(self.amount).__name__}, "
                "not Money")
        if not isinstance(self.provenance, F.Provenance):
            raise OperatingModelRefused(
                f"charge {self.label}: a charge with no provenance is a figure "
                "nobody can check")
        if self.formula_id not in F.SUPPORTED_FORMULAS:
            raise OperatingModelRefused(
                f"charge {self.label}: {self.formula_id!r} is not a registered "
                f"formula; the allowlist is {list(F.SUPPORTED_FORMULAS)}")

    def signed_amount(self) -> F.Money:
        """The amount with its direction applied. Costs are negative."""
        if self.kind is LineKind.COST:
            return F.Money.of(-self.amount.amount, self.amount.currency)
        return self.amount

    def as_json(self) -> dict[str, Any]:
        return {
            "label": self.label,
            "actor": self.actor.as_json(),
            "kind": self.kind.value,
            "unit": self.unit,
            "quantity": F.decimal_string(self.quantity),
            "period": self.period.as_json(),
            "amount": F.decimal_string(self.amount.amount),
            "currency": self.amount.currency.label,
            "formula_id": self.formula_id,
            "provenance": self.provenance.as_json(),
            "terms": [term.as_json() for term in self.terms],
        }


def _sum(amounts: Iterable[F.Money], *, what: str) -> F.Money:
    """Add amounts, requiring at least one and refusing a mixed currency.

    An empty sum would be `0.00` in a currency nobody named; `what` makes the
    refusal readable. `Money.plus` raises `CurrencyMismatch`, which is a real
    refusal rather than a coercion, so it is not caught here.
    """
    total: F.Money | None = None
    for amount in amounts:
        total = amount if total is None else total.plus(amount)
    if total is None:
        raise OperatingModelRefused(
            f"nothing to add for {what}: an empty sum is 0.00 in a currency "
            "nobody named")
    return total


# --------------------------------------------------------------------------
# The statement
# --------------------------------------------------------------------------

@dataclass(frozen=True)
class Statement:
    """One period's economics on one basis: revenue, costs, net, receivables.

    The invariant below is the ticket's second clause made structural: on the cash
    basis, `revenue` is what was *received*, and `receivable` is reported beside
    it. Neither field can be read as the other, and `cash_received` is present on
    both bases so a comparison never has to guess which one it is holding.
    """

    basis: AccountingBasis
    period: Period
    currency: str
    charges: tuple[Charge, ...]
    revenue: F.Money
    costs: F.Money
    net: F.Money
    receivables: F.Money
    invoices: tuple[Invoice, ...]
    capacity: "Capacity | None"
    conclusion: Conclusion
    message: str

    def __post_init__(self) -> None:
        if not self.charges:
            raise OperatingModelRefused(
                "a statement with no charges is not a statement of a period")
        if not self.message.strip():
            raise OperatingModelRefused("a statement needs a message")
        periods = {charge.period.label for charge in self.charges}
        if len(periods) > 1:
            raise MixedPeriod(
                f"lines from {sorted(periods)} cannot be one statement; a total "
                "across two periods is a total of nothing")
        for charge in self.charges:
            if charge.amount.currency.label != self.currency:
                raise F.CurrencyMismatch(self.currency,
                                         charge.amount.currency.label, "statement")
        # The net is the arithmetic, not a second opinion about it.
        expected = self.revenue.minus(self.costs)
        if expected.amount != self.net.amount:
            raise OperatingModelRefused(
                f"statement net {F.decimal_string(self.net.amount)} is not "
                f"revenue {F.decimal_string(self.revenue.amount)} - costs "
                f"{F.decimal_string(self.costs.amount)}")
        if self.basis is AccountingBasis.CASH and self.receivables.amount < 0:
            raise OperatingModelRefused("a negative receivable is not a receivable")

    def line(self, label: str) -> Charge:
        for charge in self.charges:
            if charge.label == label:
                return charge
        raise KeyError(label)

    def labels(self) -> tuple[str, ...]:
        return tuple(charge.label for charge in self.charges)

    def of_kind(self, kind: LineKind) -> tuple[Charge, ...]:
        return tuple(charge for charge in self.charges if charge.kind is kind)

    @property
    def cash_received(self) -> F.Money:
        """What actually arrived, on either basis.

        On the cash basis this equals `revenue`. On the accrual basis it is the
        collected part of it, and the difference is `receivables` — reported, not
        inferred.
        """
        if self.basis is AccountingBasis.CASH:
            return self.revenue
        return self.revenue.minus(self.receivables)

    def as_json(self) -> dict[str, Any]:
        return {
            "schema_version": SCHEMA_VERSION,
            "basis": self.basis.value,
            "period": self.period.as_json(),
            "currency": self.currency,
            "conclusion": self.conclusion.value,
            "totals": {
                "revenue": F.decimal_string(self.revenue.amount),
                "costs": F.decimal_string(self.costs.amount),
                "net": F.decimal_string(self.net.amount),
                "receivables": F.decimal_string(self.receivables.amount),
                "cash_received": F.decimal_string(self.cash_received.amount),
            },
            "charges": [charge.as_json() for charge in self.charges],
            "invoices": [invoice.as_json(self.basis) for invoice in self.invoices],
            "capacity": None if self.capacity is None else self.capacity.as_json(),
            "omissions": list(OMISSIONS),
            "message": self.message,
        }


@dataclass(frozen=True)
class Capacity:
    """A hard ceiling on a period's volume, stated rather than implied.

    The ceiling is in the unit the resource is *measured* in (`visit`, `unit`,
    `hour`) and the model's driver is a different unit (`completion`), so the
    relation between them is declared rather than assumed: `per_driver_unit` is
    how many capacity units one driver unit consumes. A five-visit day admits
    `5 / 1 = 5` paid completions; a shop with 40 reviewer hours admits
    `40 / 0.5 = 80` completions at half an hour each.

    Without that field a cap of "5 visits" would be compared with a break-even in
    "completions" and the two numbers would silently be read as the same
    dimension — the 60× error of M6.1's time basis, one level up.
    """

    limit: F.Quantity
    driver_unit: str
    per_driver_unit: Decimal
    reason: str
    provenance: F.Provenance

    def __post_init__(self) -> None:
        if not isinstance(self.limit, F.Quantity):
            raise OperatingModelRefused(
                f"capacity limit is {type(self.limit).__name__}, not a Quantity")
        if self.limit.amount < 0:
            raise OperatingModelRefused(
                f"capacity {F.decimal_string(self.limit.amount)} "
                f"{self.limit.unit}(s) is negative")
        if not self.driver_unit.strip():
            raise OperatingModelRefused(
                "a capacity must name the driver unit it caps; a ceiling in a "
                "unit nothing is measured in caps nothing")
        if not isinstance(self.per_driver_unit, Decimal):
            raise OperatingModelRefused(
                f"per_driver_unit is {type(self.per_driver_unit).__name__}; a "
                "decimal is required and a binary float is refused")
        if self.per_driver_unit <= 0:
            raise OperatingModelRefused(
                f"per_driver_unit is {F.decimal_string(self.per_driver_unit)}; a "
                "driver unit that consumes no capacity is not capped by it")
        if not self.reason.strip():
            raise OperatingModelRefused(
                "a capacity needs the reason it binds; 'the cap' is not a reason")

    def driver_cap(self) -> Decimal:
        """Whole driver units the capacity admits, as a floor.

        Floored, not rounded: half a completion's worth of remaining capacity is
        not half a completion. 33 units admits 33 units, never 34.
        """
        return (self.limit.amount / self.per_driver_unit).to_integral_value(
            rounding="ROUND_FLOOR")

    def allows(self, quantity: F.Quantity) -> bool:
        if quantity.unit != self.driver_unit:
            raise OperatingModelRefused(
                f"capacity caps {self.driver_unit}(s) and was asked about "
                f"{quantity.unit}(s); the two are not comparable")
        return quantity.amount <= self.driver_cap()

    def as_json(self) -> dict[str, Any]:
        return {
            "limit": F.decimal_string(self.limit.amount),
            "unit": self.limit.unit,
            "driver_unit": self.driver_unit,
            "per_driver_unit": F.decimal_string(self.per_driver_unit),
            "driver_cap": F.decimal_string(self.driver_cap()),
            "reason": self.reason,
            "provenance": self.provenance.as_json(),
        }


# --------------------------------------------------------------------------
# The scenario: every input, typed, with provenance
# --------------------------------------------------------------------------

@dataclass(frozen=True)
class Scenario:
    """One period's declared economics. Six per-completion and rate inputs.

    Nothing here has a default. A scenario is a claim about a business, and a
    field left out is a claim nobody made; `build_statement` requires all of them
    and `from_json` refuses a short object rather than filling anything in.

    The units are the point: `fee_per_completion` is `Money`, `desk_minutes_per_
    completion` is a `Duration`, and `desk_rate` is a `Rate`. M6.1's rule applies
    here unchanged — 12 minutes and 12 hours are different inputs, and the model
    does not pick one.
    """

    scenario_id: str
    label: str
    currency: str
    period: Period
    actor: Actor
    reviewer: Actor
    fee_per_completion: F.Money
    nonlabor_cost_per_completion: F.Money
    desk_minutes_per_completion: F.Duration
    desk_rate: F.Rate
    rescues: F.Quantity
    extra_minutes_per_rescue: F.Duration
    extra_reviewer_rate: F.Rate
    fixed_cost: F.Money
    completions: F.Quantity
    provenance: F.Provenance
    capacity: Capacity | None = None
    #: The share of revenue that is *collected* in this period. Declared, with its
    #: own provenance, because an invoice's state is a fact about that invoice and
    #: not a property of the scenario's price. 1 means every invoice was collected.
    collection: Decimal = Decimal("1")

    def __post_init__(self) -> None:
        if not self.scenario_id.strip() or not self.label.strip():
            raise OperatingModelRefused("a scenario needs an id and a label")
        for name, value, kind in (
            ("fee_per_completion", self.fee_per_completion, F.Money),
            ("nonlabor_cost_per_completion", self.nonlabor_cost_per_completion,
             F.Money),
            ("desk_minutes_per_completion", self.desk_minutes_per_completion,
             F.Duration),
            ("desk_rate", self.desk_rate, F.Rate),
            ("rescues", self.rescues, F.Quantity),
            ("extra_minutes_per_rescue", self.extra_minutes_per_rescue,
             F.Duration),
            ("extra_reviewer_rate", self.extra_reviewer_rate, F.Rate),
            ("fixed_cost", self.fixed_cost, F.Money),
            ("completions", self.completions, F.Quantity),
            ("actor", self.actor, Actor),
            ("reviewer", self.reviewer, Actor),
        ):
            if not isinstance(value, kind):
                raise OperatingModelRefused(
                    f"{self.scenario_id}.{name} is {type(value).__name__}, not "
                    f"{kind.__name__}")
        if not isinstance(self.provenance, F.Provenance):
            raise OperatingModelRefused(
                f"{self.scenario_id}: a scenario with no provenance is a "
                "business plan nobody wrote")
        self.require_one_currency()
        if not isinstance(self.collection, Decimal):
            raise OperatingModelRefused(
                f"{self.scenario_id}.collection is "
                f"{type(self.collection).__name__}; write it as a decimal string. "
                "A binary float is refused here for the same reason money is: "
                "Decimal(0.1) is not one tenth")
        if not (Decimal(0) <= self.collection <= Decimal(1)):
            raise OperatingModelRefused(
                f"{self.scenario_id}.collection is "
                f"{F.decimal_string(self.collection)}; a share of revenue "
                "collected is between 0 and 1")
        # A rescue is a completion that needed extra reviewer time, so it cannot
        # outnumber the completions. Refusing it here keeps `labor.cost`'s
        # coverage ("only rescues incur additional reviewer time") honest.
        if self.rescues.amount > self.completions.amount:
            raise OperatingModelRefused(
                f"{self.scenario_id}: {F.decimal_string(self.rescues.amount)} "
                f"rescue(s) among {F.decimal_string(self.completions.amount)} "
                "completion(s); a rescue is one of the completions")

    def require_one_currency(self) -> None:
        labels = {self.fee_per_completion.currency.label,
                  self.nonlabor_cost_per_completion.currency.label,
                  self.fixed_cost.currency.label, self.desk_rate.currency.label,
                  self.extra_reviewer_rate.currency.label, self.currency}
        if len(labels) > 1:
            raise F.CurrencyMismatch(sorted(labels)[0], sorted(labels)[1],
                                      "price one scenario in")

    def provenance_map(self) -> dict[str, F.Provenance]:
        """One entry per input, all pointing at this scenario's own locators.

        Derived rather than hand-kept: a scenario that gained an input without a
        provenance would otherwise pass every check here and fail inside M6.1's
        `_bind` with a message about a name, not about the scenario.
        """
        base = self.provenance
        return {
            "completions": base,
            "desk_minutes_per_completion": base,
            "desk_rate": base,
            "rescues": base,
            "extra_minutes_per_rescue": base,
            "extra_reviewer_rate": base,
            "quantity": base,
            "per_unit_amount": base,
            "price_per_unit": base,
            "variable_cost_per_unit": base,
            "setup_cost": base,
            "material_per_unit": base,
        }

    def per_completion_contribution(self) -> F.Money:
        """fee - nonlabor - desk. What one completion leaves before rework.

        This is `unit.cost`'s complement and it is *not* priced by a formula: it
        is a subtraction of three declared amounts, which is what M6.1's
        `batch.contribution` takes as `price - variable`. The subtraction happens
        once, here, and `gross_contribution` uses the registry's own product of it
        with the quantity.
        """
        return (self.fee_per_completion
                .minus(self.nonlabor_cost_per_completion)
                .minus(self._desk_cost_per_completion()))

    def _desk_cost_per_completion(self) -> F.Money:
        cost, _ = self.desk_rate.cost_over(self.desk_minutes_per_completion)
        return cost

    def _rescue_cost(self) -> F.Money:
        """One rescue's extra reviewer time, priced at the reviewer's rate."""
        cost, _ = self.extra_reviewer_rate.cost_over(self.extra_minutes_per_rescue)
        return cost

    def rework_cost(self) -> F.Money:
        """The whole period's rework, priced by `labor.cost`'s own rescue line."""
        return F.Money.of(_term(_labor(self), "rescue_cost"), self.currency)

    def as_json(self) -> dict[str, Any]:
        return {
            "scenario_id": self.scenario_id,
            "label": self.label,
            "currency": self.currency,
            "period": self.period.as_json(),
            "actor": self.actor.as_json(),
            "reviewer": self.reviewer.as_json(),
            "fee_per_completion": F.decimal_string(self.fee_per_completion.amount),
            "nonlabor_cost_per_completion": F.decimal_string(
                self.nonlabor_cost_per_completion.amount),
            "desk_minutes_per_completion": F.decimal_string(
                self.desk_minutes_per_completion.amount),
            "desk_minutes_basis": self.desk_minutes_per_completion.basis.value,
            "desk_rate": F.decimal_string(self.desk_rate.amount),
            "desk_rate_per": self.desk_rate.per.value,
            "rescues": F.decimal_string(self.rescues.amount),
            "extra_minutes_per_rescue": F.decimal_string(
                self.extra_minutes_per_rescue.amount),
            "extra_minutes_basis": self.extra_minutes_per_rescue.basis.value,
            "extra_reviewer_rate": F.decimal_string(
                self.extra_reviewer_rate.amount),
            "extra_reviewer_rate_per": self.extra_reviewer_rate.per.value,
            "fixed_cost": F.decimal_string(self.fixed_cost.amount),
            "completions": F.decimal_string(self.completions.amount),
            "collection": F.decimal_string(self.collection),
            "capacity": None if self.capacity is None else self.capacity.as_json(),
            "provenance": self.provenance.as_json(),
        }


# --------------------------------------------------------------------------
# Pricing one line: every multiplication goes through formulas.run
# --------------------------------------------------------------------------

def _total(scenario: Scenario, quantity: F.Quantity,
           per_unit: F.Money) -> F.FormulaResult:
    """`period.total` — quantity x per_unit_amount, through the registry."""
    return F.run(
        "period.total",
        {"quantity": quantity, "per_unit_amount": per_unit},
        rounding=F.RoundingMode.HALF_UP,
        provenance={"quantity": scenario.provenance,
                    "per_unit_amount": scenario.provenance})


def _labor(scenario: Scenario) -> F.FormulaResult:
    """`labor.cost` — desk minutes plus rescue minutes, each at its own rate."""
    return F.run(
        "labor.cost",
        {"completions": scenario.completions,
         "desk_minutes_per_completion": scenario.desk_minutes_per_completion,
         "desk_rate": scenario.desk_rate,
         "rescues": scenario.rescues,
         "extra_minutes_per_rescue": scenario.extra_minutes_per_rescue,
         "extra_reviewer_rate": scenario.extra_reviewer_rate},
        rounding=F.RoundingMode.HALF_UP,
        provenance=scenario.provenance_map())


def _contribution(scenario: Scenario, quantity: F.Quantity,
                  setup: F.Money) -> F.FormulaResult:
    """`batch.contribution` — quantity x (price - variable) - setup."""
    return F.run(
        "batch.contribution",
        {"quantity": quantity,
         "price_per_unit": scenario.fee_per_completion,
         "variable_cost_per_unit": scenario.nonlabor_cost_per_completion,
         "setup_cost": setup},
        rounding=F.RoundingMode.HALF_UP,
        provenance=scenario.provenance_map())


def _break_even(scenario: Scenario, price: F.Money, variable: F.Money,
                setup: F.Money) -> F.FormulaResult:
    """`batch.break_even` — setup / (price - variable), with the first whole unit."""
    return F.run(
        "batch.break_even",
        {"setup_cost": setup, "price_per_unit": price,
         "variable_cost_per_unit": variable},
        rounding=F.RoundingMode.HALF_UP,
        provenance=scenario.provenance_map())


def _require(result: F.FormulaResult, what: str) -> Decimal:
    """A formula's number, or a refusal naming the formula and its reason."""
    if not result.defined:
        raise OperatingModelRefused(
            f"{what} could not be priced: {result.formula_id} is undefined "
            f"({result.reason}): {result.message}")
    return result.number()


def _per_unit(break_even: F.FormulaResult) -> Decimal:
    """`batch.break_even`'s own per-unit contribution term.

    Read from the formula rather than recomputed here, so the refusal that says
    "each unit earns" is quoting the registry's figure.
    """
    return _term(break_even, "contribution_per_unit")


def _money(amount: Decimal, currency: str) -> F.Money:
    """A money amount at the two places a statement reports.

    The sum of two `Money` values is exact (`108` + `72` is `180`, not a float),
    but a sum of numbers that each carry two places can still print as `362.000`
    if one addend had more. Every amount that reaches a `Charge` or a `Statement`
    passes through here, so the statement is rounded once and the arithmetic
    beneath it keeps its full precision.
    """
    return F.Money.of(F.quantize(amount, 2, F.RoundingMode.HALF_UP), currency)


#: The coverage sentence this model must not silently contradict. M6.1 registers
#: `batch.contribution` as "every unit is produced and sold at the stated price",
#: and M6.2 prices *completions* with it, so the mapping is asserted rather than
#: left to a comment.
CONTRIBUTION_MAPPING = (
    "price_per_unit is the fee per paid completion, variable_cost_per_unit is the "
    "non-labour cost per completion, and setup_cost is the period's fixed cost "
    "plus its rework cost. The formula does not know it is being read this way; "
    "this tuple is the assertion that the reading is deliberate.")


def build_charges(scenario: Scenario) -> tuple[Charge, ...]:
    """Every line the statement carries, each priced by a registered formula.

    Five lines, and the fixed/rework split is visible rather than netted: a
    reader has to be able to see that rework costs money at reviewer rates while
    the fixed cost is charged once.
    """
    period, currency = scenario.period, scenario.currency
    operator, client, reviewer = scenario.actor, scenario.actor, scenario.reviewer

    revenue = _total(scenario, scenario.completions, scenario.fee_per_completion)
    nonlabor = _total(scenario, scenario.completions,
                      scenario.nonlabor_cost_per_completion)
    labour = _labor(scenario)
    desk = _total(scenario, scenario.completions,
                  scenario._desk_cost_per_completion())
    rescue_total = _total(scenario, scenario.rescues, scenario._rescue_cost())
    fixed = F.run(
        "period.total",
        {"quantity": F.Quantity.of("1", "period"), "per_unit_amount":
         scenario.fixed_cost},
        rounding=F.RoundingMode.HALF_UP,
        provenance={"quantity": scenario.provenance,
                    "per_unit_amount": scenario.provenance})

    charges = (
        Charge(label="fee_revenue", actor=client, kind=LineKind.REVENUE,
               unit=scenario.completions.unit,
               quantity=scenario.completions.amount,
               period=period, amount=_money(_require(revenue, "fee revenue"),
                                            currency),
               formula_id="period.total", provenance=scenario.provenance,
               terms=revenue.terms),
        # Non-labour cost and desk labour are separate lines even though
        # `per_completion_contribution` also subtracts them: a statement that
        # showed only the net would hide which cost moved.
        Charge(label="nonlabor_cost", actor=operator, kind=LineKind.COST,
               unit=scenario.completions.unit,
               quantity=scenario.completions.amount,
               period=period, amount=_money(_require(nonlabor, "nonlabor"),
                                            currency),
               formula_id="period.total", provenance=scenario.provenance,
               terms=nonlabor.terms),
        Charge(label="desk_labor", actor=operator, kind=LineKind.COST,
               unit="hour", quantity=_term(labour, "desk_hours"),
               period=period, amount=_money(_term(labour, "desk_cost"), currency),
               formula_id="labor.cost", provenance=scenario.provenance,
               terms=labour.terms),
        Charge(label="rework_labor", actor=reviewer, kind=LineKind.COST,
               unit="hour", quantity=_term(labour, "rescue_hours"),
               period=period, amount=_money(_term(labour, "rescue_cost"),
                                            currency),
               formula_id="labor.cost", provenance=scenario.provenance,
               terms=labour.terms),
        Charge(label="fixed_cost", actor=operator, kind=LineKind.COST,
               unit="period", quantity=Decimal(1),
               period=period, amount=_money(_require(fixed, "fixed cost"),
                                            currency),
               formula_id="period.total", provenance=scenario.provenance,
               terms=fixed.terms),
    )
    # `rescue_total` and `desk` are priced so their figures are available to a
    # caller that wants them, but the two labour lines come from `labor.cost`'s own
    # terms — one formula, one answer, two lines. A second computation of the same
    # desk cost is how a statement and a total disagree. Compared by VALUE, not by
    # Decimal identity: `labor.cost` carries the exact product while
    # `period.total` carries it quantized, so `78.000` and `78.00` are the same
    # amount at different exponents and `Decimal.__eq__` treats them as such only
    # after `quantize`.
    assert rescue_total.defined and (rescue_total.number() == _term(labour,
                                                                  "rescue_cost")
                                     or _money(rescue_total.number(), currency)
                                     == _money(_term(labour, "rescue_cost"),
                                               currency))
    assert desk.defined and (desk.number() == _term(labour, "desk_cost")
                             or _money(desk.number(), currency)
                             == _money(_term(labour, "desk_cost"), currency))
    return charges


def _term(result: F.FormulaResult, name: str) -> Decimal:
    for term in result.terms:
        if term.name == name:
            return term.value
    raise OperatingModelRefused(
        f"{result.formula_id} reports no term {name!r}; its terms are "
        f"{[term.name for term in result.terms]}")


# --------------------------------------------------------------------------
# Invoices from a scenario's collection share
# --------------------------------------------------------------------------

def invoices_for(scenario: Scenario, provenance: F.Provenance | None = None
                 ) -> tuple[Invoice, ...]:
    """Split fee revenue into a collected invoice and a signed, uncollected one.

    The split is arithmetic on declared inputs, not a rounding of reality: the
    scenario declares `collection`, the collected invoice is that share of revenue,
    and the remainder is a signed invoice with no collection date. When
    `collection` is 1 the second invoice is absent — nothing is invented at zero.
    """
    source = provenance or scenario.provenance
    revenue = _total(scenario, scenario.completions, scenario.fee_per_completion)
    total = F.Money.of(_require(revenue, "fee revenue"), scenario.currency)
    collected_amount = _money(
        total.times(scenario.collection).amount, scenario.currency)
    outstanding = total.minus(collected_amount)
    invoices: list[Invoice] = []
    if collected_amount.amount > 0:
        invoices.append(Invoice(
            invoice_id=f"{scenario.scenario_id}.collected",
            actor=scenario.actor, amount=collected_amount,
            status=InvoiceStatus.COLLECTED, period=scenario.period,
            provenance=source,
            signed_on=scenario.period.label,
            collected_on=scenario.period.label))
    if outstanding.amount > 0:
        invoices.append(Invoice(
            invoice_id=f"{scenario.scenario_id}.signed",
            actor=scenario.actor, amount=outstanding,
            status=InvoiceStatus.SIGNED, period=scenario.period,
            provenance=source, signed_on=scenario.period.label))
    if not invoices:
        # Zero revenue is a real period, and it still needs a record: the absence
        # of an invoice is not the absence of a period.
        invoices.append(Invoice(
            invoice_id=f"{scenario.scenario_id}.nil",
            actor=scenario.actor, amount=F.Money.of("0.00", scenario.currency),
            status=InvoiceStatus.VOID, period=scenario.period, provenance=source))
    return tuple(invoices)


# --------------------------------------------------------------------------
# The conclusion, and why infeasibility is its own member
# --------------------------------------------------------------------------

def _conclude(*, net: Decimal, break_even: F.FormulaResult,
              capacity: Capacity | None, driver: str) -> tuple[Conclusion, str]:
    """Name what the arithmetic establishes, and say which fact it rests on.

    The order matters. A **capacity** cap is checked before a shortfall, because
    "you cannot sell enough units" is a different finding from "you do not earn
    enough per unit": with a cap of 33 the B-BATCH fixture fails to break even
    although every unit contributes `15.00`, and calling that a shortfall would
    blame the economics for a volume constraint.

    A **nonpositive contribution** is checked before both, because in that case no
    quantity helps and a capacity is irrelevant — the batch is not merely capped,
    it is unrecoverable at any size.
    """
    if not break_even.defined:
        return (Conclusion.NO_FINITE_BREAK_EVEN,
                f"{break_even.message} No quantity recovers the period's setup, so "
                f"the net is negative at every volume rather than at this one "
                f"({F.decimal_string(net)} at the declared volume).")
    first_whole = _term(break_even, "first_whole_unit")
    exact = _term(break_even, "break_even_exact")
    if capacity is not None:
        cap = capacity.driver_cap()
        if capacity.driver_unit != driver:
            raise OperatingModelRefused(
                f"capacity caps {capacity.driver_unit}(s) and the period is "
                f"measured in {driver}(s); break-even cannot be compared with it")
        if first_whole > cap:
            return (Conclusion.INFEASIBLE_CAPACITY,
                    f"break-even needs {F.decimal_string(first_whole)} "
                    f"{driver}(s) ({F.decimal_string(exact)} exactly) and capacity "
                    f"admits {F.decimal_string(cap)}: {capacity.reason}. The "
                    "per-unit economics are not the obstacle — "
                    f"{F.decimal_string(_per_unit(break_even))} per unit is "
                    "earned — the available volume is.")
    if net < 0:
        return (Conclusion.SHORTFALL,
                f"net is {F.decimal_string(net)} at "
                f"{F.decimal_string(first_whole)} "
                f"{driver}(s) of break-even, and capacity admits more: the volume "
                "needed exists, the period simply did not reach it.")
    return (Conclusion.SURPLUS,
            f"net is {F.decimal_string(net)} at the declared volume, past the "
            f"{F.decimal_string(first_whole)} {driver}(s) of break-even.")


def build_statement(scenario: Scenario, basis: AccountingBasis) -> Statement:
    """One period, on one basis, with every line priced and attributed.

    The accrual statement's `revenue` is what the period earned; the cash
    statement's is what arrived. They are built from the same charges and differ
    only in which `Invoice` amounts are counted — which is exactly the mechanism a
    single revenue field could not express.
    """
    charges = build_charges(scenario)
    invoices = invoices_for(scenario)
    currency = scenario.currency

    revenue_charges = [charge.amount for charge in charges
                       if charge.kind is LineKind.REVENUE]
    cost_charges = [charge.amount for charge in charges
                    if charge.kind is LineKind.COST]
    gross_revenue = _sum(revenue_charges, what=f"{scenario.scenario_id} revenue")
    costs = _sum(cost_charges, what=f"{scenario.scenario_id} costs")

    if basis is AccountingBasis.CASH:
        received = _sum((invoice.received() for invoice in invoices),
                        what=f"{scenario.scenario_id} received")
        receivables = _sum((invoice.receivable() for invoice in invoices),
                           what=f"{scenario.scenario_id} receivable")
        # The cash statement's revenue is what arrived, not what was billed. The
        # difference from the accrual figure is exactly `receivables`, asserted
        # below so a caller cannot build a cash statement that reports the accrual
        # number.
        revenue = received
        if revenue.plus(receivables).amount != gross_revenue.amount:
            raise OperatingModelRefused(
                f"{scenario.scenario_id}: received "
                f"{F.decimal_string(revenue.amount)} + receivable "
                f"{F.decimal_string(receivables.amount)} is not the billed revenue "
                f"{F.decimal_string(gross_revenue.amount)}; the two bases must "
                "account for the same invoices")
    else:
        revenue = gross_revenue
        receivables = _sum((invoice.receivable() for invoice in invoices),
                           what=f"{scenario.scenario_id} receivable")
        recognised = _sum((invoice.recognised() for invoice in invoices),
                          what=f"{scenario.scenario_id} recognised")
        if recognised.amount != gross_revenue.amount:
            raise OperatingModelRefused(
                f"{scenario.scenario_id}: recognised "
                f"{F.decimal_string(recognised.amount)} is not the billed revenue "
                f"{F.decimal_string(gross_revenue.amount)}")

    net = revenue.minus(costs)

    # The break-even and the contribution, through the registry. `setup` is fixed
    # plus rework, because rework is recovered by contribution exactly like the
    # fixed cost is — and the statement above already charged both.
    rework = scenario.rework_cost()
    setup = scenario.fixed_cost.plus(rework)
    variable = scenario.nonlabor_cost_per_completion.plus(
        scenario._desk_cost_per_completion())
    break_even = _break_even(scenario, scenario.fee_per_completion, variable, setup)
    conclusion, message = _conclude(
        net=net.amount, break_even=break_even, capacity=scenario.capacity,
        driver=scenario.completions.unit)

    return Statement(
        basis=basis, period=scenario.period, currency=currency, charges=charges,
        revenue=revenue, costs=costs, net=net, receivables=receivables,
        invoices=invoices, capacity=scenario.capacity, conclusion=conclusion,
        message=message)


def both_statements(scenario: Scenario) -> tuple[Statement, Statement]:
    """The accrual statement and the cash statement, in that order.

    Returned together because a caller that reads only one of them has read half
    the period — and the difference between them is a finding, not a footnote.
    """
    accrual = build_statement(scenario, AccountingBasis.ACCRUAL)
    cash = build_statement(scenario, AccountingBasis.CASH)
    if cash.revenue.plus(cash.receivables).amount != accrual.revenue.amount:
        raise OperatingModelRefused(
            f"{scenario.scenario_id}: cash revenue "
            f"{F.decimal_string(cash.revenue.amount)} + receivables "
            f"{F.decimal_string(cash.receivables.amount)} is not accrual revenue "
            f"{F.decimal_string(accrual.revenue.amount)}")
    return accrual, cash


# --------------------------------------------------------------------------
# Batch economics: contribution, capacity and the four conclusions
# --------------------------------------------------------------------------

@dataclass(frozen=True)
class BatchReport:
    """One batch quantity's contribution, with the capacity that may cap it.

    Three figures, because two of them disagree the moment a cap binds:

    * `requested` — what was asked for, and the contribution *if it could be
      produced*. A hypothetical;
    * `achievable` — `min(requested, cap)`, which is what the period can actually
      be;
    * `contribution` — priced at `achievable`, so the reported net is the net of a
      period that can happen.

    `contribution_per_unit` is carried beside it because the two answer different
    questions: a negative total with a positive per-unit figure is a volume
    problem, and without the per-unit figure a reader cannot tell.

    The 34-unit/33-cap fixture is why this exists. Its `requested` net is `10.00`
    and its `achievable` net is `-5.00`; reporting only one of them would either
    claim a profit the cap forbids or hide that each unit does earn `15.00`.
    """

    requested: F.Quantity
    achievable: F.Quantity
    price: F.Money
    variable_cost: F.Money
    setup: F.Money
    contribution: F.FormulaResult
    requested_contribution: F.FormulaResult
    break_even: F.FormulaResult
    capacity: Capacity | None
    conclusion: Conclusion
    message: str

    def __post_init__(self) -> None:
        if not isinstance(self.requested, F.Quantity):
            raise OperatingModelRefused(
                "a batch report needs a Quantity to be about")
        if self.achievable.unit != self.requested.unit:
            raise OperatingModelRefused(
                f"requested is in {self.requested.unit}(s) and achievable in "
                f"{self.achievable.unit}(s)")
        if self.achievable.amount > self.requested.amount:
            raise OperatingModelRefused(
                "a capacity cannot admit more than was requested")

    @property
    def per_unit(self) -> Decimal:
        """Contribution per unit, which exists even when break-even does not.

        Read from `batch.contribution` rather than from `batch.break_even`,
        because at a nonpositive contribution the break-even is undefined and
        carries no terms — and "each unit earns 0.00" is precisely the finding
        that a reader needs in that case.
        """
        return _term(self.contribution, "contribution_per_unit")

    @property
    def net(self) -> Decimal:
        """The contribution at the achievable quantity. The real answer."""
        return self.contribution.number()

    @property
    def requested_net(self) -> Decimal:
        """The contribution at the requested quantity. A hypothetical, if capped."""
        return self.requested_contribution.number()

    @property
    def capped(self) -> bool:
        return self.achievable.amount != self.requested.amount

    @property
    def first_whole_unit(self) -> Decimal | None:
        if not self.break_even.defined:
            return None
        return _term(self.break_even, "first_whole_unit")

    def as_json(self) -> dict[str, Any]:
        return {
            "schema_version": SCHEMA_VERSION,
            "requested_quantity": F.decimal_string(self.requested.amount),
            "achievable_quantity": F.decimal_string(self.achievable.amount),
            "unit": self.requested.unit,
            "currency": self.price.currency.label,
            "price_per_unit": F.decimal_string(self.price.amount),
            "variable_cost_per_unit": F.decimal_string(self.variable_cost.amount),
            "setup_cost": F.decimal_string(self.setup.amount),
            "contribution_per_unit": F.decimal_string(self.per_unit),
            "contribution": F.decimal_string(self.net),
            "contribution_at_requested": F.decimal_string(self.requested_net),
            "capped": self.capped,
            "break_even": {
                "status": self.break_even.status.value,
                "value": (None if self.break_even.value is None
                          else F.decimal_string(self.break_even.value)),
                "first_whole_unit": (None if self.first_whole_unit is None
                                     else F.decimal_string(self.first_whole_unit)),
                "reason": (None if self.break_even.reason is None
                           else self.break_even.reason.value),
            },
            "capacity": None if self.capacity is None else self.capacity.as_json(),
            "conclusion": self.conclusion.value,
            "omissions": list(OMISSIONS),
            "message": self.message,
        }


def batch_report(*, quantity: F.Quantity, price: F.Money, variable_cost: F.Money,
                 setup: F.Money, provenance: F.Provenance,
                 capacity: Capacity | None = None) -> BatchReport:
    """Price one batch and name its conclusion.

    Every figure comes from `formulas.run`: the contribution from
    `batch.contribution`, the break-even from `batch.break_even`. This function
    decides only *which* conclusion the two produce, which is a fact about the
    reading and not about the arithmetic.

    The cap is applied **before** the conclusion, not after it. With 34 units
    requested and a 33-unit cap, the achievable contribution is `-5.00` and the
    conclusion is `infeasible_capacity`; a report that priced 34 and then said
    `infeasible` would carry a `+10.00` beside a finding of impossibility.
    """
    inputs_provenance = {"quantity": provenance, "price_per_unit": provenance,
                         "variable_cost_per_unit": provenance,
                         "setup_cost": provenance}
    if capacity is not None and capacity.driver_unit != quantity.unit:
        raise OperatingModelRefused(
            f"capacity caps {capacity.driver_unit}(s) and the batch is measured in "
            f"{quantity.unit}(s); the two are not comparable")
    achievable = quantity if capacity is None else F.Quantity(
        min(quantity.amount, capacity.driver_cap()), quantity.unit,
        whole=quantity.whole)

    def price_at(at: F.Quantity) -> F.FormulaResult:
        return F.run(
            "batch.contribution",
            {"quantity": at, "price_per_unit": price,
             "variable_cost_per_unit": variable_cost, "setup_cost": setup},
            rounding=F.RoundingMode.HALF_UP, provenance=inputs_provenance)

    contribution = price_at(achievable)
    requested_contribution = (contribution if achievable == quantity
                              else price_at(quantity))
    break_even = F.run(
        "batch.break_even",
        {"setup_cost": setup, "price_per_unit": price,
         "variable_cost_per_unit": variable_cost},
        rounding=F.RoundingMode.HALF_UP,
        provenance=inputs_provenance)
    if not contribution.defined:
        raise OperatingModelRefused(
            f"batch.contribution is undefined: {contribution.message}")
    net = contribution.number()
    conclusion, message = _conclude(net=net, break_even=break_even,
                                    capacity=capacity, driver=quantity.unit)
    return BatchReport(requested=quantity, achievable=achievable, price=price,
                        variable_cost=variable_cost, setup=setup,
                        contribution=contribution,
                        requested_contribution=requested_contribution,
                        break_even=break_even, capacity=capacity,
                        conclusion=conclusion, message=message)


def capacity_allows(quantity: F.Quantity, capacity: Capacity | None) -> bool:
    """Whether the declared capacity admits this quantity. No capacity admits all."""
    if capacity is None:
        return True
    return capacity.allows(quantity)


# --------------------------------------------------------------------------
# Decoding the committed case file
# --------------------------------------------------------------------------
#
# `evals/economics/operating_cases.jsonl` stores a scenario's inputs in a tagged
# form, `formulas.decode_input`'s own vocabulary, so the file carries each
# dimension rather than relying on a field name. The decoder refuses a payload it
# cannot type instead of guessing, which is the same choice M6.1 made.

#: Every field `decode_scenario` requires. Named here so a short object is refused
#: with the list of what is absent rather than a `KeyError` from the middle of a
#: constructor.
REQUIRED_SCENARIO_FIELDS: tuple[str, ...] = (
    "scenario_id", "label", "currency", "period", "actor", "reviewer",
    "fee_per_completion", "nonlabor_cost_per_completion",
    "desk_minutes_per_completion", "desk_rate", "rescues",
    "extra_minutes_per_rescue", "extra_reviewer_rate", "fixed_cost",
    "completions", "provenance",
)


def decode_actor(payload: Mapping[str, Any], *, name: str) -> Actor:
    if not isinstance(payload, Mapping):
        raise OperatingModelRefused(f"{name}: an actor must be an object")
    return Actor.of(str(payload.get("actor_id") or ""),
                    str(payload.get("role") or ""))


def decode_period(payload: Mapping[str, Any], *, name: str) -> Period:
    if not isinstance(payload, Mapping):
        raise OperatingModelRefused(f"{name}: a period must be an object")
    return Period(str(payload.get("label") or ""), payload.get("days"))


def decode_capacity(payload: Mapping[str, Any] | None, *,
                    name: str) -> Capacity | None:
    if payload is None:
        return None
    if not isinstance(payload, Mapping):
        raise OperatingModelRefused(f"{name}: capacity must be an object or null")
    return Capacity(
        limit=F.Quantity.of(payload["limit"], str(payload.get("unit") or "")),
        driver_unit=str(payload.get("driver_unit") or ""),
        per_driver_unit=(
            F.decimal_of(payload["per_driver_unit"], field=f"{name}.per_driver_unit")
            if isinstance(payload.get("per_driver_unit"), str)
            else _decimal_payload(payload.get("per_driver_unit"), name)),
        reason=str(payload.get("reason") or ""),
        provenance=F.decode_provenance(payload.get("provenance") or {},
                                      name=name))


def _decimal_payload(value: Any, name: str) -> Decimal:
    """A JSON payload's per-driver factor. A float is refused, as everywhere."""
    if value is None:
        raise OperatingModelRefused(f"{name}: per_driver_unit is absent")
    if isinstance(value, (int, Decimal)) and not isinstance(value, bool):
        return F.decimal_of(value, field=f"{name}.per_driver_unit")
    raise OperatingModelRefused(
        f"{name}: per_driver_unit is {type(value).__name__}; write it as a decimal "
        "string so no binary float enters the model")


def decode_scenario(case: Mapping[str, Any]) -> Scenario:
    """One declared scenario from the committed JSONL, typed or refused."""
    missing = [name for name in REQUIRED_SCENARIO_FIELDS if name not in case]
    if missing:
        raise OperatingModelRefused(
            f"case {case.get('case_id')!r} is missing {missing}. Every field of a "
            "scenario is required: a omitted input is a claim nobody made, and "
            "defaulting it would price a business from a figure nobody supplied")
    provenance = F.decode_provenance(case["provenance"], name="provenance")
    return Scenario(
        scenario_id=str(case["scenario_id"]),
        label=str(case["label"]),
        currency=str(case["currency"]),
        period=decode_period(case["period"], name="period"),
        actor=decode_actor(case["actor"], name="actor"),
        reviewer=decode_actor(case["reviewer"], name="reviewer"),
        fee_per_completion=F.decode_input(case["fee_per_completion"],
                                         name="fee_per_completion"),
        nonlabor_cost_per_completion=F.decode_input(
            case["nonlabor_cost_per_completion"],
            name="nonlabor_cost_per_completion"),
        desk_minutes_per_completion=F.decode_input(
            case["desk_minutes_per_completion"],
            name="desk_minutes_per_completion"),
        desk_rate=F.decode_input(case["desk_rate"], name="desk_rate"),
        rescues=F.decode_input(case["rescues"], name="rescues"),
        extra_minutes_per_rescue=F.decode_input(
            case["extra_minutes_per_rescue"], name="extra_minutes_per_rescue"),
        extra_reviewer_rate=F.decode_input(case["extra_reviewer_rate"],
                                          name="extra_reviewer_rate"),
        fixed_cost=F.decode_input(case["fixed_cost"], name="fixed_cost"),
        completions=F.decode_input(case["completions"], name="completions"),
        provenance=provenance,
        capacity=decode_capacity(case.get("capacity"), name="capacity"),
        collection=(F.decimal_of(case["collection"], field="collection")
                    if "collection" in case else Decimal("1")),
    )


def decode_batch(case: Mapping[str, Any]) -> BatchReport:
    """One batch fixture from the committed JSONL, priced through the registry."""
    for name in ("quantity", "price", "variable_cost", "setup", "provenance"):
        if name not in case:
            raise OperatingModelRefused(
                f"batch case {case.get('case_id')!r} is missing {name!r}")
    provenance = F.decode_provenance(case["provenance"], name="provenance")
    return batch_report(
        quantity=F.decode_input(case["quantity"], name="quantity"),
        price=F.decode_input(case["price"], name="price"),
        variable_cost=F.decode_input(case["variable_cost"], name="variable_cost"),
        setup=F.decode_input(case["setup"], name="setup"),
        provenance=F.decode_provenance(case.get("input_provenance") or
                                       case["provenance"], name="input_provenance")
        if case.get("input_provenance") else provenance,
        capacity=decode_capacity(case.get("capacity"), name="capacity"))


def load_cases(path: Path | None = None) -> list[dict[str, Any]]:
    """Read the JSONL case file. Floats are refused at parse time, as M6.1 does."""
    target = path or DEFAULT_CASES
    cases: list[dict[str, Any]] = []
    for number, line in enumerate(target.read_text(encoding="utf-8").splitlines(),
                                   1):
        if not line.strip():
            continue
        try:
            cases.append(json.loads(line, parse_float=F._refuse_float))
        except ValueError as exc:
            raise OperatingModelRefused(f"{target.name}:{number}: {exc}") from None
    return cases


# --------------------------------------------------------------------------
# CLI
# --------------------------------------------------------------------------

def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(
        description=(__doc__ or "M6.2 operating model").splitlines()[0])
    parser.add_argument("--cases", default=str(DEFAULT_CASES),
                        help="JSONL case file to replay")
    parser.add_argument("--json", action="store_true", help="emit results as JSON")
    args = parser.parse_args(argv)

    rows: list[dict[str, Any]] = []
    failures = 0
    for case in load_cases(Path(args.cases)):
        kind = str(case.get("kind") or "scenario")
        try:
            if kind == "batch":
                report = decode_batch(case)
                payload = {"case_id": case.get("case_id"), "kind": kind,
                           "report": report.as_json()}
                expected = case.get("expect") or {}
                ok = (report.conclusion.value == expected.get("conclusion")
                      and F.decimal_string(report.net) == expected.get("contribution")
                      and ("per_unit" not in expected
                           or F.decimal_string(report.per_unit)
                           == expected["per_unit"]))
            else:
                scenario = decode_scenario(case)
                accrual, cash = both_statements(scenario)
                payload = {"case_id": case.get("case_id"), "kind": kind,
                           "accrual": accrual.as_json(), "cash": cash.as_json()}
                expected = case.get("expect") or {}
                ok = (accrual.conclusion.value == expected.get("conclusion")
                      and F.decimal_string(accrual.net.amount) == expected.get("net")
                      and F.decimal_string(cash.net.amount) == expected.get("cash_net"))
        except OperatingModelRefused as refused:
            payload = {"case_id": case.get("case_id"), "kind": kind,
                       "refused": str(refused)}
            ok = (case.get("expect") or {}).get("refused") is True
        failures += 0 if ok else 1
        rows.append({"ok": ok, **payload})
        if args.json:
            continue
        if "refused" in payload:
            print(f"{str(case.get('case_id')):<26} {kind:<9} refused: "
                  f"{payload['refused'][:70]} {'ok' if ok else 'MISMATCH'}")
            continue
        totals = (payload["report"] if kind == "batch" else payload["accrual"])
        print(f"{str(case.get('case_id')):<26} {kind:<9} "
              f"{totals['conclusion']:<20} "
              f"{totals.get('contribution', totals.get('totals', {}).get('net'))!s:<12} "
              f"{'ok' if ok else 'MISMATCH'}")

    if args.json:
        print(json.dumps({"cases": rows, "failures": failures}, indent=2,
                         sort_keys=True))
        return 0 if failures == 0 else 1
    print()
    print(f"{len(rows)} case(s), {failures} mismatch(es), "
          f"{len(F.SUPPORTED_FORMULAS)} formula(s) registered")
    return 0 if failures == 0 else 1


if __name__ == "__main__":
    sys.exit(main())


