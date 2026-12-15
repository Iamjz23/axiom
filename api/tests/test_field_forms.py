"""W9: the field-recording gaps G1-G8 closed through the existing records.

Schema 38 adds clock times (HH:MM on the session's own date), the learner's confidence on the
first-day record and the artifact a usability participant produced. Every column is nullable, so
a record written before schema 38 stays readable as a date-only record. The first-day pass is
read from the linked assessment, never typed, and a rehearsal participant never counts.
"""

from __future__ import annotations

import sqlite3

import pytest

from axiom import assessments, engagements, field
from axiom import db as dbmod
from axiom.db import SCHEMA_VERSION, Database

from test_field import (
    ALL,
    legacy_mixed_record,
    verify_measurement,
    measured_live_trial,
    cohort,
    enrol,
    first_day,
    graded,
    make_db,
    problem,
    transfer,
    buyer_chain,
)
from test_migration_atomicity import v1_database


LATER = "2099-01-01T10:00:00Z"  # an assessment is stamped when entered, so a first day that follows it is later


def pretest(database, blueprint_id, case_key="case-a", learner="L1", session_id="pre-1"):
    return assessments.create_assessment(
        database,
        blueprint_id,
        {
            "learner": learner, "session_id": session_id, "case_key": case_key, "question": "Before the example, what limits it?",
            "answer": "serves", "score": 2, "binding_correct": False, "revision": 1, "help_used": [],
        },
    )


# ------------------------------------------------------------- G1 / G2: links
def test_a_first_day_pass_is_read_from_the_linked_assessment(tmp_path):
    """Expected: a first day linked to a finalized assessment and a pretest reads its pass from the
    link and shows the pretest score, and Counts shows one assessed unaided pass; an unlinked first
    day is 'not graded' and adds no pass."""
    database, blueprint_id, branch_id, _ = make_db(tmp_path)
    learning = cohort(database, blueprint_id)
    real = enrol(database, blueprint_id, learning["id"], "learner", "L1")
    unlinked = enrol(database, blueprint_id, learning["id"], "learner", "L2")
    assessment = graded(database, blueprint_id, branch_id, "r-A", "case-a", ALL)
    pre = pretest(database, blueprint_id)

    linked = first_day(
        database, blueprint_id, real["id"], assessment["id"], pretest_assessment_id=pre["id"], started_at=LATER
    )
    assert linked["protocol_assessment_id"] == assessment["id"]
    assert linked["pretest"]["score"] == 2 and linked["pretest_status"] == "recorded"
    assert linked["result"].startswith("passed")
    assert first_day(database, blueprint_id, unlinked["id"])["result"] == "not graded"

    report = field.denominators(database, blueprint_id, "2099-12-31")["cohorts"][0]
    assert report["first_day"]["recorded"] == 2
    assert report["first_day"]["assessed"] == 1
    assert report["first_day"]["unaided_passes"] == 1


def test_a_rehearsal_learners_first_day_is_listed_and_never_counted(tmp_path):
    """Expected: a rehearsal learner's linked, passing first day is stored and listed, but the
    cohort counts it nowhere: not recorded, not assessed, not a pass, and it is named as excluded."""
    database, blueprint_id, branch_id, _ = make_db(tmp_path)
    learning = cohort(database, blueprint_id)
    rehearsal = enrol(database, blueprint_id, learning["id"], "learner", "RL", synthetic=True)
    assessment = graded(database, blueprint_id, branch_id, "r-R", "case-a", ALL)
    day = first_day(database, blueprint_id, rehearsal["id"], assessment["id"])
    assert day["result"].startswith("passed")  # the record itself is kept and readable
    assert [row["id"] for row in field.overview(database, blueprint_id)["first_day"]] == [day["id"]]

    report = field.denominators(database, blueprint_id, "2099-12-31")["cohorts"][0]
    assert report["rehearsal_excluded"] == 1
    assert (report["first_day"]["recorded"], report["first_day"]["assessed"]) == (0, 0)
    assert (report["first_day"]["unaided_passes"], report["first_day"]["independent_passes"]) == (0, 0)


