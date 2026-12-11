"""Release drills (handbook M8.3, section 8 "Deployment, revision and restore drill").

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
import os
import shutil
import sqlite3
import subprocess
import sys
import time
from pathlib import Path
from typing import Any, Callable

from . import RELEASE_VERSION
from .db import SCHEMA_VERSION, Database, apply_migration, migration_script

API_ROOT = Path(__file__).resolve().parents[1]
REPO_ROOT = Path(__file__).resolve().parents[2]
MIGRATIONS = Path(__file__).resolve().parent / "migrations"
RELEASE_FIXTURES = REPO_ROOT / "fixtures" / "release"
SCHEMA13_FIXTURE = RELEASE_FIXTURES / "schema13-ambiguous"
SHADOW_RECORD = RELEASE_FIXTURES / "shadow" / "recorded.json"
UI_RECORD = REPO_ROOT / "docs" / "v4" / "restore-drill-ui.json"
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
    cli_backup(path, backup)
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


# ---------------------------------------------------------------------------
# W8g: the six-step drill of handbook section 8, "Deployment, revision and
# restore drill". Step 2 is above (migrate a copy, interruption, newer file); the
# functions below are step 1's backup through the shipped command, step 3's shadow
# projection, steps 4-5's rollout record and critical-discrepancy plan, and step
# 6's UI close.
# ---------------------------------------------------------------------------

#: What a recorded historical difference may be called. Anything else, and any
#: difference nobody classified, is `unexplained` and fails the drill.
PERMITTED_CLASSES = ("policy_change", "repaired_defect")
UNEXPLAINED = "unexplained"

#: Outward channels, from `envelope.DESTINATIONS`, named when a verified label is
#: disabled. A drill that disables "verified" must say where that label travels.
OUTWARD_CHANNELS = ("markdown", "print", "clipboard")

JOURNEY_BLUEPRINT = "bp-legacy-renewal"
JOURNEY_BASELINE = "br-legacy-baseline"
JOURNEY_FORK = "br-drill-fork"
JOURNEY_SESSION = "drill-protocol-session"


def _sha256_file(path: str | Path) -> str:
    return hashlib.sha256(Path(path).read_bytes()).hexdigest()


def _text_sha(text: str | None) -> str | None:
    return hashlib.sha256(text.encode("utf-8")).hexdigest() if text is not None else None


def cli_backup(db_path: str | Path, destination: str | Path) -> Path:
    """Back a notebook up with the shipped command (`python -m axiom backup`).

    Handbook 8 step 1: "capture a SQLite-consistent backup through the existing
    local backup command". The command reads `AXIOM_DB` like the server does, so the
    drill points it at the file it wants copied and never calls `sqlite3.backup`
    itself.
    """
    db_path, destination = Path(db_path).resolve(), Path(destination).resolve()
    destination.parent.mkdir(parents=True, exist_ok=True)
    env = {
        **os.environ,
        "AXIOM_DB": str(db_path),
        "AXIOM_DATA_DIR": str(db_path.parent),
        "PYTHONPATH": str(API_ROOT),
    }
    result = subprocess.run(
        [sys.executable, "-m", "axiom", "backup", "--to", str(destination)],
        cwd=str(API_ROOT),
        env=env,
        capture_output=True,
        text=True,
        encoding="utf-8",
        timeout=60,
        check=False,
    )
    if result.returncode != 0:
        raise RuntimeError("the backup command failed: " + (result.stderr or result.stdout)[:300])
    return destination


def build_saved_project_v13(path: str | Path) -> Path:
    """The release fixture's saved schema-13 project, built the way CI builds it."""
    path = Path(path)
    path.parent.mkdir(parents=True, exist_ok=True)
    if path.exists():
        path.unlink()
    connection = sqlite3.connect(path)
    try:
        connection.execute("PRAGMA foreign_keys = ON")
        _apply_baseline(connection, BASELINE)
        for target in range(2, 14):
            apply_migration(connection, target, migration_script(target).read_text(encoding="utf-8"))
        connection.executescript((SCHEMA13_FIXTURE / "project.sql").read_text(encoding="utf-8"))
        connection.commit()
    finally:
        connection.close()
    return path


