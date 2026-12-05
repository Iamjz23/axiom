"""M6.4 — design alternatives to a rational refusal, and keep the refusal honest.

The clause this module is built for
-----------------------------------

    Compare the current workflow, a credible incumbent adjustment and distinct
    partner or entrant options. Select transformations such as batching,
    standardizing or redistributing work.

A "rational refusal" is the notebook deciding *not* to do something: not to
automate the desk, not to admit a partner, not to change the workflow. The failure
mode this ticket exists to prevent is that the refusal becomes a dead end — the
proposal was rejected and nobody can say what would have had to be true for it to
work. So a refusal here is a **generator**, not a full stop: it produces three
alternatives that survive it, and each one carries the assumption that would flip
the decision.

Three alternatives, structurally different, always
-------------------------------------------------

1. **The current workflow** (`kind="current_workflow"`, transformation `none`).
   Always present, always eligible on its own facts, never dismissed. It is the
   baseline, and it is an explicit case with its own seven fields — not the
   absence of an option.
2. **A credible incumbent adjustment** (`kind="incumbent_adjustment"`): the *same*
   actor doing the work differently — the transformation named in the build line
   (batching, standardizing, redistributing).
3. **A distinct partner or entrant** (`kind="partner_or_entrant"`): a *different*
   actor doing the work, carrying the liability it takes on.

`Design.__post_init__` refuses anything that is not exactly one of each, and
`Alternative.__post_init__` refuses a partner option that names a single actor,
because "a different actor doing it" is what makes that kind different from an
incumbent adjustment.

The seven fields, and the two that are easy to get wrong
-------------------------------------------------------

Every alternative carries `payer`, `actor`, `control_rights`, `quality_floor`,
`cost_or_liability_transfer`, `required_demand` and
`decision_flipping_assumption` as **typed fields**, not prose in a docstring:

* `control_rights` — who can veto or must sign off. This is the field that makes
  clause 1 work: a regulated sign-off is a *control right*, not a task, so an
  automation proposal that priced it as removable labour is wrong about a right.
  `ControlRight.removable` is false for every right somebody is accountable for,
  and constructing a `regulated_sign_off` with `preserved=False` raises.
* `cost_or_liability_transfer` — a cost that moves is not a cost that disappears.
  The transfer names the actor it moves to and the counter-charge that actor
  levies for carrying it, and `effective_cost()` reports amount + charge so a
  reader never sees the moved figure alone.

Each alternative's economics is an `Economics`: a revenue line priced by
`period.total` from its `RequiredDemand`, and cost lines each priced by a
registered formula (`labor.cost` or `period.total`). Nothing here multiplies.

Clause 1: the automation proposal, overturned
---------------------------------------------

`automation_proposal()` prices the same proposal two ways through **M6.1's
registry**, as two M6.2 `Statement`s:

* **naive** — desk entry is automated away (0 desk minutes), a licence fee per
  completion replaces it, exception review contributes **0** minutes because "the
  automation handles it", and the regulated sign-off is not charged at all.
* **disciplined** — the same desk and licence, with the sign-off preserved and
  charged at the reviewer's rate (one sign-off per completion), and exception
  review charged at the packet's own 18 other-staff minutes per exception
  (`L-19`).

Naive returns `+36.00`; disciplined returns `-21.00`. The two omitted items total
`57.00`, and **either one alone leaves the proposal positive** (`+6.00` with only
the sign-off charged, `+9.00` with only exception review charged). That is why the
clause says *and*: both omissions together overturn the case, and the reversion
harness in `test_m6_4.py` drops each one separately and records that the proposal
survives — which is what makes "preserving sign-off **and** charging exception
review" the load-bearing pair rather than a slogan.

Clause 2: a precedent is not paying demand
-----------------------------------------

`assess_demand()` imports `EPISTEMIC` from `domain/commands.py` and follows M4.5's
`library_is_not_target_evidence` shape exactly: a precedent is evidence that a
mechanism worked *somewhere else*, so it cannot establish that **this** segment
will pay. Two guards, the same two M4.5 used:

* **at the gate** — a demand record whose `basis` is `named_precedent` is refused
  with `precedent_is_not_paying_demand` and recorded, not counted;
* **at the status** — the claim's status is `min(claimed, ceiling)` computed from
  *segment* evidence alone, and `precedent_contribution` is always `"none"`.

`RequiredDemand.compare_with()` puts the surviving demand beside a `Capacity` the
way M6.3's `batch_report` does, and a demand in a different unit raises rather than
being compared with a cap it does not share a dimension with.

Clause 3: eligibility is not novelty
------------------------------------

`eligible()` reads exactly four things — demand established, a quality floor that
is not `none_declared`, control rights preserved, and a required demand the
capacity admits. It does **not** read `kind`, `transformation`, or any notion of
"exciting". A generator that admitted only the novel options would have quietly
made "do nothing" ineligible and biased every comparison. `rank()` orders by
`net_benefit` alone, so the baseline competes on the same figure as everything
else and can take first place.

Run it
------

    env -u PYTHONPATH uv run --project services/api python \
        -m axiom.reasoning.reconstruct
"""

from __future__ import annotations

import argparse
import json
import sys
from dataclasses import dataclass
from decimal import Decimal
from pathlib import Path
from typing import Any, Iterable, Mapping, Sequence

from ..domain.commands import EPISTEMIC as EPISTEMIC_ORDER
from ..domain.errors import invalid_operation
from ..simulation import formulas as F
from ..simulation import operating_model as M

SCHEMA_VERSION = 1

HERE = Path(__file__).resolve()
ROOT = HERE.parents[4]
DEFAULT_CASES = ROOT / "evals" / "economics" / "reconstruction_cases.jsonl"

#: The repository's epistemic order, imported from the one place it is defined
#: (`domain/commands.py`). A local redefinition — which is how two vocabularies
#: start — is refused by `test_m6_4.py`, which asserts this object *is* that tuple.
EPISTEMIC: tuple[str, ...] = EPISTEMIC_ORDER


# --------------------------------------------------------------------------
# Vocabulary: closed sets, declared as tuples so the contract can read them
# --------------------------------------------------------------------------

#: What kind of thing an alternative is. Exactly three, and the current workflow
#: is one of them so "do nothing" is a case rather than an omission.
ALTERNATIVE_KINDS: tuple[str, ...] = (
    "current_workflow",
    "incumbent_adjustment",
    "partner_or_entrant",
)

#: The transformations the ticket names, plus `none` for the baseline. A closed
#: enum: an alternative that performs no transformation is the current workflow,
#: and it says so rather than leaving the field blank.
TRANSFORMATIONS: tuple[str, ...] = (
    "none",
    "batching",
    "standardizing",
    "redistributing",
)

#: Why an alternative was not eligible. Each is a fact about the case, not a mood.
INELIGIBILITY_REASONS: tuple[str, ...] = (
    "demand_not_established",     # nobody established that this segment pays
    "quality_floor_unmet",        # the declared floor is below what is required
    "control_right_violated",     # it would remove a right somebody must hold
    "capacity_exceeded",          # required demand exceeds the declared capacity
)

#: Why a demand record is not evidence of paying demand. One code for one mistake,
#: in the style M4.5 used for `library_is_not_target_evidence`.
REFUSAL_CODES: tuple[str, ...] = (
    "precedent_is_not_paying_demand",   # a named precedent, not this segment
    "assumption_is_not_demand",         # our own working assumption
    "no_segment_evidence",              # nothing supplied at all
)