def test_a_first_day_refuses_a_link_that_is_not_its_own_case_or_notebook(tmp_path):
    """Expected: an assessment of another case, a pretest of another case and an id that is not in
    the notebook are each refused with a named reason; nothing is stored."""
    database, blueprint_id, branch_id, _ = make_db(tmp_path)
    learning = cohort(database, blueprint_id)
    person = enrol(database, blueprint_id, learning["id"], "learner", "L1")
    wrong_case = graded(database, blueprint_id, branch_id, "r-B", "case-b", ALL)
    assert problem(first_day, database, blueprint_id, person["id"], wrong_case["id"]).code == "case_mismatch"
    assert problem(first_day, database, blueprint_id, person["id"], "pa_missing").code == "invalid_reference"
    other_pretest = pretest(database, blueprint_id, "case-b")
    mismatch = problem(
        first_day, database, blueprint_id, person["id"], pretest_assessment_id=other_pretest["id"], started_at=LATER
    )
    assert mismatch.code == "case_mismatch"
    missing = problem(first_day, database, blueprint_id, person["id"], pretest_assessment_id="asm_missing")
    assert missing.code == "invalid_reference"
    assert field.overview(database, blueprint_id)["first_day"] == []


# ------------------------------------------------------- G3 / G7: clock times
def test_every_session_record_keeps_its_clock_start_and_end_and_a_date_only_record_still_reads(tmp_path):
    """Expected: a first day, a return, a decision and a proof store and show HH:MM start and end;
    a record that gives neither stays a date-only record (null clocks)."""
    database, blueprint_id, branch_id, _ = make_db(tmp_path)
    learning = cohort(database, blueprint_id)
    learner = enrol(database, blueprint_id, learning["id"], "learner", "L1")
    dated_only = enrol(database, blueprint_id, learning["id"], "learner", "L2")
    clocked = first_day(database, blueprint_id, learner["id"], started_clock="09:30", ended_clock="13:05")
    assert (clocked["started_clock"], clocked["ended_clock"]) == ("09:30", "13:05")
    plain = first_day(database, blueprint_id, dated_only["id"])
    assert (plain["started_clock"], plain["ended_clock"]) == (None, None)

    back = transfer(
        database, blueprint_id, learner["id"], clocked["id"], started_clock="10:00", ended_clock="10:14"
    )
    assert (back["started_clock"], back["ended_clock"]) == ("10:00", "10:14")

    field_use = cohort(database, blueprint_id, "field_use")
    operator = enrol(database, blueprint_id, field_use["id"], "operator", "OP")
    decision = field.record_use_decision(
        database, blueprint_id,
        {
            "enrolment_id": operator["id"], "decided_on": "2026-12-05", "decision": "declined",
            "decision_ref": "Hold rule", "model_corrections": "Raised the match time", "refusal_reason": "Legal",
            "missing_observation": "Hold times", "missing_observation_reason": "No access",
            "evidence_held_at": "Operator notes", "started_clock": "14:00", "ended_clock": "14:40", "recorded_by": "Ana",
        },
    )
    assert (decision["started_clock"], decision["ended_clock"]) == ("14:00", "14:40")

    destination = cohort(database, blueprint_id, "destination")
    buyer = enrol(database, blueprint_id, destination["id"], "buyer", "BU")
    proof = field.record_destination_proof(
        database, blueprint_id,
        {
            "enrolment_id": buyer["id"], "destination": "pilot", "outcome": "declined", "observed_on": "2026-12-08",
            "started_clock": "16:10", "ended_clock": "16:25", "recorded_by": "Ana",
        },
    )
    assert (proof["started_clock"], proof["ended_clock"]) == ("16:10", "16:25")

    interviewing = cohort(database, blueprint_id, "interview")
    lead = enrol(database, blueprint_id, interviewing["id"], "operator", "JD")
    interview = field.record_interview(
        database, blueprint_id,
        {
            "enrolment_id": lead["id"], "interviewed_at": "2026-12-02", "period_start": "2026-10-01",
            "period_end": "2026-11-30", "costly_time": "Clerk minutes", "stop_errors": "A duplicate payment",
            "started_clock": "08:00", "ended_clock": "08:45", "recorded_by": "Ana",
        },
    )
    assert (interview["started_clock"], interview["ended_clock"]) == ("08:00", "08:45")
    overview = field.overview(database, blueprint_id)
    assert {row["started_clock"] for row in overview["first_day"]} == {"09:30", None}


