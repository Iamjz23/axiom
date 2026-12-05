"""M6.3 — a versioned dependency graph that recomputes descendants and nothing else.

The problem this module exists for
----------------------------------

A scenario is a small computation graph: declared inputs feed registered formulas,
and a qualitative claim is worded about one of them. When a fork changes
`quantity` from 50 to 33, three things must be true at once, and the naive
implementation gets the third one wrong:

1. the figures that **read** `quantity` move (`+250.00` to `-5.00`);
2. the figures that do **not** read it are untouched — the same figure carried
   forward, and the formula behind it not executed at all;
3. the claim worded about the old figure is **marked for review**. Not silently
   updated (the machine cannot write the replacement — that is `debate`'s lesson)
   and not silently left stale (a reader who reloads sees a changed number under
   an unchanged sentence). A number moving underneath a claim is exactly how a
   notebook starts lying.

So recomputation is driven by the graph, not by a list of "things to recompute",
and clause 2 is structural rather than asserted: `DependencyGraph` **owns** the
figures it was computed with, so a recalculation compares against stored results
instead of re-deriving them. A graph that re-executed everything and then claimed
"only the descendants changed" would be reporting a coincidence.

What "versioned" buys
---------------------

A `DependencyGraph` is an immutable snapshot: a version number, the node shape, the
resolved input values, and every figure that version produced. A recalculation
returns a **new** graph at version N+1 in which only the nodes it actually executed
carry N+1; everything else keeps the version it was computed at. So `+250.00
computed at v1` and `-5.00 computed at v2` are distinguishable from the data, and
"the parent did not change" is a fact rather than a promise: the parent is a
different object that nothing wrote to.

Cycles
------

A graph whose computations depend on each other in a loop has no evaluation order.
The refusal is typed (`ComputationalCycle`) and **names the loop**, because "cyclic
dependency" with no path is a shrug a reader cannot act on. The check is a
topological sort, so a legitimate diamond — `A` feeding `B` and `C`, both feeding
`D` — is emphatically not a cycle: `D` is evaluated once, after both of its inputs.
A naive "does a node have two parents?" test would ban diamonds and break the
shipped scenario, whose break-even total is exactly that shape.

Two further refusals sit alongside it, for two different mistakes:
`UnregisteredFormula` (a node naming a formula id that is not on
`formulas.SUPPORTED_FORMULAS` — "reject unregistered computational cycles" is read
as both words) and `UnboundInput` (a computation binding fewer inputs than its
formula declares, i.e. asking for a figure priced from nothing).

Layout is not an input
----------------------

Moving a node on the canvas changes nothing about its arithmetic, so a change is a
typed thing: `InputChange` re-prices, `PresentationChange` cannot. `recalculate`
counts what it did (`RecomputeCounter`). A layout-only change reports a **non-zero**
`visited` and a **zero** `recomputed`: the topology was validated and no formula
ran. A counter that were always zero would pass "layout triggers nothing"
vacuously, so `recomputed` increments in exactly one place — where a registered
formula is executed — and `test_m6_3.py` watches the same counter object reach a
non-zero count on a genuine input change.

An override is not a new observation
------------------------------------

This module knows nothing about branches: it is handed values somebody else
resolved. `scenarios.py` owns the distinction between an **observed input**
(provenance `measured`/`declared`, applies notebook-wide until overridden) and a
**branch override** (belongs to one branch, names the observed revision it
replaced, and must never leak to a parent or a sibling). Keeping that out of the
graph is deliberate: the graph would happily recompute from a leaked value, and the
leak would then look like an arithmetic defect.
"""

from __future__ import annotations

from dataclasses import dataclass, field
from decimal import Decimal
from enum import StrEnum
from typing import Any, Iterable, Mapping, Sequence

from . import formulas as F

SCHEMA_VERSION = 1


# --------------------------------------------------------------------------
# Errors
# --------------------------------------------------------------------------

class DependencyRefused(RuntimeError):
    """A graph that cannot be evaluated, as opposed to a figure being undefined."""


class ComputationalCycle(DependencyRefused):
    """Computations that depend on each other in a loop. Names the loop it found.

    `path` is the closing walk (`a -> b -> c -> a`) and `node_ids` the distinct
    nodes on it, so a caller can name the bindings that need looking at instead of
    being told that "something is cyclic".
    """

    def __init__(self, path: Sequence[str]) -> None:
        loop = list(path)
        super().__init__(
            "computational cycle: " + " -> ".join(loop)
            + ". Each of these needs the one after it before it can be computed, "
            "so there is no evaluation order and no answer. A cycle is broken in "
            "the graph, never worked around in the arithmetic")
        self.path = tuple(loop)
        self.node_ids = tuple(dict.fromkeys(loop))


