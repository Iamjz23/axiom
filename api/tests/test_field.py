"""W3d / D-24, D-47, D-70: field scaffolding for the human-gated sessions.

The app records who, when, with what consent and under which cohort definition, and
its denominators keep everyone enrolled. It never fills in an outcome a person did not
observe. Expected counts below are written as literals from a hand count of the
scenario, not recomputed by the code under test.
"""

from __future__ import annotations

import sqlite3
from datetime import datetime, timedelta, timezone
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from axiom import engagements, field, proof, protocol, store
from axiom.config import Settings
from axiom.db import SCHEMA_VERSION, Database
from axiom.errors import ApiProblem
from axiom.graph import GraphIn
from axiom.main import create_app

ELEMENTS = (
    "payer_or_output",
    "accountable_handoff",
    "binding_constraint",
    "alternative_tradeoff",
    "reversing_observation",
)
ALL = set(ELEMENTS)
FOUR = ALL - {"reversing_observation"}
THREE = {"payer_or_output", "accountable_handoff", "alternative_tradeoff"}  # no binding constraint
PREREG = {
    "threshold": "At least 8 percent fewer reopened cases",
    "baseline": "The last four weeks of the current route",
    "comparison_method": "Same cohort, before and after, per week",
    "schedule": "Four weeks from the first release",
    "data_custodian": "Finance operations lead",
    "shifted_burden": "Reviewer minutes per released case",
    "next_review": "2026-12-20",
}


def make_db(tmp_path: Path, name: str = "field"):
    database = Database(tmp_path / f"{name}.db")
    database.initialize()
    created = store.create_blueprint(
        database, title=name, mode="business", graph=GraphIn(nodes=[], edges=[])
    )
    blueprint_id = created["blueprint"]["id"]
    child = store.fork_branch(
        database, created["branch_id"], child_id=f"br_{name}", name="Fork", base_rev=0
    )
    run = store.create_decision_run(
        database,
        blueprint_id,
        baseline_branch_id=created["branch_id"],
        baseline_rev=0,
        candidate_branch_id=child["id"],
        candidate_rev=0,
        metric="weekly_contribution_delta",
        engine_version="serial-week/1",
        output={"verdict": "ready"},
        legacy_unchecked=True,
    )
    return database, blueprint_id, created["branch_id"], run["id"]


def raw(database, sql, params=()):
    connection = sqlite3.connect(database.path)
    connection.execute("PRAGMA foreign_keys = ON")
    try:
        connection.execute(sql, params)
        connection.commit()
    finally:
        connection.close()


def legacy_mixed_record(database, blueprint_id, engagement_id, kind, *, synthetic, source_id, amount, currency="CAD"):
    """A record whose synthetic flag differs from its chain's, written the way a notebook from before
    W9-R1 holds one (record_artifact now refuses it), so the readers of such history stay covered."""
    connection = sqlite3.connect(database.path)
    connection.execute("PRAGMA foreign_keys = ON")
    try:
        seq, track = connection.execute(
            "SELECT COUNT(*) + 1, MAX(track) FROM commercial_artifacts WHERE engagement_id=?", (engagement_id,)
        ).fetchone()
        artifact_id = f"art_legacy_{kind}"
        connection.execute(
            """INSERT INTO commercial_artifacts(id,blueprint_id,engagement_id,seq,track,kind,scope,
                 evidence_source_id,evidence_label,amount_minor,currency,synthetic,created_by,created_at,occurred_on)
               VALUES(?,?,?,?,?,?,'Legacy mixed chain',?,'Notes',?,?,?,'Ana','2026-12-01T00:00:00Z','2026-12-01')""",
            (artifact_id, blueprint_id, engagement_id, seq, track, kind, source_id, str(amount), currency, int(synthetic)),
        )
        connection.commit()
        return artifact_id
    finally:
        connection.close()


def problem(call, *args, **kwargs) -> ApiProblem:
    with pytest.raises(ApiProblem) as error:
        call(*args, **kwargs)
    return error.value


def cohort(database, blueprint_id, kind="learning", **extra) -> dict:
    body = {
        "kind": kind,
        "name": f"{kind} cohort",
        "eligibility_rule": "Finance staff who have not seen the AP pack",
        "definition": "Everyone invited for the December first-day study",
        "observation_window": "One day, then a return after the declared delay",
        "grader": "Independent reviewer, not the recorder",
        "criteria": "At least 4 of 5 unaided with the binding constraint correct",
        "declared_by": "Ana",
    }
    if kind == "learning":
        body["declared_delay_days"] = 7
    return field.create_cohort(database, blueprint_id, {**body, **extra})


def enrol(database, blueprint_id, cohort_id, role, label, **extra) -> dict:
    body = {
        "cohort_id": cohort_id,
        "role": role,
        "participant_label": label,
        "consent": "granted",
        "consent_scope": "Answers, timings and notes are recorded to score the session.",
        "eligibility": "eligible",
        "recorded_by": "Ana",
    }
    return field.create_enrolment(database, blueprint_id, {**body, **extra})


def graded(database, blueprint_id, branch_id, session_id, case_key, unaided, role="independent"):
    """A protocol assessment a human marked: each rubric element unaided or not."""
    marks = [{"element": item, "unaided": item in unaided, "note": ""} for item in ELEMENTS]
    protocol.save_session(
        database,
        blueprint_id,
        {
            "session_id": session_id,
            "branch_id": branch_id,
            "answers": {"decision": "One real decision"},
            "marks": {},
            "notes": {},
            "unanswered": "",
            "next_evidence": "Next export",
            "outcome": "not yet observed",
            # The stored flag is deliberately claimed true: the app must re-read the marks.
            "record": {"passed": True, "unanswered": "", "nextEvidence": "", "marks": marks},
        },
    )
    return protocol.finalize_session(
        database,
        blueprint_id,
        {
            "session_id": session_id,
            "case_key": case_key,
            "reviewer_role": role,
            "observed_at": "2026-12-01T12:00:00Z",
            "consent": "granted",
            "evidence_visibility": "private",
            "prompts": ["Explain the decision"],
        },
    )


def first_day(database, blueprint_id, enrolment_id, protocol_id=None, **extra) -> dict:
    return field.record_first_day(
        database,
        blueprint_id,
        {
            "enrolment_id": enrolment_id,
            "case_key": "case-a",
            "started_at": "2026-12-01T10:00:00Z",
            "whole_session_minutes": 240,
            "explanation_minutes": 3,
            "protocol_assessment_id": protocol_id,
            "practitioner_exception": True,
            "help_used": [],
            "omissions": "Skipped the cost step; ran out of time.",
            "recorded_by": "Ana",
            **extra,
        },
    )


def transfer(database, blueprint_id, enrolment_id, first_day_id, protocol_id=None, **extra) -> dict:
    return field.record_transfer(
        database,
        blueprint_id,
        {
            "enrolment_id": enrolment_id,
            "first_day_id": first_day_id,
            "transfer_case_key": "case-b",
            "attempted_at": "2026-12-10T09:00:00Z",
            "key_shown": False,
            "changed_surface": "Freight booking instead of invoice release",
            "changed_resource": "Dock slots instead of reviewer minutes",
            "changed_authority": "Dispatcher instead of controller",
            "latency_minutes": 14,
            "reasoning": "The dock slot, not the clerk, limits the day.",
            "justified_hold": "yes",
            "protocol_assessment_id": protocol_id,
            "recorded_by": "Ana",
            **extra,
        },
    )


def add_source(database, blueprint_id, title, text=None) -> dict:
    return store.add_source(
        database, blueprint_id, title=title, text=text or f"{title}: a redacted artifact."
    )


# ------------------------------------------------------------------ consent
def test_consent_is_required_before_any_session_is_recorded(tmp_path):
    """Expected: a participant who declined, or whose consent is not recorded, gets no session
    record of any kind (409 consent_required), the schema agrees, a withdrawal stops further
    records, and the refusal stays in the cohort's counts."""
    database, blueprint_id, branch_id, _ = make_db(tmp_path)
    learning = cohort(database, blueprint_id)
    declined = enrol(
        database, blueprint_id, learning["id"], "learner", "KM", consent="declined",
        consent_scope=None, case_key="case-a",
    )
    unrecorded = enrol(
        database, blueprint_id, learning["id"], "learner", "RS", consent="not_recorded",
        consent_scope=None,
    )
    for person in (declined, unrecorded):
        refused = problem(first_day, database, blueprint_id, person["id"])
        assert (refused.status, refused.code) == (409, "consent_required")
        assert refused.details["consent"] == person["consent"]
    interview_cohort = cohort(database, blueprint_id, "interview")
    operator = enrol(database, blueprint_id, interview_cohort["id"], "operator", "JD", consent="declined", consent_scope=None)
    refused = problem(
        field.record_interview, database, blueprint_id,
        {
            "enrolment_id": operator["id"], "interviewed_at": "2026-12-02", "period_start": "2026-10-01",
            "period_end": "2026-11-30", "costly_time": "Clerk minutes", "stop_errors": "A duplicate payment",
            "recorded_by": "Ana",
        },
    )
    assert (refused.status, refused.code) == (409, "consent_required")
    # The schema refuses it too, for a writer that skips this module.
    with pytest.raises(sqlite3.IntegrityError, match="consent is required"):
        raw(
            database,
            """INSERT INTO field_first_day(id,blueprint_id,enrolment_id,case_key,started_at,
                 practitioner_exception,help_used_json,omissions,declared_delay_days,return_due_on,recorded_by)
               VALUES('x',?,?, 'case-a','2026-12-01',1,'[]','none',7,'2026-12-08','Ana')""",
            (blueprint_id, declined["id"]),
        )
    assert database_count(database, "field_first_day") == 0
    report = field.denominators(database, blueprint_id, "2099-12-31")["cohorts"][0]
    assert (report["approached"], report["consented"], report["refused"], report["consent_not_recorded"]) == (2, 0, 1, 1)
    assert report["enrolled"] == 0
    # The refusal reached the learning record as a declined state, in the denominator there too.
    learning_row = declined["learning_id"]
    assert learning_row is not None
    # Consent needs its scope: say what is recorded and why.
    unscoped = problem(
        enrol, database, blueprint_id, learning["id"], "learner", "XX", consent_scope=None,
    )
    assert unscoped.code == "consent_scope_required"
    # A withdrawal stops further records for that person; what was recorded stays.
    person = enrol(database, blueprint_id, learning["id"], "learner", "AB", case_key="case-a")
    recorded = first_day(database, blueprint_id, person["id"])
    field.record_enrolment_event(
        database, person["id"], {"kind": "withdrew", "note": "Asked to stop", "recorded_by": "Ana"}
    )
    stopped = problem(transfer, database, blueprint_id, person["id"], recorded["id"])
    assert (stopped.status, stopped.code) == (409, "participant_withdrew")
    assert database_count(database, "field_first_day") == 1


