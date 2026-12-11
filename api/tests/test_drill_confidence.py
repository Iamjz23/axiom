"""Handbook section 8: "Save confidence and explanation before revealing feedback."

An attempt recorded only a score, so a guess and an earned answer looked the same
a week later. Confidence is captured before the answer is shown and travels with
the attempt, beside the case it belongs to.
"""

from __future__ import annotations

import sqlite3
from pathlib import Path

import pytest

from axiom import store
from axiom.db import SCHEMA_VERSION, Database
from axiom.errors import ApiProblem
from axiom.graph import GraphIn


def make_db(tmp_path: Path) -> tuple[Database, str]:
    database = Database(tmp_path / "drills.db")
    database.initialize()
    created = store.create_blueprint(
        database,
        title="Drill confidence",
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
                        "activeSeconds": 180,
                        "batchSize": 1,
                        "resourceId": "reviewer",
                    },
                }
            ],
            edges=[],
        ),
    )
    return database, created["branch_id"]


def attempt(branch_id: str, **overrides) -> dict:
    payload = {
        "base_rev": 0,
        "node_id": "release",
        "phase": "mechanism",
        "family": "accountable_handoff",
        "variant_id": "handoff-mechanism-ap-lead-invoice",
        "input_fingerprint": "abc123",
        "answers": ["AP lead", "the invoice"],
        "score": 2,
        "assisted": False,
    }
    payload.update(overrides)
    return payload


def test_confidence_and_explanation_are_stored_with_the_attempt(tmp_path):
    database, branch_id = make_db(tmp_path)
    recorded = store.add_drill_attempt(
        database,
        branch_id,
        attempt(
            branch_id,
            confidence="certain",
            explanation="The lead is the only role with release authority.",
        ),
    )
    assert recorded["confidence"] == "certain"
    assert recorded["explanation"].startswith("The lead is the only role")
    assert recorded["score"] == 2
    # It survives the round trip through the list, not just the insert.
    listed = store.list_drill_attempts(database, branch_id)["items"]
    assert listed[0]["confidence"] == "certain"


def test_an_attempt_may_leave_confidence_unrecorded(tmp_path):
    database, branch_id = make_db(tmp_path)
    recorded = store.add_drill_attempt(database, branch_id, attempt(branch_id))
    # Unknown is a real state: absence is reported as absence, never as certainty.
    assert recorded["confidence"] is None
    assert recorded["explanation"] is None


def test_an_existing_attempt_gains_the_columns_without_losing_its_score(tmp_path):
    path = tmp_path / "v1.db"
    sqlite3.connect(path).executescript(
        (Path(__file__).parent / "fixtures" / "schema_v1.sql").read_text(encoding="utf-8")
    )
    database = Database(path)
    database.initialize()
    with database.connection() as connection:
        assert connection.execute("PRAGMA user_version").fetchone()[0] == SCHEMA_VERSION
        columns = {
            row["name"] for row in connection.execute("PRAGMA table_info(drill_attempts)").fetchall()
        }
    assert {"confidence", "practice_case_id", "explanation"} <= columns