class UnknownNode(DependencyRefused):
    """A node id the graph does not declare."""


class UnregisteredFormula(DependencyRefused):
    """A computation naming a formula id that is not on the registry allowlist."""

    def __init__(self, node_id: str, formula_id: str) -> None:
        super().__init__(
            f"{node_id} names formula {formula_id!r}, which is not registered. "
            f"The allowlist is {list(F.SUPPORTED_FORMULAS)}; a computation nobody "
            "declared is an expression evaluator with extra steps")
        self.node_id = node_id
        self.formula_id = formula_id


class UnboundInput(DependencyRefused):
    """A computation missing a binding, or binding something that cannot be typed."""


class UnknownChange(DependencyRefused):
    """A change naming a node the graph does not declare."""


# --------------------------------------------------------------------------
# Vocabulary
# --------------------------------------------------------------------------

class NodeKind(StrEnum):
    """What a node is. Three kinds, and only one of them is arithmetic."""

    INPUT = "input"
    COMPUTATION = "computation"
    CLAIM = "claim"


class ChangeKind(StrEnum):
    """What a caller says changed.

    `input` re-prices the graph. `presentation` is a position on a canvas, a
    collapse state, a colour — accepted so a caller can hand the graph the whole
    change set it received, and counted separately so "a layout edit moved nothing"
    is an observation rather than a silence.
    """

    INPUT = "input"
    PRESENTATION = "presentation"


class ReviewStatus(StrEnum):
    """Where a claim stands after a recalculation."""

    AWAITING_REVIEW = "awaiting_review"
    UNAFFECTED = "unaffected"


class ReviewReason(StrEnum):
    """Why a claim is awaiting review. Two reasons, because they act differently.

    A figure that *moved* is a claim to re-read. A figure that became *undefined*
    is not a smaller move: `-5.00` still tells a reader where the batch stands,
    and `undefined` takes the number away entirely, so the sentence has no referent
    until a cost is supplied.
    """

    LINKED_FIGURE_CHANGED = "linked_figure_changed"
    LINKED_FIGURE_BECAME_UNDEFINED = "linked_figure_became_undefined"


#: The closed sets, as tuples, so a contract check can read them by AST the way
#: `formulas.UNDEFINED_REASONS` is read. Enum and tuple are asserted equal below,
#: in both directions: a member added to one and not the other fails at import.
CHANGE_KINDS: tuple[str, ...] = ("input", "presentation")
REVIEW_STATUSES: tuple[str, ...] = ("awaiting_review", "unaffected")
REVIEW_REASONS: tuple[str, ...] = ("linked_figure_changed",
                                   "linked_figure_became_undefined")

assert tuple(member.value for member in ChangeKind) == CHANGE_KINDS
assert tuple(member.value for member in ReviewStatus) == REVIEW_STATUSES
assert tuple(member.value for member in ReviewReason) == REVIEW_REASONS


# --------------------------------------------------------------------------
# The graph
# --------------------------------------------------------------------------

@dataclass(frozen=True)
class Binding:
    """One formula argument supplied by another node.

    The pair is `(declared input name, node id)` rather than an ordered tuple:
    `batch.contribution` takes four inputs and the order they are written in is not
    the order they mean.
    """

    input_name: str
    node_id: str

    def as_json(self) -> dict[str, str]:
        return {"input": self.input_name, "node_id": self.node_id}