def database_count(database, table: str) -> int:
    connection = sqlite3.connect(database.path)
    try:
        return connection.execute(f"SELECT COUNT(*) FROM {table}").fetchone()[0]
    finally:
        connection.close()


def test_a_cohort_is_fixed_first_and_everyone_approached_is_one_row(tmp_path):
    """Expected: a learning cohort must declare its return delay; the cohort is immutable; a
    person cannot be enrolled twice (a refusal is recorded once); a counterbalanced cohort
    needs its plan and an arm per participant."""
    database, blueprint_id, _, _ = make_db(tmp_path)
    missing = problem(
        field.create_cohort, database, blueprint_id,
        {
            "kind": "learning", "name": "x", "eligibility_rule": "r", "definition": "d",
            "observation_window": "w", "grader": "g", "criteria": "c", "declared_by": "Ana",
        },
    )
    assert missing.code == "delay_required"
    plan = problem(cohort, database, blueprint_id, "usability", counterbalanced=True)
    assert plan.code == "comparison_plan_required"
    learning = cohort(database, blueprint_id)
    with pytest.raises(sqlite3.IntegrityError, match="append-only"):
        raw(database, "UPDATE field_cohorts SET criteria='looser' WHERE id=?", (learning["id"],))
    with pytest.raises(sqlite3.IntegrityError, match="append-only"):
        raw(database, "DELETE FROM field_cohorts WHERE id=?", (learning["id"],))
    enrol(database, blueprint_id, learning["id"], "learner", "Dana  Ortiz")
    twice = problem(enrol, database, blueprint_id, learning["id"], "learner", "dana ortiz", consent="declined", consent_scope=None)
    assert (twice.status, twice.code) == (409, "already_enrolled")
    wrong = problem(enrol, database, blueprint_id, learning["id"], "buyer", "Buyer B")
    assert wrong.code == "wrong_role"
    ineligible = problem(enrol, database, blueprint_id, learning["id"], "learner", "TT", eligibility="ineligible")
    assert ineligible.code == "eligibility_reason_required"
    balanced = cohort(
        database, blueprint_id, "usability", counterbalanced=True,
        comparison_plan="Half start on the current tool, half on v4; held-out cases differ",
    )
    unassigned = problem(enrol, database, blueprint_id, balanced["id"], "usability_participant", "P1")
    assert unassigned.code == "assignment_arm_required"
    assigned = enrol(
        database, blueprint_id, balanced["id"], "usability_participant", "P1", assignment_arm="v4_first"
    )
    assert assigned["assignment_arm"] == "v4_first"


# -------------------------------------------------------------- denominators
def test_the_denominator_keeps_everyone_enrolled_including_non_returns(tmp_path):
    """Expected (hand count, delay 7 days, started 2026-12-01 so due 2026-12-08, as of 2026-12-20):
    six real people approached (A, B, C, D, a refusal, an ineligible); four enrolled; three
    assessed; two unaided passes (A and C), so 2 of 4 enrolled and 2 of 3 assessed. Retention: A, B
    and C are due. A returned and passed; C did not return; B is overdue and unrecorded. 1 pass of
    3 due, 1 of 1 assessed. A rehearsal participant is listed apart and counted nowhere."""
    database, blueprint_id, branch_id, _ = make_db(tmp_path)
    learning = cohort(database, blueprint_id)
    people = {
        name: enrol(database, blueprint_id, learning["id"], "learner", name, case_key="case-a")
        for name in ("A", "B", "C", "D")
    }
    enrol(database, blueprint_id, learning["id"], "learner", "E", consent="declined", consent_scope=None)
    enrol(
        database, blueprint_id, learning["id"], "learner", "F", eligibility="ineligible",
        eligibility_reason="Works in the AP team already",
    )
    enrol(database, blueprint_id, learning["id"], "learner", "G", synthetic=True)

    marks = {"A": (ALL, "independent"), "B": (THREE, "practitioner"), "C": (FOUR, "independent")}
    days = {}
    for name, (unaided, role) in marks.items():
        assessment = graded(database, blueprint_id, branch_id, f"first-{name}", "case-a", unaided, role)
        days[name] = first_day(
            database, blueprint_id, people[name]["id"], assessment["id"],
            help_used=["Hint on the constraint"] if name == "B" else [],
        )
    assert days["A"]["return_due_on"] == "2026-12-08"
    assert days["A"]["result"].startswith("passed")
    assert days["B"]["result"] == "not passed"
    returned = graded(database, blueprint_id, branch_id, "return-A", "case-b", ALL)
    attempt = transfer(database, blueprint_id, people["A"]["id"], days["A"]["id"], returned["id"])
    assert (attempt["result"], attempt["counts_as_transfer"], attempt["blind"]) == ("passed", True, True)
    field.record_enrolment_event(
        database, people["C"]["id"],
        {"kind": "did_not_return", "note": "Two reminders, no answer", "recorded_by": "Ana"},
        as_of="2026-12-20",
    )

    report = field.denominators(database, blueprint_id, "2099-12-31")["cohorts"][0]
    assert (report["approached"], report["refused"], report["ineligible"]) == (6, 1, 1)
    assert (report["enrolled"], report["rehearsal_excluded"]) == (4, 1)
    first = report["first_day"]
    assert (first["assessed"], first["unaided_passes"], first["independent_passes"], first["help_used"]) == (3, 2, 2, 1)
    assert first["passes_over_enrolled"]["text"] == "2 of 4"
    assert first["passes_over_assessed"]["text"] == "2 of 3"
    assert first["enrolled_not_assessed"] == 1
    retention = report["retention"]
    assert (retention["due"], retention["returned"], retention["non_returns"], retention["due_open"]) == (3, 1, 1, 1)
    assert (retention["assessed"], retention["passes"]) == (1, 1)
    assert retention["passes_over_due"]["text"] == "1 of 3"
    assert retention["passes_over_assessed"]["text"] == "1 of 1"
    assert retention["passes_over_due"]["rate"] == 0.333
    # An as_of report counts the records that exist on that date: every enrolment, first-day
    # record and attempt below was entered at run time, so a report dated before them counts
    # nothing (A's attempt and C's non-return are later entries, not work already due). The
    # date is relative to the clock, so the assertion does not depend on the day the suite runs.
    before_any = (datetime.now(timezone.utc) - timedelta(days=1)).strftime("%Y-%m-%d")
    early = field.denominators(database, blueprint_id, before_any)["cohorts"][0]
    assert (early["approached"], early["enrolled"], early["rehearsal_excluded"]) == (0, 0, 0)
    assert early["first_day"]["recorded"] == 0
    assert (early["retention"]["due"], early["retention"]["not_yet_due"], early["retention"]["due_open"]) == (0, 0, 0)
    assert early["retention"]["passes_over_due"]["rate"] is None


def test_a_future_dated_attempt_is_not_a_return_in_an_earlier_report(tmp_path):
    """F-07: an attempt dated after as_of does not count as a return; the person is still due
    and open, and the same attempt counts once the report date has passed it."""
    database, blueprint_id, branch_id, _ = make_db(tmp_path)
    learning = cohort(database, blueprint_id)
    person = enrol(database, blueprint_id, learning["id"], "learner", "A")
    day = first_day(database, blueprint_id, person["id"])
    assessment = graded(database, blueprint_id, branch_id, "return-A", "case-b", ALL)
    # Dates relative to the clock: the enrolment and first-day records were entered today, so
    # both report dates are after them, and only the attempt sits between the two.
    now = datetime.now(timezone.utc)
    attempt = transfer(
        database, blueprint_id, person["id"], day["id"], assessment["id"],
        attempted_at=(now + timedelta(days=10)).strftime("%Y-%m-%dT%H:%M:%SZ"),
    )
    assert (attempt["result"], attempt["counts_as_transfer"]) == ("passed", True)
    before_on = (now + timedelta(days=5)).strftime("%Y-%m-%d")
    before = field.denominators(database, blueprint_id, before_on)["cohorts"][0]["retention"]
    assert (before["due"], before["returned"], before["due_open"], before["passes"]) == (1, 0, 1, 0)
    assert before["passes_over_due"]["text"] == "0 of 1"
    after_on = (now + timedelta(days=20)).strftime("%Y-%m-%d")
    after = field.denominators(database, blueprint_id, after_on)["cohorts"][0]["retention"]
    assert (after["due"], after["returned"], after["passes"]) == (1, 1, 1)


def test_a_non_return_cannot_be_recorded_before_it_is_due(tmp_path):
    """Expected: a missed return is recordable only after the declared date, and only for a
    person with a first-day record."""
    database, blueprint_id, _, _ = make_db(tmp_path)
    learning = cohort(database, blueprint_id)
    person = enrol(database, blueprint_id, learning["id"], "learner", "A")
    none = problem(
        field.record_enrolment_event, database, person["id"],
        {"kind": "did_not_return", "note": "n", "recorded_by": "Ana"}, as_of="2026-12-20",
    )
    assert (none.status, none.code) == (409, "no_return_due")
    first_day(database, blueprint_id, person["id"])
    early = problem(
        field.record_enrolment_event, database, person["id"],
        {"kind": "did_not_return", "note": "n", "recorded_by": "Ana"}, as_of="2026-12-05",
    )
    assert (early.status, early.code) == (409, "not_yet_due")
    attended = problem(
        field.record_enrolment_event, database, person["id"],
        {"kind": "no_show", "note": "n", "recorded_by": "Ana"},
    )
    assert attended.code == "already_attended"
    done = field.record_enrolment_event(
        database, person["id"], {"kind": "did_not_return", "note": "No answer", "recorded_by": "Ana"},
        as_of="2026-12-08",
    )
    assert [event["kind"] for event in done["events"]] == ["did_not_return"]


