"""M8.3: rehearse the release's restore path, not assert it.

The drill builds a populated v1 notebook and a populated v13 notebook, upgrades
both, records graph hashes, source versions/quotes, field observations and drill
attempts, forces a migration interruption on a disposable copy, refuses a
newer-than-supported file, restores a backup and rolls the pre-upgrade copy back.
"""

from __future__ import annotations

import json
import shutil
import sqlite3
from pathlib import Path

import pytest

from axiom import drills, replay
from axiom.db import SCHEMA_VERSION


def test_a_populated_v1_and_v13_notebook_restore_into_the_current_schema(tmp_path: Path) -> None:
    report = drills.run_all(tmp_path)
    assert report["passed"] is True, report["checks"]
    assert report["checks"] == {
        "v1_schema": True,
        "v13_schema": True,
        "upgraded_schema": True,
        "blueprint_survived": True,
        "branch_survived": True,
        "pre_upgrade_rows_survived": True,
        "graph_hash_survived": True,
        "source_version_survived": True,
        "quote_survived": True,
        "field_observation_survived": True,
        "drill_attempt_survived": True,
        "counts_survived": True,
        "integrity": True,
        "interruption_atomic": True,
        "newer_refused": True,
        "rollback_schema_v13": True,
        "backup_by_shipped_command": True,
        "backup_opens_under_original_runtime": True,
        "before_record_complete": True,
        "recovery_copy_unmodified": True,
        "migrated_to_current": True,
        "restored_keeps_graph_source_run_and_trial": True,
        "restored_integrity": True,
        "shadow_old_vs_old_exact": True,
        "shadow_no_unexplained_difference": True,
        "shadow_record_not_rewritten": True,
        "recorded_verdict_not_rewritten": True,
        "rollout_metrics_recorded": True,
        "critical_discrepancy_names_what_is_disabled": True,
        "old_binary_refused_against_newer_file": True,
        "post_cutoff_edit_reported_lost": True,
        "ui_journey_recorded": True,
    }
    assert report["v1"]["schema_before"] == 1
    assert report["v13"]["schema_before"] == 13
    assert report["upgraded"]["schema_after"] == SCHEMA_VERSION
    assert report["upgraded"]["expected"]["quote_present"] is True
    assert report["upgraded"]["expected"]["drill_score"] == 2
    assert report["restored"]["rows"] == report["upgraded"]["rows"]
    # The rollback restores the file as it was before the upgrade.
    assert report["rollback"]["schema"] == 13
    assert report["rollback"]["rows"]["blueprints"] == 1
    assert report["rollback"]["integrity"] == "ok"


def test_a_second_open_keeps_the_upgraded_data(tmp_path: Path) -> None:
    v13 = drills.build_v13_database(tmp_path / "v13.db")
    assert v13["schema_before"] == 13
    upgraded = drills.upgrade_and_verify(tmp_path / "v13.db")
    assert upgraded["schema_after"] == SCHEMA_VERSION
    assert upgraded["expected"]["graph_sha"]
    again = drills.upgrade_and_verify(tmp_path / "v13.db")
    assert again["blueprint_title"] == "Restore drill"
    assert again["schema_after"] == SCHEMA_VERSION
    assert again["rows"] == upgraded["rows"]
    assert again["expected"] == upgraded["expected"]


def test_the_interruption_leaves_no_partial_migration(tmp_path: Path) -> None:
    drills.build_v13_database(tmp_path / "v13.db")
    result = drills.interrupted_migration_is_atomic(tmp_path / "v13.db", tmp_path)
    assert result["raised"] is True
    assert result["version_before"] == 13
    assert result["version_after"] == 13
    assert result["partial_table"] is False
    assert result["integrity"] == "ok"
    assert result["reopened_schema"] == SCHEMA_VERSION


def test_a_newer_file_is_refused_without_being_modified(tmp_path: Path) -> None:
    drills.build_v13_database(tmp_path / "v13.db")
    drills.upgrade_and_verify(tmp_path / "v13.db")
    result = drills.newer_than_supported_is_refused(tmp_path / "v13.db", tmp_path)
    assert result["refused"] is True
    assert "newer build" in result["message"]
    assert result["version_after"] == SCHEMA_VERSION + 1