@dataclass(frozen=True)
class GraphNode:
    """One node: its kind, what it reads, and when its value was produced.

    `revision` is the graph version at which this node's value was produced. An
    input's revision is the *stored input revision* (somebody wrote that value, and
    the store knows when); a computation's or a claim's is the graph version that
    computed or flagged it. Both live in one field because a reader comparing two
    rows is asking one question: are these contemporaneous?
    """

    node_id: str
    kind: NodeKind
    label: str
    revision: int
    formula_id: str | None = None
    #: For a computation: one binding per declared formula input.
    feeds: tuple[Binding, ...] = ()
    #: For a claim: the computations it is worded about.
    watches: tuple[str, ...] = ()
    #: For a claim: the sentence that stops being true when a watched figure moves.
    statement: str = ""

    def __post_init__(self) -> None:
        if not self.node_id.strip():
            raise DependencyRefused("a node needs an id")
        if not self.label.strip():
            raise DependencyRefused(f"{self.node_id} needs a label")
        if self.revision < 1:
            raise DependencyRefused(
                f"{self.node_id} carries revision {self.revision}; version 0 means "
                "nothing has been supplied or computed")
        if self.kind is NodeKind.COMPUTATION:
            if not self.formula_id:
                raise DependencyRefused(
                    f"{self.node_id} is a computation with no formula_id; a node "
                    "that computes nothing is an input or a claim")
            if not self.feeds:
                raise DependencyRefused(
                    f"{self.node_id} is a computation with no bound inputs")
            if self.watches:
                raise DependencyRefused(
                    f"{self.node_id} computes and watches; a claim is not arithmetic")
        if self.kind is NodeKind.CLAIM:
            if not self.watches:
                raise DependencyRefused(
                    f"{self.node_id} is a claim that watches nothing; a claim no "
                    "figure can move is not linked to the arithmetic")
            if not self.statement.strip():
                raise DependencyRefused(
                    f"{self.node_id} is a claim with no statement; the sentence is "
                    "the thing a review is about")
            if self.feeds or self.formula_id:
                raise DependencyRefused(
                    f"{self.node_id} is a claim and carries arithmetic; a claim is "
                    "worded about figures, not made of them")
        if self.kind is NodeKind.INPUT and (self.feeds or self.watches
                                           or self.formula_id):
            raise DependencyRefused(
                f"{self.node_id} is an input and carries dependencies; an input is "
                "observed, not computed")

    def reads(self) -> tuple[str, ...]:
        """Node ids this node reads, in declaration order."""
        if self.kind is NodeKind.COMPUTATION:
            return tuple(binding.node_id for binding in self.feeds)
        if self.kind is NodeKind.CLAIM:
            return self.watches
        return ()

    def as_json(self) -> dict[str, Any]:
        return {
            "node_id": self.node_id,
            "kind": self.kind.value,
            "label": self.label,
            "revision": self.revision,
            "formula_id": self.formula_id,
            "feeds": [binding.as_json() for binding in self.feeds],
            "watches": list(self.watches),
            "statement": self.statement,
        }


@dataclass(frozen=True)
class NodeFigure:
    """One computation's figure, as it sits at one graph version."""

    node_id: str
    label: str
    formula_id: str
    unit: str
    places: int
    currency: str | None
    value: Decimal | None
    reason: str | None
    message: str
    revision: int
    #: The typed value object this figure produced, so a descendant can bind it.
    #: Carried rather than rebuilt from a decimal and a unit string: reconstructing
    #: one would be this module inventing the dimension arithmetic M6.1 exists to
    #: keep in one place.
    typed: Any = None

    @property
    def defined(self) -> bool:
        return self.value is not None

    def as_json(self) -> dict[str, Any]:
        return {
            "node_id": self.node_id,
            "label": self.label,
            "formula_id": self.formula_id,
            "unit": self.unit,
            "places": self.places,
            "currency": self.currency,
            "value": None if self.value is None else F.decimal_string(self.value),
            "reason": self.reason,
            "message": self.message,
            "revision": self.revision,
        }

    def same_as(self, other: "NodeFigure | None") -> bool:
        """The same reported figure, not the same object.

        Compares status as well as value, so a move from `-5.00` to `undefined` is a
        change even though neither side is a number.
        """
        return (other is not None and self.unit == other.unit
                and self.reason == other.reason and self.value == other.value)


