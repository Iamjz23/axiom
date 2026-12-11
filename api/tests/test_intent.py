"""W4b.1 / UX-01: the durable investigation intent and its return marker.

These tests read the stored row as well as the response: the intent is a promise
about the work, so the assertion that matters is what the notebook holds.
"""

from __future__ import annotations

import json
import sqlite3
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from axiom import db as db_module
from axiom.config import Settings
from axiom.db import SCHEMA_VERSION, Database
from axiom.main import create_app

EMPTY_GRAPH = {"schema_version": 1, "nodes": [], "edges": []}

INTENT = {
    "path": "role",
    "decision": "Hire a first accounts clerk, or keep the bookkeeper?",
    "decision_owner": "Owner",
    "evidence": ["Two trial closes", "One operator interview"],
    "day_end_artifact": "A one-page role card with the pool and the bottleneck.",
    "start_mode": "sample",
    "pack_id": "accounts-payable",
}


def make_client(root: Path) -> TestClient:
    return TestClient(create_app(Settings.for_test(root)))


def create(client: TestClient, **overrides) -> dict:
    payload = {"title": "Intent board", "mode": "business", "graph": EMPTY_GRAPH}
    payload.update(overrides)
    response = client.post("/api/blueprints", json=payload)
    assert response.status_code == 201, response.text
    return response.json()


def stored(client: TestClient, blueprint_id: str):
    with client.app.state.database.connection() as connection:  # type: ignore[attr-defined]
        return connection.execute(
            "SELECT * FROM investigation_intents WHERE blueprint_id=?", (blueprint_id,)
        ).fetchone()


def table_count(client: TestClient, sql: str) -> int:
    with client.app.state.database.connection() as connection:  # type: ignore[attr-defined]
        return connection.execute(sql).fetchone()[0]


# --------------------------------------------------------------- the first write


def test_a_legacy_board_returns_null_and_never_gets_an_invented_intent(tmp_path):
    client = make_client(tmp_path)
    blueprint_id = create(client)["blueprint"]["id"]

    response = client.get(f"/api/blueprints/{blueprint_id}/intent")

    assert response.status_code == 200
    assert response.json() == {"intent": None, "rev": None}
    assert stored(client, blueprint_id) is None


def test_a_blueprint_can_be_created_with_its_intent_in_the_same_transaction(tmp_path):
    client = make_client(tmp_path)
    blueprint_id = create(client, intent=INTENT)["blueprint"]["id"]

    row = stored(client, blueprint_id)
    assert row is not None
    assert row["path"] == "role"
    assert row["decision"] == INTENT["decision"]
    assert row["decision_owner"] == "Owner"
    # Stored compactly: one encoding, no spaces after the separators.
    assert row["evidence_json"] == '["Two trial closes","One operator interview"]'
    assert row["day_end_artifact"] == INTENT["day_end_artifact"]
    assert row["start_mode"] == "sample"
    assert row["pack_id"] == "accounts-payable"
    assert row["source_id"] is None
    assert row["rev"] == 0
    assert row["seen_branch_id"] is None and row["seen_at"] is None

    body = client.get(f"/api/blueprints/{blueprint_id}/intent").json()
    assert body["rev"] == 0
    assert body["intent"]["evidence"] == INTENT["evidence"]
    assert body["intent"]["start_mode"] == "sample"


def test_a_refused_intent_leaves_no_blueprint_or_branch_behind(tmp_path):
    client = make_client(tmp_path)
    other_id = create(client, title="Other board")["blueprint"]["id"]
    source = client.post(
        f"/api/blueprints/{other_id}/sources",
        json={"title": "Private note", "text": "Only the other board may name it."},
    )
    assert source.status_code == 201, source.text

    response = client.post(
        "/api/blueprints",
        json={
            "title": "Doomed board",
            "mode": "business",
            "graph": EMPTY_GRAPH,
            "blueprint_id": "bp_doomed",
            "branch_id": "br_doomed",
            "intent": {**INTENT, "source_id": source.json()["id"]},
        },
    )

    assert response.status_code == 422, response.text
    assert response.json()["code"] == "invalid_reference"
    assert client.get("/api/blueprints/bp_doomed").status_code == 404
    assert client.get("/api/branches/br_doomed").status_code == 404
    assert table_count(client, "SELECT COUNT(*) FROM blueprints") == 1
    assert table_count(client, "SELECT COUNT(*) FROM investigation_intents") == 0


