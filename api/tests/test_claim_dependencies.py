"""Handbook section 4: claim_dependencies is the record that lets a derived fact
be traced to the records that produced it, and section 5: permission withdrawal
must affect derived outputs, and an unknown parent blocks outward release."""

from __future__ import annotations

import sqlite3
from pathlib import Path

import pytest

from axiom import store
from axiom.db import SCHEMA_VERSION, Database
from axiom.errors import ApiProblem
from axiom.graph import GraphIn


def make_db(tmp_path: Path) -> tuple[Database, str, str]:
    database = Database(tmp_path / "dependencies.db")
    database.initialize()
    created = store.create_blueprint(
        database,
        title="Dependency check",
        mode="business",
        graph=GraphIn(
            nodes=[
                {
                    "id": "release",
                    "type": "card",
                    "position": {"x": 0, "y": 0},
                    "data": {
                        "family": "process",
                        "title": "Release the exception",
                        "activeSeconds": None,
                        "batchSize": 1,
                        "resourceId": "reviewer",
                    },
                }
            ],
            edges=[],
        ),
    )
    blueprint_id = created["blueprint"]["id"]
    source = store.add_source(
        database,
        blueprint_id,
        title="Operator note",
        text="The reviewer released four of eighteen exceptions after the cutoff.",
        share_scope="private",
    )
    log = store.add_field_log(
        database,
        created["branch_id"],
        {
            "node_id": "release",
            "input_key": "activeSeconds",
            "observed_at": "2026-12-01",
            "source_type": "operator_report",
            "sample_scope": "two timed runs",
            "observation": "Two timed runs of the release step.",
            "value_text": "12",
            "unit": "minutes",
            "verdict": "unresolved",
            "share_scope": "private",
            "base_rev": 0,
        },
    )
    return database, blueprint_id, source["id"], log["id"]


def test_a_dependency_records_the_reviewed_scope_beside_the_permission(tmp_path):
    database, blueprint_id, source_id, _ = make_db(tmp_path)
    dependency = store.add_claim_dependency(
        database,
        blueprint_id,
        {
            "child_kind": "field",
            "child_id": "release",
            "child_path": "activeSeconds",
            "parent_kind": "source",
            "parent_id": source_id,
            "permission": "private",
            "reviewed_scope": "private",
            "reviewer": "AP lead",
            "note": "One timed run on the ordinary route.",
        },
    )
    assert dependency["parent_kind"] == "source"
    assert dependency["reviewed_scope"] == "private"
    assert dependency["reviewer"] == "AP lead"
    listed = store.list_claim_dependencies(database, blueprint_id)
    assert listed["total"] == 1


def test_a_private_parent_blocks_the_fact_it_produced(tmp_path):
    database, blueprint_id, source_id, log_id = make_db(tmp_path)
    store.add_claim_dependency(
        database,
        blueprint_id,
        {
            "child_kind": "field",
            "child_id": "release",
            "child_path": "activeSeconds",
            "parent_kind": "field_log",
            "parent_id": log_id,
            "permission": "private",
        },
    )
    store.add_claim_dependency(
        database,
        blueprint_id,
        {
            "child_kind": "calculation",
            "child_id": "contribution",
            "parent_kind": "source",
            "parent_id": source_id,
            "permission": "private",
        },
    )
    blockers = store.outward_blockers(database, blueprint_id)
    assert "field:release" in blockers["blocked"]
    assert "calculation:contribution" in blockers["blocked"]
    assert "private" in blockers["reasons"]["field:release"][0]

def test_a_schema_eight_database_keeps_its_rows_through_the_migration(tmp_path):
    """Handbook section 4: "Add a migration runner keyed by PRAGMA user_version
    ... Exercise create, migrate, reopen." The nine-table schema must open an
    eight-version notebook without losing a blueprint, a branch, a source, a log
    or a trial, and the new table must exist afterwards."""
    database, blueprint_id, source_id, log_id = make_db(tmp_path)
    # Force the file back to version 8 with the old table shape dropped, which is
    # exactly what a notebook written by the previous build looks like.
    with database.write() as connection:
        connection.execute("DROP TABLE claim_dependencies")
        connection.execute("PRAGMA user_version = 8")
    with database.connection() as connection:
        assert (
            connection.execute(
                "SELECT 1 FROM sqlite_master WHERE type='table' AND name='claim_dependencies'"
            ).fetchone()
            is None
        )

    database.initialize()  # reopen under this build: forward-migrate
    reopened = store.get_blueprint(database, blueprint_id)
    assert reopened["blueprint"]["id"] == blueprint_id
    logs = store.list_field_logs(database, reopened["branches"][0]["id"])
    assert len(logs["items"]) == 1
    assert logs["items"][0]["id"] == log_id
    source = store.get_source(database, source_id)
    assert source["id"] == source_id
    with database.connection() as connection:
        assert connection.execute("PRAGMA user_version").fetchone()[0] == SCHEMA_VERSION
    # And the new table accepts a row on the migrated database.
    store.add_claim_dependency(
        database,
        blueprint_id,
        {
            "child_kind": "field",
            "child_id": "release",
            "parent_kind": "field_log",
            "parent_id": log_id,
            "permission": "private",
        },
    )