@pytest.mark.parametrize(
    "extra, code",
    [
        ({"started_clock": "9:30", "ended_clock": "13:05"}, "invalid_time"),
        ({"started_clock": "24:00", "ended_clock": "24:30"}, "invalid_time"),
        ({"started_clock": "09:30"}, "invalid_period"),
        ({"ended_clock": "13:05"}, "invalid_period"),
        ({"started_clock": "13:05", "ended_clock": "09:30"}, "invalid_period"),
    ],
)
def test_a_clock_time_is_refused_when_it_is_malformed_half_given_or_ends_before_it_starts(tmp_path, extra, code):
    """Expected: a malformed time, one end without the other and an end before the start are each a
    422 with a named code, and no first-day record is stored."""
    database, blueprint_id, _, _ = make_db(tmp_path)
    learning = cohort(database, blueprint_id)
    person = enrol(database, blueprint_id, learning["id"], "learner", "L1")
    refused = problem(first_day, database, blueprint_id, person["id"], **extra)
    assert (refused.status, refused.code) == (422, code)
    assert field.overview(database, blueprint_id)["first_day"] == []


# ----------------------------------------------------------- G6: confidence
def test_the_learners_confidence_is_recorded_with_the_first_day_and_bounded(tmp_path):
    """Expected: a whole-number confidence from 0 to 100 is stored on the first-day record and
    shown; a missing one reads as null (never zero); 101, -1, a fraction and a boolean are refused."""
    database, blueprint_id, _, _ = make_db(tmp_path)
    learning = cohort(database, blueprint_id)
    people = [enrol(database, blueprint_id, learning["id"], "learner", name) for name in ("L1", "L2", "L3")]
    zero = first_day(database, blueprint_id, people[0]["id"], learner_confidence=0)
    assert zero["learner_confidence"] == 0
    assert first_day(database, blueprint_id, people[1]["id"], learner_confidence=70)["learner_confidence"] == 70
    assert first_day(database, blueprint_id, people[2]["id"])["learner_confidence"] is None
    extra = enrol(database, blueprint_id, learning["id"], "learner", "L4")
    for bad in (101, -1, 55.5, True, "high"):
        refused = problem(first_day, database, blueprint_id, extra["id"], learner_confidence=bad)
        assert (refused.status, refused.code) == (422, "invalid_record"), bad


# ----------------------------------------------- G7 / G8: usability session
def usability_base(learner_id):
    return {
        "enrolment_id": learner_id, "participant_role": "unfamiliar_learner", "facilitator": "Ana",
        "prior_familiarity": "Never used a process-mapping tool", "device": "Laptop, Chrome 131",
        "accommodations": "Large text", "app_version": "4.0.0+w9", "data_basis": "seeded",
        "started_at": "2026-12-04", "started_unaided": True, "outcome": "assisted", "recorded_by": "Ana",
    }


def test_a_usability_session_keeps_clock_times_task_times_and_the_artifact_it_produced(tmp_path):
    """Expected: clock start/end, per-task mm:ss times and the produced artifact reference are
    stored and read back from the session, so a blind reviewer gets the artifact from it."""
    database, blueprint_id, _, _ = make_db(tmp_path)
    usability = cohort(database, blueprint_id, "usability")
    learner = enrol(database, blueprint_id, usability["id"], "usability_participant", "UL")
    reviewer = enrol(database, blueprint_id, usability["id"], "hiring_reviewer", "HR")
    session = field.record_usability(
        database, blueprint_id,
        {
            **usability_base(learner["id"]), "started_clock": "09:00", "ended_clock": "09:52",
            "artifact_ref": "export:exp_2026-12-04_packet.pdf",
            "tasks": [
                {"task_key": "find_bottleneck", "result": "completed", "started_at": "00:00", "ended_at": "04:30"},
                {"task_key": "explain_hold", "result": "abandoned", "started_at": "2026-12-04T09:20:00Z", "ended_at": "2026-12-04T09:31:10Z"},
            ],
        },
    )
    assert (session["started_clock"], session["ended_clock"]) == ("09:00", "09:52")
    assert session["artifact_ref"] == "export:exp_2026-12-04_packet.pdf"
    by_key = {task["task_key"]: task for task in session["tasks"]}
    assert (by_key["find_bottleneck"]["started_at"], by_key["find_bottleneck"]["ended_at"]) == ("00:00", "04:30")
    assert by_key["explain_hold"]["ended_at"] == "2026-12-04T09:31:10Z"
    assert by_key["fork_and_stress"]["started_at"] is None
    reviewed = field.record_usability_review(
        database, session["id"],
        {"enrolment_id": reviewer["id"], "blind_to_method": True, "decision_would_make": "d", "fact_to_verify_first": "f", "recorded_by": "Ana"},
    )
    assert reviewed["artifact_ref"] == "export:exp_2026-12-04_packet.pdf"
    other = enrol(database, blueprint_id, usability["id"], "usability_participant", "UL2")
    bare = field.record_usability(database, blueprint_id, {**usability_base(other["id"]), "tasks": []})
    assert (bare["artifact_ref"], bare["started_clock"]) == (None, None)


