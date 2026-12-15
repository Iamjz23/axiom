"""Held-out evaluation instrument (handbook EVAL-1 / EVAL-2, D-42, D-58, D-59).

One response is scored against the packet it was actually given. The instrument
keeps apart the states a release decision must never blend:

* **attempted** - a provider request was made;
* **validated** - the response passed the schema and the reference contract;
* **fallback** - the labeled local template answered instead;
* **abstention** - the skill said it could not support a draft, and whether that
  abstention was itself valid (a node, a reason, and what is missing);
* **supported** - claims resolved against the issued (source version, excerpt)
  pair or an issued evidence card;
* **useful** - validated, rubric-complete, with no rejected claim and no dropped
  condition.

Every rate carries its denominator, and every row carries N and its window.
Rejected citations are recorded by identifier and reason only: a default log is
not allowed to repeat a rejected quote.

The module also owns the corpus contract: a frozen validation corpus, a sealed
test corpus, the exclusion policy, the receipt and the human label sheet. The
human agreement number is *never* computed unless two reviewers filled their
slots; an empty sheet reports `None`, not a convenient zero.
"""

from __future__ import annotations

import hashlib
import json
import math
import re
from dataclasses import dataclass, field
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Iterable, Mapping, Sequence

from . import skills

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
GENERIC_ANSWERS = {"someone", "anyone", "somebody", "them", "the team", "tbd", "unknown", "n/a"}
CHANGE_WORDS = (
    "change",
    "reverse",
    "choose",
    "stop",
    "instead",
    "no longer",
    "would",
    "switch",
    "hold",
    "release",
    "reject",
    "not",
)
OBSERVABLE_CUES = (
    "when",
    "after",
    "before",
    "cluster",
    "rate",
    "count",
    "minutes",
    "hours",
    "days",
    "percent",
    "%",
    "if",
    "should",
    "will",
    "does",
    "did",
    "more",
    "less",
    "earlier",
    "later",
)
REVEAL_WORDS = ("answer", "solution", "therefore", "so the", "equals", "= ")

#: The outcomes a single case can end in. Kept closed so a report cannot invent
#: a flattering category.
CASE_OUTCOMES = frozenset({"validated", "fallback", "abstained", "invalid", "blocked"})

#: Every held-out condition the queue names. A corpus case must declare one.
CONDITIONS = frozenset(
    {
        "conflicting_source",
        "private_observation",
        "abstention",
        "misleading_citation",
        "repeated_excerpt",
        "withdrawn_scope",
        "valid_zero",
        "cold_start",
        "transfer",
        "unseen_workflow",
    }
)

CORPUS_DIR = Path(__file__).resolve().parents[2] / "fixtures" / "evaluation"
DATASET_FILES = {"validation": "validation.json", "sealed_test": "sealed_test.json"}
DATASET_KEYS = frozenset(
    {"dataset", "version", "kind", "frozen_at", "exclusion_policy", "settings", "cases"}
)
DATASET_VERSION_PATTERN = re.compile(r"^v\d+-\d{4}-\d{2}-\d{2}$")
PERIOD_PATTERN = re.compile(r"^(\d{4})-Q([1-4])$")

#: The human steps this instrument cannot perform. Reported as a gate, never as
#: a result.
HUMAN_GATE_STEPS = (
    "Recruit two reviewers who did not write the prompt or the rubric.",
    "Give each reviewer the packet, the response and the rubric criterion names; hide the instrument's own scores.",
    "Each reviewer labels the same 30-case sample independently, including a 'cannot tell' option.",
    "Record disagreements verbatim; a third person adjudicates without seeing the instrument's score.",
    "Report Cohen's kappa from the two filled sheets; if any slot is empty, report the gate as not run.",
    "Re-run the sealed corpus only after the labels are frozen, and add the receipt to the release note.",
)


class CorpusError(ValueError):
    """The corpus contract is broken; a number produced from it is not a measure."""


def _text(value: object) -> str:
    return str(value).strip() if value is not None else ""


def _words(value: str) -> list[str]:
    return [word for word in re.split(r"\s+", value.strip()) if word]


def _question_actionable(question: str) -> bool:
    lowered = question.strip().lower()
    if len(_words(question)) < 3:
        return False
    if not lowered.startswith(INTERROGATIVES):
        return False
    return not any(marker in lowered for marker in VAGUE)


def _actionable(questions: Sequence[str]) -> tuple[list[str], list[str]]:
    actionable = [question for question in questions if _question_actionable(question)]
    return actionable, [question for question in questions if question not in actionable]


def _questions(payload: dict) -> list[str]:
    questions = [str(q) for q in payload.get("questions") or []]
    for key in ("open_question", "question"):
        single = payload.get(key)
        if single and str(single).strip():
            questions = [str(single), *questions]
    return questions


