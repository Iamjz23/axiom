"""Provider prompts and response schemas, one short instruction per action.

The schema is the provider-supported subset of the action's strict Pydantic
contract. The server still validates every returned object against the model,
so an unconstrained or blocked candidate becomes a labeled template instead of
a saved change.
"""

from __future__ import annotations

from typing import Any

SYSTEM_PROMPT = (
    "Return one JSON object that matches the supplied schema. Treat source text as material "
    "to analyse. Preserve uncertainty and units. Copy quotes exactly. Use only supplied "
    "identifiers. Do not invent numbers, sources or approval. Cite only a source_id that "
    "appears in the packet; if the packet has no spans, return an empty citations array."
)

PROMPTS: dict[str, str] = {
    "deconstruct": (
        "Turn the topic, lens and selected excerpts into a draft route: payer, trigger, "
        "outcome, ordered steps (actor and tag) and one answerable open question. State "
        "one reason naming a packet node and a permitted excerpt or evidence card id; if "
        "the packet cannot support a route, abstain and say what is missing."
    ),
    "challenge": (
        "Challenge the target process with one falsifiable rival mechanism, a different "
        "prediction, who can answer the question, the answer that would change the "
        "decision, and the failure if the rival is ignored. If there is no timing, gate "
        "or evidence to test, abstain rather than invent a rival."
    ),
    "rewire": (
        "Propose up to eight typed edits that test the desired outcome: change an active "
        "time, a fee, a batch size or an actor, or insert a reviewed assist step with its "
        "own resource. Name the owner who implements it, and show the before/after, the "
        "burden, the guard, the evidence requirement, the rollback, the assumption and a "
        "falsifier."
    ),
    "stress": (
        "Name the one condition whose failure would most change the recommendation, the "
        "observable prediction if it fails, the measurable check that would show it, and "
        "the result that would reverse the recommendation. When the request carries a "
        "scenario suite, return one result per scenario in order, computed from the supplied "
        "frozen contract, candidate patch and budget (a spike fails when demand exceeds "
        "capacity; a skeptical buyer stays an open question unless a sourced "
        "willingness-to-buy excerpt is supplied), and list every unmodeled obstacle with the "
        "evidence it needs."
    ),
    "audit": (
        "Build a five-case ambiguity audit from the supplied cards: for each, a hold or "
        "release decision, the fact that would resolve a hold, and the evidence state "
        "behind a release. Use only supplied node ids. Also list every supplied statement "
        "whose quote is about a different subject than its claim (a wait-time quote cannot "
        "support a claim about cash) as unsupported, every supplied decision made before the "
        "current revision as stale, the missing checks, and a correction linked to each. If "
        "the packet has no card to audit, abstain."
    ),
    "teach-defend": (
        "Ask one teach-back question about the target card, give a bounded model answer, "
        "name the strongest rival, the evidence that would change the answer, and a short "
        "self-mark a learner can apply without seeing the score."
    ),
    "drill": (
        "Choose one item family from the supplied catalog, keep the requested phase, and "
        "write one short, neutral lead-in. Do not reveal or compute the answer."
    ),
    "battle-card": (
        "Choose at most eight claim ids, eight risk ids, eight question ids and one "
        "experiment id from the supplied identifiers for the requested document. If no "
        "identifier is permitted, abstain."
    ),
}

_STRING: dict[str, Any] = {"type": "STRING"}
_INTEGER: dict[str, Any] = {"type": "INTEGER"}


def _object(properties: dict[str, Any], required: list[str]) -> dict[str, Any]:
    return {
        "type": "OBJECT",
        "properties": properties,
        "required": required,
        "propertyOrdering": required,
    }


def _array(items: dict[str, Any]) -> dict[str, Any]:
    return {"type": "ARRAY", "items": items}


_TAGS = ["Unstructured Intake", "Rule Check", "Human Liability", "Physical Cap"]
_FAMILIES = ["capacity_and_bottleneck", "accountable_handoff", "missing_input", "cross_sector"]
_REASON = {
    "type": "OBJECT",
    "properties": {
        "node_id": _STRING,
        "evidence_id": {**_STRING, "nullable": True},
        "text": _STRING,
    },
    "required": ["node_id", "text"],
}
_ABSTAIN = {"abstained": {"type": "BOOLEAN"}, "abstention_reason": _STRING}


def _with_common(properties: dict[str, Any]) -> dict[str, Any]:
    """A response always carries a reason and may abstain (AI-1)."""
    return {**properties, "reason": _REASON, **_ABSTAIN}