def record_before(path: str | Path) -> dict:
    """Step 1's record: versions, counts by table and the facts a restore must keep.

    Hashes only. The record names which source version and quote were present and
    their digests, never the text, so it can be published.
    """
    connection = sqlite3.connect(f"file:{Path(path).as_posix()}?mode=ro", uri=True)
    connection.row_factory = sqlite3.Row
    try:
        graph = connection.execute(
            "SELECT id, graph_json FROM branches ORDER BY id LIMIT 1"
        ).fetchone()
        source = connection.execute(
            "SELECT id, version, source_text FROM sources ORDER BY id LIMIT 1"
        ).fetchone()
        quote = None
        if source and source["source_text"]:
            quote = source["source_text"].strip().split(".")[0]
        observation = (
            connection.execute(
                "SELECT id, observation, verdict FROM field_logs ORDER BY id LIMIT 1"
            ).fetchone()
            if _has_table(connection, "field_logs")
            else None
        )
        schema = connection.execute("PRAGMA user_version").fetchone()[0]
        # Handbook step 1 asks for the trial observation and decision-run fingerprint
        # before migration. The saved schema-13 notebook holds neither (it predates the
        # trial and decision-run records), so the record says so with a typed status
        # instead of a bare null; the facts are recorded after migration by the journey
        # seed and compared after restore.
        # A table that exists but holds no row is a different fact from a table the
        # schema does not have yet: `no_row` against `not_present_in_schema`.
        absent_table = {"status": "not_present_in_schema", "schema": schema}
        no_row = {"status": "no_row", "schema": schema}
        trial = None
        if _has_table(connection, "trial_observations"):
            trial = connection.execute(
                "SELECT id, observed FROM trial_observations ORDER BY rowid LIMIT 1"
            ).fetchone()
        run = None
        if _has_table(connection, "decision_runs"):
            run = connection.execute(
                "SELECT id, input_fingerprint FROM decision_runs ORDER BY rowid LIMIT 1"
            ).fetchone()
        return {
            "app_version": RELEASE_VERSION,
            "supported_schema": SCHEMA_VERSION,
            "schema": schema,
            "rows": _row_counts(connection),
            "graph": {"branch": graph["id"], "sha256": _text_sha(graph["graph_json"])} if graph else None,
            "source": {
                "id": source["id"],
                "version": source["version"],
                "text_sha256": _text_sha(source["source_text"]),
                "quote_sha256": _text_sha(quote),
                "quote_present": bool(quote and quote in source["source_text"]),
            }
            if source
            else None,
            "field_observation": {
                "id": observation["id"],
                "sha256": _text_sha(observation["observation"]),
                "verdict": observation["verdict"],
            }
            if observation
            else None,
            "trial_observation": {"id": trial["id"], "sha256": _text_sha(trial["observed"])}
            if trial
            else (no_row if _has_table(connection, "trial_observations") else absent_table),
            "decision_run": {"id": run["id"], "input_fingerprint": run["input_fingerprint"]}
            if run
            else (no_row if _has_table(connection, "decision_runs") else absent_table),
        }
    finally:
        connection.close()


def _structure_of(connection: sqlite3.Connection) -> dict[str, list[str]]:
    tables = [
        row[0]
        for row in connection.execute(
            "SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'"
        ).fetchall()
    ]
    return {
        table: [row[1] for row in connection.execute(f"PRAGMA table_info({table})").fetchall()]
        for table in sorted(tables)
    }


def open_under_original_runtime(backup: str | Path, schema: int, scratch: str | Path) -> dict:
    """Open a backup with the runtime that wrote it, and do not change it.

    The original runtime is the ordered migration chain up to the backup's schema:
    the drill builds an empty notebook at exactly that schema and requires the
    backup to have the same tables and columns, the same `user_version`, a clean
    integrity check, and rows it can read through plain SQLite. The file's bytes are
    hashed before and after, so opening it cannot be what changed it.
    """
    backup, scratch = Path(backup), Path(scratch)
    before = _sha256_file(backup)
    scratch.parent.mkdir(parents=True, exist_ok=True)
    if scratch.exists():
        scratch.unlink()
    reference = sqlite3.connect(scratch)
    try:
        reference.executescript(BASELINE.read_text(encoding="utf-8"))
        for target in range(2, schema + 1):
            apply_migration(reference, target, migration_script(target).read_text(encoding="utf-8"))
        expected = _structure_of(reference)
    finally:
        reference.close()
    connection = sqlite3.connect(f"file:{backup.as_posix()}?mode=ro", uri=True)
    try:
        actual = _structure_of(connection)
        version = connection.execute("PRAGMA user_version").fetchone()[0]
        integrity = connection.execute("PRAGMA integrity_check").fetchone()[0]
        readable = all(
            connection.execute(f"SELECT COUNT(*) FROM {table}").fetchone()[0] >= 0
            for table in actual
        )
    finally:
        connection.close()
    return {
        "schema": version,
        "structure_matches_original_runtime": actual == expected,
        "integrity": integrity,
        "readable": readable,
        "unchanged_by_opening": _sha256_file(backup) == before,
    }


