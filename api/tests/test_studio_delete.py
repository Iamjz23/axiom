"""Only explicit project deletion may remove local stress and synthesis records."""

import sqlite3

import pytest

from axiom import store
from test_probes import CAP, body
from test_studio import branch, client, packet, post
from test_synthesis import candidate, ghost


def project(client, key, *, pin=True, lineage=True):
    bp, root = post(client, packet())
    if lineage:
        proposal = candidate(branch(client, root), ghost(), child=key)
        assert client.post(f"/api/branches/{root}/fork", json=proposal).status_code == 201
    if pin:
        where = key if lineage else root
        assert client.post(f"/api/branches/{where}/probes", json=body(CAP)).status_code == 201
    return bp, root


def snapshot(client, bp):
    with client.app.state.database.connection() as db:
        assert not db.execute("PRAGMA foreign_key_check").fetchall()
        return {
            table: [tuple(row) for row in db.execute(f"SELECT * FROM {table} WHERE blueprint_id=? ORDER BY rowid", (bp,))]
            for table in ("branches", "studio_imports", "synthesis_lineage", "probe_pins")
        }


@pytest.mark.parametrize(("pin", "lineage"), [(True, False), (False, True), (True, True)])
def test_explicit_project_delete_is_scoped_and_preserves_the_other_project(client, pin, lineage):
    bp, _ = project(client, "erase-child", pin=pin, lineage=lineage)
    survivor, _ = project(client, "untouched-child")
    before = snapshot(client, survivor)
    assert all(before.values())
    if lineage:
        # A branch-only action may not discard either form of saved history.
        response = client.delete("/api/branches/erase-child?base_rev=0")
        assert response.status_code == 409 and response.json()["code"] == "branch_has_history"
    result = client.delete(f"/api/blueprints/{bp}")
    assert result.status_code == 200 and result.json() == {"deleted": bp}
    assert not any(snapshot(client, bp).values())
    assert snapshot(client, survivor) == before
    assert client.delete(f"/api/blueprints/{bp}").status_code == 404
    assert snapshot(client, survivor) == before


def test_failed_project_delete_rolls_back_both_kinds_of_history(client):
    bp, _ = project(client, "blocked-child")
    before = snapshot(client, bp)
    database = client.app.state.database
    with database.write() as tx:
        tx.execute("""
            CREATE TRIGGER deletion_interrupted BEFORE DELETE ON blueprints BEGIN
              SELECT RAISE(ABORT, 'fixture stops project removal');
            END
        """)
    with pytest.raises(sqlite3.IntegrityError, match="fixture stops project removal"):
        store.delete_blueprint(database, bp)
    assert snapshot(client, bp) == before
