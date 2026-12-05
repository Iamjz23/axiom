"""M6.3 — scenarios, branch overrides, and the batch fixture the ticket forks.

Two facts this module refuses to conflate, because everything downstream depends on
the difference:

**An observed input** is a figure somebody established and wrote down: the price is
`25.00`, the setup is `500.00`, with provenance naming where it came from. It belongs
to the notebook's scenario, its `revision` advances only when somebody *corrects* the
figure, and it applies to every branch until one overrides it.

**A branch override** is a *hypothesis about one branch*: "in this fork the batch is
33 units". It names the branch it belongs to, the observed revision it was written
against, and the reason the fork does not accept the observation. It applies to that
branch and to nothing else — not the parent, not a sibling, not a later fork.

They are different types (`ObservedInput`, `BranchOverride`), they are stored in
different places (the scenario body's `observed` block, which is the notebook's, and
its `overrides` block, which is the branch's), and they meet in exactly one function,
`resolve()`, which produces a per-branch **view**. So no code path can read an
override as an observation, and "the parent's stored value is unchanged" is a fact
about which row was asked rather than a promise about arithmetic.

How that maps onto the store
----------------------------

A scenario is an ordinary notebook object: one `simulation` node whose body is a
small JSON declaration. It is created, forked and edited through
`writer.commit_command` like every other object, so a fork gets its own revision of
it and an override is an `edit_node` guarded by `expected_revision`. That is
deliberate: this is the first M6 ticket that *writes*, and a second write path
beside the one that ships would be a second concurrency story to keep true.

Two consequences follow, and both are the ticket's:

* the parent's figures are untouched by construction — a fork writes revision N+1 in
  the fork's row, the parent's row still holds revision N, and the parent's read
  looks at revision N;
* a stale concurrent edit cannot overwrite a newer one — `expected_revision` is the
  guard `commit_command` already enforces, and the store's `revision_conflict` is
  the typed refusal. No second versioning scheme is introduced here.

The ticket's own scenario
--------------------------

The 50-unit batch is `B-BATCH.50` from `evals/economics/operating_cases.jsonl`, the
committed fixture M6.1 and M6.2 both price. Forking it and setting the fork's
quantity to 33 must move its contribution from `+250.00` to `-5.00` and leave the
break-even alone — and `-5.00` is not a number this ticket chose: it is
`B-BATCH.33`'s own expected contribution, `33 x (25.00 - 10.00) - 500.00`.
"""

from __future__ import annotations

import json
from dataclasses import dataclass, field
from decimal import Decimal
from enum import StrEnum
from pathlib import Path
from typing import Any, Iterable, Mapping, Sequence
from uuid import UUID, uuid4

from psycopg import Connection

from . import dependencies as D
from . import formulas as F

SCHEMA_VERSION = 1

HERE = Path(__file__).resolve()
ROOT = HERE.parents[4]
DEFAULT_CASES = ROOT / "evals" / "economics" / "operating_cases.jsonl"

#: The fixture this ticket's VERIFY clause forks, by the id it carries in the
#: committed case file. Named once, so the acceptance test and the screen cannot
#: disagree about which batch is "the 50-unit batch".
FORK_CASE_ID = "B-BATCH.50"

#: The node type a scenario is stored as. `simulation` is already in the command
#: vocabulary's `NODE_TYPES`, so this adds no vocabulary: a scenario *is* a
#: simulation and the body says which kind.
SCENARIO_NODE_TYPE = "simulation"

#: The four inputs a batch scenario declares, in the order a screen lists them.
BATCH_INPUTS: tuple[str, ...] = ("quantity", "price", "variable_cost", "setup")


# --------------------------------------------------------------------------
# Errors
# --------------------------------------------------------------------------

class ScenarioRefused(RuntimeError):
    """A branch view that cannot honestly be built."""


class UnknownBranch(ScenarioRefused):
    """A branch this notebook does not contain."""


class UnknownObservation(ScenarioRefused):
    """An input id that is not an observed input of this scenario."""


class UnknownScenario(ScenarioRefused):
    """A scenario id the committed fixture does not declare, or a branch with none."""


class NotABatch(ScenarioRefused):
    """A scenario that exists but is not a batch, so it has no forkable quantity."""


class NotAScenarioNode(ScenarioRefused):
    """An object that is not a scenario: wrong node type, or a body we cannot read."""


class StaleOverride(ScenarioRefused):
    """An override written against an observation revision that has since moved.

    Distinct from the store's `revision_conflict` on purpose. `revision_conflict` is
    about the *store's* version of a row and is raised by `writer.commit_command`;
    this is about the *observation's* revision inside a scenario, and it names the
    input that moved. A caller that conflated them would retry a write that cannot
    succeed instead of re-reading the observation.
    """

    def __init__(self, input_name: str, expected: int, actual: int) -> None:
        super().__init__(
            f"override of {input_name!r} was written against observed revision "
            f"{expected}, and the observation is now at {actual}. The fork's value "
            "was a hypothesis about an older figure; re-read the observation and "
            "decide again rather than writing the old hypothesis over the new fact")
        self.input_name = input_name
        self.expected = expected
        self.actual = actual


# --------------------------------------------------------------------------
# Vocabulary
# --------------------------------------------------------------------------

class InputOrigin(StrEnum):
    """Where a value in a branch view came from.

    `inherited` and `overridden` are the two the ticket is about: with them a reader
    can tell a measurement from one branch's hypothesis, and without them a fork's
    arithmetic is unattributable.
    """

    INHERITED = "inherited"
    OVERRIDDEN = "overridden"