@pytest.mark.parametrize(
    "task, code",
    [
        ({"started_at": "00:10", "ended_at": "00:05"}, "invalid_period"),
        ({"started_at": "00:10"}, "invalid_period"),
        ({"started_at": "00:10", "ended_at": "2026-12-04T09:31:10Z"}, "invalid_period"),
        ({"started_at": "soon", "ended_at": "later"}, "invalid_time"),
        ({"started_at": "01:75", "ended_at": "02:00"}, "invalid_time"),
    ],
)
def test_a_task_time_is_refused_when_it_is_malformed_half_given_mixed_or_backwards(tmp_path, task, code):
    """Expected: a task time is mm:ss or an ISO timestamp, both ends of one kind, the end not
    before the start; each failure is a named 422 and nothing is stored."""
    database, blueprint_id, _, _ = make_db(tmp_path)
    usability = cohort(database, blueprint_id, "usability")
    learner = enrol(database, blueprint_id, usability["id"], "usability_participant", "UL")
    refused = problem(
        field.record_usability, database, blueprint_id,
        {**usability_base(learner["id"]), "tasks": [{"task_key": "find_bottleneck", "result": "completed", **task}]},
    )
    assert (refused.status, refused.code) == (422, code)
    assert field.overview(database, blueprint_id)["usability"] == []


# ------------------------------------------------- G4: commercial artifacts
def test_a_rehearsal_record_states_no_real_money_whatever_amount_it_names(tmp_path):
    """Expected: every artifact record says whether it states real money; a rehearsal receipt with
    an amount states none, and is refused as a real buyer's proof (no record substitutes)."""
    database, blueprint_id, _, _ = make_db(tmp_path)
    real_chain = buyer_chain(database, blueprint_id, "cash_receipt")
    rehearsal_chain = buyer_chain(database, blueprint_id, "cash_receipt", synthetic=True)
    listed = engagements.list_engagements(database, blueprint_id, "buyer")["items"]
    records = {record["id"]: record for item in listed for record in item["history"]}
    real = records[real_chain["cash_receipt"]]
    synthetic = records[rehearsal_chain["cash_receipt"]]
    assert (real["amount_minor"], real["states_real_money"]) == ("240000", True)
    assert (synthetic["amount_minor"], synthetic["states_real_money"]) == ("240000", False)
    assert records[real_chain["customer_problem"]]["states_real_money"] is False  # no amount at all


def test_a_cash_receipt_picked_in_the_browser_backs_only_a_paid_proof_of_the_same_kind(tmp_path):
    """Expected: the receipt, the refund and the interview feedback each back only their own
    outcome; an invoice does not back 'paid'; the proof reads the amount from the receipt."""
    database, blueprint_id, _, _ = make_db(tmp_path)
    destination = cohort(database, blueprint_id, "destination")
    buyer = enrol(database, blueprint_id, destination["id"], "buyer", "BU")
    chain = buyer_chain(database, blueprint_id, "refund")
    body = {"enrolment_id": buyer["id"], "destination": "pilot", "observed_on": "2026-12-08", "recorded_by": "Ana"}
    refused = problem(
        field.record_destination_proof, database, blueprint_id,
        {**body, "outcome": "paid", "commercial_artifact_id": chain["invoice"]},
    )
    assert refused.code == "substitution_refused"
    paid = field.record_destination_proof(
        database, blueprint_id, {**body, "outcome": "paid", "commercial_artifact_id": chain["cash_receipt"]}
    )
    assert (paid["amount_minor"], paid["commercial_artifact_kind"]) == ("240000", "cash_receipt")
    corrected = field.record_destination_proof(
        database, blueprint_id,
        {
            **body, "outcome": "refunded", "commercial_artifact_id": chain["refund"], "supersedes_id": paid["id"],
            "correction_reason": "The buyer was refunded in part",
        },
    )
    assert (corrected["amount_minor"], corrected["commercial_artifact_kind"]) == ("30000", "refund")