# ------------------------------------------------------- no auto-completed outcome
def test_a_transfer_with_no_graded_assessment_is_not_graded_and_never_a_pass(tmp_path):
    """Expected: with no protocol assessment linked the result is 'not graded' and it adds
    nothing to the pass count; a shown key, a hint or an early return is 'not independent'
    even when the linked assessment would pass; only a graded blind attempt passes or fails."""
    database, blueprint_id, branch_id, _ = make_db(tmp_path)
    learning = cohort(database, blueprint_id)
    people = {name: enrol(database, blueprint_id, learning["id"], "learner", name) for name in "ABCD"}
    firsts = {name: first_day(database, blueprint_id, people[name]["id"]) for name in "ABCD"}

    ungraded = transfer(database, blueprint_id, people["A"]["id"], firsts["A"]["id"])
    assert (ungraded["result"], ungraded["counts_as_transfer"]) == ("not graded", False)
    shown_assessment = graded(database, blueprint_id, branch_id, "r-B", "case-b", ALL)
    shown = transfer(
        database, blueprint_id, people["B"]["id"], firsts["B"]["id"], shown_assessment["id"], key_shown=True,
    )
    assert shown["result"] == "not independent" and shown["counts_as_transfer"] is False
    assert shown["not_independent_because"] == ["the earlier answer key was shown"]
    hinted_assessment = graded(database, blueprint_id, branch_id, "r-C", "case-b", ALL)
    hinted = transfer(
        database, blueprint_id, people["C"]["id"], firsts["C"]["id"], hinted_assessment["id"],
        hints_used="Pointed at the dock calendar",
    )
    assert hinted["result"] == "not independent"
    early_assessment = graded(database, blueprint_id, branch_id, "r-D", "case-b", ALL)
    early = transfer(
        database, blueprint_id, people["D"]["id"], firsts["D"]["id"], early_assessment["id"],
        attempted_at="2026-12-03T09:00:00Z",
    )
    assert early["result"] == "not independent" and "before the declared return date" in early["not_independent_because"][0]

    retention = field.denominators(database, blueprint_id, "2099-12-31")["cohorts"][0]["retention"]
    assert (retention["due"], retention["returned"]) == (4, 4)
    assert (retention["passes"], retention["assessed"]) == (0, 0)
    assert (retention["returned_not_graded"], retention["returned_not_independent"]) == (1, 3)
    # Nothing was invented: an ungraded or aided attempt has no change to log either.
    refused = problem(
        field.record_transfer_change, database, ungraded["id"],
        {"change_kind": "retry", "what_changed": "Tried again", "recorded_by": "Ana"},
    )
    assert (refused.status, refused.code) == (409, "not_failed")


def test_a_failed_transfer_logs_what_changed_and_the_same_case_supplies_no_transfer(tmp_path):
    """Expected: only a transfer that did not pass takes a what-changed record; the first-day
    case cannot be the transfer case; a corrected attempt supersedes, it does not edit."""
    database, blueprint_id, branch_id, _ = make_db(tmp_path)
    learning = cohort(database, blueprint_id)
    person = enrol(database, blueprint_id, learning["id"], "learner", "A")
    day = first_day(database, blueprint_id, person["id"])
    same = problem(transfer, database, blueprint_id, person["id"], day["id"], transfer_case_key="case-a")
    assert same.code == "invalid_transfer"
    failed_assessment = graded(database, blueprint_id, branch_id, "r-A", "case-b", THREE)
    failed = transfer(database, blueprint_id, person["id"], day["id"], failed_assessment["id"])
    assert failed["result"] == "not passed"
    logged = field.record_transfer_change(
        database, failed["id"],
        {"change_kind": "teaching", "what_changed": "Walked through the dock-slot constraint", "recorded_by": "Ana"},
    )
    assert logged["changes"][0]["change_kind"] == "teaching"
    again = problem(transfer, database, blueprint_id, person["id"], day["id"])
    assert (again.status, again.code) == (409, "supersede_required")
    fixed = transfer(
        database, blueprint_id, person["id"], day["id"], failed_assessment["id"],
        supersedes_id=failed["id"], correction_reason="Latency was 24 minutes, not 14", latency_minutes=24,
    )
    assert fixed["supersedes_id"] == failed["id"] and fixed["latency_minutes"] == 24
    overview = field.overview(database, blueprint_id, "2026-12-20")
    assert [(item["id"], item["current"]) for item in overview["transfers"]] == [
        (failed["id"], False), (fixed["id"], True),
    ]


def test_a_pass_is_read_from_the_marks_not_taken_from_a_stored_flag(tmp_path):
    """Expected: four unaided elements WITHOUT the binding constraint is not a pass even when
    the saved record claims passed=true; the standing says the stored flag disagreed."""
    database, blueprint_id, branch_id, _ = make_db(tmp_path)
    learning = cohort(database, blueprint_id)
    person = enrol(database, blueprint_id, learning["id"], "learner", "A")
    weak = graded(database, blueprint_id, branch_id, "s-weak", "case-a", ALL - {"binding_constraint"})
    day = first_day(database, blueprint_id, person["id"], weak["id"])
    assert day["result"] == "not passed"
    assert day["standing"]["unaided_count"] == 4 and day["standing"]["binding_constraint_correct"] is False
    assert day["standing"]["stored_flag_agrees"] is False
    assert day["pretest_status"] == "not recorded"
    other = problem(first_day, database, blueprint_id, person["id"], weak["id"], case_key="case-z")
    assert other.code == "case_mismatch"


# --------------------------------------------------------------- append-only
def test_session_records_are_append_only_in_sql_and_a_correction_supersedes(tmp_path):
    """Expected: no field table accepts an UPDATE or DELETE; a second record of the same
    person and case must name the one it supersedes, with a reason; the chain is readable."""
    database, blueprint_id, _, _ = make_db(tmp_path)
    learning = cohort(database, blueprint_id)
    person = enrol(database, blueprint_id, learning["id"], "learner", "A")
    day = first_day(database, blueprint_id, person["id"])
    for sql in (
        "UPDATE field_first_day SET omissions='none' WHERE id=?",
        "DELETE FROM field_first_day WHERE id=?",
    ):
        with pytest.raises(sqlite3.IntegrityError, match="append-only"):
            raw(database, sql, (day["id"],))
    with pytest.raises(sqlite3.IntegrityError, match="append-only"):
        raw(database, "UPDATE field_enrolments SET consent='declined' WHERE id=?", (person["id"],))
    field.record_enrolment_event(
        database, person["id"], {"kind": "unreachable", "note": "Phone off", "recorded_by": "Ana"}
    )
    with pytest.raises(sqlite3.IntegrityError, match="append-only"):
        raw(database, "UPDATE field_enrolment_events SET note='x'")
    interview_cohort = cohort(database, blueprint_id, "interview")
    operator = enrol(database, blueprint_id, interview_cohort["id"], "operator", "JD")
    interview = field.record_interview(
        database, blueprint_id,
        {
            "enrolment_id": operator["id"], "interviewed_at": "2026-12-02", "period_start": "2026-10-01",
            "period_end": "2026-11-30", "costly_time": "Clerk minutes", "stop_errors": "A duplicate payment",
            "recorded_by": "Ana",
        },
    )
    with pytest.raises(sqlite3.IntegrityError, match="append-only"):
        raw(database, "UPDATE field_interviews SET costly_time='Reviewer minutes' WHERE id=?", (interview["id"],))
    with pytest.raises(sqlite3.IntegrityError, match="append-only"):
        raw(database, "DELETE FROM field_interviews WHERE id=?", (interview["id"],))
    # A second interview of the same person is a correction, and says why.
    body = {
        "enrolment_id": operator["id"], "interviewed_at": "2026-12-03", "period_start": "2026-10-01",
        "period_end": "2026-11-30", "costly_time": "Reviewer minutes", "stop_errors": "A duplicate payment",
        "recorded_by": "Ana",
    }
    bare = problem(field.record_interview, database, blueprint_id, body)
    assert (bare.status, bare.code) == (409, "supersede_required")
    no_reason = problem(field.record_interview, database, blueprint_id, {**body, "supersedes_id": interview["id"]})
    assert no_reason.code == "correction_reason_required"
    fixed = field.record_interview(
        database, blueprint_id,
        {**body, "supersedes_id": interview["id"], "correction_reason": "Operator corrected whose time is costly"},
    )
    assert fixed["supersedes_id"] == interview["id"]
    listed = field.overview(database, blueprint_id)["interviews"]
    assert [(item["id"], item["current"]) for item in listed] == [(interview["id"], False), (fixed["id"], True)]
    assert listed[0]["costly_time"] == "Clerk minutes"