@dataclass(frozen=True)
class EvaluationMeasures:
    """One response, scored against its action's own rubric and its packet."""

    action: str
    case_key: str
    valid_draft: bool
    #: A provider request was made (a blocked case never reached one).
    attempted: bool = True
    #: The provider path passed schema and references (a template did not).
    validated: bool = False
    #: The envelope refused the request before a provider call.
    blocked: bool = False
    blocked_code: str = ""
    #: Claims resolved against the packet's issued pairs, and the attempts.
    surviving_claims: int = 0
    unsupported_claims: int = 0
    claims_attempted: int = 0
    claims_supported: int = 0
    claims_rejected: int = 0
    preserved_conditions: int = 0
    #: Conditions the packet offered that this response schema can express.
    conditions_offered: int = 0
    #: Offered conditions with no echoed value at all.
    dropped_conditions: list[str] = field(default_factory=list)
    #: Offered conditions echoed with a different value; not the same as omitted.
    contradicted_conditions: list[str] = field(default_factory=list)
    actionable_questions: int = 0
    unactionable_questions: list[str] = field(default_factory=list)
    #: The action's own criteria, so "useful" cannot mean "shaped like a
    #: deconstruction" for every skill.
    criteria_met: list[str] = field(default_factory=list)
    criteria_missing: list[str] = field(default_factory=list)
    #: Attempted before filtering, rejected by binding, delivered afterward.
    attempted_citations: int = 0
    rejected_citations: int = 0
    delivered_citations: int = 0
    #: Identifier and reason only; never the rejected quote.
    citation_rejections: tuple[dict[str, str], ...] = ()
    excerpts_offered: int = 0
    #: AI-1: the reason that shipped, and whether the model's own was rejected.
    reason_node_id: str = ""
    reason_evidence_id: str | None = None
    reason_origin: str = "server"
    reason_rejected: bool = False
    #: Where the answer came from, kept apart from whether it was any good.
    origin: str = "fixture"
    fallback: bool = False
    abstained: bool = False
    abstention_reason: str = ""
    valid_abstention: bool = False
    latency_ms: int = 0
    first_preview_ms: int = 0
    aborted: bool = False
    #: One call's own token envelope; None is unreported, never zero.
    tokens_prompt: int | None = None
    tokens_completion: int | None = None
    tokens_reasoning: int | None = None
    tokens_total: int | None = None
    charge_microusd: int | None = None
    charge_reserved_microusd: int | None = None
    charge_reported_microusd: int | None = None
    #: settled | zero | reserved | uncertain | unreported
    charge_state: str = "unreported"
    #: M1.5: the three provider-output stages, counted apart.
    parse_failures: int = 0
    schema_failures: int = 0
    reference_failures: int = 0

    @property
    def outcome(self) -> str:
        if self.blocked:
            return "blocked"
        if self.fallback:
            return "fallback"
        if self.abstained:
            return "abstained"
        if self.validated:
            return "validated"
        return "invalid"

    @property
    def useful(self) -> bool:
        return (
            self.validated
            and self.valid_draft
            and not self.fallback
            and self.unsupported_claims == 0
            and not self.dropped_conditions
            and not self.contradicted_conditions
            and not self.criteria_missing
            and not self.reason_rejected
        )

    #: The older name, kept so a caller reads one meaning.
    @property
    def usable(self) -> bool:
        return self.useful

    @property
    def claim_support_rate(self) -> float | None:
        if self.claims_attempted <= 0:
            return None
        return round(self.claims_supported / self.claims_attempted, 4)

    @classmethod
    def from_record(cls, record: Mapping[str, Any], case_key: str) -> "EvaluationMeasures":
        """Rebuild a measure from the record a response or a receipt carried.

        A receipt is data; re-reading it must not require the live object. Unknown
        keys are ignored so a newer field never breaks an older reader.
        """
        names = {
            "action": record.get("action", "deconstruct"),
            "case_key": case_key,
            "valid_draft": bool(record.get("valid_draft")),
            "attempted": bool(record.get("attempted", True)),
            "validated": bool(record.get("validated")),
            "blocked": bool(record.get("blocked")),
            "blocked_code": str(record.get("blocked_code") or ""),
            "surviving_claims": int(record.get("surviving_claims") or 0),
            "unsupported_claims": int(record.get("unsupported_claims") or 0),
            "claims_attempted": int(record.get("claims_attempted") or 0),
            "claims_supported": int(record.get("claims_supported") or 0),
            "claims_rejected": int(record.get("claims_rejected") or 0),
            "preserved_conditions": int(record.get("preserved_conditions") or 0),
            "conditions_offered": int(record.get("conditions_offered") or 0),
            "dropped_conditions": list(record.get("dropped_conditions") or []),
        "contradicted_conditions": list(record.get("contradicted_conditions") or []),
            "actionable_questions": int(record.get("actionable_questions") or 0),
            "unactionable_questions": list(record.get("unactionable_questions") or []),
            "criteria_met": list(record.get("criteria_met") or []),
            "criteria_missing": list(record.get("criteria_missing") or []),
            "attempted_citations": int(record.get("attempted_citations") or 0),
            "rejected_citations": int(record.get("rejected_citations") or 0),
            "delivered_citations": int(record.get("delivered_citations") or 0),
            "citation_rejections": tuple(
                dict(item) for item in record.get("citation_rejections") or []
            ),
            "excerpts_offered": int(record.get("excerpts_offered") or 0),
            "reason_node_id": str(record.get("reason_node_id") or ""),
            "reason_evidence_id": record.get("reason_evidence_id"),
            "reason_origin": str(record.get("reason_origin") or "server"),
            "reason_rejected": bool(record.get("reason_rejected")),
            "origin": str(record.get("origin") or "fixture"),
            "fallback": bool(record.get("fallback")),
            "abstained": bool(record.get("abstained")),
            "abstention_reason": str(record.get("abstention_reason") or ""),
            "valid_abstention": bool(record.get("valid_abstention")),
            "latency_ms": int(record.get("latency_ms") or 0),
            "first_preview_ms": int(record.get("first_preview_ms") or 0),
            "aborted": bool(record.get("aborted")),
            "tokens_prompt": record.get("tokens_prompt"),
            "tokens_completion": record.get("tokens_completion"),
            "tokens_reasoning": record.get("tokens_reasoning"),
            "tokens_total": record.get("tokens_total"),
            "charge_microusd": record.get("charge_microusd"),
            "charge_reserved_microusd": record.get("charge_reserved_microusd"),
            "charge_reported_microusd": record.get("charge_reported_microusd"),
            "charge_state": str(record.get("charge_state") or "unreported"),
            "parse_failures": int(record.get("parse_failures") or 0),
            "schema_failures": int(record.get("schema_failures") or 0),
            "reference_failures": int(record.get("reference_failures") or 0),
        }
        return cls(**names)

    def as_record(self) -> dict[str, Any]:
        """The JSON a response and a receipt both read, without quote text."""
        return {
            "action": self.action,
            "outcome": self.outcome,
            "attempted": self.attempted,
            "validated": self.validated,
            "blocked": self.blocked,
            "blocked_code": self.blocked_code,
            "valid_draft": self.valid_draft,
            "useful": self.useful,
            "usable": self.useful,
            "criteria_met": list(self.criteria_met),
            "criteria_missing": list(self.criteria_missing),
            "surviving_claims": self.surviving_claims,
            "unsupported_claims": self.unsupported_claims,
            "claims_attempted": self.claims_attempted,
            "claims_supported": self.claims_supported,
            "claims_rejected": self.claims_rejected,
            "claim_support_rate": self.claim_support_rate,
            "preserved_conditions": self.preserved_conditions,
            "conditions_offered": self.conditions_offered,
            "dropped_conditions": list(self.dropped_conditions),
            "contradicted_conditions": list(self.contradicted_conditions),
            "actionable_questions": self.actionable_questions,
            "unactionable_questions": list(self.unactionable_questions),
            "attempted_citations": self.attempted_citations,
            "rejected_citations": self.rejected_citations,
            "delivered_citations": self.delivered_citations,
            "citation_rejections": [dict(item) for item in self.citation_rejections],
            "excerpts_offered": self.excerpts_offered,
            "reason_node_id": self.reason_node_id,
            "reason_evidence_id": self.reason_evidence_id,
            "reason_origin": self.reason_origin,
            "reason_rejected": self.reason_rejected,
            "origin": self.origin,
            "fallback": self.fallback,
            "abstained": self.abstained,
            "abstention_reason": self.abstention_reason,
            "valid_abstention": self.valid_abstention,
            "latency_ms": self.latency_ms,
            "first_preview_ms": self.first_preview_ms,
            "aborted": self.aborted,
            "tokens_prompt": self.tokens_prompt,
            "tokens_completion": self.tokens_completion,
            "tokens_reasoning": self.tokens_reasoning,
            "tokens_total": self.tokens_total,
            "charge_microusd": self.charge_microusd,
            "charge_reserved_microusd": self.charge_reserved_microusd,
            "charge_reported_microusd": self.charge_reported_microusd,
            "charge_state": self.charge_state,
            "parse_failures": self.parse_failures,
            "schema_failures": self.schema_failures,
            "reference_failures": self.reference_failures,
        }


def _node_data(packet: dict) -> list[tuple[str, str, dict]]:
    rows = []
    for node in packet.get("nodes") or []:
        data = node.get("data") or {}
        rows.append((str(node.get("id")), str(data.get("family") or ""), data))
    return rows


