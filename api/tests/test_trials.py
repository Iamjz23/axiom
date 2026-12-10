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
        legacy_unchecked=True,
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


# --- D-43: a started live trial's preregistration is frozen ---------------------

LIVE_FIELDS = {
    "threshold": "At least 8 percent fewer reopened cases",
    "baseline": "The last four weeks of the current route",
    "comparison_method": "Same cohort, before and after, per week",
    "schedule": "Four weeks from the first release",
    "data_custodian": "Finance operations lead",
    "shifted_burden": "Reviewer minutes per released case",
    "approver": "Controller",
    "stopper": "Operations lead",
    "period": "Four weeks",
    "exception_handling": "Escalate to the controller the same day",
    "rollback": "Return to the previous route",
}


def live_trial(database, blueprint_id, run_id) -> dict:
    return store.create_trial(
        database,
        blueprint_id,
        {**payload(run_id), "basis": "live_trial", **LIVE_FIELDS},
    )


def test_a_live_trial_refuses_an_in_place_edit_and_names_the_frozen_fields(tmp_path):
    database, blueprint_id, _, run_id = make_db(tmp_path)
    trial = live_trial(database, blueprint_id, run_id)
    for field in (*LIVE_FIELDS, "next_review"):
        with pytest.raises(ApiProblem) as error:
            store.update_trial(database, trial["id"], {field: "moved the goalposts"})
        assert error.value.status == 409, field
        assert error.value.code == "preregistration_frozen"
        assert field in error.value.message
        assert error.value.details == {"fields": [field]}
    # Several at once are all named, and nothing was written for any of them.
    with pytest.raises(ApiProblem) as error:
        store.update_trial(
            database, trial["id"], {"threshold": "lower", "baseline": "other", "observed": "x"}
        )
    assert error.value.details == {"fields": ["threshold", "baseline"]}
    kept = store.list_trials(database, blueprint_id)["items"][0]
    assert kept["threshold"] == LIVE_FIELDS["threshold"]
    assert kept["baseline"] == LIVE_FIELDS["baseline"]
    assert kept["observed"] is None
    assert kept["observations"] == []


def test_an_amendment_is_appended_with_its_reason_and_the_original_survives(tmp_path):
    database, blueprint_id, _, run_id = make_db(tmp_path)
    trial = live_trial(database, blueprint_id, run_id)
    store.update_trial(database, trial["id"], {"observed": "week 1: 3 releases"})
    first = store.update_trial(
        database,
        trial["id"],
        {
            "amendments": [
                {
                    "field": "threshold",
                    "value": "At least 6 percent fewer reopened cases",
                    "reason": "Week-1 volume was half the planned cohort",
                    "amended_by": "Operations lead",
                }
            ]
        },
    )
    second = store.update_trial(
        database,
        trial["id"],
        {"amendments": [{"field": "threshold", "value": "5 percent", "reason": "Agreed again", "amended_by": "Ops lead"}]},
    )
    # R2-2: the top-level field is the value in force; the original is named apart.
    assert second["threshold"] == "5 percent"
    assert second["original_values"]["threshold"] == LIVE_FIELDS["threshold"]
    assert second["amended_fields"] == ["threshold"]
    assert [item["new_value"] for item in second["amendments"]] == [
        "At least 6 percent fewer reopened cases",
        "5 percent",
    ]
    assert [item["previous_value"] for item in second["amendments"]] == [
        LIVE_FIELDS["threshold"],
        "At least 6 percent fewer reopened cases",
    ]
    assert second["amendments"][0]["reason"] == "Week-1 volume was half the planned cohort"
    assert second["amendments"][0]["amended_by"] == "Operations lead"
    assert second["amendments"][0]["amended_at"]
    assert second["effective_preregistration"] == {"threshold": "5 percent"}
    assert first["preregistration_frozen"] is True
    # An amendment does not masquerade as an observation.
    assert len(second["observations"]) == 1