class TransferKind(StrEnum):
    """What kind of movement a before-and-after line reports.

    The ticket asks for "before-and-after inputs, units, cost transfers and dates".
    A *cost transfer* is a figure that moved between two branches or two revisions,
    and it is worth its own name because reading a changed number as a changed
    *total* is how a reader concludes the wrong thing is wrong.
    """

    INPUT_OVERRIDE = "input_override"
    FIGURE_RECOMPUTED = "figure_recomputed"
    CLAIM_FLAGGED = "claim_flagged"


#: The closed sets, as tuples, so a contract check can read them by AST the way it
#: reads `formulas.UNDEFINED_REASONS`. Enum and tuple asserted equal below.
INPUT_ORIGINS: tuple[str, ...] = ("inherited", "overridden")
TRANSFER_KINDS: tuple[str, ...] = ("input_override", "figure_recomputed",
                                   "claim_flagged")

assert tuple(member.value for member in InputOrigin) == INPUT_ORIGINS
assert tuple(member.value for member in TransferKind) == TRANSFER_KINDS


def unit_of(value: Any) -> str | None:
    """The unit a typed value carries, as a reader sees it on a line."""
    if isinstance(value, F.Money):
        return value.currency.label
    if isinstance(value, F.Quantity):
        return value.unit
    if isinstance(value, F.Duration):
        return value.basis.value
    if isinstance(value, F.Rate):
        return f"per {value.per.value}"
    return None


def kind_of(value: Any) -> str:
    """The `formulas.InputKind` name a typed value is, for round-tripping."""
    for cls, name in ((F.Money, F.InputKind.MONEY),
                      (F.Quantity, F.InputKind.QUANTITY),
                      (F.Duration, F.InputKind.DURATION),
                      (F.Rate, F.InputKind.RATE)):
        if isinstance(value, cls):
            return name.value
    raise ScenarioRefused(
        f"{type(value).__name__} is not a typed formula value; a stored figure "
        "with no dimension cannot be read back")


#: The value class each registered input kind is, so a decode can compare a payload's
#: declared dimension with the one the observation actually holds.
_EXPECTED: dict[str, type] = {
    F.InputKind.MONEY.value: F.Money,
    F.InputKind.QUANTITY.value: F.Quantity,
    F.InputKind.DURATION.value: F.Duration,
    F.InputKind.RATE.value: F.Rate,
}
assert set(_EXPECTED) == {member.value for member in F.InputKind}, (
    "a kind the registry accepts but this module cannot compare is a dimension that "
    "would slip through an override untyped")


# --------------------------------------------------------------------------
# Observed inputs and branch overrides
# --------------------------------------------------------------------------

@dataclass(frozen=True)
class ObservedInput:
    """A figure somebody established. Notebook-wide, with provenance and a revision.

    `revision` is the *observation's* revision, not the notebook's: it advances only
    when somebody corrects the figure, and an override names the revision it was
    written against so a correction cannot silently validate a stale hypothesis.
    Keeping it beside the figure rather than deriving it from the notebook head is
    what stops an unrelated edit elsewhere in a notebook looking like a change to
    this price.
    """

    input_id: str
    label: str
    value: Any
    kind: str
    provenance: F.Provenance
    revision: int = 1

    def __post_init__(self) -> None:
        if not self.input_id.strip():
            raise ScenarioRefused("an observed input needs an id")
        if not self.label.strip():
            raise ScenarioRefused(f"{self.input_id} needs a label")
        if self.revision < 1:
            raise ScenarioRefused(
                f"{self.input_id} is at revision {self.revision}; a figure nobody "
                "has established has no revision")
        if not isinstance(self.provenance, F.Provenance):
            raise ScenarioRefused(
                f"{self.input_id} has no provenance. An observation nobody can "
                "check is not an observation")

    @property
    def unit(self) -> str | None:
        return unit_of(self.value)

    def as_json(self) -> dict[str, Any]:
        return {
            "input_id": self.input_id,
            "label": self.label,
            "kind": self.kind,
            "value": F.decimal_string(self.value.amount),
            "unit": self.unit,
            "revision": self.revision,
            "provenance": self.provenance.as_json(),
        }


@dataclass(frozen=True)
class BranchOverride:
    """A hypothesis about ONE branch, written against one observed revision.

    Three fields make it different from an observation:

    * `branch_id` — it belongs to a branch. There is no constructor for an override
      with no branch, so "this override applies everywhere" is not expressible;
    * `based_on_revision` — the observed revision it replaced. An override that does
      not say which figure it was arguing with cannot be reviewed, and one written
      against a figure that has since moved is refused (`StaleOverride`);
    * `rationale` — why this fork does not accept the observation. An override with
      no reason is a silent edit wearing a fork's clothes.
    """

    branch_id: str
    input_id: str
    value: Any
    based_on_revision: int
    rationale: str
    provenance: F.Provenance
    revision: int = 1

    def __post_init__(self) -> None:
        if not self.branch_id.strip():
            raise ScenarioRefused(
                "an override belongs to a branch; a value that applies to every "
                "branch is an observation, not an override")
        if not self.input_id.strip():
            raise ScenarioRefused("an override needs an input id")
        if self.based_on_revision < 1:
            raise ScenarioRefused(
                f"override of {self.input_id!r} names observed revision "
                f"{self.based_on_revision}; an override that does not say which "
                "figure it was written against cannot be reviewed")
        if not self.rationale.strip():
            raise ScenarioRefused(
                f"override of {self.input_id!r} has no rationale. Why this branch "
                "does not accept the observation is the reviewable part")
        if not isinstance(self.provenance, F.Provenance):
            raise ScenarioRefused(f"override of {self.input_id!r} has no provenance")
        if self.revision < 1:
            raise ScenarioRefused(
                f"override of {self.input_id!r} is at revision {self.revision}")

    def check(self, observed: ObservedInput) -> None:
        """Refuse an override whose observed revision has moved."""
        if observed.revision != self.based_on_revision:
            raise StaleOverride(self.input_id, self.based_on_revision,
                                observed.revision)

    def as_json(self) -> dict[str, Any]:
        return {
            "branch_id": self.branch_id,
            "input_id": self.input_id,
            "value": F.decimal_string(self.value.amount),
            "unit": unit_of(self.value),
            "based_on_revision": self.based_on_revision,
            "rationale": self.rationale,
            "revision": self.revision,
            "provenance": self.provenance.as_json(),
        }


