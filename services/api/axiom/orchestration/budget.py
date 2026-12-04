"""M5.3 — rank the frontier, explain the choice, and bound what may run.

A single number is not an explanation
-------------------------------------

The ticket's clause is "rank eligible questions by declared relevance,
consequence, uncertainty and obtainable evidence versus effort" **and** "expose
why the next choice matters". Those are two different obligations, and a ranked
list with a float beside each row satisfies only the first. So the score here is
not a number: it is a *sum of named terms*, each carrying its raw value, its
weight, its signed contribution and a sentence. `Ranked.as_json()` publishes
`score`, `components`, `stakes` and `effort`, and `score == Σ contribution` is
asserted in the test, so a reader can add the column up and get the ranking.

Four of the five inputs are read from records the question already had to
produce (M5.2's `Proposal`), not declared at ranking time. That is deliberate:
the one number a person can inflate is the one they declare in prose, and the
four that decide most of the ordering cannot be inflated at all.

* **relevance** — the only *declared* input. Nothing in a notebook's records can
  say how much a question bears on what this notebook is for; that is a judgment
  about an objective, so it is declared, with a basis sentence, and refused if
  the basis is a placeholder.
* **consequence** — computed from the `Decision`: the share of offered actions
  the rivals can reach (a fork that can reach one of three options decides less
  than one that can reach two of two), plus a term for an irreversible decision,
  because being wrong about an irreversible option costs more than being wrong
  about a reversible one.
* **uncertainty** — computed from the target's epistemic status through
  `operators.rank`, the repository's own ordering. A claim already at
  `verified_observation` has nothing left to be uncertain about.
* **obtainable evidence** — a per-need readiness, measured from three things the
  question already declares and one it accrues. A need that is unobtainable
  scores 0; obtainable but not yet permitted scores 0.3, because permission is a
  gate that does not open by waiting; obtainable and permitted but not yet
  collected scores 0.6; and obtainable, permitted and **already in hand** — an
  observed evidence row that says which need it satisfies — scores 1.0.

  "Already in hand" is what keeps this term from being a constant. M5.2's
  admission rule sends a question with an unobtainable or unpermitted need to the
  inbox, so for a freshly admitted question every need is at 0.6 and the term is
  flat — but the moment evidence arrives for one question and not another, the
  one that can be finished today outranks the one that must still be collected,
  and a reopened question whose need became unpermitted falls to the bottom
  instead of quietly keeping its place. The module says which of the four bands
  applied in each need's sentence, so a reader can see which.
* **effort** — declared by M5.2's `Effort` (hours, basis, cheapest first step)
  and *subtracted* on a saturating curve: doubling 0.5h to 1h costs more rank
  than doubling 8h to 16h, because the first is what decides whether a question
  is started today.

The three modes
---------------

Modes are a policy over the same ranking, not three code paths:

* `manual` never dispatches. It still ranks, because the ranking is advice a
  person asked for; `Choice.awaiting` says `"human"`.
* `collaborative` proposes one question and waits. Dispatch requires a named
  approver; an approval is not a licence to overspend, so the budget is checked
  again when the approval arrives.
* `bounded_autonomous` dispatches while the declared `FrontierBudget` lasts and
  stops with a typed reason. It is bounded in two independent dimensions —
  dispatches and money — because a count alone lets one expensive question eat
  the allowance and a cost alone lets a hundred free ones run.

Every mode reports what the *next* question would be, so a stop is never a
dead end: `Choice.remaining` is the question a person would pick up.
"""

from __future__ import annotations

from dataclasses import dataclass
from enum import StrEnum
from typing import Any, Iterable, Sequence

from ..domain.errors import invalid_operation
from ..reasoning import operators as O

# --------------------------------------------------------------------------
# Registered weights
# --------------------------------------------------------------------------

#: Registered ranking weights. Changing one is a protocol change and is
#: restated as literals in `test_m5_3.py`, so moving a weight to make a
#: favourite question win takes two coordinated edits and a documented reason.
WEIGHTS: dict[str, float] = {
    "relevance": 0.30,
    "consequence": 0.25,
    "uncertainty": 0.20,
    "obtainable": 0.15,
    "effort": 0.25,          # subtracted, not added
}