@pytest.mark.parametrize(
    "entry",
    [
        {"field": "observed", "value": "x", "reason": "r", "amended_by": "Ops lead"},
        {"field": "threshold", "value": "  ", "reason": "r", "amended_by": "Ops lead"},
        {"field": "threshold", "value": "x", "reason": "", "amended_by": "Ops lead"},
        # R3-2: a correction nobody owns is refused.
        {"field": "threshold", "value": "x", "reason": "r", "amended_by": "   "},
        {"field": "threshold", "value": "x", "reason": "r"},
    ],
)
def test_a_malformed_amendment_is_refused(tmp_path, entry):
    database, blueprint_id, _, run_id = make_db(tmp_path)
    trial = live_trial(database, blueprint_id, run_id)
    with pytest.raises(ApiProblem) as error:
        store.update_trial(database, trial["id"], {"amendments": [entry]})
    assert error.value.status == 422
    assert store.list_trials(database, blueprint_id)["items"][0]["amendments"] == []


def test_a_rehearsal_may_still_edit_its_preregistration_freely(tmp_path):
    database, blueprint_id, _, run_id = make_db(tmp_path)
    trial = store.create_trial(database, blueprint_id, payload(run_id))
    assert trial["basis"] == "operator_replay"
    store.update_trial(database, trial["id"], {"observed": "one"})
    edited = store.update_trial(
        database, trial["id"], {"threshold": "5 percent", "next_review": "2027-01-10"}
    )
    assert edited["threshold"] == "5 percent"
    assert edited["next_review"] == "2027-01-10"
    assert edited["preregistration_frozen"] is False


def test_the_amend_route_returns_409_for_a_frozen_edit_and_accepts_an_amendment(tmp_path):
    from fastapi.testclient import TestClient

    from axiom.config import Settings
    from axiom.main import create_app

    client = TestClient(create_app(Settings.for_test(tmp_path)))
    created = client.post(
        "/api/blueprints",
        json={"title": "Trial", "mode": "business", "graph": {"nodes": [], "edges": []}},
    ).json()
    blueprint_id, baseline = created["blueprint"]["id"], created["branch_id"]
    client.post(
        f"/api/branches/{baseline}/fork", json={"child_id": "br_c", "name": "C", "base_rev": 0}
    )
    run = client.post(
        f"/api/blueprints/{blueprint_id}/decision-runs",
        json={
            "baseline_branch_id": baseline,
            "baseline_rev": 0,
            "candidate_branch_id": "br_c",
            "candidate_rev": 0,
            "metric": "throughput",
            "engine_version": "serial-week/1",
            "output": {},
            "legacy_unchecked": True,
        },
    ).json()
    made = client.post(
        f"/api/blueprints/{blueprint_id}/trials",
        json={
            **{k: v for k, v in payload(run["id"]).items() if k != "basis"},
            "basis": "live_trial",
            **LIVE_FIELDS,
        },
    )
    assert made.status_code == 201, made.text
    trial_id = made.json()["id"]
    frozen = client.patch(f"/api/trials/{trial_id}", json={"next_review": "2027-02-01"})
    assert frozen.status_code == 409
    assert frozen.json()["code"] == "preregistration_frozen"
    assert "next_review" in frozen.json()["message"]
    amended = client.patch(
        f"/api/trials/{trial_id}",
        json={
            "amendments": [
                {"field": "next_review", "value": "2027-02-01", "reason": "Holiday closure", "amended_by": "Ops lead"}
            ]
        },
    )
    assert amended.status_code == 200, amended.text
    assert amended.json()["next_review"] == "2027-02-01"
    assert amended.json()["original_values"]["next_review"] == "2026-12-20"
    assert amended.json()["effective_preregistration"] == {"next_review": "2027-02-01"}


def test_observations_and_amendments_are_physically_append_only(tmp_path):
    database, blueprint_id, _, run_id = make_db(tmp_path)
    trial = live_trial(database, blueprint_id, run_id)
    store.update_trial(database, trial["id"], {"observed": "week 1"})
    store.update_trial(
        database,
        trial["id"],
        {"amendments": [{"field": "period", "value": "Six weeks", "reason": "Slow start", "amended_by": "Ops lead"}]},
    )
    for statement in (
        "UPDATE trial_observations SET observed='rewritten'",
        "DELETE FROM trial_observations",
        "UPDATE trial_amendments SET new_value='rewritten'",
        "DELETE FROM trial_amendments",
    ):
        with pytest.raises(sqlite3.DatabaseError, match="append-only"):
            with database.write() as connection:
                connection.execute(statement)
    with database.connection() as connection:
        assert connection.execute("SELECT COUNT(*) FROM trial_observations").fetchone()[0] == 1
        assert connection.execute("SELECT COUNT(*) FROM trial_amendments").fetchone()[0] == 1


