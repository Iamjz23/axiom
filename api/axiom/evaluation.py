"""Held-out evaluation measures (handbook EVAL-1 / M1.5).

"The evaluation set should measure valid drafts, surviving claims, preserved
conditions, actionable questions and latency and charge per task." The repair
this file carries is that a measure must read the field names the product
actually sends (`unitOfWork`, not only `unit_of_work`), must score an attempted
reference before any filtering, and must judge each action by its own rubric
instead of one deconstruction-shaped definition of "usable".
"""

from __future__ import annotations

from dataclasses import dataclass, field

#: response field -> canonical packet condition it must agree with. The real
#: node data field is camelCase; the snake spelling is accepted as a legacy
#: alias so an older packet is still measured, never silently zero.
PRESERVED_FIELDS = {"unit_label": "unitOfWork"}
CONDITION_ALIASES = {"unitOfWork": "unitOfWork", "unit_of_work": "unitOfWork"}

PLACEHOLDERS = {"tbd", "todo", "n/a", "unknown", "step 1", "step"}
INTERROGATIVES = (
    "which",
    "what",
    "who",
    "whom",
    "when",
    "where",
    "why",
    "how",
    "does",
    "do",
    "is ",
    "are ",
    "can ",
)
VAGUE = ("tell me more", "more detail", "elaborate", "thoughts", "anything else", "any other")


def _text(value: object) -> str:
    return str(value).strip() if value is not None else ""


@dataclass(frozen=True)
class EvaluationMeasures:
    """One response, scored against its action's own rubric."""

    action: str
    case_key: str
    valid_draft: bool
    surviving_claims: int
    unsupported_claims: int
    preserved_conditions: int
    #: Conditions the packet offered that this response schema can express.
    conditions_offered: int = 0
    dropped_conditions: list[str] = field(default_factory=list)
    actionable_questions: int = 0
    unactionable_questions: list[str] = field(default_factory=list)
    #: The action's own criteria, so "usable" cannot mean "shaped like a
    #: deconstruction" for every skill.
    criteria_met: list[str] = field(default_factory=list)
    criteria_missing: list[str] = field(default_factory=list)
    #: Attempted before filtering, rejected by binding, delivered afterward.
    attempted_citations: int = 0
    rejected_citations: int = 0
    delivered_citations: int = 0
    excerpts_offered: int = 0
    #: Where the answer came from, kept apart from whether it was any good.
    origin: str = "fixture"
    fallback: bool = False
    latency_ms: int = 0
    charge_microusd: int | None = None
    #: settled | zero | reserved | uncertain | unreported
    charge_state: str = "unreported"
    #: M1.5: the three provider-output stages, counted apart.
    parse_failures: int = 0
    schema_failures: int = 0
    reference_failures: int = 0

    @property
    def usable(self) -> bool:
        return (
            self.valid_draft
            and self.unsupported_claims == 0
            and not self.dropped_conditions
            and not self.criteria_missing
        )


def _valid_draft(action: str, payload: dict) -> bool:
    if action == "deconstruct":
        steps = payload.get("steps") or []
        required = ("title", "actor", "tag")
        if not steps or not all(
            isinstance(step, dict)
            and all(_text(step.get(field_name)) for field_name in required)
            for step in steps
        ):
            return False
        return all(_text(step.get("title")).lower() not in PLACEHOLDERS for step in steps)
    if action == "challenge":
        return all(
            _text(payload.get(key))
            for key in ("rival", "prediction", "question", "failure_if_ignored")
        )
    if action == "rewire":
        return bool(payload.get("edits")) and bool(_text(payload.get("name")))
    if action == "drill":
        return bool(payload.get("family")) and bool(payload.get("phase")) and bool(
            _text(payload.get("lead_in"))
        )
    if action == "battle-card":
        return bool(payload.get("format"))
    return False


