"""UX-09 follow-up (schema 36): per-case drafts, typed practice context, evidence links,
the 'inconclusive' assessor decision, and the migration that carries older rows."""

from __future__ import annotations

import json
import sqlite3
from pathlib import Path

import pytest

from axiom import assessments, db as db_module, protocol, store
from axiom.db import SCHEMA_VERSION, Database
from axiom.errors import ApiProblem
from axiom.graph import GraphIn

FIXTURES = Path(__file__).parent / "fixtures"
RECORD = {"passed": True, "unanswered": "", "nextEvidence": "", "marks": []}


def make_db(tmp_path: Path, name: str = "practice"):
    database = Database(tmp_path / f"{name}.db")
    database.initialize()
    created = store.create_blueprint(
        database, title=name, mode="business", graph=GraphIn(nodes=[], edges=[])
    )
    blueprint_id = created["blueprint"]["id"]
    other = store.fork_branch(
        database, created["branch_id"], child_id=f"br_{name}", name="Fork", base_rev=0
    )
    return database, blueprint_id, created["branch_id"], other["id"]


def draft(case_key: str, branch_id: str, **extra) -> dict:
    return {
        "session_id": "s1",
        "case_key": case_key,
        "branch_id": branch_id,
        "answers": {"decision": f"Decision for {case_key}"},
        "marks": {"unit": True},
        "notes": {},
        "unanswered": "",
        "next_evidence": "Next export",
        "outcome": "not yet observed",
        "record": RECORD,
        "observer": "R. Okafor",
        "started_at": "2026-12-10T09:00:00Z",
        "active_ms": 125000,
        "assistance": ["told which pool"],
        "evidence_source_ids": [],
        "context": {"reviewer_role": "independent", "consent": "granted",
                    "evidence_visibility": "private", "observed_at": "2026-12-10T10:00:00Z"},
        "autosave": True,
        **extra,
    }


def finalize(case_key: str, **extra) -> dict:
    return {
        "session_id": "s1",
        "case_key": case_key,
        "reviewer_role": "independent",
        "observed_at": "2026-12-10T10:00:00Z",
        "consent": "granted",
        "evidence_visibility": "private",
        **extra,
    }


def problem(call, *args, **kwargs) -> ApiProblem:
    with pytest.raises(ApiProblem) as caught:
        call(*args, **kwargs)
    return caught.value


# ------------------------------------------------------------------ per-case drafts


def test_each_case_keeps_its_own_draft_and_never_shows_another_cases_answers(tmp_path):
    database, bp, branch_a, branch_b = make_db(tmp_path)
    case_a, case_b = f"{bp}:{branch_a}", f"{bp}:{branch_b}"
    a = protocol.save_session(database, bp, draft(case_a, branch_a))
    b = protocol.save_session(database, bp, draft(case_b, branch_b, answers={"decision": "B only"}))
    assert a["id"] != b["id"] and a["case_key"] == case_a and b["case_key"] == case_b

    got_a = protocol.get_session(database, bp, "s1", case_a)["session"]
    got_b = protocol.get_session(database, bp, "s1", case_b)["session"]
    assert got_a["answers"]["decision"] == f"Decision for {case_a}"
    assert got_b["answers"]["decision"] == "B only"
    assert protocol.get_session(database, bp, "s1", f"{bp}:nowhere")["session"] is None

    # Finalizing case A leaves case B's draft untouched and refuses A's draft for B.
    protocol.finalize_session(database, bp, finalize(case_a))
    assert [i["case_key"] for i in protocol.list_assessments(database, bp, {})["items"]] == [case_a]
    refused = problem(protocol.finalize_session, database, bp, finalize(f"{bp}:nowhere"))
    assert (refused.status, refused.code) == (404, "no_draft")

    # Cancelling one case's draft does not cancel the other's.
    protocol.cancel_draft(database, bp, "s1", case_a)
    assert protocol.get_session(database, bp, "s1", case_a)["session"]["draft_state"] == "cancelled"
    assert protocol.get_session(database, bp, "s1", case_b)["session"]["draft_state"] == "open"
    assert protocol.get_session(database, bp, "s1", case_b)["session"]["record"] is not None


