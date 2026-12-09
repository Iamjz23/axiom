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
        "branch_id": "branch-1",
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
    database, blueprint_id, _ = make_db(tmp_path)
    saved = protocol.save_session(database, blueprint_id, session())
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
        ),
    )
    assert updated["id"] == saved["id"]
    assert updated["answers"] == {"decision": "A different decision"}
    assert updated["outcome"] == "declined"
    assert updated["record"] is None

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