#: A consequence is a fork width and a stake. Full width is worth
#: `CONSEQUENCE_FORK`; an irreversible decision adds `CONSEQUENCE_IRREVERSIBLE`
#: on top. Reversible + full fork = 0.60; irreversible + full fork = 1.00;
#: irreversible + one-of-three fork = 0.47.
CONSEQUENCE_FORK = 0.60
CONSEQUENCE_IRREVERSIBLE = 0.40


class Mode(StrEnum):
    """How much the runner may do without a person in the loop."""

    MANUAL = "manual"
    COLLABORATIVE = "collaborative"
    BOUNDED_AUTONOMOUS = "bounded_autonomous"


#: What each mode promises, in the words a reader needs. Published in every
#: plan report so the mode on screen and the mode in the runner cannot differ.
MODE_MEANING: dict[Mode, str] = {
    Mode.MANUAL: "never dispatches; ranks and explains, and waits for a person",
    Mode.COLLABORATIVE: "proposes one question and dispatches only on a named approval",
    Mode.BOUNDED_AUTONOMOUS: "dispatches inside the declared budget and stops at the edge",
}


# --------------------------------------------------------------------------
# Declared relevance
# --------------------------------------------------------------------------

@dataclass(frozen=True)
class Declaration:
    """The one input a person declares: how much this bears on the objective.

    `basis` is required and length-checked for the same reason M5.2 requires an
    effort basis: a number with no sentence behind it is a number somebody
    liked, and the whole point of this module is that a reader can argue with
    the ranking.
    """

    relevance: float
    basis: str

    MIN_BASIS = 12

    def __post_init__(self) -> None:
        value = float(self.relevance)
        if not 0.0 <= value <= 1.0:
            raise invalid_operation(
                f"declared relevance {self.relevance!r} is outside 0..1; a "
                "relevance is a share of the notebook's purpose, not a score")
        if len(str(self.basis).strip()) < self.MIN_BASIS:
            raise invalid_operation(
                "a declared relevance needs a basis of at least "
                f"{self.MIN_BASIS} characters; {self.basis!r} is a placeholder, "
                "and a ranking whose top input is unexplained cannot explain "
                "the choice it produces")

    def as_json(self) -> dict[str, Any]:
        return {"value": float(self.relevance), "basis": str(self.basis)}


# --------------------------------------------------------------------------
# The question, as the ranker sees it
# --------------------------------------------------------------------------

