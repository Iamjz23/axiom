"""M6.5 — track a bounded field experiment, and the evidence it is allowed to count.

The clause this module is built for
-----------------------------------

    Let users draft a decision-discriminating test with rival predictions, cutoff,
    comparison, owner, budget, success boundary, stop rule and rollback. The owner
    records authorization, starts or stops the record, and attaches authorized
    observations. Keep invitations, payments and completed outcomes distinct.

A field experiment is the one notebook entry that spends money to learn something, so
it is the one place where *interest* can be mistaken for *funding*. Three people
saying "I would take part" is not a test with a budget; a signed commitment is. The
ticket's clause is therefore the same family as M4.5's
`library_is_not_target_evidence`, M5.4's `stakeholder_assertion_is_not_evidence` and
M6.4's `precedent_is_not_paying_demand`, one level down: **weather someone would
participate is not money somebody committed.**

Three record kinds, three lifecycles, never one field
----------------------------------------------------

    invitation  drafted -> sent -> accepted | declined | withdrawn
    payment     committed -> collected | refunded
    outcome     completed | abandoned

They are different types with different fields: `Payment` is the only one carrying an
`amount` and a `currency`, because it is the only one that is money. An *accepted
invitation* is interest at its strongest and it still cannot satisfy the gate;
`assess_commitment()` refuses it by name (`invitation_is_not_payment`) and reports
`interest_contribution: "none"`, the way M6.4 reported `precedent_contribution:
"none"`. A *completed outcome* is a result rather than a commitment, and is refused
with its own code and its own `outcome_contribution: "none"`. A *refunded payment* is
money that came back, and gets a third code — a gate that only asked "is one of these
a payment?" would accept it.

Clause 3: a breached stop rule closes the test for review
--------------------------------------------------------

`StopRule` is declared, in one of four dimensions (`cost_ceiling`, `time_limit`,
`error_count`, `attempt_ceiling`), and `observe()` evaluates every rule after each
authorized reading. A breach does not warn, does not silently continue and does not
delete the record: it moves the record to the terminal state `closed_for_review` with
a `Closure` whose `reason` names the breached rule (`cost_ceiling_breached`, …) and
whose `reading_ref` names the observation that breached it. `observe()` on a closed
record refuses with `closed`, so a test cannot keep spending after its own boundary
was crossed. `stopped` is the other terminal state and is *not* the same finding: an
owner stopping a test is a decision, a breached stop rule is something to review.

Clause 4: a missing owner or authorization leaves it in draft
------------------------------------------------------------

`state` is a **computed property**, not a stored field, so no caller can write
"authorized" into a record that has neither an owner nor an authorization. A
declaration with no owner, or with an owner and no authorization, is constructible —
that is the normal case, a test somebody drafted and nobody has committed to yet — and
it reports `draft` with the reason it is there (`missing_owner`,
`missing_authorization`, both when both). The two preconditions have two separate
transitions (`assign_owner`, `authorize`), each with its own refusal, and `start()`
names whichever is still missing. An authorization also carries `scopes`, and
`start()` requires `spend_budget`: an authorization that does not cover spending
cannot start a test that spends, which is a distinct refusal from having none.

Clause 1: locally simulatable, by construction
---------------------------------------------

`simulate()` is a pure function of a declaration and its synthetic readings: there is
no session, no participant, no clock and no network. Every case in
`evals/economics/experiment_cases.jsonl` runs offline, and `test_m6_5.py` drives all
of them with no external call attempted.

Clause 5: no external communication, stated twice
-------------------------------------------------

`EGRESS_SURFACE` is the tuple of transport calls this module makes. It is empty, and
that is a *claim* — so `test_m6_5.py` proves it two ways the claim cannot survive: it
AST-parses this module and refuses the import of any network or process module (a
strict allowlist, so a new import fails rather than passing), and it installs a
transport that raises if touched and runs the whole lifecycle through it.

Analysis only, and it says so
------------------------------

Nothing here writes a row: no `commit_command`, no psycopg, no table and no
migration. The record this module tracks is a value, and every transition returns a
new one. That is the same decision M6.4 made and stated, and it is the honest one for
a ticket whose file list names a schema, a reasoning module, a screen and a test.

Run it
------

    env -u PYTHONPATH uv run --project services/api python \
        -m axiom.reasoning.experiments
"""

from __future__ import annotations

import argparse
import json
import sys
from dataclasses import dataclass
from datetime import datetime
from decimal import Decimal
from pathlib import Path
from typing import Any, Iterable, Mapping, Sequence

from ..domain.commands import EPISTEMIC as EPISTEMIC_ORDER
from ..domain.errors import invalid_operation
from ..simulation import formulas as F

SCHEMA_VERSION = 1

HERE = Path(__file__).resolve()
ROOT = HERE.parents[4]
DEFAULT_CASES = ROOT / "evals" / "economics" / "experiment_cases.jsonl"

#: The repository's epistemic order, imported from the one place it is defined
#: (`domain/commands.py`). A local redefinition — which is how two vocabularies
#: start — is refused by `test_m6_5.py`, which asserts this object *is* that tuple.
EPISTEMIC: tuple[str, ...] = EPISTEMIC_ORDER

#: Every transport call this module makes. Empty, and it is checked: the acceptance
#: test parses this file rather than believing the comment.
EGRESS_SURFACE: tuple[str, ...] = ()


# --------------------------------------------------------------------------
# Vocabulary: closed sets, declared as tuples so the contract can read them
# --------------------------------------------------------------------------

#: The three kinds of record a field test keeps. They are different types with
#: different fields, because they answer different questions.
RECORD_KINDS: tuple[str, ...] = ("invitation", "payment", "outcome")

#: An invitation's lifecycle. `accepted` is the strongest state it has and it is
#: still interest: somebody said yes, nobody paid.
INVITATION_STATES: tuple[str, ...] = (
    "drafted", "sent", "accepted", "declined", "withdrawn",
)

#: A payment's lifecycle. `committed` is a commitment (a signed order, an authorized
#: card) and `collected` is money actually received — two different facts, and the
#: weaker one already satisfies the gate. `refunded` is money that came back.
PAYMENT_STATES: tuple[str, ...] = ("committed", "collected", "refunded")

#: An outcome's lifecycle. `abandoned` is a declared non-result, not a failure to
#: record one: the test ended without settling that prediction.
OUTCOME_STATES: tuple[str, ...] = ("completed", "abandoned")

#: The experiment record's lifecycle. `draft` is where an unauthorized test
#: legitimately sits, and the two terminal states say *why* it ended.
LIFECYCLE_STATES: tuple[str, ...] = (
    "draft", "authorized", "running", "stopped", "closed_for_review",
)

#: The states nothing may leave.
TERMINAL_STATES: tuple[str, ...] = ("stopped", "closed_for_review")

#: Why a declaration is still a draft. Two separate preconditions, two codes.
DRAFT_REASONS: tuple[str, ...] = ("missing_owner", "missing_authorization")

#: What an authorization may permit. A test that spends needs `spend_budget`, and
#: `start()` requires it: an authorization for something else is not one.
AUTHORIZATION_SCOPES: tuple[str, ...] = (
    "spend_budget", "contact_participants", "change_declared_figures",
    "collect_payment",
)

#: The dimensions a stop rule can be declared in. A rule with no dimension is not a
#: bound, so this set is closed.
STOP_RULE_KINDS: tuple[str, ...] = (
    "cost_ceiling", "time_limit", "error_count", "attempt_ceiling",
)

