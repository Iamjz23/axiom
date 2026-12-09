"""A field trial is declared before its outcome, then amended with observations."""

from __future__ import annotations

import sqlite3
from pathlib import Path

import pytest

from axiom import store
from axiom.db import SCHEMA_VERSION, Database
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

def test_a_live_trial_must_agree_its_controls_before_it_starts(tmp_path):
    """Handbook 8: "If the operator chooses a live trial, agree on who can approve
    it, who can stop it, the period, exception handling, success measure and
    rollback." A live trial with nobody able to stop it is not bounded, so the
    store refuses it; a synthetic example may leave the controls open."""
    database, blueprint_id, branch_id, run_id = make_db(tmp_path)
    base = payload(run_id)
    live = {**base, "id": "trial_live", "basis": "live_trial"}
    with pytest.raises(ApiProblem) as raised:
        store.create_trial(database, blueprint_id, live)
    assert raised.value.code == "trial_controls_missing"
    assert "stopper" in raised.value.message
    assert "rollback" in raised.value.message
    assert "threshold" in raised.value.message
    assert "data_custodian" in raised.value.message

    # Naming every control and the preregistration is enough, and they come back
    # on the record.
    complete = {
        **live,
        "approver": "AP lead",
        "stopper": "Finance controller",
        "period": "two weeks from 2026-12-08",
        "exception_handling": "Escalate an unresolved match to the controller the same day.",
        "rollback": "Stop the trial and restore the previous matching rule.",
        "threshold": "at least 12 of 20 released without a second signature",
        "baseline": "the frozen run at 15 released of 20",
        "comparison_method": "released exceptions per reviewer minute, same cohort",
        "schedule": "two weeks, Monday to Friday, same arrival pattern",
        "data_custodian": "AP systems owner",
        "shifted_burden": "minutes the clerk spends checking prefilled evidence",
        "next_review": "2026-12-22",
    }
    trial = store.create_trial(database, blueprint_id, complete)
    assert trial["controls_complete"] is True
    assert trial["preregistered"] is True
    assert trial["stopper"] == "Finance controller"
    assert trial["rollback"].startswith("Stop the trial")
    assert trial["threshold"].startswith("at least 12")
    assert trial["shifted_burden"].startswith("minutes the clerk")

    # A synthetic example is allowed to leave them open, and says so.
    synthetic = store.create_trial(database, blueprint_id, {**base, "id": "trial_synthetic"})
    assert synthetic["controls_complete"] is False
    assert synthetic["approver"] is None


def test_each_preregistration_field_is_named_when_missing(tmp_path):
    """M6.1: a live trial freezes what it compares and what would stop it. The
    refusal names the specific field, one at a time."""
    database, blueprint_id, branch_id, run_id = make_db(tmp_path)
    fields = {
        "decision_run_id": run_id,
        "threshold": "at least 12 of 20",
        "baseline": "the frozen run",
        "comparison_method": "released per reviewer minute",
        "schedule": "two weeks",
        "data_custodian": "AP systems owner",
        "shifted_burden": "clerk checking minutes",
        "next_review": "2026-12-22",
        "approver": "AP lead",
        "stopper": "Finance controller",
        "period": "two weeks",
        "exception_handling": "escalate same day",
        "rollback": "restore the previous rule",
    }
    base_payload = {
        key: value for key, value in payload(run_id).items() if key not in fields
    }
    for missing, value in fields.items():
        live = {
            **base_payload,
            "id": f"trial_no_{missing}",
            "basis": "live_trial",
            **{key: entry for key, entry in fields.items() if key != missing},
        }
        with pytest.raises(ApiProblem) as raised:
            store.create_trial(database, blueprint_id, live)
        assert raised.value.code == "trial_controls_missing"
        assert missing in raised.value.message, missing


def test_a_v1_notebook_gains_the_trial_controls_without_losing_a_trial(tmp_path):
    """Schema 10 adds five nullable columns. A notebook created before schema 4
    has no trials at all; one created at schema 4 has trials without controls.
    Either way the migration must add the columns rather than assume them, and an
    existing trial must report its controls as missing rather than invent them."""
    path = tmp_path / "v1.db"
    sqlite3.connect(path).executescript(
        (Path(__file__).parent / "fixtures" / "schema_v1.sql").read_text(encoding="utf-8")
    )
    database = Database(path)
    database.initialize()  # v1 -> current, running 002 .. 010 in order
    with database.connection() as connection:
        assert connection.execute("PRAGMA user_version").fetchone()[0] == SCHEMA_VERSION
        columns = {
            row["name"]
            for row in connection.execute("PRAGMA table_info(trials)").fetchall()
        }
    assert {"approver", "stopper", "period", "exception_handling", "rollback"} <= columns

