"""The two modules the handbook's layout names must stay honest.

Handbook section 9 lists `api/axiom/decisions.py` ("freeze two revisions and an
evidence manifest") and `api/axiom/trials.py` ("declare, observe, amend and close
a bounded trial"). They exist as named entry points over the transactional store;
these tests keep their documented constants from drifting away from the schema and
from the rules the store enforces.
"""

from __future__ import annotations

from pathlib import Path

from axiom import decisions, trials
from axiom.store import _trial  # noqa: F401  (import proves the module loads)

SCHEMA = (Path(__file__).parent.parent / "axiom" / "schema.sql").read_text(encoding="utf-8")


def decision_columns() -> list[str]:
    start = SCHEMA.index("CREATE TABLE decision_runs (")
    end = SCHEMA.index(") STRICT;", start)
    lines = SCHEMA[start:end].splitlines()[1:]
    return [line.strip().split()[0] for line in lines if line.strip() and not line.strip().startswith(("FOREIGN", "CHECK", "UNIQUE", "PRIMARY"))]


def test_decision_run_fields_match_the_table():
    columns = decision_columns()
    # Every documented field is a real column, and every stored column is documented.
    assert set(decisions.DECISION_RUN_FIELDS) <= set(columns)
    stored = [column for column in columns if column not in {"id", "blueprint_id", "created_at"}]
    assert set(stored) <= set(decisions.DECISION_RUN_FIELDS)


def test_the_input_subset_is_what_the_function_takes():
    import inspect

    signature = inspect.signature(decisions.create_decision_run)
    names = {
        name
        for name in signature.parameters
        if name not in {"db", "blueprint_id", "self", "cls"}
    }
    # The documented inputs are the public arguments, with output stored as JSON.
    assert "baseline_branch_id" in names and "candidate_branch_id" in names
    assert "engine_version" in names
    assert set(decisions.DECISION_RUN_INPUTS) <= names | {"metric", "engine_version"}


def test_live_trial_controls_match_what_the_store_enforces():
    """The constant is the promise the store keeps: drop one and a live trial
    without it must be refused."""
    from axiom.db import Database
    from axiom.errors import ApiProblem
    from axiom.graph import GraphIn
    import tempfile
    from pathlib import Path as P

    with tempfile.TemporaryDirectory() as tmp:
        database = Database(P(tmp) / "t.db")
        database.initialize()
        created = __import__("axiom.store", fromlist=["store"]).create_blueprint(
            database, title="T", mode="business", graph=GraphIn(nodes=[], edges=[])
        )
        blueprint_id = created["blueprint"]["id"]
        base = {
            "basis": "live_trial",
            "owner_role": "AP lead",
            "question": "q",
            "eligible": "e",
            "excluded": "",
            "sample_rule": "s",
            "prediction": "p",
            "rival": "r",
            "measures": ["m"],
            "stop_if": "stop",
        }
        for control in trials.LIVE_TRIAL_CONTROLS:
            payload = {
                **base,
                "approver": "a",
                "stopper": "s",
                "period": "p",
                "exception_handling": "h",
                "rollback": "r",
            }
            payload[control] = ""
            with __import__("pytest").raises(ApiProblem) as raised:
                __import__("axiom.store", fromlist=["store"]).create_trial(
                    database, blueprint_id, {**payload, "id": f"trial_{control}"}
                )
            assert raised.value.code == "trial_controls_missing"
            assert control in raised.value.message
