"""Local, authored evidence for one synthetic AP decision, never a general fact checker.

practice_scope binds the exercise, policy, graph, solver and this packet's revision.
The practice service owns the stage transition: brief before prediction, new
excerpts after prediction, relations and next check only after a revised answer.
No client, provider or notebook text is accepted as a source of these facts.
"""

from __future__ import annotations

from collections.abc import Mapping
from dataclasses import asdict, dataclass
from hashlib import sha256
import json
from typing import Literal, TypedDict

from . import grounding, retrieval

SourceId = Literal["E1", "E2", "E3", "E4", "E5"]
Relation = Literal["supports", "contradicts", "insufficient", "out_of_scope"]


class PracticeExcerpt(TypedDict):
    id: SourceId
    label: str
    quote: str


class ClaimSupport(TypedDict):
    id: SourceId
    relation: Relation


@dataclass(frozen=True)
class _Source:
    id: SourceId
    label: str
    quote: str
    when: Literal["intake", "later"] = "intake"


_BRIEF = (
    _Source("E1", "Intake flag", "Friday intake: no matching PO found for this invoice."),
    _Source("E2", "Clerk's account", "I think the supplier left the PO number off the invoice."),
)
_REVEAL = (
    _Source("E3", "Original invoice", "The invoice footer shows PO 4821."),
    _Source("E4", "Extraction log", "At intake, the extracted PO field for this invoice was blank."),
    _Source("E5", "Manual lookup", "A later manual lookup found the order for PO 4821.", "later"),
)


@dataclass(frozen=True)
class _Rule:
    question: str
    needs_together: tuple[SourceId, ...] = ()
    contradicts: tuple[SourceId, ...] = ()


_CHECK = "Ask the AP reviewer to compare the footer, extracted PO and intake lookup with a known-good invoice."
_RULES = {
    "supplier": _Rule("Where did the visible PO first disappear?", contradicts=("E3",)),
    "extraction": _Rule("Was the PO already blank before lookup?", needs_together=("E3", "E4")),
    "lookup": _Rule("Did the right PO actually reach the original lookup?"),
    "cannot_tell": _Rule("Which step first lost or changed the PO?"),
}
AP_EVIDENCE_REVISION = sha256(json.dumps({
    "version": "ap-inspection/1",
    "brief": [asdict(source) for source in _BRIEF],
    "reveal": [asdict(source) for source in _REVEAL],
    "rules": {cause: asdict(rule) for cause, rule in _RULES.items()},
    "check": _CHECK,
}, sort_keys=True, separators=(",", ":")).encode("utf-8")).hexdigest()


def _retrieve(permitted: Mapping[tuple[str, str], grounding.Excerpt], query: str) -> tuple[_Source, ...]:
    """Rank only exact, issued, current-version excerpts. Rank never decides support."""
    approved: dict[str, _Source] = {}
    for source in (*_BRIEF, *_REVEAL):
        excerpt = permitted.get((AP_EVIDENCE_REVISION, source.id))
        if excerpt is None:
            continue
        status, anchor = grounding.verify_candidate(permitted, AP_EVIDENCE_REVISION, source.id, source.quote)
        # All five authored sources are entire statements. Neither a quoted
        # substring of a denial nor a duplicate can stand in for that version.
        if status == "matched" and anchor and anchor.start == 0 and anchor.end == len(excerpt.text):
            approved[source.id] = source
    ranked = retrieval.rank_spans(
        [{"excerpt_id": source.id, "quote": source.quote} for source in approved.values()], query
    )
    return tuple(approved[row["excerpt_id"]] for row in ranked[:3] if row["score"] > 0)


def _packet(revealed: bool) -> tuple[_Source, ...]:
    if type(revealed) is not bool:
        raise ValueError("The practice stage must be explicit.")
    # Two separate issuance windows. A later release does not displace the
    # original evidence from the learner's view. Display in chronological order.
    issued = []
    for window in ((_BRIEF, _REVEAL) if revealed else (_BRIEF,)):
        permitted = {
            (AP_EVIDENCE_REVISION, s.id): grounding.Excerpt(s.quote, 0, len(s.quote)) for s in window
        }
        matches = _retrieve(permitted, "PO")
        if set(matches) != set(window):
            raise ValueError("The practice evidence packet is incomplete.")
        issued.extend(window)
    return tuple(issued)


def ap_excerpts(revealed: bool) -> list[PracticeExcerpt]:
    return [{"id": s.id, "label": s.label, "quote": s.quote} for s in _packet(revealed)]


def _rule(cause: str) -> _Rule:
    if not isinstance(cause, str) or cause not in _RULES:
        raise ValueError("Choose a cause or explicitly say you cannot tell.")
    return _RULES[cause]


def _relations(cause: str, packet: tuple[_Source, ...]) -> list[ClaimSupport]:
    rule = _rule(cause)
    at_intake = {s.id for s in packet if s.when == "intake"}
    together = set(rule.needs_together).issubset(at_intake)
    rows: list[ClaimSupport] = []
    for source in packet:
        relation: Relation = "insufficient"
        if source.when != "intake":
            relation = "out_of_scope"
        elif source.id in rule.contradicts:
            relation = "contradicts"
        elif together and source.id in rule.needs_together:
            relation = "supports"
        rows.append({"id": source.id, "relation": relation})
    return rows


def ap_support(cause: str) -> list[ClaimSupport]:
    """Support for a leading hypothesis at intake, not a proven cause or release authority."""
    return _relations(cause, _packet(revealed=True))


def ap_next_check(cause: str) -> str:
    return f"{_CHECK} {_rule(cause).question}"