# ---------------------------------------------------------------- interview
def test_the_decision_interview_walks_from_a_case_to_its_artifact_owner_and_disposition(tmp_path):
    """Expected (M2.1): an observed case carries artifact, owner and disposition; a hold names
    who could override it; a reported practice stays a reported practice; a friction statement
    is recorded only with the name of who permitted it; the source version is pinned."""
    database, blueprint_id, _, _ = make_db(tmp_path)
    interviews = cohort(database, blueprint_id, "interview")
    operator = enrol(database, blueprint_id, interviews["id"], "operator", "JD")
    release_source = add_source(database, blueprint_id, "Release email, invoice 1042")
    base = {
        "enrolment_id": operator["id"], "interviewed_at": "2026-12-02T14:00:00Z",
        "period_start": "2026-10-01", "period_end": "2026-11-30",
        "costly_time": "Clerk minutes on duplicate checks; reviewer minutes on holds",
        "stop_errors": "A duplicate payment; an unapproved release", "recorded_by": "Ana",
    }
    release = {
        "kind": "last_ordinary_release", "basis": "observed_case", "case_ref": "inv-1042",
        "artifact_source_id": release_source["id"], "artifact_date": "2026-11-27",
        "artifact_location": "Shared AP drive / releases", "artifact_shareable": False,
        "decision_owner": "AP lead", "terminal_disposition": "released",
    }
    hold = {
        "kind": "last_hold", "basis": "observed_case", "case_ref": "inv-1077",
        "artifact_label": "Hold note on paper, filed by the clerk", "artifact_date": "2026-11-20",
        "artifact_shareable": False, "decision_owner": "AP lead", "terminal_disposition": "held",
    }
    permission = problem(
        field.record_interview, database, blueprint_id,
        {**base, "cases": [release], "friction_statement": "Suppliers call every Friday"},
    )
    assert (permission.status, permission.code) == (422, "permission_required")
    no_override = problem(field.record_interview, database, blueprint_id, {**base, "cases": [release, hold]})
    assert no_override.code == "case_incomplete" and no_override.details["missing"] == ["override_owner"]
    assert database_count(database, "field_interviews") == 0  # the refused interview left nothing behind
    practice_with_outcome = problem(
        field.record_interview, database, blueprint_id,
        {**base, "cases": [{
            "kind": "contrary_example", "basis": "reported_practice", "case_ref": "usual",
            "practice_statement": "We usually release on the third match", "terminal_disposition": "released",
        }]},
    )
    assert practice_with_outcome.code == "invalid_case"
    recorded = field.record_interview(
        database, blueprint_id,
        {
            **base,
            "friction_statement": "Suppliers call every Friday", "friction_permitted_by": "JD (operator)",
            "cases": [
                release,
                {**hold, "override_owner": "CFO"},
                {
                    "kind": "contrary_example", "basis": "reported_practice", "case_ref": "usual practice",
                    "practice_statement": "We usually release on the third match",
                },
            ],
        },
    )
    assert recorded["period_start"] == "2026-10-01" and recorded["friction_permitted_by"] == "JD (operator)"
    by_kind = {case["kind"]: case for case in recorded["cases"]}
    assert by_kind["last_ordinary_release"]["walkable"] is True
    assert by_kind["last_ordinary_release"]["artifact_source_version"] == release_source["version"]
    assert (by_kind["last_hold"]["override_owner"], by_kind["last_hold"]["terminal_disposition"]) == ("CFO", "held")
    assert by_kind["contrary_example"]["walkable"] is False
    assert "not checked against a case" in by_kind["contrary_example"]["status"]
    assert by_kind["last_ordinary_release"]["case_in_imported_events"] is False


def test_two_accounts_of_one_exception_and_a_scoped_unknown(tmp_path):
    """Expected (M2.4): both accounts are kept, from two people; one account alone is shown as
    one; two accounts with no recorded disagreement are not an asserted agreement; a
    disagreement ties fields, an evidence date, the next observation and a scoped unknown, and a
    person cannot be both sides."""
    database, blueprint_id, _, _ = make_db(tmp_path)
    interviews = cohort(database, blueprint_id, "interview")
    operator = enrol(database, blueprint_id, interviews["id"], "operator", "JD")
    lead = enrol(database, blueprint_id, interviews["id"], "lead", "MK")
    solo = enrol(database, blueprint_id, interviews["id"], "other", "SO")
    interview = field.record_interview(
        database, blueprint_id,
        {
            "enrolment_id": operator["id"], "interviewed_at": "2026-12-02", "period_start": "2026-10-01",
            "period_end": "2026-11-30", "costly_time": "Clerk minutes", "stop_errors": "A duplicate payment",
            "recorded_by": "Ana",
        },
    )
    evidence = add_source(database, blueprint_id, "Hold note, inv-1077")

    def account(role, enrolment, text, **extra):
        return field.record_account(
            database, interview["id"],
            {
                "enrolment_id": enrolment["id"], "exception_ref": "inv-1077", "account_role": role,
                "account": text, "evidence_date": "2026-11-20", "recorded_by": "Ana", **extra,
            },
        )

    wrong = problem(
        field.record_account, database, interview["id"],
        {
            "enrolment_id": operator["id"], "exception_ref": "inv-1077", "account_role": "acceptor",
            "account": "x", "evidence_date": "2026-11-20", "recorded_by": "Ana",
        },
    )
    assert wrong.code == "wrong_role"
    worker = account("worker", operator, "I held it because the receipt was missing", evidence_source_id=evidence["id"])
    assert worker["evidence_source_version"] == evidence["version"]
    state = field.overview(database, blueprint_id)["exceptions"]
    assert state[0]["status"] == "one account only"
    acceptor = account("acceptor", lead, "I would have released it; the receipt arrives next day")
    state = field.overview(database, blueprint_id)["exceptions"]
    assert state[0]["status"] == "two accounts; agreement not asserted"
    assert len(state[0]["worker_accounts"]) == 1 and len(state[0]["acceptor_accounts"]) == 1
    disagreement = field.record_disagreement(
        database, blueprint_id,
        {
            "worker_account_id": worker["id"], "acceptor_account_id": acceptor["id"],
            "fields": ["receipt_required", "release_authority"], "evidence_date": "2026-11-20",
            "next_observation": "Watch the next five holds for receipt arrival time",
            "scoped_unknown": "Whether a missing receipt blocks release for invoices under 500", "recorded_by": "Ana",
        },
    )
    assert disagreement["fields"] == ["receipt_required", "release_authority"]
    state = field.overview(database, blueprint_id)["exceptions"]
    assert state[0]["status"] == "accounts differ; scoped unknown recorded"
    assert "verified" not in str(state[0]).lower()
    # One person cannot be both sides of a disagreement.
    both_a = field.record_account(
        database, interview["id"],
        {
            "enrolment_id": solo["id"], "exception_ref": "inv-2000", "account_role": "worker",
            "account": "I did the work", "evidence_date": "2026-11-21", "recorded_by": "Ana",
        },
    )
    both_b = field.record_account(
        database, interview["id"],
        {
            "enrolment_id": solo["id"], "exception_ref": "inv-2000", "account_role": "acceptor",
            "account": "I accepted it", "evidence_date": "2026-11-21", "recorded_by": "Ana",
        },
    )
    same = problem(
        field.record_disagreement, database, blueprint_id,
        {
            "worker_account_id": both_a["id"], "acceptor_account_id": both_b["id"], "fields": ["x"],
            "evidence_date": "2026-11-21", "next_observation": "n", "scoped_unknown": "u", "recorded_by": "Ana",
        },
    )
    assert (same.status, same.code) == (422, "accounts_not_comparable")


# -------------------------------------------------------------- field use
def test_a_simulated_pass_cannot_close_the_field_use_ticket(tmp_path):
    """Expected (M8.1): a refusal with a reason is a valid dated decision; a decision pointing
    at a replay trial is recorded but does not close the ticket; a live trial does; a rehearsal
    participant never does; a correction supersedes."""
    database, blueprint_id, _, run_id = make_db(tmp_path)
    use = cohort(database, blueprint_id, "field_use")
    operator = enrol(database, blueprint_id, use["id"], "operator", "JD")
    body = {
        "enrolment_id": operator["id"], "decided_on": "2026-12-05", "decision_ref": "Release rule for duplicate-flag holds",
        "model_corrections": "Units were per invoice, not per line; the hold queue has two owners",
        "missing_observation": "How many holds are overridden by the CFO",
        "missing_observation_reason": "It changes whether the reviewer pool is binding",
        "evidence_held_at": "Private folder, AP-field/2026-12-05", "recorded_by": "Ana",
    }
    no_reason = problem(field.record_use_decision, database, blueprint_id, {**body, "decision": "declined"})
    assert no_reason.code == "reason_required"
    no_trial = problem(field.record_use_decision, database, blueprint_id, {**body, "decision": "bounded_trial"})
    assert no_trial.code == "trial_required"
    replay = store.create_trial(
        database, blueprint_id,
        {
            "decision_run_id": run_id, "basis": "operator_replay", "owner_role": "AP lead",
            "question": "Does earlier receipt matching release more exceptions?", "eligible": "Duplicate-flag exceptions",
            "excluded": "", "sample_rule": "Next consecutive eligible cases", "prediction": "Clerk time falls",
            "rival": "Supplier confirmation arrives late", "measures": ["released_cases"], "stop_if": "Any unapproved release",
            **PREREG,
        },
    )
    simulated = field.record_use_decision(
        database, blueprint_id, {**body, "decision": "bounded_trial", "trial_id": replay["id"]}
    )
    assert simulated["closes_ticket"] is False and "not live" in simulated["closes_ticket_because"]
    live = store.create_trial(
        database, blueprint_id,
        {
            "decision_run_id": run_id, "basis": "live_trial", "owner_role": "AP lead",
            "question": "Does earlier receipt matching release more exceptions?", "eligible": "Duplicate-flag exceptions",
            "excluded": "", "sample_rule": "Next consecutive eligible cases", "prediction": "Clerk time falls",
            "rival": "Supplier confirmation arrives late", "measures": ["released_cases"], "stop_if": "Any unapproved release",
            "approver": "Controller", "stopper": "Ops lead", "period": "Four weeks",
            "exception_handling": "Escalate", "rollback": "Return to the old route", **PREREG,
        },
    )
    corrected = field.record_use_decision(
        database, blueprint_id,
        {
            **body, "decision": "bounded_trial", "trial_id": live["id"], "supersedes_id": simulated["id"],
            "correction_reason": "The operator chose the live trial after the rehearsal",
        },
    )
    assert corrected["closes_ticket"] is True and corrected["trial_basis"] == "live_trial"
    refusal_operator = enrol(database, blueprint_id, use["id"], "operator", "PL")
    refusal = field.record_use_decision(
        database, blueprint_id,
        {**body, "enrolment_id": refusal_operator["id"], "decision": "no_access",
         "refusal_reason": "Finance would not release the export", "decision_ref": "Export access"},
    )
    assert refusal["closes_ticket"] is True and refusal["trial_id"] is None
    rehearsal = enrol(database, blueprint_id, use["id"], "operator", "RH", synthetic=True)
    rehearsed = field.record_use_decision(
        database, blueprint_id,
        {**body, "enrolment_id": rehearsal["id"], "decision": "declined", "refusal_reason": "Rehearsal"},
    )
    assert rehearsed["closes_ticket"] is False and "rehearsal" in rehearsed["closes_ticket_because"]
    rows = field.overview(database, blueprint_id)["use_decisions"]
    assert [(row["id"], row["current"]) for row in rows[:2]] == [(simulated["id"], False), (corrected["id"], True)]


