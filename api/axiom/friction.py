"""D-72: a friction record, its information purchase, and three alternatives.

The field manual asks an operator to write down friction as a record rather than
a complaint: who was hit, on which case, doing what, with what consequence, who
paid for it, against which source version, at what time, how it was observed,
and which rival explanation is still standing.

From that record the operator does not jump to a fix. First it buys information:
the question, who can answer it, what the evidence costs, which outcomes are
possible and what each would swing, and the next action. Then it writes three
alternatives - an upstream artifact, a human routing rule and an AI-assisted
step - each with a trigger, an owner, the handoff and the resource it needs.

Resources an alternative needs are written as assumptions with their unknowns listed: this
module cannot know a team's staff, budget or tooling, so it never asserts them.

Everything here is data plus validation: no model call. Schema 35 persists the
record and its purchases through `store`; this module stays importable without
FastAPI so a test, a route and the web panel read the same rules.
"""

from __future__ import annotations

import re
from dataclasses import dataclass, field, replace
from datetime import datetime
from typing import Any, Iterable, Literal, Mapping, Sequence

OBSERVATION_TYPES = ("observed", "reported", "assumed", "measured")
ALTERNATIVE_KINDS = ("upstream_artifact", "human_routing", "ai_assisted")
# Handbook "Turn a friction report into a testable opportunity", step 1: where the cost lands.
COST_CATEGORIES = (
    "avoidable_rework",
    "waiting",
    "unserved_demand",
    "compliance_hold",
    "discretionary_preference",
)
INCIDENT_KINDS = ("buyer", "incident")
ISO_DATE = re.compile(r"^\d{4}-\d{2}-\d{2}(?:[T ]\d{2}:\d{2}(?::\d{2})?(?:Z|[+-]\d{2}:?\d{2})?)?$")


class FrictionError(ValueError):
    """A record, a purchase or an alternative is not inspectable as written."""


def _text(value: Any, name: str, *, limit: int = 1000) -> str:
    if not isinstance(value, str) or not value.strip():
        raise FrictionError(f"{name} is empty")
    if any("\ud800" <= character <= "\udfff" for character in value):
        raise FrictionError(f"{name} contains an unpaired surrogate")
    if len(value) > limit:
        raise FrictionError(f"{name} is longer than {limit} characters")
    return value.strip()