@dataclass(frozen=True)
class DependencyGraph:
    """An immutable, versioned computation graph *and the figures it produced*.

    Built from a declaration plus resolved values, never from a value alone: the
    shape is a fact about the scenario, and a topology that changed because somebody
    typed a different quantity would hide a typo as a re-wiring.
    """

    scenario_id: str
    version: int
    nodes: tuple[GraphNode, ...]
    #: node id -> typed value, for every input and (once computed) computation.
    values: Mapping[str, Any] = field(default_factory=dict)
    #: Every computation's figure, in topological order.
    figures: tuple[NodeFigure, ...] = ()

    def __post_init__(self) -> None:
        if not self.scenario_id.strip():
            raise DependencyRefused("a graph needs a scenario id")
        if self.version < 1:
            raise DependencyRefused(
                f"graph version {self.version} is not >= 1; version 0 means "
                "nothing has been computed")
        seen: set[str] = set()
        for node in self.nodes:
            if node.node_id in seen:
                raise DependencyRefused(
                    f"graph {self.scenario_id} declares {node.node_id} twice")
            seen.add(node.node_id)
        for node in self.nodes:
            for target in node.reads():
                if target not in seen:
                    raise DependencyRefused(
                        f"{node.node_id} reads {target}, which this graph does not "
                        "declare")

    # -- lookups ---------------------------------------------------------
    def node(self, node_id: str) -> GraphNode:
        for candidate in self.nodes:
            if candidate.node_id == node_id:
                return candidate
        raise UnknownNode(
            f"{self.scenario_id} has no node {node_id!r}; its nodes are "
            f"{[node.node_id for node in self.nodes]}")

    def of_kind(self, kind: NodeKind) -> tuple[GraphNode, ...]:
        return tuple(node for node in self.nodes if node.kind is kind)

    @property
    def input_nodes(self) -> tuple[GraphNode, ...]:
        return self.of_kind(NodeKind.INPUT)

    @property
    def computations(self) -> tuple[GraphNode, ...]:
        return self.of_kind(NodeKind.COMPUTATION)

    @property
    def claims(self) -> tuple[GraphNode, ...]:
        return self.of_kind(NodeKind.CLAIM)

    def figure(self, node_id: str) -> NodeFigure:
        for candidate in self.figures:
            if candidate.node_id == node_id:
                return candidate
        raise UnknownNode(f"{self.scenario_id} has no figure for {node_id!r}")

    def value(self, node_id: str) -> Any:
        if node_id not in self.values:
            raise UnknownNode(
                f"{self.scenario_id} holds no value for {node_id!r}; an input is "
                "supplied and a computation is priced, and this one is neither")
        return self.values[node_id]

    # -- validation ------------------------------------------------------
    def require_registered(self) -> None:
        """Refuse a computation whose formula was never registered.

        Separate from the cycle check on purpose: an unregistered *acyclic* graph
        must be refused as well, and reporting it as a cycle would send a reader
        looking for an edge that is not the problem.
        """
        for node in self.computations:
            if node.formula_id not in F.FORMULA_BY_ID:
                raise UnregisteredFormula(node.node_id, str(node.formula_id))

    def order(self) -> tuple[str, ...]:
        """Topological order of the computations; inputs and claims excluded.

        Deterministic: the ready set is taken in id order, so two runs over one
        graph produce the same order and therefore the same figures in the same
        sequence. Raises `ComputationalCycle` naming the loop it found.
        """
        self.require_registered()
        computational = {node.node_id for node in self.computations}
        needs: dict[str, set[str]] = {
            node.node_id: {target for target in node.reads()
                           if target in computational}
            for node in self.computations
        }
        ordered: list[str] = []
        remaining = {node_id: set(unmet) for node_id, unmet in needs.items()}
        while True:
            ready = sorted(node_id for node_id, unmet in remaining.items()
                           if not unmet)
            if not ready:
                break
            for node_id in ready:
                ordered.append(node_id)
                remaining.pop(node_id, None)
            for unmet in remaining.values():
                unmet.difference_update(ready)
        if len(ordered) != len(needs):
            pending = {node_id for node_id in needs if node_id not in ordered}
            raise ComputationalCycle(self._cycle(pending))
        return tuple(ordered)

    def _cycle(self, pending: set[str]) -> list[str]:
        """Walk the pending subgraph until a node repeats; return the loop.

        Every pending node has a pending dependency — that is why it is pending — so
        a forward walk arrives at a node it has already visited, and the suffix from
        that first visit is a real loop rather than a tail hanging off one.
        """
        if not pending:
            return []
        reads = {node.node_id: [target for target in node.reads()
                                 if target in pending]
                 for node in self.computations}
        start = sorted(pending)[0]
        path: list[str] = []
        position: dict[str, int] = {}
        current = start
        while current not in position:
            position[current] = len(path)
            path.append(current)
            options = reads.get(current) or []
            # A node can be pending only because something downstream of it loops,
            # so restarting at `start` keeps the walk total without inventing an
            # edge: the loop is reached within one lap of the pending set.
            current = options[0] if options else start
        return path[position[current]:] + [current]

    def descendants(self, roots: Iterable[str]) -> frozenset[str]:
        """Every node that reads `roots`, transitively, excluding the roots.

        Derived from the edges, never from a declared list: the moment a binding
        changes, a hand-kept "affected nodes" list is a lie somebody has to keep
        updating, and the failure is a stale figure rather than an error.
        """
        declared = {node.node_id for node in self.nodes}
        starts = list(dict.fromkeys(roots))
        for root in starts:
            if root not in declared:
                raise UnknownNode(f"{self.scenario_id} has no node {root!r}")
        children: dict[str, list[str]] = {}
        for node in self.nodes:
            for target in node.reads():
                children.setdefault(target, []).append(node.node_id)
        found: set[str] = set()
        frontier = list(starts)
        while frontier:
            current = frontier.pop()
            for child in children.get(current, []):
                if child in found:
                    continue
                found.add(child)
                frontier.append(child)
        return frozenset(found - set(starts))

    def advanced(self, recomputed: Iterable[str], marked: Mapping[str, int],
                 values: Mapping[str, Any],
                 figures: Sequence[NodeFigure]) -> "DependencyGraph":
        """A new version in which only the nodes this run produced carry it."""
        version = self.version + 1
        touched = set(recomputed)
        nodes = tuple(
            GraphNode(
                node_id=node.node_id, kind=node.kind, label=node.label,
                revision=(version if node.node_id in touched
                          else marked.get(node.node_id, node.revision)),
                formula_id=node.formula_id, feeds=node.feeds,
                watches=node.watches, statement=node.statement)
            for node in self.nodes)
        return DependencyGraph(scenario_id=self.scenario_id, version=version,
                               nodes=nodes, values=dict(values),
                               figures=tuple(figures))

    def as_json(self) -> dict[str, Any]:
        return {
            "schema_version": SCHEMA_VERSION,
            "scenario_id": self.scenario_id,
            "version": self.version,
            "order": list(self.order()),
            "revisions": {node.node_id: node.revision for node in self.nodes},
            "figures": [figure.as_json() for figure in self.figures],
        }


