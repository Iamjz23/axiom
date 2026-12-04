"""Prove a FRESH database migrates cleanly from empty to the current schema.

Why this exists: `infra/ci/verify.sh` runs against the long-lived development database,
which has been migrated incrementally since M0. A migration that assumes a table already
holds rows, or that a backfill finds data, passes there and fails on a clean install —
and the failure appears the first time someone else deploys, not in CI. This builds a
throwaway database, applies every migration in filename order, and asserts the resulting
shape matches what the application expects.

Run: env -u PYTHONPATH services/api/.venv/Scripts/python.exe infra/scripts/check_fresh_migration.py
"""

from __future__ import annotations

import os
import sys
from pathlib import Path

REPO = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(REPO / "services" / "api"))

FRESH_DB = "axiom_fresh_check"

EXPECTED_TABLES = {
    "users", "sessions", "notebooks", "notebook_access", "branches", "devices",
    "object_heads", "object_versions", "layouts", "commands", "runs", "run_steps",
    "usage_ledger", "sources", "source_versions", "passages", "claim_evidence",
    "proposals_meta", "notebook_events", "schema_migrations",
    "object_placements",  # 005
    "protected_notes",    # 007
    "frontier_questions",  # 009
    "frontier_evidence",   # 009
    "frontier_trace",      # 009
}

MIGRATIONS_DIR = REPO / "services" / "api" / "axiom" / "storage" / "migrations"


def main() -> int:
    import psycopg
    from psycopg.rows import dict_row

    from axiom.config import Settings
    from axiom.storage.db import Database, run_migrations

    dsn = Settings.from_env().database_url
    # Connect to the maintenance database to create/drop the scratch one.
    admin_dsn = dsn.rsplit("/", 1)[0] + "/postgres"

    with psycopg.connect(admin_dsn, autocommit=True) as admin:
        admin.execute(f'DROP DATABASE IF EXISTS "{FRESH_DB}"')
        admin.execute(f'CREATE DATABASE "{FRESH_DB}"')

    scratch_dsn = dsn.rsplit("/", 1)[0] + "/" + FRESH_DB
    applied: list[str] = []
    try:
        db = Database(scratch_dsn).open()
        try:
            with db.connection() as conn:
                with conn.transaction():
                    applied_this_call = run_migrations(conn)
        finally:
            db.close()

        with psycopg.connect(scratch_dsn, row_factory=dict_row) as conn:
            rows = conn.execute(
                "SELECT version FROM schema_migrations ORDER BY version"
            ).fetchall()
            applied = [r["version"] for r in rows]

            present = {
                r["table_name"]
                for r in conn.execute(
                    "SELECT table_name FROM information_schema.tables "
                    "WHERE table_schema = 'public'"
                ).fetchall()
            }

            # The columns the M3 work depends on, which a partially-applied schema would
            # silently lack.
            cols = {
                (r["table_name"], r["column_name"])
                for r in conn.execute(
                    "SELECT table_name, column_name FROM information_schema.columns "
                    "WHERE table_schema = 'public'"
                ).fetchall()
            }
    finally:
        with psycopg.connect(admin_dsn, autocommit=True) as admin:
            admin.execute(f'DROP DATABASE IF EXISTS "{FRESH_DB}"')

    problems: list[str] = []
    # Derived from the files rather than hardcoded: a count that names a number goes
    # stale the moment a migration is added, and then the check fails for the wrong
    # reason — or, worse, passes while a migration silently did not run.
    expected_migrations = len(sorted(MIGRATIONS_DIR.glob("*.sql")))
    if len(applied) != expected_migrations:
        problems.append(
            f"expected {expected_migrations} migrations applied, got "
            f"{len(applied)}: {applied}")

    missing = EXPECTED_TABLES - present
    if missing:
        problems.append(f"tables missing after fresh migration: {sorted(missing)}")

    required_columns = [
        ("runs", "created_seq"),           # 004
        ("object_placements", "placement_seq"),  # 005
        ("object_placements", "tombstoned"),
        ("passages", "search_vector"),
        ("source_versions", "lifecycle"),        # 006
        ("source_versions", "superseded_by"),
        ("source_versions", "status"),
        ("source_versions", "story_fingerprint"),   # 007
        ("source_versions", "origin_key"),
        ("source_versions", "mirror_of_source_id"),
        ("claim_evidence", "observation_kind"),     # 007
        ("claim_evidence", "local_check"),
        ("protected_notes", "reason"),
        ("frontier_questions", "essential_fingerprint"),  # 009
        ("frontier_questions", "essential_revision"),
        ("frontier_questions", "inbox_reason"),
        ("frontier_evidence", "verdict"),
        ("frontier_trace", "remaining_question"),
    ]
    for table, column in required_columns:
        if (table, column) not in cols:
            problems.append(f"column {table}.{column} missing after fresh migration")

    print(f"migrations applied: {applied}")
    print(f"tables present: {len(present & EXPECTED_TABLES)}/{len(EXPECTED_TABLES)}")

    if problems:
        print("\nFRESH MIGRATION FAILED:")
        for problem in problems:
            print(f"  - {problem}")
        return 1

    print("\nFRESH MIGRATION OK — an empty database reaches the current schema")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