# --------------------------------------------------------------------------
# The branch-scoped view
# --------------------------------------------------------------------------

@dataclass(frozen=True)
class ResolvedInput:
    """One input as a branch sees it: the value, and which of the two it is."""

    input_id: str
    label: str
    value: Any
    origin: InputOrigin
    revision: int
    kind: str
    provenance: F.Provenance
    #: Present only when `origin` is `overridden`.
    override: BranchOverride | None = None

    @property
    def unit(self) -> str | None:
        return unit_of(self.value)

    def as_json(self) -> dict[str, Any]:
        return {
            "input_id": self.input_id,
            "label": self.label,
            "kind": self.kind,
            "value": F.decimal_string(self.value.amount),
            "unit": self.unit,
            "origin": self.origin.value,
            "revision": self.revision,
            "provenance": self.provenance.as_json(),
            "override": None if self.override is None else self.override.as_json(),
        }


@dataclass(frozen=True)
class BranchView:
    """One branch's resolved view of a scenario's observations.

    Built under the three names that produce a leak if conflated: `observed` is the
    notebook's, `overrides` is this branch's, `resolved` is the join. A sibling's
    overrides are not an argument to any function here, which is the strongest form
    the "must not leak" requirement can take.
    """

    notebook_id: str
    branch_id: str
    scenario_id: str
    inputs: tuple[ResolvedInput, ...]

    def value(self, input_id: str) -> Any:
        return self.entry(input_id).value

    def entry(self, input_id: str) -> ResolvedInput:
        for candidate in self.inputs:
            if candidate.input_id == input_id:
                return candidate
        raise UnknownObservation(f"{self.scenario_id} has no input {input_id!r}")

    def overridden(self) -> tuple[ResolvedInput, ...]:
        return tuple(item for item in self.inputs
                     if item.origin is InputOrigin.OVERRIDDEN)

    def values(self) -> dict[str, Any]:
        return {item.input_id: item.value for item in self.inputs}

    def provenance(self) -> dict[str, F.Provenance]:
        return {item.input_id: item.provenance for item in self.inputs}

    def as_json(self) -> dict[str, Any]:
        return {
            "schema_version": SCHEMA_VERSION,
            "notebook_id": self.notebook_id,
            "branch_id": self.branch_id,
            "scenario_id": self.scenario_id,
            "overrides": len(self.overridden()),
            "inputs": [item.as_json() for item in self.inputs],
        }


def resolve(observed: Iterable[ObservedInput],
            overrides: Iterable[BranchOverride], *, branch_id: str,
            notebook_id: str, scenario_id: str) -> BranchView:
    """Join observations and ONE branch's overrides into a view.

    The only place the two meet, and it refuses an override belonging to a different
    branch rather than ignoring it: silently dropping a sibling's hypothesis would
    hide exactly the mistake this ticket exists to prevent. It refuses a value
    written against an observation that has since moved too, because applying it
    would attribute a decision to a figure nobody made it about.
    """
    observed_by_id = {item.input_id: item for item in observed}
    resolved: list[ResolvedInput] = []
    claimed: set[str] = set()
    for item in overrides:
        if item.branch_id != branch_id:
            raise ScenarioRefused(
                f"override of {item.input_id!r} belongs to branch "
                f"{item.branch_id} and was offered to branch {branch_id}; an "
                "override is one branch's hypothesis and does not travel")
        base = observed_by_id.get(item.input_id)
        if base is None:
            raise UnknownObservation(
                f"override names {item.input_id!r}, which this scenario does not "
                "observe")
        item.check(base)
        claimed.add(item.input_id)
        resolved.append(ResolvedInput(
            input_id=base.input_id, label=base.label, value=item.value,
            origin=InputOrigin.OVERRIDDEN, revision=item.revision,
            kind=base.kind, provenance=item.provenance, override=item))
    for item in observed:
        if item.input_id in claimed:
            continue
        resolved.append(ResolvedInput(
            input_id=item.input_id, label=item.label, value=item.value,
            origin=InputOrigin.INHERITED, revision=item.revision,
            kind=item.kind, provenance=item.provenance))
    return BranchView(notebook_id=notebook_id, branch_id=branch_id,
                      scenario_id=scenario_id, inputs=tuple(resolved))


def diff(before: BranchView, after: BranchView) -> tuple[dict[str, Any], ...]:
    """The inputs whose value moved between two views of one scenario.

    A before-and-after list, which is one of the ticket's own clauses: a reader has
    to see the units and the direction, not only the new total. Compared by value, so
    an inherited `25.00` and an overriding `25.00` are genuinely no move — the
    difference between them is a question of authority, and it is reported by
    `origin_before`/`origin_after` rather than invented here as an arithmetic change.
    """
    moved: list[dict[str, Any]] = []
    for item in after.inputs:
        previous = before.entry(item.input_id)
        if previous.value == item.value:
            continue
        moved.append({
            "kind": TransferKind.INPUT_OVERRIDE.value,
            "input_id": item.input_id,
            "label": item.label,
            "unit": item.unit,
            "before": F.decimal_string(previous.value.amount),
            "after": F.decimal_string(item.value.amount),
            "origin_before": previous.origin.value,
            "origin_after": item.origin.value,
        })
    return tuple(moved)


# --------------------------------------------------------------------------
# The batch fixture
# --------------------------------------------------------------------------

