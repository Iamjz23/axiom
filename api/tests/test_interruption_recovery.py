"""W7c / D-75: interrupted work recovers atomically (handbook ch.8 test ladder).

Two interruptions, both real processes that die rather than mocks:

* an import that stops inside its write transaction (every row, the source and the
  stage link are written in one transaction), and
* a migration chain that stops between two ordered scripts, and a migration that
  fails inside its own transaction on a *populated* schema-13 project.

Each test states the expected state before it runs. A recovery that leaves a
half-import or a half-migrated project behind is the failure these exist for.
"""

from __future__ import annotations

import json
import shutil
import sqlite3
import subprocess
import sys
from pathlib import Path

import pytest

import release_fixture_support as support
from axiom import db as dbmod
from axiom import envelope
from axiom.db import Database, MIGRATIONS_DIR, SCHEMA_VERSION
from axiom.graph import GraphIn
from axiom.imports import batches
from axiom.imports.mapping import Mapping

ROOT = support.ROOT
API = ROOT / "api"
IMPORT = support.IMPORT_INTERRUPTION
EXPECTED = support.expected("import-interruption/expected.json")
TABLES = ("imports", "sources", "case_events", "event_objects")


def mapping() -> Mapping:
    return Mapping(**EXPECTED["mapping"])


def run_child(script: str) -> subprocess.CompletedProcess:
    """Run a child interpreter against this checkout; exit 9 is the forced crash."""
    return subprocess.run(
        [sys.executable, "-c", script],
        cwd=str(ROOT),
        capture_output=True,
        text=True,
        timeout=120,
        env={
            "PYTHONPATH": str(API),
            "PATH": str(Path(sys.executable).parent),
            "SYSTEMROOT": __import__("os").environ.get("SYSTEMROOT", ""),
        },
    )


def counts(path: Path) -> dict[str, int]:
    return support.table_counts(path, TABLES)


def an_importable_notebook(tmp_path: Path) -> tuple[Path, str]:
    path = tmp_path / "import.db"
    database = Database(path)
    database.initialize()
    created = store_blueprint(database)
    return path, created


def store_blueprint(database: Database) -> str:
    from axiom import store

    created = store.create_blueprint(
        database,
        title="Interrupted import",
        mode="business",
        graph=GraphIn(nodes=[], edges=[]),
    )
    return created["blueprint"]["id"]


# ---------------------------------------------------------------- import


def test_a_crash_inside_the_import_transaction_commits_nothing(tmp_path):
    """Expected: the child dies after the source and receipt rows are written but
    inside the same transaction, so reopening the notebook shows zero imports,
    sources, events and objects, an intact file, and the same preview fingerprint;
    a clean retry then commits exactly once and a second commit returns it."""
    path, blueprint_id = an_importable_notebook(tmp_path)
    text = (IMPORT / "cases.csv").read_text(encoding="utf-8")
    database = Database(path)
    preview = batches.preview_import(database, blueprint_id, text, mapping())
    assert preview["totals"]["imported"] == EXPECTED["expected_preview"]["imported"]
    assert preview["totals"]["quarantined"] == EXPECTED["expected_preview"]["quarantined"]
    assert counts(path) == {name: 0 for name in TABLES}

    script = f"""
import os, sys
sys.path.insert(0, {str(API)!r})
from pathlib import Path
from axiom.db import Database
from axiom.imports import batches
from axiom.imports.mapping import Mapping

def crash(*_args, **_kwargs):
    os._exit(9)

batches.events_from = crash
batches.commit_import(
    Database({str(path)!r}),
    {blueprint_id!r},
    Path({str(IMPORT / "cases.csv")!r}).read_text(encoding="utf-8"),
    Mapping(**{EXPECTED["mapping"]!r}),
    {preview["preview_fingerprint"]!r},
)
os._exit(0)
"""
    crashed = run_child(script)
    assert crashed.returncode == 9, crashed.stderr[-2000:]
    # Nothing partial survived the dead process: no source, no receipt, no event.
    assert counts(path) == EXPECTED["expected_after_crash"]
    assert support.integrity(path) == "ok"
    again = batches.preview_import(Database(path), blueprint_id, text, mapping())
    assert again["preview_fingerprint"] == preview["preview_fingerprint"]

    receipt = batches.commit_import(database, blueprint_id, text, mapping(), again["preview_fingerprint"])
    assert receipt["replayed"] is False
    assert counts(path) == {
        name: EXPECTED["expected_after_retry"][name]
        for name in TABLES
    }
    assert receipt["totals"]["imported"] == 4
    assert receipt["totals"]["quarantined"] == 1

    retried = batches.commit_import(
        database, blueprint_id, text, mapping(), again["preview_fingerprint"]
    )
    assert retried["id"] == receipt["id"]
    assert retried["replayed"] is True
    assert counts(path)["imports"] == 1
    with database.connection() as connection:
        assert connection.execute("PRAGMA integrity_check").fetchone()[0] == "ok"