# --------------------------------------------------------------------------
# Changes and the counter
# --------------------------------------------------------------------------

@dataclass(frozen=True)
class InputChange:
    """An input's value is now `value`: observed, or overridden in one branch.

    The graph cannot tell those two apart and that is correct — by the time a value
    reaches it, `scenarios.py` has already attached the provenance saying which one
    it is, and the figure carries that provenance.
    """

    node_id: str
    value: Any
    kind: ChangeKind = ChangeKind.INPUT

    def __post_init__(self) -> None:
        if self.kind is not ChangeKind.INPUT:
            raise DependencyRefused(
                "an InputChange is an input change by construction; use "
                "PresentationChange for anything that must not re-price")


@dataclass(frozen=True)
class PresentationChange:
    """A change to how a node is *shown*: x, y, collapsed, colour, pinned.

    It keeps its payload rather than dropping it, so the graph can report how many
    presentation changes it was handed and that it acted on none of them.
    """

    node_id: str
    presentation: Mapping[str, Any] = field(default_factory=dict)
    kind: ChangeKind = ChangeKind.PRESENTATION

    def __post_init__(self) -> None:
        if self.kind is not ChangeKind.PRESENTATION:
            raise DependencyRefused(
                "a PresentationChange is a presentation change by construction")


Change = InputChange | PresentationChange


@dataclass
class RecomputeCounter:
    """How much work a recalculation did, and how much of the graph it looked at.

    Mutable and passed in, so a caller can accumulate across a session (the screen
    shows a running total) and so a test can watch **the same object** move.
    `visited` counts the nodes the graph walked — the cycle check and the descendant
    set — and stays non-zero when nothing is recomputed, because "we validated the
    topology and found no work" and "we never looked" are different facts and only
    one of them is what a layout change should produce. `recomputed` increments in
    exactly one place: `recalculate`, where a registered formula is executed.
    Nothing else may call `executed`.
    """

    visited: int = 0
    recomputed: int = 0
    presentation: int = 0

    def reset(self) -> None:
        self.visited = 0
        self.recomputed = 0
        self.presentation = 0

    def saw_graph(self, nodes: int) -> None:
        self.visited += nodes

    def saw_presentation(self, count: int) -> None:
        self.presentation += count

    def executed(self, node_id: str) -> None:
        """One registered formula ran, for one node."""
        del node_id
        self.recomputed += 1

    def as_json(self) -> dict[str, int]:
        return {"visited": self.visited, "recomputed": self.recomputed,
                "presentation": self.presentation}


# --------------------------------------------------------------------------
# The review signal
# --------------------------------------------------------------------------

@dataclass(frozen=True)
class ClaimReview:
    """A claim whose wording a moved figure has put in question.

    The claim's text is carried **unchanged**, deliberately: the machine has
    established that the sentence's referent moved, and writing the new sentence is a
    person's act. So this is a pointer to a decision, not a decision — the same split
    `debate` makes between establishing that a premise is wrong and writing its
    replacement.
    """

    claim_id: str
    label: str
    statement: str
    status: ReviewStatus
    reason: ReviewReason | None
    claim_revision: int
    #: `(node id, before, after)` for each watched figure that moved. `None` means
    #: undefined on that side, which is why the pair is not just two decimals.
    changed: tuple[tuple[str, str | None, str | None], ...] = ()

    @property
    def awaiting(self) -> bool:
        return self.status is ReviewStatus.AWAITING_REVIEW

    def as_json(self) -> dict[str, Any]:
        return {
            "claim_id": self.claim_id,
            "label": self.label,
            "statement": self.statement,
            "status": self.status.value,
            "reason": None if self.reason is None else self.reason.value,
            "claim_revision": self.claim_revision,
            "changed": [{"node_id": node_id, "before": before, "after": after}
                        for node_id, before, after in self.changed],
        }


# --------------------------------------------------------------------------
# The outcome
# --------------------------------------------------------------------------

