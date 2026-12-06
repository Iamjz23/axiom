"""Local, deterministic action payloads.

These are not model output. They are labeled templates used when no provider is
configured, and they are also the fallback when provider output fails its
contract. Every value is derived from the packet or explicitly unknown.
"""

from __future__ import annotations

from typing import Any


def _nodes(packet: dict[str, Any]) -> list[dict[str, Any]]:
    return packet.get("nodes", [])


def _by_family(packet: dict[str, Any], family: str) -> list[dict[str, Any]]:
    return [node for node in _nodes(packet) if node["data"].get("family") == family]


def _citations(packet: dict[str, Any]) -> list[dict[str, str]]:
    citations = []
    for span in packet.get("spans", []):
        quote = span.get("quote", "")
        if 8 <= len(quote) <= 200:
            citations.append({"source_id": span["source_id"], "quote": quote})
    return citations


def deconstruct(packet: dict[str, Any]) -> dict[str, Any]:
    args = packet.get("args", {})
    topic = (args.get("topic") or "").strip()
    lowered = topic.lower()
    demand = _by_family(packet, "demand")[0] if _by_family(packet, "demand") else None
    processes = _by_family(packet, "process")
    economics = _by_family(packet, "economics")[0] if _by_family(packet, "economics") else None

    if "account" in lowered:
        steps = [
            {"key": "intake", "title": "Capture packet", "actor": "Client", "tag": "Unstructured Intake"},
            {"key": "identify", "title": "Identify case", "actor": "Desk clerk", "tag": "Rule Check"},
            {"key": "signoff", "title": "Reviewer sign-off", "actor": "Reviewer", "tag": "Human Liability"},
        ]
        payer, trigger, outcome = "Client", "Client packet", "Accepted packet"
        question = "Which packet misses the first check because the file is under another key?"
    elif "dispatch" in lowered:
        steps = [
            {"key": "call", "title": "Take the call", "actor": "Dispatcher", "tag": "Unstructured Intake"},
            {"key": "window", "title": "Check the access window", "actor": "Dispatcher", "tag": "Rule Check"},
            {"key": "crew", "title": "Dispatch crew", "actor": "Crew lead", "tag": "Physical Cap"},
        ]
        payer, trigger, outcome = "Homeowner", "Service request", "Completed visit"
        question = "Which access window fails first when the crew is already booked?"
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
        "steps": steps,
        "open_question": question,
        "citations": _citations(packet),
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
    return {
        "name": "Structured intake with a retained review",
        "target_id": target_id,
        "edits": (
            [
                {
                    "op": "insert_step",
                    "target_id": target_id,
                    "title": "Reviewer check",
                    "seconds": 60,
                }
            ]
            if target is not None
            else []
        ),
        "assumption": "A short review after intake catches missing fields before sign-off.",
        "new_burden": "The reviewer must spend one minute on every order, including clean ones.",
        "risk": "The review step consumes the same operator pool it was meant to relieve.",
        "falsifier": "Measure reviewer minutes per order with and without the check.",
    }


def drill(packet: dict[str, Any]) -> dict[str, Any]:
    phase = packet.get("args", {}).get("phase", "mechanism")
    return {
        "family": "capacity_and_bottleneck",
        "phase": phase,
        "lead_in": "A buyer asks for one more order before the weekly cutoff.",
    }


def battle_card(packet: dict[str, Any]) -> dict[str, Any]:
    evidence = [node["id"] for node in _by_family(packet, "evidence")][:4]
    questions = [node["id"] for node in _by_family(packet, "action")][:3]
    candidates = []
    for node in _by_family(packet, "economics"):
        candidates = [item.get("id") for item in node["data"].get("candidates", [])]
    return {
        "format": packet.get("args", {}).get("format", "interview"),
        "claim_ids": evidence,
        "risk_ids": [],
        "question_ids": questions,
        "experiment_id": candidates[0] if candidates else None,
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