#: Why a record is terminal. One reason per stop rule, plus an owner's own stop, so
#: a closure always names what ended it rather than saying "closed".
CLOSURE_REASONS: tuple[str, ...] = (
    "cost_ceiling_breached",
    "time_limit_breached",
    "error_count_breached",
    "attempt_ceiling_breached",
    "owner_stopped",
)

#: Why the commitment gate did not say yes. One code for one mistake, in the style
#: M4.5 used for `library_is_not_target_evidence`.
REFUSAL_CODES: tuple[str, ...] = (
    "invitation_is_not_payment",   # somebody said yes; that is interest
    "outcome_is_not_payment",      # a result is a result, not a commitment
    "refunded_is_not_commitment",  # money that came back is not money committed
    "no_payment_evidence",         # nothing was supplied at all
)

#: What the commitment gate concluded. Exactly three, and each is reachable: a real
#: case produces each one (see `test_every_commitment_decision_is_reachable`).
COMMITMENT_DECISIONS: tuple[str, ...] = ("satisfied", "interest_only", "refused")

#: Why a lifecycle transition was refused. Separate from the commitment gate's codes
#: because it answers a different question: "may this record move?" not "is it paid?"
TRANSITION_REFUSALS: tuple[str, ...] = (
    "missing_owner",           # nobody is accountable for it
    "missing_authorization",   # nobody authorized spending
    "scope_not_granted",       # authorized, but not for spending the budget
    "unauthorized_source",     # the reading came from a source this test declared
    "not_running",             # it was never started, or it is already terminal
    "record_closed",           # a terminal record accepts nothing further
    "already_started",         # it is running; starting it again is not a transition
)

#: What a rival prediction says the comparison will do. Two predictions that imply
#: the same side of the comparison cannot discriminate, and are refused.
PREDICTION_SIDES: tuple[str, ...] = ("raise", "hold", "fall")

#: How a success boundary is read.
COMPARATORS: tuple[str, ...] = ("at_least", "at_most")

#: The strongest status each kind of payment can support. A collected payment is an
#: observation; a commitment is a sourced report; a refund is nothing.
PAYMENT_CEILING: dict[str, str] = {
    "collected": "verified_observation",
    "committed": "sourced_report",
    "refunded": "unknown",
}

#: Invitations and outcomes cannot lift a funding claim at all, whatever their state.
INVITATION_CEILING: str = "hypothesis"
OUTCOME_CEILING: str = "unknown"

assert tuple(CLOSURE_REASONS) == tuple(
    f"{kind}_breached" for kind in STOP_RULE_KINDS) + ("owner_stopped",), (
    "CLOSURE_REASONS must name one reason per stop rule plus the owner's stop")
assert tuple(RECORD_KINDS) == ("invitation", "payment", "outcome")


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


def _moment(value: Any, *, field: str) -> datetime:
    """A timezone-aware ISO-8601 instant, refused rather than assumed local.

    A cutoff with no offset is a different instant on two hosts, so it is refused:
    the declaration has to say which moment it means.
    """
    text = str(value or "").strip()
    if not text:
        raise invalid_operation(f"{field} must be an ISO-8601 instant, not empty")
    try:
        parsed = datetime.fromisoformat(text.replace("Z", "+00:00"))
    except ValueError:
        raise invalid_operation(
            f"{field}: {text!r} is not an ISO-8601 instant") from None
    if parsed.tzinfo is None:
        raise invalid_operation(
            f"{field}: {text!r} carries no UTC offset, so it names a different "
            "instant on every host; declare the offset")
    return parsed


# --------------------------------------------------------------------------
# Typed fields
# --------------------------------------------------------------------------

@dataclass(frozen=True)
class Prediction:
    """One rival's claim about the comparison, and the side of it that implies.

    `implies` is what makes a pair of predictions *discriminating*: if both rivals
    imply the same side of the comparison, no reading can separate them and the
    "test" cannot decide anything.
    """

    prediction_id: str
    statement: str
    implies: str
    ref: str = ""

    def __post_init__(self) -> None:
        _require(bool(self.prediction_id.strip()), "a prediction needs an id")
        _require(len(self.statement.strip()) >= 16,
                 f"{self.prediction_id}: a prediction needs the claim it makes, not "
                 f"{self.statement!r}")
        _require(self.implies in PREDICTION_SIDES,
                 f"a prediction implies one of {PREDICTION_SIDES}; got "
                 f"{self.implies!r}")

    def as_json(self) -> dict[str, Any]:
        return {"prediction_id": self.prediction_id, "statement": self.statement,
                "implies": self.implies, "ref": self.ref}


@dataclass(frozen=True)
class Cutoff:
    """When the test stops accepting readings, and what stops at that instant."""

    at: str
    basis: str
    ref: str = ""

    def __post_init__(self) -> None:
        _moment(self.at, field=f"cutoff.at ({self.at!r})")
        _require(len(self.basis.strip()) >= 12,
                 "a cutoff says what stops at it; 'end' is not a cutoff reason")

    def as_json(self) -> dict[str, Any]:
        return {"at": self.at, "basis": self.basis, "ref": self.ref}


@dataclass(frozen=True)
class Comparison:
    """The two states the test compares, and the unit they are measured in.

    Comparable in exactly one way: same unit or a refusal. A comparison that puts a
    revenue figure beside a completion count is the 60x error one level down.
    """

    dimension: str
    unit: str
    arm_a: str
    arm_b: str
    statement: str

    def __post_init__(self) -> None:
        _require(bool(self.dimension.strip()), "a comparison names its dimension")
        _require(bool(self.unit.strip()),
                 "a comparison names its unit; two bare numbers cannot be compared")
        for name in ("arm_a", "arm_b"):
            _require(len(str(getattr(self, name)).strip()) >= 8,
                     f"a comparison names both arms; {name} is "
                     f"{getattr(self, name)!r}")
        _require(self.arm_a.strip() != self.arm_b.strip(),
                 "a comparison of a state with itself cannot decide anything")
        _require(len(self.statement.strip()) >= 24,
                 "a comparison states what is being compared and why it decides")

    def decide(self, arm_a: F.Quantity, arm_b: F.Quantity) -> dict[str, Any]:
        """Which arm is larger, and by how much, in the declared unit or a refusal."""
        for value, name in ((arm_a, "arm_a"), (arm_b, "arm_b")):
            if value.unit != self.unit:
                raise invalid_operation(
                    f"the comparison is in {self.unit}(s) and {name} is in "
                    f"{value.unit}(s); two figures in different units are not "
                    "comparable, and subtracting them is how a 60x error is born")
        margin = arm_a.amount - arm_b.amount
        return {
            "unit": self.unit,
            "arm_a": F.decimal_string(arm_a.amount),
            "arm_b": F.decimal_string(arm_b.amount),
            "margin": F.decimal_string(margin),
            "side": ("raise" if margin > 0 else "fall" if margin < 0 else "hold"),
        }

    def as_json(self) -> dict[str, Any]:
        return {"dimension": self.dimension, "unit": self.unit,
                "arm_a": self.arm_a, "arm_b": self.arm_b,
                "statement": self.statement}


@dataclass(frozen=True)
class Owner:
    """The person accountable for the test. A role is not a person."""

    person: str
    ref: str = ""

    def __post_init__(self) -> None:
        _require(len(self.person.strip()) >= 3,
                 f"an owner is a named person, not {self.person!r}; 'the team' "
                 "cannot be asked to answer for a budget")

    def as_json(self) -> dict[str, Any]:
        return {"person": self.person, "ref": self.ref}


