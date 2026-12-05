"""M6.6 — the release gate: chain what M6.1–M6.5 built into one decidable journey.

This module adds **no sixth capability.** Every figure it reports is another
module's own answer, read off that module's own object:

| step | who answers | what the gate reads |
| --- | --- | --- |
| Accounting baseline | `operating_model.build_statement` (M6.2) | accrual and cash statements, the four-way conclusion |
| alternative | `reconstruct.Design` / `eligible` (M6.4) | each option's eligibility and the reasons it is not |
| calculation | `formulas.run` (M6.1) | the formula id behind every reported number |
| challenge | `reconstruct.automation_proposal` (M6.4) | naive vs disciplined net, `overturned` |
| experiment | `experiments.card` (M6.5) | the paid-commitment gate's decision |
| revised decision | `dependencies.recalculate` (M6.3) | which branches moved, and which provably did not |

A defect in any one of them therefore surfaces here as a wrong number rather than
as a second implementation that agrees with itself. That is why this file is
deliberately thin: it **orders** calls and it **names blockers**. It performs no
arithmetic of its own — no money is added, no rate is converted, no rounding
happens — because a gate that re-derived a figure could pass while the product's
own answer was wrong.

The four VERIFY clauses, and the mechanism each rests on
-------------------------------------------------------

1. **A dated field observation that doubles exception time reopens its dependent
   decision, recomputes the affected branch and preserves the baseline.**
   `Observation` carries `observed_on` as a `date` and refuses to exist without
   one: an undated reading cannot be ordered against the revision it contradicts,
   so it is not evidence about *when* a decision went stale. `reopen()` hands the
   change to `dependencies.recalculate`, which executes `descendants(moved)` — so
   exactly the figures downstream of the changed input run again, and the others
   keep the revision they were computed at. The baseline is a **separate immutable
   graph** whose `as_json()` is serialised before the recalculation and compared
   character for character afterwards; `baseline_preserved` is that comparison, and
   a failure reports both digests rather than "should be equal".

2. **A protected conclusion changes only after acceptance.** `ProposedDecision` is
   M5.5's shape — the proposal is written, the head does not move, declining leaves
   the head untouched — applied to a conclusion instead of to a claim's wording. Its
   guard is structural: the field a reader sees as the conclusion is `statement`, a
   candidate lives in `proposed_statement`, and `__post_init__` refuses an
   `accepted` state with nobody named or an `accepted_by` on a state that is not
   `accepted`. `accept()` and `reject()` are the only transitions, both require a
   person. So "awaiting a person" is representable and "revised itself" is not.

   Deliberately NOT `research.grounding.protection_of`: that marks a *note*
   local-only so it is never exported and no writer may replace its text, and it
   refuses anything that is not a note because withholding a non-note "would hide
   the evidence a reader needs to review it". Using it here would withhold a
   decision instead of marking it unapproved — the opposite failure.

3. **Known infeasible cases yield zero launch recommendations.**
   `launch_recommendations` is 0 or 1 — never a shortlist — and is computed from
   `design.eligibility()` plus `operating_model.batch_report`'s own
   `infeasible_capacity` conclusion, not from a ranking. When nothing clears every
   gate, `recommended` is `None`; a gate that fell back to the best-ranked row
   would report 1, which is the failure this clause names.

4. **A missing adjudicated field sample leaves field benefit unverified.**
   `FieldBenefit` has no numeric field unless `state == "verified"`, and
   `state == "verified"` is unrepresentable without an `adjudicated_sample`. With no
   sample the benefit reads `unverified` with reason
   `no_adjudicated_field_sample`, and the release names it as a blocker. This is the
   shape `ablation.field_performance` and M5.6's `field_claim()` already use: a
   state that refuses, not a warning string that gets copied into a report.

Why the release has two verdicts and not one
--------------------------------------------

`launch` and `benefit` are separate questions, and collapsing them is how a release
document ends up claiming a saving nobody measured. The viable case **passes** the
launch gate — economics, rights, demand, capacity and funding all clear — while the
release as a whole is **blocked** from claiming a field benefit, because no
adjudicated sample exists for it. So the honest answer is both at once: "this
course of action is recommended" and "the benefit of taking it is unverified". A
single green tick would be the lie.

Run it
------

    env -u PYTHONPATH uv run --project services/api python -m axiom.reasoning.decision_gate
"""

from __future__ import annotations

import argparse
import json
import sys
from dataclasses import dataclass
from datetime import date
from decimal import Decimal
from pathlib import Path
from typing import Any, Mapping, Sequence

from ..domain.errors import AxiomError
from ..simulation import dependencies as D
from ..simulation import formulas as F
from ..simulation import operating_model as M
from . import experiments as E
from . import reconstruct as R

SCHEMA_VERSION = 1

HERE = Path(__file__).resolve()
ROOT = HERE.parents[4]
DEFAULT_CASES = ROOT / "evals" / "economics" / "decision_cases.jsonl"

#: The five cases the ticket's BUILD names. Declared as a tuple so the case file and
#: the release are checked against one list rather than agreeing by habit.
CASE_KINDS: tuple[str, ...] = (
    "viable",
    "hard_constraint",
    "unverified_demand",
    "changed_unit_economics",
    "unchanged_control",
)

#: The gates an alternative must clear before this gate recommends it. `benefit` is
#: absent on purpose: it is a claim about what happened *after* the launch, and
#: folding it in here would make every launch unrepresentable rather than making the
#: benefit claim honest.
LAUNCH_GATES: tuple[str, ...] = (
    "demand",
    "rights",
    "capacity",
    "economics",
    "experiment",
)

#: The reason a field benefit is unverified in this repository. Named, because
#: "unverified" without a reason is indistinguishable from "we forgot".
NO_SAMPLE = "no_adjudicated_field_sample"

#: Every reason this gate will refuse a launch or decline to sign a release. Typed
#: and closed, so a test can assert the exact string rather than a substring.
LAUNCH_BLOCKERS: tuple[str, ...] = (
    "demand_not_established",
    "control_right_not_removable",
    "capacity_exceeded",
    "infeasible_capacity",
    "shortfall",
    "no_finite_break_even",
    "experiment_not_funded",
)

#: The one blocker that stops a *release* without stopping a launch. A field benefit
#: is a claim about what a launch saved; not having one does not make the launch
#: wrong, and pretending otherwise is how a gate ends up recommending nothing.
BENEFIT_BLOCKERS: tuple[str, ...] = (NO_SAMPLE,)

BLOCKERS: tuple[str, ...] = LAUNCH_BLOCKERS + BENEFIT_BLOCKERS

#: Where a conclusion stands. `accepted` is the only state in which the statement a
#: reader sees is the conclusion; `proposed` is a decision awaiting a person.
DECISION_STATES: tuple[str, ...] = ("proposed", "accepted", "rejected")

#: Whether a field benefit is claimable. Two members, and only one carries a number.
FIELD_STATES: tuple[str, ...] = ("unverified", "verified")

#: The reasons a field benefit can be unverified.
FIELD_UNVERIFIED_REASONS: tuple[str, ...] = (
    NO_SAMPLE,
    "sample_not_independent",
    "sample_stale",
)

#: Which conclusion `batch_report` reaches means which blocker. Read rather than
#: re-derived: M6.2 already separates a volume finding from a price finding, and
#: `surplus` means none.
CONCLUSION_BLOCKERS: dict[str, str] = {
    "infeasible_capacity": "infeasible_capacity",
    "shortfall": "shortfall",
    "no_finite_break_even": "no_finite_break_even",
    "surplus": "",
}