def test_put_inserts_at_revision_zero_when_no_intent_exists(tmp_path):
    client = make_client(tmp_path)
    blueprint_id = create(client)["blueprint"]["id"]

    response = client.put(
        f"/api/blueprints/{blueprint_id}/intent", json={**INTENT, "base_rev": None}
    )

    assert response.status_code == 200, response.text
    assert response.json()["rev"] == 0
    assert response.json()["intent"]["decision"] == INTENT["decision"]
    row = stored(client, blueprint_id)
    assert row["rev"] == 0
    assert row["created_at"] and row["updated_at"]


def test_put_advances_the_revision_and_a_stale_base_rev_conflicts(tmp_path):
    client = make_client(tmp_path)
    blueprint_id = create(client)["blueprint"]["id"]
    first = client.put(
        f"/api/blueprints/{blueprint_id}/intent", json={**INTENT, "base_rev": None}
    )
    assert first.status_code == 200, first.text

    second = client.put(
        f"/api/blueprints/{blueprint_id}/intent",
        json={
            **INTENT,
            "base_rev": 0,
            "decision": "Ask for the bookkeeper handover before hiring.",
        },
    )
    assert second.status_code == 200, second.text
    assert second.json()["rev"] == 1
    row = stored(client, blueprint_id)
    assert row["rev"] == 1
    assert row["decision"] == "Ask for the bookkeeper handover before hiring."

    stale = client.put(
        f"/api/blueprints/{blueprint_id}/intent",
        json={**INTENT, "base_rev": 0, "decision": "A stale tab overwrote the intent."},
    )
    assert stale.status_code == 409
    body = stale.json()
    assert body["code"] == "intent_conflict"
    assert body["details"] == {"current": 1}
    kept = stored(client, blueprint_id)
    assert kept["decision"] == "Ask for the bookkeeper handover before hiring."
    assert kept["rev"] == 1


def test_a_base_rev_for_a_nonexistent_intent_conflicts_with_null(tmp_path):
    client = make_client(tmp_path)
    blueprint_id = create(client)["blueprint"]["id"]

    response = client.put(
        f"/api/blueprints/{blueprint_id}/intent", json={**INTENT, "base_rev": 3}
    )

    assert response.status_code == 409
    assert response.json()["code"] == "intent_conflict"
    assert response.json()["details"] == {"current": None}
    assert stored(client, blueprint_id) is None


def test_get_and_put_on_an_unknown_blueprint_are_404(tmp_path):
    client = make_client(tmp_path)

    assert client.get("/api/blueprints/bp_missing/intent").status_code == 404
    response = client.put(
        "/api/blueprints/bp_missing/intent", json={**INTENT, "base_rev": None}
    )

    assert response.status_code == 404
    assert response.json()["code"] == "not_found"
    assert table_count(client, "SELECT COUNT(*) FROM investigation_intents") == 0


@pytest.mark.parametrize(
    ("field", "value"),
    [
        ("path", "other"),
        ("start_mode", "upload"),
        ("decision", ""),
        ("decision", "d" * 501),
        ("decision_owner", "o" * 121),
        ("day_end_artifact", "a" * 301),
        ("evidence", ["e"] * 9),
        ("evidence", ["e" * 501]),
        ("pack_id", "p" * 65),
        ("source_id", "s" * 81),
    ],
)
def test_an_out_of_bounds_intent_is_refused_and_nothing_is_stored(
    tmp_path, field, value
):
    client = make_client(tmp_path)
    blueprint_id = create(client)["blueprint"]["id"]

    response = client.put(
        f"/api/blueprints/{blueprint_id}/intent", json={**INTENT, "base_rev": None, field: value}
    )

    assert response.status_code == 422, response.text
    assert stored(client, blueprint_id) is None
    assert client.get(f"/api/blueprints/{blueprint_id}/intent").json() == {
        "intent": None,
        "rev": None,
    }


def test_the_bounds_are_inclusive_at_their_limits(tmp_path):
    client = make_client(tmp_path)
    blueprint_id = create(client)["blueprint"]["id"]
    intent = {
        **INTENT,
        "decision": "d" * 500,
        "decision_owner": "o" * 120,
        "day_end_artifact": "a" * 300,
        "evidence": ["e" * 500] * 8,
        "pack_id": "p" * 64,
    }

    response = client.put(
        f"/api/blueprints/{blueprint_id}/intent", json={**intent, "base_rev": None}
    )

    assert response.status_code == 200, response.text
    row = stored(client, blueprint_id)
    assert len(row["decision"]) == 500
    assert len(row["decision_owner"]) == 120
    assert len(row["day_end_artifact"]) == 300
    assert len(json.loads(row["evidence_json"])) == 8
    assert len(row["pack_id"]) == 64