@dataclass(frozen=True)
class FrictionRecord:
    """One dated observation of friction, with its rival still named."""

    actor: str
    case: str
    task: str
    consequence: str
    who_paid: str
    source_version: str
    event_time: str
    observation_type: Literal["observed", "reported", "assumed", "measured"]
    possible_rival: str
    # Step 1 (all optional: a record written before schema 37 states none of them, and the
    # packet then lists what is missing instead of inventing it).
    cost_category: str | None = None
    # An observed denominator, "six of 28 eligible requests last month".
    observed_numerator: int | None = None
    observed_denominator: int | None = None
    observed_period: str | None = None
    # Repeated mentions of one buyer or one incident link to the same reference so they are
    # not counted as independent demand.
    incident_ref: str | None = None
    incident_kind: str | None = None

    def __post_init__(self) -> None:
        for name in (
            "actor",
            "case",
            "task",
            "consequence",
            "who_paid",
            "source_version",
            "possible_rival",
        ):
            _text(getattr(self, name), name)
        if self.observation_type not in OBSERVATION_TYPES:
            raise FrictionError(
                f"observation_type must be one of {OBSERVATION_TYPES}, not {self.observation_type!r}"
            )
        if not ISO_DATE.match(self.event_time.strip()):
            raise FrictionError("event_time is not an ISO date or timestamp")
        try:
            datetime.fromisoformat(self.event_time.replace("Z", "+00:00"))
        except ValueError as invalid:
            raise FrictionError("event_time is not a real date") from invalid
        if self.cost_category is not None and self.cost_category not in COST_CATEGORIES:
            raise FrictionError(f"cost_category must be one of {COST_CATEGORIES}, not {self.cost_category!r}")
        parts = (self.observed_numerator, self.observed_denominator, self.observed_period)
        if any(part is not None for part in parts):
            if any(part is None for part in parts):
                raise FrictionError(
                    "an observed denominator names its numerator, denominator and period together"
                )
            for name in ("observed_numerator", "observed_denominator"):
                value = getattr(self, name)
                if not isinstance(value, int) or isinstance(value, bool) or value < 0:
                    raise FrictionError(f"{name} must be a non-negative integer")
            if self.observed_denominator < 1:  # type: ignore[operator]
                raise FrictionError("observed_denominator must be at least 1")
            if self.observed_numerator > self.observed_denominator:  # type: ignore[operator]
                raise FrictionError("observed_numerator cannot exceed observed_denominator")
            _text(self.observed_period, "observed_period", limit=200)
        if self.incident_ref is not None:
            _text(self.incident_ref, "incident_ref", limit=200)
            if self.incident_kind is not None and self.incident_kind not in INCIDENT_KINDS:
                raise FrictionError(f"incident_kind must be one of {INCIDENT_KINDS}")
        elif self.incident_kind is not None:
            raise FrictionError("incident_kind needs an incident_ref to link to")

    @property
    def incident_key(self) -> tuple[str, str] | None:
        """The identity repeated mentions share; None when the mention stands alone."""
        if self.incident_ref is None:
            return None
        return (self.incident_kind or "incident", " ".join(self.incident_ref.casefold().split()))

    def gaps(self) -> list[str]:
        """What the record does not yet say, listed rather than guessed."""
        missing = []
        if self.cost_category is None:
            missing.append("Where the cost lands (cost category) is not stated.")
        if self.observed_denominator is None:
            missing.append("No observed denominator is stated, so the size of the friction is unknown.")
        if self.incident_ref is None:
            missing.append(
                "Not linked to a buyer or incident: it counts as its own independent mention."
            )
        return missing

    def to_dict(self) -> dict[str, Any]:
        return {
            "actor": self.actor,
            "case": self.case,
            "task": self.task,
            "consequence": self.consequence,
            "who_paid": self.who_paid,
            "source_version": self.source_version,
            "event_time": self.event_time,
            "observation_type": self.observation_type,
            "possible_rival": self.possible_rival,
            "cost_category": self.cost_category,
            "observed_numerator": self.observed_numerator,
            "observed_denominator": self.observed_denominator,
            "observed_period": self.observed_period,
            "incident_ref": self.incident_ref,
            "incident_kind": (self.incident_kind or "incident") if self.incident_ref else None,
        }

    @classmethod
    def from_dict(cls, payload: Mapping[str, Any]) -> "FrictionRecord":
        return cls(
            actor=str(payload.get("actor", "")),
            case=str(payload.get("case", "")),
            task=str(payload.get("task", "")),
            consequence=str(payload.get("consequence", "")),
            who_paid=str(payload.get("who_paid", "")),
            source_version=str(payload.get("source_version", "")),
            event_time=str(payload.get("event_time", "")),
            observation_type=str(payload.get("observation_type", "")),  # type: ignore[arg-type]
            possible_rival=str(payload.get("possible_rival", "")),
            cost_category=payload.get("cost_category"),
            observed_numerator=payload.get("observed_numerator"),
            observed_denominator=payload.get("observed_denominator"),
            observed_period=payload.get("observed_period"),
            incident_ref=payload.get("incident_ref"),
            incident_kind=payload.get("incident_kind"),
        )