# ------------------------------------------------------------ typed practice context


def test_the_practice_context_is_typed_validated_and_covered_by_the_score_digest(tmp_path):
    database, bp, branch, _ = make_db(tmp_path)
    case = f"{bp}:{branch}"
    mine = store.add_source(database, bp, title="Estimator profile", text="Approval is required.")
    saved = protocol.save_session(
        database, bp, draft(case, branch, evidence_source_ids=[mine["id"], mine["id"]])
    )
    practice = saved["practice"]
    assert practice["typed"] is True
    assert (practice["observer"], practice["active_ms"]) == ("R. Okafor", 125000)
    assert practice["started_at"] == "2026-12-10T09:00:00Z"
    assert practice["assistance"] == ["told which pool"]
    assert practice["evidence"] == [
        {"source_id": mine["id"], "version": mine["version"], "title": "Estimator profile"}
    ]
    assert saved["context"]["reviewer_role"] == "independent"
    assert saved["record"] is not None and saved["record_stale"] is False

    # A source of another notebook, or none, is refused before anything is written.
    other_db_bp = store.create_blueprint(
        database, title="Other", mode="business", graph=GraphIn(nodes=[], edges=[])
    )["blueprint"]["id"]
    foreign = store.add_source(database, other_db_bp, title="Foreign", text="Not yours.")
    bad = problem(
        protocol.save_session, database, bp,
        draft(case, branch, evidence_source_ids=[foreign["id"]], expected_version=saved["version"]),
    )
    assert (bad.status, bad.code) == (422, "invalid_reference")
    ghost = problem(
        protocol.save_session, database, bp,
        draft(case, branch, evidence_source_ids=["src_missing"], expected_version=saved["version"]),
    )
    assert ghost.code == "invalid_reference"
    assert problem(
        protocol.save_session, database, bp,
        draft(case, branch, active_ms=-1, expected_version=saved["version"]),
    ).code in {"invalid_practice"}
    assert protocol.get_session(database, bp, "s1", case)["session"]["version"] == saved["version"]

    # Editing the observer behind the panel's back makes the score stale, as an answer does.
    with database.write() as connection:
        connection.execute("UPDATE protocol_sessions SET observer='Someone else' WHERE id=?", (saved["id"],))
    stale = protocol.get_session(database, bp, "s1", case)["session"]
    assert stale["record"] is None and stale["record_stale"] is True
    with database.write() as connection:
        connection.execute("UPDATE protocol_sessions SET observer='R. Okafor' WHERE id=?", (saved["id"],))
        connection.execute("DELETE FROM protocol_draft_evidence WHERE protocol_session_id=?", (saved["id"],))
    assert protocol.get_session(database, bp, "s1", case)["session"]["record_stale"] is True


def test_finalizing_freezes_the_typed_practice_and_its_evidence_links(tmp_path):
    database, bp, branch, _ = make_db(tmp_path)
    case = f"{bp}:{branch}"
    source = store.add_source(database, bp, title="Estimator profile", text="Approval is required.")
    protocol.save_session(database, bp, draft(case, branch, evidence_source_ids=[source["id"]]))
    made = protocol.finalize_session(database, bp, finalize(case, request_key="k1"))
    assert made["practice"] == {
        "typed": True,
        "observer": "R. Okafor",
        "started_at": "2026-12-10T09:00:00Z",
        "active_ms": 125000,
        "assistance": ["told which pool"],
        "evidence": [{"source_id": source["id"], "version": source["version"], "title": "Estimator profile"}],
    }
    assert made["prompts"] == ["told which pool"]
    # The retry returns the one record with its links, not a second one.
    again = protocol.finalize_session(database, bp, finalize(case, request_key="k1"))
    assert again["id"] == made["id"]
    with database.connection() as connection:
        assert connection.execute("SELECT COUNT(*) FROM protocol_assessments").fetchone()[0] == 1
        assert connection.execute("SELECT COUNT(*) FROM protocol_assessment_evidence").fetchone()[0] == 1
    # Later edits to the draft do not reach the finalized record; the links are append-only.
    session = protocol.get_session(database, bp, "s1", case)["session"]
    protocol.save_session(
        database, bp,
        draft(case, branch, observer="Changed later", evidence_source_ids=[], record=None,
              expected_version=session["version"]),
    )
    kept = protocol.list_assessments(database, bp, {})["items"][0]
    assert kept["practice"]["observer"] == "R. Okafor" and len(kept["practice"]["evidence"]) == 1
    for statement in (
        "UPDATE protocol_assessment_evidence SET source_title='x'",
        "DELETE FROM protocol_assessment_evidence",
        "UPDATE protocol_assessments SET observer='x'",
    ):
        with pytest.raises(sqlite3.IntegrityError, match="append-only"):
            with database.write() as connection:
                connection.execute(statement)