def test_a_source_of_the_same_blueprint_is_stored(tmp_path):
    client = make_client(tmp_path)
    blueprint_id = create(client)["blueprint"]["id"]
    source = client.post(
        f"/api/blueprints/{blueprint_id}/sources",
        json={"title": "Trial close", "text": "A local source for the intent."},
    )
    assert source.status_code == 201, source.text

    response = client.put(
        f"/api/blueprints/{blueprint_id}/intent",
        json={**INTENT, "base_rev": None, "source_id": source.json()["id"]},
    )

    assert response.status_code == 200, response.text
    assert stored(client, blueprint_id)["source_id"] == source.json()["id"]


def test_a_source_from_another_blueprint_is_refused_on_update(tmp_path):
    client = make_client(tmp_path)
    blueprint_id = create(client)["blueprint"]["id"]
    other_id = create(client, title="Other board")["blueprint"]["id"]
    foreign = client.post(
        f"/api/blueprints/{other_id}/sources",
        json={"title": "Foreign", "text": "Not this board's source."},
    )
    assert foreign.status_code == 201, foreign.text
    client.put(f"/api/blueprints/{blueprint_id}/intent", json={**INTENT, "base_rev": None})

    response = client.put(
        f"/api/blueprints/{blueprint_id}/intent",
        json={**INTENT, "base_rev": 0, "source_id": foreign.json()["id"]},
    )

    assert response.status_code == 422, response.text
    assert response.json()["code"] == "invalid_reference"
    row = stored(client, blueprint_id)
    assert row["source_id"] is None
    assert row["rev"] == 0
    assert row["decision"] == INTENT["decision"]


# ---------------------------------------------------------------- the return marker


def test_the_seen_marker_is_recorded_without_touching_the_intent_or_its_revision(tmp_path):
    client = make_client(tmp_path)
    created = create(client, intent=INTENT)
    blueprint_id = created["blueprint"]["id"]
    branch_id = created["branch_id"]
    before = dict(stored(client, blueprint_id))

    response = client.put(
        f"/api/blueprints/{blueprint_id}/intent/seen",
        json={"branch_id": branch_id, "rev": 0, "run_id": "run_baseline"},
    )

    assert response.status_code == 200, response.text
    body = response.json()
    assert body["rev"] == 0
    assert body["intent"]["seen_branch_id"] == branch_id
    assert body["intent"]["seen_rev"] == 0
    assert body["intent"]["seen_run_id"] == "run_baseline"
    assert body["intent"]["seen_at"]
    after = dict(stored(client, blueprint_id))
    assert after["rev"] == before["rev"] == 0
    assert after["decision"] == before["decision"]
    assert after["evidence_json"] == before["evidence_json"]
    assert after["updated_at"] == before["updated_at"]


@pytest.mark.parametrize("branch", ["other", "missing"])
def test_the_seen_marker_refuses_a_branch_outside_the_blueprint(tmp_path, branch):
    client = make_client(tmp_path)
    first = create(client, intent=INTENT)
    other_branch = create(client, title="Other board")["branch_id"]

    response = client.put(
        f"/api/blueprints/{first['blueprint']['id']}/intent/seen",
        json={
            "branch_id": other_branch if branch == "other" else "br_missing",
            "rev": 0,
        },
    )

    assert response.status_code == 422, response.text
    assert response.json()["code"] == "invalid_reference"
    row = stored(client, first["blueprint"]["id"])
    assert row["seen_branch_id"] is None and row["seen_at"] is None


def test_the_seen_marker_is_refused_when_there_is_no_intent(tmp_path):
    client = make_client(tmp_path)
    created = create(client)
    blueprint_id = created["blueprint"]["id"]

    response = client.put(
        f"/api/blueprints/{blueprint_id}/intent/seen",
        json={"branch_id": created["branch_id"], "rev": 0},
    )

    assert response.status_code == 404
    assert response.json()["code"] == "intent_missing"
    assert stored(client, blueprint_id) is None


# ----------------------------------------------------------------- forks and cascade