@dataclass(frozen=True)
class BatchFixture:
    """The declared batch, decoded from the committed case file.

    `note` is the fixture's own sentence about its own arithmetic, carried so a
    reader sees the case file's words rather than a summary of them. This module did
    not choose the figures and so cannot be accused of fitting them to a target.
    """

    case_id: str
    scenario_id: str
    quantity: F.Quantity
    price: F.Money
    variable_cost: F.Money
    setup: F.Money
    provenance: F.Provenance
    note: str = ""

    def observed(self) -> tuple[ObservedInput, ...]:
        """The four observations, each pointing at its own locator in the case."""
        rows = (
            ("quantity", "Batch quantity", self.quantity),
            ("price", "Price per unit", self.price),
            ("variable_cost", "Variable cost per unit", self.variable_cost),
            ("setup", "Setup cost, recovered once", self.setup),
        )
        return tuple(
            ObservedInput(
                input_id=input_id, label=label, value=value, kind=kind_of(value),
                revision=1,
                provenance=F.Provenance.of(
                    source="evals/economics/operating_cases.jsonl",
                    locator=f"{self.case_id}.{input_id}",
                    kind=F.ProvenanceKind.DECLARED))
            for input_id, label, value in rows)

    def values(self) -> dict[str, Any]:
        return {"quantity": self.quantity, "price": self.price,
                "variable_cost": self.variable_cost, "setup": self.setup}

    def nodes(self) -> tuple[D.GraphNode, ...]:
        """The dependency graph this batch *is*.

        A real diamond, and deliberately not a minimal one: `variable_cost` and
        `setup` each have three children, and `contribution` and `unit_cost` share
        both of them. A cycle check that rejected diamonds would reject the shipped
        fixture; this shape is what makes "a diamond is not a cycle" a test rather
        than a comment.

        Presentational state is absent by construction — a node's x and y live in
        `layouts`, which this module never reads — so moving a node on the canvas
        cannot reach the arithmetic even by accident.
        """
        return (
            D.GraphNode("quantity", D.NodeKind.INPUT, "Batch quantity", 1),
            D.GraphNode("price", D.NodeKind.INPUT, "Price per unit", 1),
            D.GraphNode("variable_cost", D.NodeKind.INPUT,
                        "Variable cost per unit", 1),
            D.GraphNode("setup", D.NodeKind.INPUT, "Setup cost", 1),
            D.GraphNode(
                "contribution", D.NodeKind.COMPUTATION, "Contribution", 1,
                formula_id="batch.contribution",
                feeds=(D.Binding("quantity", "quantity"),
                       D.Binding("price_per_unit", "price"),
                       D.Binding("variable_cost_per_unit", "variable_cost"),
                       D.Binding("setup_cost", "setup"))),
            D.GraphNode(
                "break_even", D.NodeKind.COMPUTATION, "Break-even units", 1,
                formula_id="batch.break_even",
                feeds=(D.Binding("setup_cost", "setup"),
                       D.Binding("price_per_unit", "price"),
                       D.Binding("variable_cost_per_unit", "variable_cost"))),
            D.GraphNode(
                "unit_cost", D.NodeKind.COMPUTATION, "Cost per unit", 1,
                formula_id="unit.cost",
                feeds=(D.Binding("quantity", "quantity"),
                       D.Binding("setup_cost", "setup"),
                       D.Binding("material_per_unit", "variable_cost"))),
            D.GraphNode(
                "viability", D.NodeKind.CLAIM,
                "The batch earns at this volume", 1,
                watches=("contribution",),
                statement=("At the declared volume this batch returns a positive "
                           "contribution.")),
            D.GraphNode(
                "recovery", D.NodeKind.CLAIM,
                "The batch recovers its setup", 1,
                watches=("break_even",),
                statement=("The batch recovers its setup cost within a finite "
                           "number of units.")),
        )

    def graph(self, view: BranchView, *,
              counter: D.RecomputeCounter | None = None) -> D.DependencyGraph:
        """Price this batch's graph from one branch's view, at version 1."""
        return D.build(self.scenario_id, self.nodes(), view.values(),
                       counter=counter, provenance=view.provenance())

    def as_json(self) -> dict[str, Any]:
        return {
            "case_id": self.case_id,
            "scenario_id": self.scenario_id,
            "quantity": F.decimal_string(self.quantity.amount),
            "unit": self.quantity.unit,
            "price": F.decimal_string(self.price.amount),
            "variable_cost": F.decimal_string(self.variable_cost.amount),
            "setup": F.decimal_string(self.setup.amount),
            "currency": self.price.currency.label,
            "provenance": self.provenance.as_json(),
            "note": self.note,
        }


def load_batch(case_id: str = FORK_CASE_ID,
               path: Path | None = None) -> BatchFixture:
    """Decode one batch case from the committed JSONL, refusing anything else.

    Reads the file rather than restating its numbers: a fixture copied into code
    would let the case file and the fork disagree, and the disagreement would surface
    as an arithmetic bug in whichever side was read second.
    """
    target = path or DEFAULT_CASES
    raw = _cases(target)
    for case in raw:
        if str(case.get("case_id")) != case_id:
            continue
        if str(case.get("kind") or "") != "batch":
            raise NotABatch(
                f"{case_id} is a {case.get('kind')!r}, and only a batch has a "
                "forkable quantity")
        return BatchFixture(
            case_id=case_id,
            scenario_id=str(case.get("scenario_id") or case_id),
            quantity=F.decode_input(case["quantity"], name="quantity"),
            price=F.decode_input(case["price"], name="price"),
            variable_cost=F.decode_input(case["variable_cost"],
                                        name="variable_cost"),
            setup=F.decode_input(case["setup"], name="setup"),
            provenance=F.decode_provenance(case["provenance"], name="provenance"),
            note=str(case.get("note") or ""))
    raise UnknownScenario(
        f"{target.name} declares no case {case_id!r}; the forkable batches are "
        f"{sorted(str(c.get('case_id')) for c in raw if c.get('kind') == 'batch')}")


