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


def test_the_input_subset_is_exactly_what_the_function_takes():
    import inspect

    signature = inspect.signature(decisions.create_decision_run)
    names = {
        name
        for name in signature.parameters
        if name not in {"db", "blueprint_id", "self", "cls"}
    }
    # Every documented input is a real parameter, and every parameter is documented.
    assert set(decisions.DECISION_RUN_INPUTS) == names


def test_inputs_plus_derived_plus_identity_are_every_column():
    """Nothing is undocumented and nothing is invented: the three groups partition
    the table exactly. An input is stored under its *_json column where the name
    says so, which is the only difference between the two spellings."""
    columns = set(decision_columns())
    stored = {
        (f"{name}_json" if f"{name}_json" in columns else name): name
        for name in decisions.DECISION_RUN_INPUTS
    }
    covered = set(stored) | set(decisions.DECISION_RUN_DERIVED)
    assert covered | {"id", "blueprint_id", "created_at"} == columns
    assert not (set(stored) & set(decisions.DECISION_RUN_DERIVED))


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