"""Transfer disclosures bind current, project-local rows; never upgrade any existing grade."""

import sqlite3

import pytest

from axiom import db as dbmod, field
from test_field import ALL, cohort, enrol, first_day, graded, make_db, transfer
from test_migration_atomicity import v1_database


def records(db, bp, branch, *, legacy=False):
    person = enrol(db, bp, cohort(db, bp)["id"], "learner", "L-01")
    day = first_day(db, bp, person["id"])
    assessment = graded(db, bp, branch, "return", "case-b", ALL)
    if legacy:
        # Rehearse a real schema-45 row. The modern API immediately reads
        # its result with the schema-46 qualification reader; a pre-migration
        # database must never call that reader to seed the legacy fixture.
        attempt = {"id": "return-before-46"}
        with db.write() as tx:
            assert tx.execute("PRAGMA user_version").fetchone()[0] == 45
            tx.execute("""INSERT INTO field_transfer_attempts (
                id,blueprint_id,enrolment_id,first_day_id,transfer_case_key,attempted_at,
                key_shown,changed_surface,changed_resource,changed_authority,latency_minutes,
                reasoning,justified_hold,protocol_assessment_id,recorded_by)
                VALUES(?,?,?,?,'case-b','2026-12-10T09:00:00Z',0,'Freight booking','Dock slots',
                       'Dispatcher',14,'Limited dock space','yes',?,'Ana')""",
                       (attempt["id"], bp, person["id"], day["id"], assessment["id"]))
    else:
        attempt = transfer(db, bp, person["id"], day["id"], assessment["id"])
    with db.connection() as tx:
        digest, = tx.execute("SELECT record_digest FROM protocol_assessments WHERE id=?", (assessment["id"],)).fetchone()
    return person["id"], dict(id="a1", blueprint_id=bp, transfer_id=attempt["id"], first_day_id=day["id"],
                              assessment_id=assessment["id"], assessment_digest=digest, assessor_key="a"*64,
                              unseen=1, blind_to_method=None, independent=1, real_evidence=0)


def insert(tx, row):
    tx.execute("""INSERT INTO field_transfer_attestations
        (id, blueprint_id, transfer_id, first_day_id, assessment_id, assessment_digest, assessor_key,
         unseen, blind_to_method, independent, real_evidence) VALUES
        (:id, :blueprint_id, :transfer_id, :first_day_id, :assessment_id, :assessment_digest, :assessor_key,
         :unseen, :blind_to_method, :independent, :real_evidence)""", row)


def test_45_to_46_no_backfill_atomic_failure_and_recovery(tmp_path):
    from axiom import store
    from axiom.graph import GraphIn
    db = dbmod.Database(v1_database(tmp_path / "synthetic.sqlite"))
    with db.connection() as tx:
        for version in range(2, 46):
            dbmod.apply_migration(tx, version, dbmod.migration_script(version).read_text(encoding="utf8"))
    root = store.create_blueprint(db, title="Portable", mode="business", graph=GraphIn(nodes=[], edges=[]))
    _, row = records(db, root["blueprint"]["id"], root["branch_id"], legacy=True)
    with db.connection() as tx:
        before = list(map(tuple, tx.execute("SELECT * FROM field_transfer_attempts")))
        assert len(before) == 1
        script = dbmod.migration_script(46).read_text(encoding="utf8")
        with pytest.raises(sqlite3.OperationalError, match="missing_column"):
            dbmod.apply_migration(tx, 46, script + "\nSELECT missing_column FROM field_transfer_attestations;")
        assert tx.execute("PRAGMA user_version").fetchone()[0] == 45
        assert tx.execute("SELECT 1 FROM sqlite_master WHERE name='field_transfer_attestations'").fetchone() is None
    db.initialize()
    with db.write() as tx:
        assert tx.execute("PRAGMA user_version").fetchone()[0] >= 46
        assert before == list(map(tuple, tx.execute("SELECT * FROM field_transfer_attempts")))
        assert not tx.execute("SELECT 1 FROM field_transfer_attestations").fetchall()
        insert(tx, row)
        assert not tx.execute("PRAGMA foreign_key_check").fetchall()


