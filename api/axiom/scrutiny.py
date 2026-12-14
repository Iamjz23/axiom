"""AI-1 Audit and Stress: the deterministic checks both the fixture and a live provider answer to.

Handbook AI-1:
  Stress  - reads the frozen contract, the candidate patch, the scenario suite and the budget;
            returns deterministic results per scenario plus unmodeled obstacles that need evidence.
            "A spike can fail capacity. A skeptical buyer opens a demand question unless a sourced
            willingness-to-buy constraint exists."
  Audit   - returns unsupported statements, missing checks, stale decisions and linked corrections.
            "A supported quote about wait time cannot support a claim about cash."

Nothing here calls a model. The fixture builds its answer from these functions, and the action
validator recomputes the same functions over a live provider's answer, so a provider cannot
call a quote-for-cash statement supported or invent a scenario result.
"""

from __future__ import annotations

import re
from hashlib import sha256
from typing import Any

#: The subject a quote or a claim is about. A statement is supported only by a quote whose
#: subject set contains the claim's subject. The match is lexical, and each subject lists only
#: cues that name it: generic nouns ("customer", "order", "staff", "days") appear in quotes
#: about anything, so they are not cues and never make a quote "about" demand or capacity.
TOPICS: dict[str, tuple[str, ...]] = {
    "wait_time": (
        "wait", "waits", "waiting", "waited", "delay", "delays", "delayed", "late", "queue",
        "queued", "turnaround", "slow", "slowly",
    ),
    "cash": (
        "cash", "paid", "pay", "payment", "payments", "collected", "collect", "invoice",
        "invoiced", "receipt", "refund", "refunded", "revenue", "dollars", "usd",
    ),
    "capacity": (
        "capacity", "workload", "headcount", "throughput", "backlog", "overtime",
        "understaffed", "overloaded", "bottleneck",
    ),
    "demand": (
        "demand", "willing", "willingness", "subscribe", "subscribes", "purchase", "purchases",
        "preorder", "preorders",
    ),
    "quality": ("error", "errors", "defect", "defects", "rework", "reject", "rejected", "quality"),
}
#: Multi-word cues: a bare "buy" or "short" is incidental, the phrase is not.
PHRASES: dict[str, tuple[str, ...]] = {
    "capacity": ("short staffed", "short-staffed", "not enough staff", "at capacity", "out of capacity"),
    "demand": (
        "would buy", "will buy", "want to buy", "wants to buy", "wanted to buy", "ready to buy",
        "pay for it", "asked for it", "ask for it", "will pay", "would pay", "willing to pay",
    ),
}
CLAIM_TOPICS = (*TOPICS, "other")

_WORD = re.compile(r"[a-z']+")
_MONEY = re.compile(r"[$€£]\s?\d")
#: A cue within this many words after a negator is denied, not asserted ("no demand", "not
#: willing"): such a quote cannot support the positive claim. Deliberately simple; it is not
#: a reading of the sentence.
_NEGATORS = {
    "no", "not", "never", "without", "none", "neither", "nor", "cannot", "hardly",
    "nobody", "nothing", "zero", "lack", "absence", "unwilling", "unlikely", "fewer",
}
_NEGATION_WINDOW = 3


_APOSTROPHES = str.maketrans({"\u2019": "'", "\u2018": "'", "\u02bc": "'"})


def _negated(words: list[str], index: int) -> bool:
    return any(
        word in _NEGATORS or word.endswith("n't")
        for word in words[max(0, index - _NEGATION_WINDOW) : index]
    )


#: Negation reaches only its own clause: a negator in an earlier sentence ("Nobody objected.
#: Customers will pay.") does not deny a later cue (R3-2).
_CLAUSE_BREAK = re.compile(r"[.!?;]+(?=\s|$)|\n\s*\n")