def test_deleting_the_notebook_still_removes_its_trial_history(tmp_path):
    """The append-only guard must not make a notebook undeletable."""
    database, blueprint_id, _, run_id = make_db(tmp_path)
    trial = live_trial(database, blueprint_id, run_id)
    store.update_trial(database, trial["id"], {"observed": "week 1"})
    store.update_trial(
        database,
        trial["id"],
        {"amendments": [{"field": "period", "value": "Six weeks", "reason": "Slow start", "amended_by": "Ops lead"}]},
    )
    store.delete_blueprint(database, blueprint_id)
    with database.connection() as connection:
        for table in ("trials", "trial_observations", "trial_amendments"):
            assert connection.execute(f"SELECT COUNT(*) FROM {table}").fetchone()[0] == 0


def test_a_notebook_at_schema_24_gains_amendments_and_keeps_its_trial(tmp_path):
    """Migration 025 on a file that already holds a trial and an observation."""
    from axiom import db as db_module

    path = tmp_path / "v24.db"
    connection = sqlite3.connect(path)
    connection.executescript(
        (Path(__file__).parent / "fixtures" / "schema_v1.sql").read_text(encoding="utf-8")
    )
    connection.close()
    connection = db_module.connect(path)
    for step in range(2, 25):
        db_module.apply_migration(
            connection, step, db_module.migration_script(step).read_text(encoding="utf-8")
        )
    connection.execute("INSERT INTO blueprints(id,title,mode) VALUES('bp','Kept','business')")
    connection.execute(
        """INSERT INTO trials(id,blueprint_id,basis,owner_role,question,eligible,excluded,
                              sample_rule,prediction,rival,measures_json,stop_if,threshold)
           VALUES('trial_old','bp','live_trial','Owner','Q','E','','S','P','R','["m"]','Stop','80%')"""
    )
    connection.execute(
        "INSERT INTO trial_observations(id,trial_id,observed) VALUES('obs_old','trial_old','week 1')"
    )
    assert connection.execute("PRAGMA user_version").fetchone()[0] == 24
    connection.close()
    db_module.initialize(path)
    database = Database(path)
    with database.connection() as connection:
        assert connection.execute("PRAGMA user_version").fetchone()[0] == SCHEMA_VERSION == 33
        names = {
            row[0] for row in connection.execute("SELECT name FROM sqlite_master").fetchall()
        }
    assert {"trial_amendments", "trial_observations_no_update"} <= names
    kept = store.list_trials(database, "bp")["items"][0]
    assert kept["threshold"] == "80%"
    assert [item["observed"] for item in kept["observations"]] == ["week 1"]


def test_every_reader_of_a_trial_sees_the_amended_value(tmp_path):
    """R2-2: the controls, the next review and the gate read the value in force;
    the preregistered original stays on the record under its own name."""
    database, blueprint_id, _, run_id = make_db(tmp_path)
    trial = live_trial(database, blueprint_id, run_id)
    amended = store.update_trial(
        database,
        trial["id"],
        {
            "amendments": [
                {"field": "approver", "value": "Deputy controller", "reason": "The controller is away", "amended_by": "Ops lead"},
                {"field": "next_review", "value": "2027-01-15", "reason": "Holiday closure", "amended_by": "Ops lead"},
                {"field": "stopper", "value": "Plant manager", "reason": "Reorganised", "amended_by": "Ops lead"},
            ]
        },
    )
    assert (amended["approver"], amended["stopper"], amended["next_review"]) == (
        "Deputy controller",
        "Plant manager",
        "2027-01-15",
    )
    assert amended["original_values"]["approver"] == "Controller"
    assert amended["original_values"]["next_review"] == "2026-12-20"
    assert amended["controls_complete"] is True
    assert amended["preregistered"] is True
    assert amended["amended_fields"] == ["approver", "next_review", "stopper"]
    # The list and a later read agree with the write.
    listed = store.list_trials(database, blueprint_id)["items"][0]
    assert (listed["approver"], listed["next_review"]) == ("Deputy controller", "2027-01-15")

    # A pattern may not carry a name that was amended in, nor the one it replaced.
    from axiom import outcomes

    with database.connection() as connection:
        tokens = outcomes._private_tokens(connection, trial["id"])  # noqa: SLF001
    assert {"Deputy controller", "Plant manager", "Controller", "Operations lead"} <= set(tokens)


