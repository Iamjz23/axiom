"""Shared helpers for the W7c release fixtures (drift D-74 and D-75).

The release fixtures are text, not binary databases. A saved project at schema 13
is a SQL seed loaded onto a notebook the shipped migrations built, so the upgrade
that runs in CI is the real ordered migration chain and not a frozen file whose
provenance nobody can check.

Nothing here writes to a fixture: every helper works on a temporary copy.
"""

from __future__ import annotations

import json
import sqlite3
from pathlib import Path

from axiom import db as dbmod
from axiom.db import MIGRATIONS_DIR, SCHEMA_VERSION, Database

ROOT = Path(__file__).resolve().parents[2]
RELEASE = ROOT / "fixtures" / "release"
SCHEMA13 = RELEASE / "schema13-ambiguous"
AP_SERIES = RELEASE / "ap-series"
DUPLICATE_TITLE = RELEASE / "duplicate-title"
FEE_VARIANTS = RELEASE / "fee-variants"
CAREER_ROLE = RELEASE / "career-role"
IMPORT_INTERRUPTION = RELEASE / "import-interruption"

BASELINE = "000_baseline.sql"


def user_version(path: Path) -> int:
    connection = sqlite3.connect(path)
    try:
        return connection.execute("PRAGMA user_version").fetchone()[0]
    finally:
        connection.close()


def table_counts(path: Path, tables: tuple[str, ...]) -> dict[str, int]:
    connection = sqlite3.connect(path)
    try:
        return {
            table: connection.execute("SELECT COUNT(*) FROM " + table).fetchone()[0]
            for table in tables
        }
    finally:
        connection.close()


def integrity(path: Path) -> str:
    connection = sqlite3.connect(path)
    try:
        return connection.execute("PRAGMA integrity_check").fetchone()[0]
    finally:
        connection.close()


def build_schema13(path: Path) -> Path:
    """A notebook at exactly schema 13: the baseline plus migrations 002-013.

    The runner owns each transaction and its version bump, which is the same path
    a v3 notebook takes, so the fixture's starting point is reproducible.
    """
    path = Path(path)
    path.parent.mkdir(parents=True, exist_ok=True)
    if path.exists():
        path.unlink()
    connection = sqlite3.connect(path)
    try:
        connection.execute("PRAGMA foreign_keys = ON")
        connection.executescript((MIGRATIONS_DIR / BASELINE).read_text(encoding="utf-8"))
        for target in range(2, 14):
            dbmod.apply_migration(
                connection, target, dbmod.migration_script(target).read_text(encoding="utf-8")
            )
    finally:
        connection.close()
    assert user_version(path) == 13, user_version(path)
    return path


def load_project(path: Path) -> Path:
    """Load the committed saved project onto a schema-13 notebook."""
    connection = sqlite3.connect(path)
    try:
        connection.executescript((SCHEMA13 / "project.sql").read_text(encoding="utf-8"))
        connection.commit()
    finally:
        connection.close()
    return path


def saved_schema13(tmp_path: Path, name: str = "v13.db") -> Path:
    return load_project(build_schema13(Path(tmp_path) / name))


def graph_text(path: Path, branch: str = "br-legacy-baseline") -> str:
    connection = sqlite3.connect(path)
    try:
        return connection.execute(
            "SELECT graph_json FROM branches WHERE id=?", (branch,)
        ).fetchone()[0]
    finally:
        connection.close()


def upgrade_one_step(path: Path, target: int) -> None:
    """Apply exactly one ordered migration, the way the initializer does."""
    connection = sqlite3.connect(path)
    try:
        dbmod.apply_migration(
            connection, target, dbmod.migration_script(target).read_text(encoding="utf-8")
        )
    finally:
        connection.close()


def expected(name: str) -> dict:
    """The versioned expectation for one release fixture."""
    return json.loads((RELEASE / name).read_text(encoding="utf-8"))


def manifest() -> dict:
    return json.loads((SCHEMA13 / "manifest.json").read_text(encoding="utf-8"))


def current_schema() -> int:
    return SCHEMA_VERSION


def initialize(path: Path) -> None:
    Database(path).initialize()