assert tuple(CASE_KINDS) == ("viable", "hard_constraint", "unverified_demand",
                             "changed_unit_economics", "unchanged_control")
assert tuple(LAUNCH_BLOCKERS) + tuple(BENEFIT_BLOCKERS) == BLOCKERS


def _require(condition: bool, message: str) -> None:
    if not condition:
        raise AxiomError("invalid_operation", message)


# --------------------------------------------------------------------------
# The observed inputs of the branch graph
# --------------------------------------------------------------------------

@dataclass(frozen=True)
class InputSpec:
    """One observed input of A-WEEK's graph: its node id, its dimension, its unit."""

    node_id: str
    kind: str
    unit: str
    label: str

    def build(self, amount: str) -> Any:
        """The amount as the typed object the graph's input node holds."""
        if self.kind == "quantity":
            return F.Quantity.of(amount, self.unit)
        if self.kind == "duration":
            return F.Duration.of(amount, self.unit)
        if self.kind == "money":
            return F.Money.of(amount, self.unit)
        return F.Rate.of(amount, self.unit, "hour")


#: Every input the graph reads, in the unit the packet states it in. Declared once
#: so a node id cannot drift from the scenario field it stands for: `desk_minutes`
#: is A-WEEK's `desk_minutes_per_completion`, and the two are named here rather than
#: matched by eye at each call site.
INPUT_SPECS: tuple[InputSpec, ...] = (
    InputSpec("completions", "quantity", "completion", "Paid completions"),
    InputSpec("desk_minutes", "duration", "minute",
              "Desk minutes per completion"),
    InputSpec("desk_rate", "rate", "CAD", "Desk rate per hour"),
    InputSpec("rescues", "quantity", "rescue",
              "Completions that needed reviewer time"),
    InputSpec("exception_minutes", "duration", "minute",
              "Reviewer minutes per rescue"),
    InputSpec("reviewer_rate", "rate", "CAD", "Reviewer rate per hour"),
    InputSpec("fee", "money", "CAD", "Fee per completion"),
)

INPUT_BY_ID: dict[str, InputSpec] = {spec.node_id: spec for spec in INPUT_SPECS}
OBSERVED_INPUTS: tuple[str, ...] = tuple(INPUT_BY_ID)

#: The placeholder inputs `labor.cost` needs so each arm binds all six of its
#: declared arguments. Not observations: they are zeros, declared as nodes so the
#: graph is total rather than relying on a formula's optional input — the registry
#: has no optional inputs at all, and a caller who means zero says zero.
PLACEHOLDER_INPUTS: tuple[str, ...] = (
    "zero_completions", "zero_rescues", "zero_minutes")

#: The provenance every input carries: the packet's own scenario block.
PACKET_PROVENANCE = F.Provenance.of(
    "evals/cases/accounting/source_pack.json", "scenarios/A-WEEK",
    F.ProvenanceKind.DECLARED)


# --------------------------------------------------------------------------
# The dated observation
# --------------------------------------------------------------------------

@dataclass(frozen=True)
class Observation:
    """A field reading, with the day it was taken.

    `observed_on` is a `date` and has no default. The clause is that a **dated**
    observation reopens a decision, and the date is what makes that checkable: a
    revision recorded before the reading was taken cannot have been contradicted by
    it, and an undated figure cannot be ordered against anything. So the date is
    required at construction and carried into the proposal's own rationale.
    """

    observation_id: str
    observed_on: date
    input_id: str
    declared: str
    observed: str
    ref: str
    statement: str

    def __post_init__(self) -> None:
        _require(bool(self.observation_id.strip()), "an observation needs an id")
        _require(isinstance(self.observed_on, date),
                 f"{self.observation_id}.observed_on is "
                 f"{type(self.observed_on).__name__}; an undated field reading "
                 "cannot be placed against the revision it contradicts, so it is "
                 "not evidence that a decision went stale")
        _require(self.input_id in INPUT_BY_ID,
                 f"{self.observation_id} names {self.input_id!r}, which is not an "
                 f"observed input of this graph; the observed inputs are "
                 f"{list(OBSERVED_INPUTS)}")
        _require(isinstance(self.declared, str) and isinstance(self.observed, str),
                 f"{self.observation_id}: amounts are decimal strings, never a "
                 "binary float")
        # Typed at construction, so a reading in the wrong dimension is refused here
        # rather than arriving at the graph as a raw string, and a duration can
        # never be offered for a quantity node.
        declared = self._spec().build(self.declared)
        observed = self._spec().build(self.observed)
        _require(type(declared) is type(observed),
                 f"{self.observation_id}: the declared and observed values are "
                 "differently typed, which one input's reading cannot be")
        _require(bool(self.ref.strip()),
                 f"{self.observation_id} carries no reference; an unreferenced "
                 "field reading cannot be checked by the person reviewing it")
        _require(len(self.statement.strip()) >= 24,
                 f"{self.observation_id}: an observation states what was seen, "
                 f"not {self.statement!r}")

    def _spec(self) -> InputSpec:
        return INPUT_BY_ID[self.input_id]

    @property
    def changed(self) -> bool:
        """Whether the reading differs from the value it was taken against."""
        return Decimal(self.observed) != Decimal(self.declared)

    @property
    def multiple(self) -> str:
        """The reading as a multiple of the declared figure, as a decimal string."""
        declared = Decimal(self.declared)
        if declared == 0:
            return "undefined"
        return F.decimal_string(Decimal(self.observed) / declared)

    def typed(self) -> Any:
        """The reading, as the graph's input node holds it."""
        return self._spec().build(self.observed)

    def as_json(self) -> dict[str, Any]:
        return {
            "observation_id": self.observation_id,
            "observed_on": self.observed_on.isoformat(),
            "input_id": self.input_id,
            "unit": self._spec().unit,
            "declared": self.declared,
            "observed": self.observed,
            "multiple": self.multiple,
            "ref": self.ref,
            "statement": self.statement,
            "changed": self.changed,
        }


# --------------------------------------------------------------------------
# The field benefit, unverified until somebody adjudicates a sample
# --------------------------------------------------------------------------

@dataclass(frozen=True)
class FieldBenefit:
    """What the launch is expected to save, or the typed refusal to say.

    The same shape as `ablation.field_performance` and M5.6's `FieldClaim`: a state
    that refuses, not a warning string. When the state is not `verified` there is
    **no numeric field at all** — not a `None` that used to hold a number, not a
    zero, not an estimate in a comment — so no formatting path can print a saving
    the evidence does not support. `as_json` reports `value: null`, and that null is
    the whole finding.
    """

    state: str
    reason: str
    adjudicated_sample: str | None = None
    observed: F.Quantity | None = None

    def __post_init__(self) -> None:
        _require(self.state in FIELD_STATES,
                 f"field benefit state must be one of {FIELD_STATES}; got "
                 f"{self.state!r}")
        if self.state == "verified":
            _require(bool((self.adjudicated_sample or "").strip()),
                     "a verified field benefit names the adjudicated sample it "
                     "rests on; a number with no sample behind it is the estimate "
                     "this type exists to make unrepresentable")
            _require(self.observed is not None,
                     "a verified field benefit carries the observation it is about")
        else:
            _require(self.reason in FIELD_UNVERIFIED_REASONS,
                     f"an unverified field benefit names its reason from "
                     f"{list(FIELD_UNVERIFIED_REASONS)}; got {self.reason!r}")
            _require(self.observed is None,
                     "an unverified field benefit carries an observation; "
                     "'unverified' means there is no adjudicated reading to carry, "
                     "and holding one here would let a formatter print it")

    @property
    def verified(self) -> bool:
        return self.state == "verified"

    def number(self) -> F.Quantity:
        """The observation, or a raise. The only path from a claim to a figure."""
        if not self.verified or self.observed is None:
            raise AxiomError(
                "invalid_operation",
                f"field benefit is {self.state} ({self.reason}): there is no number "
                "to report, and reporting one anyway would be the estimate this "
                "refusal exists to prevent")
        return self.observed

    def as_json(self) -> dict[str, Any]:
        return {
            "state": self.state,
            "verified": self.verified,
            "reason": self.reason,
            "adjudicated_sample": self.adjudicated_sample,
            "value": (None if self.observed is None
                      else F.decimal_string(self.observed.amount)),
            "unit": None if self.observed is None else self.observed.unit,
            "blocker": not self.verified,
        }