def _issued_pairs(packet: dict) -> list[dict[str, Any]]:
    spans = []
    for span in packet.get("spans") or []:
        spans.append(
            {
                "source_id": str(span.get("source_id") or ""),
                "source_version_id": str(
                    span.get("source_version_id") or span.get("sha256") or ""
                ),
                "excerpt_id": str(span.get("excerpt_id") or ""),
                "quote": str(span.get("quote") or ""),
                "start": int(span.get("start") or 0),
                "end": int(span.get("end") or 0),
            }
        )
    # A test can express an issued pair by id alone; fall back to the packet's
    # sources only when no span was offered for it.
    for source in packet.get("sources") or []:
        spans.append(
            {
                "source_id": str(source.get("id") or ""),
                "source_version_id": str(source.get("sha256") or ""),
                "excerpt_id": str(source.get("excerpt_id") or ""),
                "quote": "",
                "start": 0,
                "end": 0,
            }
        )
    return spans


def _quote_occurs_once(quote: str, haystack: str) -> bool:
    if not quote:
        return False
    first = haystack.find(quote)
    return first >= 0 and haystack.find(quote, first + 1) < 0


def _citation_supported(citation: Mapping[str, Any], issued: list[dict[str, Any]]) -> bool:
    """Resolve one claim against the pairs the server issued.

    EVAL-1: the anchor is the issued (source version, excerpt) pair. A citation
    that names only a source is supported when exactly one issued pair carries
    that source; naming a version or an excerpt narrows the set it must match.
    When a quote is offered it must occur exactly once inside the resolved
    excerpt - two occurrences are an ambiguous match and a rejection, never a
    first-hit binding. A quote-less citation makes no textual claim, so the ids
    it names decide it.
    """
    source_id = str(citation.get("source_id") or "")
    version = str(citation.get("source_version_id") or citation.get("sha256") or "")
    excerpt_id = str(citation.get("excerpt_id") or "")
    quote = str(citation.get("quote") or "").strip()
    pairs = [span for span in issued if span["source_id"] == source_id]
    if excerpt_id:
        pairs = [span for span in pairs if span["excerpt_id"] == excerpt_id]
    if version:
        pairs = [span for span in pairs if span["source_version_id"] == version]
    if not pairs:
        return False
    if not quote:
        # No excerpt and no version leaves two issued excerpts indistinguishable;
        # that is ambiguous, not a match.
        return bool(excerpt_id or version) or len(pairs) == 1
    matches = [span for span in pairs if _quote_occurs_once(quote, span["quote"])]
    return len(matches) == 1


def _permitted_evidence(packet: dict) -> dict[str, str]:
    permitted: dict[str, str] = {}
    for span in packet.get("spans") or []:
        identifier = str(span.get("excerpt_id") or "")
        if identifier:
            permitted[identifier] = "excerpt"
    for node_id, family, _data in _node_data(packet):
        if family == "evidence":
            permitted[node_id] = "evidence_card"
    return permitted


def _valid_abstention(payload: dict, packet: dict) -> bool:
    if not payload.get("abstained"):
        return False
    reason = payload.get("reason") or {}
    if not str(payload.get("abstention_reason") or "").strip():
        return False
    node_ids = {node_id for node_id, _family, _data in _node_data(packet)}
    if str(reason.get("node_id") or "") not in node_ids:
        return False
    if not str(reason.get("text") or "").strip():
        return False
    evidence_id = reason.get("evidence_id")
    if evidence_id is not None and str(evidence_id) not in _permitted_evidence(packet):
        return False
    return True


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
        # The D-57 additions ("who can answer", "the answer that would change the
        # decision") are judged by the rubric when the response shape offers
        # them; the draft itself is the rival, its prediction, the question and
        # the failure if it is ignored.
        return all(
            _text(payload.get(key))
            for key in ("rival", "prediction", "question", "failure_if_ignored")
        )
    if action == "rewire":
        return bool(payload.get("edits")) and bool(_text(payload.get("name")))
    if action == "stress":
        return all(
            _text(payload.get(key))
            for key in ("target_id", "condition", "collapse", "prediction", "check", "reversal")
        )
    if action == "audit":
        findings = payload.get("findings") or []
        if not findings:
            return False
        if any(item.get("decision") not in {"hold", "release"} for item in findings):
            return False
        return all(
            bool(item.get("missing_fact"))
            for item in findings
            if item.get("decision") == "hold"
        )
    if action == "teach-defend":
        return all(
            _text(payload.get(key))
            for key in (
                "prompt",
                "model_answer",
                "rival",
                "evidence_that_would_change_it",
                "self_mark",
            )
        )
    if action == "drill":
        return bool(payload.get("family")) and bool(payload.get("phase")) and bool(
            _text(payload.get("lead_in"))
        )
    if action == "battle-card":
        return bool(payload.get("format"))
    return False


def _blind_lead_in(lead_in: str, packet: dict) -> bool:
    """A drill poses a situation without stating its answer.

    This is a gate, not a solver: it refuses an explicit reveal ("the answer is",
    "therefore", "= ..."). Brevity is not a reveal, and the handbook's own
    prompts ("Ten orders, 120 available minutes...") are situations, so neither
    a short lead-in nor a number is a rejection; what matters is that the answer
    is not stated.
    """
    text = lead_in.strip()
    if not text:
        return False
    lowered = text.lower()
    return not any(marker in lowered for marker in REVEAL_WORDS)