@dataclass(frozen=True)
class Recalculation:
    """What one recalculation produced: the figures, the reviews, the new graph.

    `figures` carries **every** computation, recomputed or not, because a reader
    comparing two states needs both sides even when one side did not move.
    `recomputed` names the ones this call executed, so a test asserts the difference
    instead of inferring it from two equal numbers.
    """

    previous: DependencyGraph
    graph: DependencyGraph
    figures: tuple[NodeFigure, ...]
    recomputed: tuple[str, ...]
    unchanged: tuple[str, ...]
    reviews: tuple[ClaimReview, ...]
    presentation: tuple[str, ...]
    counter: RecomputeCounter
    message: str

    @property
    def scenario_id(self) -> str:
        return self.graph.scenario_id

    @property
    def version_before(self) -> int:
        return self.previous.version

    @property
    def version_after(self) -> int:
        return self.graph.version

    @property
    def changed_nothing(self) -> bool:
        """No formula ran: a layout-only change, or an input set to its own value."""
        return not self.recomputed

    def figure(self, node_id: str) -> NodeFigure:
        for candidate in self.figures:
            if candidate.node_id == node_id:
                return candidate
        raise UnknownNode(f"no figure for {node_id!r} in this recalculation")

    def review(self, claim_id: str) -> ClaimReview:
        for candidate in self.reviews:
            if candidate.claim_id == claim_id:
                return candidate
        raise UnknownNode(f"no claim {claim_id!r} in this recalculation")

    def awaiting_review(self) -> tuple[ClaimReview, ...]:
        return tuple(review for review in self.reviews if review.awaiting)

    def as_json(self) -> dict[str, Any]:
        return {
            "schema_version": SCHEMA_VERSION,
            "scenario_id": self.scenario_id,
            "version_before": self.version_before,
            "version_after": self.version_after,
            "recomputed": list(self.recomputed),
            "unchanged": list(self.unchanged),
            "presentation_only": list(self.presentation),
            "counter": self.counter.as_json(),
            "figures": [figure.as_json() for figure in self.figures],
            "claims": [review.as_json() for review in self.reviews],
            "message": self.message,
        }


# --------------------------------------------------------------------------
# Building and recomputing
# --------------------------------------------------------------------------

def build(scenario_id: str, nodes: Sequence[GraphNode],
          values: Mapping[str, Any], *,
          counter: RecomputeCounter | None = None,
          rounding: F.RoundingMode = F.RoundingMode.HALF_UP,
          provenance: Mapping[str, F.Provenance] | None = None
          ) -> DependencyGraph:
    """Price a graph from scratch: version 1, every computation executed once.

    The one place a whole graph is evaluated. A recalculation never calls this, which
    is what stops "recompute" from quietly meaning "rebuild".
    """
    tracker = counter if counter is not None else RecomputeCounter()
    draft = DependencyGraph(scenario_id=scenario_id, version=1, nodes=tuple(nodes),
                             values=dict(values))
    tracker.saw_graph(len(draft.nodes))
    order = draft.order()
    typed = dict(values)
    figures: list[NodeFigure] = []
    for node_id in order:
        tracker.executed(node_id)
        figure = _run(draft, draft.node(node_id), typed, provenance, rounding,
                      revision=1)
        figures.append(figure)
        typed[node_id] = figure.typed
    claims = {node.node_id: 1 for node in draft.claims}
    return DependencyGraph(
        scenario_id=scenario_id, version=1,
        nodes=_stamp(draft.nodes, {node_id: 1 for node_id in order}, claims),
        values=typed, figures=tuple(figures))