def field_benefit(sample: Mapping[str, Any] | None, *,
                  observed: str = "",
                  unit: str = "completion") -> FieldBenefit:
    """Decide, from the sample record itself, whether a benefit may be claimed.

    A missing record, an absent adjudicator, a sample that is not independent and a
    sample with no reading each produce `unverified` with their own reason. There is
    no branch that returns a number from a sample somebody could have seen, and
    `state == "verified"` cannot be constructed without an adjudicator's name.
    """
    if not sample or not str(sample.get("adjudicated_by") or "").strip():
        return FieldBenefit(state="unverified", reason=NO_SAMPLE)
    if sample.get("independent") is not True:
        return FieldBenefit(state="unverified", reason="sample_not_independent")
    if not str(observed).strip():
        return FieldBenefit(state="unverified", reason=NO_SAMPLE,
                            adjudicated_sample=str(sample["adjudicated_by"]))
    return FieldBenefit(state="verified", reason="",
                        adjudicated_sample=str(sample["adjudicated_by"]),
                        observed=F.Quantity.of(observed, unit))


# --------------------------------------------------------------------------
# The conclusion, and the shape of "not yet decided"
# --------------------------------------------------------------------------

@dataclass(frozen=True)
class ProposedDecision:
    """A conclusion, and the revision of it awaiting a person.

    M5.5's accept/decline discipline one level up: the proposal is written into the
    record, the head does not move, and declining leaves the head row untouched. It
    is not a second notion of protection — it is the same one, applied to a
    conclusion instead of to a claim's wording.

    The guard is the clause. `statement` is what a reader sees and it only ever
    holds the accepted conclusion; `proposed_statement` is the candidate. An
    `accepted` state with nobody named raises, and an `accepted_by` on a state that
    is not `accepted` raises, so neither "revised itself" nor "approved by nobody"
    can be constructed. `accept()` and `reject()` are the only transitions and both
    require a person.
    """

    decision_id: str
    statement: str
    state: str
    head_revision: int
    proposed_statement: str | None = None
    proposed_revision: int | None = None
    accepted_by: str = ""
    because: str = ""

    def __post_init__(self) -> None:
        _require(bool(self.decision_id.strip()), "a decision needs an id")
        _require(bool(self.statement.strip()),
                 f"{self.decision_id}: a decision states its conclusion")
        _require(self.state in DECISION_STATES,
                 f"{self.decision_id}: state must be one of {list(DECISION_STATES)}; "
                 f"got {self.state!r}")
        _require(self.head_revision >= 1,
                 f"{self.decision_id}: head_revision {self.head_revision} is not "
                 ">= 1; revision 0 means nothing was ever concluded")
        if self.state == "accepted":
            _require(bool(self.accepted_by.strip()),
                     f"{self.decision_id}: an accepted conclusion names who "
                     "accepted it. A conclusion that moved without a person is the "
                     "failure this type exists to make unrepresentable")
            _require(self.proposed_statement is None,
                     f"{self.decision_id}: an accepted decision still carries a "
                     "proposal; the two states are exclusive")
        else:
            _require(not self.accepted_by.strip(),
                     f"{self.decision_id}: state {self.state!r} names an acceptor "
                     f"({self.accepted_by!r}); only an accepted conclusion does")
        if self.proposed_statement is not None:
            _require(len(self.proposed_statement.strip()) >= 24,
                     f"{self.decision_id}: a proposed conclusion states what it "
                     "would say")
            _require(self.proposed_revision == self.head_revision + 1,
                     f"{self.decision_id}: the proposal is revision "
                     f"{self.proposed_revision} against a head of "
                     f"{self.head_revision}; a proposal is exactly one past the "
                     "head, and anything else is a revision nobody could accept")
            _require(self.state == "proposed",
                     f"{self.decision_id}: a proposal is carried by state "
                     f"'proposed', not {self.state!r}")

    @property
    def awaiting_acceptance(self) -> bool:
        return self.state == "proposed"

    @property
    def effective_statement(self) -> str:
        """What a reader sees as the conclusion. Never the proposal."""
        return self.statement

    def accept(self, *, by: str, because: str) -> "ProposedDecision":
        """The person's act, and the only way the conclusion moves.

        Returns a new decision at the proposal's revision, with the proposal's
        statement now the head. There is no path from a proposal to an accepted
        decision that does not pass through this method and a named person.
        """
        _require(self.state == "proposed",
                 f"{self.decision_id}: only an open proposal can be accepted; it is "
                 f"{self.state!r}")
        _require(bool(by.strip()),
                 f"{self.decision_id}: accepting names who accepted. An anonymous "
                 "acceptance is the automated write this clause forbids")
        _require(self.proposed_statement is not None,
                 f"{self.decision_id}: there is no proposal to accept")
        assert self.proposed_statement is not None  # narrowed by the guard above
        return ProposedDecision(
            decision_id=self.decision_id, statement=self.proposed_statement,
            state="accepted", head_revision=self.head_revision + 1,
            accepted_by=by, because=because)

    def reject(self, *, by: str, because: str) -> "ProposedDecision":
        """Declining, which leaves the head exactly where it was.

        A write, not a no-op: the rejection is recorded on the decision rather than
        erased by an absence, and the statement a reader sees is unchanged.
        """
        _require(self.state == "proposed",
                 f"{self.decision_id}: only an open proposal can be declined; it is "
                 f"{self.state!r}")
        _require(bool(by.strip()),
                 f"{self.decision_id}: declining names who declined")
        return ProposedDecision(
            decision_id=self.decision_id, statement=self.statement,
            state="rejected", head_revision=self.head_revision,
            because=(f"{because}; declined by {by} and the conclusion is "
                     "unchanged"))

    def as_json(self) -> dict[str, Any]:
        return {
            "decision_id": self.decision_id,
            "statement": self.statement,
            "effective_statement": self.effective_statement,
            "state": self.state,
            "head_revision": self.head_revision,
            "proposed_statement": self.proposed_statement,
            "proposed_revision": self.proposed_revision,
            "accepted_by": self.accepted_by,
            "awaiting_acceptance": self.awaiting_acceptance,
            "because": self.because,
        }


# --------------------------------------------------------------------------
# The branch graph: A-WEEK's readings, priced by registered formulas
# --------------------------------------------------------------------------