def test_a_finalize_retry_after_an_autosave_returns_the_same_assessment(tmp_path):
    """R4-2: a lost response followed by a branch save is a replay, not a different assessment."""
    database, bp, branch, _ = make_db(tmp_path)
    case = f"{bp}:{branch}"
    protocol.save_session(database, bp, draft(case, branch))
    made = protocol.finalize_session(database, bp, finalize(case, request_key="k1"))
    with database.connection() as connection:
        row = connection.execute("SELECT rev FROM branches WHERE id=?", (branch,)).fetchone()
    store.save_branch(database, branch, row["rev"], GraphIn(nodes=[], edges=[]))
    again = protocol.finalize_session(database, bp, finalize(case, request_key="k1"))
    assert again["id"] == made["id"]
    with database.connection() as connection:
        assert connection.execute("SELECT COUNT(*) FROM protocol_assessments").fetchone()[0] == 1
    # A genuinely different body under the same key is still refused.
    other = problem(
        protocol.finalize_session, database, bp, finalize(case, request_key="k1", observed_at="2026-12-10T11:00:00Z")
    )
    assert (other.status, other.code) == (409, "request_key_reuse")


def test_the_assessor_may_decide_inconclusive_and_it_is_not_a_pass(tmp_path):
    database, bp, branch, _ = make_db(tmp_path)
    created = assessments.create_assessment(
        database, bp,
        {"session_id": "s", "case_key": "c", "question": "q", "answer": "serves",
         "learner": "Lena Learner", "score": 4, "branch_id": branch},
    )
    view = assessments.assess(
        database, created["id"], {"assessor": "Ravi", "decision": "inconclusive", "note": "Not enough evidence."}
    )
    assert view["assessor_decision"] == "inconclusive"
    assert view["decisions"][0]["independence"] == "checked"
    refused = problem(assessments.assess, database, created["id"], {"assessor": "Ravi", "decision": "maybe"})
    assert refused.code == "invalid_assessor"
    later = assessments.assess(database, created["id"], {"assessor": "Ravi", "decision": "accepted"})
    assert [d["decision"] for d in later["decisions"]] == ["inconclusive", "accepted"]
    assert later["decisions"][1]["supersedes_decision_id"] == later["decisions"][0]["id"]


# -------------------------------------------------------------------- the migration


def v35_database(path: Path) -> sqlite3.Connection:
    connection = sqlite3.connect(path)
    connection.executescript((FIXTURES / "schema_v1.sql").read_text(encoding="utf-8"))
    connection.close()
    connection = db_module.connect(path)
    for step in range(2, 36):
        db_module.apply_migration(
            connection, step, db_module.migration_script(step).read_text(encoding="utf-8")
        )
    return connection


