"""Local, deterministic action payloads.

These are not model output. They are labeled templates used when no provider is
configured, and they are also the fallback when provider output fails its
contract. Every value is derived from the packet or explicitly unknown.

Two rules shaped the W6c revision:

* a template that cannot ground a claim abstains instead of inventing one
  (challenge with no timing, gate or evidence; rewire with no process card;
  an audit with no cards; a battle-card with no permitted identifier);
* every payload carries a reason naming a packet node and a permitted evidence
  identifier when the packet issued one, because AI-1 makes the reason part of
  the response, not decoration on it.
"""

from __future__ import annotations

import hashlib
import json
import re
from typing import Any

from . import fixtures_v1, scrutiny

FIXTURE_VERSION = fixtures_v1.VERSION


def _nodes(packet: dict[str, Any]) -> list[dict[str, Any]]:
    return packet.get("nodes", [])


def _by_family(packet: dict[str, Any], family: str) -> list[dict[str, Any]]:
    return [node for node in _nodes(packet) if node["data"].get("family") == family]


def _target(packet: dict[str, Any]) -> dict[str, Any] | None:
    target = packet.get("target") or {}
    for node in _nodes(packet):
        if node.get("id") == target.get("id"):
            return node
    processes = _by_family(packet, "process")
    if processes:
        return processes[0]
    return _nodes(packet)[0] if _nodes(packet) else None


def _permitted(packet: dict[str, Any]) -> tuple[str | None, str | None]:
    """The first permitted evidence identifier, and its kind."""
    for span in packet.get("spans", []):
        if span.get("excerpt_id"):
            return "excerpt", str(span["excerpt_id"])
    for node in _by_family(packet, "evidence"):
        return "evidence_card", str(node["id"])
    return None, None


def _reason(
    packet: dict[str, Any], node: dict[str, Any] | None, text: str
) -> dict[str, Any]:
    kind, evidence_id = _permitted(packet)
    anchor = node or _target(packet)
    if anchor is None and _nodes(packet):
        anchor = _nodes(packet)[0]
    return {
        "node_id": str((anchor or {}).get("id") or ""),
        "evidence_id": evidence_id,
        "evidence_kind": kind,
        "evidence_state": "bound" if evidence_id else "none_permitted",
        "text": text,
    }


def _abstention(reason: dict[str, Any], why: str) -> dict[str, Any]:
    return {
        "reason": reason,
        "abstained": True,
        "abstention_reason": why,
    }


def _citations(packet: dict[str, Any], target_key: str | None = None) -> list[dict[str, str]]:
    citations = []
    for span in packet.get("spans", []):
        quote = span.get("quote", "")
        if 8 <= len(quote) <= 200:
            citation: dict[str, str] = {"source_id": span["source_id"], "quote": quote}
            # The issued pair travels with the citation; binding resolves it
            # rather than searching for the same words in another excerpt.
            if span.get("excerpt_id"):
                citation["excerpt_id"] = str(span["excerpt_id"])
            if span.get("source_version_id"):
                citation["source_version_id"] = str(span["source_version_id"])
            if target_key:
                citation["target_key"] = target_key
            citations.append(citation)
    return citations


def _ungrounded(target: dict[str, Any] | None) -> bool:
    """No timing, no gate, no evidence: a challenge has nothing to test."""
    data = (target or {}).get("data") or {}
    timed = data.get("activeSeconds") is not None or data.get("setupSeconds") is not None
    gated = bool(data.get("gates"))
    return not timed and not gated


_NUMBER_WORDS = {
    "one": 1, "two": 2, "three": 3, "four": 4, "five": 5, "six": 6,
    "seven": 7, "eight": 8, "nine": 9, "ten": 10, "eleven": 11, "twelve": 12,
    "twenty": 20,
}


def _conflicting_quotes(packet: dict[str, Any]) -> tuple[str, str] | None:
    """Two issued excerpts that make different numeric claims about one topic.

    This is a template, not a model: it can see that the two quotes disagree
    without deciding which is true. A conflicting pair becomes the open question
    (which version is in force, from what date) rather than a silent choice.
    """
    quotes = [
        (
            str(span.get("quote") or ""),
            str(span.get("source_id") or ""),
            str(span.get("source_version_id") or ""),
        )
        for span in packet.get("spans", [])
        if len(str(span.get("quote") or "")) >= 8
    ]
    for index, (first, first_source, first_version) in enumerate(quotes):
        for second, second_source, second_version in quotes[index + 1 :]:
            # Two passages in one version can be complementary; a conflict needs
            # two sources or two versions that make incompatible claims.
            same_version = first_source == second_source and first_version == second_version
            if not first_source or not second_source or same_version:
                continue
            numbers = []
            for quote in (first, second):
                found = {
                    _NUMBER_WORDS[word] if word in _NUMBER_WORDS else int(word)
                    for word in re.findall(r"\b(\d+|" + "|".join(_NUMBER_WORDS) + r")\b", quote.lower())
                }
                numbers.append(found)
            if not numbers[0] or not numbers[1] or numbers[0] == numbers[1]:
                continue
            words = [
                set(re.findall(r"[a-z]{4,}", quote.lower())) - {"that", "this", "with", "from", "when"}
                for quote in (first, second)
            ]
            if len(words[0] & words[1]) >= 3:
                return first, second
    return None


