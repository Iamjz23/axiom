"""A field result must belong to one learner and to the date being reported."""

import pytest

from axiom import field, protocol
from test_field import ALL, cohort, enrol, first_day, graded, make_db, problem, raw, transfer


def _report(db, blueprint_id, day="2098-12-31"):
    return field.denominators(db, blueprint_id, day)["cohorts"][0]


def _amend(db, blueprint_id, original, observed_at="2026-12-01T12:00:00Z"):
    return protocol.finalize_session(
        db, blueprint_id,
        {
            "session_id": original["session_id"], "case_key": original["case_key"],
            "supersedes_id": original["id"], "reviewer_role": "self",
            "observed_at": observed_at, "consent": "granted",
            "evidence_visibility": "private", "prompts": ["Explain the decision"],
        },
    )


@pytest.mark.parametrize("amended", [False, True])
def test_one_protocol_grade_cannot_pass_two_learners(tmp_path, amended):
    db, b, branch, _ = make_db(tmp_path)
    c = cohort(db, b)
    a = enrol(db, b, c["id"], "learner", "A")
    other = enrol(db, b, c["id"], "learner", "B")
    grade = graded(db, b, branch, "day-a", "case-a", ALL)
    first_day(db, b, a["id"], grade["id"])
    if amended:
        grade = _amend(db, b, grade)
    assert problem(first_day, db, b, other["id"], grade["id"]).code == "assessment_in_use"
    assert _report(db, b)["first_day"]["assessed"] == 1


@pytest.mark.parametrize("transfer_first", [False, True])
def test_a_transfer_and_another_learners_first_day_cannot_share_marks(tmp_path, transfer_first):
    db, b, branch, _ = make_db(tmp_path)
    c = cohort(db, b)
    a = enrol(db, b, c["id"], "learner", "A")
    other = enrol(db, b, c["id"], "learner", "B")
    day = first_day(db, b, a["id"])
    grade = graded(db, b, branch, "return-a", "case-b", ALL)
    if transfer_first:
        transfer(db, b, a["id"], day["id"], grade["id"])
        error = problem(first_day, db, b, other["id"], grade["id"], case_key="case-b")
    else:
        first_day(db, b, other["id"], grade["id"], case_key="case-b")
        error = problem(transfer, db, b, a["id"], day["id"], grade["id"])
    assert error.code == "assessment_in_use"


@pytest.mark.parametrize("future", ["entered", "observed"])
def test_a_later_protocol_amendment_does_not_regrade_a_historical_report(tmp_path, monkeypatch, future):
    db, b, branch, _ = make_db(tmp_path)
    person = enrol(db, b, cohort(db, b)["id"], "learner", "A")
    grade = graded(db, b, branch, "day-a", "case-a", ALL)
    first_day(db, b, person["id"], grade["id"])
    before = _report(db, b)["first_day"]
    assert before["independent_passes"] == 1
    later = "2099-01-01T10:00:00Z"
    if future == "entered":
        monkeypatch.setattr(protocol, "_now", lambda: later)
        _amend(db, b, grade)
    else:
        _amend(db, b, grade, later)
    assert _report(db, b)["first_day"] == before
    assert _report(db, b, "2099-01-01")["first_day"]["independent_passes"] == 0


def test_a_future_grade_does_not_turn_an_earlier_return_into_a_pass(tmp_path, monkeypatch):
    db, b, branch, _ = make_db(tmp_path)
    person = enrol(db, b, cohort(db, b)["id"], "learner", "A")
    day = first_day(db, b, person["id"])
    monkeypatch.setattr(protocol, "_now", lambda: "2099-01-01T10:00:00Z")
    marks = graded(db, b, branch, "return-a", "case-b", ALL)
    transfer(db, b, person["id"], day["id"], marks["id"])
    assert _report(db, b)["retention"]["returned_not_graded"] == 1
    assert _report(db, b, "2099-01-01")["retention"]["passes"] == 1


def test_first_day_corrections_keep_the_transfer_and_recheck_the_delay(tmp_path):
    db, b, branch, _ = make_db(tmp_path)
    learner = enrol(db, b, cohort(db, b)["id"], "learner", "A")["id"]
    grade = graded(db, b, branch, "day-a", "case-a", ALL)["id"]
    day = first_day(db, b, learner, grade)
    marks = graded(db, b, branch, "return-a", "case-b", ALL)["id"]
    attempt = transfer(db, b, learner, day["id"], marks)
    before = _report(db, b)["retention"]
    assert before["passes"] == 1
    fixed = first_day(db, b, learner, grade, supersedes_id=day["id"],
                      correction_reason="typo", omissions="Only the cost step.")
    assert _report(db, b)["retention"] == before
    assert problem(transfer, db, b, learner, fixed["id"], marks).code == "supersede_required"
    latest = first_day(db, b, learner, grade, supersedes_id=fixed["id"],
                       correction_reason="actual date", started_at="2026-12-05T10:00:00Z")
    counts = _report(db, b)["retention"]
    assert (counts["returned"], counts["returned_not_independent"], counts["passes"]) == (1, 1, 0)
    assert field.overview(db, b)["transfers"][0]["result"] == "not independent"
    corrected = transfer(db, b, learner, latest["id"], marks, supersedes_id=attempt["id"],
                         correction_reason="actual return", attempted_at="2026-12-13T09:00:00Z")
    assert corrected["result"] == "passed"
    assert _report(db, b)["retention"] == before