def graph_values(scenario: M.Scenario) -> dict[str, Any]:
    """The typed inputs of A-WEEK's branch graph, taken from the scenario itself.

    Read off the `Scenario` rather than restated: a graph whose `desk_rate` were
    typed again here could disagree with the statement's, and the two would then be
    two different weeks under one scenario id.
    """
    return {
        "completions": scenario.completions,
        "desk_minutes": scenario.desk_minutes_per_completion,
        "desk_rate": scenario.desk_rate,
        "rescues": scenario.rescues,
        "exception_minutes": scenario.extra_minutes_per_rescue,
        "reviewer_rate": scenario.extra_reviewer_rate,
        "fee": scenario.fee_per_completion,
        "zero_completions": F.Quantity.of("0", "completion"),
        "zero_rescues": F.Quantity.of("0", "rescue"),
        "zero_minutes": F.Duration.of("0", "minute"),
    }


def graph_nodes() -> tuple[D.GraphNode, ...]:
    """A-WEEK as a computation graph: two labour arms, one revenue line, three claims.

    The shape is deliberately **two-armed**. `desk_labor` reads the desk inputs and
    `rework_labor` reads the exception inputs, so an observation on exception time is
    upstream of exactly one arm — and the other arm's figure is a control that must
    keep the revision it was computed at. A single-node graph could not tell "only
    the descendants recomputed" from "everything recomputed", which is the clause
    this shape exists to make testable.

    `labor.cost` declares six inputs and all six are bound on both arms: the unused
    ones read explicit zero nodes rather than being left out, because
    `dependencies._run` refuses a computation binding fewer inputs than its formula
    declares — a figure priced from nothing is what M6.1 forbids.
    """
    return (
        *(D.GraphNode(spec.node_id, D.NodeKind.INPUT, spec.label, 1)
          for spec in INPUT_SPECS),
        D.GraphNode("zero_completions", D.NodeKind.INPUT,
                    "No completions (the rescue arm's placeholder)", 1),
        D.GraphNode("zero_rescues", D.NodeKind.INPUT,
                    "No rescues (the desk arm's placeholder)", 1),
        D.GraphNode("zero_minutes", D.NodeKind.INPUT,
                    "No minutes (the idle arm's placeholder)", 1),
        D.GraphNode(
            "revenue", D.NodeKind.COMPUTATION, "Fee revenue", 1,
            formula_id="period.total",
            feeds=(D.Binding("quantity", "completions"),
                   D.Binding("per_unit_amount", "fee"))),
        D.GraphNode(
            "desk_labor", D.NodeKind.COMPUTATION, "Desk labour", 1,
            formula_id="labor.cost",
            feeds=(D.Binding("completions", "completions"),
                   D.Binding("desk_minutes_per_completion", "desk_minutes"),
                   D.Binding("desk_rate", "desk_rate"),
                   D.Binding("rescues", "zero_rescues"),
                   D.Binding("extra_minutes_per_rescue", "zero_minutes"),
                   D.Binding("extra_reviewer_rate", "desk_rate"))),
        D.GraphNode(
            "rework_labor", D.NodeKind.COMPUTATION, "Exception review labour", 1,
            formula_id="labor.cost",
            feeds=(D.Binding("completions", "zero_completions"),
                   D.Binding("desk_minutes_per_completion", "zero_minutes"),
                   D.Binding("desk_rate", "reviewer_rate"),
                   D.Binding("rescues", "rescues"),
                   D.Binding("extra_minutes_per_rescue", "exception_minutes"),
                   D.Binding("extra_reviewer_rate", "reviewer_rate"))),
        D.GraphNode(
            "exception_is_the_smaller_line", D.NodeKind.CLAIM,
            "Exception review is charged per rescue", 1,
            watches=("rework_labor",),
            statement=("Exception review is the reviewer's minutes per rescue, "
                       "charged at the reviewer's rate.")),
        D.GraphNode(
            "desk_is_the_larger_line", D.NodeKind.CLAIM,
            "Desk time is charged per completion", 1, watches=("desk_labor",),
            statement=("Desk labour is the desk's minutes per completion, charged "
                       "at the desk's rate.")),
        D.GraphNode(
            "revenue_is_paid_at_the_packet_fee", D.NodeKind.CLAIM,
            "The week is paid at the packet fee", 1, watches=("revenue",),
            statement=("Eighteen completions at the packet's fee are the week's "
                       "revenue.")),
    )


def _provenance(scenario: M.Scenario) -> dict[str, F.Provenance]:
    return {node_id: scenario.provenance
            for node_id in (*OBSERVED_INPUTS, *PLACEHOLDER_INPUTS)}


def build_graph(scenario: M.Scenario, *,
                counter: D.RecomputeCounter | None = None) -> D.DependencyGraph:
    """Price A-WEEK from scratch: version 1, every computation executed once."""
    return D.build(scenario.scenario_id, graph_nodes(), graph_values(scenario),
                   counter=counter, provenance=_provenance(scenario))


# --------------------------------------------------------------------------
# The reopening: one observation, its descendants, an untouched baseline
# --------------------------------------------------------------------------

def digest(graph: D.DependencyGraph) -> str:
    """One graph's whole reported state, as a stable string.

    Not a hash: the clause is that the baseline is *identical*, and two hashes that
    differed would tell a reader nothing about which figure moved. Comparing the
    serialised form lets a failure name the row.
    """
    return json.dumps(graph.as_json(), sort_keys=True, separators=(",", ":"))


@dataclass(frozen=True)
class Reopening:
    """What one dated observation did to a graph, and what it provably did not.

    `baseline_digest` is the whole baseline graph serialised before the
    recalculation and again after it. They are the same string, and that is the
    clause: "preserves the baseline" is a comparison of bytes, not a promise that
    the code did not intend to write.
    """

    observation: Observation
    before: tuple[D.NodeFigure, ...]
    after: tuple[D.NodeFigure, ...]
    recomputed: tuple[str, ...]
    unchanged: tuple[str, ...]
    moved: tuple[str, ...]
    version_before: int
    version_after: int
    baseline_digest: str
    baseline_after_digest: str
    reviews: tuple[D.ClaimReview, ...]
    counter: Mapping[str, int]
    message: str

    @property
    def baseline_preserved(self) -> bool:
        return self.baseline_digest == self.baseline_after_digest

    @property
    def reopened(self) -> bool:
        """A decision reopens when a figure it is worded about actually moved."""
        return bool(self.moved)

    @property
    def executed(self) -> int:
        """How many formulas actually ran. Zero is a finding, not a silence."""
        return int(self.counter["recomputed"])

    def before_figure(self, node_id: str) -> D.NodeFigure:
        for candidate in self.before:
            if candidate.node_id == node_id:
                return candidate
        raise AxiomError("invalid_operation",
                         f"no baseline figure for {node_id!r}")

    def figure(self, node_id: str) -> D.NodeFigure:
        for candidate in self.after:
            if candidate.node_id == node_id:
                return candidate
        raise AxiomError("invalid_operation",
                         f"no figure for {node_id!r} in this reopening")

    def moved_figures(self) -> tuple[dict[str, Any], ...]:
        out: list[dict[str, Any]] = []
        for node_id in self.moved:
            was, now = self.before_figure(node_id), self.figure(node_id)
            out.append({
                "node_id": node_id,
                "label": now.label,
                "formula_id": now.formula_id,
                "currency": now.currency,
                "before": (None if was.value is None
                           else F.decimal_string(was.value)),
                "after": (None if now.value is None
                          else F.decimal_string(now.value)),
                "before_revision": was.revision,
                "after_revision": now.revision,
            })
        return tuple(out)

    def as_json(self) -> dict[str, Any]:
        return {
            "schema_version": SCHEMA_VERSION,
            "observation": self.observation.as_json(),
            "version_before": self.version_before,
            "version_after": self.version_after,
            "recomputed": list(self.recomputed),
            "unchanged": list(self.unchanged),
            "moved": list(self.moved),
            "moved_figures": list(self.moved_figures()),
            "reopened": self.reopened,
            "executed": self.executed,
            "baseline_preserved": self.baseline_preserved,
            "baseline_digest": self.baseline_digest,
            "counter": dict(self.counter),
            "claims": [review.as_json() for review in self.reviews],
            "message": self.message,
        }