def deconstruct(packet: dict[str, Any]) -> dict[str, Any]:
    args = packet.get("args", {})
    topic = (args.get("topic") or "").strip()
    lowered = topic.lower()
    demand = _by_family(packet, "demand")[0] if _by_family(packet, "demand") else None
    processes = _by_family(packet, "process")
    economics = _by_family(packet, "economics")[0] if _by_family(packet, "economics") else None
    # D-58: the real card field is unitOfWork; echoing only the topic table's
    # label meant a branch that named its unit was never measured as preserved.
    unit_of_work = ((demand or {}).get("data") or {}).get("unitOfWork")

    if "account" in lowered:
        topic_set = fixtures_v1.TOPICS["accounting"]
    elif "dispatch" in lowered:
        topic_set = fixtures_v1.TOPICS["dispatch"]
    else:
        topic_set = None

    # A Studio target starts without any process cards. Preserve an explicit
    # handoff sequence as entered; do not infer rates or promote it to fact.
    supplied = [part.strip() for part in re.split(r"→|->", topic)]
    if not processes and 2 <= len(supplied) <= 40 and all(0 < len(part) <= 120 for part in supplied):
        steps = [
            {"key": f"input-{i}", "title": part, "actor": "unknown", "tag": "Unstructured Intake"}
            for i, part in enumerate(supplied)
        ]
        payer, trigger, outcome = "unknown", "Incoming request", "Completed handoff"
        question = "Which handoff most often gets sent back, and why?"
        topic_set = None
    elif topic_set is not None:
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
    elif args.get("mode") in ("business", "workflow"):
        steps = [
            {"key": "receive", "title": "Receive the request", "actor": "unknown", "tag": "Unstructured Intake"},
            {"key": "check", "title": "Check required inputs", "actor": "unknown", "tag": "Rule Check"},
            {"key": "confirm", "title": "Confirm the handoff", "actor": "unknown", "tag": "Human Liability"},
        ]
        payer, trigger, outcome = "unknown", topic[:120] or "Incoming request", "Completed handoff"
        question = "Which missing input most often forces a second pass?"
    else:
        steps = [
            {"key": "read", "title": "Read the posting", "actor": "unknown", "tag": "Unstructured Intake"},
            {"key": "owns", "title": "Name the owned output", "actor": "unknown", "tag": "Human Liability"},
            {"key": "sample", "title": "Build a work sample", "actor": "unknown", "tag": "Rule Check"},
        ]
        payer, trigger, outcome = "unknown", topic[:120] or "one word", "a work sample"
        question = "Which responsibility is published but never measured?"

    conflict = _conflicting_quotes(packet)
    if conflict is not None:
        first, second = conflict
        question = (
            f"Which version of the issued notes is in force — “{first}” or “{second}” — "
            "and from what effective date?"
        )

    anchor = processes[0] if processes else demand
    return {
        "payer": payer,
        "trigger": trigger,
        "outcome": outcome,
        "unit_label": unit_of_work
        or (topic_set.get("unit_label") if topic_set else None),
        "decision_owner": topic_set.get("decision_owner") if topic_set else None,
        "steps": steps,
        "open_question": question,
        "citations": _citations(
            packet,
            steps[0]["key"] if steps else None,
        ),
        "reason": _reason(
            packet,
            anchor,
            "The draft follows the cards and issued excerpts; "
            f"{str((anchor or {}).get('id') or 'the packet')} anchors the route.",
        ),
    }


