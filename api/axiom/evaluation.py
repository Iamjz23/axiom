"""Held-out evaluation measures (handbook section 6.6, item 6).

"The evaluation set should measure valid drafts, surviving claims, preserved
conditions, actionable questions and latency and charge per task."

The fixture provider answers deterministically, so these measures are computed from
a real response and its packet. A hosted provider must score at least as well
before it becomes the release default; that comparison is what the numbers are for.
"""

from __future__ import annotations

from dataclasses import dataclass, field


@dataclass(frozen=True)
class EvaluationMeasures:
    """One response, scored against the five things the handbook names."""

    case_key: str
    valid_draft: bool
    surviving_claims: int
    unsupported_claims: int
    preserved_conditions: int
    #: Conditions the packet offered that this response schema can express. Zero
    #: means the measure had nothing to check - not that the draft failed.
    conditions_offered: int = 0
    dropped_conditions: list[str] = field(default_factory=list)
    actionable_questions: int = 0
    unactionable_questions: list[str] = field(default_factory=list)
    latency_ms: int = 0
    charge_microusd: int | None = None

    @property
    def usable(self) -> bool:
        return (
            self.valid_draft
            and self.unsupported_claims == 0
            and not self.dropped_conditions
            and self.actionable_questions > 0
        )


# Only conditions the response schema can express are measured. Listing a field the
# payload cannot carry made the measure structurally zero for every real response.
#: response field -> packet condition it must agree with
PRESERVED_FIELDS = {"unit_label": "unit_of_work"}
PLACEHOLDERS = {"tbd", "todo", "n/a", "unknown", "step 1", "step"}


def score_response(*, case_key: str, payload: dict, packet: dict, latency_ms: int = 0,
                   charge_microusd: int | None = None) -> EvaluationMeasures:
    """Score one provider response against the packet it was given.

    Everything is computed from the two documents, so a provider that echoes a case
    title earns nothing.
    """
    steps = payload.get("steps") or []
    required = ("title", "actor", "tag")
    valid_draft = bool(steps) and all(
        isinstance(step, dict) and all(str(step.get(f) or "").strip() for f in required)
        for step in steps
    )
    if valid_draft:
        valid_draft = all(str(step.get("title") or "").strip().lower() not in PLACEHOLDERS
                          for step in steps)

    cited = {str(c.get("source_id")) for c in payload.get("citations") or []}
    # The packet carries "spans", not "sources": reading the wrong key scored every
    # real citation as unsupported, which is worse than not measuring at all.
    available = {str(s.get("source_id")) for s in packet.get("spans") or []}
    available |= {str(s.get("id")) for s in packet.get("sources") or []}
    surviving = len(cited & available)
    unsupported = len(cited - available)

    # Conditions live on the packet's nodes, not in a "facts" block: an earlier
    # version read packet["facts"], which the builder never sets, so the measure
    # was structurally always zero - a number that looks like a measurement and is
    # not one.
    provided = {
        name: value
        for node in packet.get("nodes") or []
        for name, value in (node.get("data") or {}).items()
        if name in PRESERVED_FIELDS.values() and value not in (None, "")
    }
    preserved = 0
    dropped: list[str] = []
    kept = set(payload.get("preserved") or [])
    for condition, value in provided.items():
        echo = next(
            (field for field, source in PRESERVED_FIELDS.items() if source == condition), None
        )
        stated = str(payload.get(echo)) if echo and payload.get(echo) is not None else ""
        if condition in kept or (stated and stated == str(value)):
            preserved += 1
        elif stated:
            # The draft stated a different value for a condition it was given.
            dropped.append(condition)
        # A condition the draft simply does not mention is not "preserved": it is
        # not measured, which is why dropped only counts contradicting values.

    # The response schema carries one `open_question`, not a "questions" list. A
    # measure that only read "questions" was structurally zero for every real
    # response - the same defect as reading packet["facts"].
    questions = [str(q) for q in payload.get("questions") or []]
    single = payload.get("open_question")
    if single and str(single).strip():
        questions = [str(single), *questions]
    # A question is actionable when it actually interrogates: a wh-word or an
    # auxiliary, enough words to be specific, and not one of the vague openers that
    # ask for an impression instead of a fact.
    interrogatives = ("which", "what", "who", "whom", "when", "where", "why", "how", "does", "do", "is ", "are ", "can ")
    vague = ("tell me more", "more detail", "elaborate", "thoughts", "anything else", "any other")
    actionable = [
        q
        for q in questions
        if len(q.split()) >= 3
        and q.lower().startswith(interrogatives)
        and not any(marker in q.lower() for marker in vague)
    ]
    unactionable = [q for q in questions if q not in actionable]

    return EvaluationMeasures(
        case_key=case_key,
        valid_draft=valid_draft,
        surviving_claims=surviving,
        unsupported_claims=unsupported,
        preserved_conditions=preserved,
        conditions_offered=len(provided),
        dropped_conditions=dropped,
        actionable_questions=len(actionable),
        unactionable_questions=unactionable,
        latency_ms=latency_ms,
        charge_microusd=charge_microusd,
    )


def summarise(measures: list[EvaluationMeasures]) -> dict:
    """The one row a release decision reads."""
    if not measures:
        return {"cases": 0}
    return {
        "cases": len(measures),
        "valid_drafts": sum(1 for m in measures if m.valid_draft),
        "usable": sum(1 for m in measures if m.usable),
        "surviving_claims": sum(m.surviving_claims for m in measures),
        "unsupported_claims": sum(m.unsupported_claims for m in measures),
        "preserved_conditions": sum(m.preserved_conditions for m in measures),
        "conditions_offered": sum(m.conditions_offered for m in measures),
        "dropped_conditions": sorted({n for m in measures for n in m.dropped_conditions}),
        "actionable_questions": sum(m.actionable_questions for m in measures),
        "unactionable_questions": sum(len(m.unactionable_questions) for m in measures),
        "latency_ms_max": max(m.latency_ms for m in measures),
        "charge_microusd_total": (
            None if all(m.charge_microusd is None for m in measures)
            else sum(m.charge_microusd or 0 for m in measures)
        ),
    }