def quote_topics(text: str) -> list[str]:
    """The topics a quote is affirmatively about, from its own words (a fixed, ordered lexicon)."""
    lowered = (text or "").translate(_APOSTROPHES).lower()
    clauses = []
    for clause in _CLAUSE_BREAK.split(lowered):
        words = _WORD.findall(clause)
        if words:
            clauses.append((words, " ".join(words)))
    found = []
    for topic, vocabulary in TOPICS.items():
        cues = set(vocabulary)
        hit = any(
            word in cues and not _negated(words, index)
            for words, _ in clauses
            for index, word in enumerate(words)
        )
        if not hit:
            for phrase in PHRASES.get(topic, ()):
                needle = " ".join(re.findall(r"[a-z']+", phrase))
                pattern = rf"(?<![a-z']){re.escape(needle)}(?![a-z'])"
                for _, squashed in clauses:
                    for match in re.finditer(pattern, squashed):
                        before = squashed[: match.start()].split()
                        if not _negated(before, len(before)):
                            hit = True
                            break
                    if hit:
                        break
                if hit:
                    break
        if hit:
            found.append(topic)
    if _MONEY.search(lowered) and "cash" not in found:
        found.append("cash")
    return found


# Topic overlap is a relevance check, not entailment. For quantified cash or
# payment events allow attribution only to a complete statement. A valid
# substring can omit a negation or a retraction. This never verifies payment.
_CASH_EVENT = re.compile(
    r"\d|[$€£%]|\b(?:pay|pays|paid|paying|payments?|collect(?:s|ed|ing|ion)?|receipts?|"
    r"receiv(?:e|es|ed|ing)|settled|deposited|refunded|earned|saved|gained|profit|revenue)\b",
    re.IGNORECASE,
)
# A selected topic cannot waive the monetary check. A number in an ordinary
# timing claim is not by itself a monetary assertion.
_PAYMENT = re.compile(
    r"[$€£¥]|\b(?:cad|usd|eur|gbp)\s*\d|\b(?:dollars?|paid|collected|settled|deposited|"
    r"refunded|profit|revenue|earned|cash (?:received|collected)|payment (?:received|made))\b",
    re.IGNORECASE,
)
# Intentionally small, full-utterance grammar. Ambiguous terms, conditions,
# questions and broader demand cues leave willingness to pay open.
_PRICE = r"[1-9][0-9]{0,8}(?:\.[0-9]{1,2})?"
_PRICED_INTENT = re.compile(
    r"(?:the )?(?:buyers?|customers?|clients?) (?:confirmed they )?will pay "
    rf"(?:(?:[$€£]|(?:CAD|USD|EUR|GBP) ){_PRICE}|{_PRICE} dollars?)"
    r"(?: (?:per|a) (?:packet|order|invoice|unit|month|year))?\.?",
    re.IGNORECASE | re.ASCII,
)


def _complete_statement(span: dict[str, Any]) -> bool:
    """Never expand the permitted range. Compare it to the server's snapshot pin locally."""
    quote = span.get("quote")
    if not isinstance(quote, str) or not quote.strip():
        return False
    # The pure helper also accepts a literal statement without source metadata.
    # Server excerpts always carry the source and all four pins, never just the text.
    if span.keys() <= {"excerpt_id", "quote"}:
        return True
    digest = sha256(quote.encode("utf-8")).hexdigest()
    return (
        span.get("start") == 0 and span.get("end") == len(quote)
        and span.get("sha256") == digest and span.get("source_version_id") == digest
    )


def _money_attribution(topic: str, text: str) -> bool:
    if _PAYMENT.search(text):
        return True
    subjects = quote_topics(text)
    if topic != "cash":
        return "cash" in subjects and topic not in subjects
    return not text.strip() or bool(_CASH_EVENT.search(text)) or "cash" not in subjects


def statement_supported(
    claim_topic: str, quote: str, text: str = "", *, complete: bool = True
) -> tuple[bool, list[str]]:
    topics = quote_topics(quote)
    if claim_topic == "other":
        return False, topics
    if _money_attribution(claim_topic, text):
        if not complete or not text.strip() or text.split() != quote.split():
            return False, topics
    return claim_topic in topics, topics


