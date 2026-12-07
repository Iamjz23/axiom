"""A field trial is declared before its outcome, then amended with observations."""

from __future__ import annotations

from pathlib import Path

import pytest

from axiom import store
from axiom.db import Database
from axiom.errors import ApiProblem
from axiom.graph import GraphIn


def make_db(tmp_path: Path) -> tuple[Database, str, str, str]:
    database = Database(tmp_path / "trials.db")
    database.initialize()
    created = store.create_blueprint(
        database, title="Trial check", mode="business", graph=GraphIn(nodes=[], edges=[])
    )
    blueprint_id = created["blueprint"]["id"]
    child = store.fork_branch(
        database, created["branch_id"], child_id="br_child", name="Fork", base_rev=0
    )
    run = store.create_decision_run(
        database,
        blueprint_id,
        baseline_branch_id=created["branch_id"],
        baseline_rev=0,
        candidate_branch_id=child["id"],
        candidate_rev=0,
        metric="weekly_contribution_delta",
        engine_version="serial-week/1",
        output={"verdict": "ready"},
    )
    return database, blueprint_id, created["branch_id"], run["id"]


def payload(run_id: str) -> dict:
    return {
        "decision_run_id": run_id,
        "basis": "operator_replay",
        "owner_role": "AP lead",
        "question": "Does earlier receipt matching release more exceptions this week?",
        "eligible": "Duplicate-flag exceptions arriving before the weekly cutoff",
        "excluded": "Cases escalated before observation began",
        "sample_rule": "Next consecutive eligible cases; keep every exclusion",
        "prediction": "Clerk time falls, reviewer time rises, throughput depends on reviewer minutes",
        "rival": "Supplier confirmation arrives too late even for matched receipts",
        "measures": ["correctly_released_cases_per_week", "reviewer_minutes"],
        "stop_if": "Any unapproved release",
        "next_review": "2026-12-20",
    }


def test_a_trial_starts_pending_and_is_amended_not_rewritten(tmp_path):
    database, blueprint_id, _, run_id = make_db(tmp_path)
    trial = store.create_trial(database, blueprint_id, payload(run_id))
    assert trial["decision_run_id"] == run_id
    assert trial["operator_verdict"] == "pending"
    assert trial["observed"] is None

    observed = store.update_trial(
        database,
        trial["id"],
        {"observed": "12 cases: 9 released, 2 held for receipts, 1 escalated", "operator_verdict": "revise"},
    )
    assert observed["observed"].startswith("12 cases")
    assert observed["operator_verdict"] == "revise"
    # The declaration is still there: an amendment appends a state, it does not
    # replace the prediction the operator committed to.
    assert observed["prediction"] == trial["prediction"]
    assert observed["rival"] == trial["rival"]
    assert observed["created_at"] == trial["created_at"]


def test_a_trial_needs_a_real_run_and_a_measure(tmp_path):
    database, blueprint_id, _, run_id = make_db(tmp_path)
    missing = {**payload(run_id), "measures": []}
    with pytest.raises(ApiProblem) as error:
        store.create_trial(database, blueprint_id, missing)
    assert error.value.status == 422

    elsewhere = store.create_blueprint(
        database, title="Other", mode="business", graph=GraphIn(nodes=[], edges=[])
    )
    wrong_run = {**payload(run_id)}
    with pytest.raises(ApiProblem) as error:
        store.create_trial(database, elsewhere["blueprint"]["id"], wrong_run)
    assert error.value.status == 422


def test_an_unknown_verdict_is_refused(tmp_path):
    database, blueprint_id, _, run_id = make_db(tmp_path)
    trial = store.create_trial(database, blueprint_id, payload(run_id))
    with pytest.raises(Exception) as error:
        store.update_trial(database, trial["id"], {"operator_verdict": "banked"})
    assert "CHECK constraint" in str(error.value) or "constraint" in str(error.value).lower()
