"""Release drills (handbook M8.3).

A release must be rehearsed, not asserted. The drill builds a populated v1
notebook and a populated v13 notebook, migrates copies of both to the current
schema, records the rows it expects to survive (graph hash, source version and
quote, field observation, drill attempt, decision-run fingerprint when present),
interrupts a migration on a disposable copy and proves atomic recovery, refuses a
newer-than-supported file, restores a backup row for row, and rolls the pre-upgrade
copy back. The same module is used by `scripts/restore_drill.py` (the gate runs
it) and the tests, so the rehearsal cannot drift from the code.
"""

from __future__ import annotations

import hashlib
import json
import shutil
import sqlite3
from pathlib import Path

from .db import SCHEMA_VERSION, Database, apply_migration

MIGRATIONS = Path(__file__).resolve().parent / "migrations"
BASELINE = MIGRATIONS / "000_baseline.sql"

GRAPH = {
    "schema_version": 1,
    "nodes": [
        {"id": "demand", "type": "card", "position": {"x": 0, "y": 0},
         "data": {"family": "demand", "title": "Restore demand", "requestedUnits": 6}},
        {"id": "step", "type": "card", "position": {"x": 300, "y": 0},
         "data": {"family": "process", "title": "Restore step", "activeSeconds": 600}},
        {"id": "score", "type": "card", "position": {"x": 600, "y": 0},
         "data": {"family": "economics", "title": "Restore result", "currency": "CAD"}},
    ],
    "edges": [
        {"id": "e1", "source": "demand", "target": "step", "relation": "flows_to",
         "sourceHandle": "volume_out", "targetHandle": "volume_in"},
        {"id": "e2", "source": "step", "target": "score", "relation": "flows_to",
         "sourceHandle": "volume_out", "targetHandle": "volume_in"},
    ],
}
SOURCE_TEXT = "A release needs an approval from the AP lead before it leaves."
QUOTE = "approval from the AP lead"
FIELD_OBSERVATION = "The AP lead approved the release after a second check."
DRILL_ANSWER = '["approval", "checked"]'


def _apply_baseline(connection: sqlite3.Connection, path: Path) -> None:
    connection.executescript(path.read_text(encoding="utf-8"))


def _populate(connection: sqlite3.Connection) -> None:
    """One of every v1 row the drill wants back after migration."""
    graph = json.dumps(GRAPH, separators=(",", ":"))
    digest = hashlib.sha256(SOURCE_TEXT.encode("utf-8")).hexdigest()
    connection.execute(
        "INSERT INTO blueprints(id,title,mode) VALUES(?,?,?)",
        ("bp-drill", "Restore drill", "business"),
    )
    connection.execute(
        """INSERT INTO branches(id,blueprint_id,name,rev,graph_json)
           VALUES(?,?,?,?,?)""",
        ("br-drill", "bp-drill", "Baseline", 0, graph),
    )
    connection.execute(
        """INSERT INTO sources(id,blueprint_id,source_key,version,title,author,
                               source_type,captured_at,as_of,url,source_text,sha256,
                               share_scope)
           VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)""",
        (
            "src-drill", "bp-drill", "policy", 1, "Release policy", "AP lead",
            "pasted", "2026-12-01T00:00:00.000Z", None, None, SOURCE_TEXT, digest,
            "shareable",
        ),
    )
    connection.execute(
        """INSERT INTO field_logs(id,blueprint_id,branch_id,branch_rev,node_id,
                                 input_key,source_id,observed_at,contact_role,question_id,
                                 source_type,sample_scope,observation,value_text,unit,
                                 numerator,denominator,verdict,share_scope)
           VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)""",
        (
            "log-drill", "bp-drill", "br-drill", 0, "step", "activeMinutes", "src-drill",
            "2026-12-02", "AP lead", "q-release", "operator_report", "the AP release queue",
            FIELD_OBSERVATION, "12", "minutes", None, None, "supported", "private",
        ),
    )
    connection.execute(
        """INSERT INTO drill_attempts(id,blueprint_id,branch_id,branch_rev,node_id,
                                     source_id,phase,family,variant_id,input_fingerprint,
                                     answers_json,score,assisted)
           VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)""",
        (
            "drill-drill", "bp-drill", "br-drill", 0, "step", "src-drill", "mechanism",
            "pool", "restore-1", "fingerprint-restore", DRILL_ANSWER, 2, 0,
        ),
    )


