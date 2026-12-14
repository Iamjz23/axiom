"""One authored service-order exercise; not a release decision or field evidence.

The practice service binds the stage, solver result, graph and evidence revision.
Only issue the initial brief before prediction. Relations and a disconfirming
check belong to the response after a revised answer, never the source cards.
"""

from __future__ import annotations

from dataclasses import asdict, dataclass
from hashlib import sha256
import json
from typing import Literal, TypedDict

from . import grounding

SourceId = Literal["B1", "B2", "B3", "B4", "B5"]
Relation = Literal["supports", "contradicts", "insufficient", "out_of_scope"]


class BikeExcerpt(TypedDict):
    id: SourceId
    label: str
    quote: str


class BikeSupport(TypedDict):
    id: SourceId
    relation: Relation


@dataclass(frozen=True)
class _Source:
    id: SourceId
    label: str
    quote: str


_BRIEF = (
    _Source("B1", "Pickup log", "Service order #4 missed its pickup. Six orders were booked."),
    _Source("B2", "Supervisor", "I think we ran out of technician time. We should add another shift."),
)
_REVEAL = (
    _Source("B3", "Inspection log",
            "#1 failed its first check and passed the recheck. Both attempts were booked: "
            "120 technician seconds and 30 inspector seconds each."),
    _Source("B4", "Before the joint check",
            "#4 finished diagnosis with 360 technician seconds and 0 inspector seconds left. "
            "The check needs 120 technician seconds and 30 inspector seconds together."),
    _Source("B5", "Release rule",
            "For a safety inspection, a qualified inspector's authorization is required before release."),
)

# These are authored relations to the specific cause of the stop. A policy
# statement cannot tell us whether a particular authorization was granted.
_RULES: dict[str, dict[SourceId, Relation]] = {
    "technician": {"B4": "contradicts"},
    "inspector": {"B3": "supports", "B4": "supports"},
    "authorization": {},
    "cannot_tell": {},
}
_CHECK = (
    "Match both #1 bookings to the inspector's log. With authorization unchanged, "
    "would #4 still stop if the inspector had 30 more seconds?"
)
BIKE_EVIDENCE_REVISION = sha256(json.dumps({
    "version": "bike-inspection/1",
    "brief": [asdict(source) for source in _BRIEF],
    "reveal": [asdict(source) for source in _REVEAL],
    "rules": _RULES,
    "out_of_scope": ["B5"],
    "check": _CHECK,
}, sort_keys=True, separators=(",", ":")).encode("utf-8")).hexdigest()


def bike_excerpts(revealed: bool) -> list[BikeExcerpt]:
    if type(revealed) is not bool:
        raise ValueError("An explicit practice stage is required.")
    packet = _BRIEF + _REVEAL if revealed else _BRIEF
    permitted = {
        (BIKE_EVIDENCE_REVISION, s.id): grounding.Excerpt(s.quote, 0, len(s.quote)) for s in packet
    }
    issued: list[BikeExcerpt] = []
    for item in packet:
        status, anchor = grounding.verify_candidate(permitted, BIKE_EVIDENCE_REVISION, item.id, item.quote)
        if status != "matched" or not anchor or anchor.start != 0 or anchor.end != len(item.quote):
            raise ValueError("The service-order packet is incomplete.")
        issued.append({"id": item.id, "label": item.label, "quote": item.quote})
    return issued


def _rule(cause: str) -> dict[SourceId, Relation]:
    if not isinstance(cause, str) or cause not in _RULES:
        raise ValueError("Choose a cause or explicitly say you cannot tell.")
    return _RULES[cause]


def bike_support(cause: str) -> list[BikeSupport]:
    """Use the complete issued pair, not a supervisor's guess or a rule alone."""
    rule = _rule(cause)
    return [
        {"id": row["id"], "relation": "out_of_scope" if row["id"] == "B5" else rule.get(row["id"], "insufficient")}
        for row in bike_excerpts(True)
    ]


def bike_next_check(cause: str) -> str:
    _rule(cause)
    return _CHECK