# ------------------------------------------------------------------ step 3: shadow


def _faster(graph: dict) -> dict:
    """The candidate side of a shadow pair: one process step takes half as long."""
    candidate = json.loads(json.dumps(graph))
    for node in candidate["nodes"]:
        data = node.get("data", {})
        if data.get("family") == "process" and isinstance(data.get("activeSeconds"), int):
            data["activeSeconds"] = max(1, data["activeSeconds"] // 2)
            break
    return candidate


def shadow_cases() -> list[dict]:
    """The historical fixtures the new projection is shadowed over.

    Each is a release fixture's graph as the earlier build stored it, paired with a
    one-step edit so the comparison has something to say. Two nodes sharing a title
    (`duplicate-title`) and the ambiguous legacy fee (`schema13-ambiguous`) are in
    the set on purpose.
    """
    cases: list[tuple[str, dict]] = []
    cases.append(
        ("schema13-ambiguous", json.loads((SCHEMA13_FIXTURE / "graph.v1.json").read_text(encoding="utf-8")))
    )
    duplicate = json.loads((RELEASE_FIXTURES / "duplicate-title" / "graph.json").read_text(encoding="utf-8"))
    cases.append(("duplicate-title", duplicate["graph"]))
    variants = json.loads((RELEASE_FIXTURES / "fee-variants" / "graphs.json").read_text(encoding="utf-8"))
    for variant in variants["variants"]:
        cases.append(("fee-" + variant["id"], variant["graph"]))
    cases.append(("restore-drill", GRAPH))
    return [
        {"id": name, "baseline": graph, "candidate": _faster(graph)} for name, graph in cases
    ]


def _key_digests(output: dict) -> dict[str, str]:
    from . import replay

    semantic = replay.semantic_output(output)
    return {key: replay.digest(value) for key, value in semantic.items()}


def record_shadow(path: str | Path = SHADOW_RECORD, evaluate: Callable[..., dict] | None = None) -> dict:
    """Write the historical record the shadow compares against.

    This is the one deliberate act of recording: a release decision, run by hand
    (`scripts/restore_drill.py --record-shadow`), never by the drill itself. The
    drill only reads it, and it checks the file's bytes did not change.
    """
    from . import replay

    evaluate = evaluate or replay.evaluate
    cases = []
    for case in shadow_cases():
        output = evaluate(
            baseline_graph=json.dumps(case["baseline"]),
            candidate_graph=json.dumps(case["candidate"]),
            baseline_name="Baseline",
            candidate_name="Fork",
        )
        cases.append(
            {
                "id": case["id"],
                "engine_version": replay.SERIAL_ENGINE,
                "output_digest": replay.digest(replay.semantic_output(output)),
                "key_digests": _key_digests(output),
            }
        )
    record = {
        "recorded_with": replay.RUNNER_VERSION,
        "note": "Digests of the semantic output each fixture pair produced when this record was written. A new difference is classified in `classifications`, never overwritten here.",
        "cases": cases,
        "classifications": [],
    }
    path = Path(path)
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(record, indent=2) + "\n", encoding="utf-8")
    return record


def _classification_for(classifications: list[dict], case: str, key: str, new_digest: str) -> dict | None:
    """A classification excuses one key of one case, and only the change it saw."""
    for item in classifications:
        if (
            item.get("case") == case
            and item.get("key") == key
            and item.get("class") in PERMITTED_CLASSES
            and item.get("accepts_new_digest") == new_digest
            and len(str(item.get("reason") or "").strip()) >= 20
            and str(item.get("reference") or "").strip()
        ):
            return item
    return None