def _questions(payload: dict) -> list[str]:
    questions = [str(q) for q in payload.get("questions") or []]
    for key in ("open_question", "question"):
        single = payload.get(key)
        if single and str(single).strip():
            questions = [str(single), *questions]
    return questions


def _actionable(questions: list[str]) -> tuple[list[str], list[str]]:
    actionable = [
        question
        for question in questions
        if len(question.split()) >= 3
        and question.lower().startswith(INTERROGATIVES)
        and not any(marker in question.lower() for marker in VAGUE)
    ]
    return actionable, [question for question in questions if question not in actionable]


def _criteria(action: str, payload: dict, packet: dict, actionable: int) -> tuple[list[str], list[str]]:
    """Each skill's own rubric (handbook EVAL-1 item 1)."""
    met: list[str] = []
    missing: list[str] = []

    def check(name: str, ok: bool) -> None:
        (met if ok else missing).append(name)

    if action == "deconstruct":
        check("usable process steps", _valid_draft("deconstruct", payload))
        check("scoped open question", actionable > 0)
    elif action == "challenge":
        check("named rival", bool(_text(payload.get("rival"))))
        check("prediction", bool(_text(payload.get("prediction"))))
        check("discriminating question", actionable > 0)
        check("failure if ignored", bool(_text(payload.get("failure_if_ignored"))))
    elif action == "rewire":
        edits = payload.get("edits") or []
        check("applicable edit", bool(edits))
        check(
            "named burden",
            bool(_text(payload.get("new_burden")) or _text(payload.get("burden"))),
        )
        check("rollback", bool(_text(payload.get("rollback"))))
        check("falsifier", bool(_text(payload.get("falsifier"))))
    elif action == "drill":
        args = packet.get("args") or {}
        families = args.get("families") or []
        check("requested family", not families or payload.get("family") in families)
        check(
            "requested phase",
            not args.get("phase") or payload.get("phase") == args.get("phase"),
        )
        check("lead-in", bool(_text(payload.get("lead_in"))))
    elif action == "battle-card":
        count = sum(
            len(payload.get(key) or []) for key in ("claim_ids", "risk_ids", "question_ids")
        )
        check("at least one permitted reference", count > 0 or bool(payload.get("experiment_id")))
    return met, missing


def score_response(
    *,
    action: str = "deconstruct",
    case_key: str,
    payload: dict,
    packet: dict,
    latency_ms: int = 0,
    charge_microusd: int | None = None,
    charge_state: str = "unreported",
    origin: str = "fixture",
    attempted_citations: int | None = None,
    rejected_citations: int = 0,
    delivered_citations: int | None = None,
    parse_failures: int = 0,
    schema_failures: int = 0,
    reference_failures: int = 0,
) -> EvaluationMeasures:
    """Score one provider response against the packet it was given.

    Everything is computed from the two documents, so a provider that echoes a
    case title earns nothing. `attempted_citations` is counted before binding
    filters the draft: a fabricated reference must cost the attempt even when the
    delivered document carries no invalid quote.
    """
    valid_draft = _valid_draft(action, payload)
    questions = _questions(payload)
    actionable, unactionable = _actionable(questions)

    # Citations are a deconstruction concept; other actions carry no citations.
    cited = {str(c.get("source_id")) for c in payload.get("citations") or []}
    available = {str(span.get("source_id")) for span in packet.get("spans") or []}
    available |= {str(span.get("id")) for span in packet.get("sources") or []}
    surviving = len(cited & available)
    unsupported = len(cited - available) + rejected_citations
    attempted = (
        attempted_citations
        if attempted_citations is not None
        else len(payload.get("citations") or [])
    )
    delivered = (
        delivered_citations
        if delivered_citations is not None
        else len(payload.get("citations") or [])
    )

    # Conditions live on the packet's nodes. The canonical field is
    # `unitOfWork`; the snake spelling is a measured legacy alias, not zero.
    provided: dict[str, object] = {}
    for node in packet.get("nodes") or []:
        for name, value in (node.get("data") or {}).items():
            if name in CONDITION_ALIASES and value not in (None, ""):
                provided.setdefault(name, value)
    kept = {str(item) for item in payload.get("preserved") or []}
    preserved = 0
    dropped: list[str] = []
    for name, value in provided.items():
        canonical = CONDITION_ALIASES[name]
        echo = next(
            (field for field, source in PRESERVED_FIELDS.items() if source == canonical),
            None,
        )
        stated = _text(payload.get(echo)) if echo and payload.get(echo) is not None else ""
        if name in kept or canonical in kept or (stated and stated == str(value)):
            preserved += 1
        elif stated:
            dropped.append(name)

    criteria_met, criteria_missing = _criteria(action, payload, packet, len(actionable))

    return EvaluationMeasures(
        action=action,
        case_key=case_key,
        valid_draft=valid_draft,
        surviving_claims=surviving,
        unsupported_claims=unsupported,
        preserved_conditions=preserved,
        conditions_offered=len(provided),
        dropped_conditions=dropped,
        actionable_questions=len(actionable),
        unactionable_questions=unactionable,
        criteria_met=criteria_met,
        criteria_missing=criteria_missing,
        attempted_citations=attempted,
        rejected_citations=rejected_citations,
        delivered_citations=delivered,
        excerpts_offered=len(packet.get("spans") or []),
        origin=origin,
        fallback=origin == "template",
        latency_ms=latency_ms,
        charge_microusd=charge_microusd,
        charge_state=charge_state,
        parse_failures=parse_failures,
        schema_failures=schema_failures,
        reference_failures=reference_failures,
    )