def test_a_branch_fork_keeps_the_intent_because_the_blueprint_owns_it(tmp_path):
    """This build has no blueprint-level fork: POST /branches/{id}/fork creates a
    child branch inside the same blueprint, so the intent row is shared by
    construction rather than copied, and its seen marker stays as read."""
    client = make_client(tmp_path)
    created = create(client, intent=INTENT)
    blueprint_id = created["blueprint"]["id"]
    branch_id = created["branch_id"]
    seen = client.put(
        f"/api/blueprints/{blueprint_id}/intent/seen",
        json={"branch_id": branch_id, "rev": 0},
    )
    assert seen.status_code == 200, seen.text

    fork = client.post(
        f"/api/branches/{branch_id}/fork",
        json={"child_id": "br_stress", "name": "Stress", "base_rev": 0},
    )

    assert fork.status_code == 201, fork.text
    child = client.get("/api/branches/br_stress").json()
    assert child["blueprint_id"] == blueprint_id
    body = client.get(f"/api/blueprints/{blueprint_id}/intent").json()
    assert body["rev"] == 0
    assert body["intent"]["decision"] == INTENT["decision"]
    assert body["intent"]["seen_branch_id"] == branch_id
    assert table_count(client, "SELECT COUNT(*) FROM investigation_intents") == 1


def test_deleting_a_blueprint_cascades_to_its_intent_and_source(tmp_path):
    client = make_client(tmp_path)
    blueprint_id = create(client)["blueprint"]["id"]
    source = client.post(
        f"/api/blueprints/{blueprint_id}/sources",
        json={"title": "Trial close", "text": "A local source for the cascade."},
    )
    assert source.status_code == 201, source.text
    saved = client.put(
        f"/api/blueprints/{blueprint_id}/intent",
        json={**INTENT, "base_rev": None, "source_id": source.json()["id"]},
    )
    assert saved.status_code == 200, saved.text

    deleted = client.delete(f"/api/blueprints/{blueprint_id}")

    assert deleted.status_code == 200, deleted.text
    assert table_count(client, "SELECT COUNT(*) FROM investigation_intents") == 0
    assert table_count(client, "SELECT COUNT(*) FROM sources") == 0
    assert client.get(f"/api/blueprints/{blueprint_id}/intent").status_code == 404


# ----------------------------------------------------------------------- the schema


def test_a_fresh_install_has_the_intent_table_at_schema_35(tmp_path):
    client = make_client(tmp_path)
    assert SCHEMA_VERSION >= 36

    with client.app.state.database.connection() as connection:  # type: ignore[attr-defined]
        assert connection.execute("PRAGMA user_version").fetchone()[0] == SCHEMA_VERSION
        columns = {
            row[1]: row[2]
            for row in connection.execute("PRAGMA table_info(investigation_intents)")
        }
        rows = connection.execute("SELECT COUNT(*) FROM investigation_intents").fetchone()[0]

    assert set(columns) == {
        "blueprint_id",
        "path",
        "decision",
        "decision_owner",
        "evidence_json",
        "day_end_artifact",
        "start_mode",
        "pack_id",
        "source_id",
        "rev",
        "created_at",
        "updated_at",
        "seen_branch_id",
        "seen_rev",
        "seen_run_id",
        "seen_at",
    }
    assert columns["blueprint_id"] == "TEXT"
    assert columns["rev"] == "INTEGER"
    assert rows == 0


def test_a_v32_notebook_migrates_and_keeps_its_rows(tmp_path):
    path = tmp_path / "v32.db"
    connection = sqlite3.connect(path)
    connection.executescript(
        (Path(__file__).parent / "fixtures" / "schema_v1.sql").read_text(encoding="utf-8")
    )
    connection.close()
    connection = db_module.connect(path)
    try:
        for step in range(2, 33):
            db_module.apply_migration(
                connection, step, db_module.migration_script(step).read_text(encoding="utf-8")
            )
        assert connection.execute("PRAGMA user_version").fetchone()[0] == 32
        connection.execute(
            "INSERT INTO blueprints(id,title,mode) VALUES('bp_v32','Kept','business')"
        )
        connection.execute(
            """INSERT INTO branches(id,blueprint_id,name,rev,graph_json)
               VALUES('br_v32','bp_v32','Baseline',0,
                      '{"schema_version":1,"nodes":[],"edges":[]}')"""
        )
    finally:
        connection.close()

    db_module.initialize(path)

    with Database(path).connection() as read:
        assert read.execute("PRAGMA user_version").fetchone()[0] == SCHEMA_VERSION
        names = {
            row[0]
            for row in read.execute("SELECT name FROM sqlite_master WHERE type='table'")
        }
        title = read.execute("SELECT title FROM blueprints WHERE id='bp_v32'").fetchone()[0]
        intents = read.execute("SELECT COUNT(*) FROM investigation_intents").fetchone()[0]
    assert "investigation_intents" in names
    assert title == "Kept"
    assert intents == 0