#: How a piece of demand evidence came to be known. `named_precedent` and
#: `assumed` are in the set so they can be *recorded and refused*, not so they can
#: be used.
DEMAND_EVIDENCE_KINDS: tuple[str, ...] = (
    "paid_invoice", "segment_survey", "trial_conversion", "named_precedent",
    "assumed",
)

#: The kinds that can establish paying demand. The precedent is deliberately absent.
DEMAND_EVIDENCE_ACCEPTED: tuple[str, ...] = (
    "paid_invoice", "segment_survey", "trial_conversion",
)

#: The status a kind of demand evidence can support at most.
DEMAND_CEILING: dict[str, str] = {
    "paid_invoice": "verified_observation",
    "trial_conversion": "sourced_report",
    "segment_survey": "sourced_report",
    "named_precedent": "hypothesis",
    "assumed": "assumption",
}

DEMAND_DECISIONS: tuple[str, ...] = ("established", "refused", "scoped_question")

#: What a control right is. A right is not a task: `regulated_sign_off` cannot be
#: automated away because removing it removes the person who is accountable, and
#: that is a change in who holds the right rather than in how the work is done.
CONTROL_RIGHTS: tuple[str, ...] = (
    "regulated_sign_off",
    "exception_approval",
    "fee_setting",
    "data_access",
    "none",
)

#: The rights an alternative may not remove and still be eligible.
IRREMOVABLE_RIGHTS: tuple[str, ...] = ("regulated_sign_off", "exception_approval")

#: The qualities a floor can be stated in.
QUALITY_FLOORS: tuple[str, ...] = (
    "regulated_sign_off_preserved",
    "error_rate_not_worse",
    "turnaround_not_worse",
    "none_declared",
)

#: Which way a cost or liability moves.
TRANSFER_DIRECTIONS: tuple[str, ...] = ("to_partner", "to_client", "retained",
                                        "removed")

assert tuple(ALTERNATIVE_KINDS) == ("current_workflow", "incumbent_adjustment",
                                    "partner_or_entrant")
assert tuple(TRANSFORMATIONS) == ("none", "batching", "standardizing",
                                  "redistributing")


def _require(condition: bool, message: str) -> None:
    if not condition:
        raise invalid_operation(message)


def rank_status(status: str) -> int:
    """Strength of an epistemic status, from the repository's own order."""
    if status not in EPISTEMIC:
        raise invalid_operation(f"unknown epistemic status {status!r}")
    return len(EPISTEMIC) - 1 - EPISTEMIC.index(status)


def weakest(statuses: Iterable[str]) -> str:
    values = list(statuses)
    if not values:
        return "unknown"
    return min(values, key=rank_status)


# --------------------------------------------------------------------------
# Typed fields
# --------------------------------------------------------------------------

@dataclass(frozen=True)
class ControlRight:
    """Who can veto or must sign off, and whether the right survives the change.

    `preserved` is what makes clause 1 checkable. A `regulated_sign_off` or an
    `exception_approval` recorded with `preserved=False` raises here, because those
    are rights somebody is accountable for: removing one is a change of who holds
    it, and this model refuses to express that as a saved task.
    """

    right: str
    holder: str
    preserved: bool
    veto: bool = True
    ref: str = ""

    def __post_init__(self) -> None:
        _require(self.right in CONTROL_RIGHTS,
                 f"control right must be one of {CONTROL_RIGHTS}; got {self.right!r}")
        _require(bool(self.holder.strip()),
                 "a control right needs a holder; a right nobody holds is not a right")
        _require(not (self.right in IRREMOVABLE_RIGHTS and not self.preserved),
                 f"{self.right} cannot be recorded as removed: it is a right "
                 "somebody is accountable for, and removing it is a change of who "
                 "holds it, which this model refuses to express as a saved task")

    @property
    def removable(self) -> bool:
        """A right is removable only if it is `none` — that is, if there is none."""
        return self.right == "none"

    def as_json(self) -> dict[str, Any]:
        return {"right": self.right, "holder": self.holder,
                "preserved": self.preserved, "veto": self.veto,
                "ref": self.ref, "removable": self.removable}


@dataclass(frozen=True)
class QualityFloor:
    """The quality level the work must not fall below, in a closed vocabulary."""

    basis: str
    statement: str
    ref: str = ""

    def __post_init__(self) -> None:
        _require(self.basis in QUALITY_FLOORS,
                 f"quality floor must be one of {QUALITY_FLOORS}; got {self.basis!r}")
        _require(bool(self.statement.strip()),
                 f"a quality floor stated as {self.basis!r} needs its statement")

    def as_json(self) -> dict[str, Any]:
        return {"basis": self.basis, "statement": self.statement, "ref": self.ref}


@dataclass(frozen=True)
class CostTransfer:
    """A cost or liability that MOVES, and what the receiving actor charges for it.

    `amount` is the moved cost; `charge` is the counter-charge the receiving actor
    levies for carrying it. A transfer with a zero charge is a claim that the
    liability is free, which is the arithmetic clause 1 overturns — so
    `effective_cost()` is amount + charge and is what a comparison reads.
    """

    direction: str
    to_actor: str
    liability: str
    amount: F.Money
    charge: F.Money
    provenance: F.Provenance

    def __post_init__(self) -> None:
        _require(self.direction in TRANSFER_DIRECTIONS,
                 f"transfer direction must be one of {TRANSFER_DIRECTIONS}; got "
                 f"{self.direction!r}")
        _require(bool(self.to_actor.strip()),
                 "a cost transfer must name the actor it moves to")
        _require(bool(self.liability.strip()),
                 "a cost transfer must name the liability being carried; a moved "
                 "number with no liability behind it is a reclassification")
        for name in ("amount", "charge"):
            value = getattr(self, name)
            _require(isinstance(value, F.Money),
                     f"transfer {name} is {type(value).__name__}, not Money")
            _require(value.amount >= 0,
                     f"transfer {name} is negative; a credit is a different line")

    def effective_cost(self) -> F.Money:
        """What the moved work actually costs once the receiving actor charges."""
        return self.amount.plus(self.charge)

    def as_json(self) -> dict[str, Any]:
        return {
            "direction": self.direction,
            "to_actor": self.to_actor,
            "liability": self.liability,
            "amount": F.decimal_string(self.amount.amount),
            "charge": F.decimal_string(self.charge.amount),
            "effective_cost": F.decimal_string(self.effective_cost().amount),
            "currency": self.amount.currency.label,
            "provenance": self.provenance.as_json(),
        }


@dataclass(frozen=True)
class DemandRecord:
    """One piece of evidence about whether a segment pays, with its basis.

    `basis` is the field that makes the precedent refusal possible: a
    `named_precedent` is evidence that somebody else's segment paid, and it is
    recorded and refused rather than counted.
    """

    ref: str
    basis: str
    statement: str
    quantity: F.Quantity | None = None

    def __post_init__(self) -> None:
        _require(self.basis in DEMAND_EVIDENCE_KINDS,
                 f"demand evidence basis must be one of {DEMAND_EVIDENCE_KINDS}; "
                 f"got {self.basis!r}")
        _require(bool(self.ref.strip()),
                 "demand evidence needs a reference; an unreferenced claim about "
                 "demand cannot be checked")
        _require(len(self.statement.strip()) >= 24,
                 f"{self.ref}: demand evidence needs a statement of what was "
                 f"observed, not {self.statement!r}")

    @property
    def admissible(self) -> bool:
        return self.basis in DEMAND_EVIDENCE_ACCEPTED

    def as_json(self) -> dict[str, Any]:
        payload: dict[str, Any] = {
            "ref": self.ref, "basis": self.basis, "statement": self.statement,
            "admissible": self.admissible,
        }
        if self.quantity is not None:
            payload["quantity"] = F.decimal_string(self.quantity.amount)
            payload["unit"] = self.quantity.unit
        return payload


