"""Paired evaluation of the five actions (handbook M5.3).

Before a prompt or a provider changes, the same cases must be run through both
sides and compared action by action: how many attempts were made, how many
citations survived binding, how often the local template answered, how often the
action abstained, how many outputs were supported and useful, and what the run
cost in money and time — failures included. The pair is only usable when both
sides cover the same five actions.
"""

from __future__ import annotations

from .evaluation import EvaluationMeasures

ACTIONS = ("deconstruct", "challenge", "rewire", "drill", "battle-card")


def _blank() -> dict:
    return {
        "calls": 0,
        "valid_drafts": 0,
        "attempted_citations": 0,
        "validated_citations": 0,
        "rejected_citations": 0,
        "fallbacks": 0,
        "abstentions": 0,
        "supported_outputs": 0,
        "useful": 0,
        "latency_ms_total": 0,
        "latency_ms_max": 0,
        "charge_microusd": 0,
        "charge_known": True,
        "charge_states": {},
        "origins": {},
        "parse_failures": 0,
        "schema_failures": 0,
        "reference_failures": 0,
    }


def summarise(measures: list[EvaluationMeasures | dict]) -> dict:
    """One row per action, with the denominators kept apart."""
    table = {action: _blank() for action in ACTIONS}
    for measure in measures:
        # A dataclass does not expose its properties in __dict__: reading
        # `usable` from __dict__ silently counted every evaluation as not useful.
        row = measure if isinstance(measure, dict) else measure.as_record()
        action = row["action"]
        if action not in table:
            table[action] = _blank()
        entry = table[action]
        entry["calls"] += 1
        entry["valid_drafts"] += 1 if row.get("valid_draft") else 0
        entry["attempted_citations"] += int(row.get("attempted_citations") or 0)
        entry["validated_citations"] += int(row.get("delivered_citations") or 0)
        entry["rejected_citations"] += int(row.get("rejected_citations") or 0)
        entry["fallbacks"] += 1 if row.get("fallback") else 0
        entry["abstentions"] += 0 if row.get("valid_draft") else 1
        entry["supported_outputs"] += 1 if int(row.get("surviving_claims") or 0) > 0 else 0
        entry["useful"] += 1 if row.get("usable") else 0
        entry["parse_failures"] += int(row.get("parse_failures") or 0)
        entry["schema_failures"] += int(row.get("schema_failures") or 0)
        entry["reference_failures"] += int(row.get("reference_failures") or 0)
        latency = int(row.get("latency_ms") or 0)
        entry["latency_ms_total"] += latency
        entry["latency_ms_max"] = max(entry["latency_ms_max"], latency)
        charge = row.get("charge_microusd")
        state = row.get("charge_state") or "unknown"
        # A reservation or an uncertain timeout is not a settled cost, even when
        # the gateway reports the amount it reserved.
        if charge is None or state in {"reserved", "uncertain"}:
            entry["charge_known"] = False
        if charge is not None:
            entry["charge_microusd"] += int(charge)
        entry["charge_states"][state] = entry["charge_states"].get(state, 0) + 1
        origin = row.get("origin") or "unknown"
        entry["origins"][origin] = entry["origins"].get(origin, 0) + 1
    return table


def compare(
    primary: list,
    secondary: list,
    *,
    primary_name: str,
    secondary_name: str,
    primary_config: dict | None = None,
    secondary_config: dict | None = None,
) -> dict:
    """The paired table plus the guard a provider change must pass."""
    left = summarise(primary)
    right = summarise(secondary)
    rows = []
    for action in ACTIONS:
        a = left[action]
        b = right[action]
        rows.append(
            {
                "action": action,
                "primary": a,
                "secondary": b,
                "delta": {
                    "useful": b["useful"] - a["useful"],
                    "fallbacks": b["fallbacks"] - a["fallbacks"],
                    "abstentions": b["abstentions"] - a["abstentions"],
                    "latency_ms_total": b["latency_ms_total"] - a["latency_ms_total"],
                    "charge_microusd": (
                        None
                        if not (a["charge_known"] and b["charge_known"])
                        else b["charge_microusd"] - a["charge_microusd"]
                    ),
                },
            }
        )
    missing = [action for action in ACTIONS if left[action]["calls"] == 0 or right[action]["calls"] == 0]
    return {
        "primary": primary_name,
        "secondary": secondary_name,
        "config": {
            "primary": primary_config or {},
            "secondary": secondary_config or {},
        },
        "rows": rows,
        "guard": {
            "complete": not missing,
            "missing_actions": missing,
            "note": (
                "Both runs cover the same five actions; the change may be considered."
                if not missing
                else "A paired table is required before changing a prompt or provider."
            ),
        },
    }


def require_complete(table: dict) -> None:
    guard = table.get("guard", {})
    if not guard.get("complete"):
        raise ValueError(
            "A paired table is required before changing a prompt or provider; missing: "
            + ", ".join(guard.get("missing_actions", []))
        )


__all__ = ["ACTIONS", "compare", "require_complete", "summarise"]