# --------------------------------------------------------- destination proof
def buyer_chain(database, blueprint_id, through, synthetic=False):
    sources = {
        name: add_source(database, blueprint_id, f"{name} {synthetic}")["id"]
        for name in ("order", "invoice", "settlement", "refund")
    }
    plan = [
        ("customer_problem", {}),
        ("sample_shared", {}),
        ("scoped_offer", {"amount_minor": 240000, "currency": "CAD"}),
        ("signed_order", {"evidence_source_id": sources["order"], "amount_minor": 240000, "currency": "CAD"}),
        ("invoice", {"evidence_source_id": sources["invoice"], "amount_minor": 240000, "currency": "CAD"}),
        ("cash_receipt", {"evidence_source_id": sources["settlement"], "amount_minor": 240000, "currency": "CAD"}),
        ("refund", {"evidence_source_id": sources["refund"], "amount_minor": 30000, "currency": "CAD"}),
    ]
    made, engagement_id = {}, None
    for kind, extra in plan:
        row = engagements.record_artifact(
            database, blueprint_id,
            {
                "track": "buyer", "kind": kind, "scope": "Pilot for the AP exception queue",
                "evidence_label": "Call notes", "engagement_id": engagement_id, "synthetic": synthetic,
                **({"occurred_on": "2026-12-01"} if kind in ("invoice", "cash_receipt", "refund") else {}), **extra,
            },
        )
        engagement_id = row["id"]
        made[kind] = row["history"][-1]["id"]  # the record's own id; "id" is the engagement
        if kind == through:
            break
    return made


def test_no_record_substitutes_for_another_destination_proof(tmp_path):
    """Expected (M8.2): cash needs the buyer's cash receipt (an invoice or a signed agreement is
    not cash); only a buyer speaks for a pilot, an operator for a product transfer, a hiring
    reviewer for an interview; a process result needs an operator measurement; the amount is read
    from the receipt; an archive needs its approved scope and retention basis; no-response and
    missing carry no receipt."""
    database, blueprint_id, _, run_id = make_db(tmp_path)
    destination = cohort(database, blueprint_id, "destination")
    buyer = enrol(database, blueprint_id, destination["id"], "buyer", "BU")
    operator = enrol(database, blueprint_id, destination["id"], "operator", "OP")
    reviewer = enrol(database, blueprint_id, destination["id"], "hiring_reviewer", "HR")
    chain = buyer_chain(database, blueprint_id, "refund")

    def proof_of(enrolment, destination_key, outcome, **extra):
        return field.record_destination_proof(
            database, blueprint_id,
            {
                "enrolment_id": enrolment["id"], "destination": destination_key, "outcome": outcome,
                "observed_on": "2026-12-08", "recorded_by": "Ana", **extra,
            },
        )

    invoiced = problem(proof_of, buyer, "pilot", "paid", commercial_artifact_id=chain["invoice"])
    assert (invoiced.status, invoiced.code) == (422, "substitution_refused")
    signed = problem(proof_of, buyer, "pilot", "paid", commercial_artifact_id=chain["signed_order"])
    assert signed.code == "substitution_refused"
    bare = problem(proof_of, buyer, "pilot", "paid")
    assert bare.code == "evidence_required"
    by_operator = problem(proof_of, operator, "pilot", "paid", commercial_artifact_id=chain["cash_receipt"])
    assert by_operator.code == "substitution_refused"
    wrong_outcome = problem(proof_of, buyer, "pilot", "assessed")
    assert wrong_outcome.code == "outcome_not_for_destination"
    paid = proof_of(buyer, "pilot", "paid", commercial_artifact_id=chain["cash_receipt"])
    assert (paid["support_kind"], paid["amount_minor"], paid["currency"]) == ("buyer_receipt", "240000", "CAD")
    refunded = proof_of(
        buyer, "pilot", "refunded", commercial_artifact_id=chain["refund"],
        supersedes_id=paid["id"], correction_reason="A part refund followed the payment",
    )
    assert (refunded["amount_minor"], refunded["commercial_artifact_kind"]) == ("30000", "refund")
    receipt_on_silence = problem(proof_of, buyer, "pilot", "no_response", commercial_artifact_id=chain["cash_receipt"], supersedes_id=refunded["id"], correction_reason="x")
    assert receipt_on_silence.code == "substitution_refused"
    # A hiring reviewer's assessment is not a buyer receipt or an operator measurement.
    career = engagements.record_artifact(
        database, blueprint_id,
        {"track": "career", "kind": "sample_reviewed", "scope": "AP analyst posting", "evidence_label": "Posting 2026-12-01"},
    )
    feedback_source = add_source(database, blueprint_id, "Interviewer feedback")
    feedback = engagements.record_artifact(
        database, blueprint_id,
        {
            "track": "career", "kind": "interview_feedback", "scope": "AP analyst posting",
            "engagement_id": career["id"], "evidence_source_id": feedback_source["id"],
        },
    )
    assessed = proof_of(reviewer, "interview", "assessed", commercial_artifact_id=feedback["history"][-1]["id"], approved_scope="Redacted work sample, reviewer note")
    assert assessed["support_kind"] == "hiring_review"
    cash_as_hiring = problem(proof_of, operator, "interview", "assessed", commercial_artifact_id=chain["cash_receipt"])
    assert cash_as_hiring.code == "substitution_refused"
    # An operator measurement supports a process result, nothing else does.
    trial = store.create_trial(
        database, blueprint_id,
        {
            "decision_run_id": run_id, "basis": "operator_replay", "owner_role": "AP lead",
            "question": "q", "eligible": "e", "excluded": "", "sample_rule": "s", "prediction": "p",
            "rival": "r", "measures": ["m"], "stop_if": "x", **PREREG,
        },
    )
    handling = proof.create_definition(
        database, blueprint_id,
        {
            "definition_key": "handling", "kind": "handling_time", "unit": "minutes",
            "direction": "lower_is_better", "eligible_population": "Released", "aggregation": "mean",
            "inclusion": "Released cases", "exclusion": "", "time_window": "Calendar week",
            "missing_data": "exclude_and_report", "created_by": "Ana",
        },
    )
    handling_export = add_source(database, blueprint_id, "Handling export")
    measured = proof.record_measurement(
        database, trial["id"],
        {
            "definition_id": handling["id"], "role": "intervention", "period_start": "2026-11-01",
            "period_end": "2026-11-28", "quantity": "9.5", "attribution_limits": "Single site",
            "recorded_by": "Ana",
            "sources": [{"source_id": handling_export["id"], "row_locator": "rows 2-40"}],
        },
    )
    receipt_for_process = problem(proof_of, operator, "product_transfer", "measured", commercial_artifact_id=chain["cash_receipt"])
    assert receipt_for_process.code == "substitution_refused"
    verify_measurement(database, blueprint_id, measured)
    process = proof_of(operator, "product_transfer", "measured", trial_measurement_id=measured["id"])
    assert (process["support_kind"], process["trial_measurement_id"]) == ("operator_measurement", measured["id"])
    archive = problem(proof_of, operator, "product_transfer", "declined", archive_location="Private folder / AP", supersedes_id=process["id"], correction_reason="x")
    assert archive.code == "scope_required"
    # The schema holds the same line for a writer that skips this module.
    with pytest.raises(sqlite3.IntegrityError, match="no record substitutes"):
        raw(
            database,
            """INSERT INTO field_destination_proofs(id,blueprint_id,enrolment_id,destination,outcome,
                 support_kind,commercial_artifact_id,observed_on,recorded_by)
               VALUES('p1',?,?,'pilot','paid','buyer_receipt',?,'2026-12-08','Ana')""",
            (blueprint_id, buyer["id"], chain["invoice"]),
        )
    with pytest.raises(sqlite3.IntegrityError, match="append-only"):
        raw(database, "UPDATE field_destination_proofs SET note='x' WHERE id=?", (paid["id"],))


def test_a_synthetic_receipt_cannot_back_a_real_participants_payment(tmp_path):
    """Expected: a synthetic engagement record does not support a real buyer's 'paid', and a
    rehearsal participant is not counted as a paid pilot anywhere."""
    database, blueprint_id, _, _ = make_db(tmp_path)
    destination = cohort(database, blueprint_id, "destination")
    buyer = enrol(database, blueprint_id, destination["id"], "buyer", "BU")
    chain = buyer_chain(database, blueprint_id, "cash_receipt", synthetic=True)
    refused = problem(
        field.record_destination_proof, database, blueprint_id,
        {
            "enrolment_id": buyer["id"], "destination": "pilot", "outcome": "paid",
            "commercial_artifact_id": chain["cash_receipt"], "observed_on": "2026-12-08", "recorded_by": "Ana",
        },
    )
    assert refused.code == "substitution_refused"
    rehearsal = enrol(database, blueprint_id, destination["id"], "buyer", "RB", synthetic=True)
    accepted = field.record_destination_proof(
        database, blueprint_id,
        {
            "enrolment_id": rehearsal["id"], "destination": "pilot", "outcome": "paid",
            "commercial_artifact_id": chain["cash_receipt"], "observed_on": "2026-12-08", "recorded_by": "Ana",
        },
    )
    assert accepted["amount_minor"] == "240000"
    report = field.denominators(database, blueprint_id, "2099-12-31")
    assert report["cohorts"][0]["destination"]["proofs"] == 0
    assert report["cohorts"][0]["rehearsal_excluded"] == 1
    assert report["cash"] == [] and report["pilots"]["synthetic_excluded"] == 1