@dataclass(frozen=True)
class RequiredDemand:
    """How much paying demand the alternative needs, comparable with a capacity.

    Comparable to a `Capacity` the way M6.3's `batch_report` compares a batch with a
    cap: same unit or a refusal, never a comparison of two numbers that measure
    different things.
    """

    quantity: F.Quantity
    unit_price: F.Money
    statement: str
    provenance: F.Provenance

    def __post_init__(self) -> None:
        _require(isinstance(self.quantity, F.Quantity),
                 f"required demand is {type(self.quantity).__name__}, not a Quantity")
        _require(isinstance(self.unit_price, F.Money),
                 "required demand needs a unit price; demand with no price is a "
                 "count of interest")
        _require(bool(self.statement.strip()),
                 "required demand needs the statement of what it would take")

    def revenue(self) -> F.Money:
        """Demand at its unit price, priced by `period.total` — never inline."""
        result = F.run(
            "period.total",
            {"quantity": self.quantity, "per_unit_amount": self.unit_price},
            rounding=F.RoundingMode.HALF_UP,
            provenance={"quantity": self.provenance,
                        "per_unit_amount": self.provenance})
        if not result.defined:
            raise invalid_operation(
                f"required demand could not be priced: {result.formula_id} is "
                f"undefined ({result.reason}): {result.message}")
        return F.Money.of(result.number(), self.unit_price.currency)

    def compare_with(self, capacity: M.Capacity) -> dict[str, Any]:
        """Whether the declared capacity admits this demand. Units must agree."""
        if capacity.driver_unit != self.quantity.unit:
            raise invalid_operation(
                f"required demand is in {self.quantity.unit}(s) and capacity caps "
                f"{capacity.driver_unit}(s); the two are not comparable, and a "
                "demand measured against a cap in another unit is the 60x error "
                "one level up")
        admitted = capacity.driver_cap()
        return {
            "unit": self.quantity.unit,
            "required": F.decimal_string(self.quantity.amount),
            "capacity": F.decimal_string(admitted),
            "admitted": self.quantity.amount <= admitted,
            "shortfall": F.decimal_string(
                max(Decimal(0), self.quantity.amount - admitted)),
        }

    def as_json(self) -> dict[str, Any]:
        return {
            "quantity": F.decimal_string(self.quantity.amount),
            "unit": self.quantity.unit,
            "unit_price": F.decimal_string(self.unit_price.amount),
            "currency": self.unit_price.currency.label,
            "revenue": F.decimal_string(self.revenue().amount),
            "statement": self.statement,
            "provenance": self.provenance.as_json(),
        }


# --------------------------------------------------------------------------
# Economics: every figure a registry formula's answer
# --------------------------------------------------------------------------

def money_sum(amounts: Sequence[F.Money], *, what: str) -> F.Money:
    """Add money, requiring at least one addend. Mixed currencies raise."""
    total: F.Money | None = None
    for amount in amounts:
        total = amount if total is None else total.plus(amount)
    if total is None:
        raise invalid_operation(
            f"nothing to add for {what}: an empty sum is 0.00 in a currency "
            "nobody named")
    return total


#: Which of `labor.cost`'s two labour terms a line is. `desk` prices minutes per
#: completion; `rescue` prices extra minutes per exception. They are different
#: terms of the same registered formula, and naming which one a line used is what
#: keeps a statement's terms readable: a rescue line whose terms read `desk_hours`
#: would be a number wearing the wrong label.
LABOUR_BASES: tuple[str, ...] = ("desk", "rescue")


def labour_charge(*, label: str, actor: M.Actor, minutes: F.Duration, rate: F.Rate,
                  quantity: F.Quantity, period: M.Period,
                  provenance: F.Provenance, basis: str = "desk") -> M.Charge:
    """One labour line, priced by `labor.cost` (minutes at a rate, per unit)."""
    if basis not in LABOUR_BASES:
        raise invalid_operation(
            f"labour basis must be one of {LABOUR_BASES}; got {basis!r}")
    if basis == "desk":
        inputs = {"completions": quantity,
                  "desk_minutes_per_completion": minutes,
                  "desk_rate": rate,
                  "rescues": F.Quantity.of("0", "rescue"),
                  "extra_minutes_per_rescue": F.Duration.of("0", "minute"),
                  "extra_reviewer_rate": rate}
    else:
        inputs = {"completions": F.Quantity.of("0", "completion"),
                  "desk_minutes_per_completion": F.Duration.of("0", "minute"),
                  "desk_rate": rate,
                  "rescues": quantity,
                  "extra_minutes_per_rescue": minutes,
                  "extra_reviewer_rate": rate}
    result = F.run(
        "labor.cost", inputs, rounding=F.RoundingMode.HALF_UP,
        provenance={name: provenance for name in inputs})
    if not result.defined:
        raise invalid_operation(
            f"{label} could not be priced: {result.formula_id} is undefined "
            f"({result.reason}): {result.message}")
    return M.Charge(label=label, actor=actor, kind=M.LineKind.COST,
                    unit=quantity.unit, quantity=quantity.amount, period=period,
                    amount=F.Money.of(result.number(), rate.currency),
                    formula_id="labor.cost", provenance=provenance,
                    terms=result.terms)


def total_charge(*, label: str, actor: M.Actor, kind: M.LineKind,
                 quantity: F.Quantity, per_unit: F.Money, period: M.Period,
                 provenance: F.Provenance) -> M.Charge:
    """One line priced by `period.total` (quantity x per-unit amount)."""
    result = F.run(
        "period.total",
        {"quantity": quantity, "per_unit_amount": per_unit},
        rounding=F.RoundingMode.HALF_UP,
        provenance={"quantity": provenance, "per_unit_amount": provenance})
    if not result.defined:
        raise invalid_operation(
            f"{label} could not be priced: {result.formula_id} is undefined "
            f"({result.reason}): {result.message}")
    return M.Charge(label=label, actor=actor, kind=kind, unit=quantity.unit,
                    quantity=quantity.amount, period=period,
                    amount=F.Money.of(result.number(), per_unit.currency),
                    formula_id="period.total", provenance=provenance,
                    terms=result.terms)


@dataclass(frozen=True)
class Economics:
    """One alternative's period: its revenue, its priced cost lines, and the net.

    `net` is `revenue - costs` computed from the lines, so a figure that disagreed
    with the charges could not exist. Every line carries the formula id that priced
    it, and the current workflow's lines are priced the same way as an entrant's.
    """

    revenue: F.Money
    charges: tuple[M.Charge, ...]

    def __post_init__(self) -> None:
        _require(isinstance(self.revenue, F.Money),
                 f"revenue is {type(self.revenue).__name__}, not Money")
        _require(bool(self.charges),
                 "an alternative with no cost lines is not a priced option; the "
                 "current workflow's desk, sign-off and fixed cost are lines too")
        for charge in self.charges:
            _require(isinstance(charge, M.Charge),
                     f"a cost line is {type(charge).__name__}, not a Charge")

    @property
    def costs(self) -> F.Money:
        return money_sum([charge.amount for charge in self.charges],
                         what="an alternative's costs")

    @property
    def net(self) -> F.Money:
        return self.revenue.minus(self.costs)

    def as_json(self) -> dict[str, Any]:
        return {
            "revenue": F.decimal_string(self.revenue.amount),
            "costs": F.decimal_string(self.costs.amount),
            "net": F.decimal_string(self.net.amount),
            "currency": self.revenue.currency.label,
            "charges": [charge.as_json() for charge in self.charges],
        }