def test_a_blanked_restored_copy_fails_the_restore_checks(tmp_path: Path, monkeypatch) -> None:
    """The restored-side checks must read the restored copy, not the upgraded one."""
    real = drills.backup_and_restore

    def blanked(path, backup, restored):
        report = real(path, backup, restored)
        report["expected"] = {
            **report["expected"],
            "quote_present": False,
            "field_observation": None,
            "field_verdict": None,
            "drill_score": None,
            "drill_answers": None,
        }
        return report

    monkeypatch.setattr(drills, "backup_and_restore", blanked)
    report = drills.run_all(tmp_path)
    assert report["passed"] is False
    assert report["checks"]["quote_survived"] is False
    assert report["checks"]["field_observation_survived"] is False
    assert report["checks"]["drill_attempt_survived"] is False

def test_a_rewritten_pre_upgrade_row_fails_the_snapshot_check(tmp_path: Path) -> None:
    """A migration that loses or rewrites a row must fail, not just a lost count."""
    import sqlite3

    v13 = tmp_path / "v13.db"
    drills.build_v13_database(v13)
    before = drills.snapshot_of(v13)
    connection = sqlite3.connect(v13)
    try:
        connection.execute(
            "UPDATE field_logs SET observation='LOST' WHERE id='log-drill'"
        )
        connection.commit()
    finally:
        connection.close()
    after = drills.snapshot_of(v13)
    assert drills.snapshot_preserved(before, after) is False


# ----------------------------------------------------------------- W8g: the six steps


def _perturbed(real, key="rows"):
    """A runner that answers one key differently from what was recorded."""

    def evaluate(**arguments):
        output = dict(real(**arguments))
        output[key] = ["a different answer"]
        return output

    return evaluate


@pytest.fixture(scope="module")
def recorded() -> dict:
    return json.loads(drills.SHADOW_RECORD.read_text(encoding="utf-8"))


def test_the_shadow_matches_the_historical_record_exactly(recorded) -> None:
    """Expected: every fixture pair agrees with itself byte for byte (old-vs-old) and
    with the recorded digests (new-vs-old), so there is nothing to classify."""
    shadow = drills.shadow_projection(recorded)
    assert shadow["old_vs_old_exact"] is True
    assert shadow["differences"] == []
    assert shadow["unexplained"] == 0
    assert shadow["fallback_rate"] == 0
    assert shadow["passed"] is True
    assert {item["case"] for item in shadow["cases"]} >= {
        "schema13-ambiguous",
        "duplicate-title",
        "fee-new-unknown",
        "fee-new-excluded",
        "fee-new-known-zero",
    }
    # The ambiguous legacy fee is still unresolved scope, not a computed answer.
    assert shadow["unresolved_scope"] >= 1


def test_an_unexplained_shadow_difference_fails_the_drill(recorded) -> None:
    """Expected: a changed answer nobody classified is `unexplained` and fails."""
    shadow = drills.shadow_projection(recorded, evaluate=_perturbed(replay.evaluate))
    assert shadow["unexplained"] >= 1
    assert {item["class"] for item in shadow["differences"]} == {"unexplained"}
    assert shadow["passed"] is False


def test_a_classified_difference_passes_only_for_the_change_it_names(recorded) -> None:
    """Expected: a policy change is permitted when it names the case, the key and the
    digest of the new answer, with a reason and a reference; any other change to that
    key is still unexplained."""
    evaluate = _perturbed(replay.evaluate)
    cases = [case for case in drills.shadow_cases() if case["id"] == "duplicate-title"]
    output = evaluate(
        baseline_graph=json.dumps(cases[0]["baseline"]),
        candidate_graph=json.dumps(cases[0]["candidate"]),
    )
    digest = replay.digest(output["rows"])
    explained = {
        **recorded,
        "classifications": [
            {
                "case": "duplicate-title",
                "key": "rows",
                "class": "policy_change",
                "accepts_new_digest": digest,
                "reason": "Rows are reordered by the reviewed presentation policy.",
                "reference": "docs/v4/example-policy-note.md",
            }
        ],
    }
    keyed = drills.shadow_projection(explained, evaluate=evaluate, cases=cases)
    assert keyed["differences"][0]["class"] == "policy_change"
    assert keyed["unexplained"] == 0 and keyed["classified"] == 1
    assert keyed["passed"] is True

    # The same classification does not excuse a different answer, a missing reason,
    # an unknown class or a missing reference.
    for broken in (
        {"accepts_new_digest": "0" * 64},
        {"reason": "short"},
        {"class": "whatever"},
        {"reference": ""},
    ):
        weakened = {
            **recorded,
            "classifications": [{**explained["classifications"][0], **broken}],
        }
        result = drills.shadow_projection(weakened, evaluate=evaluate, cases=cases)
        assert result["unexplained"] == 1, broken
        assert result["passed"] is False