def summarise(measures: list[EvaluationMeasures]) -> dict:
    """The one row a release decision reads, with denominators kept apart."""
    if not measures:
        return {"cases": 0}
    by_action: dict[str, list[EvaluationMeasures]] = {}
    for measure in measures:
        by_action.setdefault(measure.action, []).append(measure)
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
        # Attempted, rejected and delivered are separate so a clean delivered
        # document cannot hide a fabricated attempt.
        "attempted_citations": sum(m.attempted_citations for m in measures),
        "rejected_citations": sum(m.rejected_citations for m in measures),
        "delivered_citations": sum(m.delivered_citations for m in measures),
        "excerpts_offered": sum(m.excerpts_offered for m in measures),
        # Origin and fallback are denominators, not quality claims.
        "fallbacks": sum(1 for m in measures if m.fallback),
        "parse_failures": sum(m.parse_failures for m in measures),
        "schema_failures": sum(m.schema_failures for m in measures),
        "reference_failures": sum(m.reference_failures for m in measures),
        "origins": {
            origin: sum(1 for m in measures if m.origin == origin)
            for origin in sorted({m.origin for m in measures})
        },
        "charge_states": {
            state: sum(1 for m in measures if m.charge_state == state)
            for state in sorted({m.charge_state for m in measures})
        },
        "by_action": {
            action: {
                "cases": len(rows),
                "usable": sum(1 for m in rows if m.usable),
                "fallbacks": sum(1 for m in rows if m.fallback),
                "parse_failures": sum(m.parse_failures for m in rows),
                "schema_failures": sum(m.schema_failures for m in rows),
                "reference_failures": sum(m.reference_failures for m in rows),
                "attempted_citations": sum(m.attempted_citations for m in rows),
                "rejected_citations": sum(m.rejected_citations for m in rows),
                "delivered_citations": sum(m.delivered_citations for m in rows),
                "excerpts_offered": sum(m.excerpts_offered for m in rows),
            }
            for action, rows in sorted(by_action.items())
        },
        "latency_ms_max": max(m.latency_ms for m in measures),
        "charge_microusd_total": (
            None
            if all(m.charge_microusd is None for m in measures)
            else sum(m.charge_microusd or 0 for m in measures)
        ),
    }