def test_the_schema_is_38_and_the_new_columns_are_nullable_on_every_field_table(tmp_path):
    """Expected: a fresh notebook is at schema 38 and a row written without clocks stores NULL."""
    database = Database(tmp_path / "v38.db")
    database.initialize()
    assert SCHEMA_VERSION >= 38
    connection = sqlite3.connect(database.path)
    try:
        assert connection.execute("PRAGMA user_version").fetchone()[0] == SCHEMA_VERSION
        for table in (
            "field_interviews", "field_first_day", "field_transfer_attempts",
            "field_use_decisions", "field_destination_proofs", "field_usability_sessions",
        ):
            columns = {row[1]: row for row in connection.execute(f"PRAGMA table_info({table})")}
            assert {"started_clock", "ended_clock"} <= set(columns), table
            assert columns["started_clock"][3] == 0 and columns["ended_clock"][3] == 0
        assert "learner_confidence" in {row[1] for row in connection.execute("PRAGMA table_info(field_first_day)")}
        assert "artifact_ref" in {row[1] for row in connection.execute("PRAGMA table_info(field_usability_sessions)")}
    finally:
        connection.close()


def test_migration_038_keeps_every_legacy_row_and_reads_it_as_a_date_only_record(tmp_path):
    """Expected: rows written at schema 37 survive the upgrade unchanged, with NULL clocks,
    NULL confidence and NULL artifact; the upgraded notebook then accepts a clocked record."""
    path = v1_database(tmp_path / "v37.db")
    connection = dbmod.connect(path)
    for step in range(2, 38):
        dbmod.apply_migration(connection, step, dbmod.migration_script(step).read_text(encoding="utf-8"))
    connection.execute("INSERT INTO blueprints(id,title,mode) VALUES('bp','t','business')")
    connection.execute(
        """INSERT INTO field_cohorts(id,blueprint_id,kind,name,eligibility_rule,definition,observation_window,
             declared_delay_days,grader,criteria,declared_by)
           VALUES('c1','bp','learning','n','e','d','w',7,'g','c','Ana')"""
    )
    connection.execute(
        """INSERT INTO field_enrolments(id,blueprint_id,cohort_id,role,participant_label,participant_key,consent,
             consent_scope,consent_at,eligibility,recorded_by)
           VALUES('e1','bp','c1','learner','L1','l1','granted','scope','2026-12-01','eligible','Ana')"""
    )
    connection.execute(
        """INSERT INTO field_first_day(id,blueprint_id,enrolment_id,case_key,started_at,practitioner_exception,
             help_used_json,omissions,declared_delay_days,return_due_on,recorded_by)
           VALUES('f1','bp','e1','case-a','2026-12-01',1,'[]','none',7,'2026-12-08','Ana')"""
    )
    connection.commit()
    before = connection.execute("SELECT * FROM field_first_day").fetchall()
    connection.close()

    dbmod.initialize(path)
    check = sqlite3.connect(path)
    check.row_factory = sqlite3.Row
    assert check.execute("PRAGMA user_version").fetchone()[0] == SCHEMA_VERSION
    row = check.execute("SELECT * FROM field_first_day WHERE id='f1'").fetchone()
    for key in before[0].keys() if hasattr(before[0], "keys") else []:
        assert row[key] == before[0][key]
    assert (row["case_key"], row["started_at"], row["omissions"]) == ("case-a", "2026-12-01", "none")
    assert (row["started_clock"], row["ended_clock"], row["learner_confidence"]) == (None, None, None)
    view = field._first_day_view(check, row, True)
    assert view["started_clock"] is None and view["learner_confidence"] is None
    with pytest.raises(sqlite3.IntegrityError):
        check.execute("UPDATE field_first_day SET started_clock = '09:30' WHERE id = 'f1'")
    check.close()


# ============================================================ W9-R1 (EGM round 1)
def chain_through(database, blueprint_id, through, synthetic):
    """An open buyer chain (its engagement id) stopped after `through`."""
    from test_field import buyer_chain

    buyer_chain(database, blueprint_id, through, synthetic=synthetic)
    items = engagements.list_engagements(database, blueprint_id, "buyer")["items"]
    return next(item for item in items if item["synthetic"] == synthetic)["id"]


