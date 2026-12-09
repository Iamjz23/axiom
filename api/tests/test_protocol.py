"""F09: the field protocol is a persisted session, not transient panel state."""

from __future__ import annotations

from pathlib import Path

import pytest

from axiom import protocol, store
from axiom.db import Database
from axiom.errors import ApiProblem
from axiom.graph import GraphIn


def make_db(tmp_path: Path, title: str = "Protocol") -> tuple[Database, str, str]:
    database = Database(tmp_path / f"{title}.db")
    database.initialize()
    created = store.create_blueprint(
        database, title=title, mode="business", graph=GraphIn(nodes=[], edges=[])
    )
    return database, created["blueprint"]["id"], created["branch_id"]


def session(**overrides):
    return {
        "session_id": "session-1",
        "branch_id": None,
        "answers": {"decision": "One real decision", "cases": "An ordinary case and a hold"},
        "marks": {"unit": True, "constraint": True},
        "notes": {"constraint": "Named the reviewer pool."},
        "unanswered": "The scaled cohort",
        "next_evidence": "The export for the next week",
        "outcome": "paid pilot proposed",
        "record": {"passed": True, "unanswered": "", "nextEvidence": "", "marks": []},
        **overrides,
    }


def test_a_protocol_session_round_trips_and_updates_in_place(tmp_path):
    database, blueprint_id, branch_id = make_db(tmp_path)
    saved = protocol.save_session(database, blueprint_id, session(branch_id=branch_id))
    assert saved["answers"]["decision"] == "One real decision"
    assert saved["marks"]["constraint"] is True
    assert saved["notes"]["constraint"].startswith("Named")
    assert saved["record"]["passed"] is True

    updated = protocol.save_session(
        database,
        blueprint_id,
        session(
            answers={"decision": "A different decision"},
            marks={"unit": True},
            outcome="declined",
            record=None,
            branch_id=None,
            expected_version=saved["version"],
        ),
    )
    assert updated["id"] == saved["id"]
    assert updated["version"] == 2
    assert updated["answers"] == {"decision": "A different decision"}
    assert updated["outcome"] == "declined"
    assert updated["record"] is None
    # An omitted branch keeps the stored one rather than erasing it.
    assert updated["branch_id"] == branch_id

    loaded = protocol.get_session(database, blueprint_id, "session-1")["session"]
    assert loaded["id"] == saved["id"]
    assert loaded["answers"]["decision"] == "A different decision"


def test_sessions_are_isolated_by_notebook_and_missing_ones_are_null(tmp_path):
    database, first, _ = make_db(tmp_path, "First")
    second = store.create_blueprint(
        database, title="Second", mode="business", graph=GraphIn(nodes=[], edges=[])
    )["blueprint"]["id"]
    protocol.save_session(database, first, session())
    assert protocol.get_session(database, second, "session-1")["session"] is None
    assert protocol.get_session(database, first, "other")["session"] is None


def test_a_protocol_session_needs_an_id(tmp_path):
    database, blueprint_id, _ = make_db(tmp_path)
    with pytest.raises(ApiProblem) as missing:
        protocol.save_session(database, blueprint_id, session(session_id="  "))
    assert missing.value.code == "invalid_session"

def test_a_save_must_name_the_version_it_read(tmp_path):
    """F09 follow-up: two tabs cannot silently overwrite each other."""
    database, blueprint_id, _ = make_db(tmp_path)
    saved = protocol.save_session(database, blueprint_id, session())
    protocol.save_session(
        database,
        blueprint_id,
        session(answers={"decision": "First tab"}, expected_version=saved["version"]),
    )
    with pytest.raises(ApiProblem) as stale:
        protocol.save_session(
            database,
            blueprint_id,
            session(answers={"decision": "Second tab"}, expected_version=saved["version"]),
        )
    assert stale.value.code == "conflict"
    with pytest.raises(ApiProblem) as unnamed:
        protocol.save_session(database, blueprint_id, session(answers={"decision": "No version"}))
    assert unnamed.value.code == "invalid_version"


def test_the_record_is_bound_to_the_answers_it_scored(tmp_path):
    """A scored record cannot sit beside rewritten answers."""
    database, blueprint_id, _ = make_db(tmp_path)
    saved = protocol.save_session(database, blueprint_id, session())
    assert saved["record"] is not None
    assert saved["record_stale"] is False

    # Simulate an edit that bypassed the panel's invalidation.
    with database.write() as connection:
        connection.execute(
            "UPDATE protocol_sessions SET answers_json=? WHERE id=?",
            ('{"decision": "rewritten"}', saved["id"]),
        )
    stale = protocol.get_session(database, blueprint_id, "session-1")["session"]
    assert stale["record"] is None
    assert stale["record_stale"] is True


def test_the_record_outcome_and_session_id_are_validated(tmp_path):
    database, blueprint_id, _ = make_db(tmp_path)
    with pytest.raises(ApiProblem) as bad_record:
        protocol.save_session(database, blueprint_id, session(record={}))
    assert bad_record.value.code == "invalid_record"
    with pytest.raises(ApiProblem) as bad_outcome:
        protocol.save_session(database, blueprint_id, session(outcome="industry mastered"))
    assert bad_outcome.value.code == "invalid_outcome"
    with pytest.raises(ApiProblem) as empty:
        protocol.get_session(database, blueprint_id, "")
    assert empty.value.code == "invalid_session"
    with pytest.raises(ApiProblem) as missing_notebook:
        protocol.get_session(database, "bp-missing", "session-1")
    assert missing_notebook.value.code == "not_found"