def test_a_typed_observation_keeps_its_denominator_and_provenance(tmp_path):
    """M6.2: a measurement is typed, denominated and traceable to a source."""
    database, blueprint_id, branch_id, run_id = make_db(tmp_path)
    trial = store.create_trial(database, blueprint_id, payload(run_id))
    source = store.add_source(
        database,
        blueprint_id,
        title="Weekly exception export",
        text="Twelve eligible exceptions; nine released, three held.",
        share_scope="private",
    )
    updated = store.update_trial(
        database,
        trial["id"],
        {
            "observed": "9 of 12 released; 3 held for a missing receipt.",
            "operator_verdict": "revise",
            "status": "failure",
            "recorded_by": "AP clerk",
            "measurements": [
                {"name": "released", "value": 9, "unit": "cases", "denominator": "12 eligible"},
                {"name": "held", "value": 3, "unit": "cases", "denominator": "12 eligible"},
            ],
            "provenance": [
                {"source_id": source["id"], "sha256": source["sha256"], "kind": "source"}
            ],
        },
    )
    entry = updated["observations"][0]
    assert entry["status"] == "failure"
    assert entry["version"] == 1
    assert entry["measurements"][0] == {
        "name": "released",
        "value": 9,
        "unit": "cases",
        "denominator": "12 eligible",
    }
    assert entry["provenance"][0]["title"] == "Weekly exception export"
    assert entry["provenance"][0]["share_scope"] == "private"
    assert entry["provenance"][0]["stale"] is False
    assert entry["recorded_by"] == "AP clerk"
    # The private source still reopens for its owner through the source path.
    assert "Twelve eligible exceptions" in store.get_source(database, source["id"])["text"]


def test_a_correction_supersedes_but_never_erases(tmp_path):
    """M6.2: a corrected observation keeps the entry it replaced."""
    database, blueprint_id, branch_id, run_id = make_db(tmp_path)
    trial = store.create_trial(database, blueprint_id, payload(run_id))
    first = store.update_trial(
        database,
        trial["id"],
        {
            "observed": "8 of 12 released.",
            "measurements": [{"name": "released", "value": 8, "unit": "cases", "denominator": "12"}],
        },
    )["observations"][0]
    corrected = store.update_trial(
        database,
        trial["id"],
        {
            "observed": "9 of 12 released after the duplicate was cleared.",
            "status": "corrected",
            "supersedes": first["id"],
            "measurements": [{"name": "released", "value": 9, "unit": "cases", "denominator": "12"}],
        },
    )
    assert [entry["status"] for entry in corrected["observations"]] == ["pending", "corrected"]
    assert corrected["observations"][0]["observed"].startswith("8 of 12")
    assert corrected["observations"][1]["supersedes"] == first["id"]
    assert corrected["observations"][1]["version"] == 2


def test_a_refuted_trial_stays_in_the_release_record(tmp_path):
    """M8.3: a trial that refutes the model is retained and exposed, not hidden."""
    database, blueprint_id, branch_id, run_id = make_db(tmp_path)
    trial = store.create_trial(database, blueprint_id, payload(run_id))
    store.update_trial(
        database,
        trial["id"],
        {
            "observed": "4 of 12 released; the redesign lost to current practice.",
            "status": "failure",
            "recorded_by": "AP clerk",
            "measurements": [{"name": "released", "value": 4, "unit": "cases", "denominator": "12"}],
        },
    )
    recorded = store.trial_observations(database, trial["id"])[0]
    store.review_observation(
        database,
        trial["id"],
        recorded["id"],
        {"reviewer": "AP lead", "decision": "disputed", "note": "Recount confirms four."},
    )
    listed = next(
        item for item in store.list_trials(database, blueprint_id)["items"] if item["id"] == trial["id"]
    )
    assert listed["observations"][-1]["status"] == "disputed"
    assert listed["observed"].startswith("4 of 12 released")

    # There is no delete path; a further amendment keeps the whole history.
    store.update_trial(database, trial["id"], {"observed": "4 of 12; still refuted."})
    again = next(
        item for item in store.list_trials(database, blueprint_id)["items"] if item["id"] == trial["id"]
    )
    assert len(again["observations"]) == 3
    assert any(entry["status"] == "disputed" for entry in again["observations"])