# ---------------------------------------------------------------- migration


def test_a_crash_between_ordered_migrations_resumes_from_the_last_version(tmp_path):
    """Expected: a child that applies 14-20 and then dies leaves user_version 20,
    the fixture's rows and graph bytes intact and the file integral; reopening
    completes the chain and the legacy ambiguity and the withholding survive."""
    path = support.saved_schema13(tmp_path)
    before = support.table_counts(path, ("blueprints", "branches", "sources", "claim_dependencies"))
    graph = support.graph_text(path)

    script = f"""
import os, sqlite3, sys
sys.path.insert(0, {str(API)!r})
from axiom import db as dbmod

path = {str(path)!r}
connection = sqlite3.connect(path)
connection.execute("PRAGMA foreign_keys = ON")
for target in range(14, 21):
    dbmod.apply_migration(
        connection, target, dbmod.migration_script(target).read_text(encoding="utf-8")
    )
os._exit(9)
"""
    crashed = run_child(script)
    assert crashed.returncode == 9, crashed.stderr[-2000:]
    assert support.user_version(path) == 20
    assert support.table_counts(path, ("blueprints", "branches", "sources", "claim_dependencies")) == before
    assert support.graph_text(path) == graph
    assert support.integrity(path) == "ok"

    Database(path).initialize()
    assert support.user_version(path) == SCHEMA_VERSION
    assert support.graph_text(path) == graph
    stored = json.loads(graph)
    economics = next(node for node in stored["nodes"] if node["id"] == "econ-renewal")
    assert economics["data"]["variableCentsPerUnit"] is None
    assert "variableBasis" not in economics["data"]
    body = envelope.read_envelope(Database(path), "bp-legacy-renewal", "markdown", "br-legacy-baseline")
    assert body["restricted"] is True
    assert "contribution" in body["withheld_fact_ids"]


def test_a_migration_that_fails_inside_its_transaction_keeps_the_populated_project(tmp_path):
    """Expected: a broken migration 025 on the populated schema-13 project raises,
    leaves user_version 24, every row and the graph bytes unchanged, and a repaired
    run still reaches the current schema with the ambiguity and the withholding."""
    path = support.saved_schema13(tmp_path)
    before = support.table_counts(path, ("blueprints", "branches", "sources", "claim_dependencies"))
    graph = support.graph_text(path)

    directory = tmp_path / "migrations"
    shutil.copytree(MIGRATIONS_DIR, directory)
    script = next(directory.glob("025_*.sql"))
    statements = dbmod.split_statements(script.read_text(encoding="utf-8"))
    script.write_text(
        "\n".join(statements[:1] + ["INSERT INTO no_such_table_w7c VALUES (1);"] + statements[1:]) + "\n",
        encoding="utf-8",
    )
    with pytest.raises(sqlite3.OperationalError, match="no_such_table_w7c"):
        dbmod.initialize(path, directory)
    assert support.user_version(path) == 24
    assert support.table_counts(path, ("blueprints", "branches", "sources", "claim_dependencies")) == before
    assert support.graph_text(path) == graph
    assert support.integrity(path) == "ok"

    script.write_text(
        (MIGRATIONS_DIR / script.name).read_text(encoding="utf-8"), encoding="utf-8"
    )
    Database(path).initialize()
    assert support.user_version(path) == SCHEMA_VERSION
    assert support.graph_text(path) == graph
    body = envelope.read_envelope(Database(path), "bp-legacy-renewal", "markdown", "br-legacy-baseline")
    assert body["permitted_claim_ids"] == ["ev-policy"]