def shadow_projection(
    recorded: dict | None = None,
    evaluate: Callable[..., dict] | None = None,
    cases: list[dict] | None = None,
) -> dict:
    """Handbook 8 step 3: shadow the new projection over the historical fixtures.

    1. Old-vs-old, exactly: the same stored inputs run twice through the runner must
       give the same bytes. A runner that cannot agree with itself cannot be used to
       judge a difference.
    2. New-vs-old: each semantic key of the new answer is compared with the digest
       recorded for the earlier build. A difference is `policy_change` or
       `repaired_defect` only when a classification names that case, key and the
       exact new digest, with a reason and a reference. Everything else is
       `unexplained`, and one unexplained difference fails the drill.

    Nothing here writes a verdict: the record is only read and the new answers are
    only compared.
    """
    from . import replay

    evaluate = evaluate or replay.evaluate
    if recorded is None:
        recorded = json.loads(SHADOW_RECORD.read_text(encoding="utf-8"))
    cases = cases if cases is not None else shadow_cases()
    classifications = recorded.get("classifications", [])
    by_id = {entry["id"]: entry for entry in recorded.get("cases", [])}
    results = []
    differences: list[dict] = []
    fallbacks = 0
    unresolved = 0
    for case in cases:
        entry = by_id.get(case["id"])
        arguments = dict(
            baseline_graph=json.dumps(case["baseline"]),
            candidate_graph=json.dumps(case["candidate"]),
            baseline_name="Baseline",
            candidate_name="Fork",
        )
        try:
            first = evaluate(**arguments)
            second = evaluate(**arguments)
        except replay.ReplayProblem:
            fallbacks += 1
            results.append({"case": case["id"], "status": "fallback", "old_vs_old_exact": False})
            continue
        exact = replay.canonical(first) == replay.canonical(second)
        if first.get("comparable") is not True:
            unresolved += 1
        new = _key_digests(first)
        case_differences = []
        if entry is None:
            case_differences.append(
                {
                    "case": case["id"],
                    "key": "*",
                    "class": UNEXPLAINED,
                    "reason": "no recorded historical answer for this fixture",
                }
            )
        else:
            for key in sorted(set(new) | set(entry["key_digests"])):
                if new.get(key) == entry["key_digests"].get(key):
                    continue
                matched = _classification_for(classifications, case["id"], key, new.get(key, ""))
                case_differences.append(
                    {
                        "case": case["id"],
                        "key": key,
                        "class": matched["class"] if matched else UNEXPLAINED,
                        "reason": matched["reason"] if matched else "no classification names this change",
                    }
                )
        differences.extend(case_differences)
        results.append(
            {
                "case": case["id"],
                "status": "compared",
                "old_vs_old_exact": exact,
                "differences": len(case_differences),
            }
        )
    unexplained = [item for item in differences if item["class"] == UNEXPLAINED]
    return {
        "recorded_with": recorded.get("recorded_with"),
        "runner": replay.RUNNER_VERSION,
        "cases": results,
        "old_vs_old_exact": bool(results) and all(item["old_vs_old_exact"] for item in results),
        "differences": differences,
        "classified": len(differences) - len(unexplained),
        "unexplained": len(unexplained),
        "fallbacks": fallbacks,
        "fallback_rate": fallbacks / len(cases) if cases else 1.0,
        "unresolved_scope": unresolved,
        "passed": bool(results)
        and fallbacks == 0
        and all(item["old_vs_old_exact"] for item in results)
        and len(unexplained) == 0,
    }


# ------------------------------------------------------------ steps 4-5: rollout


def critical_discrepancy_plan(case_id: str, key: str, cases: list[dict] | None = None) -> dict:
    """What a critical discrepancy switches off, and what it keeps.

    Handbook 8 step 5: "disable the affected verified label, graph format or
    outward channel. Retain drafts and the mismatching audit record locally. Revert
    to a compatible binary and database copy as a pair." The drill states, for the
    fixture that disagreed, which label, which graph format and which channels go
    dark, so the response is rehearsed with names rather than described.
    """
    from . import replay

    cases = cases if cases is not None else shadow_cases()
    case = next((item for item in cases if item["id"] == case_id), None)
    if case is None:
        raise KeyError(case_id)
    graph_format = f"graph schema {case['baseline'].get('schema_version')}"
    return {
        "case": case_id,
        "key": key,
        "disable": {
            "verified_label": f"verified by local replay ({replay.SERIAL_ENGINE}, {replay.RUNNER_VERSION})",
            "graph_format": graph_format,
            "outward_channels": list(OUTWARD_CHANNELS),
        },
        "retain_locally": ["drafts", "the mismatching audit record"],
        "revert_as_pair": {
            "binary": "the build that wrote the recovery copy",
            "database": "the unmodified pre-migration recovery copy",
            "never": "an older binary against the newer live file",
        },
    }


