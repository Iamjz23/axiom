"""Local, deterministic action payloads.

These are not model output. They are labeled templates used when no provider is
configured, and they are also the fallback when provider output fails its
contract. Every value is derived from the packet or explicitly unknown.
"""

from __future__ import annotations

import hashlib
import json
from typing import Any

from . import fixtures_v1

FIXTURE_VERSION = fixtures_v1.VERSION


def _nodes(packet: dict[str, Any]) -> list[dict[str, Any]]:
    return packet.get("nodes", [])


def _by_family(packet: dict[str, Any], family: str) -> list[dict[str, Any]]:
    return [node for node in _nodes(packet) if node["data"].get("family") == family]


def _citations(packet: dict[str, Any], target_key: str | None = None) -> list[dict[str, str]]:
    citations = []
    for span in packet.get("spans", []):
        quote = span.get("quote", "")
        if 8 <= len(quote) <= 200:
            citation = {"source_id": span["source_id"], "quote": quote}
            if target_key:
                citation["target_key"] = target_key
            citations.append(citation)
    return citations


def deconstruct(packet: dict[str, Any]) -> dict[str, Any]:
    args = packet.get("args", {})
    topic = (args.get("topic") or "").strip()
    lowered = topic.lower()
    demand = _by_family(packet, "demand")[0] if _by_family(packet, "demand") else None
    processes = _by_family(packet, "process")
    economics = _by_family(packet, "economics")[0] if _by_family(packet, "economics") else None

    if "account" in lowered:
        topic_set = fixtures_v1.TOPICS["accounting"]
    elif "dispatch" in lowered:
        topic_set = fixtures_v1.TOPICS["dispatch"]
    else:
        topic_set = None

    if topic_set is not None:
        steps = [dict(step) for step in topic_set["steps"]]
        payer = topic_set["payer"]
        trigger = topic_set["trigger"]
        outcome = topic_set["outcome"]
        question = topic_set["question"]
    elif processes:
        steps = [
            {
                "key": node["id"],
                "title": node["data"].get("title", "Untitled step"),
                "actor": node["data"].get("actor") or "unknown",
                "tag": node["data"].get("tag") or "Unstructured Intake",
            }
            for node in processes
        ]
        payer = (demand or {}).get("data", {}).get("actor") or "unknown"
        trigger = (demand or {}).get("data", {}).get("title") or "Starting hypothesis"
        outcome = (economics or {}).get("data", {}).get("title") or "Unknown outcome"
        question = "Which handoff releases the work without its required check?"
    else:
        steps = [
            {"key": "read", "title": "Read the posting", "actor": "unknown", "tag": "Unstructured Intake"},
            {"key": "owns", "title": "Name the owned output", "actor": "unknown", "tag": "Human Liability"},
            {"key": "sample", "title": "Build a work sample", "actor": "unknown", "tag": "Rule Check"},
        ]
        payer, trigger, outcome = "unknown", topic or "one word", "a work sample"
        question = "Which responsibility is published but never measured?"

    return {
        "payer": payer,
        "trigger": trigger,
        "outcome": outcome,
        "unit_label": topic_set.get("unit_label") if topic_set else None,
        "decision_owner": topic_set.get("decision_owner") if topic_set else None,
        "steps": steps,
        "open_question": question,
        "citations": _citations(
            packet,
            steps[0]["key"] if steps else None,
        ),
    }


def challenge(packet: dict[str, Any]) -> dict[str, Any]:
    target = packet.get("target") or {}
    processes = _by_family(packet, "process")
    target_id = target.get("id") or (processes[0]["id"] if processes else "route")
    return {
        "target_id": target_id,
        "rival": "Late or incomplete inputs may explain the queue even when the check itself is quick.",
        "prediction": "Late arrivals should cluster after the promised cutoff.",
        "question": "For the last order that missed dispatch, when did the final file and approval arrive?",
        "failure_if_ignored": "Faster checking could leave dispatch times unchanged.",
    }