def test_an_amendment_completes_a_rehearsal_that_never_named_its_controls(tmp_path):
    database, blueprint_id, _, run_id = make_db(tmp_path)
    rehearsal = store.create_trial(database, blueprint_id, payload(run_id))
    assert rehearsal["controls_complete"] is False
    assert rehearsal["approver"] is None
    done = store.update_trial(
        database,
        rehearsal["id"],
        {
            "amendments": [
                {"field": key, "value": value, "reason": "Agreed in the kickoff", "amended_by": "Ops lead"}
                for key, value in LIVE_FIELDS.items()
            ]
        },
    )
    assert done["controls_complete"] is True
    assert done["approver"] == "Controller"
    assert done["original_values"]["approver"] is None
    # Every control was named by amendment, the preregistration fields included.
    assert done["preregistered"] is True


def test_the_evidence_gate_reads_the_amended_preregistration(tmp_path):
    from axiom import proof

    database, blueprint_id, _, run_id = make_db(tmp_path)
    rehearsal = store.create_trial(database, blueprint_id, payload(run_id))
    with database.connection() as connection:
        before = proof.trial_gate(connection, rehearsal["id"])["state"]
    assert before == "proposed"
    store.update_trial(
        database,
        rehearsal["id"],
        {
            "amendments": [
                {"field": key, "value": LIVE_FIELDS[key], "reason": "Agreed before the start", "amended_by": "Ops lead"}
                for key in (
                    "threshold",
                    "baseline",
                    "comparison_method",
                    "schedule",
                    "data_custodian",
                    "shifted_burden",
                )
            ]
        },
    )
    with database.connection() as connection:
        assert proof.trial_gate(connection, rehearsal["id"])["state"] == "preregistered"


# --- R3-2: authority and threshold amendments after data ----------------------------


def _amend(database, trial_id, field, value, who="Ops lead"):
    return store.update_trial(
        database,
        trial_id,
        {"amendments": [{"field": field, "value": value, "reason": "Changed", "amended_by": who}]},
    )


@pytest.mark.parametrize(
    "field", ["approver", "stopper", "data_custodian", "threshold", "baseline", "comparison_method"]
)
def test_an_authority_or_threshold_amended_after_an_observation_is_marked_after_data(
    tmp_path, field
):
    database, blueprint_id, _, run_id = make_db(tmp_path)
    trial = live_trial(database, blueprint_id, run_id)
    before = _amend(database, trial["id"], field, "Before any data")
    assert before["amendments"][0]["after_data"] is False
    assert before["amended_after_data"] == []
    store.update_trial(database, trial["id"], {"observed": "week 1: 3 releases"})
    after = _amend(database, trial["id"], field, "After the first week")
    assert [item["after_data"] for item in after["amendments"]] == [False, True]
    assert after["amended_after_data"] == [field]
    # The mark is stored with the row, so a re-read says the same thing.
    again = store.list_trials(database, blueprint_id)["items"][0]
    assert again["amended_after_data"] == [field]
    with database.connection() as connection:
        stored = connection.execute(
            "SELECT after_data FROM trial_amendments ORDER BY rowid"
        ).fetchall()
    assert [row[0] for row in stored] == [0, 1]


def test_other_fields_are_not_marked_even_after_data(tmp_path):
    database, blueprint_id, _, run_id = make_db(tmp_path)
    trial = live_trial(database, blueprint_id, run_id)
    store.update_trial(database, trial["id"], {"observed": "week 1"})
    for field in ("next_review", "period", "schedule", "rollback", "shifted_burden"):
        result = _amend(database, trial["id"], field, "A different value")
    assert all(item["after_data"] is False for item in result["amendments"])
    assert result["amended_after_data"] == []