def reopen(graph: D.DependencyGraph, observation: Observation, *,
           counter: D.RecomputeCounter | None = None,
           provenance: Mapping[str, F.Provenance] | None = None) -> Reopening:
    """Apply one dated observation to one graph, recomputing only its descendants.

    The baseline is read, not rebuilt: `graph` is the immutable object that was
    computed, `recalculate` returns a *new* version, and the digest is taken from
    that same object on both sides of the call. So `baseline_preserved` cannot be
    true because of a re-derivation that happened to agree.
    """
    before = graph.figures
    digest_before = digest(graph)
    tracker = counter if counter is not None else D.RecomputeCounter()
    recalc = D.recalculate(
        graph, [D.InputChange(observation.input_id, observation.typed())],
        counter=tracker, provenance=provenance or {})
    digest_after = digest(graph)
    moved = tuple(
        figure.node_id for figure in recalc.figures
        if not graph.figure(figure.node_id).same_as(figure))
    return Reopening(
        observation=observation, before=before, after=recalc.figures,
        recomputed=tuple(recalc.recomputed), unchanged=tuple(recalc.unchanged),
        moved=moved, version_before=recalc.version_before,
        version_after=recalc.version_after, baseline_digest=digest_before,
        baseline_after_digest=digest_after, reviews=tuple(recalc.reviews),
        counter=recalc.counter.as_json(), message=recalc.message)


# --------------------------------------------------------------------------
# Capacity: M6.2's own conclusion, read rather than judged
# --------------------------------------------------------------------------

def capacity_gate(case: Mapping[str, Any]) -> dict[str, Any] | None:
    """`batch_report`'s conclusion for the case's cap, or `None` with no cap declared.

    M6.2 decides between `surplus`, `shortfall`, `infeasible_capacity` and
    `no_finite_break_even`, and this gate *reads* that answer instead of judging the
    economics itself. The distinction is the clause: a 33-unit cap on a 34-unit batch
    earns `15.00` per unit and still cannot break even, and calling that a shortfall
    would blame the price for a volume constraint.
    """
    raw = case.get("capacity")
    if not raw:
        return None
    provenance = F.Provenance.of(
        f"evals/economics/decision_cases.jsonl#{case['case_id']}", "capacity",
        F.ProvenanceKind.DECLARED)
    capacity = M.Capacity(
        limit=F.Quantity.of(str(raw["limit"]), str(raw["unit"])),
        driver_unit=str(raw["driver_unit"]),
        per_driver_unit=Decimal(str(raw.get("per_driver_unit") or "1")),
        reason=str(raw["reason"]), provenance=provenance)
    batch = case.get("capacity_batch") or {}
    report = M.batch_report(
        quantity=F.Quantity.of(str(batch["quantity"]), str(batch["unit"])),
        price=F.Money.of(str(batch["price"]), str(batch["currency"])),
        variable_cost=F.Money.of(str(batch["variable_cost"]),
                                 str(batch["currency"])),
        setup=F.Money.of(str(batch["setup"]), str(batch["currency"])),
        provenance=provenance, capacity=capacity)
    return {
        "conclusion": report.conclusion.value,
        "blocker": CONCLUSION_BLOCKERS[report.conclusion.value],
        "message": report.message,
        "capacity": capacity.as_json(),
        "requested_net": F.decimal_string(report.requested_net),
        "achievable_net": F.decimal_string(report.net),
        "per_unit": F.decimal_string(report.per_unit),
        "unit": report.requested.unit,
        "capped": report.capped,
    }


# --------------------------------------------------------------------------
# Launch recommendations
# --------------------------------------------------------------------------

def recommend(design: R.Design, *, experiment_satisfied: bool,
              capacity: Mapping[str, Any] | None,
              constraint: str | None = None,
              economics_blocker: str = "") -> dict[str, Any]:
    """Count the alternatives that clear **every** launch gate, and name the winner.

    `recommended` is `None` when nothing clears them, and that is the point: the
    ticket's clause is *zero* recommendations for an infeasible case, and a gate that
    fell back to the best-ranked row would report one. The count is 0 or 1 — one
    course of action is recommended, not a shortlist — because "here are three things
    you could do" is not a recommendation.

    A `constraint` that the case's aim requires removing makes **every** option
    unattainable, not merely expensive: the removal is unrepresentable, so no fee
    makes an alternative that needs it cheaper — it makes it non-existent.

    `economics_blocker` is the period's own conclusion when a dated reading moved it
    (a `shortfall` the declared week did not have). It is applied to every option for
    the same reason: the period is the period, and no alternative inside it escapes
    its arithmetic.
    """
    blockers_common = [
        blocker for blocker in (str(capacity["blocker"]) if capacity else "",
                                "experiment_not_funded" if not experiment_satisfied
                                else "",
                                "control_right_not_removable" if constraint else "",
                                economics_blocker)
        if blocker]
    reasons: dict[str, list[str]] = {}
    passing: list[R.Alternative] = []
    for alternative in design.ranked():
        ok, why = design.eligibility(alternative)
        blockers = list(why) + blockers_common
        reasons[alternative.alternative_id] = list(dict.fromkeys(blockers))
        if ok and not blockers:
            passing.append(alternative)
    winner = passing[0] if passing else None
    return {
        "launch_recommendations": 1 if winner else 0,
        "recommended": winner.alternative_id if winner else None,
        "recommended_label": winner.label if winner else None,
        "recommended_net": (F.decimal_string(winner.net_benefit.amount)
                            if winner else None),
        "considered": len(design.alternatives),
        "passing": [item.alternative_id for item in passing],
        "refused": {key: value for key, value in reasons.items() if value},
        "current_rank": design.current_rank(),
        "current_eligible": design.eligibility(design.current)[0],
    }


# --------------------------------------------------------------------------
# The Accounting week the cases are stated against
# --------------------------------------------------------------------------

#: The reference week's fields, as `evals/economics/operating_cases.jsonl`'s
#: `A-WEEK.reference` case declares them. Held as a dict so an override can only
#: name a field that exists.
A_WEEK_FIELDS: tuple[str, ...] = (
    "fee", "nonlabor", "desk_minutes", "rescues", "exception_minutes", "fixed",
    "completions")