@dataclass(frozen=True)
class Authorization:
    """Who authorized what, when. `scopes` is what makes it a specific permission."""

    granted_by: str
    scopes: tuple[str, ...]
    ref: str
    granted_at: str

    def __post_init__(self) -> None:
        _require(len(self.granted_by.strip()) >= 3,
                 "an authorization names who granted it")
        _require(bool(self.scopes),
                 "an authorization names what it permits; 'authorized' with no "
                 "scope is a mood")
        for scope in self.scopes:
            _require(scope in AUTHORIZATION_SCOPES,
                     f"authorization scope must be one of {AUTHORIZATION_SCOPES}; "
                     f"got {scope!r}")
        _require(bool(self.ref.strip()),
                 "an authorization needs a reference to the record of it")
        _moment(self.granted_at, field=f"authorization.granted_at ({self.granted_at!r})")

    def covers(self, scope: str) -> bool:
        return scope in self.scopes

    def as_json(self) -> dict[str, Any]:
        return {"granted_by": self.granted_by, "scopes": list(self.scopes),
                "ref": self.ref, "granted_at": self.granted_at}


@dataclass(frozen=True)
class Budget:
    """What the test may spend: money, attempts and elapsed hours.

    Three dimensions because any one alone is not a bound: a cost ceiling permits an
    unbounded number of free attempts, and an attempt count permits one attempt that
    runs for a year.
    """

    max_cost: F.Money
    max_attempts: int
    max_hours: Decimal

    def __post_init__(self) -> None:
        _require(isinstance(self.max_cost, F.Money),
                 f"a budget's cost is {type(self.max_cost).__name__}, not Money")
        _require(self.max_cost.amount >= 0,
                 "a budget cannot be negative; a credit is a different line")
        _require(isinstance(self.max_attempts, int) and not isinstance(
            self.max_attempts, bool), "max_attempts is an integer count")
        _require(1 <= self.max_attempts <= 1_000,
                 f"max_attempts must be 1..1000, got {self.max_attempts}")
        _require(isinstance(self.max_hours, Decimal),
                 f"max_hours is {type(self.max_hours).__name__}, not Decimal; a "
                 "binary float here is a bound nobody can reproduce")
        _require(self.max_hours > 0, "max_hours must be positive")

    def as_json(self) -> dict[str, Any]:
        return {"max_cost": F.decimal_string(self.max_cost.amount),
                "currency": self.max_cost.currency.label,
                "max_attempts": self.max_attempts,
                "max_hours": F.decimal_string(self.max_hours)}


@dataclass(frozen=True)
class SuccessBoundary:
    """The reading that would settle the question one way or the other."""

    dimension: str
    unit: str
    threshold: Decimal
    comparator: str
    statement: str

    def __post_init__(self) -> None:
        _require(bool(self.dimension.strip()), "a success boundary names its dimension")
        _require(bool(self.unit.strip()), "a success boundary names its unit")
        _require(self.comparator in COMPARATORS,
                 f"comparator must be one of {COMPARATORS}; got {self.comparator!r}")
        _require(len(self.statement.strip()) >= 24,
                 "a success boundary states what clearing it would mean")

    def admits(self, reading: F.Quantity) -> dict[str, Any]:
        """Whether one reading clears the boundary, with the unit checked."""
        if reading.unit != self.unit:
            raise invalid_operation(
                f"the boundary is in {self.unit}(s) and the reading is in "
                f"{reading.unit}(s); a boundary read in another unit is not a "
                "boundary")
        cleared = (reading.amount >= self.threshold
                   if self.comparator == "at_least"
                   else reading.amount <= self.threshold)
        return {"unit": self.unit,
                "reading": F.decimal_string(reading.amount),
                "threshold": F.decimal_string(self.threshold),
                "comparator": self.comparator, "cleared": cleared}

    def as_json(self) -> dict[str, Any]:
        return {"dimension": self.dimension, "unit": self.unit,
                "threshold": F.decimal_string(self.threshold),
                "comparator": self.comparator, "statement": self.statement}


@dataclass(frozen=True)
class StopRule:
    """A declared boundary the test may not cross, in one of four dimensions."""

    kind: str
    limit: Decimal
    unit: str
    currency: str = ""

    def __post_init__(self) -> None:
        _require(self.kind in STOP_RULE_KINDS,
                 f"stop rule kind must be one of {STOP_RULE_KINDS}; got {self.kind!r}")
        _require(isinstance(self.limit, Decimal),
                 f"a stop rule's limit is {type(self.limit).__name__}, not Decimal")
        _require(self.limit > 0, "a stop rule's limit must be positive")
        _require(bool(self.unit.strip()), "a stop rule names its unit")
        if self.kind == "cost_ceiling":
            _require(bool(self.currency.strip()),
                     "a cost ceiling states its currency; a ceiling of 300 with no "
                     "currency is a number, not a bound")
            _require(self.unit == "money",
                     f"a cost ceiling is measured in money, not {self.unit!r}")
        else:
            _require(not self.currency.strip(),
                     f"a {self.kind} is not money; it must not carry a currency")

    @property
    def reason(self) -> str:
        """The closure reason this rule produces when it is breached."""
        return f"{self.kind}_breached"

    def breached(self, *, spend: F.Money, elapsed_hours: Decimal,
                 error_count: int, attempt: int,
                 reading_ref: str) -> "Breach | None":
        """The breach a *cumulative* state causes, or None.

        Cumulative on purpose: a cost ceiling of 240.00 that read each reading on its
        own would be crossed by a single 300.00 reading and never by three 100.00
        ones, which is the opposite of what a ceiling means. `error_count` and
        `elapsed_hours` accumulate the same way; `attempt` is the ordinal the reading
        declares, so an attempt ceiling counts attempts rather than money.
        """
        if self.kind == "cost_ceiling":
            if spend.currency.label != self.currency:
                raise invalid_operation(
                    f"the stop rule is a ceiling in {self.currency} and the test has "
                    f"spent {spend.currency.label}; two currencies cannot be compared "
                    "against one ceiling")
            observed, limit = spend.amount, self.limit
        elif self.kind == "time_limit":
            observed, limit = elapsed_hours, self.limit
        elif self.kind == "error_count":
            observed, limit = Decimal(error_count), self.limit
        else:
            observed, limit = Decimal(attempt), self.limit
        if observed <= limit:
            return None
        return Breach(rule_kind=self.kind, limit=limit, observed=observed,
                      unit=self.unit, currency=self.currency,
                      reading_ref=reading_ref)

    def as_json(self) -> dict[str, Any]:
        return {"kind": self.kind, "limit": F.decimal_string(self.limit),
                "unit": self.unit, "currency": self.currency or None,
                "reason": self.reason}


@dataclass(frozen=True)
class Rollback:
    """What undoing the test restores, and what the undoing itself costs.

    A bounded test has an exit. A test that cannot be wound back is a commitment
    nobody can price, so the rollback carries its own cost rather than implying it is
    free.
    """

    plan: str
    restores: str
    cost: F.Money
    ref: str = ""

    def __post_init__(self) -> None:
        _require(len(self.plan.strip()) >= 24,
                 f"a rollback states the plan, not {self.plan!r}")
        _require(len(self.restores.strip()) >= 8,
                 "a rollback states what it restores")
        _require(isinstance(self.cost, F.Money),
                 f"a rollback's cost is {type(self.cost).__name__}, not Money")
        _require(self.cost.amount >= 0, "a rollback cannot cost a negative amount")

    def as_json(self) -> dict[str, Any]:
        return {"plan": self.plan, "restores": self.restores,
                "cost": F.decimal_string(self.cost.amount),
                "currency": self.cost.currency.label, "ref": self.ref}


# --------------------------------------------------------------------------
# The three record kinds
# --------------------------------------------------------------------------