def build_v1_database(path: str | Path) -> dict:
    """A populated v1 notebook: the baseline schema alone."""
    path = Path(path)
    path.parent.mkdir(parents=True, exist_ok=True)
    if path.exists():
        path.unlink()
    connection = sqlite3.connect(path)
    try:
        connection.execute("PRAGMA foreign_keys = ON")
        _apply_baseline(connection, BASELINE)
        _populate(connection)
        connection.commit()
        version = connection.execute("PRAGMA user_version").fetchone()[0]
        rows = _row_counts(connection)
    finally:
        connection.close()
    return {"path": str(path), "schema_before": version, "rows": rows}


def build_v13_database(path: str | Path) -> dict:
    """A populated schema-13 notebook, the release that preceded the v4 tree."""
    path = Path(path)
    path.parent.mkdir(parents=True, exist_ok=True)
    if path.exists():
        path.unlink()
    connection = sqlite3.connect(path)
    try:
        connection.execute("PRAGMA foreign_keys = ON")
        _apply_baseline(connection, BASELINE)
        for target in range(2, 14):
            migration = sorted(MIGRATIONS.glob(f"{target:03d}_*.sql"))
            if len(migration) != 1:
                raise RuntimeError(f"expected one migration for schema {target}")
            apply_migration(connection, target, migration[0].read_text(encoding="utf-8"))
        _populate(connection)
        connection.commit()
        version = connection.execute("PRAGMA user_version").fetchone()[0]
        rows = _row_counts(connection)
    finally:
        connection.close()
    return {"path": str(path), "schema_before": version, "rows": rows}


def _row_counts(connection: sqlite3.Connection) -> dict[str, int]:
    tables = [
        row[0]
        for row in connection.execute(
            "SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'"
        ).fetchall()
    ]
    return {
        table: connection.execute(f"SELECT COUNT(*) FROM {table}").fetchone()[0]
        for table in sorted(tables)
    }


def _expectations(connection: sqlite3.Connection) -> dict:
    graph = connection.execute(
        "SELECT graph_json FROM branches WHERE id='br-drill'"
    ).fetchone()
    source = connection.execute(
        "SELECT source_text, sha256, version FROM sources WHERE id='src-drill'"
    ).fetchone()
    log = connection.execute(
        "SELECT observation, verdict FROM field_logs WHERE id='log-drill'"
    ).fetchone()
    drill = connection.execute(
        "SELECT score, answers_json FROM drill_attempts WHERE id='drill-drill'"
    ).fetchone()
    run = connection.execute(
        "SELECT input_fingerprint FROM decision_runs ORDER BY rowid LIMIT 1"
    ).fetchone() if _has_table(connection, "decision_runs") else None
    return {
        "graph_sha": hashlib.sha256(graph["graph_json"].encode("utf-8")).hexdigest() if graph else None,
        "source_sha": source["sha256"] if source else None,
        "source_version": source["version"] if source else None,
        "quote_present": bool(source and QUOTE in source["source_text"]),
        "field_observation": log["observation"] if log else None,
        "field_verdict": log["verdict"] if log else None,
        "drill_score": drill["score"] if drill else None,
        "drill_answers": drill["answers_json"] if drill else None,
        "run_fingerprint": run["input_fingerprint"] if run else None,
    }


def _has_table(connection: sqlite3.Connection, name: str) -> bool:
    return connection.execute(
        "SELECT 1 FROM sqlite_master WHERE type='table' AND name=?", (name,)
    ).fetchone() is not None


def snapshot_of(path: str | Path) -> dict:
    """Every row of every table, keyed by rowid, with the columns it had then.

    A migration may add columns or tables; it must not lose or rewrite a row that
    existed before. Comparing only counts cannot see a changed observation, and
    comparing only the newest schema cannot see a lost source or drill attempt.
    """
    connection = sqlite3.connect(path)
    connection.row_factory = sqlite3.Row
    snapshot: dict[str, dict] = {}
    try:
        tables = [
            row[0]
            for row in connection.execute(
                "SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'"
            ).fetchall()
        ]
        for table in sorted(tables):
            columns = [
                row[1] for row in connection.execute(f"PRAGMA table_info({table})").fetchall()
            ]
            rows = connection.execute(
                f"SELECT rowid AS __rowid, * FROM {table} ORDER BY rowid"
            ).fetchall()
            snapshot[table] = {
                "columns": columns,
                "rows": {
                    int(row["__rowid"]): {column: row[column] for column in columns}
                    for row in rows
                },
            }
    finally:
        connection.close()
    return snapshot


def snapshot_preserved(before: dict, after: dict) -> bool:
    """Every pre-upgrade row still exists with the same values on its old columns."""
    for table, content in before.items():
        if table not in after:
            return False
        later = after[table]
        for rowid, values in content["rows"].items():
            if rowid not in later["rows"]:
                return False
            for column, value in values.items():
                if column not in later["columns"]:
                    return False
                if later["rows"][rowid][column] != value:
                    return False
    return True


