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

    def to_dict(self) -> dict[str, str]:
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
        )


@dataclass(frozen=True)
class CandidateOutcome:
    """One possible answer, its stated prior and what it would swing."""

    outcome: str
    probability_bps: int
    decision_swing_cents: int

    def __post_init__(self) -> None:
        _text(self.outcome, "candidate outcome")
        if not 0 <= self.probability_bps <= 10_000:
            raise FrictionError("probability_bps must be 0..10000")
        if not isinstance(self.decision_swing_cents, int):
            raise FrictionError("decision_swing_cents must be an integer")


@dataclass(frozen=True)
class InformationPurchase:
    """The next question worth buying, with its cost and its possible answers.

    The probabilities are the operator's stated prior, not a measurement; the
    receipt says so. Expected value is the probability-weighted absolute swing
    minus the evidence cost at the stated loaded rate.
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
        if sum(item.probability_bps for item in outcomes) != 10_000:
            raise FrictionError("candidate probabilities must sum to 10000 bps")

    @property
    def evidence_cost_cents(self) -> int:
        return round(self.evidence_cost_minutes * self.loaded_rate_cents_per_hour / 60)

    @property
    def expected_value_cents(self) -> int:
        expected_swing = sum(
            item.probability_bps * abs(item.decision_swing_cents)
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
                }
                for item in self.candidate_outcomes
            ],
            "next_action": self.next_action,
            "expected_value_cents": self.expected_value_cents,
        }


def prioritise(purchases: Iterable[InformationPurchase]) -> list[dict[str, Any]]:
    """Rank purchases by expected value, then by cheaper evidence.

    A purchase whose expected value is negative stays on the list with its rank:
    "do not buy this yet" is a decision, not a missing row.
    """
    rows = list(purchases)
    for purchase in rows:
        purchase.__post_init__()
    ordered = sorted(
        rows,
        key=lambda item: (-item.expected_value_cents, item.evidence_cost_cents, item.question),
    )
    return [
        {"rank": index + 1, **purchase.to_dict()}
        for index, purchase in enumerate(ordered)
    ]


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

    def __post_init__(self) -> None:
        if self.kind not in ALTERNATIVE_KINDS:
            raise FrictionError(f"unknown alternative kind {self.kind!r}")
        for name in ("title", "summary", "trigger", "owner", "handoff", "resource"):
            _text(getattr(self, name), f"{self.kind}.{name}")

    def to_dict(self) -> dict[str, str]:
        return {
            "kind": self.kind,
            "title": self.title,
            "summary": self.summary,
            "trigger": self.trigger,
            "owner": self.owner,
            "handoff": self.handoff,
            "resource": self.resource,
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
        resource="One template change and a review of the first ten artifacts; no new headcount.",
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
        resource="One named routing rule and a response window; the owner's existing time.",
    )
    assisted = Alternative(
        kind="ai_assisted",
        title="Draft the recovery with a reviewer on the hook",
        summary=(
            f"An assistant drafts the next step for {record.case}; a reviewer with the "
            f"authority of {record.actor} accepts or rejects it with a reason."
        ),
        trigger="When the same friction recurs and a reviewer is available to decide",
        owner=f"The reviewer who accepts the draft for {record.case}",
        handoff=(
            "The assistant proposes; the reviewer records accepted, edited or rejected "
            "with the evidence that changed it."
        ),
        resource="One reviewed prompt and a sample of ten accepted cases; the provider budget already reserved.",
    )
    alternatives = (upstream, routing, assisted)
    for alternative in alternatives:
        alternative.__post_init__()
    if [item.kind for item in alternatives] != list(ALTERNATIVE_KINDS):
        raise FrictionError("the three alternatives are not the requested kinds")
    return alternatives


def friction_packet(record: FrictionRecord, purchases: Iterable[InformationPurchase]) -> dict[str, Any]:
    """The whole D-72 record: friction, ranked information, three alternatives."""
    alternatives = generate_alternatives(record)
    return {
        "friction": record.to_dict(),
        "information_purchases": prioritise(purchases),
        "alternatives": [item.to_dict() for item in alternatives],
        "human_steps": [
            "Interview the actor and the person who paid; mark the observation type honestly.",
            "Have the answerer confirm the evidence cost before buying the information.",
            "Choose one alternative and record its trigger, owner, handoff and resource in the next review.",
        ],
    }