@dataclass(frozen=True)
class Invitation:
    """Somebody was asked to take part, and what they said.

    It carries no amount, no currency and no settlement: it is not money, and a type
    that could hold an amount would let one be written into it.
    """

    invitation_id: str
    person: str
    state: str
    ref: str = ""

    def __post_init__(self) -> None:
        _require(bool(self.invitation_id.strip()), "an invitation needs an id")
        _require(len(self.person.strip()) >= 3, "an invitation names a person")
        _require(self.state in INVITATION_STATES,
                 f"invitation state must be one of {INVITATION_STATES}; got "
                 f"{self.state!r}")

    @property
    def kind(self) -> str:
        return "invitation"

    @property
    def ceiling(self) -> str:
        """The strongest funding status an invitation can reach. Never a payment."""
        return INVITATION_CEILING

    @property
    def is_interest(self) -> bool:
        """`accepted` is interest at its strongest — and still not commitment."""
        return self.state == "accepted"

    def as_json(self) -> dict[str, Any]:
        return {"kind": self.kind, "invitation_id": self.invitation_id,
                "person": self.person, "state": self.state, "ref": self.ref,
                "interest": self.is_interest, "ceiling": self.ceiling}


@dataclass(frozen=True)
class Payment:
    """Money somebody committed, collected or got back.

    The only record kind with an `amount`, and the only one the commitment gate
    reads. `committed` is a signed commitment; `collected` is money received;
    `refunded` is money that came back.
    """

    payment_id: str
    payer: str
    state: str
    amount: F.Money
    ref: str = ""

    def __post_init__(self) -> None:
        _require(bool(self.payment_id.strip()), "a payment needs an id")
        _require(len(self.payer.strip()) >= 3, "a payment names its payer")
        _require(self.state in PAYMENT_STATES,
                 f"payment state must be one of {PAYMENT_STATES}; got {self.state!r}")
        _require(isinstance(self.amount, F.Money),
                 f"a payment's amount is {type(self.amount).__name__}, not Money")
        _require(self.amount.amount >= 0,
                 "a payment amount cannot be negative; a refund is a state, not a "
                 "negative payment")
        _require(bool(self.ref.strip()),
                 "a payment needs a reference to the commitment; an amount with no "
                 "document behind it is a rumour about money")

    @property
    def kind(self) -> str:
        return "payment"

    @property
    def is_commitment(self) -> bool:
        """True when this payment can satisfy the gate. A refund cannot."""
        return self.state in ("committed", "collected")

    @property
    def ceiling(self) -> str:
        return PAYMENT_CEILING[self.state]

    def as_json(self) -> dict[str, Any]:
        return {"kind": self.kind, "payment_id": self.payment_id,
                "payer": self.payer, "state": self.state,
                "amount": F.decimal_string(self.amount.amount),
                "currency": self.amount.currency.label, "ref": self.ref,
                "commitment": self.is_commitment, "ceiling": self.ceiling}


@dataclass(frozen=True)
class Outcome:
    """A rival prediction that was settled — or abandoned, which is not a result.

    `completed` carries what was observed; `abandoned` says the test ended without
    settling it. Neither is a payment: an outcome is a result, not funding.
    """

    outcome_id: str
    prediction_id: str
    state: str
    statement: str
    ref: str = ""

    def __post_init__(self) -> None:
        _require(bool(self.outcome_id.strip()), "an outcome needs an id")
        _require(bool(self.prediction_id.strip()),
                 "an outcome names the prediction it settles")
        _require(self.state in OUTCOME_STATES,
                 f"outcome state must be one of {OUTCOME_STATES}; got {self.state!r}")
        _require(len(self.statement.strip()) >= 16,
                 "an outcome states what was observed, or why nothing was")

    @property
    def kind(self) -> str:
        return "outcome"

    @property
    def ceiling(self) -> str:
        return OUTCOME_CEILING if self.state == "abandoned" else "verified_observation"

    def as_json(self) -> dict[str, Any]:
        return {"kind": self.kind, "outcome_id": self.outcome_id,
                "prediction_id": self.prediction_id, "state": self.state,
                "statement": self.statement, "ref": self.ref,
                "ceiling": self.ceiling}


@dataclass(frozen=True)
class Reading:
    """One authorized observation attached to a running test.

    `source` must be one of the declaration's `declared_sources`: an observation from
    a source the test did not declare is refused rather than counted, which is what
    "attaches authorized observations" means as a rule instead of a review habit.
    """

    reading_id: str
    source: str
    statement: str
    spend: F.Money
    elapsed_hours: Decimal
    error_count: int
    attempt: int = 1

    def __post_init__(self) -> None:
        _require(bool(self.reading_id.strip()), "a reading needs an id")
        _require(bool(self.source.strip()), "a reading names the source it came from")
        _require(len(self.statement.strip()) >= 16,
                 f"{self.reading_id}: a reading states what was observed")
        _require(isinstance(self.spend, F.Money),
                 f"a reading's spend is {type(self.spend).__name__}, not Money")
        _require(self.spend.amount >= 0, "a reading cannot spend a negative amount")
        _require(isinstance(self.elapsed_hours, Decimal),
                 "elapsed_hours is a Decimal, not a binary float")
        _require(self.elapsed_hours >= 0, "elapsed_hours cannot be negative")
        _require(isinstance(self.error_count, int) and self.error_count >= 0,
                 "error_count is a non-negative integer")
        _require(isinstance(self.attempt, int) and self.attempt >= 1,
                 "attempt is a 1-based integer")

    def as_json(self) -> dict[str, Any]:
        return {"reading_id": self.reading_id, "source": self.source,
                "statement": self.statement,
                "spend": F.decimal_string(self.spend.amount),
                "currency": self.spend.currency.label,
                "elapsed_hours": F.decimal_string(self.elapsed_hours),
                "error_count": self.error_count, "attempt": self.attempt}


@dataclass(frozen=True)
class Breach:
    """One stop rule crossed by one reading, naming which rule and which reading."""

    rule_kind: str
    limit: Decimal
    observed: Decimal
    unit: str
    currency: str
    reading_ref: str

    @property
    def reason(self) -> str:
        return f"{self.rule_kind}_breached"

    def as_json(self) -> dict[str, Any]:
        return {"rule_kind": self.rule_kind, "reason": self.reason,
                "limit": F.decimal_string(self.limit),
                "observed": F.decimal_string(self.observed),
                "unit": self.unit, "currency": self.currency or None,
                "reading_ref": self.reading_ref}


@dataclass(frozen=True)
class Closure:
    """How a test ended, as a typed reason rather than a boolean."""

    state: str
    reason: str
    reading_ref: str
    because: str

    def __post_init__(self) -> None:
        _require(self.state in TERMINAL_STATES,
                 f"a closure is terminal; {self.state!r} is not one of "
                 f"{TERMINAL_STATES}")
        _require(self.reason in CLOSURE_REASONS,
                 f"closure reason must be one of {CLOSURE_REASONS}; got "
                 f"{self.reason!r}. A closure that does not say what ended the test "
                 "is the artefact this ticket forbids")
        _require(bool(self.because.strip()),
                 "a closure says what happened, not only which code fired")

    @classmethod
    def for_breach(cls, breach: Breach) -> "Closure":
        return cls(
            state="closed_for_review", reason=breach.reason,
            reading_ref=breach.reading_ref,
            because=(f"the {breach.rule_kind} of "
                     f"{F.decimal_string(breach.limit)} {breach.unit} was crossed by "
                     f"{F.decimal_string(breach.observed)} {breach.unit} at reading "
                     f"{breach.reading_ref}; the test closed for review rather than "
                     "continuing past its own boundary"))

    @classmethod
    def owner_stopped(cls, *, because: str) -> "Closure":
        return cls(state="stopped", reason="owner_stopped", reading_ref="",
                   because=because)

    def as_json(self) -> dict[str, Any]:
        return {"state": self.state, "reason": self.reason,
                "reading_ref": self.reading_ref, "because": self.because}