# --------------------------------------------------------------------------
# The alternative
# --------------------------------------------------------------------------

@dataclass(frozen=True)
class Alternative:
    """One way the refused thing could still be done, with all seven fields typed.

    `decision_flipping_assumption` is the field the whole ticket exists for: the
    assumption that, if true, would make this alternative the decision. An
    alternative without one is an option nobody can choose between.
    """

    alternative_id: str
    label: str
    kind: str
    transformation: str
    payer: str
    actor: str
    control_rights: tuple[ControlRight, ...]
    quality_floor: QualityFloor
    cost_or_liability_transfer: tuple[CostTransfer, ...]
    required_demand: RequiredDemand
    decision_flipping_assumption: str
    economics: Economics
    actors: tuple[str, ...] = ()
    notes: tuple[str, ...] = ()

    def __post_init__(self) -> None:
        _require(bool(self.alternative_id.strip()), "an alternative needs an id")
        _require(bool(self.label.strip()), "an alternative needs a label")
        _require(self.kind in ALTERNATIVE_KINDS,
                 f"alternative kind must be one of {ALTERNATIVE_KINDS}; got "
                 f"{self.kind!r}")
        _require(self.transformation in TRANSFORMATIONS,
                 f"transformation must be one of {TRANSFORMATIONS}; got "
                 f"{self.transformation!r}")
        _require(bool(self.payer.strip()),
                 "every alternative names its payer; 'users' is not a payer")
        _require(bool(self.actor.strip()),
                 "every alternative names the actor who performs the work")
        _require(bool(self.control_rights),
                 "every alternative names its control rights, even if the answer "
                 "is a single `none`")
        _require(isinstance(self.quality_floor, QualityFloor),
                 "every alternative states a quality floor")
        _require(isinstance(self.required_demand, RequiredDemand),
                 "every alternative states the demand it requires")
        _require(isinstance(self.economics, Economics),
                 "every alternative carries priced economics")
        _require(len(self.decision_flipping_assumption.strip()) >= 24,
                 f"{self.alternative_id}: the decision-flipping assumption is "
                 f"{self.decision_flipping_assumption!r}. An alternative whose "
                 "author did not say what would flip the decision is an option, "
                 "not a design")
        if self.kind == "current_workflow":
            _require(self.transformation == "none",
                     "the current workflow performs no transformation; a baseline "
                     "that quietly standardised something is a different option")
        else:
            _require(self.transformation != "none",
                     f"{self.kind} performs a transformation; 'none' is the "
                     "current workflow's own value")
        if self.kind == "partner_or_entrant":
            _require(self.multi_actor,
                     f"{self.alternative_id} is a partner or entrant option and "
                     "names one actor; a different actor doing it is what makes "
                     "this kind different from an incumbent adjustment")

    @property
    def multi_actor(self) -> bool:
        return len(set(self.actors) | {self.actor}) > 1

    @property
    def net_benefit(self) -> F.Money:
        return self.economics.net

    @property
    def preserved_rights(self) -> tuple[ControlRight, ...]:
        return tuple(right for right in self.control_rights if right.preserved)

    @property
    def removed_rights(self) -> tuple[ControlRight, ...]:
        return tuple(right for right in self.control_rights if not right.preserved)

    def total_transfer(self) -> F.Money:
        """Every moved cost at its effective amount, added in one place."""
        if not self.cost_or_liability_transfer:
            return F.Money.of("0.00", self.economics.revenue.currency)
        return money_sum(
            [transfer.effective_cost()
             for transfer in self.cost_or_liability_transfer],
            what=f"{self.alternative_id} transfers")

    def as_json(self) -> dict[str, Any]:
        return {
            "alternative_id": self.alternative_id,
            "label": self.label,
            "kind": self.kind,
            "transformation": self.transformation,
            "payer": self.payer,
            "actor": self.actor,
            "actors": list(self.actors) if self.actors else [self.actor],
            "control_rights": [right.as_json() for right in self.control_rights],
            "quality_floor": self.quality_floor.as_json(),
            "cost_or_liability_transfer": [
                transfer.as_json() for transfer in self.cost_or_liability_transfer],
            "required_demand": self.required_demand.as_json(),
            "decision_flipping_assumption": self.decision_flipping_assumption,
            "economics": self.economics.as_json(),
            "net_benefit": F.decimal_string(self.net_benefit.amount),
            "currency": self.net_benefit.currency.label,
            "total_transfer": F.decimal_string(self.total_transfer().amount),
            "notes": list(self.notes),
        }


# --------------------------------------------------------------------------
# Eligibility: a property of the case, never of novelty
# --------------------------------------------------------------------------

def eligible(alternative: Alternative, *, capacity: M.Capacity | None = None,
             demand_established: bool = True) -> tuple[bool, tuple[str, ...]]:
    """Whether this alternative can be chosen, and why not if it cannot.

    Reads four things and **nothing about novelty**: demand that somebody
    established, a quality floor that is not `none_declared`, control rights that
    are preserved, and a required demand the capacity admits. `kind`,
    `transformation` and any notion of "exciting" are absent from this function on
    purpose — a generator that admitted only the novel options would have quietly
    made "do nothing" ineligible and biased every comparison.

    The current workflow is not special-cased here either. It passes because the
    incumbent's demand is established and its rights are preserved, which is the
    same reason the others pass or fail.
    """
    reasons: list[str] = []
    if not demand_established:
        reasons.append("demand_not_established")
    if alternative.quality_floor.basis == "none_declared":
        reasons.append("quality_floor_unmet")
    if any(right.right in IRREMOVABLE_RIGHTS
           for right in alternative.removed_rights):
        reasons.append("control_right_violated")
    if capacity is not None:
        comparison = alternative.required_demand.compare_with(capacity)
        if not comparison["admitted"]:
            reasons.append("capacity_exceeded")
    return (not reasons, tuple(reasons))


def rank(alternatives: Sequence[Alternative]) -> tuple[Alternative, ...]:
    """Order by net benefit, largest first, ties broken by id.

    Deliberately not by novelty and not by kind: the baseline competes on the same
    figure as everything else, so an incumbent that earns more than the entrant
    ranks above it rather than being relegated to last.
    """
    return tuple(sorted(alternatives,
                        key=lambda item: (-item.net_benefit.amount,
                                          item.alternative_id)))


# --------------------------------------------------------------------------
# Clause 1: the automation proposal, naive vs disciplined
# --------------------------------------------------------------------------

@dataclass(frozen=True)
class AutomationCase:
    """One priced workflow, on the same period and actors, so the two compare."""

    label: str
    statement: M.Statement
    preserved_sign_off: bool
    exception_minutes: Decimal

    @property
    def net(self) -> Decimal:
        return self.statement.net.amount

    def line(self, label: str) -> Decimal:
        for charge in self.statement.charges:
            if charge.label == label:
                return charge.amount.amount
        return Decimal("0")

    @property
    def sign_off_labour(self) -> Decimal:
        """The reviewer minutes charged for the preserved right."""
        return self.line("sign_off_labour")

    @property
    def exception_labour(self) -> Decimal:
        """Exception review, reported by the statement's own `rework_labor` line."""
        return self.line("rework_labor")

    def as_json(self) -> dict[str, Any]:
        return {
            "label": self.label,
            "net": F.decimal_string(self.net),
            "revenue": F.decimal_string(self.statement.revenue.amount),
            "costs": F.decimal_string(self.statement.costs.amount),
            "sign_off_labour": F.decimal_string(self.sign_off_labour),
            "exception_labour": F.decimal_string(self.exception_labour),
            "preserved_sign_off": self.preserved_sign_off,
            "exception_minutes": F.decimal_string(self.exception_minutes),
            "currency": self.statement.currency,
            "conclusion": self.statement.conclusion.value,
            "charges": [charge.as_json() for charge in self.statement.charges],
        }