def test_schema_36_keeps_every_older_row_readable_without_inventing_practice(tmp_path):
    path = tmp_path / "v35.db"
    connection = v35_database(path)
    assert connection.execute("PRAGMA user_version").fetchone()[0] == 35
    connection.execute("INSERT INTO blueprints(id,title,mode) VALUES('bp','Kept','business')")
    connection.execute("INSERT INTO branches(id,blueprint_id,name,rev,graph_json) VALUES('br','bp','Base',0,'{\"schema_version\":1,\"nodes\":[],\"edges\":[]}')")
    legacy_practice = json.dumps(
        {"started_at": "2026-12-09T09:00:00.000Z", "active_ms": 90000, "assistance": ["a hint"],
         "observer": "R. Okafor", "evidence": [{"id": "src_old", "title": "Old source", "version": 1}],
         "amends": None}
    )
    answers = json.dumps({"decision": "Old decision", "__practice": legacy_practice})
    digest = protocol._input_digest(json.loads(answers), {"unit": True}, {}, "", "")
    connection.execute(
        """INSERT INTO protocol_sessions(id,blueprint_id,branch_id,session_id,answers_json,marks_json,
             record_json,record_digest,context_json,version)
           VALUES('prt_old','bp','br','s',?,?,?,?,?,3)""",
        (answers, '{"unit":true}', json.dumps(RECORD), digest,
         json.dumps({"reviewer_role": "operator", "case_key": "bp:br"})),
    )
    connection.execute(
        """INSERT INTO protocol_sessions(id,blueprint_id,session_id,answers_json)
           VALUES('prt_bare','bp','s2','{}')"""
    )
    connection.execute(
        """INSERT INTO protocol_assessments(id,blueprint_id,protocol_session_id,session_id,branch_id,
             branch_revision,case_key,reviewer_role,observed_at,prompts_json,rubric_version,consent,
             evidence_visibility,answers_json,marks_json,notes_json,unanswered,next_evidence,outcome,
             record_json,record_digest)
           VALUES('pas_old','bp','prt_old','s','br',0,'bp:br','operator','2026-12-09T10:00:00Z','["a hint"]',
             'axiom-protocol/1','granted','private',?,'{}','{}','','','declined',?,?)""",
        (answers, json.dumps(RECORD), digest),
    )
    connection.execute(
        """INSERT INTO assessments(id,blueprint_id,session_id,case_key,question,answer,first_answer,
             score,first_score,learner) VALUES('asm_old','bp','s','c','q','serves','serves',4,4,'Lena')"""
    )
    connection.execute(
        """INSERT INTO assessor_decisions(id,blueprint_id,assessment_id,assessment_version,assessor,
             decision,independence,recorded_at)
           VALUES('adec_1','bp','asm_old',1,'Ravi','rejected','checked','2026-12-09T11:00:00Z')"""
    )
    connection.close()

    db_module.initialize(path)
    database = Database(path)
    with database.connection() as check:
        assert check.execute("PRAGMA user_version").fetchone()[0] == SCHEMA_VERSION
        assert check.execute("PRAGMA foreign_key_check").fetchall() == []
        assert check.execute("PRAGMA foreign_keys").fetchone()[0] == 1
        assert check.execute("PRAGMA integrity_check").fetchone()[0] == "ok"
        # Nothing was copied into the typed columns on the old row's behalf.
        row = check.execute("SELECT * FROM protocol_sessions WHERE id='prt_old'").fetchone()
        assert (row["practice_typed"], row["observer"], row["started_at"], row["active_ms"]) == (0, None, None, 0)
        assert row["case_key"] == "bp:br" and row["version"] == 3
        assert check.execute("SELECT case_key FROM protocol_sessions WHERE id='prt_bare'").fetchone()[0] == "bp:baseline"

    legacy = protocol.get_session(database, "bp", "s", "bp:br")["session"]
    assert legacy["record_stale"] is False and legacy["record"] is not None  # its digest still holds
    assert legacy["practice"] == {
        "typed": False, "observer": "R. Okafor", "started_at": "2026-12-09T09:00:00.000Z",
        "active_ms": 90000, "assistance": ["a hint"],
        "evidence": [{"source_id": "src_old", "version": 1, "title": "Old source"}],
    }
    assert legacy["answers"]["decision"] == "Old decision"
    [old] = protocol.list_assessments(database, "bp", {})["items"]
    assert old["practice"]["typed"] is False and old["practice"]["observer"] == "R. Okafor"
    assert old["prompts"] == ["a hint"]
    bare = protocol.get_session(database, "bp", "s2")["session"]
    assert bare["practice"]["observer"] == "" and bare["practice"]["evidence"] == []

    # The decision history survived the rebuild, and its new value is admitted.
    view = assessments.list_assessments(database, "bp", {})["items"][0]
    assert [d["decision"] for d in view["decisions"]] == ["rejected"]
    view = assessments.assess(database, "asm_old", {"assessor": "Sam", "decision": "inconclusive"})
    assert [d["decision"] for d in view["decisions"]] == ["rejected", "inconclusive"]

    # Saving the old draft through the typed API upgrades it in place, once.
    saved = protocol.save_session(
        database, "bp",
        {"session_id": "s", "case_key": "bp:br", "branch_id": "br", "answers": {"decision": "Old decision"},
         "marks": {"unit": True}, "observer": "R. Okafor", "assistance": ["a hint"],
         "expected_version": 3, "record": RECORD},
    )
    assert saved["id"] == "prt_old" and saved["version"] == 4 and saved["practice"]["typed"] is True
    with database.connection() as check:
        assert check.execute("SELECT COUNT(*) FROM protocol_sessions WHERE session_id='s'").fetchone()[0] == 1
        assert check.execute("SELECT COUNT(*) FROM protocol_assessments").fetchone()[0] == 1