@dataclass(frozen=True)
class QuestionView:
    """Exactly what ranking needs, from a live item or a committed record.

    Two constructors rather than one because the ranker is called from two
    places: the API ranks items it just admitted through M5.2's frontier, and a
    restarted runner ranks questions it read back from `frontier_questions`.
    Both must produce the same ordering, so both go through this shape.
    """

    frontier_id: str
    question: str
    decision_statement: str
    reversible: bool
    options: tuple[tuple[str, str], ...]          # (option_id, action)
    rivals: tuple[tuple[str, str], ...]           # (then_option, observation)
    epistemic_status: str
    #: (need_id, obtainable, authority) per declared evidence need.
    evidence_needs: tuple[tuple[str, str, str], ...]
    effort_hours: float
    effort_basis: str
    cheapest_first_step: str
    prerequisites_unmet: tuple[str, ...] = ()
    #: Need ids whose evidence is already in hand. Supplied by the runner from
    #: `frontier_evidence`, never by the caller: an evidence row that claims to
    #: satisfy a need is a stored observation, not an assertion in a request.
    needs_in_hand: tuple[str, ...] = ()

    @classmethod
    def from_item(cls, item: Any) -> "QuestionView":
        proposal = item.proposal
        return cls(
            frontier_id=item.frontier_id,
            question=proposal.question,
            decision_statement=proposal.decision.statement,
            reversible=bool(proposal.decision.reversible),
            options=tuple((option.option_id, option.action)
                          for option in proposal.decision.options),
            rivals=tuple((rival.then_option, rival.observation)
                         for rival in proposal.rival_outcomes),
            epistemic_status=proposal.target.epistemic_status,
            evidence_needs=tuple((need.need_id, need.obtainable, need.authority)
                                 for need in proposal.evidence_needs),
            effort_hours=float(proposal.effort.estimate_hours),
            effort_basis=proposal.effort.basis,
            cheapest_first_step=proposal.effort.cheapest_first_step,
            prerequisites_unmet=tuple(
                prerequisite.statement for prerequisite
                in proposal.prerequisites if not prerequisite.satisfied),
        )

    @classmethod
    def from_payload(cls, payload: dict[str, Any], *,
                     needs_in_hand: Iterable[str] = ()) -> "QuestionView":
        """Rebuild from the record `frontier_questions.payload` stores."""
        decision = payload["decision"]
        effort = payload["effort"]
        target = payload["target"]
        return cls(
            frontier_id=str(payload["frontier_id"]),
            question=str(payload["question"]),
            decision_statement=str(decision["statement"]),
            reversible=bool(decision["reversible"]),
            options=tuple((str(option["option_id"]), str(option["action"]))
                          for option in decision["options"]),
            rivals=tuple((str(rival["then_option"]), str(rival["observation"]))
                         for rival in payload["rival_outcomes"]),
            epistemic_status=str(target["epistemic_status"]),
            evidence_needs=tuple((str(need["need_id"]), str(need["obtainable"]),
                                  str(need["authority"]))
                                 for need in payload["evidence_needs"]),
            effort_hours=float(effort["estimate_hours"]),
            effort_basis=str(effort["basis"]),
            cheapest_first_step=str(effort["cheapest_first_step"]),
            prerequisites_unmet=tuple(
                str(prerequisite["statement"]) for prerequisite
                in payload.get("prerequisites") or []
                if not prerequisite.get("satisfied")),
            needs_in_hand=tuple(str(item) for item in needs_in_hand),
        )

    # -- measured inputs --------------------------------------------------

    @property
    def eligible(self) -> bool:
        """A question with an unmet prerequisite is not next; it is early."""
        return not self.prerequisites_unmet

    def consequence(self) -> tuple[float, str]:
        """Fork width, plus a stake for an irreversible decision."""
        offered = len(self.options)
        reachable = len({option_id for option_id, _ in self.rivals})
        width = (reachable / offered) if offered else 0.0
        fork = CONSEQUENCE_FORK * width
        stake = 0.0 if self.reversible else CONSEQUENCE_IRREVERSIBLE
        because = (
            f"{reachable} of {offered} offered actions are reachable "
            f"({width:.2f} x {CONSEQUENCE_FORK} = {fork:.3f})"
            + (f", plus {CONSEQUENCE_IRREVERSIBLE} because the decision is "
               "irreversible" if stake else
               ", and the decision is reversible so getting it wrong can be undone"))
        return fork + stake, because

    def uncertainty(self) -> tuple[float, str]:
        """One minus the target's standing in the repository's own order."""
        rank = O.rank(self.epistemic_status)
        span = max(len(O.EPISTEMIC) - 1, 1)
        value = 1.0 - (rank / span)
        return value, (f"the claim is {self.epistemic_status} at rank {rank} of "
                       f"{span}, so {value:.2f} of the question is still open")

    def obtainable(self) -> tuple[float, str]:
        """Per-need readiness, averaged. Four bands, each named in the sentence.

        The band for "obtainable, permitted, not yet collected" is the starting
        point for a freshly admitted question, so this term is flat until
        evidence actually arrives — and 0.35 rather than 0.6 because an
        uncollected need is the *gap*, not the achievement. Once a need's
        evidence is in hand it jumps to 1.0, which is what makes "we could finish
        this today" outrank "we could ask this someday".
        """
        needs = self.evidence_needs
        if not needs:
            return 0.0, "the question declares no evidence need"
        in_hand = set(self.needs_in_hand)
        total = 0.0
        bands: list[str] = []
        for need_id, obtainable, authority in needs:
            if obtainable != "yes":
                band, why = 0.0, "not obtainable"
            elif authority != "held":
                band, why = 0.3, "authority not held"
            elif need_id in in_hand:
                band, why = 1.0, "already in hand"
            else:
                band, why = 0.35, "gettable but not yet collected"
            total += band
            bands.append(f"{need_id}: {why}")
        value = total / len(needs)
        return value, (f"mean readiness {value:.2f} over {len(needs)} needs ("
                       + "; ".join(bands) + ")")

    def effort_term(self) -> tuple[float, str]:
        """Saturating discount: hours / (1 + hours)."""
        hours = max(float(self.effort_hours), 0.0)
        value = hours / (1.0 + hours)
        return value, (f"{hours:g}h of declared effort discounts "
                       f"{value:.3f} of the score; cheapest first step: "
                       f"{self.cheapest_first_step}")

    def stakes(self) -> str:
        """The sentence that makes the choice matter: if X then A, if Y then B.

        Built from the rivals rather than written by hand, so it cannot drift
        from the decision the item declares. Two rivals that select different
        actions are the fork; a question admitted by M5.2 has at least two.
        """
        actions = dict(self.options)
        chosen: list[tuple[str, str, str]] = []
        seen: set[str] = set()
        for option_id, observation in self.rivals:
            if option_id in seen or option_id not in actions:
                continue
            seen.add(option_id)
            chosen.append((observation, option_id, actions[option_id]))
            if len(chosen) == 2:
                break
        if len(chosen) < 2:
            return (f"answering it would settle {self.decision_statement!r}, "
                    "but its rivals do not reach two actions")
        (first_observation, first_option, first_action) = chosen[0]
        (second_observation, second_option, second_action) = chosen[1]
        return (f"if {first_observation.rstrip('.')} we would {first_action} "
                f"({first_option}); if {second_observation.rstrip('.')} we would "
                f"{second_action} ({second_option})")