@dataclass(frozen=True)
class AutomationComparison:
    """The naive and disciplined cases of one proposal, and which one survives."""

    naive: AutomationCase
    disciplined: AutomationCase
    flipping_assumption: str

    @property
    def overturned(self) -> bool:
        """True when the proposal looks good naively and loses once priced honestly."""
        return self.naive.net > 0 >= self.disciplined.net

    def as_json(self) -> dict[str, Any]:
        return {
            "naive": self.naive.as_json(),
            "disciplined": self.disciplined.as_json(),
            "overturned": self.overturned,
            "difference": F.decimal_string(self.naive.net - self.disciplined.net),
            "flipping_assumption": self.flipping_assumption,
        }


def _intake_scenario(*, exception_minutes: str, licence: str, desk_minutes: str,
                     completions: str, fixed_cost: str) -> M.Scenario:
    """One day of the intake desk, priced through M6.2 with registry formulas.

    The figures are the packet's own: four packets in the window (`L-WINDOW`), a
    per-packet fee of `36.00` (A-WEEK's, the only price the packet declares), desk
    and reviewer rates of `30.00` and `45.00` per hour (A-WEEK's), and two
    exceptions among the four — P19 and P20 both arrived with a missing signed
    schedule (`L-19`, `L-20`). The rescue time is 18 other-staff minutes per
    exception, recorded on `L-19`.
    """
    provenance = F.Provenance.of(
        "evals/cases/accounting/source_pack.json", "passages/L-19",
        F.ProvenanceKind.DECLARED)
    return M.Scenario(
        scenario_id="INTAKE.AUTOMATION",
        label="Intake desk automation proposal",
        currency="CAD",
        period=M.Period("day", "1"),
        actor=M.Actor.of("intake-desk", "operator"),
        reviewer=M.Actor.of("reviewer", "reviewer"),
        fee_per_completion=F.Money.of("36.00", "CAD"),
        nonlabor_cost_per_completion=F.Money.of(licence, "CAD"),
        desk_minutes_per_completion=F.Duration.of(desk_minutes, "minute"),
        desk_rate=F.Rate.of("30.00", "CAD", "hour"),
        rescues=F.Quantity.of("2", "exception"),
        extra_minutes_per_rescue=F.Duration.of(exception_minutes, "minute"),
        extra_reviewer_rate=F.Rate.of("45.00", "CAD", "hour"),
        fixed_cost=F.Money.of(fixed_cost, "CAD"),
        completions=F.Quantity.of(completions, "completion"),
        provenance=provenance, collection=Decimal("1"))


def _with_sign_off(statement: M.Statement, scenario: M.Scenario,
                   minutes: Decimal) -> tuple[M.Statement, M.Charge]:
    """Charge the preserved sign-off as a labour line and rebuild the statement.

    The reviewer's sign-off minutes are not a `Scenario` input: M6.2 prices desk and
    rescue labour, and this line exists only because a control right was preserved.
    It is priced by `labor.cost` like every other labour line, and the statement is
    rebuilt with `costs` and `net` recomputed from the lines — never adjusted by
    hand.
    """
    charge = labour_charge(
        label="sign_off_labour", actor=scenario.reviewer,
        minutes=F.Duration.of(minutes, "minute"), rate=scenario.extra_reviewer_rate,
        quantity=scenario.completions, period=scenario.period,
        provenance=scenario.provenance)
    charges = statement.charges + (charge,)
    costs = statement.costs.plus(charge.amount)
    rebuilt = M.Statement(
        basis=statement.basis, period=statement.period,
        currency=statement.currency, charges=charges, revenue=statement.revenue,
        costs=costs, net=statement.revenue.minus(costs),
        receivables=statement.receivables, invoices=statement.invoices,
        capacity=statement.capacity, conclusion=statement.conclusion,
        message=statement.message)
    return rebuilt, charge


def automation_proposal(*, completions: str = "4", desk_minutes: str = "0",
                        sign_off_minutes: str = "10",
                        exception_minutes: str = "18",
                        licence: str = "2.00",
                        fixed_cost: str = "100.00") -> AutomationComparison:
    """Price the same automation proposal the naive way and the disciplined way.

    * **naive** — desk entry is automated away (`desk_minutes` per completion, 0 by
      default), a licence fee per completion replaces it, exception review
      contributes **0** minutes because "the automation handles it", and the
      regulated sign-off is not charged at all.
    * **disciplined** — the same desk and licence, with the sign-off preserved and
      charged at the reviewer's rate once per completion, and exception review
      charged at the packet's own 18 other-staff minutes per exception.

    Both statements come from `build_statement`, so every figure is a registry
    formula's answer and the conclusion is M6.2's own.
    """
    naive = AutomationCase(
        label="automation, naive",
        statement=M.build_statement(
            _intake_scenario(exception_minutes="0", licence=licence,
                             desk_minutes=desk_minutes, completions=completions,
                             fixed_cost=fixed_cost),
            M.AccountingBasis.ACCRUAL),
        preserved_sign_off=False, exception_minutes=Decimal("0"))
    scenario = _intake_scenario(exception_minutes=exception_minutes, licence=licence,
                                desk_minutes=desk_minutes, completions=completions,
                                fixed_cost=fixed_cost)
    statement, _charge = _with_sign_off(
        M.build_statement(scenario, M.AccountingBasis.ACCRUAL), scenario,
        Decimal(sign_off_minutes))
    disciplined = AutomationCase(
        label="automation, disciplined", statement=statement,
        preserved_sign_off=True,
        exception_minutes=scenario.extra_minutes_per_rescue.amount)
    return AutomationComparison(
        naive=naive, disciplined=disciplined,
        flipping_assumption=(
            "The automation proposal is the decision unless the regulated sign-off "
            "must be preserved AND exception review time must be charged. Either "
            "one alone leaves the proposal positive: on this day the sign-off costs "
            "30.00 and exception review 27.00, so charging only one of them returns "
            "+6.00 or +9.00. If a regulator permitted an automated attestation and "
            "exception volume fell to zero, the naive case would stand."))


# --------------------------------------------------------------------------
# Clause 2: a precedent is not paying demand
# --------------------------------------------------------------------------

@dataclass(frozen=True)
class DemandAssessment:
    """Whether paying demand is established, with every precedent recorded and refused."""

    decision: str
    established: bool
    accepted: tuple[DemandRecord, ...]
    refused: tuple[dict[str, Any], ...]
    claimed_status: str
    ceiling: str
    effective_status: str
    questions: tuple[dict[str, Any], ...] = ()
    notes: tuple[str, ...] = ()
    precedent_contribution: str = "none"

    def __post_init__(self) -> None:
        _require(self.decision in DEMAND_DECISIONS,
                 f"demand decision must be one of {DEMAND_DECISIONS}")

    def as_json(self) -> dict[str, Any]:
        return {
            "decision": self.decision,
            "established": self.established,
            "accepted": [record.as_json() for record in self.accepted],
            "refused": list(self.refused),
            "claimed_status": self.claimed_status,
            "ceiling": self.ceiling,
            "effective_status": self.effective_status,
            "precedent_contribution": self.precedent_contribution,
            "questions": list(self.questions),
            "notes": list(self.notes),
        }