def challenge(packet: dict[str, Any]) -> dict[str, Any]:
    target = _target(packet)
    _kind, evidence_id = _permitted(packet)
    if target is None or _ungrounded(target) and evidence_id is None:
        return {
            "target_id": str((target or {}).get("id") or "route"),
            "rival": "Not asserted - the packet has no timing, gate or evidence to test.",
            "prediction": "Not asserted; no observable prediction can be grounded.",
            "question": "Which gate or timing would make a rival testable?",
            "answerable_by": "The process owner, once a timing or gate is recorded.",
            "answer_that_changes": "A measured timing or gate state would change the decision.",
            "failure_if_ignored": "Not asserted; there is nothing to ignore yet.",
            "reason": _reason(
                packet,
                target,
                "The challenge abstains because the packet issued no timing, gate or evidence.",
            ),
            **_abstention(
                _reason(
                    packet,
                    target,
                    "The challenge abstains because the packet issued no timing, gate or evidence.",
                ),
                "No timing, gate or permitted evidence was issued for this process.",
            ),
        }
    target_id = target["id"] if target else "route"
    return {
        "target_id": target_id,
        "rival": "Late or incomplete inputs may explain the queue even when the check itself is quick.",
        "prediction": "Late arrivals should cluster after the promised cutoff.",
        "question": "When did the final file and approval arrive for the last order that missed dispatch?",
        "answerable_by": "The dispatcher who closed the last late order.",
        "answer_that_changes": "If the file arrived before the cutoff, checking time is not the blocker.",
        "failure_if_ignored": "Faster checking could leave dispatch times unchanged.",
        "reason": _reason(packet, target, "The rival targets the named process card."),
    }


def rewire(packet: dict[str, Any]) -> dict[str, Any]:
    processes = _by_family(packet, "process")
    target = processes[0] if processes else None
    option = packet.get("args", {}).get("option", "default")
    if target is None:
        return {
            "name": "No applicable patch",
            "target_id": "route",
            "edits": [],
            "owner": "",
            "assumption": "Not asserted.",
            "new_burden": "Not asserted.",
            "risk": "Not asserted.",
            "falsifier": "Not asserted.",
            "reason": _reason(
                packet,
                None,
                "The rewire abstains because the packet has no process card to edit.",
            ),
            **_abstention(
                _reason(
                    packet,
                    None,
                    "The rewire abstains because the packet has no process card to edit.",
                ),
                "No process card was issued, so no typed edit can reference the branch.",
            ),
        }
    target_id = target["id"]
    data = target.get("data") or {}
    resource_id = data.get("resourceId") or None
    owner = data.get("owner") or data.get("actor") or "Unassigned - decide before applying"
    if option == "incumbent_responds":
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
        "owner": owner,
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
        "reason": _reason(packet, target, "The patch edits the named process card."),
    }


def stress(packet: dict[str, Any]) -> dict[str, Any]:
    target = _target(packet)
    args = packet.get("args", {})
    lever = args.get("lever", "capacity")
    magnitude = int(args.get("magnitude_bps", 2000))
    percent = round(magnitude / 100)
    if target is None:
        return {
            "target_id": "route",
            "condition": lever,
            "collapse": "Not asserted - no process card was issued.",
            "prediction": "Not asserted.",
            "check": "Record a process card and its pool first.",
            "reversal": "Not asserted.",
            "reason": _reason(packet, None, "Stress abstains because no process card was issued."),
            **_abstention(
                _reason(packet, None, "Stress abstains because no process card was issued."),
                "No process card was issued, so there is no condition to stress.",
            ),
        }
    data = target.get("data") or {}
    title = data.get("title") or target["id"]
    condition = lever
    suite = scrutiny.stress_review(args, packet.get("spans", []))
    return {
        "scenario_results": suite["results"],
        "unmodeled_obstacles": suite["obstacles"],
        "target_id": target["id"],
        "condition": condition,
        "collapse": f"{title} is the first step that cannot absorb a {percent}% change in {condition}.",
        "prediction": f"If {condition} moves by {percent}%, the promised output misses before any other card does.",
        "check": f"Recompute the route with {condition} reduced by {percent}% on the same inputs.",
        "reversal": f"The recommendation reverses if the output still holds at {percent}% less {condition}.",
        "reason": _reason(packet, target, "The stressed condition is read from the named card."),
    }