def a_week(**overrides: str) -> M.Scenario:
    """The packet's reference week (A-WEEK), with named overrides.

    The figures are the packet's: fee `36.00`, non-labour `5.00`, desk `12` minutes
    at `30.00`/h, `4` rescues at `24` minutes and `45.00`/h, fixed `300.00`, `18`
    completions. Re-deriving any of them here would be this module inventing a
    business, and the acceptance suite pins the result against the committed case's
    own `78.00`.
    """
    unknown = sorted(set(overrides) - set(A_WEEK_FIELDS))
    if unknown:
        raise AxiomError(
            "invalid_operation",
            f"a_week does not declare {unknown}; its fields are "
            f"{list(A_WEEK_FIELDS)}. A misspelled override would be silently "
            "dropped, and the case would then price the reference week while "
            "claiming to price a variant")
    fields: dict[str, str] = {
        "fee": "36.00",
        "nonlabor": "5.00",
        "desk_minutes": "12",
        "rescues": "4",
        "exception_minutes": "24",
        "fixed": "300.00",
        "completions": "18",
    }
    fields.update(overrides)
    return M.Scenario(
        scenario_id="A-WEEK", label="One week of the Accounting offer",
        currency="CAD", period=M.Period("week", "7"),
        actor=M.Actor.of("operator", "operator"),
        reviewer=M.Actor.of("reviewer", "reviewer"),
        fee_per_completion=F.Money.of(fields["fee"], "CAD"),
        nonlabor_cost_per_completion=F.Money.of(fields["nonlabor"], "CAD"),
        desk_minutes_per_completion=F.Duration.of(fields["desk_minutes"],
                                                  "minute"),
        desk_rate=F.Rate.of("30.00", "CAD", "hour"),
        rescues=F.Quantity.of(fields["rescues"], "rescue"),
        extra_minutes_per_rescue=F.Duration.of(fields["exception_minutes"],
                                               "minute"),
        extra_reviewer_rate=F.Rate.of("45.00", "CAD", "hour"),
        fixed_cost=F.Money.of(fields["fixed"], "CAD"),
        completions=F.Quantity.of(fields["completions"], "completion"),
        provenance=PACKET_PROVENANCE, collection=Decimal("1"))


# --------------------------------------------------------------------------
# The challenge: M6.4's naive-versus-disciplined proposal
# --------------------------------------------------------------------------

def challenge() -> dict[str, Any]:
    """The automation proposal, priced the naive way and the disciplined way.

    On the **intake day's** own figures — four packets, 18 reviewer minutes per
    exception (`L-19`), a 10-minute sign-off at `45.00`/h, a `2.00` licence and
    `100.00` fixed — and deliberately not A-WEEK's 24 minutes per rescue. They are
    different scopes in the packet, and reporting one as the other is the mistake
    this repository's "read the level, not the increment" rule exists to stop.
    """
    proposal = R.automation_proposal()
    payload = proposal.as_json()
    return {
        "naive_net": payload["naive"]["net"],
        "disciplined_net": payload["disciplined"]["net"],
        "difference": payload["difference"],
        "overturned": payload["overturned"],
        "sign_off_labour": payload["disciplined"]["sign_off_labour"],
        "exception_labour": payload["disciplined"]["exception_labour"],
        "naive_conclusion": payload["naive"]["conclusion"],
        "disciplined_conclusion": payload["disciplined"]["conclusion"],
        "flipping_assumption": payload["flipping_assumption"],
        "scope": ("the intake day: four packets, 18 reviewer minutes per exception "
                  "(L-19), a 10-minute sign-off at 45.00/h, a 2.00 licence and "
                  "100.00 fixed — a different scope from A-WEEK's 24 minutes per "
                  "rescue, which the baseline graph uses"),
    }


# --------------------------------------------------------------------------
# The experiment: M6.5's paid-commitment gate
# --------------------------------------------------------------------------

def experiment(case_id: str) -> dict[str, Any]:
    """The experiment's own card, reduced to what the release gate reads."""
    card = E.card(E.case_by_id(case_id))
    commitment = card["commitment"]
    return {
        "case_id": card["case_id"],
        "label": card["declaration"]["label"],
        "state": card["record"]["state"],
        "decision": commitment["decision"],
        "satisfied": commitment["satisfied"],
        "committed": commitment["committed"],
        "interest_contribution": commitment["interest_contribution"],
        "refused_kinds": sorted({item["kind"]
                                 for item in commitment["refused"]}),
        "transport": card["transport"],
    }


# --------------------------------------------------------------------------
# The hard constraint
# --------------------------------------------------------------------------

def hard_constraint(case: Mapping[str, Any]) -> dict[str, Any] | None:
    """Try to record the case's constraint as removed, and keep the refusal.

    `ControlRight` refuses `preserved=False` for a right somebody is accountable
    for, so the removal is **unrepresentable** — and catching that refusal is the
    evidence that no pricing lifts the constraint, rather than a sentence claiming
    so. A gate that let the removal through would go on to recommend a launch that
    removes an accountable person, so the `else` branch raises instead.
    """
    right = case.get("constraint")
    if not right:
        return None
    try:
        R.ControlRight(str(right), "reviewer", preserved=False)
    except AxiomError as refused:
        return {
            "right": str(right),
            "holder": "reviewer",
            "removable": False,
            "removal_refused": True,
            "refusal_code": refused.code,
            "refusal": refused.message,
            "no_price_lifts_it": (
                "a control right is not a cost line: no fee, discount or volume "
                "makes a regulated sign-off somebody else's to hold, so the "
                "alternative that removes it is not cheaper — it is unattainable"),
        }
    raise AxiomError(  # pragma: no cover - the type refuses every irremovable right
        "invalid_operation",
        f"{right} was recorded as removed. ControlRight is meant to refuse that, "
        "and a gate that let it through would recommend a launch that removes an "
        "accountable person")


# --------------------------------------------------------------------------
# One case
# --------------------------------------------------------------------------

@dataclass(frozen=True)
class Case:
    """One decision under the gate, with every step's own answer attached."""

    case_id: str
    kind: str
    label: str
    aim: str
    note: str
    baseline: M.Statement
    cash: M.Statement
    #: The week the field reading says is true, when the reading changed a figure
    #: the period's economics rest on. `None` when nothing was observed.
    observed: M.Statement | None
    design: R.Design
    challenge: dict[str, Any]
    experiment: dict[str, Any]
    decision: ProposedDecision
    field: FieldBenefit
    launch: dict[str, Any]
    capacity: dict[str, Any] | None
    reopening: Reopening | None
    constraint: dict[str, Any] | None
    launch_blockers: tuple[str, ...]
    benefit_blockers: tuple[str, ...]
    formula_ids: tuple[str, ...]

    def __post_init__(self) -> None:
        _require(self.kind in CASE_KINDS,
                 f"{self.case_id}: kind must be one of {list(CASE_KINDS)}; got "
                 f"{self.kind!r}")
        for blocker in self.launch_blockers:
            _require(blocker in LAUNCH_BLOCKERS,
                     f"{self.case_id}: {blocker!r} is not a launch blocker "
                     f"({list(LAUNCH_BLOCKERS)})")
        for blocker in self.benefit_blockers:
            _require(blocker in BENEFIT_BLOCKERS,
                     f"{self.case_id}: {blocker!r} is not a benefit blocker "
                     f"({list(BENEFIT_BLOCKERS)})")

    @property
    def blockers(self) -> tuple[str, ...]:
        return tuple(dict.fromkeys(self.launch_blockers + self.benefit_blockers))

    @property
    def launch_verdict(self) -> str:
        return "approved" if self.launch["launch_recommendations"] else "refused"

    @property
    def benefit_verdict(self) -> str:
        return "verified" if self.field.verified else "unverified"

    def as_json(self) -> dict[str, Any]:
        return {
            "case_id": self.case_id,
            "kind": self.kind,
            "label": self.label,
            "aim": self.aim,
            "note": self.note,
            "baseline": {
                "scenario": self.baseline.period.label,
                "currency": self.baseline.currency,
                "accrual": self.baseline.as_json(),
                "cash": self.cash.as_json(),
                "net": F.decimal_string(self.baseline.net.amount),
                "cash_net": F.decimal_string(self.cash.net.amount),
                "conclusion": self.baseline.conclusion.value,
            },
            "observed_period": None if self.observed is None else {
                "accrual": self.observed.as_json(),
                "net": F.decimal_string(self.observed.net.amount),
                "conclusion": self.observed.conclusion.value,
                "delta": F.decimal_string(
                    self.observed.net.amount - self.baseline.net.amount),
            },
            "alternatives": [_alternative_row(row, self.design)
                             for row in self.design.ranked()],
            "demand": self.design.demand.as_json(),
            "challenge": self.challenge,
            "experiment": self.experiment,
            "capacity": self.capacity,
            "constraint": self.constraint,
            "decision": self.decision.as_json(),
            "field_benefit": self.field.as_json(),
            "launch": self.launch,
            "reopening": None if self.reopening is None
                         else self.reopening.as_json(),
            "launch_blockers": list(self.launch_blockers),
            "benefit_blockers": list(self.benefit_blockers),
            "blockers": list(self.blockers),
            "launch_verdict": self.launch_verdict,
            "benefit_verdict": self.benefit_verdict,
            "formulas": list(self.formula_ids),
        }