# --------------------------------------------------------------------------
# The declaration
# --------------------------------------------------------------------------

@dataclass(frozen=True)
class Declaration:
    """A bounded field test: nine fields, and every one of them typed.

    `owner` and `authorization` are deliberately nullable. A draft is the normal
    state of a test somebody wrote down and nobody has committed to, and a model that
    required them at construction could not express it.
    """

    experiment_id: str
    label: str
    question: str
    rival_predictions: tuple[Prediction, ...]
    cutoff: Cutoff
    comparison: Comparison
    budget: Budget
    success_boundary: SuccessBoundary
    stop_rules: tuple[StopRule, ...]
    rollback: Rollback
    declared_sources: tuple[str, ...]
    owner: Owner | None = None
    authorization: Authorization | None = None

    def __post_init__(self) -> None:
        _require(bool(self.experiment_id.strip()), "an experiment needs an id")
        _require(bool(self.label.strip()), "an experiment needs a label")
        _require(len(self.question.strip()) >= 24,
                 "an experiment states the decision it discriminates")
        _require(len(self.rival_predictions) >= 2,
                 f"{self.experiment_id}: a test with one prediction has nothing to "
                 "discriminate between; it needs at least two rivals")
        sides = {prediction.implies for prediction in self.rival_predictions}
        _require(len(sides) >= 2,
                 f"{self.experiment_id}: every rival prediction implies "
                 f"{sorted(sides)[0]!r}, so no reading could separate them. A "
                 "decision-discriminating test needs rivals that disagree")
        ids = [prediction.prediction_id for prediction in self.rival_predictions]
        _require(len(set(ids)) == len(ids),
                 f"{self.experiment_id}: duplicate prediction id(s) in {ids}")
        _require(isinstance(self.cutoff, Cutoff), "an experiment declares its cutoff")
        _require(isinstance(self.comparison, Comparison),
                 "an experiment declares what it compares")
        _require(isinstance(self.budget, Budget), "an experiment declares its budget")
        _require(isinstance(self.success_boundary, SuccessBoundary),
                 "an experiment declares its success boundary")
        _require(isinstance(self.rollback, Rollback),
                 "an experiment declares its rollback")
        _require(bool(self.stop_rules),
                 f"{self.experiment_id}: a test with no stop rule is an open-ended "
                 "spend wearing an experiment's clothes")
        for rule in self.stop_rules:
            _require(isinstance(rule, StopRule), "a stop rule is a StopRule")
        kinds = [rule.kind for rule in self.stop_rules]
        _require(len(set(kinds)) == len(kinds),
                 f"{self.experiment_id}: two stop rules in the same dimension "
                 f"({sorted(kinds)}); the stricter one would silently be the only one "
                 "read")
        # A stop rule looser than the budget is not a bound: the money runs out first
        # and the breach it was declared for can never be observed.
        for rule in self.stop_rules:
            if rule.kind != "cost_ceiling":
                continue
            _require(rule.limit <= self.budget.max_cost.amount,
                     f"{self.experiment_id}: the cost ceiling is "
                     f"{F.decimal_string(rule.limit)} {rule.currency} and the budget "
                     f"is {F.decimal_string(self.budget.max_cost.amount)} "
                     f"{self.budget.max_cost.currency.label}; a ceiling above the "
                     "budget can never be breached, so it is decoration")
            _require(rule.currency == self.budget.max_cost.currency.label,
                     f"{self.experiment_id}: the cost ceiling is in {rule.currency} "
                     f"and the budget in {self.budget.max_cost.currency.label}; one "
                     "of them is the wrong money")
        _require(len(self.declared_sources) >= 1,
                 f"{self.experiment_id}: a test declares the sources its readings may "
                 "come from; with none, no observation can be authorized")
        for name in self.declared_sources:
            _require(bool(name.strip()), "a declared source is a name, not a blank")

    @property
    def draft_reasons(self) -> tuple[str, ...]:
        """Which preconditions are still missing. Ordered as `DRAFT_REASONS` is."""
        missing: list[str] = []
        if self.owner is None:
            missing.append("missing_owner")
        if self.authorization is None:
            missing.append("missing_authorization")
        return tuple(missing)

    def with_owner(self, owner: Owner) -> "Declaration":
        return Declaration(
            experiment_id=self.experiment_id, label=self.label,
            question=self.question, rival_predictions=self.rival_predictions,
            cutoff=self.cutoff, comparison=self.comparison, budget=self.budget,
            success_boundary=self.success_boundary, stop_rules=self.stop_rules,
            rollback=self.rollback, declared_sources=self.declared_sources,
            owner=owner, authorization=self.authorization)

    def with_authorization(self, authorization: Authorization) -> "Declaration":
        return Declaration(
            experiment_id=self.experiment_id, label=self.label,
            question=self.question, rival_predictions=self.rival_predictions,
            cutoff=self.cutoff, comparison=self.comparison, budget=self.budget,
            success_boundary=self.success_boundary, stop_rules=self.stop_rules,
            rollback=self.rollback, declared_sources=self.declared_sources,
            owner=self.owner, authorization=authorization)

    def as_json(self) -> dict[str, Any]:
        return {
            "experiment_id": self.experiment_id,
            "label": self.label,
            "question": self.question,
            "rival_predictions": [item.as_json()
                                  for item in self.rival_predictions],
            "cutoff": self.cutoff.as_json(),
            "comparison": self.comparison.as_json(),
            "owner": None if self.owner is None else self.owner.as_json(),
            "authorization": (None if self.authorization is None
                              else self.authorization.as_json()),
            "budget": self.budget.as_json(),
            "success_boundary": self.success_boundary.as_json(),
            "stop_rules": [item.as_json() for item in self.stop_rules],
            "rollback": self.rollback.as_json(),
            "declared_sources": list(self.declared_sources),
            "draft_reasons": list(self.draft_reasons),
        }


# --------------------------------------------------------------------------
# The record, and the transitions that move it
# --------------------------------------------------------------------------

@dataclass(frozen=True)
class Record:
    """The tracked record. `state` is computed, so it cannot be written.

    A caller cannot set `state="authorized"` on a record with no owner: there is no
    such field. Every transition returns a new `Record` and raises on a move the
    declaration does not earn, so "it started" and "it was authorized" are facts about
    the record rather than about the order of assignments.
    """

    declaration: Declaration
    started: bool = False
    attached: tuple[Reading, ...] = ()
    closure: Closure | None = None

    @property
    def draft_reasons(self) -> tuple[str, ...]:
        return self.declaration.draft_reasons

    @property
    def state(self) -> str:
        """Where the record is. Derived from the declaration, never stored."""
        if self.closure is not None:
            return self.closure.state
        if self.draft_reasons:
            return "draft"
        return "running" if self.started else "authorized"

    @property
    def terminal(self) -> bool:
        return self.state in TERMINAL_STATES

    @property
    def spend(self) -> F.Money:
        total = F.Money.of("0.00", self.declaration.budget.max_cost.currency)
        for reading in self.attached:
            total = total.plus(reading.spend)
        return total

    def next_breach(self) -> Breach | None:
        """The first stop rule the attached readings have already crossed.

        Evaluated over the *running totals* at each reading, in the order the readings
        were attached, so the closure names the reading at which the boundary was
        crossed rather than the last one that happened to be in the record.
        """
        rules = self.declaration.stop_rules
        spend = F.Money.of("0.00", self.declaration.budget.max_cost.currency)
        elapsed = Decimal(0)
        errors = 0
        attempt = 0
        for reading in self.attached:
            spend = spend.plus(reading.spend)
            elapsed += reading.elapsed_hours
            errors += reading.error_count
            attempt = max(attempt, reading.attempt)
            for rule in rules:
                breach = rule.breached(spend=spend, elapsed_hours=elapsed,
                                       error_count=errors, attempt=attempt,
                                       reading_ref=reading.reading_id)
                if breach is not None:
                    return breach
        return None

    def as_json(self) -> dict[str, Any]:
        breach = self.next_breach()
        return {
            "schema_version": SCHEMA_VERSION,
            "experiment_id": self.declaration.experiment_id,
            "state": self.state,
            "terminal": self.terminal,
            "draft_reasons": list(self.draft_reasons),
            "started": self.started,
            "attached": [item.as_json() for item in self.attached],
            "closure": None if self.closure is None else self.closure.as_json(),
            "spend": F.decimal_string(self.spend.amount),
            "currency": self.spend.currency.label,
            "budget": self.declaration.budget.as_json(),
            "breach": None if breach is None else breach.as_json(),
        }