def _cases(path: Path) -> list[dict[str, Any]]:
    cases: list[dict[str, Any]] = []
    for number, line in enumerate(path.read_text(encoding="utf-8").splitlines(), 1):
        if not line.strip():
            continue
        try:
            cases.append(json.loads(line, parse_float=F._refuse_float))
        except ValueError as exc:
            raise ScenarioRefused(f"{path.name}:{number}: {exc}") from None
    return cases


# --------------------------------------------------------------------------
# The stored body
# --------------------------------------------------------------------------
#
# One JSON object, small enough to read in a diff:
#
#   {"schema_version": 1, "kind": "batch", "case_id": "B-BATCH.50",
#    "observed": {"quantity": {"kind": "quantity", "value": "50",
#                              "unit": "unit", "whole": true, "revision": 1}, ...},
#    "overrides": {}}
#
# A fork's body is its parent's at fork time, with an empty `overrides` block. The
# `observed` block in a fork is NOT consulted on a read — observations are read from
# the root branch — but it is carried so a diff of two bodies shows what the fork was
# told when it was made.

def initial_body(fixture: BatchFixture) -> dict[str, Any]:
    """The body a fresh scenario node is created with."""
    return {
        "schema_version": SCHEMA_VERSION,
        "kind": "batch",
        "case_id": fixture.case_id,
        "observed": {item.input_id: _observed_payload(item)
                     for item in fixture.observed()},
        "overrides": {},
    }


@dataclass(frozen=True)
class ScenarioBody:
    """A scenario node's body, decoded: the case, the observations, the overrides.

    `observed` holds the observations **as this row records them** (a fork's row
    carries the block it was forked with); the loader decides whether they are
    authoritative. Keeping both kinds in one structure while reading only one of them
    is deliberate: the fork's copy is what a staleness check compares against.
    """

    case_id: str
    observed: tuple[ObservedInput, ...]
    overrides: tuple[BranchOverride, ...]
    raw: Mapping[str, Any] = field(default_factory=dict)

    def as_json(self) -> dict[str, Any]:
        return {
            "case_id": self.case_id,
            "observed": [item.as_json() for item in self.observed],
            "overrides": [item.as_json() for item in self.overrides],
        }


def decode_body(body: Any, *, branch_id: str) -> ScenarioBody:
    """Decode a stored node body, typing each value by the kind it declares.

    Every refusal here is a `ScenarioRefused` rather than a `KeyError` from the
    middle of a constructor: a scenario node whose body was written by another build
    is a row a reader needs to see named.
    """
    if isinstance(body, str):
        try:
            payload = json.loads(body or "{}", parse_float=F._refuse_float)
        except ValueError as exc:
            raise NotAScenarioNode(
                f"a scenario body must be JSON: {exc}") from None
    else:
        payload = body
    if not isinstance(payload, Mapping):
        raise NotAScenarioNode(
            f"a scenario body must be an object, got {type(payload).__name__}")
    case_id = str(payload.get("case_id") or "")
    if not case_id:
        raise NotAScenarioNode(
            "a scenario body names no case_id; a scenario that does not say which "
            "declared case it is cannot be priced")
    observed_raw = payload.get("observed")
    if not isinstance(observed_raw, Mapping) or not observed_raw:
        raise NotAScenarioNode(
            f"{case_id}: a scenario body carries no observed inputs; a scenario with "
            "nothing observed is a hypothesis with nothing to argue with")
    observed: list[ObservedInput] = []
    for input_id, item in observed_raw.items():
        if not isinstance(item, Mapping):
            raise NotAScenarioNode(f"{case_id}.observed.{input_id} must be an object")
        observed.append(ObservedInput(
            input_id=str(input_id),
            label=str(item.get("label") or input_id),
            value=decode_value(item, name=f"{case_id}.{input_id}"),
            kind=str(item.get("kind") or ""),
            revision=int(item.get("revision") or 1),
            provenance=F.Provenance.of(
                source="evals/economics/operating_cases.jsonl",
                locator=f"{case_id}.{input_id}",
                kind=F.ProvenanceKind.DECLARED)))
    overrides: list[BranchOverride] = []
    overrides_raw = payload.get("overrides") or {}
    if not isinstance(overrides_raw, Mapping):
        raise NotAScenarioNode(f"{case_id}.overrides must be an object")
    for input_id, item in overrides_raw.items():
        if not isinstance(item, Mapping):
            raise NotAScenarioNode(
                f"{case_id}.overrides.{input_id} must be an object")
        overrides.append(BranchOverride(
            branch_id=str(item.get("branch_id") or branch_id),
            input_id=str(input_id),
            value=decode_value(item, name=f"{case_id}.overrides.{input_id}"),
            based_on_revision=int(item.get("based_on_revision") or 1),
            rationale=str(item.get("rationale") or ""),
            revision=int(item.get("revision") or 1),
            provenance=F.Provenance.of(
                source=f"branch:{item.get('branch_id') or branch_id}",
                locator=f"overrides/{input_id}",
                kind=F.ProvenanceKind.DECLARED)))
    return ScenarioBody(case_id=case_id, observed=tuple(observed),
                        overrides=tuple(overrides), raw=dict(payload))