def receipt(database, blueprint_id, engagement_id, **extra):
    from test_field import add_source

    return engagements.record_artifact(
        database, blueprint_id,
        {
            "track": "buyer", "kind": "cash_receipt", "scope": "Pilot", "evidence_label": "Notes",
            "engagement_id": engagement_id, "occurred_on": "2026-12-02", "amount_minor": 100,
            "currency": "CAD", "evidence_source_id": add_source(database, blueprint_id, f"r{extra}")["id"],
            **extra,
        },
    )


def open_offer(database, blueprint_id, currency, amount, **extra):
    """A scoped offer opened from scratch; returns its record."""
    engagement = engagements.record_artifact(
        database, blueprint_id, {"track": "buyer", "kind": "customer_problem", "scope": currency, "evidence_label": "n", **extra}
    )
    engagements.record_artifact(
        database, blueprint_id,
        {"track": "buyer", "kind": "sample_shared", "scope": "s", "evidence_label": "n", "engagement_id": engagement["id"], **extra},
    )
    return engagements.record_artifact(
        database, blueprint_id,
        {
            "track": "buyer", "kind": "scoped_offer", "scope": "s", "evidence_label": "n",
            "engagement_id": engagement["id"], "amount_minor": amount, "currency": currency, **extra,
        },
    )["history"][-1]


def test_b1_a_zero_amount_money_record_is_refused_and_a_zero_offer_states_no_money(tmp_path):
    """W9-R1 B1: a zero cash receipt or invoice is a 422 (it used to state real money because the
    text "0" is truthy); a zero-amount offer is kept but states no money."""
    database, blueprint_id, _, _ = make_db(tmp_path)
    engagement_id = chain_through(database, blueprint_id, "invoice", False)
    refused = problem(receipt, database, blueprint_id, engagement_id, amount_minor=0)
    assert (refused.status, refused.code) == (422, "invalid_decimal")
    zero_offer = open_offer(database, blueprint_id, "CAD", 0)
    assert zero_offer["states_real_money"] is False
    assert open_offer(database, blueprint_id, "CAD", 2400)["states_real_money"] is True


def test_b2_a_record_states_its_chains_flag(tmp_path):
    """W9-R1 B2: a real receipt in a rehearsal chain, and a rehearsal one in a real chain, are each
    a 422 synthetic_mismatch; a record with the chain's own flag is accepted."""
    database, blueprint_id, _, _ = make_db(tmp_path)
    rehearsal = chain_through(database, blueprint_id, "invoice", True)
    refused = problem(receipt, database, blueprint_id, rehearsal, synthetic=False)
    assert (refused.status, refused.code) == (422, "synthetic_mismatch")
    real = chain_through(database, blueprint_id, "invoice", False)
    assert problem(receipt, database, blueprint_id, real, synthetic=True).code == "synthetic_mismatch"
    assert receipt(database, blueprint_id, rehearsal, synthetic=True)["synthetic"] is True
    assert receipt(database, blueprint_id, real, synthetic=False)["synthetic"] is False


def test_b3_a_pretest_is_this_learners_own_taken_before_the_first_day_and_used_once(tmp_path):
    """W9-R1 B3: another learner's pretest, one with no learner, one recorded after the first day
    and one already linked to another learner's first day are each refused; the learner's own is kept."""
    database, blueprint_id, _, _ = make_db(tmp_path)
    learning = cohort(database, blueprint_id)
    one = enrol(database, blueprint_id, learning["id"], "learner", "L1")
    two = enrol(database, blueprint_id, learning["id"], "learner", "L2")
    mine = pretest(database, blueprint_id, learner="L1", session_id="p1")
    anonymous = pretest(database, blueprint_id, learner="", session_id="p2")
    refused = problem(first_day, database, blueprint_id, two["id"], pretest_assessment_id=mine["id"], started_at=LATER)
    assert (refused.status, refused.code) == (422, "pretest_not_this_learner")
    assert problem(first_day, database, blueprint_id, one["id"], pretest_assessment_id=anonymous["id"], started_at=LATER).code == "pretest_not_this_learner"
    late = problem(first_day, database, blueprint_id, one["id"], pretest_assessment_id=mine["id"], started_at="2020-01-01T10:00:00Z")
    assert late.code == "pretest_after_first_day"
    kept = first_day(database, blueprint_id, one["id"], pretest_assessment_id=mine["id"], started_at=LATER)
    assert kept["pretest"]["score"] == 2
    # The same assessment cannot be a second learner's pretest even when the names are made to match.
    twin = enrol(database, blueprint_id, learning["id"], "learner", "L1", participant_ref="other-person")
    assert problem(first_day, database, blueprint_id, twin["id"], pretest_assessment_id=mine["id"], started_at=LATER).code in (
        "pretest_not_this_learner", "pretest_already_used",
    )
    assert len(field.overview(database, blueprint_id)["first_day"]) == 1