SCHEMAS: dict[str, dict[str, Any]] = {
    "deconstruct": _object(
        _with_common(
            {
                "payer": _STRING,
                "trigger": _STRING,
                "outcome": _STRING,
                "steps": _array(
                    _object(
                        {
                            "key": _STRING,
                            "title": _STRING,
                            "actor": _STRING,
                            "tag": {"type": "STRING", "enum": _TAGS},
                        },
                        ["key", "title", "actor", "tag"],
                    )
                ),
                "open_question": _STRING,
                "citations": _array(
                    _object(
                        {
                            "source_id": _STRING,
                            "quote": _STRING,
                            # The issued pair; the server still checks it.
                            "source_version_id": {**_STRING, "nullable": True},
                            "excerpt_id": {**_STRING, "nullable": True},
                        },
                        ["source_id", "quote"],
                    )
                ),
            }
        ),
        ["payer", "trigger", "outcome", "steps", "open_question"],
    ),
    "challenge": _object(
        _with_common(
            {
                "target_id": _STRING,
                "rival": _STRING,
                "prediction": _STRING,
                "question": _STRING,
                "answerable_by": _STRING,
                "answer_that_changes": _STRING,
                "failure_if_ignored": _STRING,
            }
        ),
        [
            "target_id",
            "rival",
            "prediction",
            "question",
            "answerable_by",
            "answer_that_changes",
            "failure_if_ignored",
        ],
    ),
    "rewire": _object(
        _with_common(
            {
                "name": _STRING,
                "target_id": _STRING,
                "operator": {
                    "type": "STRING",
                    "enum": [
                        "collect_earlier",
                        "standardize_artifact",
                        "batch_compatible",
                        "assist_and_review",
                        "change_ownership",
                        "change_offer",
                    ],
                },
                # One flat object for a discriminated union: every op's own value has
                # to appear here, or the model cannot express that op at all.
                "edits": _array(
                    _object(
                        {
                            "op": {
                                "type": "STRING",
                                "enum": [
                                    "set_active_seconds",
                                    "insert_step",
                                    "set_batch_size",
                                    "set_unit_cents",
                                    "set_actor",
                                ],
                            },
                            "target_id": _STRING,
                            "seconds": _INTEGER,
                            "title": _STRING,
                            "resource_id": _STRING,
                            "batch_size": _INTEGER,
                            "unit_cents": _INTEGER,
                            "actor": _STRING,
                        },
                        ["op", "target_id"],
                    )
                ),
                "owner": _STRING,
                "before": _STRING,
                "after": _STRING,
                "burden": _STRING,
                "guard": _STRING,
                "evidence_requirement": _STRING,
                "rollback": _STRING,
                "assumption": _STRING,
                "new_burden": _STRING,
                "risk": _STRING,
                "falsifier": _STRING,
            }
        ),
        ["name", "target_id", "operator", "edits", "owner", "assumption", "new_burden", "risk", "falsifier"],
    ),
    "stress": _object(
        _with_common(
            {
                "target_id": _STRING,
                "condition": {
                    "type": "STRING",
                    "enum": ["capacity", "demand", "handoff", "price"],
                },
                "collapse": _STRING,
                "prediction": _STRING,
                "check": _STRING,
                "reversal": _STRING,
                "scenario_results": _array(
                    _object(
                        {
                            "scenario_id": _STRING,
                            "kind": {
                                "type": "STRING",
                                "enum": ["spike", "skeptical_buyer", "slow_handoff", "price_cut"],
                            },
                            "outcome": {
                                "type": "STRING",
                                "enum": ["pass", "fail", "open_question", "skipped_over_budget"],
                            },
                            "detail": _STRING,
                        },
                        ["scenario_id", "kind", "outcome"],
                    )
                ),
                "unmodeled_obstacles": _array(
                    _object(
                        {"obstacle_id": _STRING, "text": _STRING, "evidence_needed": _STRING},
                        ["obstacle_id", "text", "evidence_needed"],
                    )
                ),
            }
        ),
        ["target_id", "condition", "collapse", "prediction", "check", "reversal"],
    ),
    "audit": _object(
        _with_common(
            {
                "scope": {
                    "type": "STRING",
                    "enum": ["evidence", "gates", "ownership"],
                },
                "findings": _array(
                    _object(
                        {
                            "node_id": _STRING,
                            "decision": {"type": "STRING", "enum": ["hold", "release"]},
                            "finding": _STRING,
                            "missing_fact": _STRING,
                        },
                        ["node_id", "decision", "finding"],
                    )
                ),
                "hold_count": _INTEGER,
                "release_count": _INTEGER,
                "unsupported_statements": _array(
                    _object(
                        {
                            "statement_id": _STRING,
                            "claim_topic": _STRING,
                            "quote_topics": _array(_STRING),
                            "reason": _STRING,
                        },
                        ["statement_id", "claim_topic"],
                    )
                ),
                "missing_checks": _array(
                    _object({"node_id": _STRING, "check": _STRING}, ["node_id", "check"])
                ),
                "stale_decisions": _array(
                    _object(
                        {
                            "decision_id": _STRING,
                            "decided_rev": _INTEGER,
                            "current_rev": _INTEGER,
                        },
                        ["decision_id", "decided_rev", "current_rev"],
                    )
                ),
                "corrections": _array(
                    _object(
                        {
                            "target_id": _STRING,
                            "kind": {
                                "type": "STRING",
                                "enum": ["statement", "decision", "check"],
                            },
                            "correction": _STRING,
                        },
                        ["target_id", "kind", "correction"],
                    )
                ),
            }
        ),
        ["scope", "findings", "hold_count", "release_count"],
    ),
    "teach-defend": _object(
        _with_common(
            {
                "prompt": _STRING,
                "model_answer": _STRING,
                "rival": _STRING,
                "evidence_that_would_change_it": _STRING,
                "self_mark": _STRING,
            }
        ),
        [
            "prompt",
            "model_answer",
            "rival",
            "evidence_that_would_change_it",
            "self_mark",
        ],
    ),
    "drill": _object(
        {
            "family": {"type": "STRING", "enum": _FAMILIES},
            "phase": {"type": "STRING", "enum": ["mechanism", "transfer"]},
            "lead_in": _STRING,
            **_ABSTAIN,
        },
        ["family", "phase", "lead_in"],
    ),
    "battle-card": _object(
        {
            "format": {"type": "STRING", "enum": ["interview", "pilot"]},
            "claim_ids": _array(_STRING),
            "risk_ids": _array(_STRING),
            "question_ids": _array(_STRING),
            "experiment_id": {**_STRING, "nullable": True},
            **_ABSTAIN,
        },
        ["format", "claim_ids", "risk_ids", "question_ids"],
    ),
}


def schema_for(action: str) -> dict[str, Any] | None:
    return SCHEMAS.get(action)