@dataclass(frozen=True)
class CandidateOutcome:
    """One possible answer, what it would swing and how it changes the next action.

    The probability is optional: an estimate is deferred until evidence supports it, and a
    purchase without one is still shown, with the answerer, the evidence cost and what each
    answer would change.
    """

    outcome: str
    probability_bps: int | None = None
    decision_swing_cents: int | None = None
    changes_next_action: str | None = None

    def __post_init__(self) -> None:
        _text(self.outcome, "candidate outcome")
        if self.probability_bps is not None:
            if isinstance(self.probability_bps, bool) or not isinstance(self.probability_bps, int):
                raise FrictionError("probability_bps must be an integer")
            if not 0 <= self.probability_bps <= 10_000:
                raise FrictionError("probability_bps must be 0..10000")
        if self.decision_swing_cents is not None and (
            isinstance(self.decision_swing_cents, bool) or not isinstance(self.decision_swing_cents, int)
        ):
            raise FrictionError("decision_swing_cents must be an integer")
        if self.changes_next_action is not None:
            _text(self.changes_next_action, "changes_next_action")


@dataclass(frozen=True)
class InformationPurchase:
    """The next question worth buying, with its cost and its possible answers.

    Probabilities are not forced. When every candidate states one (and a swing), they are the
    operator's stated prior, not a measurement, and the expected value is the
    probability-weighted absolute swing minus the evidence cost. When none does, the purchase
    is shown with its answerer, evidence cost, candidate outcomes and how each answer changes
    the next action, and its expected value is not computed.
    """

    question: str
    answerer: str
    evidence_cost_minutes: int
    loaded_rate_cents_per_hour: int
    candidate_outcomes: Sequence[CandidateOutcome]
    next_action: str

    def __post_init__(self) -> None:
        _text(self.question, "question")
        _text(self.answerer, "answerer")
        _text(self.next_action, "next_action")
        if not isinstance(self.evidence_cost_minutes, int) or self.evidence_cost_minutes <= 0:
            raise FrictionError("evidence_cost_minutes must be a positive integer")
        if not isinstance(self.loaded_rate_cents_per_hour, int) or self.loaded_rate_cents_per_hour < 0:
            raise FrictionError("loaded_rate_cents_per_hour must be a non-negative integer")
        outcomes = list(self.candidate_outcomes)
        if not outcomes:
            raise FrictionError("candidate_outcomes is empty")
        if len({item.outcome for item in outcomes}) != len(outcomes):
            raise FrictionError("candidate outcomes repeat an outcome")
        stated = [item.probability_bps is not None for item in outcomes]
        if any(stated) and not all(stated):
            raise FrictionError(
                "state a probability for every candidate outcome or for none; a partial prior is not a distribution"
            )
        if all(stated):
            if sum(item.probability_bps for item in outcomes) != 10_000:  # type: ignore[misc]
                raise FrictionError("candidate probabilities must sum to 10000 bps")
            if any(item.decision_swing_cents is None for item in outcomes):
                raise FrictionError("a stated probability needs the decision swing it weights")

    @property
    def probabilities_stated(self) -> bool:
        return all(item.probability_bps is not None for item in self.candidate_outcomes)

    @property
    def evidence_cost_cents(self) -> int:
        return round(self.evidence_cost_minutes * self.loaded_rate_cents_per_hour / 60)

    @property
    def expected_value_cents(self) -> int | None:
        if not self.probabilities_stated:
            return None
        expected_swing = sum(
            item.probability_bps * abs(item.decision_swing_cents)  # type: ignore[operator]
            for item in self.candidate_outcomes
        ) / 10_000
        return round(expected_swing) - self.evidence_cost_cents

    def to_dict(self) -> dict[str, Any]:
        return {
            "question": self.question,
            "answerer": self.answerer,
            "evidence_cost_minutes": self.evidence_cost_minutes,
            "evidence_cost_cents": self.evidence_cost_cents,
            "loaded_rate_cents_per_hour": self.loaded_rate_cents_per_hour,
            "candidate_outcomes": [
                {
                    "outcome": item.outcome,
                    "probability_bps": item.probability_bps,
                    "decision_swing_cents": item.decision_swing_cents,
                    "changes_next_action": item.changes_next_action,
                }
                for item in self.candidate_outcomes
            ],
            "next_action": self.next_action,
            "probability_status": "stated" if self.probabilities_stated else "deferred",
            "probability_note": (
                "Probabilities are the operator's stated prior, not a measurement."
                if self.probabilities_stated
                else "Probabilities deferred. No sensitivity computed; questions can still separate actions."
            ),
            "expected_value_cents": self.expected_value_cents,
        }