# ---------------------------------------------------------------- usability
def test_a_usability_session_cannot_claim_more_than_its_tasks_show(tmp_path):
    """Expected (UX-11): a session is 'completed' only when it started unaided and all five tasks
    are logged completed; an assisted task logs its intervention; the reviewer of the artifact is
    not the participant; the instrument keeps device, accommodations, version and data basis."""
    database, blueprint_id, _, _ = make_db(tmp_path)
    usability = cohort(database, blueprint_id, "usability")
    learner = enrol(database, blueprint_id, usability["id"], "usability_participant", "UL")
    reviewer = enrol(database, blueprint_id, usability["id"], "hiring_reviewer", "HR")
    tasks = [{"task_key": key, "result": "completed"} for key in field.TASK_KEYS]
    base = {
        "enrolment_id": learner["id"], "participant_role": "unfamiliar_learner", "facilitator": "Ana",
        "prior_familiarity": "Never used a process-mapping tool", "device": "Laptop, Chrome 131",
        "accommodations": "Large text", "app_version": "4.0.0+w3d", "data_basis": "seeded",
        "started_at": "2026-12-04T09:00:00Z", "ended_at": "2026-12-04T09:52:00Z", "active_minutes": 41,
        "started_unaided": True, "outcome": "completed", "recorded_by": "Ana",
        "artifact_ref": "export:exp_2026-12-04_packet.pdf",
    }
    short = problem(field.record_usability, database, blueprint_id, {**base, "tasks": tasks[:4]})
    assert (short.status, short.code) == (422, "outcome_overclaim")
    aided_start = problem(field.record_usability, database, blueprint_id, {**base, "tasks": tasks, "started_unaided": False})
    assert aided_start.code == "outcome_overclaim"
    no_note = problem(
        field.record_usability, database, blueprint_id,
        {**base, "outcome": "assisted", "tasks": [{"task_key": "explain_hold", "result": "assisted"}]},
    )
    assert no_note.code == "intervention_required"
    assisted_tasks = tasks[:3] + [
        {
            "task_key": "explain_hold", "result": "assisted", "interventions": 2,
            "intervention_note": "Pointed at the hold lane twice", "first_wrong_turn": "Opened Sources first",
            "errors": "Misread the red edge", "participant_words": "Why is it stopping here?",
        },
        {"task_key": "produce_artifact", "result": "abandoned"},
    ]
    session = field.record_usability(
        database, blueprint_id, {**base, "outcome": "assisted", "tasks": assisted_tasks}
    )
    by_key = {task["task_key"]: task for task in session["tasks"]}
    assert by_key["explain_hold"]["participant_words"] == "Why is it stopping here?"
    assert by_key["produce_artifact"]["result"] == "abandoned"
    assert (session["device"], session["accommodations"], session["data_basis"]) == ("Laptop, Chrome 131", "Large text", "seeded")
    self_review = problem(
        field.record_usability_review, database, session["id"],
        {"enrolment_id": learner["id"], "blind_to_method": True, "decision_would_make": "d", "fact_to_verify_first": "f", "recorded_by": "Ana"},
    )
    assert self_review.code == "reviewer_is_participant"
    reviewed = field.record_usability_review(
        database, session["id"],
        {
            "enrolment_id": reviewer["id"], "blind_to_method": True,
            "decision_would_make": "Fund the exception diagnostic", "fact_to_verify_first": "The overflow count", "recorded_by": "Ana",
        },
    )
    assert reviewed["reviews"][0]["blind_to_method"] is True
    report = field.denominators(database, blueprint_id, "2099-12-31")["cohorts"][0]
    assert report["usability"] == {
        "sessions": 1, "completed": 0, "assisted": 1, "abandoned": 0, "enrolled_without_session": 1,
        "completed_over_enrolled": {"numerator": 0, "denominator": 2, "text": "0 of 2", "rate": 0.0},
    }


# ------------------------------------------------- pilots, cash and trials
def test_pilots_cash_and_trials_keep_declines_and_silence_in_the_denominator(tmp_path):
    """Expected: of four real offers one started, one declined, one went silent and one is open
    (1 of 4); cash is by currency and period with the refund separate; an offer in a synthetic
    pilot is listed apart; a reviewed live trial is counted over every live trial."""
    database, blueprint_id, _, run_id = make_db(tmp_path)

    def chain(kinds, synthetic=False):
        engagement_id = None
        source = add_source(database, blueprint_id, f"evidence {len(kinds)} {synthetic}")["id"]
        for kind in kinds:
            extra = {"amount_minor": 100000, "currency": "CAD"} if kind in ("scoped_offer", "invoice", "cash_receipt", "refund") else {}
            if kind in ("signed_order", "invoice", "cash_receipt", "refund"):
                extra["evidence_source_id"] = add_source(database, blueprint_id, f"{kind} {engagement_id} {synthetic}")["id"]
            if kind == "refund":
                extra["amount_minor"] = 20000
            row = engagements.record_artifact(
                database, blueprint_id,
                {
                    "track": "buyer", "kind": kind, "scope": "Pilot", "evidence_label": "Notes",
                    "engagement_id": engagement_id, "synthetic": synthetic,
                **({"occurred_on": "2026-12-01"} if kind in ("invoice", "cash_receipt", "refund") else {}), **extra,
                },
            )
            engagement_id = engagement_id or row["id"]
        return source

    chain(["customer_problem", "sample_shared", "scoped_offer", "signed_order", "invoice", "cash_receipt", "refund"])
    chain(["customer_problem", "sample_shared", "scoped_offer", "declined"])
    chain(["customer_problem", "sample_shared", "scoped_offer", "no_response"])
    chain(["customer_problem", "sample_shared", "scoped_offer"])
    chain(["customer_problem", "sample_shared", "scoped_offer", "signed_order"], synthetic=True)
    live = store.create_trial(
        database, blueprint_id,
        {
            "decision_run_id": run_id, "basis": "live_trial", "owner_role": "AP lead", "question": "q",
            "eligible": "e", "excluded": "", "sample_rule": "s", "prediction": "p", "rival": "r",
            "measures": ["m"], "stop_if": "x", "approver": "Controller", "stopper": "Ops lead",
            "period": "Four weeks", "exception_handling": "Escalate", "rollback": "Return", **PREREG,
        },
    )
    report = field.denominators(database, blueprint_id, "2099-12-31")
    pilots = report["pilots"]
    assert (pilots["offered"], pilots["started"], pilots["declined"], pilots["no_response"], pilots["offered_open"]) == (4, 1, 1, 1, 1)
    assert pilots["started_over_offered"]["text"] == "1 of 4" and pilots["synthetic_excluded"] == 1
    assert len(report["cash"]) == 1
    cash = report["cash"][0]
    assert (cash["currency"], cash["invoiced_minor"], cash["collected_minor"], cash["refunded_minor"], cash["net_collected_minor"]) == (
        "CAD", "100000", "100000", "20000", "80000",
    )
    trials = report["trials"]
    assert trials["eligible_live_trials"] == 1 and trials["states"] == {"preregistered": 1}
    assert trials["reviewed_over_eligible"]["text"] == "0 of 1"
    assert live["id"]
    assert report["claim_limits"][0].startswith("One favourable case documents an example")


def live_trial(database, blueprint_id, run_id) -> dict:
    """A preregistered live trial: its controls are agreed before it starts."""
    return store.create_trial(
        database,
        blueprint_id,
        {
            "decision_run_id": run_id, "basis": "live_trial", "owner_role": "AP lead",
            "question": "Does earlier receipt matching release more exceptions?",
            "eligible": "Duplicate-flag exceptions", "excluded": "",
            "sample_rule": "Next consecutive eligible cases", "prediction": "Clerk time falls",
            "rival": "Supplier confirmation arrives late", "measures": ["released_cases"],
            "stop_if": "Any unapproved release", "approver": "Controller", "stopper": "Ops lead",
            "period": "Four weeks", "exception_handling": "Escalate", "rollback": "Return",
            **PREREG,
        },
    )


def measured_live_trial(database, blueprint_id, run_id) -> dict:
    """A live trial with one sourced observed figure: the subject of a review."""
    trial = live_trial(database, blueprint_id, run_id)
    handling = proof.create_definition(
        database,
        blueprint_id,
        {
            "definition_key": "handling", "kind": "handling_time", "unit": "minutes",
            "direction": "lower_is_better", "eligible_population": "Released cases",
            "aggregation": "mean", "inclusion": "Released cases", "exclusion": "",
            "time_window": "Calendar week", "missing_data": "exclude_and_report",
            "created_by": "Ana",
        },
    )
    export = add_source(database, blueprint_id, "Handling export")
    return proof.record_measurement(
        database,
        trial["id"],
        {
            "definition_id": handling["id"], "role": "intervention",
            "period_start": "2026-11-01", "period_end": "2026-11-28", "quantity": "9.5",
            "attribution_limits": "Single site; no comparator", "recorded_by": "Ana",
            "sources": [{"source_id": export["id"], "row_locator": "rows 2-40"}],
        },
    )


def review_of(recorded, **extra) -> dict:
    return {
        "subject_type": "trial_measurement", "subject_id": recorded["id"],
        "proposed_verdict": "9.5 minutes mean handling time",
        "signed_off_scope": "Week of 2026-11-02, one site",
        **extra,
    }


def verify_measurement(database, blueprint_id, recorded, quantity="9.5") -> dict:
    """An independent reviewer reproduces the figure and accepts it (W9-R1: what a process result cites)."""
    return proof.record_review(
        database,
        blueprint_id,
        review_of(
            recorded, reviewer_role="independent", reviewer="Priya Nair", decision="accepted",
            rationale="Reproduced from the export rows.", reproduced_quantity=quantity,
        ),
    )


def test_an_operator_inconclusive_review_is_not_counted_as_independently_reviewed(tmp_path):
    """F-02: the UX-12 trial total reads independence from the standing review events, so an
    operator's own inconclusive decision is not "independently reviewed"; an independent
    reviewer's decision is."""
    database, blueprint_id, _, run_id = make_db(tmp_path)
    recorded = measured_live_trial(database, blueprint_id, run_id)
    proof.record_review(
        database,
        blueprint_id,
        review_of(
            recorded, reviewer_role="operator", reviewer="Ana", decision="inconclusive",
            rationale="Two shifts are missing from the export.",
        ),
    )
    trials = field.denominators(database, blueprint_id, "2099-12-31")["trials"]
    assert trials["eligible_live_trials"] == 1
    assert trials["states"] == {"inconclusive": 1}
    assert trials["independently_reviewed_inconclusive"] == 0
    assert trials["reviewed_over_eligible"]["text"] == "0 of 1"
    # The same decision from an independent reviewer is one, and is counted as a review.
    proof.record_review(
        database,
        blueprint_id,
        review_of(
            recorded, reviewer_role="independent", reviewer="Priya Nair",
            decision="inconclusive", rationale="Two shifts are missing from the export.",
        ),
    )
    trials = field.denominators(database, blueprint_id, "2099-12-31")["trials"]
    assert trials["independently_reviewed_inconclusive"] == 1
    assert trials["reviewed_over_eligible"]["text"] == "1 of 1"