def test_a_failing_schema_36_restores_foreign_keys_and_leaves_schema_35_intact(tmp_path):
    import shutil

    directory = tmp_path / "migrations"
    shutil.copytree(db_module.MIGRATIONS_DIR, directory)
    script = next(directory.glob("036_*.sql"))
    statements = db_module.split_statements(script.read_text(encoding="utf-8"))
    broken = statements[:3] + ["INSERT INTO no_such_table_36 VALUES (1);"] + statements[3:]
    script.write_text("\n".join(broken) + "\n", encoding="utf-8")
    path = tmp_path / "victim.db"
    v35_database(path).close()
    before = sqlite3.connect(path)
    schema_before = before.execute("SELECT type,name,sql FROM sqlite_master ORDER BY name").fetchall()
    before.close()

    with pytest.raises(sqlite3.OperationalError, match="no_such_table_36"):
        db_module.initialize(path, directory)
    after = sqlite3.connect(path)
    assert after.execute("PRAGMA user_version").fetchone()[0] == 35
    assert after.execute("SELECT type,name,sql FROM sqlite_master ORDER BY name").fetchall() == schema_before
    after.close()
    # The runner turned enforcement back on for the connection it used.
    connection = db_module.connect(path)
    with pytest.raises(sqlite3.OperationalError, match="no_such_table_36"):
        db_module.apply_migration(connection, 36, script.read_text(encoding="utf-8"))
    assert connection.execute("PRAGMA foreign_keys").fetchone()[0] == 1
    connection.close()


def test_a_migration_that_leaves_a_foreign_key_violation_is_rolled_back(tmp_path):
    path = tmp_path / "fk.db"
    connection = v35_database(path)
    graph = '{"schema_version":1,"nodes":[],"edges":[]}'
    script = (
        "-- axiom: foreign_keys=off\n"
        "INSERT INTO branches(id,blueprint_id,name,rev,graph_json) "
        f"VALUES('x','no_bp','n',0,'{graph}');\n"
    )
    with pytest.raises(RuntimeError, match="foreign-key violation"):
        db_module.apply_migration(connection, 36, script)
    assert connection.execute("PRAGMA user_version").fetchone()[0] == 35
    assert connection.execute("SELECT COUNT(*) FROM branches WHERE id='x'").fetchone()[0] == 0
    assert connection.execute("PRAGMA foreign_keys").fetchone()[0] == 1
    connection.close()


def test_finalize_session_preserves_draft_assistance_when_prompts_is_also_passed(tmp_path):
    database, bp, branch, _ = make_db(tmp_path)
    case_key = f"{bp}:{branch}"
    protocol.save_session(
        database,
        bp,
        draft(case_key, branch, assistance=["named the bottleneck", "gave one formula"]),
    )
    saved = protocol.finalize_session(
        database,
        bp,
        finalize(case_key, prompts=["reviewer-only prompt"]),
    )
    expected_assistance = [
        "named the bottleneck",
        "gave one formula",
        "reviewer-only prompt",
    ]
    assert saved["practice"]["assistance"] == expected_assistance
    assert saved["prompts"] == expected_assistance