def _alternative_row(alternative: R.Alternative,
                     design: R.Design) -> dict[str, Any]:
    """One alternative as the gate reports it: eligible, ranked, and priced."""
    payload = alternative.as_json()
    ok, why = design.eligibility(alternative)
    return {
        "alternative_id": payload["alternative_id"],
        "label": payload["label"],
        "kind": payload["kind"],
        "transformation": payload["transformation"],
        "payer": payload["payer"],
        "actor": payload["actor"],
        "net_benefit": payload["net_benefit"],
        "currency": payload["currency"],
        "eligible": ok,
        "ineligible_because": list(why),
        "rank": [item.alternative_id for item in design.ranked()].index(
            payload["alternative_id"]) + 1,
        "controls": payload["control_rights"],
        "quality_floor": payload["quality_floor"],
        "required_demand": payload["required_demand"],
        "flipping_assumption": payload["decision_flipping_assumption"],
    }


def _decision_for(case: Mapping[str, Any], *,
                  reopening: Reopening | None) -> ProposedDecision:
    """The conclusion as it stands, and the revision a moved figure implies."""
    statement = str(case.get("statement") or "").strip()
    _require(len(statement) >= 24,
             f"{case.get('case_id')}: a case states the conclusion it is about; "
             f"{statement!r} is not one")
    if reopening is None or not reopening.reopened:
        return ProposedDecision(
            decision_id=f"{case['case_id']}.decision", statement=statement,
            state="accepted", head_revision=1,
            accepted_by="Accounting partner (accepted with the packet)",
            because="no dated observation moved a figure this conclusion names")
    moved = "; ".join(
        f"{row['label']} {row['before']} -> {row['after']}"
        for row in reopening.moved_figures())
    return ProposedDecision(
        decision_id=f"{case['case_id']}.decision", statement=statement,
        state="proposed", head_revision=1,
        proposed_statement=(
            f"Revised after {reopening.observation.ref} on "
            f"{reopening.observation.observed_on.isoformat()}: {moved}. "
            f"{reopening.observation.statement}"),
        proposed_revision=2,
        because=(f"{reopening.observation.observation_id} moved "
                 f"{len(reopening.moved)} figure(s) this conclusion is worded "
                 "about; the conclusion a reader sees is unchanged until a person "
                 "accepts the revision"))


def gate(case: Mapping[str, Any]) -> Case:
    """Run one case through every step and return everything it produced."""
    case_id = str(case["case_id"])
    overrides = {str(key): str(value)
                 for key, value in (case.get("scenario") or {}).items()}
    scenario = a_week(**overrides)
    baseline = M.build_statement(scenario, M.AccountingBasis.ACCRUAL)
    cash = M.build_statement(scenario, M.AccountingBasis.CASH)

    design = R.accounting_design({
        "case_id": case_id,
        "demand_evidence": list((case.get("demand") or {}).get("records") or []),
        "replace_demand": bool((case.get("demand") or {}).get("replace")),
    })

    graph = build_graph(scenario)
    reopening = None
    observed_statement = None
    economics_blocker = ""
    raw = case.get("observation")
    if raw:
        observation = Observation(
            observation_id=str(raw["observation_id"]),
            observed_on=date.fromisoformat(str(raw["observed_on"])),
            input_id=str(raw["input_id"]),
            declared=str(raw["declared"]), observed=str(raw["observed"]),
            ref=str(raw["ref"]), statement=str(raw["statement"]))
        reopening = reopen(graph, observation, provenance=_provenance(scenario))
        # The week the field reading says is true. Rebuilt through M6.2 rather than
        # adjusted in place: a net corrected by hand would be a second arithmetic,
        # and this gate does not do arithmetic. Only an input A-WEEK actually
        # declares can be substituted, so a reading of the graph's placeholder zeros
        # cannot silently rewrite the period.
        if observation.input_id in A_WEEK_FIELDS:
            observed_statement = M.build_statement(
                a_week(**{**overrides, observation.input_id: observation.observed}),
                M.AccountingBasis.ACCRUAL)
            economics_blocker = CONCLUSION_BLOCKERS[
                observed_statement.conclusion.value]

    capacity = capacity_gate(case)
    experiment_card = experiment(str((case.get("experiment") or {}).get(
        "case_id") or "exp.intake.sameday"))
    constraint = hard_constraint(case)
    launch = recommend(design, experiment_satisfied=experiment_card["satisfied"],
                       capacity=capacity,
                       constraint=str(case["constraint"]) if constraint else None,
                       economics_blocker=economics_blocker)
    field = field_benefit(case.get("field_sample"),
                          observed=str(case.get("field_observed") or ""))

    launch_blockers: list[str] = []
    if not design.demand.established:
        launch_blockers.append("demand_not_established")
    if capacity and capacity["blocker"]:
        launch_blockers.append(str(capacity["blocker"]))
    if not experiment_card["satisfied"]:
        launch_blockers.append("experiment_not_funded")
    if constraint:
        launch_blockers.append("control_right_not_removable")
    if economics_blocker:
        # The reading does not only move a claim: it moves the period's own
        # conclusion. A launch the declared week supported and the observed week
        # does not is withdrawn, which is the whole point of reopening.
        launch_blockers.append(economics_blocker)
    benefit_blockers: list[str] = []
    if not field.verified:
        benefit_blockers.append(field.reason)

    return Case(
        case_id=case_id, kind=str(case["kind"]),
        label=str(case.get("label") or case_id),
        aim=str(case.get("aim") or ""), note=str(case.get("note") or ""),
        baseline=baseline, cash=cash, observed=observed_statement,
        design=design, challenge=challenge(), experiment=experiment_card,
        decision=_decision_for(case, reopening=reopening), field=field,
        launch=launch, capacity=capacity, reopening=reopening,
        constraint=constraint,
        launch_blockers=tuple(dict.fromkeys(launch_blockers)),
        benefit_blockers=tuple(dict.fromkeys(benefit_blockers)),
        formula_ids=tuple(sorted({figure.formula_id
                                  for figure in (reopening.after if reopening
                                                 else graph.figures)})),
    )


# --------------------------------------------------------------------------
# The release
# --------------------------------------------------------------------------