def old_binary_against_newer_file(db_path: str | Path, root: str | Path) -> dict:
    """An older binary meeting a newer file may not write to it, and may not touch it.

    A binary that supports schema N meets a file stamped N+1. The drill tries what a
    careless rollback would: open for write, and initialize. Both must be refused,
    and the file's bytes must be identical afterwards. That is why the rollback is a
    pair and not a binary swap.
    """
    root = Path(root)
    copy = root / "newer-pair.db"
    shutil.copyfile(db_path, copy)
    connection = sqlite3.connect(copy)
    try:
        connection.execute(f"PRAGMA user_version = {SCHEMA_VERSION + 1}")
        connection.commit()
    finally:
        connection.close()
    before = _sha256_file(copy)
    refused_write = refused_initialize = False
    try:
        with Database(copy).write():
            pass
    except RuntimeError:
        refused_write = True
    try:
        Database(copy).initialize()
    except RuntimeError:
        refused_initialize = True
    return {
        "refused_write": refused_write,
        "refused_initialize": refused_initialize,
        "file_unchanged": _sha256_file(copy) == before,
    }


def _no_private_text(payload: Any, forbidden: list[str]) -> bool:
    encoded = json.dumps(payload)
    return not any(text and text in encoded for text in forbidden)


# ------------------------------------------------------- the journey project


def seed_journey(path: str | Path) -> dict:
    """Add what the UI close needs to the upgraded saved project.

    A fork with an edited step, a frozen run replayed by the local runner, a trial
    with one observation, and a saved protocol session. All of it goes through the
    store, the same code the routes call.
    """
    from . import protocol, replay, store
    from .graph import GraphIn

    database = Database(path)
    baseline = store.get_branch(database, JOURNEY_BASELINE)
    fork = store.fork_branch(
        database, JOURNEY_BASELINE, child_id=JOURNEY_FORK, name="Drill fork", base_rev=baseline["rev"]
    )
    graph = fork["graph"]
    for node in graph["nodes"]:
        if node["data"].get("family") == "process":
            node["data"]["activeSeconds"] = 300
            break
    store.save_branch(database, JOURNEY_FORK, fork["rev"], GraphIn(**graph))
    candidate_rev = store.get_branch(database, JOURNEY_FORK)["rev"]
    # The client's typed manifest: one evidence_card entry per evidence card on either
    # board (the shape the web client sends). The same list goes to preview and freeze;
    # the server resolves it and stores its own record. An absent manifest is unverified.
    evidence_ids = sorted(
        {
            node["id"]
            for board in (baseline["graph"], graph)
            for node in board["nodes"]
            if node["data"].get("family") == "evidence"
        }
    )
    manifest = [{"kind": "evidence_card", "id": node_id} for node_id in evidence_ids]
    preview = store.preview_decision_run(
        database,
        JOURNEY_BLUEPRINT,
        baseline_branch_id=JOURNEY_BASELINE,
        baseline_rev=baseline["rev"],
        candidate_branch_id=JOURNEY_FORK,
        candidate_rev=candidate_rev,
        metric="weekly_contribution_delta",
        engine_version=replay.SERIAL_ENGINE,
        evidence_manifest=manifest,
    )
    replayed = replay.evaluate(
        baseline_graph=json.dumps(preview["baseline"]["graph"]),
        candidate_graph=json.dumps(preview["candidate"]["graph"]),
        baseline_name="Baseline",
        candidate_name="Drill fork",
    )
    run = store.create_decision_run(
        database,
        JOURNEY_BLUEPRINT,
        baseline_branch_id=JOURNEY_BASELINE,
        baseline_rev=baseline["rev"],
        candidate_branch_id=JOURNEY_FORK,
        candidate_rev=candidate_rev,
        metric="weekly_contribution_delta",
        engine_version=replay.SERIAL_ENGINE,
        output={
            **replayed,
            "baseline": {"name": "Baseline", "rev": baseline["rev"]},
            "candidate": {"name": "Drill fork", "rev": candidate_rev},
        },
        expected_input_fingerprint=preview["input_fingerprint"],
        contract=preview["contract"],
        evidence_manifest=manifest,
        case_set=preview["case_set"],
    )
    trial = store.create_trial(
        database,
        JOURNEY_BLUEPRINT,
        {
            "decision_run_id": run["id"],
            "basis": "operator_replay",
            "owner_role": "Renewals lead",
            "question": "Does the shorter step release more renewals this week?",
            "eligible": "Renewals arriving before the weekly cutoff",
            "excluded": "Cases escalated before observation began",
            "sample_rule": "Next consecutive eligible cases; keep every exclusion",
            "prediction": "Throughput rises while the fee stays unresolved",
            "rival": "The fee ambiguity hides a loss",
            "measures": ["renewals_released"],
            "stop_if": "Any unapproved release",
            "next_review": "2026-12-20",
        },
    )
    store.update_trial(
        database,
        trial["id"],
        {
            "observed": "Four of five renewals released; one held for the fee question.",
            "operator_verdict": "revise",
            "status": "failure",
            "recorded_by": "Renewals lead",
        },
    )
    protocol.save_session(
        database,
        JOURNEY_BLUEPRINT,
        {
            "session_id": JOURNEY_SESSION,
            "branch_id": JOURNEY_BASELINE,
            "case_key": f"{JOURNEY_BLUEPRINT}:{JOURNEY_BASELINE}",
            "answers": {"decision": "Hold the renewal fee until it is declared"},
            "marks": {},
            "notes": {},
            "outcome": "not yet observed",
        },
    )
    return {"run": run["id"], "trial": trial["id"], "candidate_rev": candidate_rev}