def save(declaration: Declaration) -> Record:
    """Save a draft. A missing owner or authorization is not a failure.

    This is the clause-4 entry point: saving a test nobody has committed to yet
    produces a record whose state is `draft` and whose `draft_reasons` say why. It
    refuses only a declaration that is not a declaration at all — `Declaration`
    checks that.
    """
    return Record(declaration=declaration)


def assign_owner(record: Record, owner: Owner) -> Record:
    """Record who is accountable. The first of the two preconditions."""
    if record.terminal:
        raise invalid_operation(
            f"{record.declaration.experiment_id} is {record.state}; its owner is the "
            "one it had when it closed, and rewriting history is not a transition")
    return Record(declaration=record.declaration.with_owner(owner),
                  started=record.started, attached=record.attached,
                  closure=record.closure)


def authorize(record: Record, *, granted_by: str, scopes: Sequence[str],
              ref: str, granted_at: str) -> Record:
    """The owner records authorization. Refused when there is no owner to record it.

    Who may grant is deliberately not policed here — the field is `granted_by`, and a
    test can name the wrong person. Who must *hold* the record is policed: an
    authorization with no owner is an approval nobody answers for.
    """
    if record.terminal:
        raise invalid_operation(
            f"{record.declaration.experiment_id} is {record.state}; a closed test "
            "cannot be authorized into a new life")
    if record.declaration.owner is None:
        raise invalid_operation(
            f"{record.declaration.experiment_id}: authorization needs an owner to be "
            "accountable for it (missing_owner). Record the owner first")
    authorization = Authorization(granted_by=granted_by,
                                  scopes=tuple(scopes), ref=ref,
                                  granted_at=granted_at)
    return Record(declaration=record.declaration.with_authorization(authorization),
                  started=record.started, attached=record.attached,
                  closure=record.closure)


def start(record: Record) -> Record:
    """Start the record, naming whichever precondition is still missing."""
    if record.terminal:
        raise invalid_operation(
            f"{record.declaration.experiment_id} is {record.state}; it cannot be "
            "started again")
    if record.started:
        raise invalid_operation(
            f"{record.declaration.experiment_id} is already running "
            "(already_started); starting it twice would double its window")
    reasons = record.draft_reasons
    if reasons:
        raise invalid_operation(
            f"{record.declaration.experiment_id} is a draft and cannot start: "
            + ", ".join(reasons)
            + ". Both an owner and an authorization are required")
    authorization = record.declaration.authorization
    assert authorization is not None  # draft_reasons is empty
    if not authorization.covers("spend_budget"):
        raise invalid_operation(
            f"{record.declaration.experiment_id}: the authorization covers "
            f"{sorted(authorization.scopes)} and not spend_budget "
            "(scope_not_granted); a test that spends cannot be started by a "
            "permission that does not include spending")
    return Record(declaration=record.declaration, started=True,
                  attached=record.attached, closure=None)


def stop(record: Record, *, because: str) -> Record:
    """The owner stops the record. A decision, not a breach."""
    if record.closure is not None:
        raise invalid_operation(
            f"{record.declaration.experiment_id} is {record.state}; it is already "
            f"closed ({record.closure.reason})")
    if not record.started:
        raise invalid_operation(
            f"{record.declaration.experiment_id} was never started (not_running); "
            "stopping it would record a decision about a test that did not run")
    return Record(declaration=record.declaration, started=record.started,
                  attached=record.attached,
                  closure=Closure.owner_stopped(because=because))


def close_for_review(record: Record, breach: Breach) -> Record:
    """Close a running test because a declared stop rule was crossed."""
    if record.closure is not None:
        raise invalid_operation(
            f"{record.declaration.experiment_id} is already closed "
            f"({record.closure.reason})")
    if not record.started:
        raise invalid_operation(
            f"{record.declaration.experiment_id} was never started (not_running); a "
            "breach of a test that did not run is not a finding")
    return Record(declaration=record.declaration, started=record.started,
                  attached=record.attached,
                  closure=Closure.for_breach(breach))


def observe(record: Record, reading: Reading) -> Record:
    """Attach one authorized observation, then re-read every stop rule.

    The order is the clause: the reading is attached, *then* the rules are evaluated,
    so the reading that breached the boundary is in the record and named by the
    closure. Nothing is dropped and nothing continues silently.
    """
    if record.closure is not None:
        raise invalid_operation(
            f"{record.declaration.experiment_id} is {record.state} "
            f"({record.closure.reason}) and accepts no further readings "
            "(record_closed)")
    if not record.started:
        raise invalid_operation(
            f"{record.declaration.experiment_id} is not running (not_running); an "
            "observation belongs to a test that is being run")
    if reading.source not in record.declaration.declared_sources:
        raise invalid_operation(
            f"{record.declaration.experiment_id}: {reading.source!r} is not one of "
            f"the declared sources {list(record.declaration.declared_sources)} "
            "(unauthorized_source). This observation is refused, not counted")
    attached = record.attached + (reading,)
    moved = Record(declaration=record.declaration, started=record.started,
                   attached=attached, closure=None)
    breach = moved.next_breach()
    if breach is not None:
        return close_for_review(moved, breach)
    return moved


# --------------------------------------------------------------------------
# Clause 2: interest is not a paid commitment
# --------------------------------------------------------------------------

@dataclass(frozen=True)
class CommitmentAssessment:
    """Whether the test is funded, with every invitation recorded and refused.

    The gate reads `payments` and nothing else. `interest_contribution` and
    `outcome_contribution` are both reported as `"none"`, so a reader can see that
    the invitations and outcomes were *considered* rather than silently skipped.
    """

    decision: str
    satisfied: bool
    accepted: tuple[Payment, ...]
    refused: tuple[dict[str, Any], ...]
    ceiling: str
    claimed_status: str
    effective_status: str
    committed: F.Money | None
    collected: F.Money | None
    interest_contribution: str = "none"
    outcome_contribution: str = "none"
    questions: tuple[dict[str, Any], ...] = ()
    notes: tuple[str, ...] = ()

    def __post_init__(self) -> None:
        _require(self.decision in COMMITMENT_DECISIONS,
                 f"commitment decision must be one of {COMMITMENT_DECISIONS}")

    def as_json(self) -> dict[str, Any]:
        return {
            "decision": self.decision,
            "satisfied": self.satisfied,
            "accepted": [item.as_json() for item in self.accepted],
            "refused": list(self.refused),
            "ceiling": self.ceiling,
            "claimed_status": self.claimed_status,
            "effective_status": self.effective_status,
            "committed": (None if self.committed is None
                          else F.decimal_string(self.committed.amount)),
            "collected": (None if self.collected is None
                          else F.decimal_string(self.collected.amount)),
            "interest_contribution": self.interest_contribution,
            "outcome_contribution": self.outcome_contribution,
            "questions": list(self.questions),
            "notes": list(self.notes),
        }