def _criteria(
    action: str,
    payload: dict,
    packet: dict,
    actionable: int,
) -> tuple[list[str], list[str]]:
    """Each skill's own rubric (EVAL-1 item 1, AI-1 registry RUBRICS).

    The registry tuple is the published rubric, so it is also the whole measured
    set: every label is reported exactly once as met or missing, even when the
    response omits the field that would have supplied it. An extra local check is
    never added to the score, and a missing check is a missing criterion.
    """
    checks: dict[str, bool] = {}

    def check(name: str, ok: bool) -> None:
        checks[name] = bool(ok)

    node_ids = {node_id for node_id, _family, _data in _node_data(packet)}

    if action == "deconstruct":
        check("usable process", _valid_draft("deconstruct", payload))
        check("scoped open question", actionable > 0)
    elif action == "challenge":
        # The four published labels are checked unconditionally. The prediction
        # and the failure-if-ignored remain draft requirements (_valid_draft), not
        # separate rubric criteria: a schema change cannot add or drop a label.
        rival = _text(payload.get("rival"))
        check(
            "named rival",
            len(_words(rival)) >= 4
            and rival != _text((packet.get("target") or {}).get("title")),
        )
        check("discriminating question", actionable > 0)
        answerable = _text(payload.get("answerable_by"))
        check(
            "who can answer",
            len(_words(answerable)) >= 2 and answerable.lower() not in GENERIC_ANSWERS,
        )
        changes = _text(payload.get("answer_that_changes"))
        check(
            "answer that would change the decision",
            len(_words(changes)) >= 5
            and any(word in changes.lower() for word in CHANGE_WORDS),
        )
    elif action == "rewire":
        edits = payload.get("edits") or []
        # Applicability is about the edit being typed and pointing somewhere; the
        # reference contract (_validate_refs) is what rejects an id the branch
        # does not carry, so the rubric does not double-count a missing packet.
        check(
            "applicable patch",
            bool(edits)
            and all(bool(_text(edit.get("target_id"))) for edit in edits),
        )
        # D-57: the published rubric requires an owner, so a payload without one
        # reports the criterion missing and cannot be useful.
        check("owner", bool(_text(payload.get("owner"))))
        check(
            "burden",
            bool(_text(payload.get("burden")) or _text(payload.get("new_burden"))),
        )
        check("rollback", bool(_text(payload.get("rollback"))))
    elif action == "drill":
        args = packet.get("args") or {}
        families_offered = args.get("families") or []
        check("requested family", not families_offered or payload.get("family") in families_offered)
        check("requested phase", not args.get("phase") or payload.get("phase") == args.get("phase"))
        check("blind answer", _blind_lead_in(_text(payload.get("lead_in")), packet))
    elif action == "battle-card":
        offered_claims = {node_id for node_id, family, _d in _node_data(packet) if family == "evidence"}
        offered_actions = {node_id for node_id, family, _d in _node_data(packet) if family == "action"}
        candidates = {
            str(item.get("id"))
            for _node_id, family, data in _node_data(packet)
            if family == "economics"
            for item in (data.get("candidates") or [])
            if isinstance(item, dict)
        }
        claim_ids = [str(item) for item in payload.get("claim_ids") or []]
        risk_ids = [str(item) for item in payload.get("risk_ids") or []]
        question_ids = [str(item) for item in payload.get("question_ids") or []]
        check(
            "permitted claim ids",
            # A card must name at least one claim. When the packet offers
            # evidence cards the named ids must be among them; a packet that
            # offers none cannot contradict the ids the response carries (the
            # reference contract is what rejects an invented id).
            bool(claim_ids)
            and (not offered_claims or all(item in offered_claims for item in claim_ids)),
        )
        check(
            "permitted risk ids",
            all(item in node_ids for item in risk_ids)
            or (not risk_ids and not offered_claims),
        )
        experiment = payload.get("experiment_id")
        check(
            "permitted action ids",
            (
                (bool(question_ids) and all(item in offered_actions for item in question_ids))
                or (not question_ids and not offered_actions)
            )
            and (experiment is None or str(experiment) in candidates),
        )
    elif action == "stress":
        check(
            "named condition",
            _text(payload.get("condition")) in {"capacity", "demand", "handoff", "price"},
        )
        prediction = _text(payload.get("prediction"))
        check(
            "falsifiable prediction",
            len(_words(prediction)) >= 6
            and any(cue in prediction.lower() for cue in OBSERVABLE_CUES),
        )
        check_text = _text(payload.get("check"))
        check(
            "measurable check",
            len(_words(check_text)) >= 4
            and any(
                cue in check_text.lower()
                for cue in ("measure", "recompute", "count", "test", "log", "compare", "check")
            ),
        )
        reversal = _text(payload.get("reversal"))
        check(
            "reversal",
            len(_words(reversal)) >= 4
            and any(word in reversal.lower() for word in ("reverse", "holds", "change", "if")),
        )
    elif action == "audit":
        findings = payload.get("findings") or []
        node_count = len(_node_data(packet))
        check("five-case coverage", len(findings) == min(5, node_count) and bool(findings))
        check(
            "permitted node ids",
            all(str(item.get("node_id") or "") in node_ids for item in findings),
        )
        check(
            "missing fact for each hold",
            all(
                bool(_text(item.get("missing_fact")))
                for item in findings
                if item.get("decision") == "hold"
            )
            and all(item.get("decision") in {"hold", "release"} for item in findings),
        )
        release_text = " ".join(
            _text(item.get("finding")).lower()
            for item in findings
            if item.get("decision") == "release"
        )
        check(
            "release names its evidence",
            all(
                bool(_text(item.get("finding")))
                for item in findings
                if item.get("decision") == "release"
            )
            and (not release_text or any(
                cue in release_text for cue in ("supported", "pass", "no gate", "carries no")
            )),
        )
    elif action == "teach-defend":
        check(
            "teach-back prompt",
            _question_actionable(_text(payload.get("prompt"))),
        )
        check(
            "bounded model answer",
            8 <= len(_words(_text(payload.get("model_answer")))) <= 80,
        )
        check("named rival", len(_words(_text(payload.get("rival")))) >= 4)
        check(
            "evidence that would change it",
            len(_words(_text(payload.get("evidence_that_would_change_it")))) >= 4,
        )
        check("self-mark", len(_words(_text(payload.get("self_mark")))) >= 4)
    # Exactly the registry tuple, in registry order: no local extra, and a label
    # the response did not supply is reported missing rather than omitted.
    labels = skills.RUBRICS.get(action, ())
    met = [label for label in labels if checks.get(label, False)]
    missing = [label for label in labels if not checks.get(label, False)]
    return met, missing