def demand_ceiling(records: Iterable[DemandRecord]) -> str:
    """The strongest status the *admissible* demand evidence can support."""
    best = "unknown"
    for record in records:
        if not record.admissible:
            continue
        candidate = DEMAND_CEILING[record.basis]
        if rank_status(candidate) > rank_status(best):
            best = candidate
    return best


def assess_demand(records: Sequence[DemandRecord], *,
                  claimed_status: str = "hypothesis") -> DemandAssessment:
    """Decide whether paying demand is established, refusing precedents by name.

    THE clause-2 mechanism: a `named_precedent` is filtered out at the gate with
    `precedent_is_not_paying_demand` and never enters the ceiling. `established` is
    true only when at least one *segment* record survives and the ceiling reaches
    `sourced_report` — a precedent cannot lift a hypothesis to a fact.
    """
    if claimed_status not in EPISTEMIC:
        raise invalid_operation(f"unknown epistemic status {claimed_status!r}")
    accepted: list[DemandRecord] = []
    refused: list[dict[str, Any]] = []
    questions: list[dict[str, Any]] = []
    for record in records:
        if record.admissible:
            accepted.append(record)
            continue
        if record.basis == "named_precedent":
            code = "precedent_is_not_paying_demand"
            message = (
                f"{record.ref} is a named precedent: another firm did this. A "
                "precedent is evidence about another setting; it cannot establish "
                "that this segment will pay, and counting it would let the same "
                "story stand in for the segment's own money.")
        else:
            code = "assumption_is_not_demand"
            message = (
                f"{record.ref} is our own assumption. A working assumption records "
                "what we believe about demand; it is not evidence that anybody paid.")
        refused.append({"code": code, "ref": record.ref, "basis": record.basis,
                        "statement": record.statement, "message": message})
    if not accepted:
        refused.append({"code": "no_segment_evidence", "ref": "", "basis": "none",
                        "statement": "",
                        "message": ("No segment evidence was supplied: who pays, in "
                                    "what unit and period, and what have they "
                                    "actually paid for comparable work?")})
        questions.append({"question": (
            "Who in this segment has paid for this, in what unit and period, and "
            "where is the invoice?")})
    ceiling = demand_ceiling(records)
    effective = weakest([claimed_status, ceiling])
    established = bool(accepted) and rank_status(ceiling) >= rank_status(
        "sourced_report")
    decision = ("established" if established
                else ("scoped_question" if accepted else "refused"))
    notes = [
        "A precedent proposes; it never pays. Its contribution to the demand "
        "claim is none, and the claim is bounded by the segment's own evidence.",
    ]
    if refused:
        notes.append("Recorded and refused: "
                     + ", ".join(sorted({item["code"] for item in refused})) + ".")
    return DemandAssessment(
        decision=decision, established=established, accepted=tuple(accepted),
        refused=tuple(refused), claimed_status=claimed_status, ceiling=ceiling,
        effective_status=effective, questions=tuple(questions), notes=tuple(notes))


def precedent_refusal(records: Sequence[DemandRecord], *,
                      claimed_status: str = "sourced_report") -> dict[str, Any]:
    """The clause-2 proof shape: the same records with and without the precedent.

    Returns both assessments and `agrees`, so "a precedent changes nothing" is a
    comparison a caller can assert rather than a sentence in a docstring.
    """
    with_precedent = assess_demand(records, claimed_status=claimed_status)
    without = assess_demand([record for record in records
                             if record.basis != "named_precedent"],
                            claimed_status=claimed_status)
    return {
        "with_precedent": with_precedent.as_json(),
        "without_precedent": without.as_json(),
        "agrees": (with_precedent.established == without.established
                   and with_precedent.effective_status == without.effective_status
                   and with_precedent.ceiling == without.ceiling),
        "precedent_contribution": "none",
    }


# --------------------------------------------------------------------------
# Clause 3 + the three-way design
# --------------------------------------------------------------------------

@dataclass(frozen=True)
class Design:
    """Three alternatives that survive a refusal, each eligible on its own facts."""

    case_id: str
    refusal: str
    alternatives: tuple[Alternative, ...]
    demand: DemandAssessment
    capacity: M.Capacity | None = None

    def __post_init__(self) -> None:
        _require(bool(self.case_id.strip()), "a design needs a case id")
        _require(bool(self.refusal.strip()), "a design names the refusal it survives")
        kinds = sorted(item.kind for item in self.alternatives)
        _require(kinds == sorted(ALTERNATIVE_KINDS),
                 f"a design carries one of each alternative kind; it carries "
                 f"{kinds}. A design without the current workflow has quietly made "
                 "'do nothing' ineligible")
        _require(len(self.alternatives) == len(ALTERNATIVE_KINDS),
                 f"a design carries exactly {len(ALTERNATIVE_KINDS)} alternatives; "
                 f"it carries {len(self.alternatives)}")

    def by_kind(self, kind: str) -> Alternative:
        for item in self.alternatives:
            if item.kind == kind:
                return item
        raise KeyError(kind)

    @property
    def current(self) -> Alternative:
        return self.by_kind("current_workflow")

    def eligibility(self, alternative: Alternative) -> tuple[bool, tuple[str, ...]]:
        return eligible(alternative, capacity=self.capacity,
                        demand_established=self.demand.established)

    def eligible_alternatives(self) -> tuple[Alternative, ...]:
        return tuple(item for item in self.ranked() if self.eligibility(item)[0])

    def ranked(self) -> tuple[Alternative, ...]:
        """Eligible alternatives by net benefit, then the ineligible ones.

        Ineligible options are kept in the payload, not dropped: "this was
        considered and cannot be chosen, for this reason" is a finding, and a list
        that silently shortened would hide that it was considered at all.
        """
        eligible_items = [item for item in self.alternatives
                          if self.eligibility(item)[0]]
        ineligible = [item for item in self.alternatives
                      if not self.eligibility(item)[0]]
        return rank(eligible_items) + rank(ineligible)

    def current_rank(self) -> int:
        """Where the baseline placed, 1-based.

        Among the *eligible* options when any is eligible, because that is the
        comparison a decision is made in. When none is — demand unestablished, or a
        capacity that admits nothing — the rank is the baseline's position in the
        full ordering, which is still a fact and keeps the field total rather than
        making a payload impossible. `current_workflow_eligible` says which of the
        two it is.
        """
        if self.eligible_alternatives():
            return self.eligible_alternatives().index(self.current) + 1
        return self.ranked().index(self.current) + 1

    def as_json(self) -> dict[str, Any]:
        rows: list[dict[str, Any]] = []
        for position, alternative in enumerate(self.ranked(), 1):
            ok, reasons = self.eligibility(alternative)
            payload = alternative.as_json()
            payload["eligible"] = ok
            payload["ineligible_because"] = list(reasons)
            payload["rank"] = position
            rows.append(payload)
        return {
            "schema_version": SCHEMA_VERSION,
            "case_id": self.case_id,
            "refusal": self.refusal,
            "demand": self.demand.as_json(),
            "capacity": None if self.capacity is None else self.capacity.as_json(),
            "alternatives": rows,
            "current_workflow_rank": self.current_rank(),
            "current_workflow_eligible": self.eligibility(self.current)[0],
        }