def assess_commitment(*, invitations: Sequence[Invitation],
                      payments: Sequence[Payment],
                      outcomes: Sequence[Outcome],
                      claimed_status: str = "hypothesis") -> CommitmentAssessment:
    """Decide whether the test is funded, refusing interest by name.

    THE clause-2 mechanism. An accepted invitation is the strongest thing a person
    can say without paying, and it is filtered out at the gate with
    `invitation_is_not_payment`; a completed outcome is a result and gets
    `outcome_is_not_payment`; a refunded payment is money that came back and gets
    `refunded_is_not_commitment`. Only `committed` and `collected` reach the ceiling.
    """
    if claimed_status not in EPISTEMIC:
        raise invalid_operation(f"unknown epistemic status {claimed_status!r}")
    accepted: list[Payment] = []
    refused: list[dict[str, Any]] = []
    for invitation in invitations:
        refused.append({
            "code": "invitation_is_not_payment",
            "kind": invitation.kind, "ref": invitation.invitation_id,
            "state": invitation.state,
            "message": (
                f"{invitation.invitation_id} is an invitation in state "
                f"{invitation.state!r}: somebody was asked whether they would take "
                "part. An accepted invitation is interest at its strongest and it is "
                "still not money; counting it would let a warm conversation stand in "
                "for a budget.")})
    for outcome in outcomes:
        refused.append({
            "code": "outcome_is_not_payment",
            "kind": outcome.kind, "ref": outcome.outcome_id,
            "state": outcome.state,
            "message": (
                f"{outcome.outcome_id} is an outcome in state {outcome.state!r}. A "
                "result settles a prediction; it is evidence about what happened, not "
                "a commitment to fund what happens next.")})
    for payment in payments:
        if payment.is_commitment:
            accepted.append(payment)
            continue
        refused.append({
            "code": "refunded_is_not_commitment",
            "kind": payment.kind, "ref": payment.payment_id,
            "state": payment.state,
            "message": (
                f"{payment.payment_id} is a payment in state {payment.state!r}: the "
                "money was committed and then came back. A refund is the opposite of "
                "a commitment, and a gate that only asked 'is this a payment?' would "
                "accept it.")})
    if not accepted:
        refused.append({
            "code": "no_payment_evidence", "kind": "none", "ref": "", "state": "none",
            "message": ("No payment was supplied: who signed for this, in what "
                         "currency and amount, and where is the commitment?")})
    ceiling = "unknown"
    for payment in accepted:
        candidate = PAYMENT_CEILING[payment.state]
        if rank_status(candidate) > rank_status(ceiling):
            ceiling = candidate
    effective = weakest([claimed_status, ceiling])
    satisfied = bool(accepted) and rank_status(ceiling) >= rank_status(
        "sourced_report")
    # Three, and the middle one is the clause: interest-only is a *finding* — these
    # people engaged and nobody signed for the money — not a softer yes.
    if satisfied:
        decision = "satisfied"
    elif invitations or outcomes:
        decision = "interest_only"
    else:
        decision = "refused"
    committed = None
    collected = None
    for payment in accepted:
        if payment.state == "committed":
            committed = (payment.amount if committed is None
                         else committed.plus(payment.amount))
        else:
            collected = (payment.amount if collected is None
                         else collected.plus(payment.amount))
    questions: list[dict[str, Any]] = []
    if not accepted:
        questions.append({"question": (
            "Who committed money to this test, in what currency and amount, and "
            "where is the signed commitment?")})
    notes = [
        "An invitation proposes participation; a payment funds it. The gate reads "
        "payments only, and reports interest_contribution 'none' so the invitations "
        "a reader expected to count are visible as considered-and-refused.",
    ]
    if refused:
        notes.append("Recorded and refused: "
                     + ", ".join(sorted({item["code"] for item in refused})) + ".")
    return CommitmentAssessment(
        decision=decision, satisfied=satisfied, accepted=tuple(accepted),
        refused=tuple(refused), ceiling=ceiling, claimed_status=claimed_status,
        effective_status=effective, committed=committed, collected=collected,
        questions=tuple(questions), notes=tuple(notes))


def commitment_proof(*, invitations: Sequence[Invitation],
                     payments: Sequence[Payment],
                     outcomes: Sequence[Outcome],
                     claimed_status: str = "sourced_report") -> dict[str, Any]:
    """The clause-2 proof shape: the same payments with and without everything else.

    Returns both assessments and `agrees`, so "an invitation changes nothing" is a
    comparison a caller can assert rather than a sentence in a docstring.
    """
    with_everything = assess_commitment(invitations=invitations, payments=payments,
                                       outcomes=outcomes,
                                       claimed_status=claimed_status)
    payments_only = assess_commitment(invitations=(), payments=payments,
                                      outcomes=(), claimed_status=claimed_status)
    return {
        "with_participants": with_everything.as_json(),
        "payments_only": payments_only.as_json(),
        "agrees": (with_everything.satisfied == payments_only.satisfied
                   and with_everything.effective_status
                   == payments_only.effective_status
                   and with_everything.ceiling == payments_only.ceiling),
        "interest_contribution": "none",
        "outcome_contribution": "none",
    }


# --------------------------------------------------------------------------
# Clause 1 + 5: the whole lifecycle, locally, for one synthetic case
# --------------------------------------------------------------------------

@dataclass(frozen=True)
class Simulation:
    """One case's lifecycle, as a trace a reader can follow step by step."""

    record: Record
    commitment: CommitmentAssessment
    trace: tuple[dict[str, Any], ...]
    transport: str = "none"

    @property
    def steps(self) -> tuple[str, ...]:
        return tuple(step["step"] for step in self.trace)

    def as_json(self) -> dict[str, Any]:
        return {
            "schema_version": SCHEMA_VERSION,
            "transport": self.transport,
            "declaration": self.record.declaration.as_json(),
            "record": self.record.as_json(),
            "commitment": self.commitment.as_json(),
            "trace": list(self.trace),
        }


def _step(step: str, record: Record, *, refused: str | None = None,
          because: str = "") -> dict[str, Any]:
    return {"step": step, "state": record.state, "refused": refused,
            "because": because}


def simulate(declaration: Declaration, readings: Sequence[Reading] = (), *,
             invitations: Sequence[Invitation] = (),
             payments: Sequence[Payment] = (),
             outcomes: Sequence[Outcome] = (),
             stop_because: str = "the cutoff was reached and the question was "
                                 "answered for this window",
             claimed_status: str = "hypothesis") -> Simulation:
    """Run the declared lifecycle over synthetic readings. No clock, no network.

    Draft → (owner, authorization) → running → readings → `stopped` or
    `closed_for_review`. Every step is recorded with the state it produced, and a
    refused step records its typed refusal instead of pretending it happened.
    """
    record = save(declaration)
    trace: list[dict[str, Any]] = [_step("save", record)]

    if record.draft_reasons:
        # The clause-4 branch: a draft is not a failure, and it does not run.
        trace.append(_step(
            "start", record, refused=record.draft_reasons[0],
            because=("a draft does not start: "
                     + ", ".join(record.draft_reasons))))
    else:
        try:
            record = start(record)
            trace.append(_step("start", record))
        except Exception as refused:  # invalid_operation from the model
            trace.append(_step("start", record, refused="scope_not_granted",
                               because=str(refused)))

    for reading in readings:
        if record.terminal:
            trace.append(_step("observe", record, refused="record_closed",
                               because=f"the record is {record.state}"))
            break
        if not record.started:
            trace.append(_step("observe", record, refused="not_running",
                               because="a draft accepts no readings"))
            break
        try:
            record = observe(record, reading)
        except Exception as refused:
            trace.append(_step("observe", record,
                               refused="unauthorized_source",
                               because=str(refused)))
            continue
        trace.append(_step(f"observe:{reading.reading_id}", record))

    if record.started and not record.terminal:
        record = stop(record, because=stop_because)
        trace.append(_step("stop", record))

    commitment = assess_commitment(
        invitations=invitations, payments=payments, outcomes=outcomes,
        claimed_status=claimed_status)
    return Simulation(record=record, commitment=commitment, trace=tuple(trace))