def recalculate(graph: DependencyGraph, changes: Sequence[Change], *,
                counter: RecomputeCounter | None = None,
                rounding: F.RoundingMode = F.RoundingMode.HALF_UP,
                provenance: Mapping[str, F.Provenance] | None = None
                ) -> Recalculation:
    """Recompute the descendants of the inputs that actually moved.

    Three things happen and they are worth keeping apart:

    * the graph is **walked** whatever arrives, so a presentation-only call still
      proves the topology was validated (and a cycle is refused even then);
    * the roots are the input changes whose value *differs* from the stored one, and
      the work is `descendants(roots)` — never "all computations", because
      re-executing an unaffected formula can paper over a wrong binding by producing
      the right number from the wrong path;
    * a claim is flagged only when a watched figure's *reported* value changed, which
      is why the comparison is on the figure rather than on the inputs that produced
      it. A claim about a formula that did not move stays `unaffected` even if a
      dozen inputs changed around it.
    """
    tracker = counter if counter is not None else RecomputeCounter()
    tracker.saw_graph(len(graph.nodes))
    tracker.saw_presentation(sum(1 for change in changes
                                 if isinstance(change, PresentationChange)))
    order = graph.order()  # refuses a cycle before any arithmetic runs

    for change in changes:
        node = graph.node(change.node_id)  # UnknownNode carries the ids
        if isinstance(change, InputChange) and node.kind is not NodeKind.INPUT:
            raise DependencyRefused(
                f"{node.node_id} is a {node.kind.value}; only an input can be "
                "changed by an observation. A computation's figure is a consequence, "
                "and setting it directly is arithmetic nobody declared")

    moved = [change.node_id for change in changes
             if isinstance(change, InputChange)
             and graph.values.get(change.node_id) != change.value]
    presentation = tuple(change.node_id for change in changes
                         if isinstance(change, PresentationChange))
    affected = graph.descendants(moved) if moved else frozenset()

    typed = dict(graph.values)
    produced: dict[str, NodeFigure] = {}
    figures: list[NodeFigure] = []
    for node_id in order:
        node = graph.node(node_id)
        if node_id not in affected:
            figure = graph.figure(node_id)
            produced[node_id] = figure
            figures.append(figure)
            continue
        _apply_changes(typed, changes, node)
        tracker.executed(node_id)
        figure = _run(graph, node, typed, provenance, rounding,
                      revision=graph.version + 1)
        produced[node_id] = figure
        figures.append(figure)
        typed[node_id] = figure.typed

    # The inputs are recorded last, so every computation's `_apply_changes` saw the
    # change set rather than a half-applied map.
    for change in changes:
        if isinstance(change, InputChange):
            typed[change.node_id] = change.value

    reviews: list[ClaimReview] = []
    marked: dict[str, int] = {}
    for claim in graph.claims:
        moved_figures: list[tuple[str, str | None, str | None]] = []
        became_undefined = False
        for watched in claim.watches:
            before = graph.figure(watched)
            after = produced[watched]
            if before.same_as(after):
                continue
            if before.value is not None and after.value is None:
                became_undefined = True
            moved_figures.append((
                watched,
                None if before.value is None else F.decimal_string(before.value),
                None if after.value is None else F.decimal_string(after.value)))
        if moved_figures:
            marked[claim.node_id] = graph.version + 1
            reviews.append(ClaimReview(
                claim_id=claim.node_id, label=claim.label,
                statement=claim.statement,
                status=ReviewStatus.AWAITING_REVIEW,
                reason=(ReviewReason.LINKED_FIGURE_BECAME_UNDEFINED
                        if became_undefined else ReviewReason.LINKED_FIGURE_CHANGED),
                claim_revision=graph.version + 1,
                changed=tuple(moved_figures)))
        else:
            reviews.append(ClaimReview(
                claim_id=claim.node_id, label=claim.label,
                statement=claim.statement, status=ReviewStatus.UNAFFECTED,
                reason=None, claim_revision=claim.revision))

    touched = tuple(node_id for node_id in order if node_id in affected)
    if not moved:
        # Nothing was recomputed, so there is nothing new to version. Advancing the
        # version here would make a layout move look like a revision, and a reader
        # comparing two states could not tell it from an actual recomputation.
        return Recalculation(
            previous=graph, graph=graph, figures=tuple(figures),
            recomputed=(), unchanged=tuple(order), reviews=tuple(reviews),
            presentation=presentation, counter=tracker,
            message=_message(graph, affected, moved, reviews, presentation,
                             tracker.recomputed))
    # An input that actually changed is stamped at this version too: it is the thing
    # the recalculation is *about*, and leaving its revision behind would make every
    # figure computed from it look newer than its own source.
    stamped = touched + tuple(sorted({change.node_id for change in changes
                                      if isinstance(change, InputChange)}))
    advanced = graph.advanced(stamped, marked, typed, figures)
    return Recalculation(
        previous=graph, graph=advanced, figures=tuple(figures),
        recomputed=touched,
        unchanged=tuple(node_id for node_id in order if node_id not in affected),
        reviews=tuple(reviews), presentation=presentation, counter=tracker,
        message=_message(graph, affected, moved, reviews, presentation,
                         tracker.recomputed))


def _apply_changes(typed: dict[str, Any], changes: Sequence[Change],
                   node: GraphNode) -> None:
    """Put the newest value for every node this computation reads into `typed`."""
    for target in node.reads():
        for change in changes:
            if isinstance(change, InputChange) and change.node_id == target:
                typed[target] = change.value


def _stamp(nodes: Sequence[GraphNode], recomputed: Mapping[str, int],
           marked: Mapping[str, int]) -> tuple[GraphNode, ...]:
    return tuple(
        GraphNode(node_id=node.node_id, kind=node.kind, label=node.label,
                  revision=(recomputed.get(node.node_id)
                            or marked.get(node.node_id) or node.revision),
                  formula_id=node.formula_id, feeds=node.feeds,
                  watches=node.watches, statement=node.statement)
        for node in nodes)