def prioritise(purchases: Iterable[InformationPurchase]) -> list[dict[str, Any]]:
    """Historical absolute-swing sensitivity, not decision priority or financial value.

    A purchase whose expected value is negative stays on the list with its rank:
    "do not buy this yet" is a decision, not a missing row. A purchase that defers its
    probabilities ranks after every one that states them (nothing here guesses an expected
    value), cheapest evidence first.
    """
    rows = list(purchases)
    for purchase in rows:
        purchase.__post_init__()
    ordered = sorted(
        rows,
        key=lambda item: (
            item.expected_value_cents is None,
            -(item.expected_value_cents or 0),
            item.evidence_cost_cents,
            item.question,
        ),
    )
    return [
        {"rank": index + 1, **purchase.to_dict()}
        for index, purchase in enumerate(ordered)
    ]


def independent_demand(records: Iterable[Mapping[str, Any]]) -> dict[str, Any]:
    """Count mentions apart from independent incidents.

    Repeated mentions linked to one buyer or incident are one demand signal, not several: the
    five complaints one buyer made about one stalled invoice are one incident. A mention with
    no link stands alone as its own incident. Each record is a `FrictionRecord.to_dict()`
    (with an `id`).
    """
    groups: dict[tuple[str, str], list[Mapping[str, Any]]] = {}
    solo = 0
    for record in records:
        ref = record.get("incident_ref")
        if ref:
            key = (str(record.get("incident_kind") or "incident"), " ".join(str(ref).casefold().split()))
            groups.setdefault(key, []).append(record)
        else:
            solo += 1
    by_category: dict[str, int] = {}
    mentions = solo + sum(len(members) for members in groups.values())
    for members in groups.values():
        category = members[0].get("cost_category") or "uncategorised"
        by_category[category] = by_category.get(category, 0) + 1
    return {
        "mentions": mentions,
        "independent_incidents": solo + len(groups),
        "linked_incidents": [
            {"kind": kind, "ref": members[0]["incident_ref"], "mentions": len(members)}
            for (kind, _), members in groups.items()
        ],
        "unlinked_mentions": solo,
        "linked_incidents_by_cost_category": by_category,
        "note": (
            "Mentions linked to one buyer or incident count once; an unlinked mention counts as "
            "its own, so link repeats before reading this as demand."
        ),
    }


@dataclass(frozen=True)
class Alternative:
    """One of the three ways to remove the friction, with its operating facts."""

    kind: Literal["upstream_artifact", "human_routing", "ai_assisted"]
    title: str
    summary: str
    trigger: str
    owner: str
    handoff: str
    resource: str
    # What this alternative takes for granted that nothing in the record establishes. The
    # generator cannot know a team's staff, budget or tooling, so every resource line is an
    # assumption to check, never a fact.
    unknowns: tuple[str, ...] = ()
    resource_status: str = "assumption"

    def __post_init__(self) -> None:
        if self.kind not in ALTERNATIVE_KINDS:
            raise FrictionError(f"unknown alternative kind {self.kind!r}")
        for name in ("title", "summary", "trigger", "owner", "handoff", "resource"):
            _text(getattr(self, name), f"{self.kind}.{name}")

    def to_dict(self) -> dict[str, Any]:
        return {
            "kind": self.kind,
            "title": self.title,
            "summary": self.summary,
            "trigger": self.trigger,
            "owner": self.owner,
            "handoff": self.handoff,
            "resource": self.resource,
            "resource_status": self.resource_status,
            "unknowns": list(self.unknowns),
        }