def rewire(packet: dict[str, Any]) -> dict[str, Any]:
    processes = _by_family(packet, "process")
    target = processes[0] if processes else None
    target_id = target["id"] if target else "route"
    resource_id = (target or {}).get("data", {}).get("resourceId") or None
    option = packet.get("args", {}).get("option", "default")
    if target is None:
        edits: list[dict[str, Any]] = []
        name = "No process to rewire"
    elif option == "incumbent_responds":
        name = "Incumbent response with an owned release"
        edits = [
            {"op": "set_actor", "target_id": target_id, "actor": "Incumbent operator"},
            {
                "op": "insert_step",
                "target_id": target_id,
                "title": "Incumbent response check",
                "seconds": 90,
                **({"resource_id": resource_id} if resource_id else {}),
            },
        ]
    elif option == "borrow_mechanism":
        name = "Borrowed mechanism with a different batch"
        edits = [
            {"op": "set_batch_size", "target_id": target_id, "batch_size": 2},
            {
                "op": "insert_step",
                "target_id": target_id,
                "title": "Borrowed mechanism check",
                "seconds": 60,
                **({"resource_id": resource_id} if resource_id else {}),
            },
        ]
    else:
        name = "Structured intake with a retained review"
        edits = [
            {
                "op": "insert_step",
                "target_id": target_id,
                "title": "Reviewer check",
                "seconds": 60,
                **({"resource_id": resource_id} if resource_id else {}),
            }
        ]
    operator = {
        "incumbent_responds": "assist_and_review",
        "borrow_mechanism": "batch_compatible",
    }.get(option, "standardize_artifact")
    return {
        "name": name,
        "target_id": target_id,
        "operator": operator,
        "edits": edits,
        "before": "Scoping begins on an unstructured request, and the missing field is found at review.",
        "after": "A reviewer checks the request for missing fields before the queue admits it.",
        "burden": "One extra minute of reviewer time on every order, including the clean ones.",
        "guard": "The intake gate's completeness condition.",
        "evidence_requirement": "A log of rejected requests with the field that was missing.",
        "rollback": "Remove the inserted step; the branch returns to the baseline timings.",
        "assumption": "A short review after intake catches missing fields before sign-off.",
        "new_burden": "The reviewer must spend one minute on every order, including clean ones.",
        "risk": "The review step consumes the same operator pool it was meant to relieve.",
        "falsifier": "Measure reviewer minutes per order with and without the check.",
    }


def drill(packet: dict[str, Any]) -> dict[str, Any]:
    args = packet.get("args", {})
    phase = args.get("phase", "mechanism")
    families = args.get("families") or ["capacity_and_bottleneck"]
    seed = json.dumps(
        {key: packet.get(key) for key in ("branch_id", "base_rev", "args")},
        sort_keys=True,
    )
    digest = hashlib.sha256(seed.encode("utf-8")).hexdigest()
    family = families[int(digest[:8], 16) % len(families)]
    return {
        "family": family,
        "phase": phase,
        "lead_in": fixtures_v1.LEAD_INS[family],
    }


def battle_card(packet: dict[str, Any]) -> dict[str, Any]:
    args = packet.get("args", {})
    fmt = args.get("format", "interview")
    evidence = _by_family(packet, "evidence")
    supported = [node["id"] for node in evidence if node["data"].get("review") == "supported"]
    assumed = [
        node["id"]
        for node in evidence
        if node["data"].get("review") in (None, "assumed")
    ]
    contradicted = [
        node["id"] for node in evidence if node["data"].get("review") == "contradicted"
    ]
    questions = [node["id"] for node in _by_family(packet, "action")][:3]
    candidates = []
    for node in _by_family(packet, "economics"):
        candidates = [item.get("id") for item in node["data"].get("candidates", [])]
    if fmt == "pilot":
        claim_ids = (supported + assumed)[:3]
        risk_ids = contradicted[:3]
        experiment = candidates[0] if candidates else None
    else:
        claim_ids = (supported + assumed)[:4]
        risk_ids = contradicted[:2]
        experiment = None
    return {
        "format": fmt,
        "claim_ids": claim_ids,
        "risk_ids": risk_ids,
        "question_ids": questions,
        "experiment_id": experiment,
    }


BUILDERS = {
    "deconstruct": deconstruct,
    "challenge": challenge,
    "rewire": rewire,
    "drill": drill,
    "battle-card": battle_card,
}


def payload(action: str, packet: dict[str, Any]) -> dict[str, Any]:
    return BUILDERS[action](packet)