def expectations_of(path: str | Path) -> dict:
    """The rows a pre-upgrade copy must still have after migration."""
    connection = sqlite3.connect(path)
    connection.row_factory = sqlite3.Row
    try:
        return _expectations(connection)
    finally:
        connection.close()


def upgrade_and_verify(path: str | Path) -> dict:
    """Open a v1/v13 notebook the current way and prove its rows survived."""
    path = Path(path)
    database = Database(path)
    database.initialize()
    with database.connection() as connection:
        version = connection.execute("PRAGMA user_version").fetchone()[0]
        rows = _row_counts(connection)
        expected = _expectations(connection)
        integrity = connection.execute("PRAGMA integrity_check").fetchone()[0]
        blueprint = connection.execute(
            "SELECT title FROM blueprints WHERE id='bp-drill'"
        ).fetchone()
        branch = connection.execute(
            "SELECT rev FROM branches WHERE id='br-drill'"
        ).fetchone()
    return {
        "schema_after": version,
        "target_schema": SCHEMA_VERSION,
        "blueprint_title": blueprint["title"] if blueprint else None,
        "branch_rev": branch["rev"] if branch else None,
        "rows": rows,
        "expected": expected,
        "integrity": integrity,
    }


def backup_and_restore(path: str | Path, backup: str | Path, restored: str | Path) -> dict:
    """A file backup, then a restore into a fresh path, verified row for row."""
    path, backup, restored = Path(path), Path(backup), Path(restored)
    backup.parent.mkdir(parents=True, exist_ok=True)
    source = sqlite3.connect(path)
    target = sqlite3.connect(backup)
    try:
        source.backup(target)
    finally:
        target.close()
        source.close()
    shutil.copyfile(backup, restored)
    connection = sqlite3.connect(restored)
    connection.row_factory = sqlite3.Row
    try:
        integrity = connection.execute("PRAGMA integrity_check").fetchone()[0]
        version = connection.execute("PRAGMA user_version").fetchone()[0]
        rows = _row_counts(connection)
        expected = _expectations(connection)
    finally:
        connection.close()
    return {
        "backup": str(backup),
        "restored": str(restored),
        "schema": version,
        "rows": rows,
        "expected": expected,
        "integrity": integrity,
    }


def rollback_to_version(pre_upgrade: str | Path, restored: str | Path) -> dict:
    """The release rollback: restore the notebook as it was before the upgrade."""
    pre_upgrade, restored = Path(pre_upgrade), Path(restored)
    shutil.copyfile(pre_upgrade, restored)
    connection = sqlite3.connect(restored)
    try:
        integrity = connection.execute("PRAGMA integrity_check").fetchone()[0]
        version = connection.execute("PRAGMA user_version").fetchone()[0]
        rows = _row_counts(connection)
    finally:
        connection.close()
    return {"restored": str(restored), "schema": version, "rows": rows, "integrity": integrity}


def interrupted_migration_is_atomic(v13_path: str | Path, root: str | Path) -> dict:
    """Force a failure between operations on a disposable copy, then reopen it."""
    root = Path(root)
    copy = root / "interrupted.db"
    shutil.copyfile(v13_path, copy)
    connection = sqlite3.connect(copy)
    try:
        before = connection.execute("PRAGMA user_version").fetchone()[0]
        failing = "CREATE TABLE drill_half(x INTEGER); INSERT INTO no_such_table VALUES (1);"
        try:
            apply_migration(connection, 14, failing)
            raised = False
        except Exception:
            raised = True
        after = connection.execute("PRAGMA user_version").fetchone()[0]
        half = _has_table(connection, "drill_half")
        integrity = connection.execute("PRAGMA integrity_check").fetchone()[0]
    finally:
        connection.close()
    reopened = Database(copy)
    reopened.initialize()
    check = sqlite3.connect(copy)
    try:
        reopened_schema = check.execute("PRAGMA user_version").fetchone()[0]
    finally:
        check.close()
    return {
        "raised": raised,
        "version_before": before,
        "version_after": after,
        "partial_table": half,
        "integrity": integrity,
        "reopened_schema": reopened_schema,
    }