def journey_restore(root: str | Path) -> dict:
    """Steps 1-2 on the saved project, then the restore the UI closes on.

    Pre-migration backup through the shipped command, opened under its original
    runtime and kept unmodified; a copy migrated to the current schema and seeded;
    a second backup through the same command; a restore into a fresh path. After
    the backup, one more edit is made to the live copy so the restored file has a
    real data cutoff and a real lost edit to report.
    """
    from . import store
    from .graph import GraphIn

    root = Path(root)
    live = build_saved_project_v13(root / "journey-live.db")
    before = record_before(live)
    recovery = cli_backup(live, root / "journey-recovery.db")
    recovery_sha = _sha256_file(recovery)
    original = open_under_original_runtime(recovery, 13, root / "journey-original-runtime.db")
    after_backup_record = record_before(recovery)

    Database(live).initialize()
    migrated = record_before(live)
    seeded = seed_journey(live)
    seeded_record = record_before(live)

    backup = cli_backup(live, root / "journey-backup.db")
    cutoff = time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime())
    restored = root / "journey-restored.db"
    shutil.copyfile(backup, restored)

    # One edit after the cutoff: present in the live file, absent from the restore.
    live_database = Database(live)
    fork = store.get_branch(live_database, JOURNEY_FORK)
    store.save_branch(live_database, JOURNEY_FORK, fork["rev"], GraphIn(**fork["graph"]))
    live_fork_rev = store.get_branch(live_database, JOURNEY_FORK)["rev"]
    post_upgrade_work = root / "post-upgrade-work.db"
    shutil.copyfile(live, post_upgrade_work)

    restored_record = record_before(restored)
    check = sqlite3.connect(restored)
    try:
        integrity = check.execute("PRAGMA integrity_check").fetchone()[0]
    finally:
        check.close()
    restored_fork_rev = store.get_branch(Database(restored), JOURNEY_FORK)["rev"]
    return {
        "before": before,
        "recovery": {
            "path": str(recovery),
            "sha256": recovery_sha,
            "matches_the_record": after_backup_record["rows"] == before["rows"]
            and after_backup_record["graph"] == before["graph"]
            and after_backup_record["source"] == before["source"],
            "unmodified_after_drill": _sha256_file(recovery) == recovery_sha,
        },
        "original_runtime": original,
        "migrated": migrated,
        "seeded": {**seeded, "record": seeded_record},
        "backup": str(backup),
        "restored": str(restored),
        "restored_record": restored_record,
        "restored_integrity": integrity,
        "data_cutoff": cutoff,
        "post_cutoff_edits": {
            "branch": JOURNEY_FORK,
            "live_rev": live_fork_rev,
            "restored_rev": restored_fork_rev,
            "lost": live_fork_rev - restored_fork_rev,
            "reconciled": 0,
            "preserved_at": str(post_upgrade_work),
        },
        "journey": {
            "blueprint": JOURNEY_BLUEPRINT,
            "baseline": JOURNEY_BASELINE,
            "fork": JOURNEY_FORK,
            "run": seeded["run"],
            "protocol_session": JOURNEY_SESSION,
        },
    }


