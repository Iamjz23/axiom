"""Load the Accounting frontier fixture and run it through the frontier.

The fixture is committed JSON (`evals/cases/accounting/frontier.json`), not a
test literal, so the records the acceptance test runs are the records a reader
can inspect. This module is the one place that turns a raw clause record into a
`Proposal`, which keeps the test about behaviour rather than about dataclass
plumbing.
"""

from __future__ import annotations

import json
from pathlib import Path
from typing import Any

from axiom.reasoning import frontier as F

FIXTURE_PATH = Path("evals/cases/accounting/frontier.json")
OPERATOR_DIR = Path("evals/cases/accounting/operators")


def load(root: Path) -> dict[str, Any]:
    return json.loads((root / FIXTURE_PATH).read_text(encoding="utf-8"))


def load_operator_fixture(root: Path, name: str) -> dict[str, Any]:
    return json.loads((root / OPERATOR_DIR / f"{name}.json").read_text(encoding="utf-8"))


def to_proposal(record: dict[str, Any]) -> F.Proposal:
    """One fixture record as a `Proposal`.

    Every field goes through the dataclass constructors rather than around them,
    so a fixture that stopped being a well-formed frontier item would fail here.
    `test_a_topic_is_not_a_frontier_item` is what proves each refusal fires.
    """
    decision = record["decision"]
    effort = record["effort"]
    return F.Proposal(
        question=record["question"],
        operator_id=record["operator_id"],
        target=F.Target(**record["target"]),
        objective=record["objective"],
        decision=F.Decision(
            decision_id=decision["decision_id"],
            statement=decision["statement"],
            options=tuple(F.DecisionOption(option["option_id"], option["action"])
                          for option in decision["options"]),
            reversible=decision["reversible"],
        ),
        rival_outcomes=tuple(F.RivalOutcome(
            outcome_id=rival["outcome_id"],
            if_learned=rival["if_learned"],
            then_option=rival["then_option"],
            observation=rival["observation"],
        ) for rival in record["rival_outcomes"]),
        evidence_needs=tuple(F.need(
            need["need_id"], need["kind"], need["statement"], need["source"],
            obtainable=need["obtainable"], authority=need["authority"],
            authority_ref=need.get("authority_ref"), note=need.get("note"),
        ) for need in record["evidence_needs"]),
        effort=F.effort(effort["estimate_hours"], effort["basis"],
                        effort["cheapest_first_step"]),
        reopen_condition=record["reopen_condition"],
        prerequisites=tuple(F.Prerequisite(item["statement"], item["satisfied"],
                                           item.get("ref"))
                            for item in record.get("prerequisites") or ()),
    )


def records_by_clause(fixture: dict[str, Any]) -> dict[str, dict[str, Any]]:
    return {record["clause"]: record for record in fixture["records"]}


def build_frontier(fixture: dict[str, Any]) -> tuple[F.Frontier, dict[str, F.FrontierItem]]:
    """Propose every record in fixture order, and index the results by clause."""
    board = F.Frontier()
    admitted: dict[str, F.FrontierItem] = {}
    for record in fixture["records"]:
        item = board.propose(to_proposal(record))
        admitted[record["clause"]] = item
    return board, admitted