def _run(graph: DependencyGraph, node: GraphNode, typed: Mapping[str, Any],
         provenance: Mapping[str, F.Provenance] | None,
         rounding: F.RoundingMode, *, revision: int) -> NodeFigure:
    """Execute one registered formula against the resolved typed values."""
    if node.formula_id is None:  # pragma: no cover - guarded by GraphNode
        raise DependencyRefused(f"{node.node_id} has no formula")
    formula = F.FORMULA_BY_ID.get(node.formula_id)
    if formula is None:
        raise UnregisteredFormula(node.node_id, node.formula_id)
    bound: dict[str, Any] = {}
    for binding in node.feeds:
        if binding.node_id not in typed:
            raise UnboundInput(
                f"{node.node_id}.{binding.input_name} reads {binding.node_id}, "
                "which holds no value in this graph")
        bound[binding.input_name] = typed[binding.node_id]
    declared = [spec.name for spec in formula.inputs]
    missing = sorted(set(declared) - set(bound))
    if missing:
        raise UnboundInput(
            f"{node.node_id} ({node.formula_id}) does not bind {missing}; the "
            f"formula declares {declared} and a graph that binds fewer is asking it "
            "to price a figure from nothing")
    # Provenance travels with the *node*, not with the formula's argument name: a
    # caller holding a branch view knows where each input came from (an observation
    # or an override) but not which formulas consume it, and asking the caller to
    # know a formula's signature is how an override's provenance would arrive
    # labelled with the observation it replaced.
    supplied = {binding.input_name: provenance[binding.node_id]
                for binding in node.feeds
                if provenance is not None and binding.node_id in provenance}
    absent = sorted(set(declared) - set(supplied))
    if absent:
        supplied = supplied or {}
        for name in absent:
            supplied[name] = _derived_provenance(graph, node.node_id, name)
    result = F.run(node.formula_id, bound, rounding=rounding, provenance=supplied)
    return NodeFigure(
        node_id=node.node_id, label=node.label, formula_id=node.formula_id,
        unit=result.unit, places=result.places, currency=result.currency,
        value=result.value,
        reason=None if result.reason is None else result.reason.value,
        message=result.message, revision=revision, typed=_typed(node, result))


def _typed(node: GraphNode, result: F.FormulaResult) -> Any:
    """The typed value object a figure hands to its descendants.

    Only a **defined** figure has one, and the dimension comes from the formula's
    declared output rather than from a guess: a money result is `Money` in its own
    currency, and a quantity result is a `Quantity` that admits fractions because a
    break-even of `33.3333` units is a break-even, not 33.
    """
    if result.value is None:
        return None
    if result.unit in {"money", "money_per_unit"}:
        if not result.currency:  # pragma: no cover - FormulaResult enforces
            raise UnboundInput(
                f"{node.node_id} produced a money figure with no currency")
        return F.Money(result.value, F.Currency.of(result.currency))
    return F.Quantity(result.value, "unit", whole=False)


def _derived_provenance(graph: DependencyGraph, node_id: str,
                        name: str) -> F.Provenance:
    """A provenance for a value the caller did not name one for.

    Never reaches a shipped result — `scenarios.py` always names the observation or
    the override each input came from — but `recalculate` must be callable without
    one, and inventing a figure's origin silently is the one thing M6.1 forbids. So
    this points at the graph, which is true: the value came from the graph the
    caller handed over.
    """
    return F.Provenance.of(source=f"scenario:{graph.scenario_id}",
                           locator=f"graph/v{graph.version}/{node_id}/{name}",
                           kind=F.ProvenanceKind.DERIVED)


def _message(graph: DependencyGraph, affected: frozenset[str],
             moved: Sequence[str], reviews: Sequence[ClaimReview],
             presentation: Sequence[str], executed: int) -> str:
    flagged = [review.claim_id for review in reviews if review.awaiting]
    if not moved:
        if presentation:
            return (f"no recomputation: {len(presentation)} presentation change(s) "
                    f"cannot move a figure. The graph ({len(graph.nodes)} nodes) "
                    "was walked and no formula ran")
        return ("no recomputation: no input's value differs from the one this graph "
                "version was computed with")
    detail = (f"; {len(flagged)} claim(s) now await review ({', '.join(flagged)})"
              if flagged else "")
    visited = ", ".join(sorted(affected))
    return (f"recomputed {executed} formula(s) over the descendant(s) of "
            f"{', '.join(moved)} ({visited}){detail}")