UI_INPUTS = (
    "tests/e2e/restore-drill.spec.ts",
    "scripts/restore_drill.py",
    # The whole server package: the journey drives store, routes, field, evidence, replay
    # and the schema, so any of them changing makes the record stale. (Includes drills.py,
    # db.py, schema.sql and the migrations.)
    "api/axiom",
    "api/pyproject.toml",
    "api/uv.lock",
    "pnpm-lock.yaml",
    "fixtures/release/schema13-ambiguous",
    "web/index.html",
    "web/package.json",
    "web/vite.config.ts",
    "web/vite.replay.config.ts",
    "web/src",
)


def ui_input_files(root: Path = REPO_ROOT) -> list[str]:
    """Repo-relative paths of everything that determines the UI close, sorted."""
    skip_dirs = {"__pycache__", "node_modules", "dist"}
    found: list[str] = []
    for entry in UI_INPUTS:
        base = root / entry
        if base.is_file():
            found.append(entry)
            continue
        for file in sorted(base.rglob("*")) if base.is_dir() else []:
            relative = file.relative_to(root)
            if not file.is_file() or skip_dirs & set(relative.parts):
                continue
            if file.name.endswith((".test.ts", ".test.tsx", ".pyc")):
                continue
            found.append(relative.as_posix())
    return sorted(found)


def ui_input_digest(root: Path = REPO_ROOT) -> str:
    """Digest over the code and fixture the browser journey exercises.

    The UI close is a recorded run of one tree. This is that tree: the spec, the drill
    and its CLI, the schema and migrations, the saved fixture, and the client source
    the page is built from (unit tests excluded: they do not change what the browser
    runs). Sorted path plus LF-normalised content, so a fresh checkout recomputes it.
    """
    digest = hashlib.sha256()
    for relative in ui_input_files(root):
        text = (root / relative).read_bytes().replace(b"\r\n", b"\n")
        digest.update(f"{relative}\0{hashlib.sha256(text).hexdigest()}\n".encode("utf-8"))
    return digest.hexdigest()


def ui_close_recorded(path: str | Path = UI_RECORD) -> dict:
    """Step 6: the drill is not closed until a browser has done the journey.

    The record is written by `tests/e2e/restore-drill.spec.ts` when it is run with
    `AXIOM_DRILL_RECORD=1`. This only reads it: every step true, an observed time, a
    data cutoff, the lost/reconciled counts, and a digest of the code the run
    exercised that equals the digest of the current tree (a stale record reopens
    step 6).
    """
    path = Path(path)
    if not path.exists():
        return {"recorded": False, "reason": "no UI record"}
    record = json.loads(path.read_text(encoding="utf-8"))
    current = ui_input_digest()
    recorded_digest = (record.get("code") or {}).get("input_digest_sha256")
    bound = recorded_digest == current
    required = (
        "open_project",
        "trace_original_case",
        "edit_fork",
        "reproduce_known_run",
        "withheld_export_stays_withheld",
        "reopen_protocol_session",
    )
    steps = record.get("steps", {})
    complete = all(steps.get(name) is True for name in required)
    edits = record.get("edits", {})
    return {
        "recorded": bool(
            bound
            and complete
            and isinstance(record.get("observed_ms"), (int, float))
            and record["observed_ms"] > 0
            and record.get("data_cutoff")
            and isinstance(edits.get("lost"), int)
            and isinstance(edits.get("reconciled"), int)
        ),
        "observed_ms": record.get("observed_ms"),
        "data_cutoff": record.get("data_cutoff"),
        "edits": edits,
        "browser": record.get("browser"),
        "recorded_at": record.get("recorded_at"),
        "bound_to_current_tree": bound,
        "recorded_commit": (record.get("code") or {}).get("commit"),
        "reason": None
        if bound
        else "the UI record was made on a different tree; re-run restore-drill.spec.ts with "
        "AXIOM_DRILL_RECORD=1",
    }


