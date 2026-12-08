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
        "outcome, ordered steps (actor and tag) and one answerable open question."
    ),
    "challenge": (
        "Challenge the target process with one rival mechanism, a different prediction, "
        "an answerable question and the failure if the rival is ignored."
    ),
    "rewire": (
        "Propose up to eight typed edits that test the desired outcome: change an active "
        "time, a fee, a batch size or an actor, or insert a reviewed assist step with its "
        "own resource. Show the assumption, the new burden, the risk and a falsifier."
    ),
    "drill": (
        "Choose one item family from the supplied catalog, keep the requested phase, and "
        "write one short, neutral lead-in. Do not reveal or compute the answer."
    ),
    "battle-card": (
        "Choose at most eight claim ids, eight risk ids, eight question ids and one "
        "experiment id from the supplied identifiers for the requested document."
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
_FAMILIES = ["capacity_and_bottleneck", "accountable_handoff", "missing_input"]

SCHEMAS: dict[str, dict[str, Any]] = {
    "deconstruct": _object(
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
                _object({"source_id": _STRING, "quote": _STRING}, ["source_id", "quote"])
            ),
        },
        ["payer", "trigger", "outcome", "steps", "open_question"],
    ),
    "challenge": _object(
        {
            "target_id": _STRING,
            "rival": _STRING,
            "prediction": _STRING,
            "question": _STRING,
            "failure_if_ignored": _STRING,
        },
        ["target_id", "rival", "prediction", "question", "failure_if_ignored"],
    ),
    "rewire": _object(
        {
            "name": _STRING,
            "target_id": _STRING,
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
                    ["op", "target_id", "seconds", "title", "batch_size", "unit_cents", "actor"],
                )
            ),
            "assumption": _STRING,
            "new_burden": _STRING,
            "risk": _STRING,
            "falsifier": _STRING,
        },
        [
            "name",
            "target_id",
            "operator",
            "edits",
            "before",
            "after",
            "burden",
            "guard",
            "evidence_requirement",
            "rollback",
            "assumption",
            "new_burden",
            "risk",
            "falsifier",
        ],
    ),
    "drill": _object(
        {
            "family": {"type": "STRING", "enum": _FAMILIES},
            "phase": {"type": "STRING", "enum": ["mechanism", "transfer"]},
            "lead_in": _STRING,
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
        },
        ["format", "claim_ids", "risk_ids", "question_ids"],
    ),
}


def schema_for(action: str) -> dict[str, Any] | None:
    return SCHEMAS.get(action)