def decode_value(item: Mapping[str, Any], *, name: str) -> Any:
    """One stored value, typed by the `kind` it declares. Never guessed."""
    raw_kind = str(item.get("kind") or "")
    try:
        kind = F.InputKind(raw_kind)
    except ValueError:
        raise NotAScenarioNode(
            f"{name}: kind {raw_kind!r} is not one of "
            f"{[member.value for member in F.InputKind]}; a stored figure with no "
            "dimension cannot be read back") from None
    amount = item.get("value")
    if amount is None:
        raise NotAScenarioNode(f"{name} has no value")
    unit = str(item.get("unit") or "")
    if kind is F.InputKind.MONEY:
        return F.Money.of(amount, unit)
    if kind is F.InputKind.QUANTITY:
        return F.Quantity.of(amount, unit or "unit",
                             whole=bool(item.get("whole", True)))
    if kind is F.InputKind.DURATION:
        return F.Duration.of(amount, unit)
    return F.Rate.of(amount, unit, str(item.get("per") or unit))


def decode_like(base: ObservedInput, raw: Any) -> Any:
    """Type a raw value the way the observation it is compared with is typed.

    A sender cannot re-type an input by overriding it: 33 hours is not a smaller
    batch, and an override that changed the dimension would be arithmetic nobody
    declared. So a *tagged* payload is decoded by the registry — which types it and
    refuses a malformed one — and then required to be the same dimension the
    observation is. Tagging is a spelling, not an authority.
    """
    try:
        kind = F.InputKind(base.kind)
    except ValueError as exc:  # pragma: no cover - ObservedInput is ours
        raise ScenarioRefused(
            f"{base.input_id} declares kind {base.kind!r}, which is not a "
            "registered input kind") from exc
    if isinstance(raw, Mapping):
        # A fully tagged payload is accepted too, so the screen and the case file can
        # send the same shape — but only in the observation's own dimension.
        decoded = F.decode_input(raw, name=base.input_id)
        if not isinstance(decoded, _EXPECTED[base.kind]):
            raise ScenarioRefused(
                f"override of {base.input_id!r} carries a {kind_of(decoded)} where "
                f"the observation is {base.kind}. Overriding an input is a claim "
                "about its value, never a re-typing of what it measures")
        return decoded
    if kind is F.InputKind.MONEY:
        return F.Money.of(raw, base.value.currency)
    if kind is F.InputKind.QUANTITY:
        return F.Quantity.of(raw, base.value.unit, whole=base.value.whole)
    if kind is F.InputKind.DURATION:
        return F.Duration.of(raw, base.value.basis)
    return F.Rate.of(raw, base.value.currency, base.value.per)


def _observed_payload(item: ObservedInput) -> dict[str, Any]:
    payload: dict[str, Any] = {
        "kind": item.kind, "label": item.label,
        "value": F.decimal_string(item.value.amount), "unit": item.unit,
        "revision": item.revision,
    }
    if isinstance(item.value, F.Quantity):
        payload["whole"] = item.value.whole
    if isinstance(item.value, F.Rate):
        payload["per"] = item.value.per.value
    return payload


def _override_payload(item: BranchOverride) -> dict[str, Any]:
    payload: dict[str, Any] = {
        "branch_id": item.branch_id, "kind": kind_of(item.value),
        "value": F.decimal_string(item.value.amount), "unit": unit_of(item.value),
        "based_on_revision": item.based_on_revision,
        "rationale": item.rationale, "revision": item.revision,
    }
    if isinstance(item.value, F.Quantity):
        payload["whole"] = item.value.whole
    if isinstance(item.value, F.Rate):
        payload["per"] = item.value.per.value
    return payload


def with_override(body: ScenarioBody, *, branch_id: str, input_id: str,
                  payload: Mapping[str, Any], node_revision: int
                  ) -> dict[str, Any]:
    """This branch's body with one input overridden, or a typed refusal.

    The value is typed by the observation it replaces. An override written against an
    observation revision that has moved is refused here rather than resolving to a
    figure nobody decided on, and an override that restates the observation is
    refused too: a write that changes no value would bump a revision and recompute
    nothing, which is a change a reader cannot tell from a layout move.
    """
    base = next((item for item in body.observed if item.input_id == input_id), None)
    if base is None:
        raise UnknownObservation(
            f"{body.case_id} does not observe {input_id!r}; its inputs are "
            f"{[item.input_id for item in body.observed]}")
    if "value" not in payload:
        raise ScenarioRefused(
            f"override of {input_id!r} carries no value; an override that changes "
            "nothing is a comment, not an override")
    value = decode_like(base, payload["value"])
    override = BranchOverride(
        branch_id=branch_id, input_id=input_id, value=value,
        based_on_revision=int(payload.get("based_on_revision") or base.revision),
        rationale=str(payload.get("rationale") or ""), revision=node_revision,
        provenance=F.Provenance.of(
            source=f"branch:{branch_id}", locator=f"overrides/{input_id}",
            kind=F.ProvenanceKind.DECLARED))
    override.check(base)
    if value == base.value:
        raise ScenarioRefused(
            f"override of {input_id!r} restates the observation "
            f"({F.decimal_string(value.amount)}); a branch that accepts the observed "
            "figure is not overriding it")
    overrides = {item.input_id: item for item in body.overrides}
    overrides[input_id] = override
    raw = dict(body.raw)
    raw["overrides"] = {key: _override_payload(item)
                        for key, item in sorted(overrides.items())}
    return raw


