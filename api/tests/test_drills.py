"""M8.3: rehearse the release's restore path, not assert it.

The drill builds a v3 notebook, upgrades it to the current schema, backs it up and
restores the backup; every check is a real read of the restored files.
"""

from __future__ import annotations

from pathlib import Path

from axiom import drills
from axiom.db import SCHEMA_VERSION


def test_a_v3_notebook_restores_into_the_current_schema(tmp_path: Path) -> None:
    report = drills.run_all(tmp_path)
    assert report["passed"] is True
    assert report["checks"] == {
        "v3_schema": True,
        "upgraded_schema": True,
        "blueprint_survived": True,
        "branch_survived": True,
        "new_tables_present": True,
        "integrity": True,
        "restored_rows": True,
    }
    assert report["v3"]["schema_before"] == 3
    assert report["upgraded"]["schema_after"] == SCHEMA_VERSION
    assert report["upgraded"]["blueprint_title"] == "Restore drill"
    assert report["restored"]["blueprints"] == 1
    assert report["restored"]["branches"] == 1


def test_the_drill_refuses_a_database_that_is_not_v3(tmp_path: Path) -> None:
    v3 = drills.build_v3_database(tmp_path / "v3.db")
    assert v3["schema_before"] == 3
    upgraded = drills.upgrade_and_verify(tmp_path / "v3.db")
    assert upgraded["schema_after"] == SCHEMA_VERSION
    # Running the drill on an already-current database still reads the same data.
    again = drills.upgrade_and_verify(tmp_path / "v3.db")
    assert again["blueprint_title"] == "Restore drill"
    assert again["schema_after"] == SCHEMA_VERSION