# --------------------------------------------------------------------------
# The committed fixture: local synthetic records
# --------------------------------------------------------------------------

def _money(raw: Any, currency: str) -> F.Money:
    return F.Money.of(raw, currency)


def _declaration(case: Mapping[str, Any]) -> Declaration:
    """One declaration from a JSONL case. Floats never reach a money field."""
    budget = case["budget"]
    currency = str(budget["currency"])
    raw_owner = case.get("owner")
    raw_auth = case.get("authorization")
    return Declaration(
        experiment_id=str(case["case_id"]),
        label=str(case["label"]),
        question=str(case["question"]),
        rival_predictions=tuple(
            Prediction(prediction_id=str(item["id"]),
                       statement=str(item["statement"]),
                       implies=str(item["implies"]),
                       ref=str(item.get("ref") or ""))
            for item in case["rival_predictions"]),
        cutoff=Cutoff(at=str(case["cutoff"]["at"]),
                      basis=str(case["cutoff"]["basis"]),
                      ref=str(case["cutoff"].get("ref") or "")),
        comparison=Comparison(
            dimension=str(case["comparison"]["dimension"]),
            unit=str(case["comparison"]["unit"]),
            arm_a=str(case["comparison"]["arm_a"]),
            arm_b=str(case["comparison"]["arm_b"]),
            statement=str(case["comparison"]["statement"])),
        budget=Budget(
            max_cost=_money(budget["max_cost"], currency),
            max_attempts=int(budget["max_attempts"]),
            max_hours=F.decimal_of(budget["max_hours"], field="budget.max_hours")),
        success_boundary=SuccessBoundary(
            dimension=str(case["success_boundary"]["dimension"]),
            unit=str(case["success_boundary"]["unit"]),
            threshold=F.decimal_of(case["success_boundary"]["threshold"],
                                   field="success_boundary.threshold"),
            comparator=str(case["success_boundary"]["comparator"]),
            statement=str(case["success_boundary"]["statement"])),
        stop_rules=tuple(
            StopRule(kind=str(item["kind"]),
                     limit=F.decimal_of(item["limit"], field="stop_rule.limit"),
                     unit=str(item["unit"]),
                     currency=str(item.get("currency") or ""))
            for item in case["stop_rules"]),
        rollback=Rollback(
            plan=str(case["rollback"]["plan"]),
            restores=str(case["rollback"]["restores"]),
            cost=_money(case["rollback"]["cost"], currency),
            ref=str(case["rollback"].get("ref") or "")),
        declared_sources=tuple(str(name) for name in case["declared_sources"]),
        owner=None if not raw_owner else Owner(
            person=str(raw_owner["person"]),
            ref=str(raw_owner.get("ref") or "")),
        authorization=None if not raw_auth else Authorization(
            granted_by=str(raw_auth["granted_by"]),
            scopes=tuple(str(scope) for scope in raw_auth["scopes"]),
            ref=str(raw_auth["ref"]),
            granted_at=str(raw_auth["granted_at"])),
    )


def _readings(case: Mapping[str, Any]) -> tuple[Reading, ...]:
    currency = str(case["budget"]["currency"])
    return tuple(
        Reading(reading_id=str(item["id"]), source=str(item["source"]),
                statement=str(item["statement"]),
                spend=_money(item.get("spend", "0.00"), currency),
                elapsed_hours=F.decimal_of(item.get("elapsed_hours", "0"),
                                           field="reading.elapsed_hours"),
                error_count=int(item.get("errors", 0)),
                attempt=int(item.get("attempt", 1)))
        for item in case.get("readings") or ())


def _participants(case: Mapping[str, Any]) -> tuple[
        tuple[Invitation, ...], tuple[Payment, ...], tuple[Outcome, ...]]:
    currency = str(case["budget"]["currency"])
    invitations = tuple(
        Invitation(invitation_id=str(item["id"]), person=str(item["person"]),
                   state=str(item["state"]), ref=str(item.get("ref") or ""))
        for item in case.get("invitations") or ())
    payments = tuple(
        Payment(payment_id=str(item["id"]), payer=str(item["payer"]),
                state=str(item["state"]),
                amount=_money(item["amount"], currency),
                ref=str(item.get("ref") or "commitment/" + str(item["id"])))
        for item in case.get("payments") or ())
    outcomes = tuple(
        Outcome(outcome_id=str(item["id"]),
                prediction_id=str(item["prediction_id"]),
                state=str(item["state"]), statement=str(item["statement"]),
                ref=str(item.get("ref") or ""))
        for item in case.get("outcomes") or ())
    return invitations, payments, outcomes


def card(case: Mapping[str, Any]) -> dict[str, Any]:
    """One case as the screen renders it: declaration, record, gate and trace.

    One function used by the CLI, by the route and by the test, so the screen cannot
    show a different lifecycle from the one the suite proves.
    """
    invitations, payments, outcomes = _participants(case)
    simulation = simulate(_declaration(case), _readings(case),
                          invitations=invitations, payments=payments,
                          outcomes=outcomes)
    payload = simulation.as_json()
    payload["case_id"] = str(case["case_id"])
    payload["commitment_proof"] = commitment_proof(
        invitations=invitations, payments=payments, outcomes=outcomes)
    return payload


def load_cases(path: Path | None = None) -> list[dict[str, Any]]:
    """Read the committed JSONL case file. Floats are refused, as M6.1 and M6.4 do."""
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


def case_by_id(case_id: str, path: Path | None = None) -> dict[str, Any]:
    for case in load_cases(path):
        if case["case_id"] == case_id:
            return case
    raise invalid_operation(f"{case_id!r} is not in {path or DEFAULT_CASES}")


# --------------------------------------------------------------------------
# CLI
# --------------------------------------------------------------------------

def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(
        description=(__doc__ or "M6.5 field experiments").splitlines()[0])
    parser.add_argument("--cases", default=str(DEFAULT_CASES),
                        help="JSONL case file to replay")
    parser.add_argument("--json", action="store_true", help="emit results as JSON")
    args = parser.parse_args(argv)

    rows: list[dict[str, Any]] = []
    failures = 0
    for case in load_cases(Path(args.cases)):
        payload = card(case)
        expected = case.get("expect") or {}
        ok = True
        if "state" in expected:
            ok = ok and (payload["record"]["state"] == expected["state"])
        if "satisfied" in expected:
            ok = ok and (payload["commitment"]["satisfied"]
                         == bool(expected["satisfied"]))
        if "closure_reason" in expected:
            closure = payload["record"]["closure"] or {}
            ok = ok and (closure.get("reason") == expected["closure_reason"])
        failures += 0 if ok else 1
        rows.append({"case_id": case["case_id"], "ok": ok, "card": payload})
        if args.json:
            continue
        print(f"{str(case['case_id']):<32} state {payload['record']['state']:<18} "
              f"gate {payload['commitment']['decision']:<14} "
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