def baseline_of(database, blueprint_id, recorded):
    from axiom import proof

    definition_id = sqlite3.connect(database.path).execute(
        "SELECT definition_id FROM trial_measurements WHERE id=?", (recorded["id"],)
    ).fetchone()[0]
    return proof.record_measurement(
        database,
        recorded["trial_id"],
        {
            "definition_id": definition_id, "role": "baseline", "period_start": "2026-10-01",
            "period_end": "2026-10-28", "quantity": "12", "attribution_limits": "Single site",
            "recorded_by": "Ana", "sources": [{"source_id": item["source_id"], "row_locator": item["row_locator"]} for item in recorded["sources"]],
        },
    )


def test_b4_a_measured_proof_needs_an_independently_reproduced_non_baseline_measurement(tmp_path):
    """W9-R1 B4: a baseline, even one an independent reviewer accepted, and an intervention figure
    nobody reproduced are each refused; a reproduced and accepted intervention figure backs it."""
    database, blueprint_id, _, run_id = make_db(tmp_path)
    destination = cohort(database, blueprint_id, "destination")
    operator = enrol(database, blueprint_id, destination["id"], "operator", "OP")
    recorded = measured_live_trial(database, blueprint_id, run_id)
    body = {
        "enrolment_id": operator["id"], "destination": "product_transfer", "outcome": "measured",
        "observed_on": "2026-12-08", "recorded_by": "Ana", "trial_measurement_id": recorded["id"],
    }
    unverified = problem(field.record_destination_proof, database, blueprint_id, body)
    assert (unverified.status, unverified.code) == (422, "measurement_not_verified")
    baseline = baseline_of(database, blueprint_id, recorded)
    verify_measurement(database, blueprint_id, baseline, "12")
    refused = problem(field.record_destination_proof, database, blueprint_id, {**body, "trial_measurement_id": baseline["id"]})
    assert refused.code == "measurement_not_verified"
    verify_measurement(database, blueprint_id, recorded)
    assert field.record_destination_proof(database, blueprint_id, body)["support_kind"] == "operator_measurement"


def test_b5_a_completed_usability_session_names_the_artifact(tmp_path):
    """W9-R1 B5: outcome completed without an artifact_ref is a 422 artifact_required and stores
    nothing; with one it is kept."""
    database, blueprint_id, _, _ = make_db(tmp_path)
    usability = cohort(database, blueprint_id, "usability")
    learner = enrol(database, blueprint_id, usability["id"], "usability_participant", "UL")
    tasks = [{"task_key": key, "result": "completed"} for key in field.TASK_KEYS]
    body = {**usability_base(learner["id"]), "outcome": "completed", "tasks": tasks}
    refused = problem(field.record_usability, database, blueprint_id, body)
    assert (refused.status, refused.code) == (422, "artifact_required")
    assert field.overview(database, blueprint_id)["usability"] == []
    kept = field.record_usability(database, blueprint_id, {**body, "artifact_ref": "export:exp_1"})
    assert kept["artifact_ref"] == "export:exp_1"


def test_b6_one_receipt_backs_one_participants_paid_proof(tmp_path):
    """W9-R1 B6: a receipt that already backs one buyer's current paid proof is refused for a second
    buyer; the first buyer may still correct their own proof with it."""
    database, blueprint_id, _, _ = make_db(tmp_path)
    destination = cohort(database, blueprint_id, "destination")
    first = enrol(database, blueprint_id, destination["id"], "buyer", "B1")
    second = enrol(database, blueprint_id, destination["id"], "buyer", "B2")
    from test_field import buyer_chain

    chain = buyer_chain(database, blueprint_id, "cash_receipt")
    body = {
        "destination": "pilot", "outcome": "paid", "observed_on": "2026-12-08", "recorded_by": "Ana",
        "commercial_artifact_id": chain["cash_receipt"],
    }
    paid = field.record_destination_proof(database, blueprint_id, {**body, "enrolment_id": first["id"]})
    refused = problem(field.record_destination_proof, database, blueprint_id, {**body, "enrolment_id": second["id"]})
    assert (refused.status, refused.code) == (422, "receipt_already_used")
    again = field.record_destination_proof(
        database, blueprint_id,
        {**body, "enrolment_id": first["id"], "supersedes_id": paid["id"], "correction_reason": "Date fixed"},
    )
    assert again["id"] != paid["id"]


