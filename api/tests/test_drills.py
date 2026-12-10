"""M8.3: rehearse the release's restore path, not assert it.

The drill builds a populated v1 notebook and a populated v13 notebook, upgrades
both, records graph hashes, source versions/quotes, field observations and drill
attempts, forces a migration interruption on a disposable copy, refuses a
newer-than-supported file, restores a backup and rolls the pre-upgrade copy back.
"""

from __future__ import annotations

from pathlib import Path

from axiom import drills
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