def generate(*, case_id: str, refusal: str, capacity: M.Capacity | None = None,
             demand: DemandAssessment | None = None,
             alternatives: Sequence[Alternative] | None = None) -> Design:
    """Assemble a design, refusing anything that is not the three-way comparison."""
    return Design(
        case_id=case_id, refusal=refusal,
        alternatives=tuple(alternatives
                           if alternatives is not None
                           else accounting_intake_alternatives()),
        demand=demand if demand is not None
        else assess_demand(accounting_intake_demand()),
        capacity=capacity)


# --------------------------------------------------------------------------
# The Accounting intake fixture
# --------------------------------------------------------------------------

def _prov(locator: str) -> F.Provenance:
    return F.Provenance.of("evals/cases/accounting/source_pack.json", locator,
                           F.ProvenanceKind.DECLARED)


def _money(value: str, currency: str = "CAD") -> F.Money:
    return F.Money.of(value, currency)


def _desk(actor_id: str = "intake-desk") -> M.Actor:
    return M.Actor.of(actor_id, "operator")


def _reviewer() -> M.Actor:
    return M.Actor.of("reviewer", "reviewer")


def _sign_off_rights() -> tuple[ControlRight, ...]:
    """The two rights the intake workflow cannot do without, on every option."""
    return (
        ControlRight("regulated_sign_off", "reviewer", preserved=True, veto=True,
                     ref="L-TERMS"),
        ControlRight("exception_approval", "reviewer", preserved=True, veto=True,
                     ref="H-RESCUE"),
    )


def accounting_intake_demand() -> tuple[DemandRecord, ...]:
    """Demand for automating the intake desk: one precedent, one segment survey.

    The precedent is deliberate — it is the mistake clause 2 exists to refuse. The
    survey is the admissible record, and it reports intent rather than payment, so
    it supports `sourced_report` and no higher.
    """
    return (
        DemandRecord(
            ref="precedent.northgate-intake",
            basis="named_precedent",
            statement=("Northgate Legal automated its intake desk in 2024 and "
                       "reported a 40% reduction in desk minutes; the firm is a "
                       "recognised name and the case is widely cited."),
            quantity=F.Quantity.of("40", "completion")),
        DemandRecord(
            ref="survey.p19-segment",
            basis="segment_survey",
            statement=("Three of the seven clients in this segment said they would "
                       "pay for same-day completeness confirmation; none has been "
                       "invoiced for it yet."),
            quantity=F.Quantity.of("3", "completion")),
        DemandRecord(
            ref="invoices.paying-firm.intake",
            basis="paid_invoice",
            statement=("The paying firm has been invoiced and has paid for eighteen "
                       "intake completions a week for two quarters; the fee is the "
                       "packet's own 36.00 and every invoice was collected."),
            quantity=F.Quantity.of("18", "completion")),
    )


def accounting_intake_alternatives() -> tuple[Alternative, ...]:
    """The three alternatives for the Accounting intake refusal.

    A week at A-WEEK's declared volumes and rates (18 completions, fee `36.00`,
    desk `30.00`/h, reviewer `45.00`/h, fixed `300.00`), with the sign-off charged
    as the reviewer minutes it is and exception review charged at the packet's own
    18 other-staff minutes per exception (`L-19`). Every figure is a registry
    formula's answer, so the ranking is on arithmetic rather than on adjectives.
    """
    period, currency = M.Period("week", "7"), "CAD"
    completions = F.Quantity.of("18", "completion")
    demand = RequiredDemand(
        quantity=completions, unit_price=_money("36.00", currency),
        statement=("Eighteen paid completions a week at the packet's own fee — "
                   "A-WEEK's declared volume, which the desk clears today."),
        provenance=_prov("scenarios/A-WEEK"))

    def desk_labour() -> M.Charge:
        return labour_charge(label="desk_labor", actor=_desk(),
                             minutes=F.Duration.of("12", "minute"),
                             rate=F.Rate.of("30.00", currency, "hour"),
                             quantity=completions, period=period,
                             provenance=_prov("scenarios/A-WEEK"))

    def sign_off_labour() -> M.Charge:
        return labour_charge(label="sign_off_labor", actor=_reviewer(),
                             minutes=F.Duration.of("10", "minute"),
                             rate=F.Rate.of("45.00", currency, "hour"),
                             quantity=completions, period=period,
                             provenance=_prov("passages/L-TERMS"))

    def note_payback() -> str:
        return ("The 120.00 afternoon buys a 54.00 weekly saving, so it is negative "
                "inside one week and pays back after about 2.3 weeks; the period "
                "here is a week, and reporting it as positive would be fitting the "
                "period to the answer.")

    def fixed() -> M.Charge:
        return total_charge(label="fixed_cost", actor=_desk(),
                            kind=M.LineKind.COST,
                            quantity=F.Quantity.of("1", "period"),
                            per_unit=_money("300.00", currency), period=period,
                            provenance=_prov("scenarios/A-WEEK"))
    current_economics = Economics(revenue=demand.revenue(), charges=(
        desk_labour(), sign_off_labour(),
        labour_charge(label="exception_labor", actor=_reviewer(),
                      minutes=F.Duration.of("18", "minute"),
                      rate=F.Rate.of("45.00", currency, "hour"),
                      quantity=F.Quantity.of("4", "exception"), period=period,
                      provenance=_prov("passages/L-19"), basis="rescue"),
        fixed()))

    incumbent_economics = Economics(revenue=demand.revenue(), charges=(
        desk_labour(), sign_off_labour(),
        # Standardising the case key removes the lookup failure, and with it the
        # rescue minutes: this is the whole claim, so the line is present at zero
        # rather than omitted.
        labour_charge(label="exception_labor", actor=_reviewer(),
                      minutes=F.Duration.of("18", "minute"),
                      rate=F.Rate.of("45.00", currency, "hour"),
                      quantity=F.Quantity.of("0", "exception"), period=period,
                      provenance=_prov("passages/P-KEY"), basis="rescue"),
        total_charge(label="standardisation", actor=_desk(),
                     kind=M.LineKind.COST, quantity=F.Quantity.of("1", "afternoon"),
                     per_unit=_money("120.00", currency), period=period,
                     provenance=_prov("passages/P-KEY")),
        fixed()))

    partner_economics = Economics(revenue=demand.revenue(), charges=(
        total_charge(label="bureau_fee", actor=_desk("intake-bureau"),
                     kind=M.LineKind.COST, quantity=completions,
                     per_unit=_money("8.00", currency), period=period,
                     provenance=_prov("passages/L-19")),
        sign_off_labour(),
        total_charge(label="liability_charge", actor=_desk("intake-bureau"),
                     kind=M.LineKind.COST, quantity=completions,
                     per_unit=_money("2.00", currency), period=period,
                     provenance=_prov("passages/H-RESCUE")),
        fixed()))

    current = Alternative(
        alternative_id="alt.current",
        label="Keep the intake desk as it runs today",
        kind="current_workflow", transformation="none",
        payer="paying-firm", actor="intake-desk",
        control_rights=_sign_off_rights(),
        quality_floor=QualityFloor(
            basis="regulated_sign_off_preserved",
            statement=("Final intake review clears the packet; the reviewer's "
                       "sign-off is the regulated control, not a step in a queue."),
            ref="L-TERMS"),
        cost_or_liability_transfer=(),
        required_demand=demand,
        decision_flipping_assumption=(
            "The current workflow stops being the decision only if the desk's "
            "labour per packet rises enough that the incumbent margin goes "
            "negative, or if the paying firm requires a turnaround the desk cannot "
            "meet."),
        economics=current_economics,
        actors=("intake-desk", "reviewer"),
        notes=("The baseline is eligible on the same facts as everything else: "
               "demand is established by the segment survey, the sign-off is "
               "preserved, and eighteen completions a week fit the desk's capacity.",
               "Its economics are priced lines like every other option's, not a "
               "penalty for being unoriginal."))

    incumbent = Alternative(
        alternative_id="alt.incumbent.standardize",
        label="Desk standardises the case key so the lookup cannot miss",
        kind="incumbent_adjustment", transformation="standardizing",
        payer="paying-firm", actor="intake-desk",
        control_rights=_sign_off_rights(),
        quality_floor=QualityFloor(
            basis="error_rate_not_worse",
            statement=("One canonical case key — L-09 and L-9 are the same account — "
                       "so the desk lookup cannot miss a packet the portal "
                       "recorded."),
            ref="P-KEY"),
        cost_or_liability_transfer=(
            CostTransfer(direction="retained", to_actor="intake-desk",
                         liability="the standardisation work, one afternoon",
                         amount=_money("120.00", currency),
                         charge=_money("0.00", currency),
                         provenance=_prov("passages/P-KEY")),
        ),
        required_demand=demand,
        decision_flipping_assumption=(
            "This adjustment is the decision if the P19 rescue was a key-lookup "
            "failure and standardising the key removes those rescue minutes (18 "
            "other-staff minutes per rescue, L-19). If the miss was a client "
            "omission instead, the standardisation saves nothing and its 120.00 "
            "cost is wasted."),
        economics=incumbent_economics,
        actors=("intake-desk", "reviewer"),
        notes=("Same actor, same rights, different way of doing the work: this is "
               "an incumbent adjustment, not an entrant.",
               "The cost is retained by the desk rather than transferred, so its "
               "counter-charge is zero and the effective cost is the 120.00 of "
               "work.",
               note_payback()))

    partner = Alternative(
        alternative_id="alt.partner.intake-bureau",
        label="A specialist intake bureau performs the completeness check",
        kind="partner_or_entrant", transformation="redistributing",
        payer="paying-firm", actor="intake-bureau",
        control_rights=_sign_off_rights(),
        quality_floor=QualityFloor(
            basis="regulated_sign_off_preserved",
            statement=("The bureau prepares the packet and the reviewer still "
                       "clears it; the bureau cannot sign off and does not claim "
                       "to."),
            ref="L-TERMS"),
        cost_or_liability_transfer=(
            CostTransfer(
                direction="to_partner", to_actor="intake-bureau",
                liability=("bounce liability: the bureau carries the rework when a "
                           "packet it cleared is bounced"),
                amount=_money("144.00", currency),
                charge=_money("36.00", currency),
                provenance=_prov("passages/L-19")),
        ),
        required_demand=demand,
        decision_flipping_assumption=(
            "The bureau is the decision if it holds completeness quality at or "
            "above the desk's — no more bounces — and its 36.00 weekly liability "
            "charge stays below the rescue minutes it removes (4 x 18 minutes at "
            "45.00 = 54.00). If its bounce rate exceeds the desk's, the transfer "
            "has moved the cost rather than removed it."),
        economics=partner_economics,
        actors=("intake-bureau", "paying-firm", "reviewer"),
        notes=("A different actor doing the work, with the liability transferred "
               "and priced: 36.00 of the bureau's 180.00 is what it charges for "
               "carrying the bounce risk.",
               "The reviewer keeps the sign-off, so redistributing the check does "
               "not redistribute the right."))

    return (current, incumbent, partner)


