"""Transactional storage access.

Every mutation goes through `Database.transaction()`; the canonical writer in
`writer.py` assumes it runs inside exactly one such transaction.
"""

from __future__ import annotations

import hashlib
from contextlib import contextmanager
from pathlib import Path
from typing import Any, Iterator
from uuid import UUID

import psycopg
from psycopg import Connection
from psycopg.rows import dict_row
from psycopg_pool import ConnectionPool

MIGRATION_DIR = Path(__file__).parent / "migrations"


class Database:
    def __init__(self, url: str, *, min_size: int = 1, max_size: int = 8) -> None:
        self.url = url
        self.pool = ConnectionPool(
            url,
            min_size=min_size,
            max_size=max_size,
            kwargs={"row_factory": dict_row, "autocommit": False},
            open=False,
        )

    def open(self) -> "Database":
        if self.pool.closed:
            self.pool.open(wait=True, timeout=15)
        return self

    def close(self) -> None:
        self.pool.close()

    @contextmanager
    def connection(self) -> Iterator[Connection]:
        self.open()
        with self.pool.connection() as conn:
            yield conn

    @contextmanager
    def transaction(self) -> Iterator[Connection]:
        self.open()
        with self.pool.connection() as conn:
            with conn.transaction():
                yield conn

    @contextmanager
    def snapshot(self) -> Iterator[Connection]:
        """One repeatable-read transaction: every read sees the same database state.

        A Snapshot's `seq` only means something if the rows come from exactly that
        state. `SET TRANSACTION` must be the first statement in the transaction,
        so callers must not run a query on this connection before yielding.
        """
        self.open()
        with self.pool.connection() as conn:
            with conn.transaction():
                conn.execute("SET TRANSACTION ISOLATION LEVEL REPEATABLE READ")
                yield conn

    def scalar(self, sql: str, params: tuple | dict | None = None) -> Any:
        with self.connection() as conn:
            with conn.cursor() as cur:
                cur.execute(sql, params)
                row = cur.fetchone()
                return None if row is None else next(iter(row.values()))

    def ping(self) -> bool:
        try:
            return self.scalar("select 1") == 1
        except Exception:
            return False


def migration_files() -> list[Path]:
    return sorted(MIGRATION_DIR.glob("*.sql"))


def migration_checksum(path: Path) -> str:
    return hashlib.sha256(path.read_bytes()).hexdigest()


def run_migrations(conn: Connection) -> list[str]:
    """Apply pending forward migrations. Returns versions applied this call."""
    applied: list[str] = []
    with conn.cursor() as cur:
        cur.execute(
            """CREATE TABLE IF NOT EXISTS schema_migrations (
                   version text PRIMARY KEY,
                   checksum text NOT NULL,
                   applied_at timestamptz NOT NULL DEFAULT now()
               )"""
        )
        cur.execute("SELECT version, checksum FROM schema_migrations")
        known = {row["version"]: row["checksum"] for row in cur.fetchall()}
        for path in migration_files():
            version = path.stem
            checksum = migration_checksum(path)
            if version in known:
                if known[version] != checksum:
                    raise RuntimeError(
                        f"migration {version} was modified after being applied; "
                        "add a new forward migration instead"
                    )
                continue
            cur.execute(path.read_text(encoding="utf-8"))
            cur.execute(
                "INSERT INTO schema_migrations (version, checksum) VALUES (%s, %s)",
                (version, checksum),
            )
            applied.append(version)
    return applied


def create_database(admin_url: str, name: str) -> str:
    """Create a fresh database for one test suite; returns its URL."""
    with psycopg.connect(admin_url, autocommit=True, row_factory=dict_row) as conn:
        conn.execute(f'CREATE DATABASE "{name}"')
    prefix, _, _ = admin_url.rpartition("/")
    return f"{prefix}/{name}"


def ensure_database(dsn: str) -> bool:
    """Create the target database if it is absent. Returns True when created.

    A first run on a clean machine has no `axiom_dev`, and every entry point
    (migrate, serve, seed, tests) should create it rather than fail on connect.
    """
    prefix, _, name = dsn.rpartition("/")
    if not name or not prefix:
        return False
    admin = f"{prefix}/postgres"
    try:
        with psycopg.connect(dsn, connect_timeout=5):
            return False
    except psycopg.OperationalError:
        pass
    with psycopg.connect(admin, autocommit=True, row_factory=dict_row) as conn:
        exists = conn.execute(
            "SELECT 1 FROM pg_database WHERE datname = %s", (name,)
        ).fetchone()
        if exists:
            return False
        conn.execute(f'CREATE DATABASE "{name}"')
    return True


def drop_database(admin_url: str, name: str) -> None:
    with psycopg.connect(admin_url, autocommit=True, row_factory=dict_row) as conn:
        conn.execute(
            "SELECT pg_terminate_backend(pid) FROM pg_stat_activity "
            "WHERE datname = %s AND pid <> pg_backend_pid()",
            (name,),
        )
        conn.execute(f'DROP DATABASE IF EXISTS "{name}"')


def as_uuid(value: Any) -> UUID:
    return value if isinstance(value, UUID) else UUID(str(value))