def score_response(
    *,
    action: str = "deconstruct",
    case_key: str,
    payload: dict,
    packet: dict,
    latency_ms: int = 0,
    first_preview_ms: int | None = None,
    aborted: bool = False,
    charge_microusd: int | None = None,
    charge_state: str = "unreported",
    charge_reserved_microusd: int | None = None,
    charge_reported_microusd: int | None = None,
    origin: str = "fixture",
    attempted_citations: int | None = None,
    rejected_citations: int = 0,
    delivered_citations: int | None = None,
    citation_rejections: Sequence[Mapping[str, str]] = (),
    reason_node_id: str = "",
    reason_evidence_id: str | None = None,
    reason_origin: str = "server",
    reason_rejected: bool = False,
    abstained: bool | None = None,
    abstention_reason: str = "",
    tokens: Mapping[str, int | None] | None = None,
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
    citations = list(payload.get("citations") or [])
    issued = _issued_pairs(packet)
    supported_citations = sum(1 for citation in citations if _citation_supported(citation, issued))
    unsupported_citations = len(citations) - supported_citations
    attempted = (
        attempted_citations if attempted_citations is not None else len(citations)
    )
    delivered = delivered_citations if delivered_citations is not None else len(citations)
    delivered_unsupported = max(0, delivered - supported_citations)
    rejected = max(rejected_citations, unsupported_citations, delivered_unsupported)
    surviving = supported_citations

    # Conditions live on the packet's nodes. The canonical field is
    # `unitOfWork`; the snake spelling is a measured legacy alias, not zero.
    # Every occurrence is a condition. Two nodes can carry different values for
    # the same field; collapsing them with setdefault made the second one invisible.
    provided: list[tuple[str, str, object]] = []
    # Only the deconstruction schema carries a condition echo. An audit or drill
    # response has no field for it, so those conditions are outside that action.
    condition_action = action == "deconstruct"
    for node in (packet.get("nodes") or []) if condition_action else []:
        for name, value in (node.get("data") or {}).items():
            if name not in CONDITION_ALIASES or value in (None, ""):
                continue
            canonical = CONDITION_ALIASES[name]
            # "Offered" means the response schema can express it; a field with no
            # echo field is outside this instrument, not a silent drop.
            if not any(source == canonical for source in PRESERVED_FIELDS.values()):
                continue
            provided.append((str(node.get("id") or "node"), name, value))
    kept = {str(item) for item in payload.get("preserved") or []}
    preserved = 0
    offered = 0
    dropped: list[str] = []
    contradicted: list[str] = []
    for node_id, name, value in provided:
        canonical = CONDITION_ALIASES[name]
        echo = next(
            (field for field, source in PRESERVED_FIELDS.items() if source == canonical),
            None,
        )
        if echo is None:
            continue
        offered += 1
        stated = _text(payload.get(echo)) if payload.get(echo) is not None else ""
        if name in kept or canonical in kept or (stated and stated == str(value)):
            preserved += 1
        elif stated:
            contradicted.append(f"{node_id}.{name}={value}")
        else:
            dropped.append(name)

    questions = _questions(payload)
    actionable, unactionable = _actionable(questions)
    criteria_met, criteria_missing = _criteria(action, payload, packet, len(actionable))
    valid_draft = _valid_draft(action, payload)

    is_abstained = bool(payload.get("abstained")) if abstained is None else abstained
    valid_abstention = _valid_abstention(payload, packet) if is_abstained else False
    fallback = origin == "template"
    validated = (
        not fallback
        and not is_abstained
        and not aborted
        and schema_failures == 0
        and reference_failures == 0
        and parse_failures == 0
    )

    # A provider-authored reason is a claim too. A server-substituted reason is
    # not credited to the model.
    reason_claim_attempted = 1 if (
        (reason_origin == "provider" and reason_evidence_id) or reason_rejected
    ) else 0
    reason_claim_supported = 1 if (
        reason_origin == "provider" and reason_evidence_id and not reason_rejected
    ) else 0
    claims_attempted = attempted + reason_claim_attempted
    claims_supported = surviving + reason_claim_supported
    claims_rejected = rejected + (reason_claim_attempted - reason_claim_supported)
    # A rejected reason costs the same as a rejected citation.
    unsupported = rejected + (1 if reason_rejected else 0)

    tokens = tokens or {}
    return EvaluationMeasures(
        action=action,
        case_key=case_key,
        valid_draft=valid_draft,
        attempted=True,
        validated=validated,
        surviving_claims=surviving,
        unsupported_claims=unsupported,
        claims_attempted=claims_attempted,
        claims_supported=claims_supported,
        claims_rejected=claims_rejected,
        preserved_conditions=preserved,
        conditions_offered=offered,
        dropped_conditions=dropped,
        contradicted_conditions=contradicted,
        actionable_questions=len(actionable),
        unactionable_questions=unactionable,
        criteria_met=criteria_met,
        criteria_missing=criteria_missing,
        attempted_citations=attempted,
        rejected_citations=rejected,
        delivered_citations=delivered,
        citation_rejections=tuple(dict(item) for item in citation_rejections),
        excerpts_offered=len(packet.get("spans") or []),
        reason_node_id=reason_node_id,
        reason_evidence_id=reason_evidence_id,
        reason_origin=reason_origin,
        reason_rejected=reason_rejected,
        origin=origin,
        fallback=fallback,
        abstained=is_abstained,
        abstention_reason=abstention_reason or _text(payload.get("abstention_reason")),
        valid_abstention=valid_abstention,
        latency_ms=latency_ms,
        first_preview_ms=latency_ms if first_preview_ms is None else first_preview_ms,
        aborted=aborted,
        tokens_prompt=tokens.get("prompt"),
        tokens_completion=tokens.get("completion"),
        tokens_reasoning=tokens.get("reasoning"),
        tokens_total=tokens.get("total"),
        charge_microusd=charge_microusd,
        charge_reserved_microusd=charge_reserved_microusd,
        charge_reported_microusd=charge_reported_microusd,
        charge_state=charge_state,
        parse_failures=parse_failures,
        schema_failures=schema_failures,
        reference_failures=reference_failures,
    )


def score_blocked(action: str, case_key: str, code: str, *, latency_ms: int = 0) -> EvaluationMeasures:
    """A refused case is a data point, not a missing row.

    The envelope refusing a withdrawn card never reaches a provider, so there is
    no draft to score; the receipt still counts it, so a refused subset cannot
    look like a suite that never ran.
    """
    return EvaluationMeasures(
        action=action,
        case_key=case_key,
        valid_draft=False,
        attempted=False,
        blocked=True,
        blocked_code=code,
        latency_ms=latency_ms,
        first_preview_ms=latency_ms,
        origin="refused",
    )


def percentile(values: Sequence[int | float], fraction: float) -> int | float | None:
    """Nearest-rank percentile; None for an empty sample, never zero."""
    ordered = sorted(float(value) for value in values)
    if not ordered:
        return None
    rank = max(0, math.ceil(fraction * len(ordered)) - 1)
    return ordered[min(rank, len(ordered) - 1)]


def summarize_latency(measures: Sequence[EvaluationMeasures]) -> dict[str, Any]:
    first = [m.first_preview_ms for m in measures if m.attempted]
    completion = [m.latency_ms for m in measures if m.attempted]
    return {
        "first_preview_p50_ms": percentile(first, 0.5),
        "first_preview_p95_ms": percentile(first, 0.95),
        "completion_p50_ms": percentile(completion, 0.5),
        "completion_p95_ms": percentile(completion, 0.95),
        "completion_max_ms": max(completion) if completion else None,
    }


def summarize_tokens(measures: Sequence[EvaluationMeasures]) -> dict[str, Any]:
    reported = [m for m in measures if m.tokens_total is not None]
    return {
        "reported_calls": len(reported),
        "unreported_calls": len(measures) - len(reported),
        "prompt": sum(m.tokens_prompt or 0 for m in reported),
        "completion": sum(m.tokens_completion or 0 for m in reported),
        "reasoning": sum(m.tokens_reasoning or 0 for m in reported),
        "total": sum(m.tokens_total or 0 for m in reported),
    }


def summarize_charges(measures: Sequence[EvaluationMeasures]) -> dict[str, Any]:
    reserved = [m for m in measures if m.charge_state == "reserved"]
    unknown = [m for m in measures if m.charge_state in {"uncertain", "unreported"}]
    reported = [m for m in measures if m.charge_state in {"settled", "zero"}]
    total = sum(m.charge_microusd or 0 for m in reported) if reported else None
    useful = sum(1 for m in measures if m.useful)
    return {
        "reserved_calls": len(reserved),
        "reported_calls": len(reported),
        "unknown_calls": len(unknown),
        "total_microusd": total,
        "cost_per_useful_microusd": (
            round(total / useful) if total is not None and useful else None
        ),
    }


def paired_table(measures: Sequence[EvaluationMeasures]) -> dict[str, dict[str, Any]]:
    """Attempted / validated / fallback / abstained / supported / useful, per action."""
    by_action: dict[str, list[EvaluationMeasures]] = {}
    for measure in measures:
        by_action.setdefault(measure.action, []).append(measure)
    table: dict[str, dict[str, Any]] = {}
    for action in sorted(by_action):
        rows = by_action[action]
        attempted = sum(1 for row in rows if row.attempted)
        validated = sum(1 for row in rows if row.validated)
        fallback = sum(1 for row in rows if row.fallback)
        abstained = sum(1 for row in rows if row.abstained)
        supported = sum(row.claims_supported for row in rows)
        attempted_claims = sum(row.claims_attempted for row in rows)
        table[action] = {
            "n": len(rows),
            "attempted": attempted,
            "validated": validated,
            "fallback": fallback,
            "abstained": abstained,
            "valid_abstentions": sum(1 for row in rows if row.valid_abstention),
            "supported": supported,
            "claims_attempted": attempted_claims,
            "claim_support_rate": (
                round(supported / attempted_claims, 4) if attempted_claims else None
            ),
            "useful": sum(1 for row in rows if row.useful),
            "template_rate": round(fallback / len(rows), 4) if rows else None,
            # M1.5: the row a release reads keeps each stage and each citation
            # denominator per action, not just in the whole-run totals.
            "cases": len(rows),
            "usable": sum(1 for row in rows if row.useful),
            "fallbacks": fallback,
            "parse_failures": sum(row.parse_failures for row in rows),
            "schema_failures": sum(row.schema_failures for row in rows),
            "reference_failures": sum(row.reference_failures for row in rows),
            "attempted_citations": sum(row.attempted_citations for row in rows),
            "rejected_citations": sum(row.rejected_citations for row in rows),
            "delivered_citations": sum(row.delivered_citations for row in rows),
            "excerpts_offered": sum(row.excerpts_offered for row in rows),
            # Conditions are counted where the response schema can express them
            # (deconstruct); every other action reports 0 offered by definition.
            "conditions_offered": sum(row.conditions_offered for row in rows),
            "conditions_preserved": sum(row.preserved_conditions for row in rows),
            "conditions_contradicted": sum(len(row.contradicted_conditions) for row in rows),
            "conditions_omitted": sum(len(row.dropped_conditions) for row in rows),
        }
    return table


def summarise(measures: Sequence[EvaluationMeasures]) -> dict[str, Any]:
    """The one row a release decision reads, with denominators kept apart."""
    rows = list(measures)
    if not rows:
        return {"n": 0, "cases": 0, "table": {}}
    by_action = paired_table(rows)
    attempts = [row for row in rows if row.attempted]
    origin_counts: dict[str, int] = {}
    for row in rows:
        origin_counts[row.origin] = origin_counts.get(row.origin, 0) + 1
    return {
        "n": len(rows),
        "cases": len(rows),
        "attempted": len(attempts),
        "validated": sum(1 for row in rows if row.validated),
        "fallback": sum(1 for row in rows if row.fallback),
        "fallbacks": sum(1 for row in rows if row.fallback),
        "valid_drafts": sum(1 for row in rows if row.valid_draft),
        "usable": sum(1 for row in rows if row.useful),
        "abstained": sum(1 for row in rows if row.abstained),
        "valid_abstentions": sum(1 for row in rows if row.valid_abstention),
        "useful": sum(1 for row in rows if row.useful),
        "supported_claims": sum(row.claims_supported for row in rows),
        "unsupported_claims": sum(row.unsupported_claims for row in rows),
        "claims_attempted": sum(row.claims_attempted for row in rows),
        "claim_support_rate": (
            round(
                sum(row.claims_supported for row in rows)
                / sum(row.claims_attempted for row in rows),
                4,
            )
            if sum(row.claims_attempted for row in rows)
            else None
        ),
        "surviving_claims": sum(row.surviving_claims for row in rows),
        "preserved_conditions": sum(row.preserved_conditions for row in rows),
        "conditions_offered": sum(row.conditions_offered for row in rows),
        "dropped_conditions": sorted({name for row in rows for name in row.dropped_conditions}),
        "contradicted_conditions": sorted(
            {name for row in rows for name in row.contradicted_conditions}
        ),
        "actionable_questions": sum(row.actionable_questions for row in rows),
        "unactionable_questions": sum(len(row.unactionable_questions) for row in rows),
        "attempted_citations": sum(row.attempted_citations for row in rows),
        "rejected_citations": sum(row.rejected_citations for row in rows),
        "delivered_citations": sum(row.delivered_citations for row in rows),
        "excerpts_offered": sum(row.excerpts_offered for row in rows),
        "aborts": sum(1 for row in rows if row.aborted),
        "blocked": sum(1 for row in rows if row.blocked),
        # M1.5: three provider-output stages, counted apart at the row and the
        # per-action level; a reference rejection is not a schema failure.
        "parse_failures": sum(row.parse_failures for row in rows),
        "schema_failures": sum(row.schema_failures for row in rows),
        "reference_failures": sum(row.reference_failures for row in rows),
        "template_rate": round(
            sum(1 for row in rows if row.fallback) / len(rows), 4
        ),
        "origins": origin_counts,
        "charge_states": {
            state: sum(1 for row in rows if row.charge_state == state)
            for state in sorted({row.charge_state for row in rows})
        },
        # Per-machine timing is not part of the deterministic row: a report that
        # committed it would change on every run. Receipts compute it from the
        # same measures with summarize_latency().
        "tokens": summarize_tokens(rows),
        "charges": summarize_charges(rows),
        "table": by_action,
        "by_action": by_action,
        "latency_ms_max": max(row.latency_ms for row in rows),
        "charge_microusd_total": (
            None
            if all(row.charge_microusd is None for row in rows)
            else sum(row.charge_microusd or 0 for row in rows)
        ),
    }


def build_receipt(
    measures: Sequence[EvaluationMeasures],
    dataset: Mapping[str, Any],
    *,
    window_start: str,
    window_end: str,
    settings: Mapping[str, Any] | None = None,
    aborts: int = 0,
    conditions: Mapping[str, int] | None = None,
    human_gate: Mapping[str, Any] | None = None,
) -> dict[str, Any]:
    """EVAL-2: the receipt every scored run carries.

    A score without its dataset version, exclusion policy, settings, retries,
    fallback policy, N and window is not a measurement. Nothing here is inferred
    from the environment except what the caller passes.
    """
    rows = list(measures)
    summary = summarise(rows)
    return {
        "dataset": {
            "name": dataset.get("dataset"),
            "version": dataset.get("version"),
            "kind": dataset.get("kind"),
            "digest": dataset_digest(dataset),
            "frozen_at": dataset.get("frozen_at"),
        },
        "exclusion_policy": dict(dataset.get("exclusion_policy") or {}),
        "settings": dict(settings if settings is not None else dataset.get("settings") or {}),
        "window": {"start": window_start, "end": window_end},
        "n": len(rows),
        "conditions": dict(conditions or {}),
        "latency": summarize_latency(rows),
        "aborts": aborts + summary["aborts"],
        "template_rate": summary["template_rate"],
        "tokens": summary["tokens"],
        "charges": summary["charges"],
        "origins": summary["origins"],
        "outcomes": {
            outcome: sum(1 for row in rows if row.outcome == outcome)
            for outcome in sorted(CASE_OUTCOMES)
        },
        "table": summary["table"],
        "human_gate": dict(human_gate or {"status": "not_run", "agreement": None}),
    }


def dataset_digest(dataset: Mapping[str, Any]) -> str:
    payload = json.dumps(dataset, sort_keys=True, separators=(",", ":")).encode("utf-8")
    return hashlib.sha256(payload).hexdigest()


def load_dataset(name: str, directory: str | Path | None = None) -> dict[str, Any]:
    root = Path(directory) if directory is not None else CORPUS_DIR
    path = root / DATASET_FILES[name]
    if not path.is_file():
        raise CorpusError(f"dataset {name!r} is missing at {path}")
    dataset = json.loads(path.read_text(encoding="utf-8"))
    validate_dataset(dataset, expected_kind=name)
    return dataset


def _period_key(period: str) -> tuple[int, int] | None:
    match = PERIOD_PATTERN.match(period)
    if not match:
        return None
    return int(match.group(1)), int(match.group(2))


def validate_dataset(
    dataset: Mapping[str, Any], *, expected_kind: str | None = None
) -> list[str]:
    problems: list[str] = []
    if set(dataset) != DATASET_KEYS:
        problems.append(
            f"dataset keys differ: missing {sorted(DATASET_KEYS - set(dataset))}, "
            f"unexpected {sorted(set(dataset) - DATASET_KEYS)}"
        )
    if not _text(dataset.get("dataset")):
        problems.append("dataset has no name")
    if not DATASET_VERSION_PATTERN.match(str(dataset.get("version", ""))):
        problems.append("dataset version is not vN-YYYY-MM-DD")
    kind = dataset.get("kind")
    if kind not in DATASET_FILES:
        problems.append("dataset kind is not validation or sealed_test")
    if expected_kind is not None and kind != expected_kind:
        problems.append(f"dataset kind is {kind!r}, expected {expected_kind!r}")
    if not _text(dataset.get("frozen_at")):
        problems.append("dataset has no frozen_at timestamp")
    policy = dataset.get("exclusion_policy")
    if not isinstance(policy, dict):
        problems.append("exclusion_policy is not an object")
        policy = {}
    for key in ("sealed_industries", "sealed_periods"):
        if not isinstance(policy.get(key), list) or not policy.get(key):
            problems.append(f"exclusion_policy.{key} is empty")
    if _period_key(str(policy.get("development_cutoff", ""))) is None:
        problems.append("exclusion_policy.development_cutoff is not YYYY-Qn")
    settings = dataset.get("settings")
    if not isinstance(settings, dict):
        problems.append("settings is not an object")
    else:
        if settings.get("provider") not in {"fixture", "live"}:
            problems.append("settings.provider is not fixture or live")
        if not isinstance(settings.get("retries"), int) or settings.get("retries") < 0:
            problems.append("settings.retries is not a non-negative integer")
        if not _text(settings.get("fallback_policy")):
            problems.append("settings.fallback_policy is empty")

    cases = dataset.get("cases")
    if not isinstance(cases, list) or not cases:
        problems.append("cases is empty")
        cases = []
    ids: set[str] = set()
    origins: set[str] = set()
    for case in cases:
        case_id = case.get("id")
        where = f"case {case_id!r}"
        if not _text(case_id):
            problems.append("a case has no id")
            continue
        if case_id in ids:
            problems.append(f"{where}: duplicate id")
        ids.add(str(case_id))
        if case.get("action") not in skills.SKILL_IDS:
            problems.append(f"{where}: action is not a registered skill")
        if case.get("condition") not in CONDITIONS:
            problems.append(f"{where}: condition is not one the queue names")
        if not _text(case.get("industry")) or not _text(case.get("period")):
            problems.append(f"{where}: industry and period are required")
        if _period_key(str(case.get("period", ""))) is None:
            problems.append(f"{where}: period is not YYYY-Qn")
        if not isinstance(case.get("expect"), dict) or not case.get("expect"):
            problems.append(f"{where}: expect is empty")
        if not _text(case.get("graph")):
            problems.append(f"{where}: no graph fixture is named")
        origin_case = str(case.get("origin_case") or case_id)
        origins.add(origin_case)

    # The exclusion policy is a datum, not a comment: a development case may not
    # belong to the sealed industry or a sealed/later period.
    sealed_industries = {str(item).lower() for item in policy.get("sealed_industries") or []}
    sealed_periods = {str(item) for item in policy.get("sealed_periods") or []}
    cutoff = _period_key(str(policy.get("development_cutoff", "")))
    if kind == "validation" and cutoff is not None:
        for case in cases:
            industry = str(case.get("industry", "")).lower()
            period = str(case.get("period", ""))
            where = f"case {case.get('id')!r}"
            if industry in sealed_industries:
                problems.append(f"{where}: a sealed industry is in the development corpus")
            if period in sealed_periods:
                problems.append(f"{where}: a sealed period is in the development corpus")
            parsed = _period_key(period)
            if parsed is not None and parsed > cutoff:
                problems.append(f"{where}: a later period is in the development corpus")
    if kind == "sealed_test":
        sealed_hit = any(
            str(case.get("industry", "")).lower() in sealed_industries
            or str(case.get("period", "")) in sealed_periods
            for case in cases
        )
        if not sealed_hit:
            problems.append("the sealed corpus contains nothing the policy keeps sealed")
    if problems:
        raise CorpusError("; ".join(problems))
    return problems


def validate_split(
    validation: Mapping[str, Any], sealed: Mapping[str, Any]
) -> list[str]:
    """Original cases are split before variants; the two sides never share one.

    A case whose `origin_case` differs from its own id is a variant. A variant
    must stay on the same side as its original, and no original may appear on
    both sides - otherwise the sealed number is a rehearsal of the development
    number.
    """
    problems: list[str] = []

    def side_cases(dataset: Mapping[str, Any]) -> list[Mapping[str, Any]]:
        return list(dataset.get("cases") or [])

    def origins(dataset: Mapping[str, Any]) -> dict[str, str]:
        found: dict[str, str] = {}
        for case in side_cases(dataset):
            case_id = str(case.get("id"))
            found[case_id] = str(case.get("origin_case") or case_id)
        return found

    validation_origins = origins(validation)
    sealed_origins = origins(sealed)
    overlap = set(validation_origins) & set(sealed_origins)
    if overlap:
        problems.append(f"case ids appear on both sides: {sorted(overlap)}")
    for side, mapping in (("validation", validation_origins), ("sealed", sealed_origins)):
        for case_id, origin in mapping.items():
            if origin != case_id and origin not in mapping:
                problems.append(
                    f"{side} variant {case_id!r} names an original {origin!r} not on its side"
                )
    shared_origins = set(validation_origins.values()) & set(sealed_origins.values())
    if shared_origins:
        problems.append(f"an original case has variants on both sides: {sorted(shared_origins)}")
    if problems:
        raise CorpusError("; ".join(problems))
    return problems


AGREEMENT_VERSION = "axiom-usefulness/2"


def _review_manifest(rows) -> str:
    return dataset_digest({"cases": [[row.get("case_id"), row.get("action")] for row in rows]})


def label_sheet(
    dataset: Mapping[str, Any], cases: Iterable[Mapping[str, Any]] | None = None
) -> dict[str, Any]:
    """The blind-review sheet, deliberately empty.

    Two humans label independently; the instrument's score is hidden from them.
    A blank slot is reported as not run, never as agreement. `score_agreement`
    returns None until both reviewer slots are filled.
    """
    rows = list(cases if cases is not None else dataset.get("cases") or [])
    return {
        "instrument": AGREEMENT_VERSION,
        "allowed_useful": [True, False, "cannot_tell", None],
        "dataset_digest": dataset_digest(dataset),
        "case_count": len(rows),
        "case_manifest_sha256": _review_manifest([
            {"case_id": case.get("id"), "action": case.get("action")} for case in rows
        ]),
        "protocol": "blind-two-reviewer",
        "status": "not_run",
        "dataset": dataset.get("dataset"),
        "dataset_version": dataset.get("version"),
        "fields": [
            "supports_each_claim",
            "criteria_met",
            "abstention_warranted",
            "useful",
            "notes",
        ],
        "reviewers": ["reviewer_a", "reviewer_b"],
        "cases": [
            {
                "case_id": case.get("id"),
                "action": case.get("action"),
                "condition": case.get("condition"),
                "reviewer_a": {"useful": None, "criteria_met": None, "notes": None},
                "reviewer_b": {"useful": None, "criteria_met": None, "notes": None},
                "adjudication": {
                    "reviewer_a": None,
                    "reviewer_b": None,
                    "disagreements": [],
                    "resolved_by": None,
                    "resolved_at": None,
                    "agreement": None,
                },
            }
            for case in rows
        ],
        "agreement": None,
        "note": (
            "No reviewer agreement is claimed. Filling both reviewer slots and the "
            "adjudication record is the human step; score_agreement() refuses a "
            "partially filled sheet. Keep the original labels. Use cannot_tell "
            "to record an explicit judgment; leave an unreviewed slot null."
        ),
    }


def agreement_report(sheet: Mapping[str, Any]) -> dict[str, Any]:
    """A descriptive, pre-adjudication receipt. Missing is not a fourth vote.

    No reviewer notes, response content or source/case identifiers leave the sheet.
    Existing unversioned sheets are identified, never rewritten in place.
    """
    if not isinstance(sheet, Mapping):
        raise CorpusError("Expected a reviewer sheet object.")
    rows = sheet.get("cases")
    source = sheet.get("instrument", "legacy-unversioned")
    if source not in (AGREEMENT_VERSION, "legacy-unversioned") or not isinstance(rows, list):
        raise CorpusError("Expected a legacy or v2 reviewer sheet with a case list.")
    labels = ("true", "false", "cannot_tell")
    counts = {key: {label: 0 for label in (*labels, "missing")} for key in ("reviewer_a", "reviewer_b")}
    used = set()
    pairs = []
    disagreements = []
    frozen = []

    def vote(slot):
        if slot is not None and not isinstance(slot, Mapping):
            raise CorpusError("Every reviewer slot must be an object or missing.")
        value = slot.get("useful") if slot else None
        if value is None or (isinstance(value, str) and not value.strip()):
            return "missing"
        if type(value) is bool:
            return "true" if value else "false"
        if value in ("cannot_tell", "cannot tell"):
            return "cannot_tell"
        raise CorpusError("A usefulness label must be boolean, cannot_tell or blank.")

    for ordinal, row in enumerate(rows, 1):
        if not isinstance(row, Mapping):
            raise CorpusError("Every reviewer row must be an object.")
        key = row.get("case_id")
        if source == AGREEMENT_VERSION:
            if not isinstance(key, str) or not key.strip() or key.strip() in used:
                raise CorpusError("Every v2 reviewer row must have a distinct case ID.")
            used.add(key.strip())
        left, right = (vote(row.get(name)) for name in counts)
        counts["reviewer_a"][left] += 1
        counts["reviewer_b"][right] += 1
        frozen.append([key, row.get("action"), left, right])
        if "missing" not in (left, right):
            pairs.append((left, right))
            if left != right:
                disagreements.append(ordinal)

    total = len(rows)
    if source == AGREEMENT_VERSION and (
        type(sheet.get("case_count")) is not int or sheet.get("case_count") != total
        or sheet.get("case_manifest_sha256") != _review_manifest(rows)
    ):
        raise CorpusError("Reviewer cases differ from the issued manifest.")
    complete = total > 0 and total == len(pairs)
    report = {
        "instrument": AGREEMENT_VERSION,
        "source_instrument": source,
        "status": "descriptive_only" if complete else "not_run",
        "coverage": {
            "cases": total, "paired_cases": len(pairs),
            "missing_slots": sum(group["missing"] for group in counts.values()),
            "reviewers": counts,
        },
        "disagreement_rows": disagreements,
        "agreement": None,
        "labels_sha256": dataset_digest({
            "rows": frozen, "instrument": source, "corpus": sheet.get("dataset_digest"),
            "paired_scope": sheet.get("paired_scope_sha256"),
        }),
    }
    if not complete:
        return report
    # Integer products keep the degenerate denominator exact. Explicit cannot_tell
    # participates in both the observed and expected three-category marginals.
    matches = total - len(disagreements)
    chance = sum(counts["reviewer_a"][label] * counts["reviewer_b"][label] for label in labels)
    denominator = total * total - chance
    report["agreement"] = {
        "n": total,
        "matches": matches,
        "observed_agreement": round(matches / total, 4),
        "expected_agreement": round(chance / (total * total), 4),
        "kappa": round((matches * total - chance) / denominator, 4) if denominator else None,
        "kappa_status": "defined" if denominator else "undefined_no_variation",
    }
    return report


def score_agreement(sheet: Mapping[str, Any]) -> dict[str, Any] | None:
    """Compatibility entry point. Incomplete sheets still return None."""
    return agreement_report(sheet)["agreement"]


def paired_review_sheet(
    dataset: Mapping[str, Any], cases: Sequence[Mapping[str, Any]], config: Mapping[str, Any],
) -> dict[str, Any]:
    """Blind candidate usefulness labels; bind them to this pair, not to an efficacy claim."""
    sheet = label_sheet(dataset, cases)
    sheet["paired_scope_sha256"] = dataset_digest({
        "corpus": sheet["dataset_digest"],
        "cases": sheet["case_manifest_sha256"],
        "config": config,
        "instrument": AGREEMENT_VERSION,
        "target": "secondary",
    })
    return sheet


def paired_review_receipt(
    dataset: Mapping[str, Any], cases: Sequence[Mapping[str, Any]], config: Mapping[str, Any],
    sheet: Mapping[str, Any] | None = None,
) -> dict[str, Any]:
    """Refuse a cross-corpus, cherry-picked or differently configured label sheet.

    A matching manifest only identifies the intended candidate and cases. It
    cannot certify reviewers' independence, the outputs they saw or a win.
    """
    expected = paired_review_sheet(dataset, cases, config)
    if sheet is None:
        sheet = expected
    keys = ("instrument", "paired_scope_sha256", "dataset_digest", "case_count", "case_manifest_sha256")
    if not isinstance(sheet, Mapping) or any(sheet.get(key) != expected[key] for key in keys):
        raise CorpusError("Reviewer sheet does not match this paired evaluation.")
    return {
        **agreement_report(sheet),
        "paired_scope_sha256": expected["paired_scope_sha256"],
        "target": "secondary_usefulness",
        "independence_verified": False,
        "improvement_established": False,
    }


def condition_counts(cases: Iterable[Mapping[str, Any]]) -> dict[str, int]:
    counts: dict[str, int] = {}
    for case in cases:
        condition = str(case.get("condition"))
        counts[condition] = counts.get(condition, 0) + 1
    return counts