def test_an_independent_rejection_is_a_negative_result_and_stays_in_the_denominator(tmp_path):
    """F-02: an independent rejection is the clearest negative result and is counted over every
    eligible live trial; an operator's own rejection counts as neither."""
    database, blueprint_id, _, run_id = make_db(tmp_path)
    rejected = measured_live_trial(database, blueprint_id, run_id)
    proof.record_review(
        database,
        blueprint_id,
        review_of(
            rejected, reviewer_role="independent", reviewer="Priya Nair", decision="rejected",
            rationale="The export starts two days late; the mean does not hold.",
            contrary_evidence="The first recorded shift is 2026-11-04.",
        ),
    )
    own = measured_live_trial(database, blueprint_id, run_id)
    proof.record_review(
        database,
        blueprint_id,
        review_of(
            own, reviewer_role="operator", reviewer="Ana", decision="rejected",
            rationale="Not convinced by my own figure.",
        ),
    )
    trials = field.denominators(database, blueprint_id, "2099-12-31")["trials"]
    assert trials["eligible_live_trials"] == 2
    assert trials["states"] == {"disputed": 2}
    assert trials["independently_reviewed_negative"] == 1
    assert trials["independently_reviewed_positive"] == 0
    assert trials["independently_reviewed_inconclusive"] == 0
    assert trials["reviewed_over_eligible"]["text"] == "1 of 2"


def test_a_rehearsal_receipt_inside_a_real_chain_is_listed_apart_not_cash(tmp_path):
    """F-04: a synthetic (rehearsal) money row on an otherwise real engagement adds nothing to
    report["cash"]; it is counted in synthetic_excluded instead."""
    database, blueprint_id, _, _ = make_db(tmp_path)
    engagement_id = None
    plan = (
        ("customer_problem", {}),
        ("sample_shared", {}),
        ("scoped_offer", {"amount_minor": 100000, "currency": "CAD"}),
        ("signed_order", {"amount_minor": 100000, "currency": "CAD"}),
        ("invoice", {"amount_minor": 100000, "currency": "CAD"}),
        ("cash_receipt", {"amount_minor": 100000, "currency": "CAD"}),
        ("refund", {"amount_minor": 20000, "currency": "CAD"}),
    )
    for kind, extra in plan:
        if kind in ("signed_order", "invoice", "cash_receipt", "refund"):
            extra = {
                **extra,
                "evidence_source_id": add_source(database, blueprint_id, f"{kind} evidence")["id"],
            }
        if kind == "refund":
            legacy_mixed_record(
                database, blueprint_id, engagement_id, "refund", synthetic=True,
                source_id=extra["evidence_source_id"], amount=extra["amount_minor"],
            )
            continue
        row = engagements.record_artifact(
            database,
            blueprint_id,
            {
                "track": "buyer", "kind": kind, "scope": "Real pilot", "evidence_label": "Notes",
                "engagement_id": engagement_id, "synthetic": False,
                **({"occurred_on": "2026-12-01"} if kind in ("invoice", "cash_receipt", "refund") else {}), **extra,
            },
        )
        engagement_id = row["id"]
    report = field.denominators(database, blueprint_id, "2099-12-31")
    # The real receipt is cash; the rehearsal refund beside it is listed apart and counted
    # nowhere in the total.
    assert len(report["cash"]) == 1
    cash = report["cash"][0]
    assert (
        cash["invoiced_minor"], cash["collected_minor"], cash["refunded_minor"],
        cash["net_collected_minor"],
    ) == ("100000", "100000", "0", "100000")
    assert report["pilots"]["synthetic_excluded"] == 1
    assert (report["pilots"]["offered"], report["pilots"]["started"]) == (1, 1)


# ----------------------------------------------------- schema and the routes
def test_the_field_tables_exist_at_schema_30_and_the_triggers_hold_for_a_raw_writer(tmp_path):
    """Expected: the current schema; a raw writer cannot skip the cohort, the role fit or the consent."""
    database, blueprint_id, _, _ = make_db(tmp_path)
    connection = sqlite3.connect(database.path)
    try:
        assert connection.execute("PRAGMA user_version").fetchone()[0] == SCHEMA_VERSION
        names = {row[0] for row in connection.execute("SELECT name FROM sqlite_master WHERE type='table'")}
    finally:
        connection.close()
    assert {
        "field_cohorts", "field_enrolments", "field_enrolment_events", "field_interviews",
        "field_interview_cases", "field_interview_accounts", "field_account_disagreements",
        "field_first_day", "field_transfer_attempts", "field_transfer_changes",
        "field_use_decisions", "field_destination_proofs", "field_usability_sessions",
        "field_usability_tasks", "field_usability_reviews",
    } <= names
    learning = cohort(database, blueprint_id)
    with pytest.raises(sqlite3.IntegrityError, match="role does not belong"):
        raw(
            database,
            """INSERT INTO field_enrolments(id,blueprint_id,cohort_id,role,participant_label,participant_key,
                 consent,consent_scope,consent_at,eligibility,recorded_by)
               VALUES('e1',?,?,'buyer','B','b','granted','scope','2026-12-01','eligible','Ana')""",
            (blueprint_id, learning["id"]),
        )
    with pytest.raises(sqlite3.IntegrityError):
        raw(
            database,
            """INSERT INTO field_enrolments(id,blueprint_id,cohort_id,role,participant_label,participant_key,
                 consent,eligibility,recorded_by)
               VALUES('e2',?,?,'learner','L','l','granted','eligible','Ana')""",
            (blueprint_id, learning["id"]),
        )


def test_the_routes_record_and_report_and_name_a_refusal(tmp_path):
    """Expected: the HTTP surface records a cohort, an enrolment and a first day and reads the
    overview and denominators; a refusal is a 409 consent_required; unknown fields are refused."""
    client = TestClient(create_app(Settings.for_test(tmp_path)))
    blueprint_id = client.post("/api/blueprints", json={"title": "Field", "mode": "business"}).json()["blueprint"]["id"]
    made = client.post(
        f"/api/blueprints/{blueprint_id}/field/cohorts",
        json={
            "kind": "learning", "name": "December", "eligibility_rule": "New to AP", "definition": "Invited in December",
            "observation_window": "One day then 7 days", "declared_delay_days": 7, "grader": "Independent",
            "criteria": "4/5 unaided with the binding constraint", "declared_by": "Ana",
        },
    )
    assert made.status_code == 201
    cohort_id = made.json()["id"]
    enrol_body = {
        "cohort_id": cohort_id, "role": "learner", "participant_label": "AB", "consent": "granted",
        "consent_scope": "Answers and timings are recorded to score the session", "eligibility": "eligible",
        "recorded_by": "Ana",
    }
    declined = client.post(
        f"/api/blueprints/{blueprint_id}/field/enrolments",
        json={**enrol_body, "participant_label": "CD", "consent": "declined", "consent_scope": None},
    )
    assert declined.status_code == 201 and declined.json()["consent"] == "declined"
    refused = client.post(
        f"/api/blueprints/{blueprint_id}/field/first-day",
        json={
            "enrolment_id": declined.json()["id"], "case_key": "case-a", "started_at": "2026-12-01",
            "practitioner_exception": True, "omissions": "none", "recorded_by": "Ana",
        },
    )
    assert refused.status_code == 409 and refused.json()["code"] == "consent_required"
    enrolled = client.post(f"/api/blueprints/{blueprint_id}/field/enrolments", json=enrol_body).json()
    recorded = client.post(
        f"/api/blueprints/{blueprint_id}/field/first-day",
        json={
            "enrolment_id": enrolled["id"], "case_key": "case-a", "started_at": "2026-12-01",
            "practitioner_exception": True, "omissions": "Skipped the cost step", "recorded_by": "Ana",
        },
    )
    assert recorded.status_code == 201 and recorded.json()["result"] == "not graded"
    unknown = client.post(
        f"/api/blueprints/{blueprint_id}/field/first-day", json={"nonsense": 1}
    )
    assert unknown.status_code == 422
    overview = client.get(f"/api/blueprints/{blueprint_id}/field?as_of=2026-12-20").json()
    assert [item["participant_label"] for item in overview["enrolments"]] == ["CD", "AB"]
    report = client.get(f"/api/blueprints/{blueprint_id}/field/denominators?as_of=2026-12-20").json()["cohorts"][0]
    assert (report["approached"], report["refused"], report["enrolled"]) == (2, 1, 1)
    assert report["first_day"]["passes_over_enrolled"]["text"] == "0 of 1"
    assert report["retention"]["due"] == 1 and report["retention"]["due_open"] == 1
    assert client.get("/api/blueprints/nope/field").status_code == 404
    assert client.get(f"/api/blueprints/{blueprint_id}/field/denominators?as_of=garbage").status_code == 422


def test_trials_are_counted_as_of_the_report_date(tmp_path):
    """R2 bug-2: a trial created now did not exist on 2020-01-01."""
    database, blueprint_id, _, run_id = make_db(tmp_path, "asof_trial")
    live_trial(database, blueprint_id, run_id)
    assert field.denominators(database, blueprint_id, "2020-01-01")["trials"]["eligible_live_trials"] == 0
    assert field.denominators(database, blueprint_id, "2099-01-01")["trials"]["eligible_live_trials"] == 1


def backdate_trial_records(database, trial_id: str, day: str) -> None:
    """A throwaway rewrite of a trial's dates (triggers dropped on the copy only), so a past
    report date can be read against records that really were entered then."""
    connection = sqlite3.connect(database.path)
    try:
        for trigger in ("trial_measurements_no_update", "review_events_no_update"):
            connection.execute(f"DROP TRIGGER {trigger}")
        stamp = f"{day}T09:00:00.000Z"
        connection.execute("UPDATE trials SET created_at=? WHERE id=?", (stamp, trial_id))
        connection.execute("UPDATE trial_measurements SET recorded_at=? WHERE trial_id=?", (stamp, trial_id))
        connection.execute("UPDATE review_events SET recorded_at=?", (stamp,))
        connection.commit()
    finally:
        connection.close()