def generate_alternatives(record: FrictionRecord) -> tuple[Alternative, Alternative, Alternative]:
    """Write the three alternatives the field manual asks for.

    Generated, deterministic and tied to the record: each trigger names this
    record's case or task, so a template cannot be pasted onto another friction.
    """
    # The record fields allow 500 characters; a sentence that repeats both would
    # exceed the 1,000-character alternative contract. Clip only the generated
    # prose; the stored record keeps the full text.
    record = replace(
        record,
        case=record.case[:350],
        task=record.task[:350],
        actor=record.actor[:200],
    )
    upstream = Alternative(
        kind="upstream_artifact",
        title=f"Fix the artifact before {record.task}",
        summary=(
            f"The missing or ambiguous artifact for {record.case} is produced upstream, "
            f"so {record.actor} never has to recover it under time pressure."
        ),
        trigger=f"When {record.case} reaches {record.task} without the field it needs",
        owner=f"The role that produces the artifact for {record.case}",
        handoff=(
            f"The completed artifact crosses to {record.actor} with the missing field and "
            "its source version named."
        ),
        resource=(
            "Assumption, not verified: one template change and a review of the first ten "
            "artifacts. Whether the upstream owner has time for it is unknown."
        ),
        unknowns=("The upstream owner's available time.", "Who may change the template."),
    )
    routing = Alternative(
        kind="human_routing",
        title=f"Route the exception to the owner of {record.case}",
        summary=(
            f"When {record.task} hits this friction, the case goes to a named owner with "
            "the evidence and the decision, instead of being absorbed silently."
        ),
        trigger=f"When {record.task} fails or stalls for {record.case}",
        owner=f"The accountable owner of {record.case}",
        handoff=(
            f"{record.actor} hands over the case, the observation ({record.observation_type}) "
            "and the decision still to be made."
        ),
        resource=(
            "Assumption, not verified: one named routing rule and a response window. Whether "
            "the owner has the time, and whether they accept the case, is unknown."
        ),
        unknowns=("Whether the named owner can absorb the routed cases.", "The response window the buyer needs."),
    )
    assisted = Alternative(
        kind="ai_assisted",
        title="Draft the recovery with a reviewer on the hook",
        summary=(
            f"An assistant drafts the next step for {record.case}; a reviewer with the "
            f"authority of {record.actor} accepts or rejects it with a reason."
        ),
        trigger=(
            f"When {record.task} hits this friction for {record.case} again and a reviewer is "
            "available to decide"
        ),
        owner=f"The reviewer who accepts the draft for {record.case}",
        handoff=(
            "The assistant proposes; the reviewer records accepted, edited or rejected "
            "with the evidence that changed it."
        ),
        resource=(
            "Assumption, not verified: one reviewed prompt and a sample of ten accepted cases. "
            "Whether a provider budget exists, and whether the source may be sent to a "
            "provider, is unknown."
        ),
        unknowns=(
            "Whether any provider budget is reserved.",
            "Whether the source data may be sent to a model provider.",
            "Whether a reviewer is available.",
        ),
    )
    alternatives = (upstream, routing, assisted)
    for alternative in alternatives:
        alternative.__post_init__()
    if [item.kind for item in alternatives] != list(ALTERNATIVE_KINDS):
        raise FrictionError("the three alternatives are not the requested kinds")
    return alternatives


def _label(text: str | None) -> str:
    """Only normalize spelling conventions, never infer action meaning from prose."""
    return " ".join((text or "").casefold().split()).rstrip(".!? ").strip()


def _decision_reason(purchase: dict[str, Any]) -> str:
    # Unknown probabilities remain possible. Only an explicit zero rules a row out.
    answers = [item for item in purchase["candidate_outcomes"] if item["probability_bps"] != 0]
    names = [_label(item["outcome"]) for item in answers]
    if len(answers) < 2 or not all(names) or len(set(names)) < len(names):
        return "not_enough_outcomes"
    actions = [_label(item["changes_next_action"]) for item in answers]
    if not all(actions):
        return "incomplete_actions"
    return "different_actions" if len(set(actions)) > 1 else "same_action"