def resolve_decisions(
    connection: Any,
    blueprint_id: str,
    branch_id: str,
    current_rev: int,
    decisions: list[dict[str, Any]],
) -> list[dict[str, Any]]:
    """The server's own reading of how old each decision is; a caller's value only narrows it.

    A supplied decision whose id names a frozen decision run of this notebook is judged from
    the revisions that run recorded against the branches' current revisions: the caller cannot
    declare a stale run fresh. Any other decision has no frozen record to read, so the
    baseline is "current" (nothing is known to be stale) and the caller's `decided_rev` can
    only lower it, never raise it past the branch. Whatever the caller sent, the effective
    value is the lower of the two, and a value above the branch's revision is clamped to it.
    """
    runs = {
        row["id"]: row
        for row in connection.execute(
            """SELECT id, baseline_branch_id, baseline_rev, candidate_branch_id, candidate_rev,
                      input_fingerprint
                 FROM decision_runs WHERE blueprint_id=?""",
            (blueprint_id,),
        )
    }
    revs = {
        row["id"]: int(row["rev"])
        for row in connection.execute("SELECT id, rev FROM branches WHERE blueprint_id=?", (blueprint_id,))
    }
    revs[branch_id] = current_rev
    resolved: list[dict[str, Any]] = []
    for decision in decisions:
        claimed = int(decision["decided_rev"])
        run = runs.get(decision["id"])
        if run is None:
            server_decided, server_current, source = current_rev, current_rev, "caller"
        else:
            sides = [
                (run["baseline_branch_id"], int(run["baseline_rev"])),
                (run["candidate_branch_id"], int(run["candidate_rev"])),
            ]
            relevant = [side for side in sides if side[0] == branch_id] or sides
            # The side that lags its branch the most is the one the run is stale on.
            lagging = max(relevant, key=lambda side: revs.get(side[0], side[1]) - side[1])
            server_decided, server_current, source = lagging[1], revs.get(lagging[0], lagging[1]), "decision_run"
        effective = min(claimed, server_decided, server_current)
        resolved.append(
            {
                **decision,
                "decided_rev": effective,
                "current_rev": server_current,
                "source": source,
            }
        )
    return resolved


def audit_review(args: dict[str, Any], spans: list[dict[str, Any]], current_rev: int) -> dict[str, Any]:
    """Unsupported statements, stale decisions and the corrections that point at them."""
    by_excerpt = {span.get("excerpt_id"): span for span in spans}
    unsupported: list[dict[str, Any]] = []
    corrections: list[dict[str, Any]] = []
    for statement in args.get("statements") or []:
        span = by_excerpt.get(statement.get("excerpt_id"))
        if span is None:
            ok, topics = False, []
            reason = "the cited excerpt was not issued with this request"
        else:
            text = statement.get("text") or ""
            ok, topics = statement_supported(
                statement["claim_topic"], span.get("quote", ""), text, complete=_complete_statement(span)
            )
            if ok:
                continue
            shown = ", ".join(topics) if topics else "no recognisable subject"
            if _money_attribution(statement["claim_topic"], text):
                reason = "a payment claim requires the complete matching statement; even that is not a receipt"
            else:
                reason = f"the quote is about {shown}; the claim is about {statement['claim_topic']}"
        unsupported.append(
            {
                "statement_id": statement["id"],
                "claim_topic": statement["claim_topic"],
                "quote_topics": topics,
                "reason": reason,
            }
        )
        corrections.append(
            {
                "target_id": statement["id"],
                "kind": "statement",
                "correction": (
                    f"Cite a source about {statement['claim_topic']}, or restate the claim "
                    "as what the quote does show."
                ),
            }
        )
    stale: list[dict[str, Any]] = []
    for decision in args.get("decisions") or []:
        # `resolve_decisions` has already replaced a caller's claim with the server's reading;
        # a decision it carries `current_rev` for is judged against that branch's revision.
        against = int(decision.get("current_rev", current_rev))
        if decision["decided_rev"] < against:
            stale.append(
                {
                    "decision_id": decision["id"],
                    "decided_rev": decision["decided_rev"],
                    "current_rev": against,
                }
            )
            corrections.append(
                {
                    "target_id": decision["id"],
                    "kind": "decision",
                    "correction": (
                        f"Re-review the decision: the branch moved from revision "
                        f"{decision['decided_rev']} to {against} after it was made."
                    ),
                }
            )
    return {"unsupported": unsupported, "stale": stale, "corrections": corrections}


