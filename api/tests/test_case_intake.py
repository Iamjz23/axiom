"""Private case intake, durable span ownership, and no unsolicited egress."""

import hashlib
import json
import sqlite3
from concurrent.futures import ThreadPoolExecutor

from fastapi.testclient import TestClient
import pytest

from axiom import db as dbmod, store
from axiom.config import Settings
from axiom.main import create_app


BODY = {"title": "Private rehearsal", "text": "  Q-900 \U0001f9fe\nSent 15:58\r\nReceived 16:02\nNOT A QUOTE ", "command_id": "a" * 32}


@pytest.fixture
def client(tmp_path):
    with TestClient(create_app(Settings.for_test(tmp_path))) as c:
        yield c


def new(c, **kw):
    response = c.post("/api/case-intake", json={**BODY, **kw})
    assert response.status_code == 201, response.text
    assert response.headers["Cache-Control"] == "no-store"
    return response.json()


def test_intake_retries_exact_bytes_once_without_graph_facts(client):
    first = new(client)
    assert first == new(client)
    assert first["blueprint"]["mode"] == "workflow" and first["rev"] == 0
    source = client.get("/api/sources/" + first["source_id"]).json()
    assert source["share_scope"] == "private" and source["source_type"] == "case_record"
    assert source["text"] == BODY["text"]
    assert source["sha256"] == first["source_sha256"] == hashlib.sha256(BODY["text"].encode()).hexdigest()
    assert "Q-900" not in json.dumps(first)
    graph = client.get("/api/branches/" + first["branch_id"]).json()["graph"]
    assert len(graph["nodes"]) == 1 and not graph["edges"]
    only = graph["nodes"][0]
    assert only["id"] == first["target_id"]
    assert only["data"]["family"] == "process" and only["data"].get("activeSeconds") is None
    assert "Q-900" not in json.dumps(graph)
    for key, value in (("title", "Another project"), ("text", BODY["text"].strip())):
        res = client.post("/api/case-intake",json={**BODY,key:value})
        assert res.status_code == 409 and "Q-900" not in res.text
    with client.app.state.database.connection() as tx:
        for table in ("blueprints", "branches", "sources", "case_intakes"):
            assert tx.execute("SELECT count(*) FROM " + table).fetchone()[0] == 1
        assert tx.execute("SELECT count(*) FROM ai_runs").fetchone()[0] == 0


@pytest.mark.parametrize("bad", [
    {"title":"  "}, {"title":"a"*121}, {"command_id":"F"*32},
    {"text":"\n "}, {"text":"x"*200001}, {"text":"x\u0000y"}, {"verdict":"Q-900"},
    {"source_id":"src_not_owned"}, {"share_scope":"shareable"}, {"text":None},
])
def test_invalid_intake_is_nonreflecting_and_atomic(client,bad):
    response=client.post("/api/case-intake",json={**BODY,**bad})
    assert response.status_code==422 and response.headers["cache-control"]=="no-store"
    assert "Q-900" not in response.text and "Private rehearsal" not in response.text
    with client.app.state.database.connection() as tx:
        assert tx.execute("SELECT count(*) FROM blueprints").fetchone()[0] == 0


def test_intake_failure_rolls_back_every_record(client,monkeypatch):
    insert=store.add_source
    def fail(*a,**k):
        insert(*a,**k)
        raise RuntimeError("test loss after source insert")
    with monkeypatch.context() as m:
        m.setattr(store,"add_source",fail)
        with pytest.raises(RuntimeError,match="test loss"):
            new(client)
    with client.app.state.database.connection() as tx:
        for table in ("blueprints", "branches", "sources", "case_intakes"):
            assert tx.execute("SELECT count(*) FROM " + table).fetchone()[0] == 0
    new(client)


def test_concurrent_intake_cannot_create_two_projects(client):
    with ThreadPoolExecutor(max_workers=2) as pool:
        first,second = list(pool.map(lambda _:new(client), range(2)))
    assert first == second
    assert len(client.get("/api/blueprints").json()["items"]) == 1


def test_schema46_data_survives_atomic_upgrade_and_failed_migration(tmp_path):
    from test_migration_atomicity import v1_database
    database = dbmod.Database(v1_database(tmp_path / "before.db"))
    with database.connection() as tx:
        for version in range(2,47):
            dbmod.apply_migration(tx,version,dbmod.migration_script(version).read_text(encoding="utf8"))
        tx.execute("INSERT INTO blueprints(id,title,mode) VALUES('old','Before','workflow')")
        tx.commit()
        migration=dbmod.migration_script(47).read_text(encoding="utf8")
        with pytest.raises(sqlite3.OperationalError):
            dbmod.apply_migration(tx,47,migration+"\nSELECT missing_column FROM case_intakes;")
        assert tx.execute("pragma user_version").fetchone()[0] == 46
        assert not tx.execute("SELECT 1 FROM sqlite_schema WHERE name='case_intakes'").fetchone()
        dbmod.apply_migration(tx,47,migration)
        assert tx.execute("SELECT title FROM blueprints").fetchone()[0] == "Before"
        assert not tx.execute("SELECT 1 FROM case_intakes").fetchone()
        assert not tx.execute("PRAGMA foreign_key_check").fetchall()
