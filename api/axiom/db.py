"""SQLite access: one connection per request, short transactions, explicit guards.

The schema is the handbook's `schema.sql`: six STRICT tables, JSON guards, a
revision CAS trigger and append-only source versions. `foreign_keys` is a
per-connection setting, so every connection turns it on before any transaction.
"""

from __future__ import annotations

import re
import sqlite3
from contextlib import contextmanager
from pathlib import Path
from typing import Iterator

SCHEMA_PATH = Path(__file__).with_name("schema.sql")
MIGRATIONS_DIR = Path(__file__).with_name("migrations")
SCHEMA_VERSION = 42


def connect(path: str | Path) -> sqlite3.Connection:
    connection = sqlite3.connect(str(path), isolation_level=None, timeout=5.0)
    connection.row_factory = sqlite3.Row
    connection.execute("PRAGMA foreign_keys = ON")
    connection.execute("PRAGMA busy_timeout = 5000")
    return connection


_TRANSACTION_CONTROL = re.compile(
    r"^\s*(?:BEGIN|COMMIT|END|ROLLBACK|SAVEPOINT|RELEASE)\b"
    r"|^\s*PRAGMA\s+user_version\b",
    re.IGNORECASE,
)


_FOREIGN_KEYS_OFF = re.compile(r"^--\s*axiom:\s*foreign_keys\s*=\s*off\s*$", re.IGNORECASE | re.MULTILINE)


def split_statements(script: str) -> list[str]:
    """Split a script into single statements the way SQLite itself would.

    `sqlite3.complete_statement` understands comments, quoted text and the
    BEGIN ... END body of a trigger, so a `;` inside any of them does not end a
    statement. Text after the last terminator that is only comments is dropped; anything else
    is an unterminated statement and is an error.
    """
    statements: list[str] = []
    buffer = ""
    for line in script.splitlines(keepends=True):
        buffer += line
        if sqlite3.complete_statement(buffer):
            statements.append(buffer.strip())
            buffer = ""
    leftover = "\n".join(
        part for part in buffer.splitlines() if part.strip() and not part.strip().startswith("--")
    )
    if leftover.strip():
        raise RuntimeError(f"Migration ends inside an unterminated statement: {leftover[:80]!r}")
    return statements


def apply_migration(connection: sqlite3.Connection, target: int, script: str) -> None:
    """Apply one forward migration atomically, version bump included.

    `executescript` commits implicitly and runs the rest of a failed script
    outside any transaction, which left a half-applied migration behind. Here the
    runner owns the transaction: BEGIN IMMEDIATE, each statement, the
    `PRAGMA user_version` bump (transactional in SQLite), then COMMIT. Any failure
    rolls everything back, so the file stays at the prior version with no partial
    table or column, and the same migration can simply be run again.
    """
    statements = split_statements(script)
    for statement in statements:
        if _TRANSACTION_CONTROL.match(_strip_leading_comments(statement)):
            raise RuntimeError(
                f"Migration {target:03d} contains transaction control or a user_version "
                f"pragma ({statement[:40]!r}); the runner owns both."
            )
    # A migration that rebuilds a table other tables reference must run with
    # enforcement off (SQLite ignores the pragma inside a transaction, and a DROP of
    # the parent would otherwise cascade into append-only children). It says so on a
    # comment line; the runner then verifies every constraint before COMMIT.
    foreign_keys_off = bool(_FOREIGN_KEYS_OFF.search(script))
    if foreign_keys_off:
        connection.execute("PRAGMA foreign_keys = OFF")
    try:
        _apply_in_transaction(connection, target, statements, foreign_keys_off)
    finally:
        if foreign_keys_off:
            connection.execute("PRAGMA foreign_keys = ON")


def _apply_in_transaction(
    connection: sqlite3.Connection, target: int, statements: list[str], check_foreign_keys: bool
) -> None:
    connection.execute("BEGIN IMMEDIATE")
    try:
        # Re-read inside the write lock: a second process may have migrated first.
        current = connection.execute("PRAGMA user_version").fetchone()[0]
        if current >= target:
            # Another process migrated while this one waited for the lock, and it
            # may have gone further than this migration (R2-4): the step is
            # already applied, so converge instead of raising.
            connection.execute("ROLLBACK")
            return
        if current != target - 1:
            raise RuntimeError(
                f"Migration {target:03d} expected schema {target - 1} but found {current}."
            )
        for statement in statements:
            connection.execute(statement)
        connection.execute(f"PRAGMA user_version = {int(target)}")
        if check_foreign_keys:
            violations = connection.execute("PRAGMA foreign_key_check").fetchall()
            if violations:
                raise RuntimeError(
                    f"Migration {target:03d} left {len(violations)} foreign-key violation(s) "
                    f"(first: {tuple(violations[0])}); nothing was applied."
                )
        connection.execute("COMMIT")
    except BaseException:
        if connection.in_transaction:
            connection.execute("ROLLBACK")
        raise


def _strip_leading_comments(statement: str) -> str:
    lines = statement.splitlines()
    while lines and (not lines[0].strip() or lines[0].strip().startswith("--")):
        lines.pop(0)
    return "\n".join(lines)


def migration_script(target: int, directory: Path = MIGRATIONS_DIR) -> Path:
    scripts = sorted(directory.glob(f"{target:03d}_*.sql"))
    if len(scripts) != 1:
        raise RuntimeError(f"Expected exactly one migration for schema {target}.")
    return scripts[0]


def initialize(path: str | Path, migrations_dir: Path | None = None) -> None:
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
            directory = migrations_dir or MIGRATIONS_DIR
            for target in range(version + 1, SCHEMA_VERSION + 1):
                script = migration_script(target, directory)
                apply_migration(connection, target, script.read_text(encoding="utf-8"))
        elif version > SCHEMA_VERSION:
            # Handbook 4 line 189: "A newer unknown schema should offer recovery
            # guidance or compatible read-only access while preserving the file."
            # Nothing is written before this point, and the message says what to
            # do rather than only that something is wrong.
            raise RuntimeError(
                f"This notebook was written by a newer build (schema {version}); this build "
                f"reads up to {SCHEMA_VERSION}. The file has not been modified. Either open it "
                "with the build that wrote it, or copy it first and point AXIOM_DB at the copy "
                "if you want to read it with this version."
            )
        elif version != SCHEMA_VERSION:
            # A version below this build that no migration reaches: say which
            # migrations are missing rather than only that the number is odd.
            missing = [
                target
                for target in range(version + 1, SCHEMA_VERSION + 1)
                if len(sorted(MIGRATIONS_DIR.glob(f"{target:03d}_*.sql"))) != 1
            ]
            raise RuntimeError(
                f"Schema {version} cannot reach {SCHEMA_VERSION}: this build has no single "
                f"migration for {', '.join(str(item) for item in missing)}. The file has not "
                "been modified. Restore a build that carries those migrations, or copy the "
                "notebook and open the copy with AXIOM_DB."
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
        try:
            connection.execute("BEGIN IMMEDIATE")
            # Refuse to write a file a newer build produced: initialize() already
            # refuses it at startup, and this keeps the rule true for any caller
            # that opens a Database without initializing it.
            version = connection.execute("PRAGMA user_version").fetchone()[0]
            if version > SCHEMA_VERSION:
                raise RuntimeError(
                    f"This notebook was written by a newer build (schema {version}); this "
                    f"build writes up to {SCHEMA_VERSION}. The file has not been modified."
                )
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