def _decision(db, b, person, ref, **extra):
    return field.record_use_decision(
        db, b,
        {
            "enrolment_id": person["id"], "decided_on": "2026-12-01", "decision": "declined",
            "decision_ref": ref, "model_corrections": "Minutes", "refusal_reason": "Policy",
            "missing_observation": "Overrides", "missing_observation_reason": "No access",
            "evidence_held_at": "Notes", "recorded_by": "Ana", **extra,
        },
    )


def test_two_operator_decisions_count_one_person_not_two(tmp_path):
    db, b, _, _ = make_db(tmp_path)
    c = cohort(db, b, "field_use")
    operator = enrol(db, b, c["id"], "operator", "A")
    _decision(db, b, operator, "one")
    _decision(db, b, operator, "two")
    counts = _report(db, b)["field_use"]
    assert (counts["decisions"], counts["enrolled_without_decision"]) == (2, 0)
    enrol(db, b, c["id"], "operator", "B")
    assert _report(db, b)["field_use"]["enrolled_without_decision"] == 1


def test_a_future_decision_is_neither_a_closure_nor_earlier_evidence(tmp_path):
    db, b, _, _ = make_db(tmp_path)
    op = enrol(db, b, cohort(db, b, "field_use")["id"], "operator", "A")
    future = _decision(db, b, op, "one", decided_on="2099-01-01")
    assert not future["closes_ticket"]
    assert _report(db, b)["field_use"]["decisions"] == 0
    assert _report(db, b, "2099-01-01")["field_use"]["decisions"] == 1


def test_ineligible_or_superseded_decisions_cannot_close_a_ticket(tmp_path):
    db, b, _, _ = make_db(tmp_path)
    c = cohort(db, b, "field_use")
    op = enrol(db, b, c["id"], "operator", "A", eligibility="ineligible", eligibility_reason="Outside scope")
    assert not _decision(db, b, op, "one")["closes_ticket"]
    valid = enrol(db, b, c["id"], "operator", "B")
    original = _decision(db, b, valid, "two")
    assert original["closes_ticket"]
    _decision(db, b, valid, "two", supersedes_id=original["id"], correction_reason="wrong date")
    assert [d["closes_ticket"] for d in field.overview(db, b)["use_decisions"]] == [False, False, True]


def test_legacy_shared_marks_give_neither_learner_credit_until_corrected(tmp_path):
    db, b, branch, _ = make_db(tmp_path)
    c = cohort(db, b)
    a = enrol(db, b, c["id"], "learner", "A")
    other = enrol(db, b, c["id"], "learner", "B")
    grade = graded(db, b, branch, "day-a", "case-a", ALL)
    first_day(db, b, a["id"], grade["id"])
    # A pre-fix notebook may already contain the same linked assessment twice.
    raw(db, """INSERT INTO field_first_day(
               id, blueprint_id, enrolment_id, case_key, started_at, whole_session_minutes,
               explanation_minutes, protocol_assessment_id, practitioner_exception, help_used_json,
               omissions, declared_delay_days, return_due_on, recorded_by)
               SELECT 'legacy', blueprint_id, ?, case_key, started_at, whole_session_minutes,
               explanation_minutes, protocol_assessment_id, practitioner_exception, help_used_json,
               omissions, declared_delay_days, return_due_on, recorded_by FROM field_first_day""",
        (other["id"],))
    assert _report(db, b)["first_day"]["assessed"] == 0
    assert all(day["standing"] is None for day in field.overview(db, b)["first_day"])
    first_day(db, b, other["id"], supersedes_id="legacy", correction_reason="Wrong learner")
    assert _report(db, b)["first_day"]["assessed"] == 1


def test_future_sessions_and_future_corrections_are_not_backdated(tmp_path):
    db, b, _, _ = make_db(tmp_path)
    c = cohort(db, b)
    a = enrol(db, b, c["id"], "learner", "A")
    first_day(db, b, a["id"], started_at="2099-01-01T10:00:00Z")
    assert _report(db, b)["first_day"]["recorded"] == 0
    assert _report(db, b, "2099-01-01")["first_day"]["recorded"] == 1
    operator = enrol(db, b, cohort(db, b, "field_use")["id"], "operator", "B")
    initial = _decision(db, b, operator, "one")
    _decision(db, b, operator, "one", decision="no_access", decided_on="2099-01-01",
              supersedes_id=initial["id"], correction_reason="Access refused later")
    assert field.denominators(db, b, "2098-12-31")["cohorts"][1]["field_use"]["declined"] == 1
    assert field.denominators(db, b, "2099-01-01")["cohorts"][1]["field_use"]["no_access"] == 1