def test_a_missing_historical_record_is_unexplained_not_assumed_equal(recorded) -> None:
    without = {**recorded, "cases": [item for item in recorded["cases"] if item["id"] != "restore-drill"]}
    shadow = drills.shadow_projection(without)
    assert [item["case"] for item in shadow["differences"]] == ["restore-drill"]
    assert shadow["passed"] is False


def test_a_runner_that_cannot_agree_with_itself_fails_old_vs_old(recorded) -> None:
    counter = {"calls": 0}

    def unstable(**arguments):
        counter["calls"] += 1
        output = dict(replay.evaluate(**arguments))
        output["requested_units"] = counter["calls"]
        return output

    shadow = drills.shadow_projection(recorded, evaluate=unstable)
    assert shadow["old_vs_old_exact"] is False
    assert shadow["passed"] is False


def test_an_unavailable_runner_is_a_fallback_and_never_a_pass(recorded) -> None:
    def unavailable(**arguments):
        raise replay.ReplayUnavailable("no runner")

    shadow = drills.shadow_projection(recorded, evaluate=unavailable)
    assert shadow["fallback_rate"] == 1.0
    assert shadow["passed"] is False


def test_the_drill_reads_the_historical_record_and_never_writes_it(tmp_path: Path) -> None:
    before = drills._sha256_file(drills.SHADOW_RECORD)
    report = drills.release_drill(tmp_path)
    assert report["checks"]["shadow_record_not_rewritten"] is True
    assert drills._sha256_file(drills.SHADOW_RECORD) == before


def test_the_backup_goes_through_the_shipped_command_and_opens_under_its_original_runtime(
    tmp_path: Path, monkeypatch
) -> None:
    calls: list[list[str]] = []
    real = drills.subprocess.run

    def spy(command, *args, **kwargs):
        calls.append(list(command))
        return real(command, *args, **kwargs)

    monkeypatch.setattr(drills.subprocess, "run", spy)
    live = drills.build_saved_project_v13(tmp_path / "live.db")
    backup = drills.cli_backup(live, tmp_path / "backup.db")
    assert calls and calls[0][1:4] == ["-m", "axiom", "backup"]
    opened = drills.open_under_original_runtime(backup, 13, tmp_path / "ref.db")
    assert opened == {
        "schema": 13,
        "structure_matches_original_runtime": True,
        "integrity": "ok",
        "readable": True,
        "unchanged_by_opening": True,
    }
    # A backup missing a column its runtime wrote is not that runtime's file.
    connection = sqlite3.connect(backup)
    try:
        connection.execute("ALTER TABLE sources DROP COLUMN share_scope")
        connection.commit()
    finally:
        connection.close()
    assert (
        drills.open_under_original_runtime(backup, 13, tmp_path / "ref2.db")[
            "structure_matches_original_runtime"
        ]
        is False
    )


def test_the_record_before_migration_holds_hashes_and_no_source_text(tmp_path: Path) -> None:
    live = drills.build_saved_project_v13(tmp_path / "live.db")
    record = drills.record_before(live)
    assert record["schema"] == 13
    assert record["supported_schema"] == SCHEMA_VERSION
    assert record["app_version"]
    assert record["rows"]["blueprints"] == 1
    assert record["source"]["version"] >= 1 and record["source"]["quote_present"] is True
    assert record["graph"]["sha256"]
    assert "renewal rate table" not in json.dumps(record)
    # The saved notebook has the trial and decision-run tables but no row in them: the
    # record says so, not a bare null.
    empty = {"status": "no_row", "schema": 13}
    assert record["trial_observation"] == empty
    assert record["decision_run"] == empty
    # A notebook whose schema has no such tables says that instead (R2 spec-3).
    bare = tmp_path / "bare.db"
    shutil.copy(live, bare)
    connection = sqlite3.connect(bare)
    connection.execute("DROP TABLE trial_observations")
    connection.execute("DROP TABLE decision_runs")
    connection.commit()
    connection.close()
    absent = {"status": "not_present_in_schema", "schema": 13}
    bare_record = drills.record_before(bare)
    assert bare_record["trial_observation"] == absent
    assert bare_record["decision_run"] == absent


def test_an_empty_table_is_no_row_not_absent_from_the_schema(tmp_path: Path) -> None:
    """R2 spec-3: a current-schema notebook has the tables; with no row they say `no_row`."""
    from axiom.db import Database

    database = Database(tmp_path / "current.db")
    database.initialize()
    record = drills.record_before(database.path)
    assert record["trial_observation"] == {"status": "no_row", "schema": SCHEMA_VERSION}
    assert record["decision_run"] == {"status": "no_row", "schema": SCHEMA_VERSION}