def test_a_verdict_alone_marks_an_authority_amendment_and_freezes_the_bar(tmp_path):
    database, blueprint_id, _, run_id = make_db(tmp_path)
    trial = live_trial(database, blueprint_id, run_id)
    decided = store.update_trial(database, trial["id"], {"operator_verdict": "retain"})
    assert decided["operator_verdict"] == "retain"
    marked = _amend(database, trial["id"], "approver", "Deputy controller")
    assert marked["amended_after_data"] == ["approver"]
    marked = _amend(database, trial["id"], "baseline", "A new baseline")
    assert marked["amended_after_data"] == ["approver", "baseline"]
    for field in ("threshold", "comparison_method"):
        with pytest.raises(ApiProblem) as error:
            _amend(database, trial["id"], field, "Moved the bar")
        assert (error.value.status, error.value.code) == (409, "amendment_after_verdict")
        assert error.value.details == {"fields": [field]}
    kept = store.list_trials(database, blueprint_id)["items"][0]
    assert kept["threshold"] == LIVE_FIELDS["threshold"]
    assert [item["field"] for item in kept["amendments"]] == ["approver", "baseline"]


def test_a_refused_amendment_after_verdict_writes_nothing_even_beside_a_valid_one(tmp_path):
    database, blueprint_id, _, run_id = make_db(tmp_path)
    trial = live_trial(database, blueprint_id, run_id)
    store.update_trial(database, trial["id"], {"operator_verdict": "revise"})
    with pytest.raises(ApiProblem) as error:
        store.update_trial(
            database,
            trial["id"],
            {
                "amendments": [
                    {"field": "stopper", "value": "X", "reason": "r", "amended_by": "Ops lead"},
                    {"field": "threshold", "value": "Y", "reason": "r", "amended_by": "Ops lead"},
                ]
            },
        )
    assert error.value.code == "amendment_after_verdict"
    assert store.list_trials(database, blueprint_id)["items"][0]["amendments"] == []


def test_the_route_requires_a_named_amender_and_reports_the_mark(tmp_path):
    from fastapi.testclient import TestClient

    from axiom.config import Settings
    from axiom.main import create_app

    client = TestClient(create_app(Settings.for_test(tmp_path)))
    created = client.post(
        "/api/blueprints",
        json={"title": "Trial", "mode": "business", "graph": {"nodes": [], "edges": []}},
    ).json()
    blueprint_id, baseline = created["blueprint"]["id"], created["branch_id"]
    client.post(
        f"/api/branches/{baseline}/fork", json={"child_id": "br_c", "name": "C", "base_rev": 0}
    )
    run = client.post(
        f"/api/blueprints/{blueprint_id}/decision-runs",
        json={
            "baseline_branch_id": baseline,
            "baseline_rev": 0,
            "candidate_branch_id": "br_c",
            "candidate_rev": 0,
            "metric": "throughput",
            "engine_version": "serial-week/1",
            "output": {},
            "legacy_unchecked": True,
        },
    ).json()
    made = client.post(
        f"/api/blueprints/{blueprint_id}/trials",
        json={
            **{k: v for k, v in payload(run["id"]).items() if k != "basis"},
            "basis": "live_trial",
            **LIVE_FIELDS,
        },
    )
    trial_id = made.json()["id"]
    url = f"/api/trials/{trial_id}"
    entry = {"field": "approver", "value": "Deputy", "reason": "Away"}
    missing = client.patch(url, json={"amendments": [entry]})
    assert missing.status_code == 422
    blank = client.patch(url, json={"amendments": [{**entry, "amended_by": "   "}]})
    assert blank.status_code == 422
    assert blank.json()["code"] == "invalid_amendment"
    assert client.get(f"/api/blueprints/{blueprint_id}/trials").json()["items"][0]["amendments"] == []

    assert client.patch(url, json={"observed": "week 1"}).status_code == 200
    marked = client.patch(url, json={"amendments": [{**entry, "amended_by": "Ops lead"}]})
    assert marked.status_code == 200, marked.text
    assert marked.json()["amended_after_data"] == ["approver"]
    assert marked.json()["amendments"][0]["after_data"] is True

    assert client.patch(url, json={"operator_verdict": "retain"}).status_code == 200
    refused = client.patch(
        url,
        json={"amendments": [{"field": "threshold", "value": "1%", "reason": "r", "amended_by": "Ops lead"}]},
    )
    assert refused.status_code == 409
    assert refused.json()["code"] == "amendment_after_verdict"