def newer_than_supported_is_refused(current_path: str | Path, root: str | Path) -> dict:
    """A file from a newer build is refused without being modified."""
    root = Path(root)
    copy = root / "newer.db"
    shutil.copyfile(current_path, copy)
    connection = sqlite3.connect(copy)
    try:
        connection.execute(f"PRAGMA user_version = {SCHEMA_VERSION + 1}")
        connection.commit()
    finally:
        connection.close()
    refused = False
    message = ""
    try:
        Database(copy).initialize()
    except RuntimeError as problem:
        refused = True
        message = str(problem)
    connection = sqlite3.connect(copy)
    try:
        after = connection.execute("PRAGMA user_version").fetchone()[0]
    finally:
        connection.close()
    return {"refused": refused, "message": message, "version_after": after}


def run_all(root: str | Path) -> dict:
    """The whole rehearsed sequence, with a pass/fail a release can cite."""
    root = Path(root)
    v1 = build_v1_database(root / "v1.db")
    v13 = build_v13_database(root / "v13.db")
    v1_pre = root / "v1-pre-upgrade.db"
    v13_pre = root / "v13-pre-upgrade.db"
    shutil.copyfile(root / "v1.db", v1_pre)
    shutil.copyfile(root / "v13.db", v13_pre)

    pre_v1 = expectations_of(v1_pre)
    pre_v13 = expectations_of(v13_pre)
    pre_rows_v1 = snapshot_of(v1_pre)
    pre_rows_v13 = snapshot_of(v13_pre)
    upgraded_v1 = upgrade_and_verify(root / "v1.db")
    upgraded_v13 = upgrade_and_verify(root / "v13.db")
    post_rows_v1 = snapshot_of(root / "v1.db")
    post_rows_v13 = snapshot_of(root / "v13.db")
    restored = backup_and_restore(root / "v13.db", root / "backup.db", root / "restored.db")
    restored_rows = snapshot_of(root / "restored.db")
    rollback = rollback_to_version(v13_pre, root / "rollback.db")
    interrupted = interrupted_migration_is_atomic(v13_pre, root)
    newer = newer_than_supported_is_refused(root / "v13.db", root)

    expected = upgraded_v13["expected"]
    checks = {
        "v1_schema": v1["schema_before"] == 1,
        "v13_schema": v13["schema_before"] == 13,
        "upgraded_schema": upgraded_v1["schema_after"] == SCHEMA_VERSION
        and upgraded_v13["schema_after"] == SCHEMA_VERSION,
        "blueprint_survived": upgraded_v1["blueprint_title"] == "Restore drill"
        and upgraded_v13["blueprint_title"] == "Restore drill",
        "branch_survived": upgraded_v13["branch_rev"] == 0,
        "pre_upgrade_rows_survived": snapshot_preserved(pre_rows_v1, post_rows_v1)
        and snapshot_preserved(pre_rows_v13, post_rows_v13)
        and snapshot_preserved(pre_rows_v13, restored_rows)
        and pre_v1["graph_sha"] == upgraded_v1["expected"]["graph_sha"]
        and pre_v13["source_sha"] == upgraded_v13["expected"]["source_sha"],
        "graph_hash_survived": expected["graph_sha"] is not None
        and restored["expected"]["graph_sha"] == expected["graph_sha"],
        "source_version_survived": expected["source_sha"] is not None
        and restored["expected"]["source_sha"] == expected["source_sha"]
        and restored["expected"]["source_version"] == 1,
        "quote_survived": expected["quote_present"] is True
        and restored["expected"]["quote_present"] is True
        and restored["expected"]["source_sha"] == expected["source_sha"],
        "field_observation_survived": restored["expected"]["field_observation"]
        == FIELD_OBSERVATION
        and restored["expected"]["field_verdict"] == "supported",
        "drill_attempt_survived": restored["expected"]["drill_score"] == 2
        and restored["expected"]["drill_answers"] == DRILL_ANSWER,
        "counts_survived": restored["rows"] == upgraded_v13["rows"],
        "integrity": upgraded_v1["integrity"] == "ok"
        and upgraded_v13["integrity"] == "ok"
        and restored["integrity"] == "ok",
        "interruption_atomic": interrupted["raised"]
        and interrupted["version_after"] == interrupted["version_before"] == 13
        and interrupted["partial_table"] is False
        and interrupted["integrity"] == "ok"
        and interrupted["reopened_schema"] == SCHEMA_VERSION,
        "newer_refused": newer["refused"] and newer["version_after"] == SCHEMA_VERSION + 1,
        "rollback_schema_v13": rollback["schema"] == 13
        and rollback["rows"]["blueprints"] == 1
        and rollback["integrity"] == "ok",
    }
    return {
        "v1": v1,
        "v13": v13,
        "upgraded_v1": upgraded_v1,
        "upgraded": upgraded_v13,
        "restored": restored,
        "rollback": rollback,
        "interrupted": interrupted,
        "newer": newer,
        "checks": checks,
        "passed": all(checks.values()),
    }
