"""Paired evaluation of all eight served skills (handbook M5.3 + AI-1).

Before a prompt or a provider changes, the same cases must be run through both
sides and compared action by action: how many attempts were made, how many
citations survived binding, how often the local template answered, how often the
action abstained, how many outputs were supported and useful, and what the run
cost in money and time — failures included. The pair is only usable when both
sides cover all eight served skills.
"""

from __future__ import annotations

from .evaluation import EvaluationMeasures

ACTIONS = ("deconstruct", "challenge", "rewire", "drill", "battle-card")
#: Every skill the app serves. M5.3 qualifies the five existing actions; the three
#: skills added after it (audit, stress, teach-defend) are measured in the same
#: table so a provider change cannot be waved through on five of eight.
SERVED_SKILLS = ACTIONS + ("audit", "stress", "teach-defend")


def _blank() -> dict:
    return {
        "calls": 0,
        "valid_drafts": 0,
        "attempted": 0,
        "validated": 0,
        "abstained": 0,
        "claims_attempted": 0,
        "claims_supported": 0,
        "conditions_offered": 0,
        "conditions_preserved": 0,
        "conditions_contradicted": 0,
        "conditions_omitted": 0,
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


def summarise(
    measures: list[EvaluationMeasures | dict], actions: tuple[str, ...] = ACTIONS
) -> dict:
    """One row per action, with the denominators kept apart."""
    table = {action: _blank() for action in actions}
    for measure in measures:
        # A dataclass does not expose its properties in __dict__: reading
        # `usable` from __dict__ silently counted every evaluation as not useful.
        row = measure if isinstance(measure, dict) else measure.as_record()
        action = row["action"]
        if action not in table:
            table[action] = _blank()
        entry = table[action]
        entry["calls"] += 1
        entry["attempted"] += 1 if row.get("attempted", True) else 0
        entry["validated"] += 1 if row.get("validated") else 0
        entry["abstained"] += 1 if row.get("abstained") else 0
        entry["claims_attempted"] += int(row.get("claims_attempted") or 0)
        entry["claims_supported"] += int(row.get("claims_supported") or 0)
        # A condition is only offered where the response schema can express it
        # (deconstruct today); other actions report 0 offered, not a silent pass.
        entry["conditions_offered"] += int(row.get("conditions_offered") or 0)
        entry["conditions_preserved"] += int(row.get("preserved_conditions") or 0)
        entry["conditions_contradicted"] += len(row.get("contradicted_conditions") or [])
        entry["conditions_omitted"] += len(row.get("dropped_conditions") or [])
        entry["valid_drafts"] += 1 if row.get("valid_draft") else 0
        entry["attempted_citations"] += int(row.get("attempted_citations") or 0)
        entry["validated_citations"] += int(row.get("delivered_citations") or 0)
        entry["rejected_citations"] += int(row.get("rejected_citations") or 0)
        entry["fallbacks"] += 1 if row.get("fallback") else 0
        entry["abstentions"] += 1 if (row.get("abstained") or not row.get("valid_draft")) else 0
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


def _case_pair(measure: dict | EvaluationMeasures) -> tuple[str, str | None]:
    if isinstance(measure, dict):
        return measure["action"], measure.get("case_id", measure.get("case_key"))
    # The private corpus identity is not included in as_record().
    return measure.action, measure.case_key


def _case_index(pairs) -> dict[str, str] | None:
    """A corpus ID names exactly one trial and action; order is irrelevant."""
    by_id = {}
    for action, key in pairs:
        if not isinstance(key, str) or not key.strip() or key.strip() in by_id:
            return None
        by_id[key.strip()] = action
    return by_id


def compare(
    primary: list,
    secondary: list,
    *,
    primary_name: str,
    secondary_name: str,
    primary_config: dict | None = None,
    secondary_config: dict | None = None,
    actions: tuple[str, ...] = SERVED_SKILLS,
    expected_cases: list[tuple[str, str]] | None = None,
) -> dict:
    """The paired table plus the guard a provider change must pass.

    The default is every served skill. A measure for an action outside `actions` is never
    dropped: it is listed under `guard.unlisted_actions` and the table is not complete."""
    left = summarise(primary, actions)
    right = summarise(secondary, actions)
    rows = []
    for action in actions:
        a = left[action]
        b = right[action]
        rows.append(
            {
                "action": action,
                "primary": a,
                "secondary": b,
                "delta": {
                    "useful": b["useful"] - a["useful"],
                    "validated": b["validated"] - a["validated"],
                    "conditions_preserved": b["conditions_preserved"] - a["conditions_preserved"],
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
    missing = [action for action in actions if left[action]["calls"] == 0 or right[action]["calls"] == 0]
    unlisted = sorted((set(left) | set(right)) - set(actions))
    baseline = _case_index(map(_case_pair, primary))
    candidate = _case_index(map(_case_pair, secondary))
    expected = baseline if expected_cases is None else _case_index(expected_cases)
    # Never include case identifiers or provider text in the public table.
    paired = bool(expected) and baseline == candidate == expected
    complete = not missing and not unlisted and paired
    return {
        "primary": primary_name,
        "secondary": secondary_name,
        "config": {
            "primary": primary_config or {},
            "secondary": secondary_config or {},
        },
        "actions": list(actions),
        "rows": rows,
        "guard": {
            "complete": complete,
            "paired_cases": len(expected) if paired else 0,
            "expected_cases": len(primary) if expected_cases is None else len(expected_cases),
            "pairing_verified": paired,
            "missing_actions": missing,
            "unlisted_actions": unlisted,
            "note": (
                f"Both runs cover the same cases across {len(actions)} actions; the change may be considered."
                if complete
                else "Case pairing failed: require one result per expected case ID and action on each side."
                if not paired
                else "A paired table is required before changing a prompt or provider."
                if not unlisted
                else "Measures exist for actions the table does not list: "
                + ", ".join(unlisted)
                + ". Name them in `actions` before changing a prompt or provider."
            ),
        },
    }


def require_complete(table: dict) -> None:
    guard = table.get("guard", {})
    if not guard.get("pairing_verified") or not guard.get("paired_cases") or (
        guard.get("paired_cases") != guard.get("expected_cases")
    ):
        guard = {**guard, "complete": False}
    if not guard.get("complete"):
        raise ValueError(
            "A paired table with matching case IDs and actions is required; missing: "
            + ", ".join(guard.get("missing_actions", []))
            + ("; unlisted: " + ", ".join(guard["unlisted_actions"]) if guard.get("unlisted_actions") else "")
        )


__all__ = ["ACTIONS", "SERVED_SKILLS", "compare", "require_complete", "summarise"]