# --------------------------------------------------------------------------
# The breakdown
# --------------------------------------------------------------------------

@dataclass(frozen=True)
class Component:
    """One named term of the score. Contributions are signed and add to it."""

    name: str
    raw: float
    weight: float
    contribution: float
    because: str

    def as_json(self) -> dict[str, Any]:
        return {
            "name": self.name,
            "raw": round(self.raw, 4),
            "weight": self.weight,
            "contribution": round(self.contribution, 6),
            "because": self.because,
        }


@dataclass(frozen=True)
class Ranked:
    """A question, its score, and every term that produced it."""

    view: QuestionView
    score: float
    components: tuple[Component, ...]

    @property
    def frontier_id(self) -> str:
        return self.view.frontier_id

    @property
    def question(self) -> str:
        return self.view.question

    def component(self, name: str) -> Component:
        for entry in self.components:
            if entry.name == name:
                return entry
        raise KeyError(name)

    def as_json(self) -> dict[str, Any]:
        return {
            "frontier_id": self.frontier_id,
            "question": self.question,
            "score": round(self.score, 6),
            "stakes": self.view.stakes(),
            "decision": self.view.decision_statement,
            "effort_hours": self.view.effort_hours,
            "cheapest_first_step": self.view.cheapest_first_step,
            "components": [entry.as_json() for entry in self.components],
        }


def score(view: QuestionView, declaration: Declaration) -> Ranked:
    """Score one question, term by term. The contributions are the score.

    Summing them is not a convenience: the test asserts the sum, which is what
    makes the breakdown an explanation rather than a decoration.
    """
    consequence, consequence_because = view.consequence()
    uncertainty, uncertainty_because = view.uncertainty()
    obtainable, obtainable_because = view.obtainable()
    effort_raw, effort_because = view.effort_term()

    components = (
        Component("relevance", float(declaration.relevance),
                  WEIGHTS["relevance"],
                  WEIGHTS["relevance"] * float(declaration.relevance),
                  f"declared: {declaration.basis}"),
        Component("consequence", consequence, WEIGHTS["consequence"],
                  WEIGHTS["consequence"] * consequence, consequence_because),
        Component("uncertainty", uncertainty, WEIGHTS["uncertainty"],
                  WEIGHTS["uncertainty"] * uncertainty, uncertainty_because),
        Component("obtainable", obtainable, WEIGHTS["obtainable"],
                  WEIGHTS["obtainable"] * obtainable, obtainable_because),
        Component("effort", effort_raw, -WEIGHTS["effort"],
                  -WEIGHTS["effort"] * effort_raw, effort_because),
    )
    total = sum(entry.contribution for entry in components)
    return Ranked(view=view, score=total, components=components)