def accounting_design(case: Mapping[str, Any] | None = None) -> Design:
    """The Accounting design, optionally with a case's demand and capacity applied."""
    case = case or {}
    supplied = case.get("demand_evidence") or []
    records: list[DemandRecord] = [] if case.get("replace_demand") else list(
        accounting_intake_demand())
    for raw in supplied:
        records.append(DemandRecord(
            ref=str(raw["ref"]), basis=str(raw["basis"]),
            statement=str(raw["statement"]),
            quantity=(F.Quantity.of(raw["quantity"],
                                    str(raw.get("unit") or "completion"))
                      if raw.get("quantity") else None)))
    demand = assess_demand(records,
                           claimed_status=str(case.get("claimed_status")
                                              or "hypothesis"))
    capacity = None
    if case.get("capacity"):
        capacity = M.Capacity(
            limit=F.Quantity.of(case["capacity"]["limit"],
                                str(case["capacity"].get("unit") or "completion")),
            driver_unit=str(case["capacity"].get("driver_unit") or "completion"),
            per_driver_unit=Decimal(1),
            reason=str(case["capacity"].get("reason")
                       or "declared desk capacity"),
            provenance=_prov("cases/" + str(case.get("case_id") or "design")))
    return generate(
        case_id=str(case.get("case_id") or "accounting.intake.automation"),
        refusal=str(case.get("refusal") or (
            "Automating the intake desk was refused: the regulated sign-off cannot "
            "be removed and exception review is real labour.")),
        capacity=capacity, demand=demand)


def load_cases(path: Path | None = None) -> list[dict[str, Any]]:
    """Read the committed JSONL case file. Floats are refused, as M6.1 does."""
    target = path or DEFAULT_CASES
    cases: list[dict[str, Any]] = []
    for number, line in enumerate(target.read_text(encoding="utf-8").splitlines(), 1):
        if not line.strip():
            continue
        try:
            cases.append(json.loads(line, parse_float=F._refuse_float))
        except ValueError as exc:
            raise invalid_operation(f"{target.name}:{number}: {exc}") from None
    return cases


# --------------------------------------------------------------------------
# CLI
# --------------------------------------------------------------------------

def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(
        description=(__doc__ or "M6.4 alternatives").splitlines()[0])
    parser.add_argument("--cases", default=str(DEFAULT_CASES),
                        help="JSONL case file to replay")
    parser.add_argument("--json", action="store_true", help="emit results as JSON")
    args = parser.parse_args(argv)

    rows: list[dict[str, Any]] = []
    failures = 0
    for case in load_cases(Path(args.cases)):
        proposal = automation_proposal(
            **{name: str(value)
               for name, value in (case.get("proposal") or {}).items()})
        design = accounting_design(case)
        expected = case.get("expect") or {}
        ok = True
        if "overturned" in expected:
            ok = ok and (proposal.overturned == bool(expected["overturned"]))
        if "current_rank" in expected:
            ok = ok and (design.current_rank() == int(expected["current_rank"]))
        if "demand_established" in expected:
            ok = ok and (design.demand.established
                         == bool(expected["demand_established"]))
        failures += 0 if ok else 1
        rows.append({"case_id": case.get("case_id"), "ok": ok,
                     "design": design.as_json(), "proposal": proposal.as_json()})
        if args.json:
            continue
        print(f"{str(case.get('case_id')):<30} rank {design.current_rank()} "
              f"overturned={proposal.overturned} "
              f"demand={design.demand.decision:<15} "
              f"{'ok' if ok else 'MISMATCH'}")
    if args.json:
        print(json.dumps({"cases": rows, "failures": failures}, indent=2,
                         sort_keys=True))
        return 0 if failures == 0 else 1
    print()
    print(f"{len(rows)} case(s), {failures} mismatch(es)")
    return 0 if failures == 0 else 1


if __name__ == "__main__":
    sys.exit(main())