def test_the_amendment_history_is_in_the_order_it_was_written(tmp_path):
    """R3-3: a clock that moved backwards cannot reorder the history or change which
    amendment is in force."""
    database, blueprint_id, _, run_id = make_db(tmp_path)
    trial = live_trial(database, blueprint_id, run_id)
    _amend(database, trial["id"], "period", "Five weeks")
    _amend(database, trial["id"], "period", "Six weeks")
    # The second amendment carries an EARLIER timestamp than the first.
    with database.write() as connection:
        connection.execute("DROP TRIGGER trial_amendments_no_update")
        connection.execute(
            "UPDATE trial_amendments SET amended_at='2020-01-01T00:00:00.000Z' "
            "WHERE new_value='Six weeks'"
        )
    read = store.list_trials(database, blueprint_id)["items"][0]
    assert [item["new_value"] for item in read["amendments"]] == ["Five weeks", "Six weeks"]
    assert read["period"] == "Six weeks"


def test_a_notebook_at_schema_28_marks_its_old_amendments_from_their_timestamps(tmp_path):
    """Migration 029: an authority or threshold amendment dated after an observation is
    marked, one before it is not, and the append-only trigger is back afterwards."""
    from axiom import db as db_module

    path = tmp_path / "v28.db"
    connection = sqlite3.connect(path)
    connection.executescript(
        (Path(__file__).parent / "fixtures" / "schema_v1.sql").read_text(encoding="utf-8")
    )
    connection.close()
    connection = db_module.connect(path)
    for step in range(2, 29):
        db_module.apply_migration(
            connection, step, db_module.migration_script(step).read_text(encoding="utf-8")
        )
    connection.execute("INSERT INTO blueprints(id,title,mode) VALUES('bp','Kept','business')")
    connection.execute(
        """INSERT INTO trials(id,blueprint_id,basis,owner_role,question,eligible,excluded,
                              sample_rule,prediction,rival,measures_json,stop_if,threshold)
           VALUES('t1','bp','live_trial','Owner','Q','E','','S','P','R','["m"]','Stop','80%')"""
    )
    connection.execute(
        "INSERT INTO trial_observations(id,trial_id,observed,recorded_at) "
        "VALUES('o1','t1','week 1','2026-12-02T00:00:00.000Z')"
    )
    for amendment_id, field, when in (
        ("a_before", "threshold", "2026-12-01T00:00:00.000Z"),
        ("a_after", "threshold", "2026-12-03T00:00:00.000Z"),
        ("a_other", "period", "2026-12-03T00:00:00.000Z"),
    ):
        connection.execute(
            "INSERT INTO trial_amendments(id,trial_id,field,previous_value,new_value,reason,"
            "amended_at) VALUES(?,'t1',?,'x','y','r',?)",
            (amendment_id, field, when),
        )
    assert connection.execute("PRAGMA user_version").fetchone()[0] == 28
    connection.close()
    db_module.initialize(path)
    with Database(path).connection() as connection:
        assert connection.execute("PRAGMA user_version").fetchone()[0] == SCHEMA_VERSION == 33
        marks = dict(
            connection.execute("SELECT id, after_data FROM trial_amendments").fetchall()
        )
        assert marks == {"a_before": 0, "a_after": 1, "a_other": 0}
        trigger = connection.execute(
            "SELECT 1 FROM sqlite_master WHERE type='trigger' AND name='trial_amendments_no_update'"
        ).fetchone()
        assert trigger is not None
    with pytest.raises(sqlite3.DatabaseError, match="append-only"):
        with Database(path).write() as connection:
            connection.execute("UPDATE trial_amendments SET after_data=0")


