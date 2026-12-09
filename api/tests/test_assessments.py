"""M7.1: an assessment belongs to its case and session.

Close, reload, open another case, return and amend: each case's original answer,
selected outcome and score stay attributable to that case, the rubric version and
revision are recorded, help used and follow-up are kept, and an independent
assessor decision never rewrites the learner's record.
"""

from __future__ import annotations

from pathlib import Path

import pytest

from axiom import assessments, store
from axiom.db import Database
from axiom.errors import ApiProblem
from axiom.graph import GraphIn


def make_db(tmp_path: Path) -> tuple[Database, str, str]:
    database = Database(tmp_path / "assessments.db")
    database.initialize()
    created = store.create_blueprint(
        database, title="Learning", mode="business", graph=GraphIn(nodes=[], edges=[])
    )
    return database, created["blueprint"]["id"], created["branch_id"]


def assessment(**overrides):
    return {
        "session_id": "session-1",
        "case_key": "case-a",
        "question": "At 10 orders, can this saved route serve them?",
        "answer": "serves",
        "answer_label": "Yes — the route serves 10 orders",
        "outcome_selected": "served",
        "score": 4,
        "binding_correct": True,
        "revision": 3,
        "help_used": ["calculator"],
        "follow_up": "pending",
        **overrides,
    }


def test_each_case_keeps_its_own_answer_outcome_and_score(tmp_path):
    database, blueprint_id, _ = make_db(tmp_path)
    first = assessments.create_assessment(database, blueprint_id, assessment())
    second = assessments.create_assessment(
        database,
        blueprint_id,
        assessment(
            case_key="case-b",
            question="At 6 exceptions, can this saved route serve them?",
            answer="short",
            answer_label="No — fewer than 6 exceptions fit",
            outcome_selected="short",
            score=2,
            binding_correct=False,
            revision=1,
            help_used=[],
        ),
    )
    assert first["rubric_version"] == "axiom-predict/1"
    assert first["rubric_criteria"][1] == "names the binding constraint"
    assert first["revision"] == 3

    listed = assessments.list_assessments(database, blueprint_id, {"session_id": "session-1"})
    assert listed["counts"]["assessed"] == 2
    assert listed["counts"]["score_4_or_more"] == 1
    assert listed["counts"]["binding_correct"] == 1
    assert listed["counts"]["help_used"] == 1
    assert listed["counts"]["follow_up"]["pending"] == 2

    case_a = assessments.list_assessments(database, blueprint_id, {"case_key": "case-a"})
    assert [item["id"] for item in case_a["items"]] == [first["id"]]
    assert case_a["items"][0]["answer"] == "serves"
    assert case_a["items"][0]["score"] == 4
    case_b = assessments.list_assessments(database, blueprint_id, {"case_key": "case-b"})
    assert case_b["items"][0]["answer"] == "short"
    assert case_b["items"][0]["score"] == 2
    assert second["case_key"] == "case-b"


def test_amending_one_case_does_not_touch_the_other(tmp_path):
    database, blueprint_id, _ = make_db(tmp_path)
    first = assessments.create_assessment(database, blueprint_id, assessment())
    second = assessments.create_assessment(
        database, blueprint_id, assessment(case_key="case-b", answer="short", score=2)
    )
    amended = assessments.update_assessment(
        database, first["id"], {"score": 5, "answer": "serves", "follow_up": "returned"}
    )
    assert amended["score"] == 5
    # The first answer and score survive the return visit.
    assert amended["first_score"] == 4
    assert amended["first_answer"] == "serves"
    assert amended["follow_up"] == "returned"
    assert amended["answer"] == "serves"
    other = assessments.list_assessments(database, blueprint_id, {"case_key": "case-b"})
    assert [item["id"] for item in other["items"]] == [second["id"]]
    assert other["items"][0]["score"] == 2


def test_an_assessor_decision_never_rewrites_the_learner_record(tmp_path):
    database, blueprint_id, _ = make_db(tmp_path)
    recorded = assessments.create_assessment(database, blueprint_id, assessment())
    with pytest.raises(ApiProblem) as unnamed:
        assessments.assess(database, recorded["id"], {"decision": "accepted"})
    assert unnamed.value.code == "invalid_assessor"

    reviewed = assessments.assess(
        database,
        recorded["id"],
        {"assessor": "Coach", "decision": "accepted", "note": "The binding pool was named."},
    )
    assert reviewed["assessor"] == "Coach"
    assert reviewed["assessor_decision"] == "accepted"
    assert reviewed["assessor_at"]
    assert reviewed["answer"] == "serves"
    assert reviewed["score"] == 4

    changed = assessments.assess(
        database,
        recorded["id"],
        {"assessor": "Coach", "decision": "revised", "note": "The test was not discriminating."},
    )
    assert changed["assessor_decision"] == "revised"
    assert changed["answer"] == "serves"
    assert changed["score"] == 4


def test_expired_and_absent_follow_ups_stay_in_the_denominator(tmp_path):
    database, blueprint_id, _ = make_db(tmp_path)
    expired = assessments.create_assessment(database, blueprint_id, assessment())
    absent = assessments.create_assessment(
        database, blueprint_id, assessment(case_key="case-b", follow_up="absent")
    )
    assessments.update_assessment(database, expired["id"], {"follow_up": "expired"})
    listed = assessments.list_assessments(database, blueprint_id, {"session_id": "session-1"})
    assert listed["counts"]["follow_up"] == {
        "pending": 0,
        "returned": 0,
        "expired": 1,
        "absent": 1,
    }
    assert {item["id"] for item in listed["items"]} == {expired["id"], absent["id"]}


def test_an_invalid_score_is_refused(tmp_path):
    database, blueprint_id, _ = make_db(tmp_path)
    with pytest.raises(ApiProblem) as high:
        assessments.create_assessment(database, blueprint_id, assessment(score=9))
    assert high.value.code == "invalid_score"
    with pytest.raises(ApiProblem) as negative:
        assessments.create_assessment(database, blueprint_id, assessment(score=-1))
    assert negative.value.code == "invalid_score"