def test_names_not_stored_flags_tristate_immutable_and_scoped_cascade(tmp_path):
    db, bp, branch, _ = make_db(tmp_path)
    _, row = records(db, bp, branch)
    with db.write() as tx:
        insert(tx, row)
        saved, = tx.execute("SELECT * FROM field_transfer_attestations").fetchall()
        assert dict(saved) == {**row, "recorded_at": saved["recorded_at"]}
        assert saved["recorded_at"].endswith("Z")
        with pytest.raises(sqlite3.IntegrityError):
            insert(tx, {**row, "id": "a2"})
        for command in ("UPDATE field_transfer_attestations SET real_evidence=1",
                        "DELETE FROM field_transfer_attestations"):
            with pytest.raises(sqlite3.IntegrityError, match="immutable"):
                tx.execute(command)
        tx.execute("DELETE FROM blueprints WHERE id=?", (bp,))
        assert not tx.execute("SELECT 1 FROM field_transfer_attestations").fetchall()
        assert not tx.execute("PRAGMA foreign_key_check").fetchall()


def test_exact_current_lineage_and_no_reusable_permission(tmp_path):
    from axiom import store
    from axiom.graph import GraphIn
    db, bp, branch, _ = make_db(tmp_path)
    person, row = records(db, bp, branch)
    alt = store.create_blueprint(db, title="Unrelated", mode="business", graph=GraphIn(nodes=[], edges=[]))
    other_person, other = records(db, alt["blueprint"]["id"], alt["branch_id"])
    with db.write() as tx:
        for col in ("first_day_id", "transfer_id", "blueprint_id", "assessment_id"):
            with pytest.raises(sqlite3.IntegrityError):
                insert(tx, {**row, col: other[col]})
        for patch in ({"assessor_key": "some person's name"}, {"assessment_digest": "f"*64},
                      {"unseen": -1}, {"blind_to_method": 9}, {"independent": 2}, {"real_evidence": 0.5}):
            with pytest.raises(sqlite3.IntegrityError):
                insert(tx, {**row, **patch})
        insert(tx, row)
    fixed = first_day(db, bp, person, supersedes_id=row["first_day_id"], correction_reason="Corrected start",
                      started_at="2026-12-01T11:00:00Z")
    fixed2 = first_day(db, bp, person, supersedes_id=fixed["id"], correction_reason="Corrected again")
    with db.write() as tx:
        with pytest.raises(sqlite3.IntegrityError):
            insert(tx, {**row, "id": "stale", "first_day_id": fixed["id"]})
        insert(tx, {**row, "id": "current", "first_day_id": fixed2["id"]})
    field.record_enrolment_event(db, other_person, {"kind": "withdrew", "note": "Stop", "recorded_by": "A"})
    with db.write() as tx:
        with pytest.raises(sqlite3.IntegrityError):
            insert(tx, {**other, "id": "withdrawn"})
        assert tx.execute("SELECT count(*) FROM field_transfer_attestations").fetchone()[0] == 2


def test_replace_cannot_rewrite_declaration_even_with_sqlite_default_triggers(tmp_path):
    db, bp, branch, _ = make_db(tmp_path)
    _, row = records(db, bp, branch)
    with db.write() as tx:
        insert(tx, row)
        tx.execute("PRAGMA recursive_triggers=OFF")
        with pytest.raises(sqlite3.IntegrityError, match="immutable"):
            tx.execute("""INSERT OR REPLACE INTO field_transfer_attestations
                       SELECT id,blueprint_id,transfer_id,first_day_id,assessment_id,assessment_digest,
                              assessor_key,unseen,blind_to_method,independent,1,recorded_at
                       FROM field_transfer_attestations WHERE id='a1'""")
        assert tx.execute("SELECT real_evidence FROM field_transfer_attestations").fetchone()[0] == 0


def test_only_current_amendment_and_not_another_grade_for_same_case(tmp_path):
    from axiom import protocol
    db, bp, branch, _ = make_db(tmp_path)
    _, row = records(db, bp, branch)
    other = graded(db, bp, branch, "also-return", "case-b", ALL)
    fixed = protocol.finalize_session(db, bp, {
        "session_id": "return", "case_key": "case-b", "supersedes_id": row["assessment_id"],
        "reviewer_role": "independent", "observed_at": "2026-12-10T10:00:00Z",
        "consent": "granted", "evidence_visibility": "private", "prompts": ["Explain the decision"],
    })
    with db.write() as tx:
        for patch in ({}, {"assessment_id": other["id"], "assessment_digest": other["record_digest"]}):
            with pytest.raises(sqlite3.IntegrityError):
                insert(tx, {**row, **patch})
        insert(tx, {**row, "assessment_id": fixed["id"], "assessment_digest": fixed["record_digest"]})
        assert not tx.execute("PRAGMA foreign_key_check").fetchall()
