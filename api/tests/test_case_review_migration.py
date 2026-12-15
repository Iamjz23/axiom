"""Rehearse schema 48 only on a synthetic, populated 47 and its backups."""
import sqlite3
import pytest
from fastapi.testclient import TestClient

from axiom import db
from axiom.config import Settings
from axiom.main import create_app
from tests.test_case_receipt import read
from tests.test_case_reviews import mapped, command, query
from tests.test_migration_atomicity import v1_database, objects, user_version


def test_prior_database_rollback_every_statement_and_restore(tmp_path, monkeypatch):
    settings = Settings.for_test(tmp_path)
    path = settings.db_path
    path.parent.mkdir(parents=True, exist_ok=True)
    v1_database(path)
    with db.Database(path).connection() as tx:
        for target in range(2, 48):
            db.apply_migration(tx, target, db.migration_script(target).read_text(encoding="utf8"))
    with monkeypatch.context() as prior:
        prior.setattr(db, "SCHEMA_VERSION", 47)
        with TestClient(create_app(settings)) as c:
            case, packet, url = mapped(c)
    backup = tmp_path / "pre.db"
    restored = tmp_path / "restored.db"
    with db.Database(path).connection() as tx, db.Database(backup).connection() as pre:
        tx.backup(pre)
        statements = db.split_statements(db.migration_script(48).read_text(encoding="utf8"))
        for index in range(1, len(statements) + 1):
            broken = "\n".join(statements[:index]) + "\nSELECT missing_column FROM case_reviews;"
            with pytest.raises(sqlite3.OperationalError, match="missing_column"):
                db.apply_migration(tx, 48, broken)
            assert not tx.in_transaction and user_version(path) == 47
            assert objects(path) == objects(backup)
            assert list(tx.iterdump()) == list(pre.iterdump())
    with TestClient(create_app(settings)) as c:
        assert user_version(path) == 48
        assert read(c, case) == packet
        assert c.get(url, params=query(packet)).json()["review_head"] is None
        ack = c.post(url, json=command(packet)).json()
        assert ack["review_head"]
        with c.app.state.database.connection() as tx, db.Database(restored).connection() as post:
            tx.backup(post)
    fresh = tmp_path / "fresh.db"
    db.initialize(fresh)
    for file in (fresh, path, restored, backup):
        with db.Database(file).connection() as tx:
            assert not tx.execute("PRAGMA foreign_key_check").fetchall()
            assert tx.execute("PRAGMA integrity_check").fetchone()[0] == "ok"
            if file != backup:
                assert {k: v for k, v in objects(file).items() if "case_review" in k[1]} == {
                    k: v for k, v in objects(fresh).items() if "case_review" in k[1]}
    with monkeypatch.context() as prior:
        prior.setattr(db, "SCHEMA_VERSION", 47)
        before = restored.read_bytes()
        with pytest.raises(RuntimeError, match="newer build"):
            db.initialize(restored)
        assert before == restored.read_bytes() and user_version(backup) == 47
    app = create_app(settings)
    app.state.database = db.Database(restored)
    with TestClient(app) as c:
        assert c.get(url, params=query(packet)).json() == ack
        assert c.post(url, json=command(packet)).json() == ack