def test_b7_an_amount_is_in_the_currencys_own_minor_units_and_an_unknown_currency_is_refused(tmp_path):
    """W9-R1 B7: each record states its currency exponent (JPY 0, KWD 3, CAD 2); a code that is not
    an ISO 4217 currency is a 422 invalid_currency."""
    database, blueprint_id, _, _ = make_db(tmp_path)
    for currency, exponent in (("JPY", 0), ("KWD", 3), ("CAD", 2)):
        assert open_offer(database, blueprint_id, currency, 2400)["currency_exponent"] == exponent, currency
    bad = problem(open_offer, database, blueprint_id, "ZZZ", 5)
    assert (bad.status, bad.code) == (422, "invalid_currency")


def test_b8_a_task_offset_fits_inside_a_session_that_has_clocks(tmp_path):
    """W9-R1 B8: with clock times, a task's mm:ss end cannot run past the session's length; one that
    fits, and any task time on a session with no clocks, is kept."""
    database, blueprint_id, _, _ = make_db(tmp_path)
    usability = cohort(database, blueprint_id, "usability")
    learner = enrol(database, blueprint_id, usability["id"], "usability_participant", "UL")
    other = enrol(database, blueprint_id, usability["id"], "usability_participant", "UL2")
    task = lambda end: [{"task_key": "find_bottleneck", "result": "completed", "started_at": "00:00", "ended_at": end}]
    clocks = {"started_clock": "09:00", "ended_clock": "09:10"}
    refused = problem(
        field.record_usability, database, blueprint_id,
        {**usability_base(learner["id"]), **clocks, "tasks": task("999:59")},
    )
    assert (refused.status, refused.code) == (422, "invalid_period")
    kept = field.record_usability(
        database, blueprint_id, {**usability_base(learner["id"]), **clocks, "tasks": task("10:00")}
    )
    assert kept["tasks"][0]["ended_at"] == "10:00"
    assert field.record_usability(
        database, blueprint_id, {**usability_base(other["id"]), "tasks": task("999:59")}
    )["tasks"][0]["ended_at"] == "999:59"


def test_active_minutes_and_iso_task_duration_cannot_exceed_clock_length_and_artifact_route_accepts_observed_on(tmp_path):
    from fastapi.testclient import TestClient
    from axiom.config import Settings
    from axiom.main import create_app

    database, blueprint_id, _, _ = make_db(tmp_path)
    usability = cohort(database, blueprint_id, "usability")
    learner = enrol(database, blueprint_id, usability["id"], "usability_participant", "UL3")
    clocks = {"started_clock": "09:00", "ended_clock": "09:10"}

    over_active = problem(
        field.record_usability, database, blueprint_id,
        {**usability_base(learner["id"]), **clocks, "active_minutes": 15, "tasks": []},
    )
    assert (over_active.status, over_active.code) == (422, "invalid_period")

    over_iso = problem(
        field.record_usability, database, blueprint_id,
        {
            **usability_base(learner["id"]),
            **clocks,
            "tasks": [{
                "task_key": "find_bottleneck",
                "result": "completed",
                "started_at": "2026-12-04T09:00:00Z",
                "ended_at": "2026-12-04T09:20:00Z",
            }],
        },
    )
    assert (over_iso.status, over_iso.code) == (422, "invalid_period")

    client = TestClient(create_app(Settings.for_test(tmp_path)))
    bp = client.post("/api/blueprints", json={"title": "Observed", "mode": "business"}).json()["blueprint"]["id"]
    res = client.post(
        f"/api/blueprints/{bp}/artifacts",
        json={
            "track": "buyer",
            "kind": "customer_problem",
            "scope": "Pilot",
            "evidence_label": "Call notes",
            "observed_on": "2026-12-05",
        },
    )
    assert res.status_code == 201, res.text
    assert "2026-12-05" in res.json()["history"][-1]["evidence_label"]