def rank(pairs: Iterable[tuple[QuestionView, Declaration]]) -> list[Ranked]:
    """Score and order. Ties break on the frontier id, so order is reproducible.

    An ineligible question is *not* silently dropped: it sorts last and says
    which prerequisite is unmet, because "not next" and "not asked" are
    different, and a report that hides the difference is the failure M5.2's
    inactive list exists to prevent.
    """
    scored = [score(view, declaration) for view, declaration in pairs]
    return sorted(scored, key=lambda entry: (
        0 if entry.view.eligible else 1,
        -round(entry.score, 9),
        entry.frontier_id,
    ))


def explain(chosen: Ranked, runner_up: Ranked | None = None) -> str:
    """Why this question is next, in terms a reader can check.

    Three sentences, and each earns its place: what would change if we learned
    it (the fork), what it beat and by how much (the margin, with the terms that
    produced it), and what it costs to start (the cheapest first step, which is
    the thing a person actually weighs against the fork).
    """
    if runner_up is None:
        opening = (f"next is {chosen.frontier_id}, the only eligible question, "
                   f"scoring {chosen.score:.3f}.")
    else:
        margin = chosen.score - runner_up.score
        differences = []
        for entry in chosen.components:
            other = runner_up.component(entry.name)
            delta = entry.contribution - other.contribution
            if abs(delta) >= 0.005:
                differences.append(
                    f"{entry.name} {entry.contribution:+.3f} vs "
                    f"{other.contribution:+.3f} ({delta:+.3f})")
        opening = (
            f"next is {chosen.frontier_id}, scoring {chosen.score:.3f} against "
            f"{runner_up.frontier_id} at {runner_up.score:.3f}: a margin of "
            f"{margin:.3f} from " + (", ".join(differences) or "no single term")
            + ".")
    return (
        f"{opening} It matters because {chosen.view.stakes()}. "
        f"It costs {chosen.view.effort_hours:g}h to reach a first answer "
        f"({chosen.view.cheapest_first_step}), and the least it can resolve is "
        f"{chosen.view.decision_statement!r}.")


# --------------------------------------------------------------------------
# Modes and the bounded budget
# --------------------------------------------------------------------------

@dataclass(frozen=True)
class FrontierBudget:
    """What an autonomous runner may spend, in two independent dimensions.

    `max_dispatches` bounds how many questions may be started; `max_cost`
    bounds the money committed to them. Either alone is a hole: a count lets one
    question consume the allowance, and a cost lets a hundred free questions
    run. Both are checked before every dispatch.
    """

    max_dispatches: int
    max_cost_microusd: int

    def __post_init__(self) -> None:
        if int(self.max_dispatches) < 0:
            raise invalid_operation("a frontier budget cannot allow negative dispatches")
        if int(self.max_cost_microusd) < 0:
            raise invalid_operation("a frontier budget cannot allow negative cost")

    def as_json(self) -> dict[str, int]:
        return {"max_dispatches": int(self.max_dispatches),
                "max_cost_microusd": int(self.max_cost_microusd)}


@dataclass(frozen=True)
class Plan:
    mode: Mode
    budget: FrontierBudget

    def as_json(self) -> dict[str, Any]:
        return {"mode": str(self.mode), "meaning": MODE_MEANING[self.mode],
                "budget": self.budget.as_json()}


HOLD = "hold"
PROPOSE = "propose"
DISPATCH = "dispatch"
STOP = "stop"