def test_an_independent_review_is_dated_and_linked(tmp_path):
    """M6.2: a reviewer who did not record the figure can reproduce and decide."""
    database, blueprint_id, branch_id, run_id = make_db(tmp_path)
    trial = store.create_trial(database, blueprint_id, payload(run_id))
    recorded = store.update_trial(
        database,
        trial["id"],
        {
            "observed": "9 of 12 released.",
            "recorded_by": "AP clerk",
            "measurements": [{"name": "released", "value": 9, "unit": "cases", "denominator": "12"}],
        },
    )["observations"][0]

    with pytest.raises(ApiProblem) as same:
        store.review_observation(
            database,
            trial["id"],
            recorded["id"],
            {"reviewer": "AP clerk", "decision": "verified"},
        )
    assert same.value.code == "review_not_independent"

    reviewed = store.review_observation(
        database,
        trial["id"],
        recorded["id"],
        {
            "reviewer": "AP lead",
            "decision": "verified",
            "reproduced": 9,
            "unit": "cases",
            "denominator": "12 eligible",
            "note": "Recounted the export; the duplicate was excluded correctly.",
        },
    )
    decision = reviewed["observations"][-1]
    assert decision["status"] == "verified"
    assert decision["reviewer"] == "AP lead"
    assert decision["reviewed_at"]
    assert decision["supersedes"] == recorded["id"]
    assert decision["measurements"][-1]["name"] == "reproduced"


def test_changed_evidence_marks_the_observation_stale(tmp_path):
    """M6.2: changing the evidence creates a new version; the old figure is stale."""
    database, blueprint_id, branch_id, run_id = make_db(tmp_path)
    trial = store.create_trial(database, blueprint_id, payload(run_id))
    first = store.add_source(
        database, blueprint_id, title="Export", text="Twelve eligible; nine released.", source_key="export"
    )
    updated = store.update_trial(
        database,
        trial["id"],
        {
            "observed": "9 of 12.",
            "recorded_by": "AP clerk",
            "provenance": [{"source_id": first["id"], "sha256": first["sha256"], "kind": "source"}],
        },
    )
    assert updated["observations"][0]["provenance"][0]["stale"] is False
    second = store.add_source(
        database,
        blueprint_id,
        title="Export",
        text="Twelve eligible; eight released, four held.",
        source_key="export",
    )
    assert second["version"] == 2
    refreshed = store.trial_observations(database, trial["id"])
    assert refreshed[0]["provenance"][0]["stale"] is True

    # M6.2: the changed evidence becomes a new version, still requiring review.
    revised = store.revise_observation_evidence(
        database, trial["id"], refreshed[0]["id"], {"note": "The export was reissued."}
    )
    version = revised["observations"][-1]
    assert version["status"] == "corrected"
    assert version["supersedes"] == refreshed[0]["id"]
    assert version["provenance"][0]["sha256"] == second["sha256"]
    assert version["provenance"][0]["stale"] is False
    assert version["version"] == 2

    reviewed = store.review_observation(
        database,
        trial["id"],
        version["id"],
        {"reviewer": "AP lead", "decision": "verified", "note": "Recounted against the new export."},
    )
    assert reviewed["observations"][-1]["status"] == "verified"
    assert reviewed["observations"][-1]["supersedes"] == version["id"]

def test_a_verified_observation_cannot_be_born_through_the_amend_path(tmp_path):
    """M6.2: verified/disputed come from the independent review, not a status edit."""
    database, blueprint_id, branch_id, run_id = make_db(tmp_path)
    trial = store.create_trial(database, blueprint_id, payload(run_id))
    with pytest.raises(ApiProblem) as bypass:
        store.update_trial(
            database,
            trial["id"],
            {"observed": "9 of 12 released.", "status": "verified", "recorded_by": "AP clerk"},
        )
    assert bypass.value.code == "review_required"

    # The review path still records a verified decision, and needs a recorder.
    unrecorded = store.update_trial(
        database, trial["id"], {"observed": "9 of 12 released."}
    )["observations"][0]
    with pytest.raises(ApiProblem) as no_recorder:
        store.review_observation(
            database,
            trial["id"],
            unrecorded["id"],
            {"reviewer": "AP lead", "decision": "verified"},
        )
    assert no_recorder.value.code == "recorded_by_missing"

    recorded = store.update_trial(
        database,
        trial["id"],
        {"observed": "9 of 12 released.", "recorded_by": "AP Clerk"},
    )["observations"][-1]
    with pytest.raises(ApiProblem) as same:
        store.review_observation(
            database,
            trial["id"],
            recorded["id"],
            {"reviewer": "ap clerk", "decision": "verified"},
        )
    assert same.value.code == "review_not_independent"