@dataclass(frozen=True)
class Release:
    """Every case, and the two verdicts a release document has to keep apart."""

    cases: tuple[Case, ...]

    def __post_init__(self) -> None:
        present = sorted({case.kind for case in self.cases})
        _require(present == sorted(CASE_KINDS),
                 f"a release carries every kind in {list(CASE_KINDS)}; it carries "
                 f"{present}. A release missing a kind has not exercised the branch "
                 "that kind exists for")
        ids = [case.case_id for case in self.cases]
        _require(len(set(ids)) == len(ids),
                 f"a release declares {ids} and a duplicated id would hide one "
                 "case behind another")

    def case(self, kind: str) -> Case:
        for candidate in self.cases:
            if candidate.kind == kind:
                return candidate
        raise AxiomError("invalid_operation", f"this release has no {kind!r} case")

    def by_id(self, case_id: str) -> Case:
        for candidate in self.cases:
            if candidate.case_id == case_id:
                return candidate
        raise AxiomError("invalid_operation",
                         f"this release has no case {case_id!r}")

    @property
    def launch_recommendations(self) -> int:
        return sum(case.launch["launch_recommendations"] for case in self.cases)

    @property
    def recommended(self) -> tuple[dict[str, str], ...]:
        return tuple({"case_id": case.case_id,
                      "alternative_id": str(case.launch["recommended"])}
                     for case in self.cases if case.launch["recommended"])

    @property
    def launch_blockers(self) -> tuple[str, ...]:
        return tuple(sorted({blocker for case in self.cases
                             for blocker in case.launch_blockers}))

    @property
    def benefit_blockers(self) -> tuple[str, ...]:
        return tuple(sorted({blocker for case in self.cases
                             for blocker in case.benefit_blockers}))

    @property
    def field(self) -> FieldBenefit:
        """The release's field benefit: unverified if any case's is."""
        for case in self.cases:
            if not case.field.verified:
                return case.field
        return self.cases[0].field

    @property
    def verdict(self) -> str:
        """`blocked` while any blocker stands; `signed` only when none does.

        The viable case's launch is approved and this release is still blocked,
        because the field benefit is unverified. That is not a contradiction: a
        course of action can be right to take and still have no measured saving. A
        document that collapsed the two would print a number nobody adjudicated.
        """
        if self.launch_blockers or not self.field.verified:
            return "blocked"
        return "signed"

    def as_json(self) -> dict[str, Any]:
        return {
            "schema_version": SCHEMA_VERSION,
            "verdict": self.verdict,
            "launch_recommendations": self.launch_recommendations,
            "recommended": list(self.recommended),
            "launch_blockers": list(self.launch_blockers),
            "benefit_blockers": list(self.benefit_blockers),
            "blockers": list(dict.fromkeys(self.launch_blockers
                                           + self.benefit_blockers)),
            "field_benefit": self.field.as_json(),
            "case_kinds": list(CASE_KINDS),
            "launch_gates": list(LAUNCH_GATES),
            "cases": [case.as_json() for case in self.cases],
        }


def release(cases: Sequence[Mapping[str, Any]]) -> Release:
    """Run every case in the committed file, in file order."""
    return Release(cases=tuple(gate(case) for case in cases))


def load_cases(path: Path | None = None) -> list[dict[str, Any]]:
    """Read the JSONL case file. Floats are refused, as every M6 module does."""
    target = path or DEFAULT_CASES
    cases: list[dict[str, Any]] = []
    for number, line in enumerate(target.read_text(encoding="utf-8").splitlines(),
                                    1):
        if not line.strip():
            continue
        try:
            cases.append(json.loads(line, parse_float=F._refuse_float))
        except ValueError as exc:
            raise AxiomError("invalid_operation",
                             f"{target.name}:{number}: {exc}") from None
    return cases


def replay(path: Path | None = None) -> dict[str, Any]:
    """Replay the committed file and check each case against its own `expect`.

    The expectations live in the case file, not here: a module that carried its own
    expected numbers could be edited until they matched.
    """
    cases = load_cases(path)
    rows: list[dict[str, Any]] = []
    failures = 0
    required = ("launch_recommendations", "decision_state", "field_benefit",
                "launch_verdict", "reopened")
    for case in cases:
        built = gate(case)
        expect = case.get("expect") or {}
        absent = [name for name in required if name not in expect]
        if absent:
            # A case with no expectation cannot be checked, and a `KeyError` from the
            # middle of this function would look like a code defect rather than a hole
            # in the file. The file is the thing that is wrong, so it says so.
            raise AxiomError(
                "invalid_operation",
                f"case {case.get('case_id')!r} declares no expectation for {absent}. "
                "Every case must carry the five fields this replay compares; a case "
                "that omits one is a case nothing checks")
        checks: dict[str, bool] = {
            "launch": (built.launch["launch_recommendations"]
                       == int(expect["launch_recommendations"])),
            "recommended": built.launch["recommended"] == expect.get(
                "recommended"),
            "decision_state": built.decision.state == expect["decision_state"],
            "field": built.field.state == expect["field_benefit"],
            "launch_verdict": built.launch_verdict == expect["launch_verdict"],
        }
        expected_reopened = bool(expect["reopened"])
        checks["reopened"] = ((built.reopening is not None
                               and built.reopening.reopened)
                              == expected_reopened)
        if built.reopening is not None:
            checks["baseline_preserved"] = built.reopening.baseline_preserved
            for node_id in expect.get("recomputed") or ():
                checks[f"recomputed:{node_id}"] = (
                    node_id in built.reopening.recomputed)
            for node_id in expect.get("unchanged") or ():
                checks[f"unchanged:{node_id}"] = (
                    node_id in built.reopening.unchanged
                    and built.reopening.figure(node_id)
                    == built.reopening.before_figure(node_id))
            for node_id, amount in (expect.get("figures") or {}).items():
                figure = built.reopening.figure(node_id)
                checks[f"figure:{node_id}"] = (
                    figure.value is not None
                    and F.decimal_string(figure.value) == str(amount))
            for node_id, revision in (expect.get("revisions") or {}).items():
                checks[f"revision:{node_id}"] = (
                    built.reopening.figure(node_id).revision == int(revision))
        for blocker in expect.get("blockers") or ():
            checks[f"blocker:{blocker}"] = blocker in built.blockers
        ok = all(checks.values())
        failures += 0 if ok else 1
        rows.append({"case_id": built.case_id, "ok": ok, "checks": checks,
                     "launch_recommendations":
                         built.launch["launch_recommendations"]})
        if not ok:
            print(f"  MISMATCH {built.case_id}: "
                  + ", ".join(name for name, value in checks.items()
                              if not value))
    return {"cases": rows, "failures": failures, "count": len(cases)}


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(
        description=(__doc__ or "M6.6 release gate").splitlines()[0])
    parser.add_argument("--cases", default=str(DEFAULT_CASES),
                        help="JSONL case file to replay")
    parser.add_argument("--release", action="store_true",
                        help="emit the whole release as JSON")
    args = parser.parse_args(argv)
    path = Path(args.cases)
    if args.release:
        print(json.dumps(release(load_cases(path)).as_json(), indent=2,
                         sort_keys=True))
        return 0
    result = replay(path)
    for row in result["cases"]:
        print(f"{row['case_id']:<34} launch={row['launch_recommendations']} "
              f"{'ok' if row['ok'] else 'MISMATCH'}")
    print()
    print(f"{result['count']} case(s), {result['failures']} mismatch(es)")
    return 0 if result["failures"] == 0 else 1


if __name__ == "__main__":
    sys.exit(main())
