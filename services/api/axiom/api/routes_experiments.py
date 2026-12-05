"""The experiment route: draft, gate, start, observe, stop — read-only where it can be.

Two endpoints, and the split is the ticket's:

* `GET /experiments` returns every committed case as a card: the declaration, the
  record its synthetic readings produce, the commitment gate's verdict and the
  lifecycle trace. One call rather than four, so a reader cannot be shown a state
  without the gate that funded it or the trace that produced it.
* `GET /experiments/{case_id}` is one card, for a reader following a single test.

Nothing here writes. The tracked record is a value (`experiments.Record`), every
transition returns a new one, and the cases are the committed synthetic fixtures —
so this route has no `POST`, no `commit_command` and no second write path, which is
the same decision M6.4 made and `test_m6_5.py` asserts for both modules. A field
experiment that spent real money would need persistence; this ticket's clause is that
the lifecycle runs *locally over synthetic records*, and a route that could mutate one
would be the first place that stopped being true.
"""

from __future__ import annotations

from fastapi import APIRouter

from ..domain.errors import invalid_operation, not_found
from ..reasoning import experiments as E
from .auth import Context, PrincipalDep

router = APIRouter(prefix="/v1/experiments")


@router.get("")
def list_experiments(principal: PrincipalDep, ctx: Context):
    """Every committed case as a card, with the gate's verdict beside it."""
    cards = [E.card(case) for case in E.load_cases()]
    return {
        "schema_version": 1,
        "items": cards,
        "counts": {
            "cases": len(cards),
            "satisfied": sum(1 for card in cards
                             if card["commitment"]["satisfied"]),
            "interest_only": sum(1 for card in cards
                                 if card["commitment"]["decision"] == "interest_only"),
            "draft": sum(1 for card in cards
                         if card["record"]["state"] == "draft"),
            "closed_for_review": sum(1 for card in cards
                                     if card["record"]["state"]
                                     == "closed_for_review"),
        },
        "transport": "none",
    }


@router.get("/{case_id}")
def read_experiment(case_id: str, principal: PrincipalDep, ctx: Context):
    """One case: its declaration, its record, its gate and its trace."""
    try:
        case = E.case_by_id(case_id)
    except Exception as refused:
        raise not_found(f"no committed experiment case {case_id!r}") from refused
    try:
        return {"schema_version": 1, **E.card(case)}
    except Exception as refused:  # invalid_operation from the model
        raise invalid_operation(
            f"case {case_id!r} does not describe a valid experiment: {refused}"
        ) from refused


@router.get("/{case_id}/lifecycle")
def read_lifecycle(case_id: str, principal: PrincipalDep, ctx: Context):
    """Only the trace and the state, for a reader following one test's steps."""
    try:
        case = E.case_by_id(case_id)
    except Exception as refused:
        raise not_found(f"no committed experiment case {case_id!r}") from refused
    card = E.card(case)
    return {
        "schema_version": 1,
        "case_id": card["case_id"],
        "transport": card["transport"],
        "state": card["record"]["state"],
        "draft_reasons": card["record"]["draft_reasons"],
        "closure": card["record"]["closure"],
        "trace": card["trace"],
        "steps": [step["step"] for step in card["trace"]],
    }