def with_observation(body: ScenarioBody, *, input_id: str,
                     payload: Mapping[str, Any]) -> dict[str, Any]:
    """The notebook's body with one observation corrected. Bumps its revision.

    Correcting an observation is how a fork's override becomes *stale*: the override
    named revision N, the figure is now N+1, and every branch that argued with N has
    to be looked at again. That refusal lives in `BranchOverride.check`; this
    function exists so there is a way to *produce* the condition rather than only a
    way to report it.
    """
    base = next((item for item in body.observed if item.input_id == input_id), None)
    if base is None:
        raise UnknownObservation(
            f"{body.case_id} does not observe {input_id!r}; its inputs are "
            f"{[item.input_id for item in body.observed]}")
    if "value" not in payload:
        raise ScenarioRefused(f"correction of {input_id!r} carries no value")
    value = decode_like(base, payload["value"])
    if value == base.value:
        raise ScenarioRefused(
            f"correction of {input_id!r} restates the observation; revising a figure "
            "to the same figure is not a correction, and it would invalidate every "
            "branch's override for nothing")
    observed = {}
    for item in body.observed:
        chosen = value if item.input_id == input_id else item.value
        entry = _observed_payload(ObservedInput(
            input_id=item.input_id, label=item.label, value=chosen,
            kind=item.kind, revision=(item.revision + 1
                                      if item.input_id == input_id
                                      else item.revision),
            provenance=item.provenance))
        observed[item.input_id] = entry
    raw = dict(body.raw)
    raw["observed"] = observed
    return raw


# --------------------------------------------------------------------------
# Reading a scenario out of the store
# --------------------------------------------------------------------------

@dataclass(frozen=True)
class ScenarioRow:
    """One stored scenario object, as one branch holds it."""

    node_id: str
    branch_id: str
    revision: int
    case_id: str
    body: ScenarioBody
    epistemic_status: str | None = None

    def as_json(self) -> dict[str, Any]:
        return {
            "node_id": self.node_id,
            "branch_id": self.branch_id,
            "revision": self.revision,
            "case_id": self.case_id,
            "epistemic_status": self.epistemic_status,
            "overrides": [item.as_json() for item in self.body.overrides],
        }


def root_branch_id(conn: Connection, notebook_id: UUID) -> UUID:
    row = conn.execute(
        "SELECT branch_id FROM branches WHERE notebook_id = %s "
        "AND parent_branch_id IS NULL ORDER BY created_seq, branch_id LIMIT 1",
        (notebook_id,),
    ).fetchone()
    if row is None:
        raise UnknownBranch(
            f"notebook {notebook_id} has no root branch; every fork descends from "
            "one, so a missing root is a broken notebook rather than an empty one")
    return row["branch_id"]


def live_scenarios(conn: Connection, notebook_id: UUID, branch_id: UUID
                   ) -> list[ScenarioRow]:
    """Every live `simulation` node in one branch, at its head revision."""
    rows = conn.execute(
        """SELECT v.object_id, v.branch_id, v.revision, v.data, v.epistemic_status
           FROM object_versions v
           JOIN object_heads h
             ON h.notebook_id = v.notebook_id AND h.branch_id = v.branch_id
            AND h.object_id = v.object_id AND h.head_revision = v.revision
           WHERE v.notebook_id = %s AND v.branch_id = %s
             AND v.object_kind = 'node' AND h.tombstoned = false
             AND (v.data->>'node_type') = %s""",
        (notebook_id, branch_id, SCENARIO_NODE_TYPE),
    ).fetchall()
    out = [
        ScenarioRow(
            node_id=str(row["object_id"]), branch_id=str(row["branch_id"]),
            revision=int(row["revision"]),
            case_id=body.case_id, body=body,
            epistemic_status=row["epistemic_status"])
        for row in rows
        for body in (decode_body((row["data"] or {}).get("body"),
                                 branch_id=str(row["branch_id"])),)
    ]
    out.sort(key=lambda item: item.node_id)
    return out


def load_scenario(conn: Connection, notebook_id: UUID, branch_id: UUID,
                  node_id: str | None = None) -> ScenarioRow:
    """One scenario row from a branch, or the only one if no id was given.

    A fork inherits its parent's scenario object under the same id, so an id is
    branch-relative by construction: two branches answering to one id is the design,
    and "the scenario" in a branch that holds exactly one is unambiguous.
    """
    rows = live_scenarios(conn, notebook_id, branch_id)
    if node_id:
        for row in rows:
            if row.node_id == node_id:
                return row
        raise UnknownScenario(
            f"branch {branch_id} holds no scenario {node_id!r}; it holds "
            f"{[row.node_id for row in rows]}")
    if not rows:
        raise UnknownScenario(
            f"branch {branch_id} holds no scenario. Create one from the committed "
            f"case {FORK_CASE_ID!r} first")
    if len(rows) > 1:
        raise ScenarioRefused(
            f"branch {branch_id} holds {len(rows)} scenarios; name the one you mean")
    return rows[0]


def observations(conn: Connection, notebook_id: UUID,
                 node_id: str | None = None) -> tuple[ObservedInput, ...]:
    """The notebook's observations: the ROOT branch's copy of the scenario.

    Read from the root because that is where an observation belongs. A fork's row
    carries the block it was forked with; trusting it would mean a correction made
    after the fork was invisible inside the fork, and a hypothesis would outlive the
    figure it argued with.
    """
    root = root_branch_id(conn, notebook_id)
    return load_scenario(conn, notebook_id, root, node_id).body.observed


def view(conn: Connection, notebook_id: UUID, branch_id: UUID,
         node_id: str | None = None) -> tuple[ScenarioRow, BranchView]:
    """A branch's resolved view: the root's observations, this branch's overrides."""
    row = load_scenario(conn, notebook_id, branch_id, node_id)
    resolved = resolve(observations(conn, notebook_id, node_id), row.body.overrides,
                       branch_id=str(branch_id), notebook_id=str(notebook_id),
                       scenario_id=row.case_id)
    return row, resolved


# --------------------------------------------------------------------------
# Pricing
# --------------------------------------------------------------------------

@dataclass(frozen=True)
class PricedBranch:
    """One branch's scenario, priced: the row, the view and the graph."""

    row: ScenarioRow
    view: BranchView
    graph: D.DependencyGraph

    @property
    def figures(self) -> tuple[D.NodeFigure, ...]:
        return self.graph.figures

    def figure(self, node_id: str) -> D.NodeFigure:
        return self.graph.figure(node_id)

    def as_json(self) -> dict[str, Any]:
        return {
            "branch": self.row.as_json(),
            "view": self.view.as_json(),
            "version": self.graph.version,
            "figures": [figure.as_json() for figure in self.figures],
        }


