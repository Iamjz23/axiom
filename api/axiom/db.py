"""SQLite access: one connection per request, short transactions, explicit guards.

The schema is the handbook's `schema.sql`: six STRICT tables, JSON guards, a
revision CAS trigger and append-only source versions. `foreign_keys` is a
per-connection setting, so every connection turns it on before any transaction.
"""

from __future__ import annotations

import sqlite3
from contextlib import contextmanager
from pathlib import Path
from typing import Iterator

SCHEMA_PATH = Path(__file__).with_name("schema.sql")
MIGRATIONS_DIR = Path(__file__).with_name("migrations")
SCHEMA_VERSION = 10


def connect(path: str | Path) -> sqlite3.Connection:
    connection = sqlite3.connect(str(path), isolation_level=None, timeout=5.0)
    connection.row_factory = sqlite3.Row
    connection.execute("PRAGMA foreign_keys = ON")
    connection.execute("PRAGMA busy_timeout = 5000")
    return connection


def initialize(path: str | Path) -> None:
    path = Path(path)
    path.parent.mkdir(parents=True, exist_ok=True)
    connection = connect(path)
    try:
        version = connection.execute("PRAGMA user_version").fetchone()[0]
        if version == 0:
            connection.executescript(SCHEMA_PATH.read_text(encoding="utf-8"))
        elif version < SCHEMA_VERSION:
            # Forward only, one ordered script per version, inside its own
            # transaction. An existing notebook keeps every row it had.
            for target in range(version + 1, SCHEMA_VERSION + 1):
                scripts = sorted(MIGRATIONS_DIR.glob(f"{target:03d}_*.sql"))
                if len(scripts) != 1:
                    raise RuntimeError(f"Expected exactly one migration for schema {target}.")
                connection.executescript(scripts[0].read_text(encoding="utf-8"))
        elif version != SCHEMA_VERSION:
            raise RuntimeError(
                f"Unsupported schema version {version}; this build reads {SCHEMA_VERSION}."
            )
    finally:
        connection.close()


class Database:
    def __init__(self, path: str | Path):
        self.path = Path(path)

    def initialize(self) -> None:
        initialize(self.path)

    @contextmanager
    def connection(self) -> Iterator[sqlite3.Connection]:
        connection = connect(self.path)
        try:
            yield connection
        finally:
            connection.close()

    @contextmanager
    def write(self) -> Iterator[sqlite3.Connection]:
        connection = connect(self.path)
        connection.execute("BEGIN IMMEDIATE")
        try:
            yield connection
            connection.commit()
        except BaseException:
            connection.rollback()
            raise
        finally:
            connection.close()


def backup_database(source: str | Path, destination: str | Path) -> Path:
    """Copy a live database with SQLite's own backup API."""
    source = Path(source)
    destination = Path(destination)
    destination.parent.mkdir(parents=True, exist_ok=True)
    src = connect(source)
    dst = sqlite3.connect(str(destination))
    try:
        src.backup(dst)
    finally:
        dst.close()
        src.close()
    return destination