def test_migration_031_normalizes_the_two_timestamp_formats_and_only_raises_the_mark(tmp_path):
    """R4-3: an app-format observation and a fractional amendment in the same second
    were missed by 029's string comparison; 031 compares the first 19 characters."""
    from axiom import db as db_module

    path = tmp_path / "v30.db"
    connection = sqlite3.connect(path)
    connection.executescript(
        (Path(__file__).parent / "fixtures" / "schema_v1.sql").read_text(encoding="utf-8")
    )
    connection.close()
    connection = db_module.connect(path)
    for step in range(2, 31):
        db_module.apply_migration(
            connection, step, db_module.migration_script(step).read_text(encoding="utf-8")
        )
    connection.execute("INSERT INTO blueprints(id,title,mode) VALUES('bp','Kept','business')")
    connection.execute(
        """INSERT INTO trials(id,blueprint_id,basis,owner_role,question,eligible,excluded,
                              sample_rule,prediction,rival,measures_json,stop_if,threshold)
           VALUES('t1','bp','live_trial','Owner','Q','E','','S','P','R','["m"]','Stop','80%')"""
    )
    connection.execute(
        "INSERT INTO trial_observations(id,trial_id,observed,recorded_at) "
        "VALUES('o1','t1','week 1','2026-12-02T10:00:00Z')"
    )
    # (id, field, amended_at, after_data as the server stored it)
    for amendment_id, field, when, mark in (
        ("a_same_second", "threshold", "2026-12-02T10:00:00.100Z", 0),
        ("a_earlier", "threshold", "2026-12-02T09:59:59.900Z", 0),
        ("a_server_set", "approver", "2026-12-01T00:00:00Z", 1),
        ("a_other_field", "period", "2026-12-03T00:00:00Z", 0),
    ):
        connection.execute(
            "INSERT INTO trial_amendments(id,trial_id,field,previous_value,new_value,reason,"
            "amended_at,after_data) VALUES(?,'t1',?,'x','y','r',?,?)",
            (amendment_id, field, when, mark),
        )
    assert connection.execute("PRAGMA user_version").fetchone()[0] == 30
    connection.close()
    db_module.initialize(path)
    with Database(path).connection() as connection:
        assert connection.execute("PRAGMA user_version").fetchone()[0] == SCHEMA_VERSION == 33
        marks = dict(connection.execute("SELECT id, after_data FROM trial_amendments").fetchall())
        assert marks == {
            "a_same_second": 1,
            "a_earlier": 0,
            "a_server_set": 1,
            "a_other_field": 0,
        }
        assert (
            connection.execute(
                "SELECT 1 FROM sqlite_master WHERE type='trigger' AND name='trial_amendments_no_update'"
            ).fetchone()
            is not None
        )
    with pytest.raises(sqlite3.DatabaseError, match="append-only"):
        with Database(path).write() as connection:
            connection.execute("UPDATE trial_amendments SET after_data=0")


# --- R5-3: a reviewer is named only through the review endpoint ----------------------


def test_a_correction_cannot_carry_a_reviewer_and_the_gate_falls_back_to_observed(tmp_path):
    from axiom import proof

    database, blueprint_id, _, run_id = make_db(tmp_path)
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
    reviewed = store.review_observation(
        database, trial["id"], recorded["id"], {"reviewer": "AP lead", "decision": "verified"}
    )
    standing = reviewed["observations"][-1]
    with database.connection() as connection:
        assert proof.trial_gate(connection, trial["id"])["state"] == "independently_reviewed"

    # The bypass: a correction that supersedes the reviewed entry AND names a
    # reviewer to be stamped reviewed. It is refused, nothing is written.
    for extra in ({"reviewer": "AP clerk"}, {"review_note": "looks fine"}):
        with pytest.raises(ApiProblem) as refused:
            store.update_trial(
                database,
                trial["id"],
                {
                    "observed": "12 of 12 released.",
                    "recorded_by": "AP clerk",
                    "supersedes": standing["id"],
                    "status": "corrected",
                    **extra,
                },
            )
        assert (refused.value.status, refused.value.code) == (422, "review_required")
    assert len(store.trial_observations(database, trial["id"])) == len(reviewed["observations"])

    # The honest correction supersedes without a reviewer and is unreviewed: the
    # gate is `observed` again until an independent review is recorded.
    corrected = store.update_trial(
        database,
        trial["id"],
        {
            "observed": "10 of 12 released.",
            "recorded_by": "AP clerk",
            "supersedes": standing["id"],
            "status": "corrected",
        },
    )
    assert corrected["observations"][-1]["reviewer"] is None
    assert corrected["observations"][-1]["reviewed_at"] is None
    with database.connection() as connection:
        assert proof.trial_gate(connection, trial["id"])["state"] == "observed"