def release_drill(root: str | Path, ui_record: str | Path = UI_RECORD) -> dict:
    """The six steps of handbook 8 on the saved project, with a check for each claim."""
    from . import store

    root = Path(root)
    recorded_sha = _sha256_file(SHADOW_RECORD)
    journey = journey_restore(root)
    shadow = shadow_projection()
    recorded_unchanged = _sha256_file(SHADOW_RECORD) == recorded_sha

    # A recorded verdict is never rewritten: the frozen run is replayed and every
    # column of its row compared with itself before and after, except the evidence
    # history, which a recheck is allowed to append to (the output and the status
    # stay as recorded).
    before_rows = snapshot_of(journey["restored"])
    replayed = store.replay_decision_run(Database(journey["restored"]), journey["journey"]["run"])
    after_rows = snapshot_of(journey["restored"])

    def recorded(rows: dict) -> dict:
        return {
            rowid: {name: value for name, value in values.items() if name != "verification_json"}
            for rowid, values in rows["decision_runs"]["rows"].items()
        }

    verdict_rows_unchanged = recorded(before_rows) == recorded(after_rows)
    mismatches = shadow["unexplained"] + (0 if replayed.get("verification_status") == "verified" else 1)

    restored = journey["restored_record"]
    metrics = {
        "replay_mismatch_count": mismatches,
        "unresolved_scope": shadow["unresolved_scope"],
        "fallback_rate": shadow["fallback_rate"],
        "restore": {
            "schema": restored["schema"],
            "integrity": journey["restored_integrity"],
            "rows_match_backup": restored["rows"] == journey["seeded"]["record"]["rows"],
            "frozen_run_replay": replayed.get("verification_status"),
        },
    }
    plan = critical_discrepancy_plan("fee-new-known-zero", "rows")
    pair = old_binary_against_newer_file(journey["restored"], root)
    forbidden = [SOURCE_TEXT, QUOTE, FIELD_OBSERVATION]
    texts = sqlite3.connect(journey["restored"])
    try:
        forbidden += [row[0] for row in texts.execute("SELECT source_text FROM sources")]
    finally:
        texts.close()

    before, seeded = journey["before"], journey["seeded"]["record"]
    ui = ui_close_recorded(ui_record)
    checks = {
        "backup_by_shipped_command": journey["recovery"]["matches_the_record"],
        "backup_opens_under_original_runtime": journey["original_runtime"]["schema"] == 13
        and journey["original_runtime"]["structure_matches_original_runtime"]
        and journey["original_runtime"]["integrity"] == "ok"
        and journey["original_runtime"]["readable"]
        and journey["original_runtime"]["unchanged_by_opening"],
        "before_record_complete": before["schema"] == 13
        and before["app_version"] == RELEASE_VERSION
        and before["graph"] is not None
        and before["source"] is not None
        and before["source"]["quote_present"]
        and before["rows"]["blueprints"] == 1,
        "recovery_copy_unmodified": journey["recovery"]["unmodified_after_drill"],
        "migrated_to_current": journey["migrated"]["schema"] == SCHEMA_VERSION
        and journey["migrated"]["graph"] == before["graph"]
        and journey["migrated"]["source"] == before["source"],
        "restored_keeps_graph_source_run_and_trial": restored["graph"] == seeded["graph"]
        and restored["source"] == seeded["source"]
        and restored["decision_run"] == seeded["decision_run"]
        and "id" in (restored["decision_run"] or {})
        and restored["trial_observation"] == seeded["trial_observation"]
        and "id" in (restored["trial_observation"] or {}),
        "restored_integrity": journey["restored_integrity"] == "ok",
        "shadow_old_vs_old_exact": shadow["old_vs_old_exact"],
        "shadow_no_unexplained_difference": shadow["unexplained"] == 0 and shadow["passed"],
        "shadow_record_not_rewritten": recorded_unchanged,
        "recorded_verdict_not_rewritten": verdict_rows_unchanged
        and replayed.get("verification_status") == "verified",
        "rollout_metrics_recorded": metrics["replay_mismatch_count"] == 0
        and metrics["fallback_rate"] == 0
        and metrics["restore"]["rows_match_backup"]
        and _no_private_text(metrics, forbidden),
        "critical_discrepancy_names_what_is_disabled": bool(plan["disable"]["verified_label"])
        and bool(plan["disable"]["graph_format"])
        and plan["disable"]["outward_channels"] != []
        and "drafts" in plan["retain_locally"],
        "old_binary_refused_against_newer_file": pair["refused_write"]
        and pair["refused_initialize"]
        and pair["file_unchanged"],
        "post_cutoff_edit_reported_lost": journey["post_cutoff_edits"]["lost"] == 1
        and journey["post_cutoff_edits"]["reconciled"] == 0,
        "ui_journey_recorded": ui["recorded"],
    }
    return {
        "journey": journey,
        "shadow": shadow,
        "metrics": metrics,
        "critical_discrepancy_plan": plan,
        "pair_revert": pair,
        "ui": ui,
        "checks": checks,
        "passed": all(checks.values()),
    }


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
    release = release_drill(root / "release")
    checks = {**checks, **release["checks"]}
    return {
        "release": release,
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