def decision_order(record: FrictionRecord, ranked: list[dict[str, Any]]) -> dict[str, Any]:
    """Reference legacy sensitivity ranks without using the swing as information value.

    A compliance hold is typed at record level, not attached to any one question.
    Data quality is not supplied per question, so no reliability score is invented.
    """
    rows = [(item, _decision_reason(item)) for item in ranked]

    def priority(row: tuple[dict[str, Any], str]) -> tuple:
        item, reason = row
        return (
            reason != "different_actions",
            item["evidence_cost_cents"],
            _label(item["question"]),
            _label(item["answerer"]),
            _label(item["next_action"]),
            sorted((_label(o["outcome"]), _label(o["changes_next_action"])) for o in item["candidate_outcomes"]),
        )

    return {
        "version": "decision-order/1",
        "authority_first": record.cost_category == "compliance_hold",
        "entries": [
            {"legacy_rank": item["rank"], "reason": reason}
            for item, reason in sorted(rows, key=priority)
        ],
    }


def friction_packet(record: FrictionRecord, purchases: Iterable[InformationPurchase]) -> dict[str, Any]:
    """The whole D-72 record: friction, ranked information, three alternatives."""
    alternatives = generate_alternatives(record)
    ranked = prioritise(purchases)
    return {
        "friction": record.to_dict(),
        "gaps": record.gaps(),
        "information_purchases": ranked,
        "decision_order": decision_order(record, ranked),
        "alternatives": [item.to_dict() for item in alternatives],
        "human_steps": [
            "Interview the actor and the person who paid; mark the observation type honestly.",
            "Have the answerer confirm the evidence cost before buying the information.",
            "Choose one alternative and record its trigger, owner, handoff and resource in the next review.",
        ],
    }


# decision-order/2 is opt-in. Saved sensitivity packets keep decision-order/1.
@dataclass(frozen=True)
class RivalAnswer:
    rival: str
    observation: str | None
    action: str | None
    role: str
    target: str
    probability_bps: int | None = None


@dataclass(frozen=True)
class ActionQuestion:
    key: str
    answerer: str
    answers: tuple[RivalAnswer, ...]
    burden_minutes: int | None = None


def decision_order_v2(questions: Iterable[ActionQuestion], *, authority_required: bool) -> tuple[str, ...]:
    """Only distinguishable rival pairs change the order. No dollar proxy."""
    seen: set[str] = set()
    authority_available = False
    ranking = []
    for q in questions:
        cost = q.burden_minutes
        if (not q.key or q.key in seen or not q.answerer or
                cost is not None and (type(cost) is not int or cost < 0)):
            raise ValueError("Expected unique questions, answerers and valid known burdens.")
        seen.add(q.key)
        if len({a.rival for a in q.answers}) != len(q.answers):
            raise ValueError("A rival must make one prediction for this question.")
        active = []
        for a in q.answers:
            p = a.probability_bps
            if not a.rival or p is not None and (type(p) is not int or not 0 <= p <= 10_000):
                raise ValueError("Invalid rival or probability.")
            if p != 0 and a.observation and a.action and a.role and a.target:
                active.append((a.observation, (a.action, a.role, a.target)))
        # The observation itself must be enough to choose an action. Count
        # distinct rival pairs only after discarding ambiguous questions.
        actions = dict(active)
        if any(actions[obs] != action for obs, action in active):
            continue
        if q.key == "verify_authority":
            authority_available = True
            continue
        pairs = sum(obs != other and action != alternative
                    for i, (obs, action) in enumerate(active) for other, alternative in active[:i])
        if pairs:
            ranking.append((-pairs, cost is None, cost, q.key))
    if authority_required:
        return ("verify_authority",) if authority_available else ()
    return tuple(key for _, _, _, key in sorted(ranking))