def test_the_patch_route_rejects_reviewer_fields(tmp_path):
    from fastapi.testclient import TestClient

    from axiom.config import Settings
    from axiom.main import create_app

    client = TestClient(create_app(Settings.for_test(tmp_path)))
    created = client.post(
        "/api/blueprints",
        json={"title": "T", "mode": "business", "graph": {"nodes": [], "edges": []}},
    ).json()
    trial = client.post(
        f"/api/blueprints/{created['blueprint']['id']}/trials",
        json={
            "basis": "synthetic_example",
            "owner_role": "AP lead",
            "question": "q",
            "eligible": "e",
            "excluded": "",
            "sample_rule": "s",
            "prediction": "p",
            "rival": "r",
            "measures": ["m"],
            "stop_if": "x",
        },
    )
    assert trial.status_code == 201, trial.text
    refused = client.patch(
        f"/api/trials/{trial.json()['id']}",
        json={"observed": "x", "reviewer": "AP clerk"},
    )
    assert refused.status_code == 422


# --- R5-11: what this request records counts as data for its own amendments ----------


def test_an_observation_in_the_same_request_marks_the_amendments_after_data(tmp_path):
    database, blueprint_id, _, run_id = make_db(tmp_path)
    trial = live_trial(database, blueprint_id, run_id)
    result = store.update_trial(
        database,
        trial["id"],
        {
            "observed": "week 1: 3 releases",
            "amendments": [
                {"field": "approver", "value": "Deputy", "reason": "r", "amended_by": "Ops lead"}
            ],
        },
    )
    assert result["amendments"][-1]["after_data"] is True
    assert result["amended_after_data"] == ["approver"]


def test_a_verdict_in_the_same_request_freezes_the_bar_it_amends(tmp_path):
    database, blueprint_id, _, run_id = make_db(tmp_path)
    trial = live_trial(database, blueprint_id, run_id)
    with pytest.raises(ApiProblem) as refused:
        store.update_trial(
            database,
            trial["id"],
            {
                "operator_verdict": "retain",
                "amendments": [
                    {"field": "threshold", "value": "Lower", "reason": "r", "amended_by": "Ops lead"}
                ],
            },
        )
    assert (refused.value.status, refused.value.code) == (409, "amendment_after_verdict")
    kept = store.list_trials(database, blueprint_id)["items"][0]
    assert kept["operator_verdict"] == "pending"
    assert kept["amendments"] == []
    # A verdict alongside an authority amendment is recorded and marked.
    done = store.update_trial(
        database,
        trial["id"],
        {
            "operator_verdict": "retain",
            "amendments": [
                {"field": "stopper", "value": "Deputy", "reason": "r", "amended_by": "Ops lead"}
            ],
        },
    )
    assert done["amended_after_data"] == ["stopper"]


# --- R5-10: the trial shows the standing of the run it compares against --------------


def test_a_trial_reports_the_verification_status_of_its_frozen_run(tmp_path, monkeypatch):
    monkeypatch.setattr(store.replay, "available", lambda: False)  # frozen unverified
    database, blueprint_id, _, run_id = make_db(tmp_path)
    trial = store.create_trial(database, blueprint_id, payload(run_id))
    assert trial["decision_run_status"] == "historical_unverified"
    assert trial["preregistered_on_unverified_run"] is True
    listed = store.list_trials(database, blueprint_id)["items"][0]
    assert listed["decision_run_status"] == "historical_unverified"
    # A rehearsal with no run names none.
    bare = store.create_trial(database, blueprint_id, {**payload(run_id), "decision_run_id": None})
    assert bare["decision_run_status"] is None
    assert bare["preregistered_on_unverified_run"] is False
    # The label follows the run: once the run is verified the trial says so.
    with database.write() as connection:
        connection.execute(
            "UPDATE decision_runs SET verification_status='verified' WHERE id=?", (run_id,)
        )
    again = next(
        item for item in store.list_trials(database, blueprint_id)["items"] if item["id"] == trial["id"]
    )
    assert again["decision_run_status"] == "verified"
    assert again["preregistered_on_unverified_run"] is False