def test_a_later_measurement_correction_never_changes_an_earlier_trial_report(tmp_path):
    """R3-1: the subjects a review stands on are read as they stood on the report date, so
    correcting the measurement afterwards leaves the January report at "1 of 1"."""
    database, blueprint_id, _, run_id = make_db(tmp_path, "asof_amend")
    recorded = measured_live_trial(database, blueprint_id, run_id)
    proof.record_review(
        database,
        blueprint_id,
        review_of(
            recorded, reviewer_role="independent", reviewer="Priya Nair",
            decision="inconclusive", rationale="Two shifts are missing from the export.",
        ),
    )
    backdate_trial_records(database, recorded["trial_id"], "2026-01-05")
    before = field.denominators(database, blueprint_id, "2026-01-10")["trials"]
    assert before["independently_reviewed_inconclusive"] == 1
    assert before["reviewed_over_eligible"]["text"] == "1 of 1"

    connection = sqlite3.connect(database.path)
    connection.row_factory = sqlite3.Row
    try:
        original = connection.execute("SELECT * FROM trial_measurements WHERE id=?", (recorded["id"],)).fetchone()
        source = connection.execute(
            "SELECT * FROM trial_measurement_sources WHERE measurement_id=?", (recorded["id"],)
        ).fetchone()
    finally:
        connection.close()
    proof.record_measurement(
        database,
        recorded["trial_id"],
        {
            "definition_id": original["definition_id"], "role": original["role"],
            "period_start": original["period_start"], "period_end": original["period_end"],
            "quantity": "9.7", "attribution_limits": "Single site; no comparator",
            "recorded_by": "Ana", "supersedes_id": recorded["id"],
            "sources": [{"source_id": source["source_id"], "row_locator": "rows 2-41"}],
        },
    )
    after = field.denominators(database, blueprint_id, "2026-01-10")["trials"]
    assert after["independently_reviewed_inconclusive"] == 1
    assert after["reviewed_over_eligible"]["text"] == "1 of 1"
    # Today the correction stands and nobody has reviewed it yet.
    now = field.denominators(database, blueprint_id, "2099-12-31")["trials"]
    assert now["independently_reviewed_inconclusive"] == 0
    assert now["reviewed_over_eligible"]["text"] == "0 of 1"


def test_pilots_and_cash_read_at_a_past_date_ignore_later_entries(tmp_path, monkeypatch):
    """R3-4: a past as_of against entry-dated records (not only 2099): the December report
    holds the December chain; a chain entered in January, and a refund entered later, change
    nothing in it."""
    database, blueprint_id, _, _ = make_db(tmp_path, "asof_past")

    def chain(kinds, label):
        engagement_id = None
        for kind in kinds:
            extra = {"amount_minor": 100000, "currency": "CAD"} if kind in ("scoped_offer", "invoice", "cash_receipt", "refund") else {}
            if kind in ("signed_order", "invoice", "cash_receipt", "refund"):
                extra["evidence_source_id"] = add_source(database, blueprint_id, f"{label} {kind}")["id"]
            if kind in ("invoice", "cash_receipt", "refund"):
                extra["occurred_on"] = "2026-12-01"
            row = engagements.record_artifact(
                database, blueprint_id,
                {"track": "buyer", "kind": kind, "scope": "Pilot", "evidence_label": "Notes",
                 "engagement_id": engagement_id, "synthetic": False, **extra},
            )
            engagement_id = engagement_id or row["id"]
        return engagement_id

    monkeypatch.setattr(engagements, "_now", lambda: "2026-12-05T10:00:00.000Z")
    chain(["customer_problem", "sample_shared", "scoped_offer", "signed_order", "invoice", "cash_receipt"], "dec")
    december = field.denominators(database, blueprint_id, "2026-12-10")
    assert december["pilots"]["offered"] == 1 and december["pilots"]["started"] == 1
    assert [(row["period"], row["collected_minor"]) for row in december["cash"]] == [("2026-12", "100000")]
    assert field.denominators(database, blueprint_id, "2026-11-30")["cash"] == []

    monkeypatch.setattr(engagements, "_now", lambda: "2027-01-05T10:00:00.000Z")
    chain(["customer_problem", "sample_shared", "scoped_offer", "declined"], "jan")
    again = field.denominators(database, blueprint_id, "2026-12-10")
    assert again["pilots"] == december["pilots"] and again["cash"] == december["cash"]
    assert field.denominators(database, blueprint_id, "2027-01-10")["pilots"]["offered"] == 2


def test_cohort_counts_stay_frozen_when_records_change_after_as_of(tmp_path):
    """Retroactive as_of cuts off cohort interviews, field-use,
    destination, and usability counts — including post-as_of corrections."""
    database, blueprint_id, _, _ = make_db(tmp_path, "cohort_asof")
    now = datetime.now(timezone.utc)
    as_of_date = (now + timedelta(days=2)).strftime("%Y-%m-%d")
    later_at = (now + timedelta(days=10)).strftime("%Y-%m-%dT10:00:00.000Z")
    future_date = (now + timedelta(days=20)).strftime("%Y-%m-%d")

    interview_c = cohort(database, blueprint_id, "interview")
    use_c = cohort(database, blueprint_id, "field_use")
    dest_c = cohort(database, blueprint_id, "destination")
    usab_c = cohort(database, blueprint_id, "usability")

    op_int = enrol(database, blueprint_id, interview_c["id"], "operator", "OI")
    op_use = enrol(database, blueprint_id, use_c["id"], "operator", "OU")
    buyer = enrol(database, blueprint_id, dest_c["id"], "buyer", "DB")
    up1 = enrol(database, blueprint_id, usab_c["id"], "usability_participant", "UP1")

    iv1 = field.record_interview(
        database, blueprint_id,
        {
            "enrolment_id": op_int["id"], "interviewed_at": "2026-12-01",
            "period_start": "2026-11-01", "period_end": "2026-11-30",
            "costly_time": "Clerk minutes", "stop_errors": "Duplicate invoice", "recorded_by": "Ana",
        },
    )
    ud1 = field.record_use_decision(
        database, blueprint_id,
        {
            "enrolment_id": op_use["id"], "decided_on": "2026-12-01", "decision": "declined",
            "decision_ref": "Hold rule", "model_corrections": "Raised match", "refusal_reason": "Policy",
            "missing_observation": "Overrides", "missing_observation_reason": "No access",
            "evidence_held_at": "Notes", "recorded_by": "Ana",
        },
    )
    dp1 = field.record_destination_proof(
        database, blueprint_id,
        {"enrolment_id": buyer["id"], "destination": "pilot", "outcome": "declined", "observed_on": "2026-12-01", "recorded_by": "Ana"},
    )
    us1 = field.record_usability(
        database, blueprint_id,
        {
            "enrolment_id": up1["id"], "participant_role": "unfamiliar_learner", "facilitator": "Ana",
            "prior_familiarity": "None", "device": "Chrome", "accommodations": "None",
            "app_version": "4.0.0", "data_basis": "seeded", "started_at": "2026-12-01",
            "started_unaided": True, "outcome": "assisted", "recorded_by": "Ana", "tasks": [],
        },
    )

    before = {
        c["cohort"]["kind"]: c
        for c in field.denominators(database, blueprint_id, as_of_date)["cohorts"]
    }
    assert before["interview"]["interview"]["interviews"] == 1
    assert before["field_use"]["field_use"]["declined"] == 1
    assert before["destination"]["destination"]["outcomes"] == {"pilot:declined": 1}
    assert before["usability"]["usability"]["assisted"] == 1

    # Corrections recorded after as_of must not mutate the snapshot at as_of_date.
    raw(
        database,
        """INSERT INTO field_interviews(
             id,blueprint_id,enrolment_id,interviewed_at,period_start,period_end,
             costly_time,stop_errors,supersedes_id,correction_reason,recorded_by,recorded_at)
           VALUES('fiv_later',?,?, '2026-12-20','2026-11-01','2026-11-30',
             'Reviewer minutes','Duplicate invoice',?, 'Post-cutoff edit','Ana',?)""",
        (blueprint_id, op_int["id"], iv1["id"], later_at),
    )
    raw(
        database,
        """INSERT INTO field_use_decisions(
             id,blueprint_id,enrolment_id,decided_on,decision,decision_ref,model_corrections,
             refusal_reason,missing_observation,missing_observation_reason,evidence_held_at,
             supersedes_id,correction_reason,recorded_by,recorded_at)
           VALUES('fud_later',?,?, '2026-12-20','no_access','Hold rule','Raised match',
             'Access lost','Overrides','No access','Notes',?, 'Post-cutoff edit','Ana',?)""",
        (blueprint_id, op_use["id"], ud1["id"], later_at),
    )
    raw(
        database,
        """INSERT INTO field_destination_proofs(
             id,blueprint_id,enrolment_id,destination,outcome,observed_on,
             supersedes_id,correction_reason,recorded_by,recorded_at)
           VALUES('fdp_later',?,?, 'pilot','no_response','2026-12-20',?, 'Post-cutoff edit','Ana',?)""",
        (blueprint_id, buyer["id"], dp1["id"], later_at),
    )
    raw(
        database,
        """INSERT INTO field_usability_sessions(
             id,blueprint_id,enrolment_id,participant_role,facilitator,prior_familiarity,
             device,accommodations,app_version,data_basis,started_at,started_unaided,outcome,
             supersedes_id,correction_reason,recorded_by,recorded_at)
           VALUES('fus_later',?,?, 'unfamiliar_learner','Ana','None','Chrome','None','4.0.0',
             'seeded','2026-12-20',1,'abandoned',?, 'Post-cutoff edit','Ana',?)""",
        (blueprint_id, up1["id"], us1["id"], later_at),
    )

    frozen = {
        c["cohort"]["kind"]: c
        for c in field.denominators(database, blueprint_id, as_of_date)["cohorts"]
    }
    assert frozen["interview"]["interview"] == before["interview"]["interview"]
    assert frozen["field_use"]["field_use"] == before["field_use"]["field_use"]
    assert frozen["destination"]["destination"] == before["destination"]["destination"]
    assert frozen["usability"]["usability"] == before["usability"]["usability"]

    future = {
        c["cohort"]["kind"]: c
        for c in field.denominators(database, blueprint_id, future_date)["cohorts"]
    }
    assert future["field_use"]["field_use"].get("no_access") == 1
    assert future["destination"]["destination"]["outcomes"] == {"pilot:no_response": 1}
    assert future["usability"]["usability"]["abandoned"] == 1
