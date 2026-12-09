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
    # Every documented input and request control is a real parameter, and every
    # parameter is documented.
    assert set(decisions.DECISION_RUN_INPUTS) | set(decisions.DECISION_RUN_CONTROLS) == names


def test_inputs_plus_derived_plus_identity_are_every_column():
    """Nothing is undocumented and nothing is invented: the three groups partition
    the table exactly. An input is stored under its *_json column where the name
    says so, which is the only difference between the two spellings."""
    columns = set(decision_columns())
    stored = {
        (f"{name}_json" if f"{name}_json" in columns else name): name
        for name in decisions.DECISION_RUN_INPUTS
    }
    # A control may also be a stored column (the retry key is); it is documented
    # under controls rather than duplicated in the input list.
    controls = set(decisions.DECISION_RUN_CONTROLS) & columns
    covered = set(stored) | set(decisions.DECISION_RUN_DERIVED) | controls
    assert covered | {"id", "blueprint_id", "created_at"} == columns
    assert not (set(stored) & set(decisions.DECISION_RUN_DERIVED))


def test_live_trial_controls_match_what_the_store_enforces():
    """The constant is the promise the store keeps: drop any one control and a live
    trial without it must be refused, naming the control."""
    import tempfile
    from pathlib import Path as P

    import pytest

    from axiom import store
    from axiom.db import Database
    from axiom.errors import ApiProblem
    from axiom.graph import GraphIn

    with tempfile.TemporaryDirectory() as tmp:
        database = Database(P(tmp) / "t.db")
        database.initialize()
        created = store.create_blueprint(
            database, title="T", mode="business", graph=GraphIn(nodes=[], edges=[])
        )
        blueprint_id = created["blueprint"]["id"]
        complete = {
            "basis": "live_trial",
            "owner_role": "AP lead",
            "question": "Does earlier matching release more exceptions?",
            "eligible": "Duplicate-flag exceptions before the cutoff",
            "excluded": "",
            "sample_rule": "Next consecutive eligible cases",
            "prediction": "Clerk minutes fall; reviewer minutes rise.",
            "rival": "The supplier reply arrives after the cutoff.",
            "measures": ["correctly released exceptions per week"],
            "stop_if": "Any unapproved release",
            "threshold": "at least 12 of 20 released",
            "baseline": "the frozen run at 15 released",
            "comparison_method": "released per reviewer minute",
            "schedule": "two weeks, same arrival pattern",
            "data_custodian": "AP systems owner",
            "shifted_burden": "clerk minutes checking evidence",
            "next_review": "2026-12-22",
            "approver": "AP lead",
            "stopper": "Finance controller",
            "period": "two weeks",
            "exception_handling": "Escalate an unresolved match the same day.",
            "rollback": "Restore the previous matching rule.",
        }
        # Without a frozen run the store still refuses, and names it.
        with pytest.raises(ApiProblem) as no_run:
            store.create_trial(database, blueprint_id, {**complete, "id": "trial_no_run"})
        assert "decision_run_id" in no_run.value.message

        # The controls are named HERE, not read from the constant: a constant used
        # as its own loop bound cannot notice its own shrinkage. The check at the
        # end then confirms the constant agrees with this list.
        assert sorted(trials.LIVE_TRIAL_CONTROLS) == sorted(
            [
                "threshold",
                "baseline",
                "comparison_method",
                "schedule",
                "data_custodian",
                "shifted_burden",
                "next_review",
                "approver",
                "stopper",
                "period",
                "exception_handling",
                "rollback",
            ]
        )
        for control in trials.LIVE_TRIAL_CONTROLS:
            payload = {**complete, "id": f"trial_{control}", control: ""}
            with pytest.raises(ApiProblem) as raised:
                store.create_trial(database, blueprint_id, payload)
            assert raised.value.code == "trial_controls_missing", control
            assert control in raised.value.message, control

        # A synthetic example may leave them open, and says so.
        synthetic = store.create_trial(
            database,
            blueprint_id,
            {**complete, "id": "trial_syn", "basis": "synthetic_example", "approver": None},
        )
        assert synthetic["controls_complete"] is False


def test_the_freeze_route_goes_through_the_named_module(tmp_path):
    """R38 put decisions.py on the request path; nothing pinned it. This drives the
    real endpoint, so replacing the facade would fail here rather than leaving the
    suite green."""
    from fastapi.testclient import TestClient

    from axiom.config import Settings
    from axiom.main import create_app

    client = TestClient(create_app(Settings.for_test(tmp_path)))
    created = client.post(
        "/api/blueprints",
        json={"title": "Freeze", "mode": "business", "graph": {"schema_version": 1, "nodes": [], "edges": []}},
    ).json()
    blueprint_id = created["blueprint"]["id"]
    baseline = created["branch_id"]
    forked = client.post(
        f"/api/branches/{baseline}/fork",
        json={"child_id": "br_freeze", "name": "Fork", "base_rev": 0},
    )
    assert forked.status_code == 201, forked.text
    response = client.post(
        f"/api/blueprints/{blueprint_id}/decision-runs",
        json={
            "baseline_branch_id": baseline,
            "baseline_rev": 0,
            "candidate_branch_id": "br_freeze",
            "candidate_rev": 0,
            "metric": "weekly_contribution_delta",
            "engine_version": "serial-week/1",
            "output": {"verdict": "check_first"},
        },
    )
    assert response.status_code == 201, response.text
    run = response.json()
    # A real record, not an empty object: the facade returned what the store wrote.
    assert run["id"].startswith("run_")
    assert run["baseline_branch_id"] == baseline
    assert run["candidate_rev"] == 0


def test_the_routes_import_the_named_modules():
    """R45 proved the route returns a real record, but reverting the call to the
    store function still passed. Pin the import itself: a route that bypasses the
    layout module fails here."""
    from pathlib import Path

    routes = (Path(__file__).parent.parent / "axiom" / "routes.py").read_text(encoding="utf-8")
    assert "decisions.create_decision_run" in routes
    assert "trials.create_trial" in routes
    assert "trials.list_trials" in routes
    assert "trials.update_trial" in routes
    # And no call site reaches the store directly, comments aside.
    code = "\n".join(
        line for line in routes.splitlines() if not line.lstrip().startswith("#")
    )
    for bypass in (
        "return store.create_decision_run(",
        "return store.create_trial(",
        "return store.list_trials(",
        "return store.update_trial(",
    ):
        assert bypass not in code, bypass