def priced(conn: Connection, notebook_id: UUID, branch_id: UUID,
           node_id: str | None = None) -> PricedBranch:
    """A branch's scenario, priced at version 1 with nothing recomputed.

    The read path, and deliberately *not* a recalculation: a reader asking for the
    current state is not making the product recompute anything, so no counter is
    passed to `build` and the figures are the declared scenario's own.
    """
    row, resolved = view(conn, notebook_id, branch_id, node_id)
    fixture = load_batch(row.case_id, DEFAULT_CASES)
    return PricedBranch(row=row, view=resolved,
                         graph=fixture.graph(resolved))


@dataclass(frozen=True)
class Comparison:
    """What a fork changed, in the three forms a reader needs.

    Figures side by side (with the version each was computed at), the inputs that
    moved with their units, and every claim whose wording is now in question. The
    ticket's "before-and-after inputs, units, cost transfers and dates" is these
    three blocks plus each row's `recorded_at`, which the route adds from the store.
    """

    fixture: BatchFixture
    parent: PricedBranch
    fork: PricedBranch
    moves: tuple[dict[str, Any], ...]
    reviews: tuple[D.ClaimReview, ...]
    counter: D.RecomputeCounter
    message: str

    @property
    def identical(self) -> bool:
        """No input moved and no claim was flagged.

        `reviews` carries one entry per claim either way — `unaffected` is a finding,
        not an absence — so the test is against the *flagged* subset. Comparing
        `not self.reviews` would have made every comparison `identical: False` and
        left the field meaningless.
        """
        return not self.moves and not any(review.awaiting for review in self.reviews)

    def figure(self, node_id: str) -> dict[str, Any]:
        """One node's before and after, with the version each was computed at."""
        before, after = self.parent.figure(node_id), self.fork.figure(node_id)
        return {
            "node_id": node_id,
            "label": after.label,
            "formula_id": after.formula_id,
            "unit": after.unit,
            "currency": after.currency,
            "before": None if before.value is None else F.decimal_string(before.value),
            "after": None if after.value is None else F.decimal_string(after.value),
            "before_revision": before.revision,
            "after_revision": after.revision,
            "changed": not before.same_as(after),
        }

    def as_json(self) -> dict[str, Any]:
        return {
            "schema_version": SCHEMA_VERSION,
            "scenario": self.fixture.as_json(),
            "parent": self.parent.as_json(),
            "fork": self.fork.as_json(),
            "figures": [self.figure(node.node_id)
                        for node in self.fixture.nodes()
                        if node.kind is D.NodeKind.COMPUTATION],
            "inputs": [self.parent.view.entry(item.input_id).as_json()
                       for item in self.fork.view.inputs],
            "moves": list(self.moves),
            "claims": [review.as_json() for review in self.reviews],
            "counter": self.counter.as_json(),
            "identical": self.identical,
            "message": self.message,
        }


def compare(conn: Connection, notebook_id: UUID, parent: UUID, fork: UUID,
            *, node_id: str | None = None) -> Comparison:
    """Price two branches of one scenario and say exactly what differs.

    The fork's figures are recomputed from the fork's own view through the graph —
    with a real `RecomputeCounter`, so the response can report how many formulas an
    actual difference cost. The parent is priced from its own view at version 1, which
    is the point: nothing about the fork's read touches the parent's inputs.
    """
    left = priced(conn, notebook_id, parent, node_id)
    right_row, right_view = view(conn, notebook_id, fork, node_id)
    fixture = load_batch(right_row.case_id, DEFAULT_CASES)

    counter = D.RecomputeCounter()
    changes = [
        D.InputChange(item.input_id, item.value)
        for item in right_view.inputs
        if item.origin is InputOrigin.OVERRIDDEN
        and left.view.entry(item.input_id).value != item.value
    ]
    graph = fixture.graph(left.view, counter=None)
    recalculation = D.recalculate(graph, changes, counter=counter,
                                  provenance=right_view.provenance())
    figures = {figure.node_id: figure for figure in recalculation.figures}
    # The comparison's "after" side is the fork's figures: the same objects the
    # recalculation produced, at the version it advanced to.
    right = PricedBranch(
        row=ScenarioRow(node_id=right_row.node_id, branch_id=right_row.branch_id,
                        revision=right_row.revision, case_id=right_row.case_id,
                        body=right_row.body,
                        epistemic_status=right_row.epistemic_status),
        view=right_view,
        graph=D.DependencyGraph(
            scenario_id=graph.scenario_id, version=recalculation.version_after,
            nodes=recalculation.graph.nodes, values=recalculation.graph.values,
            figures=tuple(figures[node.node_id]
                          for node in fixture.nodes()
                          if node.kind is D.NodeKind.COMPUTATION)))
    return Comparison(fixture=fixture, parent=left, fork=right,
                      moves=diff(left.view, right_view),
                      reviews=recalculation.reviews, counter=counter,
                      message=recalculation.message)


# --------------------------------------------------------------------------
# Ids
# --------------------------------------------------------------------------

def new_branch_id() -> str:
    """A fork's branch id, generated by the caller.

    The same rule `writer._fork` follows: the caller supplies the id, so the command
    is idempotent and a client knows what to look for before the write lands.
    """
    return str(uuid4())


def new_node_id() -> str:
    return str(uuid4())


def parse_branch(value: str) -> UUID:
    try:
        return UUID(str(value))
    except (ValueError, AttributeError, TypeError) as exc:
        raise UnknownBranch(f"{value!r} is not a branch id") from exc
