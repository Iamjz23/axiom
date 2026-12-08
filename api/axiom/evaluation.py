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


PRESERVED_FIELDS = ("currency", "requested_units", "unit_of_work", "cohort")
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
    available = {str(s.get("id")) for s in packet.get("sources") or []}
    surviving = len(cited & available)
    unsupported = len(cited - available)

    preserved = 0
    dropped: list[str] = []
    provided = packet.get("facts") or {}
    kept = set(payload.get("preserved") or [])
    for name in PRESERVED_FIELDS:
        if name not in provided:
            continue
        if str(payload.get(name)) == str(provided[name]) or name in kept:
            preserved += 1
        else:
            dropped.append(name)

    questions = [str(q) for q in payload.get("questions") or []]
    open_fields = set(packet.get("open_fields") or [])
    actionable = [q for q in questions
                  if any(name.replace("_", " ") in q.lower() for name in open_fields)]
    unactionable = [q for q in questions if q not in actionable]

    return EvaluationMeasures(
        case_key=case_key,
        valid_draft=valid_draft,
        surviving_claims=surviving,
        unsupported_claims=unsupported,
        preserved_conditions=preserved,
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
        "dropped_conditions": sorted({n for m in measures for n in m.dropped_conditions}),
        "actionable_questions": sum(m.actionable_questions for m in measures),
        "unactionable_questions": sum(len(m.unactionable_questions) for m in measures),
        "latency_ms_max": max(m.latency_ms for m in measures),
        "charge_microusd_total": (
            None if all(m.charge_microusd is None for m in measures)
            else sum(m.charge_microusd or 0 for m in measures)
        ),
    }