def missing_checks(nodes: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """A process card with no passing gate state, an evidence card that is not supported."""
    checks: list[dict[str, Any]] = []
    for node in nodes[:5]:
        data = node.get("data") or {}
        family = data.get("family")
        if family == "evidence" and (data.get("review") or "assumed") != "supported":
            checks.append(
                {"node_id": node["id"], "check": "A supported review of this evidence card."}
            )
        elif family == "process":
            gates = data.get("gates") if isinstance(data.get("gates"), list) else []
            if not gates or any(
                isinstance(gate, dict) and gate.get("state") != "pass" for gate in gates
            ):
                checks.append(
                    {"node_id": node["id"], "check": "A passing gate state for this card."}
                )
    return checks


# ------------------------------------------------------------------------------- stress
def stress_review(args: dict[str, Any], spans: list[dict[str, Any]]) -> dict[str, Any]:
    """Deterministic per-scenario results over the frozen contract and candidate patch.

    * spike: demand rises by the scenario's magnitude; the candidate's capacity is the frozen
      capacity adjusted by the patch. It fails when demand exceeds capacity.
    * skeptical_buyer: a demand question stays open unless a sourced willingness-to-buy
      constraint (an issued excerpt) exists.
    * slow_handoff / price_cut: the contract carries no model for them, so they are open
      questions that name the evidence needed, never an invented pass.
    * Scenarios beyond the budget are reported as skipped, in suite order.
    """
    contract = args.get("contract")
    patch = args.get("candidate_patch") or {}
    budget = args.get("budget") or {}
    limit = budget.get("max_scenarios")
    issued = {span.get("excerpt_id") for span in spans}
    results: list[dict[str, Any]] = []
    obstacles: list[dict[str, Any]] = []
    for index, scenario in enumerate(args.get("scenarios") or []):
        base = {"scenario_id": scenario["id"], "kind": scenario["kind"]}
        if limit is not None and index >= limit:
            results.append(
                {**base, "outcome": "skipped_over_budget",
                 "detail": f"the budget allows {limit} scenario(s)"}
            )
            continue
        kind = scenario["kind"]
        if kind == "spike":
            if contract is None:
                results.append(
                    {**base, "outcome": "open_question", "detail": "no frozen contract was supplied"}
                )
                obstacles.append(
                    {
                        "obstacle_id": f"{scenario['id']}-contract",
                        "text": "Capacity under the frozen contract is not stated.",
                        "evidence_needed": "The frozen weekly demand and capacity of the contract.",
                    }
                )
                continue
            demand = contract["demand_units"] * (10_000 + scenario["magnitude_bps"])
            capacity = contract["capacity_units"] * (10_000 + int(patch.get("capacity_delta_bps", 0)))
            # Integer basis-point arithmetic: both sides carry the same 10_000 scale.
            failed = demand > capacity
            results.append(
                {
                    **base,
                    "outcome": "fail" if failed else "pass",
                    "detail": (
                        f"demand {demand / 10_000:g} units against capacity {capacity / 10_000:g}"
                        f" ({'over' if failed else 'within'} capacity)"
                    ),
                }
            )
        elif kind == "skeptical_buyer":
            constraint = args.get("willingness_to_buy")
            key = constraint.get("excerpt_id") if constraint else None
            span = next((s for s in spans if key and s.get("excerpt_id") == key), None)
            supported = (
                span and _complete_statement(span)
                and _PRICED_INTENT.fullmatch(" ".join(span["quote"].split()))
            )
            if supported:
                results.append(
                    {**base, "outcome": "pass",
                     "detail": "the excerpt states priced buyer intent, not a commitment or payment"}
                )
            else:
                results.append(
                    {**base, "outcome": "open_question",
                     "detail": (
                         "no complete priced buyer statement established; demand is an open question"
                         if constraint and constraint.get("excerpt_id") in issued
                         else "no sourced willingness-to-buy constraint; demand is an open question"
                     )}
                )
                obstacles.append(
                    {
                        "obstacle_id": f"{scenario['id']}-demand",
                        "text": "Would a skeptical buyer pay for the changed service?",
                        "evidence_needed": "An issued buyer statement specifying willingness to pay and a price.",
                    }
                )
        else:
            results.append(
                {**base, "outcome": "open_question",
                 "detail": f"the contract has no model for {kind}"}
            )
            obstacles.append(
                {
                    "obstacle_id": f"{scenario['id']}-unmodeled",
                    "text": f"{kind} is not modeled by the frozen contract.",
                    "evidence_needed": f"A measured {kind} figure from the operator's own log.",
                }
            )
    return {"results": results, "obstacles": obstacles}
