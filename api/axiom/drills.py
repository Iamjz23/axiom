"""Release drills (handbook M8.3).

A release must be rehearsed, not asserted: build a v3 notebook, restore it into
the current schema, back it up, restore the backup, and verify every row and the
integrity of the result. The same module is used by `scripts/restore_drill.py`
(the gate runs it) and by the tests, so the rehearsal cannot drift from the code.
"""

from __future__ import annotations

import json
import shutil
import sqlite3
from pathlib import Path

from .db import SCHEMA_VERSION, Database, apply_migration

MIGRATIONS = Path(__file__).resolve().parent / "migrations"
BASELINE = MIGRATIONS / "000_baseline.sql"


def _apply(connection: sqlite3.Connection, path: Path) -> None:
    connection.executescript(path.read_text(encoding="utf-8"))


def build_v3_database(path: str | Path) -> dict:
    """A v3 notebook from the v1 baseline plus migrations 002 and 003."""
    path = Path(path)
    path.parent.mkdir(parents=True, exist_ok=True)
    if path.exists():
        path.unlink()
    connection = sqlite3.connect(path)
    try:
        connection.execute("PRAGMA foreign_keys = ON")
        _apply(connection, BASELINE)
        # The runner owns the transaction and the user_version bump.
        for target, migration in ((2, "002_imports.sql"), (3, "003_decision_runs.sql")):
            apply_migration(
                connection, target, (MIGRATIONS / migration).read_text(encoding="utf-8")
            )
        graph = json.dumps({"schema_version": 1, "nodes": [], "edges": []})
        connection.execute(
            "INSERT INTO blueprints(id,title,mode) VALUES(?,?,?)",
            ("bp-drill", "Restore drill", "business"),
        )
        connection.execute(
            """INSERT INTO branches(id,blueprint_id,name,rev,graph_json)
               VALUES(?,?,?,?,?)""",
            ("br-drill", "bp-drill", "Baseline", 0, graph),
        )
        connection.commit()
        version = connection.execute("PRAGMA user_version").fetchone()[0]
        blueprints = connection.execute("SELECT COUNT(*) FROM blueprints").fetchone()[0]
    finally:
        connection.close()
    return {"path": str(path), "schema_before": version, "blueprints": blueprints}


def upgrade_and_verify(path: str | Path) -> dict:
    """Open a v3 notebook the current way and prove its data survived."""
    path = Path(path)
    database = Database(path)
    database.initialize()
    with database.connection() as connection:
        version = connection.execute("PRAGMA user_version").fetchone()[0]
        blueprint = connection.execute(
            "SELECT title FROM blueprints WHERE id='bp-drill'"
        ).fetchone()
        branch = connection.execute(
            "SELECT rev FROM branches WHERE id='br-drill'"
        ).fetchone()
        tables = {
            row[0]
            for row in connection.execute(
                "SELECT name FROM sqlite_master WHERE type='table'"
            ).fetchall()
        }
        integrity = connection.execute("PRAGMA integrity_check").fetchone()[0]
    return {
        "schema_after": version,
        "target_schema": SCHEMA_VERSION,
        "blueprint_title": blueprint["title"] if blueprint else None,
        "branch_rev": branch["rev"] if branch else None,
        "has_assessments": "assessments" in tables,
        "has_outcomes": "outcome_patterns" in tables,
        "integrity": integrity,
    }


def backup_and_restore(path: str | Path, backup: str | Path, restored: str | Path) -> dict:
    """A file backup, then a restore into a fresh path, verified row for row."""
    path, backup, restored = Path(path), Path(backup), Path(restored)
    backup.parent.mkdir(parents=True, exist_ok=True)
    # sqlite3's context manager commits but does not close; Windows keeps the
    # file locked until both handles are closed, so close them explicitly.
    source = sqlite3.connect(path)
    target = sqlite3.connect(backup)
    try:
        source.backup(target)
    finally:
        target.close()
        source.close()
    shutil.copyfile(backup, restored)
    connection = sqlite3.connect(restored)
    try:
        integrity = connection.execute("PRAGMA integrity_check").fetchone()[0]
        version = connection.execute("PRAGMA user_version").fetchone()[0]
        blueprints = connection.execute("SELECT COUNT(*) FROM blueprints").fetchone()[0]
        branches = connection.execute("SELECT COUNT(*) FROM branches").fetchone()[0]
    finally:
        connection.close()
    return {
        "backup": str(backup),
        "restored": str(restored),
        "schema": version,
        "blueprints": blueprints,
        "branches": branches,
        "integrity": integrity,
    }


def rollback_to_v3(pre_upgrade: str | Path, restored: str | Path) -> dict:
    """The release rollback: restore the notebook as it was before the upgrade."""
    pre_upgrade, restored = Path(pre_upgrade), Path(restored)
    shutil.copyfile(pre_upgrade, restored)
    connection = sqlite3.connect(restored)
    try:
        integrity = connection.execute("PRAGMA integrity_check").fetchone()[0]
        version = connection.execute("PRAGMA user_version").fetchone()[0]
        blueprints = connection.execute("SELECT COUNT(*) FROM blueprints").fetchone()[0]
    finally:
        connection.close()
    return {
        "restored": str(restored),
        "schema": version,
        "blueprints": blueprints,
        "integrity": integrity,
    }


def run_all(root: str | Path) -> dict:
    """The whole rehearsed sequence, with a pass/fail a release can cite."""
    root = Path(root)
    v3 = build_v3_database(root / "v3.db")
    # Keep the pre-upgrade file so rollback is rehearsed, not asserted.
    pre_upgrade = root / "pre-upgrade.db"
    shutil.copyfile(root / "v3.db", pre_upgrade)
    upgraded = upgrade_and_verify(root / "v3.db")
    restored = backup_and_restore(
        root / "v3.db", root / "backup.db", root / "restored.db"
    )
    rollback = rollback_to_v3(pre_upgrade, root / "rollback.db")
    checks = {
        "v3_schema": v3["schema_before"] == 3,
        "upgraded_schema": upgraded["schema_after"] == upgraded["target_schema"],
        "blueprint_survived": upgraded["blueprint_title"] == "Restore drill",
        "branch_survived": upgraded["branch_rev"] == 0,
        "new_tables_present": upgraded["has_assessments"] and upgraded["has_outcomes"],
        "integrity": upgraded["integrity"] == "ok" and restored["integrity"] == "ok",
        "restored_rows": restored["blueprints"] == 1 and restored["branches"] == 1,
        "rollback_schema_v3": (
            rollback["schema"] == 3
            and rollback["blueprints"] == 1
            and rollback["integrity"] == "ok"
        ),
    }
    return {
        "v3": v3,
        "upgraded": upgraded,
        "restored": restored,
        "rollback": rollback,
        "checks": checks,
        "passed": all(checks.values()),
    }