@dataclass(frozen=True)
class Choice:
    """What the policy decided, and what it is waiting for.

    `explanation` is filled whenever there is an eligible question, including in
    manual mode: the point of ranking in a mode that never acts is that the
    person it waits for can see the reasoning.
    """

    kind: str
    mode: str
    frontier_id: str | None
    because: str
    awaiting: str | None = None
    explanation: str | None = None
    remaining: str | None = None
    #: The typed reason a `stop` carries, set here rather than parsed out of
    #: `because` downstream. The trace's `stop_reason` column comes from this
    #: field, so a reader can never see a stop whose reason was inferred.
    stop_reason: str | None = None

    def as_json(self) -> dict[str, Any]:
        return {
            "kind": self.kind,
            "mode": self.mode,
            "frontier_id": self.frontier_id,
            "because": self.because,
            "awaiting": self.awaiting,
            "explanation": self.explanation,
            "remaining_question": self.remaining,
            "stop_reason": self.stop_reason,
        }


def decide(plan: Plan, ranked: Sequence[Ranked], *, dispatches: int,
           spent_microusd: int, cost_microusd: int,
           approved_by: str | None = None) -> Choice:
    """Turn a ranking into one policy decision.

    Order is fixed and stated once: eligibility is the ranker's business, the
    mode decides whether *anything* may run, the budget decides whether *this*
    may run, and only then is a question chosen. Checking the budget before the
    mode would let a manual plan report `budget_exhausted` and hide the fact
    that manual never dispatches at all.
    """
    if not ranked:
        return Choice(STOP, str(plan.mode), None,
                      "no eligible question: every open question is blocked, "
                      "answered, in flight or waiting in the inbox",
                      remaining=None, stop_reason="no_eligible_question")
    head = ranked[0]
    tail = ranked[1] if len(ranked) > 1 else None
    stated = explain(head, tail)

    if plan.mode is Mode.MANUAL:
        return Choice(HOLD, str(plan.mode), head.frontier_id,
                      "manual mode never dispatches; the ranking is advice and "
                      "the choice is a person's", awaiting="human",
                      explanation=stated, remaining=head.question,
                      stop_reason="mode_manual")

    if dispatches >= plan.budget.max_dispatches:
        return Choice(
            STOP, str(plan.mode), head.frontier_id,
            f"budget exhausted: {dispatches} of {plan.budget.max_dispatches} "
            "dispatches already started", explanation=stated,
            remaining=head.question, stop_reason="budget_exhausted")

    if spent_microusd + cost_microusd > plan.budget.max_cost_microusd:
        return Choice(
            STOP, str(plan.mode), head.frontier_id,
            f"budget exhausted: {spent_microusd} microusd committed and "
            f"{cost_microusd} more would exceed the declared "
            f"{plan.budget.max_cost_microusd}", explanation=stated,
            remaining=head.question, stop_reason="budget_exhausted")

    if plan.mode is Mode.COLLABORATIVE and not (approved_by or "").strip():
        return Choice(PROPOSE, str(plan.mode), head.frontier_id,
                      "collaborative mode proposes one question and waits for a "
                      "named approval before reserving anything", awaiting="approval",
                      explanation=stated, remaining=head.question,
                      stop_reason="awaiting_approval")

    because = (f"{plan.mode} may dispatch: {dispatches} of "
               f"{plan.budget.max_dispatches} dispatches used and "
               f"{spent_microusd} of {plan.budget.max_cost_microusd} microusd "
               f"committed, with {cost_microusd} needed for this one")
    if plan.mode is Mode.COLLABORATIVE:
        because = f"approved by {(approved_by or '').strip()}; " + because
    return Choice(DISPATCH, str(plan.mode), head.frontier_id, because,
                  explanation=stated, remaining=head.question)


__all__ = [
    "Choice", "Component", "CONSEQUENCE_FORK", "CONSEQUENCE_IRREVERSIBLE",
    "DISPATCH", "Declaration", "FrontierBudget", "HOLD", "MODE_MEANING", "Mode",
    "PROPOSE", "Plan", "QuestionView", "Ranked", "STOP", "WEIGHTS", "decide",
    "explain", "rank", "score",
]