def audit(packet: dict[str, Any]) -> dict[str, Any]:
    args = packet.get("args", {})
    scope = args.get("scope", "evidence")
    findings: list[dict[str, Any]] = []
    for node in _nodes(packet)[:5]:
        data = node.get("data") or {}
        family = data.get("family")
        if family == "evidence":
            review = data.get("review") or "assumed"
            if review == "supported":
                findings.append(
                    {
                        "node_id": node["id"],
                        "decision": "release",
                        "finding": "The evidence card is reviewed as supported.",
                        "missing_fact": "",
                    }
                )
            else:
                findings.append(
                    {
                        "node_id": node["id"],
                        "decision": "hold",
                        "finding": f"The evidence card is {review}, not supported.",
                        "missing_fact": "A shareable source that supports this claim.",
                    }
                )
            continue
        gates = data.get("gates") if isinstance(data.get("gates"), list) else []
        if family == "process" and gates and all(
            gate.get("state") == "pass" for gate in gates if isinstance(gate, dict)
        ):
            findings.append(
                {
                    "node_id": node["id"],
                    "decision": "release",
                    "finding": "Every recorded gate on this card passed.",
                    "missing_fact": "",
                }
            )
        elif family == "process":
            findings.append(
                {
                    "node_id": node["id"],
                    "decision": "hold",
                    "finding": "The card has no complete gate state to release on.",
                    "missing_fact": "A gate state and the timing it protects.",
                }
            )
        else:
            findings.append(
                {
                    "node_id": node["id"],
                    "decision": "release",
                    "finding": f"The {family or 'card'} carries no gate claim in this scope.",
                    "missing_fact": "",
                }
            )
    review = scrutiny.audit_review(args, packet.get("spans", []), int(packet.get("base_rev", 0)))
    checks = scrutiny.missing_checks(_nodes(packet))
    corrections = review["corrections"] + [
        {"target_id": item["node_id"], "kind": "check", "correction": item["check"]}
        for item in checks
    ]
    if not findings:
        return {
            "scope": scope,
            "findings": [],
            "hold_count": 0,
            "release_count": 0,
            "reason": _reason(packet, None, "The audit abstains because no card was issued."),
            **_abstention(
                _reason(packet, None, "The audit abstains because no card was issued."),
                "No card was issued, so there is no ambiguity to audit.",
            ),
        }
    return {
        "scope": scope,
        "findings": findings,
        "hold_count": sum(1 for item in findings if item["decision"] == "hold"),
        "release_count": sum(1 for item in findings if item["decision"] == "release"),
        "unsupported_statements": review["unsupported"],
        "missing_checks": checks,
        "stale_decisions": review["stale"],
        "corrections": corrections[:16],
        "reason": _reason(
            packet,
            next((node for node in _nodes(packet) if node["id"] == findings[0]["node_id"]), None),
            "The audit holds or releases cards that were in this packet.",
        ),
    }


def teach(packet: dict[str, Any]) -> dict[str, Any]:
    target = _target(packet)
    if target is None:
        text = "Abstain: no card was issued to teach from."
        return {
            "prompt": "What would you need before you could explain this work?",
            "model_answer": text,
            "rival": text,
            "evidence_that_would_change_it": text,
            "self_mark": text,
            "reason": _reason(packet, None, "Teach/defend abstains because no card was issued."),
            **_abstention(
                _reason(packet, None, "Teach/defend abstains because no card was issued."),
                "No card was issued, so there is no mechanism to teach or defend.",
            ),
        }
    data = target.get("data") or {}
    title = data.get("title") or target["id"]
    owner = data.get("owner") or data.get("actor") or "the step owner"
    return {
        "prompt": f"How does {title} change what the buyer receives, without looking at the numbers?",
        "model_answer": (
            f"{title} is one step in the route: {owner} owns its handoff and the "
            "constraint pool it draws on."
        ),
        "rival": "An upstream release, not this step, may set the visible delay.",
        "evidence_that_would_change_it": (
            "Arrival and release times for the same cases, one week, in the operator's own log."
        ),
        "self_mark": (
            "Full mark if you name the owner, the pool and one measurement; "
            "half if you name the owner only."
        ),
        "reason": _reason(packet, target, "The teach-back and its rival are anchored on the named card."),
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
    target = _target(packet)
    return {
        "family": family,
        "phase": phase,
        "lead_in": fixtures_v1.LEAD_INS[family],
        "reason": _reason(packet, target, "The scenario follows the named card's mechanism."),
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
    claim_ids = (supported + assumed)[:3] if fmt == "pilot" else (supported + assumed)[:4]
    risk_ids = contradicted[:3] if fmt == "pilot" else contradicted[:2]
    experiment = (candidates[0] if candidates else None) if fmt == "pilot" else None
    if not claim_ids and not risk_ids and not questions and not candidates:
        return {
            "format": fmt,
            "claim_ids": [],
            "risk_ids": [],
            "question_ids": [],
            "experiment_id": None,
            "reason": _reason(
                packet,
                None,
                "The battle-card abstains because no permitted identifier was issued.",
            ),
            **_abstention(
                _reason(
                    packet,
                    None,
                    "The battle-card abstains because no permitted identifier was issued.",
                ),
                "No evidence, action or candidate identifier was issued for this format.",
            ),
        }
    anchor = next((node for node in evidence if node["id"] in claim_ids), None)
    return {
        "format": fmt,
        "claim_ids": claim_ids,
        "risk_ids": risk_ids,
        "question_ids": questions,
        "experiment_id": experiment,
        "reason": _reason(packet, anchor, "The card selects only permitted identifiers from this packet."),
    }


BUILDERS = {
    "deconstruct": deconstruct,
    "challenge": challenge,
    "rewire": rewire,
    "stress": stress,
    "audit": audit,
    "teach-defend": teach,
    "drill": drill,
    "battle-card": battle_card,
}


def payload(action: str, packet: dict[str, Any]) -> dict[str, Any]:
    return BUILDERS[action](packet)