def test_the_ui_record_digest_covers_the_server_and_the_lockfiles() -> None:
    """R2 bug-5: a stale server file or lockfile must reopen step 6."""
    files = set(drills.ui_input_files())
    for needed in (
        "api/axiom/store.py", "api/axiom/routes.py", "api/axiom/field.py", "api/axiom/evidence.py",
        "api/axiom/replay.py", "api/axiom/schema.sql", "pnpm-lock.yaml", "api/uv.lock",
    ):
        assert needed in files, needed


def test_a_critical_discrepancy_names_the_label_the_format_and_the_channels() -> None:
    plan = drills.critical_discrepancy_plan("duplicate-title", "rows")
    assert "serial-week/1" in plan["disable"]["verified_label"]
    assert plan["disable"]["graph_format"] == "graph schema 1"
    assert set(plan["disable"]["outward_channels"]) == {"markdown", "print", "clipboard"}
    assert plan["retain_locally"] == ["drafts", "the mismatching audit record"]
    assert "older binary against the newer live file" in plan["revert_as_pair"]["never"]
    with pytest.raises(KeyError):
        drills.critical_discrepancy_plan("no-such-fixture", "rows")


def test_an_older_binary_may_not_write_to_or_touch_a_newer_file(tmp_path: Path) -> None:
    live = drills.build_saved_project_v13(tmp_path / "live.db")
    Database = drills.Database
    Database(live).initialize()
    result = drills.old_binary_against_newer_file(live, tmp_path)
    assert result == {"refused_write": True, "refused_initialize": True, "file_unchanged": True}


def test_the_drill_reports_a_lost_post_cutoff_edit_and_keeps_the_recovery_copy(tmp_path: Path) -> None:
    journey = drills.journey_restore(tmp_path)
    assert journey["post_cutoff_edits"]["lost"] == 1
    assert journey["post_cutoff_edits"]["reconciled"] == 0
    assert journey["recovery"]["unmodified_after_drill"] is True
    assert journey["recovery"]["matches_the_record"] is True
    assert journey["restored_integrity"] == "ok"
    preserved = Path(journey["post_cutoff_edits"]["preserved_at"])
    assert preserved.exists()
    # The restored file does not carry the lost edit; the preserved copy does.
    assert drills.record_before(journey["restored"])["rows"] == journey["seeded"]["record"]["rows"]


def test_the_drill_is_not_closed_without_a_complete_ui_record(tmp_path: Path) -> None:
    assert drills.ui_close_recorded(tmp_path / "missing.json")["recorded"] is False
    complete = json.loads(drills.UI_RECORD.read_text(encoding="utf-8"))
    assert drills.ui_close_recorded(drills.UI_RECORD)["recorded"] is True
    for broken in (
        {**complete, "steps": {**complete["steps"], "reopen_protocol_session": False}},
        {**complete, "observed_ms": 0},
        {**complete, "data_cutoff": ""},
        {**complete, "edits": {"lost": 1}},
        # Bound to the tree it exercised: another digest, or none, reopens step 6.
        {**complete, "code": {**complete.get("code", {}), "input_digest_sha256": "0" * 64}},
        {key: value for key, value in complete.items() if key != "code"},
    ):
        path = tmp_path / "record.json"
        path.write_text(json.dumps(broken), encoding="utf-8")
        assert drills.ui_close_recorded(path)["recorded"] is False


def test_the_rollout_metrics_hold_no_source_text(tmp_path: Path) -> None:
    report = drills.release_drill(tmp_path)
    metrics = report["metrics"]
    assert set(metrics) == {"replay_mismatch_count", "unresolved_scope", "fallback_rate", "restore"}
    assert metrics["replay_mismatch_count"] == 0
    encoded = json.dumps(metrics)
    assert drills.SOURCE_TEXT not in encoded and "rate table" not in encoded


def test_the_ui_digest_names_the_files_the_browser_close_depends_on() -> None:
    files = drills.ui_input_files()
    for needed in (
        "tests/e2e/restore-drill.spec.ts",
        "api/axiom/drills.py",
        "api/axiom/db.py",
    ):
        assert needed in files
    assert any(name.startswith("web/src/") for name in files)
    assert not any(name.endswith(".test.tsx") or name.endswith(".test.ts") for name in files)
    assert len(drills.ui_input_digest()) == 64
