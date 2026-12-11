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
    # Created shareable so a withdrawal can be observed; the private case is
    # created by the tests that need it.
    source = store.add_source(
        database,
        blueprint_id,
        title="Operator note",
        text="The reviewer released four of eighteen exceptions after the cutoff.",
        share_scope="shareable",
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
    # The fixture's source is shareable; this test is about a withheld one.
    store.set_source_share(database, source_id, "private")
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

def test_an_old_notebook_keeps_its_rows_and_gains_the_new_table(tmp_path):
    """Handbook section 4: "Add a migration runner keyed by PRAGMA user_version
    ... Exercise create, migrate, reopen." A v1 notebook must open under this
    build without losing a blueprint, a branch, a source or a log, and must gain
    claim_dependencies."""
    path = tmp_path / "v1.db"
    v1 = (Path(__file__).parent / "fixtures" / "schema_v1.sql").read_text(encoding="utf-8")
    connection = sqlite3.connect(path)
    connection.executescript(v1)
    # The v1 shape has no created_at/updated_at columns; that is the point.
    connection.execute(
        "INSERT INTO blueprints(id,title,mode) VALUES('bp_old','Old notebook','business')"
    )
    connection.execute(
        """INSERT INTO branches(id,blueprint_id,parent_id,name,rev,graph_json)
           VALUES('br_old','bp_old',NULL,'baseline',0,'{"schema_version":1,"nodes":[],"edges":[]}')"""
    )
    connection.execute(
        """INSERT INTO sources(id,blueprint_id,source_key,version,title,author,source_type,
                               captured_at,as_of,url,source_text,sha256,share_scope)
           VALUES('src_old','bp_old','key',1,'Old source',NULL,'pasted','2026-12-01',NULL,NULL,
                  'Four packets arrived.',?,'private')""",
        ("0" * 64,),
    )
    connection.commit()
    assert connection.execute("PRAGMA user_version").fetchone()[0] == 1
    connection.close()

    database = Database(path)
    database.initialize()
    with database.connection() as upgraded:
        assert upgraded.execute("PRAGMA user_version").fetchone()[0] == SCHEMA_VERSION
        assert upgraded.execute("SELECT title FROM blueprints WHERE id='bp_old'").fetchone()[0] == "Old notebook"
        assert upgraded.execute("SELECT rev FROM branches WHERE id='br_old'").fetchone()[0] == 0
        assert upgraded.execute("SELECT source_text FROM sources WHERE id='src_old'").fetchone()[0] == (
            "Four packets arrived."
        )
        assert (
            upgraded.execute(
                "SELECT COUNT(*) FROM sqlite_master WHERE type='table' AND name='claim_dependencies'"
            ).fetchone()[0]
            == 1
        )
    # And the new table accepts a row on the migrated notebook.
    dependency = store.add_claim_dependency(
        database,
        "bp_old",
        {
            "child_kind": "field",
            "child_id": "release",
            "parent_kind": "source",
            "parent_id": "src_old",
            "permission": "private",
        },
    )
    assert dependency["permission"] == "private"

def test_withdrawing_a_permission_blocks_the_fact_it_supported(tmp_path):
    """Handbook 5 line 214: "permission withdrawal must affect derived outputs".

    A parent attached while shareable, then withdrawn, still let every dependent
    fact leave, because outward_blockers filtered on the permission stored at
    attachment time instead of the one in force now.
    """
    database, blueprint_id, source_id, _ = make_db(tmp_path)
    dependency = store.add_claim_dependency(
        database,
        blueprint_id,
        {
            "child_kind": "calculation",
            "child_id": "contribution",
            "parent_kind": "source",
            "parent_id": source_id,
            "permission": "shareable",
        },
    )
    assert dependency["permission"] == "shareable"
    assert store.outward_blockers(database, blueprint_id)["blocked"] == []

    store.set_source_share(database, source_id, "private")
    blocked = store.outward_blockers(database, blueprint_id)["blocked"]
    assert "calculation:contribution" in blocked
    reasons = store.outward_blockers(database, blueprint_id)["reasons"]["calculation:contribution"]
    assert "private" in reasons[0]


def test_a_parent_that_disappears_blocks_rather_than_unblocks(tmp_path):
    """An unknown parent blocks (handbook 5 line 214): a deleted record cannot be
    shared, so the fact that depended on it cannot leave either."""
    database, blueprint_id, source_id, _ = make_db(tmp_path)
    store.add_claim_dependency(
        database,
        blueprint_id,
        {
            "child_kind": "field",
            "child_id": "release",
            "parent_kind": "source",
            "parent_id": source_id,
            "permission": "shareable",
        },
    )
    assert store.outward_blockers(database, blueprint_id)["blocked"] == []
    with database.write() as connection:
        connection.execute("DELETE FROM sources WHERE id=?", (source_id,))
    blocked = store.outward_blockers(database, blueprint_id)["blocked"]
    assert "field:release" in blocked

def test_two_projects_can_attach_their_own_links(tmp_path):
    """Handbook 4 line 191: "Use composite foreign keys or equivalent scoped
    checks for every project-owned link." The unique index omitted blueprint_id,
    so two projects that each attached their own "release" card to their own
    "demand" card collided - every project uses the same internal ids."""
    database, first, _, _ = make_db(tmp_path)
    second_created = store.create_blueprint(
        database,
        title="Second project",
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
    second = second_created["blueprint"]["id"]

    payload = {
        "child_kind": "field",
        "child_id": "release",
        "child_path": "activeSeconds",
        "parent_kind": "field",
        "parent_id": "demand",
        "permission": "private",
    }
    first_dependency = store.add_claim_dependency(database, first, payload)
    # The identical (child, parent) pair in another project is a different link.
    second_dependency = store.add_claim_dependency(database, second, payload)
    assert first_dependency["blueprint_id"] == first
    assert second_dependency["blueprint_id"] == second
    assert store.list_claim_dependencies(database, first)["total"] == 1
    assert store.list_claim_dependencies(database, second)["total"] == 1

def test_an_unknown_internal_parent_is_unknown_not_shareable(tmp_path):
    """Handbook 5 line 214: "an unknown parent blocks outward release of that
    fact." Only field_log and source parents were existence-checked, so a "field"
    or "calculation" parent naming an id the graph does not contain was recorded
    with whatever permission the caller asked for - including shareable."""
    database, blueprint_id, _, _ = make_db(tmp_path)
    dependency = store.add_claim_dependency(
        database,
        blueprint_id,
        {
            "child_kind": "calculation",
            "child_id": "contribution",
            "parent_kind": "field",
            "parent_id": "no-such-card",
            "permission": "shareable",
        },
    )
    assert dependency["permission"] == "unknown"
    assert "calculation:contribution" in store.outward_blockers(database, blueprint_id)["blocked"]


def test_a_known_internal_parent_keeps_its_reviewed_permission(tmp_path):
    """The check must not refuse a link the graph can actually prove."""
    database, blueprint_id, _, _ = make_db(tmp_path)
    dependency = store.add_claim_dependency(
        database,
        blueprint_id,
        {
            "child_kind": "calculation",
            "child_id": "contribution",
            "parent_kind": "field",
            "parent_id": "release",
            "permission": "shareable",
        },
    )
    assert dependency["permission"] == "shareable"
    assert store.outward_blockers(database, blueprint_id)["blocked"] == []

def test_a_newer_notebook_is_preserved_and_explained(tmp_path):
    """Handbook 4 line 189: "A newer unknown schema should offer recovery
    guidance or compatible read-only access while preserving the file." The old
    message said only that the version was unsupported."""
    path = tmp_path / "future.db"
    database = Database(path)
    database.initialize()
    with database.connection() as connection:
        connection.execute("PRAGMA user_version = 99")
    before = path.read_bytes()

    with pytest.raises(RuntimeError) as raised:
        Database(path).initialize()
    message = str(raised.value)
    assert "newer build" in message
    assert "has not been modified" in message
    assert "AXIOM_DB" in message
    # And it really did not touch the file.
    assert path.read_bytes() == before

def test_a_later_widening_does_not_release_a_withheld_link(tmp_path):
    """A link the reviewer withheld stays withheld when the parent is later made
    shareable: widening a source is not a review of every fact that depends on
    it, and treating it as one released work nobody had cleared."""
    database, blueprint_id, source_id, _ = make_db(tmp_path)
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
    assert "calculation:contribution" in store.outward_blockers(database, blueprint_id)["blocked"]

    store.set_source_share(database, source_id, "shareable")
    blocked = store.outward_blockers(database, blueprint_id)["blocked"]
    assert "calculation:contribution" in blocked
    reasons = store.outward_blockers(database, blueprint_id)["reasons"]["calculation:contribution"]
    assert "not a review" in reasons[0]

def test_a_blocked_fact_propagates_through_an_intermediary(tmp_path):
    """M1.4: a chain is blocked from its root, not only at the direct link."""
    database, blueprint_id, source_id, _log_id = make_db(tmp_path)
    store.set_source_share(database, source_id, "private")
    store.add_claim_dependency(
        database,
        blueprint_id,
        {
            "child_kind": "field",
            "child_id": "invoice-total",
            "parent_kind": "source",
            "parent_id": source_id,
            "permission": "private",
        },
    )
    store.add_claim_dependency(
        database,
        blueprint_id,
        {
            "child_kind": "calculation",
            "child_id": "weekly-contribution",
            "parent_kind": "field",
            "parent_id": "invoice-total",
            "permission": "shareable",
        },
    )
    blockers = store.outward_blockers(database, blueprint_id)
    assert "field:invoice-total" in blockers["blocked"]
    assert "calculation:weekly-contribution" in blockers["blocked"]
    chain = blockers["reasons"]["calculation:weekly-contribution"]
    assert any("itself blocked" in reason for reason in chain)
    assert any("source " + source_id in reason for reason in chain)

def test_a_dependency_cycle_is_blocked_even_when_every_link_is_shareable(tmp_path):
    """PROOF-2: block missing or cyclic ancestry. A cycle has no ordered root."""
    database, blueprint_id, _source_id, _log_id = make_db(tmp_path)
    store.add_claim_dependency(
        database,
        blueprint_id,
        {
            "child_kind": "field",
            "child_id": "a",
            "parent_kind": "field",
            "parent_id": "b",
            "permission": "shareable",
        },
    )
    store.add_claim_dependency(
        database,
        blueprint_id,
        {
            "child_kind": "field",
            "child_id": "b",
            "parent_kind": "field",
            "parent_id": "a",
            "permission": "shareable",
        },
    )
    blockers = store.outward_blockers(database, blueprint_id)
    assert "field:a" in blockers["blocked"]
    assert "field:b" in blockers["blocked"]
    assert any(
        "cycle" in reason for reason in blockers["reasons"]["field:a"]
    )
