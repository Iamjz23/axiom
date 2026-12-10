"""W3a / PROOF-1: measurement definitions, typed trial measurements, review events,
commercial and career artifacts, learning evidence, appended assessments and
protocol records. Each record is append-only (the schema's triggers), each state
machine refuses an illegal move with a named error, and each link is a foreign key.
"""

from __future__ import annotations

import sqlite3
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from axiom import assessments, engagements, proof, protocol, store
from axiom.config import Settings
from axiom.db import Database
from axiom.errors import ApiProblem
from axiom.graph import GraphIn
from axiom.main import create_app

PREREG = {
    "threshold": "At least 8 percent fewer reopened cases",
    "baseline": "The last four weeks of the current route",
    "comparison_method": "Same cohort, before and after, per week",
    "schedule": "Four weeks from the first release",
    "data_custodian": "Finance operations lead",
    "shifted_burden": "Reviewer minutes per released case",
    "next_review": "2026-12-20",
}


def make_db(tmp_path: Path, name: str = "proof") -> tuple[Database, str, str, str]:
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


def make_trial(database, blueprint_id, run_id, basis="operator_replay", **extra) -> dict:
    return store.create_trial(
        database,
        blueprint_id,
        {
            "decision_run_id": run_id,
            "basis": basis,
            "owner_role": "AP lead",
            "question": "Does earlier receipt matching release more exceptions?",
            "eligible": "Duplicate-flag exceptions",
            "excluded": "",
            "sample_rule": "Next consecutive eligible cases",
            "prediction": "Clerk time falls",
            "rival": "Supplier confirmation arrives too late",
            "measures": ["released_cases"],
            "stop_if": "Any unapproved release",
            **extra,
        },
    )


def add_source(database, blueprint_id, title, text="Invoice 1042 for 1,650 USD, net 30.") -> dict:
    return store.add_source(database, blueprint_id, title=title, text=text)


def definition(database, blueprint_id, key="handling", kind="handling_time", **extra) -> dict:
    return proof.create_definition(
        database,
        blueprint_id,
        {
            "definition_key": key,
            "kind": kind,
            "unit": "minutes",
            "direction": "lower_is_better",
            "eligible_population": "Exceptions released in the week",
            "aggregation": "mean",
            "inclusion": "Released cases",
            "exclusion": "Escalated cases",
            "time_window": "Calendar week",
            "missing_data": "exclude_and_report",
            "created_by": "Ana",
            **extra,
        },
    )


def measurement(definition_id, **extra) -> dict:
    return {
        "definition_id": definition_id,
        "role": "baseline",
        "period_start": "2026-11-01",
        "period_end": "2026-11-28",
        "quantity": "12.5",
        "attribution_limits": "Single site; no comparator",
        "recorded_by": "Ana",
        **extra,
    }


def raw(database, sql, params=()):
    connection = sqlite3.connect(database.path)
    connection.execute("PRAGMA foreign_keys = ON")
    try:
        connection.execute(sql, params)
        connection.commit()
    finally:
        connection.close()


def problem(call, *args, **kwargs) -> ApiProblem:
    with pytest.raises(ApiProblem) as error:
        call(*args, **kwargs)
    return error.value


# --------------------------------------------------------------- definitions
def test_a_definition_version_is_immutable_and_the_next_is_appended(tmp_path):
    database, blueprint_id, _, _ = make_db(tmp_path)
    first = definition(database, blueprint_id)
    assert first["version"] == 1
    second = definition(database, blueprint_id, inclusion="Released and held cases")
    assert second["version"] == 2 and second["id"] != first["id"]
    listing = proof.list_definitions(database, blueprint_id)["items"]
    assert [(item["version"], item["latest"]) for item in listing] == [(1, False), (2, True)]
    assert listing[0]["inclusion"] == "Released cases"
    changed = problem(
        definition, database, blueprint_id, kind="cash_collected", unit="minor_units",
        minor_currency="USD",
    )
    assert (changed.status, changed.code) == (409, "definition_kind_changed")
    with pytest.raises(sqlite3.IntegrityError, match="immutable"):
        raw(database, "UPDATE measurement_definitions SET unit='hours' WHERE id=?", (first["id"],))
    with pytest.raises(sqlite3.IntegrityError, match="immutable"):
        raw(database, "DELETE FROM measurement_definitions WHERE id=?", (first["id"],))


def test_money_and_time_definitions_state_their_unit(tmp_path):
    database, blueprint_id, _, _ = make_db(tmp_path)
    no_currency = problem(definition, database, blueprint_id, key="cash", kind="cash_collected")
    assert no_currency.code == "invalid_definition"
    ok = definition(
        database, blueprint_id, key="cash", kind="cash_collected", minor_currency="USD", unit=None
    )
    assert ok["unit"] == "minor_units" and ok["minor_currency"] == "USD"
    assert problem(definition, database, blueprint_id, key="t", unit="fortnights").code == (
        "invalid_definition"
    )


# ------------------------------------------------------------- measurements
def test_zero_is_a_value_unknown_is_a_status_and_money_is_whole_minor_units(tmp_path):
    database, blueprint_id, _, run_id = make_db(tmp_path)
    trial = make_trial(database, blueprint_id, run_id, **PREREG)
    handling = definition(database, blueprint_id)
    cash = definition(
        database, blueprint_id, key="cash", kind="cash_collected", unit="minor_units",
        minor_currency="USD",
    )
    source = add_source(database, blueprint_id, "Handling export")
    cited = [{"source_id": source["id"], "row_locator": "row 7"}]
    zero = proof.record_measurement(
        database, trial["id"], measurement(handling["id"], quantity=0, sources=cited)
    )
    assert (zero["status"], zero["quantity"], zero["value"]) == ("observed", "0", "0")
    unknown = proof.record_measurement(
        database,
        trial["id"],
        measurement(
            handling["id"], role="intervention", status="unknown", quantity=None,
            unknown_reason="export not yet received",
        ),
    )
    assert unknown["value"] is None and unknown["unknown_reason"].startswith("export")
    bare = problem(
        proof.record_measurement, database, trial["id"],
        measurement(handling["id"], status="unknown", quantity=None),
    )
    assert bare.code == "invalid_record"
    fractional = problem(
        proof.record_measurement, database, trial["id"], measurement(cash["id"], quantity="12.5")
    )
    assert fractional.code == "invalid_measurement"
    whole = proof.record_measurement(
        database, trial["id"], measurement(cash["id"], quantity=165000, sources=cited)
    )
    assert whole["quantity"] == "165000"
    empty = problem(
        proof.record_measurement, database, trial["id"],
        measurement(handling["id"], quantity=None, numerator=3, denominator=0),
    )
    assert empty.code == "denominator_zero"
    ratio = proof.record_measurement(
        database, trial["id"],
        measurement(handling["id"], quantity=None, numerator="7", denominator="9", sources=cited),
    )
    assert (ratio["numerator"], ratio["denominator"], ratio["value"]) == ("7", "9", "7/9")


def test_a_measurement_follows_preregistration_and_stays_in_its_notebook(tmp_path):
    database, blueprint_id, _, run_id = make_db(tmp_path)
    bare = make_trial(database, blueprint_id, run_id)
    handling = definition(database, blueprint_id)
    refused = problem(proof.record_measurement, database, bare["id"], measurement(handling["id"]))
    assert (refused.status, refused.code) == (409, "trial_not_preregistered")
    assert refused.details == {"state": "proposed"}
    synthetic = make_trial(database, blueprint_id, run_id, basis="synthetic_example")
    export = add_source(database, blueprint_id, "Synthetic export")
    assert proof.record_measurement(
        database, synthetic["id"],
        measurement(handling["id"], sources=[{"source_id": export["id"], "row_locator": "row 1"}]),
    )
    other, other_bp, _, _ = make_db(tmp_path, "other")
    other_def = definition(other, other_bp)
    prepared = make_trial(database, blueprint_id, run_id, **PREREG)
    foreign = problem(
        proof.record_measurement, database, prepared["id"], measurement(other_def["id"])
    )
    assert foreign.code == "invalid_reference"
    foreign_source = add_source(other, other_bp, "Elsewhere")
    cited = problem(
        proof.record_measurement, database, prepared["id"],
        measurement(
            handling["id"], sources=[{"source_id": foreign_source["id"], "row_locator": "r1"}]
        ),
    )
    assert cited.code == "invalid_reference"
    # The composite foreign key is the backstop under the Python check.
    with pytest.raises(sqlite3.IntegrityError):
        raw(
            database,
            """INSERT INTO trial_measurements(id,blueprint_id,trial_id,definition_id,role,
                 period_start,period_end,status,quantity,attribution_limits)
               VALUES('x',?,?,?,'baseline','2026-11-01','2026-11-02','observed','1','limits')""",
            (blueprint_id, prepared["id"], other_def["id"]),
        )


def test_a_measurement_is_corrected_by_appending_never_by_editing(tmp_path):
    database, blueprint_id, _, run_id = make_db(tmp_path)
    trial = make_trial(database, blueprint_id, run_id, **PREREG)
    handling = definition(database, blueprint_id)
    source = add_source(database, blueprint_id, "Export")
    first = proof.record_measurement(
        database, trial["id"],
        measurement(
            handling["id"], sources=[{"source_id": source["id"], "row_locator": "rows 2-40"}]
        ),
    )
    assert first["sources"][0]["row_locator"] == "rows 2-40" and first["current"] is True
    second = proof.record_measurement(
        database, trial["id"],
        measurement(
            handling["id"], quantity="13", supersedes_id=first["id"],
            sources=[{"source_id": source["id"], "row_locator": "rows 2-40"}],
        ),
    )
    assert (second["revision"], second["supersedes_id"]) == (2, first["id"])
    items = proof.list_measurements(database, trial["id"])["items"]
    assert [(item["id"], item["current"]) for item in items] == [
        (first["id"], False),
        (second["id"], True),
    ]
    assert items[0]["quantity"] == "12.5"
    twice = problem(
        proof.record_measurement, database, trial["id"],
        measurement(handling["id"], quantity="14", supersedes_id=first["id"]),
    )
    assert (twice.status, twice.code) == (409, "already_corrected")
    with pytest.raises(sqlite3.IntegrityError, match="append-only"):
        raw(database, "UPDATE trial_measurements SET quantity='1' WHERE id=?", (first["id"],))
    with pytest.raises(sqlite3.IntegrityError, match="append-only"):
        raw(database, "DELETE FROM trial_measurements WHERE id=?", (first["id"],))
    with pytest.raises(sqlite3.IntegrityError, match="append-only"):
        raw(
            database,
            "DELETE FROM trial_measurement_sources WHERE measurement_id=?",
            (first["id"],),
        )


# ------------------------------------------------------------------- reviews
def review(**extra) -> dict:
    return {
        "subject_type": "trial_measurement",
        "proposed_verdict": "12.5 minutes mean handling time",
        "reviewer_role": "independent",
        "reviewer": "Priya Nair",
        "signed_off_scope": "Week of 2026-11-02, one site",
        "rationale": "Re-ran the export and reproduced the mean.",
        "decision": "accepted",
        **extra,
    }


def measured_trial(tmp_path, name="proof"):
    database, blueprint_id, _, run_id = make_db(tmp_path, name)
    trial = make_trial(database, blueprint_id, run_id, **PREREG)
    handling = definition(database, blueprint_id)
    source = add_source(database, blueprint_id, "Handling export")
    recorded = proof.record_measurement(
        database, trial["id"],
        measurement(
            handling["id"], sources=[{"source_id": source["id"], "row_locator": "rows 2-40"}]
        ),
    )
    return database, blueprint_id, trial, handling, recorded


def test_an_independent_review_is_not_the_recorder_under_any_spelling(tmp_path):
    database, blueprint_id, _, _, recorded = measured_trial(tmp_path)
    for spelling in ("ana", "  ANA ", "Ana."):
        error = problem(
            proof.record_review, database, blueprint_id,
            review(subject_id=recorded["id"], reviewer=spelling),
        )
        assert (error.status, error.code) == (422, "review_not_independent"), spelling
    # An operator review is allowed and is labelled as not independent.
    operator = proof.record_review(
        database, blueprint_id,
        review(
            subject_id=recorded["id"], reviewer="Ana", reviewer_role="operator",
            reproduced_quantity="12.5",
        ),
    )
    assert operator["independent"] is False and operator["reviewer_role"] == "operator"


def test_inconclusive_is_a_decision_and_a_correction_supersedes_the_prior_status(tmp_path):
    database, blueprint_id, trial, _, recorded = measured_trial(tmp_path)
    assert proof.list_measurements(database, trial["id"])["state"] == "observed"
    first = proof.record_review(
        database, blueprint_id,
        review(
            subject_id=recorded["id"], decision="inconclusive",
            contrary_evidence="Two shifts are missing from the export.",
        ),
    )
    assert first["decision"] == "inconclusive" and first["independent"] is True
    assert proof.list_measurements(database, trial["id"])["state"] == "inconclusive"
    again = problem(
        proof.record_review, database, blueprint_id,
        review(subject_id=recorded["id"], decision="accepted"),
    )
    assert (again.status, again.code) == (409, "review_exists")
    # An acceptance records the comparison it made: a review with no reproduction is refused.
    unrecorded = problem(
        proof.record_review, database, blueprint_id,
        review(subject_id=recorded["id"], decision="accepted", supersedes_review_id=first["id"]),
    )
    assert (unrecorded.status, unrecorded.code) == (422, "reproduction_required")
    assert proof.list_measurements(database, trial["id"])["state"] == "inconclusive"
    second = proof.record_review(
        database, blueprint_id,
        review(
            subject_id=recorded["id"], decision="accepted", supersedes_review_id=first["id"],
            reproduced_quantity="12.5",
        ),
    )
    assert second["supersedes_review_id"] == first["id"] and second["value_match"] is True
    reviews = proof.list_reviews(database, blueprint_id, {"subject_id": recorded["id"]})["items"]
    assert [(item["decision"], item["current"]) for item in reviews] == [
        ("inconclusive", False),
        ("accepted", True),
    ]
    assert proof.list_measurements(database, trial["id"])["state"] == "independently_reviewed"
    # A comparison that differs is not an acceptance: it is refused, and the standing review
    # (the one that matched) is what the trial keeps.
    differs = problem(
        proof.record_review, database, blueprint_id,
        review(
            subject_id=recorded["id"], reviewer="Sam Lee", decision="accepted",
            reproduced_quantity="13",
        ),
    )
    assert (differs.status, differs.code) == (422, "reproduction_mismatch")
    assert proof.list_measurements(database, trial["id"])["state"] == "independently_reviewed"
    twice = problem(
        proof.record_review, database, blueprint_id,
        review(
            subject_id=recorded["id"], decision="rejected", reviewer="Sam Lee",
            supersedes_review_id=first["id"],
        ),
    )
    assert (twice.status, twice.code) == (409, "already_superseded")
    with pytest.raises(sqlite3.IntegrityError, match="append-only"):
        raw(database, "UPDATE review_events SET decision='accepted' WHERE id=?", (first["id"],))
    with pytest.raises(sqlite3.IntegrityError, match="append-only"):
        raw(database, "DELETE FROM review_events WHERE id=?", (first["id"],))
    # The schema accepts only the three decisions.
    with pytest.raises(sqlite3.IntegrityError):
        raw(
            database,
            """INSERT INTO review_events(id,blueprint_id,subject_type,subject_id,subject_revision,
                 proposed_verdict,reviewer_role,reviewer,independence,signed_off_scope,rationale,
                 decision) VALUES('r',?,'trial_measurement',?,1,'v','operator','Zed','not_claimed',
                 's','r','maybe')""",
            (blueprint_id, recorded["id"]),
        )


def test_a_rejection_disputes_the_trial_and_an_operator_review_is_not_independent(tmp_path):
    database, blueprint_id, trial, _, recorded = measured_trial(tmp_path)
    own = proof.record_review(
        database, blueprint_id,
        review(
            subject_id=recorded["id"], reviewer="Ana", reviewer_role="operator",
            decision="accepted", reproduced_quantity="12.5",
        ),
    )
    assert own["independent"] is False
    # An operator's acceptance does not make the trial independently reviewed.
    assert proof.list_measurements(database, trial["id"])["state"] == "observed"
    rejected = proof.record_review(
        database, blueprint_id,
        review(
            subject_id=recorded["id"], decision="rejected",
            contrary_evidence="Second site differs",
        ),
    )
    assert rejected["decision"] == "rejected"
    assert proof.list_measurements(database, trial["id"])["state"] == "disputed"


def test_a_reproduced_value_is_compared_and_a_changed_figure_needs_a_new_review(tmp_path):
    database, blueprint_id, trial, handling, recorded = measured_trial(tmp_path)
    mismatch = problem(
        proof.record_review, database, blueprint_id,
        review(subject_id=recorded["id"], decision="accepted", reproduced_quantity="12.0"),
    )
    assert mismatch.code == "reproduction_mismatch"
    flagged = proof.record_review(
        database, blueprint_id,
        review(subject_id=recorded["id"], decision="rejected", reproduced_quantity="12.0"),
    )
    assert flagged["value_match"] is False and "difference -0.5" in flagged["mismatch_note"]
    matched = proof.record_review(
        database, blueprint_id,
        review(
            subject_id=recorded["id"], reviewer="Sam Lee", decision="accepted",
            reproduced_quantity="12.50",
        ),
    )
    assert matched["value_match"] is True and matched["reproduced_value"] == "12.5"
    corrected = proof.record_measurement(
        database, trial["id"],
        measurement(
            handling["id"], quantity="13", supersedes_id=recorded["id"],
            sources=recorded["sources"],
        ),
    )
    stale = problem(
        proof.record_review, database, blueprint_id,
        review(subject_id=recorded["id"], reviewer="Lee Chen", decision="accepted"),
    )
    assert (stale.status, stale.code) == (409, "subject_changed")
    fresh = proof.record_review(
        database, blueprint_id,
        review(subject_id=corrected["id"], decision="accepted", reproduced_quantity="13"),
    )
    assert fresh["subject_revision"] == 2 and fresh["value_match"] is True


def test_a_figure_cites_its_source_and_an_acceptance_records_the_comparison(tmp_path):
    """F-01: the strongest evidence state needs a sourced figure and a recorded reproduction.

    An observed measurement cites at least one source version and the row it came from; an
    acceptance of it reproduces the figure (value_match = 1). A review row written without a
    comparison, even straight into the table, cannot reach independently_reviewed.
    """
    database, blueprint_id, _, run_id = make_db(tmp_path)
    trial = make_trial(database, blueprint_id, run_id, **PREREG)
    handling = definition(database, blueprint_id)
    unsourced = problem(proof.record_measurement, database, trial["id"], measurement(handling["id"]))
    assert (unsourced.status, unsourced.code) == (422, "source_required")
    assert proof.list_measurements(database, trial["id"])["items"] == []
    export = add_source(database, blueprint_id, "Released-case export")
    cited = [{"source_id": export["id"], "row_locator": "rows 2-40"}]
    recorded = proof.record_measurement(
        database, trial["id"], measurement(handling["id"], sources=cited)
    )
    assert recorded["sources"][0]["row_locator"] == "rows 2-40"
    # An acceptance with no reproduction is refused; the trial stays observed.
    unrecorded = problem(
        proof.record_review, database, blueprint_id,
        review(subject_id=recorded["id"], decision="accepted"),
    )
    assert (unrecorded.status, unrecorded.code) == (422, "reproduction_required")
    assert proof.list_measurements(database, trial["id"])["state"] == "observed"
    matched = proof.record_review(
        database, blueprint_id,
        review(subject_id=recorded["id"], decision="accepted", reproduced_quantity="12.5"),
    )
    assert matched["value_match"] is True
    assert proof.list_measurements(database, trial["id"])["state"] == "independently_reviewed"
    # The comparison is what the gate reads: a review row written outside this module with no
    # recorded comparison does not make the trial independently reviewed; one that matches does.
    second = make_trial(database, blueprint_id, run_id, **PREREG)
    other = proof.record_measurement(
        database, second["id"], measurement(handling["id"], sources=cited)
    )
    raw(
        database,
        """INSERT INTO review_events(id,blueprint_id,subject_type,subject_id,subject_revision,
             proposed_verdict,reviewer_role,reviewer,subject_recorder,independence,signed_off_scope,
             rationale,decision)
           VALUES('rev_uncompared',?,'trial_measurement',?,1,'12.5 minutes','independent',
             'Priya Nair','Ana','checked','Week of 2026-11-02','Re-read the export.','accepted')""",
        (blueprint_id, other["id"]),
    )
    assert proof.list_measurements(database, second["id"])["state"] == "observed"
    raw(
        database,
        """INSERT INTO review_events(id,blueprint_id,subject_type,subject_id,subject_revision,
             proposed_verdict,reviewer_role,reviewer,subject_recorder,independence,signed_off_scope,
             rationale,decision,original_value,reproduced_value,value_match)
           VALUES('rev_compared',?,'trial_measurement',?,1,'12.5 minutes','independent',
             'Sam Lee','Ana','checked','Week of 2026-11-02','Re-read the export.','accepted',
             '12.5','12.5',1)""",
        (blueprint_id, other["id"]),
    )
    assert proof.list_measurements(database, second["id"])["state"] == "independently_reviewed"


def test_an_unknown_measurement_has_no_figure_to_accept(tmp_path):
    database, blueprint_id, trial, handling, _ = measured_trial(tmp_path)
    unknown = proof.record_measurement(
        database, trial["id"],
        measurement(
            handling["id"], role="intervention", status="unknown", quantity=None,
            unknown_reason="no intervention data yet",
        ),
    )
    refused = problem(
        proof.record_review, database, blueprint_id,
        review(subject_id=unknown["id"], decision="accepted"),
    )
    assert (refused.status, refused.code) == (409, "nothing_to_accept")
    inconclusive = proof.record_review(
        database, blueprint_id, review(subject_id=unknown["id"], decision="inconclusive")
    )
    assert inconclusive["decision"] == "inconclusive"


def test_the_trial_review_path_can_be_inconclusive_and_appends_a_review_event(tmp_path):
    database, blueprint_id, _, run_id = make_db(tmp_path)
    trial = make_trial(database, blueprint_id, run_id, **PREREG)
    store.update_trial(
        database, trial["id"], {"observed": "9 of 12 released", "recorded_by": "Ana"}
    )
    observation = store.trial_observations(database, trial["id"])[-1]
    result = store.review_observation(
        database, trial["id"], observation["id"],
        {"reviewer": "Priya Nair", "decision": "inconclusive", "note": "Sample too small"},
    )
    assert result["observations"][-1]["status"] == "inconclusive"
    events = proof.list_reviews(database, blueprint_id, {"subject_id": observation["id"]})["items"]
    assert [(e["decision"], e["reviewer_role"], e["independent"]) for e in events] == [
        ("inconclusive", "independent", True)
    ]
    assert proof.list_measurements(database, trial["id"])["state"] == "inconclusive"
    same = problem(
        store.review_observation, database, trial["id"], observation["id"],
        {"reviewer": " ana ", "decision": "verified"},
    )
    assert same.code == "review_not_independent"
    store.review_observation(
        database, trial["id"], observation["id"],
        {"reviewer": "Priya Nair", "decision": "verified"},
    )
    events = proof.list_reviews(database, blueprint_id, {"subject_id": observation["id"]})["items"]
    assert [(e["decision"], e["current"]) for e in events] == [
        ("inconclusive", False),
        ("accepted", True),
    ]


# ---------------------------------------------------------------- engagements
def artifact(kind, **extra) -> dict:
    return {
        "track": "buyer",
        "kind": kind,
        "scope": "Pilot for the AP exception queue",
        "evidence_label": "Call notes",
        "created_by": "Ana",
        **({"occurred_on": "2026-11-02"} if kind in ("invoice", "cash_receipt", "refund") else {}),
        **extra,
    }


def buyer_chain(database, blueprint_id):
    steps = ["customer_problem", "sample_shared", "scoped_offer", "signed_order", "invoice"]
    invoice_source = add_source(database, blueprint_id, "Invoice 1042")
    order_source = add_source(
        database, blueprint_id, "Signed order", "Signed order 7 for 1,650 USD."
    )
    engagement = None
    for kind in steps:
        extra: dict = {}
        if kind == "signed_order":
            extra["evidence_source_id"] = order_source["id"]
        if kind == "invoice":
            extra.update(
                evidence_source_id=invoice_source["id"], amount_minor=165000, currency="USD"
            )
        if engagement:
            extra["engagement_id"] = engagement["id"]
        engagement = engagements.record_artifact(database, blueprint_id, artifact(kind, **extra))
    return engagement, invoice_source


def test_an_outcome_cannot_be_claimed_without_its_linked_evidence(tmp_path):
    database, blueprint_id, _, _ = make_db(tmp_path)
    started = engagements.record_artifact(database, blueprint_id, artifact("customer_problem"))
    follow = {"engagement_id": started["id"]}
    engagements.record_artifact(database, blueprint_id, artifact("sample_shared", **follow))
    offer = engagements.record_artifact(database, blueprint_id, artifact("scoped_offer", **follow))
    assert offer["state"] == "scoped_offer" and offer["allowed_next"] == [
        "signed_order",
        "declined",
        "no_response",
    ]
    label_only = problem(
        engagements.record_artifact, database, blueprint_id,
        artifact("signed_order", **follow, evidence_label="Buyer said yes on a call"),
    )
    assert (label_only.status, label_only.code) == (422, "evidence_required")
    nothing = problem(
        engagements.record_artifact, database, blueprint_id,
        {"track": "buyer", "kind": "customer_problem", "scope": "x"},
    )
    assert nothing.code == "evidence_required"
    # The schema holds the same rule when the application layer is bypassed.
    with pytest.raises(sqlite3.IntegrityError):
        raw(
            database,
            """INSERT INTO commercial_artifacts(id,blueprint_id,engagement_id,seq,track,kind,scope,
                 evidence_label) VALUES('bypass',?,?,4,'buyer','signed_order','s','just a label')""",
            (blueprint_id, started["id"]),
        )


def test_an_invoice_is_not_a_payment_and_each_settlement_and_refund_is_its_own_row(tmp_path):
    database, blueprint_id, _, _ = make_db(tmp_path)
    invoiced, invoice_source = buyer_chain(database, blueprint_id)
    assert invoiced["state"] == "invoice" and invoiced["supports"] == "invoiced (not paid)"
    assert invoiced["money"]["settled_minor"] == "0"
    follow = {"engagement_id": invoiced["id"], "amount_minor": 165000, "currency": "USD"}
    same_evidence = problem(
        engagements.record_artifact, database, blueprint_id,
        artifact("cash_receipt", **follow, evidence_source_id=invoice_source["id"]),
    )
    assert (same_evidence.status, same_evidence.code) == (422, "receipt_not_separate")
    receipt = add_source(database, blueprint_id, "Bank line", "Credit 1,650.00 USD ref 1042")
    no_amount = problem(
        engagements.record_artifact, database, blueprint_id,
        artifact("cash_receipt", engagement_id=invoiced["id"], evidence_source_id=receipt["id"]),
    )
    assert no_amount.code == "amount_required"
    wrong_currency = problem(
        engagements.record_artifact, database, blueprint_id,
        artifact(
            "cash_receipt", engagement_id=invoiced["id"], evidence_source_id=receipt["id"],
            amount_minor=165000, currency="EUR",
        ),
    )
    assert wrong_currency.code == "currency_mismatch"
    settled = engagements.record_artifact(
        database, blueprint_id, artifact("cash_receipt", **follow, evidence_source_id=receipt["id"])
    )
    assert settled["supports"] == "cash collected" and settled["money"]["net_minor"] == "165000"
    refund_source = add_source(database, blueprint_id, "Refund notice", "Refunded 650.00 USD")
    too_much = problem(
        engagements.record_artifact, database, blueprint_id,
        artifact(
            "refund", engagement_id=invoiced["id"], evidence_source_id=refund_source["id"],
            amount_minor=165001, currency="USD",
        ),
    )
    assert (too_much.status, too_much.code) == (422, "refund_exceeds_settlement")
    refunded = engagements.record_artifact(
        database, blueprint_id,
        artifact(
            "refund", engagement_id=invoiced["id"], evidence_source_id=refund_source["id"],
            amount_minor=65000, currency="USD",
        ),
    )
    money = refunded["money"]
    assert (money["settled_minor"], money["refunded_minor"], money["net_minor"]) == (
        "165000",
        "65000",
        "100000",
    )
    assert [line["kind"] for line in money["lines"]] == ["cash_receipt", "refund"]
    assert [item["kind"] for item in refunded["history"]][-2:] == ["cash_receipt", "refund"]


def test_the_buyer_and_career_machines_name_the_moves_that_may_follow(tmp_path):
    database, blueprint_id, _, _ = make_db(tmp_path)
    started = engagements.record_artifact(database, blueprint_id, artifact("customer_problem"))
    skipped = problem(
        engagements.record_artifact, database, blueprint_id,
        artifact("scoped_offer", engagement_id=started["id"]),
    )
    assert (skipped.status, skipped.code) == (409, "invalid_transition")
    assert skipped.details == {
        "current": "customer_problem",
        "allowed": ["budget_owner_interview", "sample_shared"],
    }
    wrong_track = problem(
        engagements.record_artifact, database, blueprint_id,
        artifact("invitation", engagement_id=started["id"]),
    )
    assert wrong_track.code == "invalid_artifact"
    feedback_source = add_source(database, blueprint_id, "Interview feedback", "Strong framing.")
    career = engagements.record_artifact(
        database, blueprint_id,
        {
            "track": "career", "kind": "submission", "scope": "Posting 4471, anonymized sample",
            "evidence_label": "Application receipt email",
        },
    )
    reviewed = engagements.record_artifact(
        database, blueprint_id,
        {
            "engagement_id": career["id"], "kind": "sample_reviewed",
            "scope": "Reviewed by hiring manager", "evidence_label": "Reply email",
        },
    )
    assert reviewed["state"] == "sample_reviewed"
    soft_invite = problem(
        engagements.record_artifact, database, blueprint_id,
        {"engagement_id": career["id"], "kind": "invitation", "scope": "x", "evidence_label": "y"},
    )
    assert soft_invite.code == "evidence_required"
    # The schema refuses a skipped step even when the application layer is bypassed.
    with pytest.raises(sqlite3.IntegrityError, match="does not follow"):
        raw(
            database,
            """INSERT INTO commercial_artifacts(id,blueprint_id,engagement_id,seq,track,kind,scope,
                 evidence_source_id) VALUES('jump',?,?,3,'career','acceptance','s',?)""",
            (blueprint_id, career["id"], feedback_source["id"]),
        )
    done = engagements.record_artifact(
        database, blueprint_id,
        {
            "engagement_id": career["id"], "kind": "no_response",
            "scope": "No answer after 14 days", "evidence_label": "Follow-up unanswered",
        },
    )
    assert done["allowed_next"] == []
    ended = problem(
        engagements.record_artifact, database, blueprint_id,
        {
            "engagement_id": career["id"], "kind": "invitation", "scope": "x",
            "evidence_source_id": feedback_source["id"],
        },
    )
    assert ended.code == "invalid_transition" and ended.details["allowed"] == []
    # The same refusals hold in SQL if the application layer is bypassed.
    with pytest.raises(sqlite3.IntegrityError, match="does not follow"):
        raw(
            database,
            """INSERT INTO commercial_artifacts(id,blueprint_id,engagement_id,seq,track,kind,scope,
                 evidence_source_id) VALUES('skip',?,?,4,'career','invitation','s',?)""",
            (blueprint_id, career["id"], feedback_source["id"]),
        )
    with pytest.raises(sqlite3.IntegrityError, match="append-only"):
        raw(database, "UPDATE commercial_artifacts SET scope='edited' WHERE id=?", (career["id"],))
    with pytest.raises(sqlite3.IntegrityError, match="append-only"):
        raw(database, "DELETE FROM commercial_artifacts WHERE id=?", (career["id"],))
    with pytest.raises(sqlite3.IntegrityError, match="fixed"):
        raw(database, "DELETE FROM state_transitions")


def test_a_payment_is_separate_evidence_in_sql_too_and_a_permitted_excerpt_is_verbatim(tmp_path):
    database, blueprint_id, _, _ = make_db(tmp_path)
    invoiced, invoice_source = buyer_chain(database, blueprint_id)
    with pytest.raises(sqlite3.IntegrityError, match="separate"):
        raw(
            database,
            """INSERT INTO commercial_artifacts(id,blueprint_id,engagement_id,seq,track,kind,scope,
                 evidence_source_id,amount_minor,currency,occurred_on)
               VALUES('pay',?,?,6,'buyer','cash_receipt','s',?,'100','USD','2026-11-02')""",
            (blueprint_id, invoiced["id"], invoice_source["id"]),
        )
    quote = problem(
        engagements.record_artifact, database, blueprint_id,
        artifact(
            "customer_problem", evidence_source_id=invoice_source["id"],
            permitted_excerpt="Not in the source", excerpt_permitted_by="Buyer",
        ),
    )
    assert quote.code == "excerpt_not_in_source"
    fine = engagements.record_artifact(
        database, blueprint_id,
        artifact(
            "customer_problem", evidence_source_id=invoice_source["id"],
            permitted_excerpt="Invoice 1042", excerpt_permitted_by="Buyer", synthetic=True,
        ),
    )
    assert fine["history"][0]["permitted_excerpt"] == "Invoice 1042" and fine["synthetic"] is True


def test_a_review_event_reviews_a_commercial_artifact_and_stays_in_its_notebook(tmp_path):
    database, blueprint_id, _, _ = make_db(tmp_path)
    invoiced, _ = buyer_chain(database, blueprint_id)
    invoice_id = invoiced["history"][-1]["id"]
    done = proof.record_review(
        database, blueprint_id,
        review(
            subject_type="commercial_artifact", subject_id=invoice_id, decision="accepted",
            proposed_verdict="invoice stage",
        ),
    )
    assert done["subject_revision"] == 1 and done["independent"] is True
    other, other_bp, _, _ = make_db(tmp_path, "other")
    foreign = problem(
        proof.record_review, other, other_bp,
        review(subject_type="commercial_artifact", subject_id=invoice_id, decision="accepted"),
    )
    assert foreign.status == 404


# ------------------------------------------------------------------ learning
def test_learning_evidence_walks_its_machine_and_keeps_declines_in_the_count(tmp_path):
    database, blueprint_id, _, _ = make_db(tmp_path)
    record = engagements.create_learning_record(
        database, blueprint_id, {"learner": "Dana Ortiz", "case_key": "case-a", "session_id": "s1"}
    )
    assert record["state"] == "invited"
    assert record["allowed_next"] == ["started", "declined", "missing"]
    early = problem(engagements.advance_learning, database, record["id"], {"state": "assessed"})
    assert (early.status, early.code) == (409, "invalid_transition")
    engagements.advance_learning(database, record["id"], {"state": "started"})
    no_mode = problem(
        engagements.advance_learning, database, record["id"], {"state": "attempted"}
    )
    assert no_mode.code == "invalid_learning"
    engagements.advance_learning(
        database, record["id"], {"state": "attempted", "attempt_mode": "unaided"}
    )
    made = assessments.create_assessment(
        database, blueprint_id,
        {
            "session_id": "s1", "case_key": "case-a", "question": "q", "answer": "serves",
            "score": 4, "learner": "Dana Ortiz",
        },
    )
    unscored = problem(
        engagements.advance_learning, database, record["id"],
        {"state": "independently_scored", "assessment_id": made["id"]},
    )
    assert (unscored.status, unscored.code) == (409, "not_independently_scored")
    assessments.assess(database, made["id"], {"assessor": "Priya Nair", "decision": "accepted"})
    scored = engagements.advance_learning(
        database, record["id"], {"state": "independently_scored", "assessment_id": made["id"]}
    )
    assert scored["supports_learning_claim"] is True
    no_due = problem(
        engagements.advance_learning, database, record["id"], {"state": "due_for_return"}
    )
    assert no_due.code == "invalid_learning"
    engagements.advance_learning(
        database, record["id"], {"state": "due_for_return", "due_at": "2026-12-20"}
    )
    not_back = problem(
        engagements.advance_learning, database, record["id"],
        {"state": "assessed", "assessment_id": made["id"]},
    )
    assert (not_back.status, not_back.code) == (409, "return_not_recorded")
    assessments.update_assessment(database, made["id"], {"follow_up": "returned", "score": 5})
    done = engagements.advance_learning(
        database, record["id"], {"state": "assessed", "assessment_id": made["id"]}
    )
    assert done["state"] == "assessed" and done["allowed_next"] == []
    declined = engagements.create_learning_record(
        database, blueprint_id, {"learner": "Lee", "case_key": "case-a"}
    )
    engagements.advance_learning(database, declined["id"], {"state": "declined"})
    summary = engagements.list_learning(database, blueprint_id)
    assert summary["total"] == 2 and summary["counts"] == {"assessed": 1, "declined": 1}
    with pytest.raises(sqlite3.IntegrityError, match="append-only"):
        raw(
            database,
            "UPDATE learning_events SET state='invited' WHERE learning_id=?",
            (record["id"],),
        )


# --------------------------------------------------------------- assessments
def test_an_amendment_appends_a_version_and_the_first_answer_survives(tmp_path):
    database, blueprint_id, _, _ = make_db(tmp_path)
    made = assessments.create_assessment(
        database, blueprint_id,
        {
            "session_id": "s1", "case_key": "c", "question": "q", "answer": "serves", "score": 2,
            "help_used": ["calculator"], "learner": "Dana Ortiz",
        },
    )
    second = assessments.update_assessment(
        database, made["id"],
        {
            "answer": "short", "score": 3, "help_used": [], "amended_by": "Dana Ortiz",
            "reason": "re-read the capacity",
        },
    )
    third = assessments.update_assessment(
        database, made["id"], {"answer": "serves", "score": 4, "expected_version": 2}
    )
    assert (second["version"], third["version"]) == (2, 3)
    assert [(v["version"], v["answer"], v["score"]) for v in third["versions"]] == [
        (1, "serves", 2),
        (2, "short", 3),
        (3, "serves", 4),
    ]
    assert third["versions"][1]["reason"] == "re-read the capacity"
    assert third["first_score"] == 2 and third["help_used"] == []
    stale = problem(
        assessments.update_assessment, database, made["id"], {"score": 5, "expected_version": 2}
    )
    assert (stale.status, stale.code) == (409, "assessment_changed")
    with pytest.raises(sqlite3.IntegrityError, match="append-only"):
        raw(database, "UPDATE assessments SET answer='x' WHERE id=?", (made["id"],))
    with pytest.raises(sqlite3.IntegrityError, match="append-only"):
        raw(
            database,
            "UPDATE assessment_versions SET answer='x' WHERE assessment_id=?",
            (made["id"],),
        )
    with pytest.raises(sqlite3.IntegrityError, match="append-only"):
        raw(database, "DELETE FROM assessments WHERE id=?", (made["id"],))


def test_the_assessor_is_not_the_learner_and_a_later_decision_supersedes(tmp_path):
    database, blueprint_id, _, _ = make_db(tmp_path)
    made = assessments.create_assessment(
        database, blueprint_id,
        {
            "session_id": "s1", "case_key": "c", "question": "q", "answer": "serves",
            "learner": "Dana Ortiz", "learner_ref": "dana@example.com",
        },
    )
    for assessor, ref in (
        ("dana ortiz", None),
        ("  Dana  Ortiz. ", None),
        ("D. O.", "DANA@example.com"),
    ):
        error = problem(
            assessments.assess, database, made["id"],
            {"assessor": assessor, "assessor_ref": ref, "decision": "accepted"},
        )
        assert (error.status, error.code) == (422, "assessor_not_independent"), assessor
    first = assessments.assess(
        database, made["id"], {"assessor": "Priya Nair", "decision": "revised", "note": "partly"}
    )
    second = assessments.assess(
        database, made["id"], {"assessor": "Sam Lee", "decision": "accepted"}
    )
    assert second["assessor"] == "Sam Lee" and second["assessor_decision"] == "accepted"
    assert [(d["assessor"], d["decision"], d["independence"]) for d in second["decisions"]] == [
        ("Priya Nair", "revised", "checked"),
        ("Sam Lee", "accepted", "checked"),
    ]
    assert second["decisions"][1]["supersedes_decision_id"] == first["decisions"][0]["id"]
    assert second["answer"] == "serves"
    future = problem(
        assessments.assess, database, made["id"],
        {"assessor": "Sam Lee", "decision": "accepted", "assessment_version": 7},
    )
    assert future.code == "invalid_reference"
    with pytest.raises(sqlite3.IntegrityError, match="supersedes"):
        raw(
            database,
            """INSERT INTO assessor_decisions(id,blueprint_id,assessment_id,assessment_version,
                 assessor,decision,independence) VALUES('d',?,?,1,'Zed','accepted','checked')""",
            (blueprint_id, made["id"]),
        )
    with pytest.raises(sqlite3.IntegrityError, match="learner"):
        raw(
            database,
            """INSERT INTO assessor_decisions(id,blueprint_id,assessment_id,assessment_version,
                 assessor,decision,independence,supersedes_decision_id)
               VALUES('d2',?,?,1,'DANA ORTIZ','accepted','checked',?)""",
            (blueprint_id, made["id"], second["decisions"][1]["id"]),
        )


# ------------------------------------------------------------------ protocol
def draft(**extra) -> dict:
    return {
        "session_id": "s1",
        "answers": {"decision": "One real decision"},
        "marks": {"unit": True},
        "notes": {},
        "unanswered": "",
        "next_evidence": "Next export",
        "outcome": "not yet observed",
        "record": {"passed": True, "unanswered": "", "nextEvidence": "", "marks": []},
        **extra,
    }


def finalize(**extra) -> dict:
    return {
        "session_id": "s1",
        "case_key": "case-a",
        "reviewer_role": "operator",
        "observed_at": "2026-12-09T10:00:00Z",
        "consent": "granted",
        "evidence_visibility": "private",
        "prompts": ["Name the decision", "Name the binding constraint"],
        **extra,
    }


def test_a_draft_autosaves_cancels_and_never_touches_what_was_finalized(tmp_path):
    database, blueprint_id, branch_id, run_id = make_db(tmp_path)
    saved = protocol.save_session(
        database, blueprint_id,
        draft(branch_id=branch_id, autosave=True, context={"reviewer_role": "operator"}),
    )
    assert saved["autosave"] == "saved" and saved["draft_state"] == "open"
    assert saved["context"] == {"reviewer_role": "operator"}
    manual = protocol.save_session(
        database, blueprint_id,
        draft(expected_version=saved["version"], answers={"decision": "Edit"}),
    )
    assert manual["autosave"] == "not_autosaved"
    final = protocol.finalize_session(
        database, blueprint_id,
        finalize(decision_run_id=run_id, expected_version=manual["version"]),
    )
    cancelled = protocol.cancel_draft(database, blueprint_id, "s1")
    assert cancelled["draft_state"] == "cancelled" and cancelled["answers"] == {}
    assert cancelled["record"] is None and cancelled["autosave"] == "cancelled"
    again = protocol.cancel_draft(database, blueprint_id, "s1")
    assert again["version"] == cancelled["version"]
    kept = protocol.list_assessments(database, blueprint_id, {})["items"]
    assert [item["id"] for item in kept] == [final["id"]]
    assert kept[0]["answers"] == {"decision": "Edit"}
    blocked = problem(
        protocol.finalize_session, database, blueprint_id, finalize(case_key="case-b")
    )
    assert (blocked.status, blocked.code) == (409, "draft_cancelled")
    reopened = protocol.save_session(
        database, blueprint_id, draft(expected_version=cancelled["version"])
    )
    assert reopened["draft_state"] == "open"
    missing = problem(protocol.cancel_draft, database, blueprint_id, "never-saved")
    assert (missing.status, missing.code) == (404, "no_draft")


def test_finalizing_appends_a_dated_assessment_with_its_links_and_an_amendment_supersedes(tmp_path):
    database, blueprint_id, branch_id, run_id = make_db(tmp_path)
    protocol.save_session(database, blueprint_id, draft(branch_id=branch_id))
    made = protocol.finalize_session(
        database, blueprint_id, finalize(decision_run_id=run_id, recorded_by="Ana")
    )
    assert made["branch_id"] == branch_id and made["branch_revision"] == 0
    assert made["decision_run_id"] == run_id and made["reviewer_role"] == "operator"
    assert made["observed_at"].startswith("2026-12-09") and made["consent"] == "granted"
    assert made["prompts"][0] == "Name the decision" and made["current"] is True
    exists = problem(protocol.finalize_session, database, blueprint_id, finalize())
    assert (exists.status, exists.code) == (409, "assessment_exists")
    assert exists.details == {"current_id": made["id"]}
    session = protocol.get_session(database, blueprint_id, "s1")["session"]
    protocol.save_session(
        database, blueprint_id,
        draft(
            expected_version=session["version"], answers={"decision": "Revised"},
            branch_id=branch_id,
        ),
    )
    amended = protocol.finalize_session(
        database, blueprint_id, finalize(supersedes_id=made["id"])
    )
    assert amended["supersedes_id"] == made["id"] and amended["answers"] == {"decision": "Revised"}
    items = protocol.list_assessments(database, blueprint_id, {"session_id": "s1"})["items"]
    assert [(i["id"], i["current"]) for i in items] == [(made["id"], False), (amended["id"], True)]
    assert items[0]["answers"] == {"decision": "One real decision"}
    again = problem(
        protocol.finalize_session, database, blueprint_id, finalize(supersedes_id=made["id"])
    )
    assert (again.status, again.code) == (409, "already_superseded")
    with pytest.raises(sqlite3.IntegrityError, match="append-only"):
        raw(database, "UPDATE protocol_assessments SET outcome='x' WHERE id=?", (made["id"],))
    with pytest.raises(sqlite3.IntegrityError, match="append-only"):
        raw(database, "DELETE FROM protocol_assessments WHERE id=?", (made["id"],))
    with pytest.raises(sqlite3.IntegrityError, match="amend"):
        raw(
            database,
            """INSERT INTO protocol_assessments(id,blueprint_id,protocol_session_id,session_id,
                 branch_id,branch_revision,case_key,reviewer_role,observed_at,prompts_json,
                 rubric_version,consent,evidence_visibility,answers_json,marks_json,notes_json,
                 unanswered,next_evidence,outcome,record_json,record_digest)
               SELECT 'dup',blueprint_id,protocol_session_id,session_id,branch_id,branch_revision,
                 case_key,reviewer_role,observed_at,prompts_json,rubric_version,consent,
                 evidence_visibility,answers_json,marks_json,notes_json,unanswered,next_evidence,
                 outcome,record_json,record_digest FROM protocol_assessments WHERE id=?""",
            (amended["id"],),
        )


def test_finalize_needs_a_scored_current_record_consent_and_a_known_run(tmp_path):
    database, blueprint_id, branch_id, _ = make_db(tmp_path)
    other, other_bp, _, other_run = make_db(tmp_path, "other")
    protocol.save_session(database, blueprint_id, draft(branch_id=branch_id, record=None))
    unscored = problem(protocol.finalize_session, database, blueprint_id, finalize())
    assert (unscored.status, unscored.code) == (422, "not_scored")
    shareable = problem(
        protocol.finalize_session, database, blueprint_id,
        finalize(consent="not_recorded", evidence_visibility="shareable"),
    )
    assert shareable.code == "consent_required"
    session = protocol.get_session(database, blueprint_id, "s1")["session"]
    protocol.save_session(
        database, blueprint_id, draft(branch_id=branch_id, expected_version=session["version"])
    )
    foreign = problem(
        protocol.finalize_session, database, blueprint_id, finalize(decision_run_id=other_run)
    )
    assert foreign.code == "invalid_reference"
    session = protocol.get_session(database, blueprint_id, "s1")["session"]
    with database.write() as connection:
        connection.execute(
            "UPDATE protocol_sessions SET answers_json=? WHERE id=?",
            ('{"decision":"x"}', session["id"]),
        )
    stale = problem(protocol.finalize_session, database, blueprint_id, finalize())
    assert (stale.status, stale.code) == (409, "record_stale")
    loose, loose_bp, _, _ = make_db(tmp_path, "nobranch")
    protocol.save_session(loose, loose_bp, draft())
    assert problem(protocol.finalize_session, loose, loose_bp, finalize()).code == "branch_required"
    assert protocol.get_session(other, other_bp, "s1")["session"] is None


def test_a_repeated_finalize_after_an_interrupted_response_is_one_durable_record(tmp_path):
    database, blueprint_id, branch_id, _ = make_db(tmp_path)
    protocol.save_session(database, blueprint_id, draft(branch_id=branch_id))
    first = protocol.finalize_session(database, blueprint_id, finalize(request_key="req-1"))
    second = protocol.finalize_session(database, blueprint_id, finalize(request_key="req-1"))
    assert second["id"] == first["id"]
    assert len(protocol.list_assessments(database, blueprint_id, {})["items"]) == 1
    different = problem(
        protocol.finalize_session, database, blueprint_id,
        finalize(request_key="req-1", reviewer_role="independent"),
    )
    assert (different.status, different.code) == (409, "request_key_reuse")


def test_joining_a_trial_freezes_the_practice_context_and_projects_stay_apart(tmp_path):
    database, blueprint_id, branch_id, run_id = make_db(tmp_path)
    trial = make_trial(database, blueprint_id, run_id, **PREREG)
    protocol.save_session(database, blueprint_id, draft(branch_id=branch_id))
    made = protocol.finalize_session(database, blueprint_id, finalize(decision_run_id=run_id))
    link = protocol.join_trial(database, made["id"], {"trial_id": trial["id"], "joined_by": "Ana"})
    assert link["practice_context"] == {
        "session_id": "s1",
        "case_key": "case-a",
        "branch_id": branch_id,
        "branch_revision": 0,
        "decision_run_id": run_id,
        "reviewer_role": "operator",
        "observed_at": made["observed_at"],
        "rubric_version": made["rubric_version"],
        "consent": "granted",
        "evidence_visibility": "private",
        "record_digest": made["record_digest"],
    }
    listed = protocol.list_assessments(database, blueprint_id, {})["items"]
    assert listed[0]["trial_ids"] == [trial["id"]]
    twice = problem(protocol.join_trial, database, made["id"], {"trial_id": trial["id"]})
    assert (twice.status, twice.code) == (409, "already_joined")
    other, other_bp, _, other_run = make_db(tmp_path, "other")
    elsewhere = make_trial(other, other_bp, other_run, **PREREG)
    foreign = problem(protocol.join_trial, database, made["id"], {"trial_id": elsewhere["id"]})
    assert foreign.code == "invalid_reference"
    with pytest.raises(sqlite3.IntegrityError, match="original practice context"):
        raw(
            database,
            "UPDATE protocol_trial_links SET practice_context_json='{}' WHERE id=?",
            (link["id"],),
        )
    assert protocol.list_assessments(other, other_bp, {})["items"] == []


# --------------------------------------------------------------- upgrade path
def test_migration_026_keeps_a_legacy_assessor_decision_and_every_row(tmp_path):
    from axiom import db as db_module

    path = tmp_path / "v25.db"
    connection = sqlite3.connect(path)
    connection.executescript(
        (Path(__file__).parent / "fixtures" / "schema_v1.sql").read_text(encoding="utf-8")
    )
    connection.close()
    connection = db_module.connect(path)
    for step in range(2, 26):
        db_module.apply_migration(
            connection, step, db_module.migration_script(step).read_text(encoding="utf-8")
        )
    connection.execute("INSERT INTO blueprints(id,title,mode) VALUES('bp','Kept','business')")
    connection.execute(
        """INSERT INTO assessments(id,blueprint_id,session_id,case_key,question,answer,first_answer,
             score,first_score,assessor,assessor_decision,assessor_note,assessor_at)
           VALUES('asm_old','bp','s','c','q','serves','short',4,2,'Priya Nair','accepted','ok',
                  '2026-12-01T10:00:00Z')"""
    )
    connection.execute(
        """INSERT INTO protocol_sessions(id,blueprint_id,session_id,answers_json)
           VALUES('prt_old','bp','s','{"a":"b"}')"""
    )
    assert connection.execute("PRAGMA user_version").fetchone()[0] == 25
    connection.close()
    db_module.initialize(path)
    database = Database(path)
    [kept] = assessments.list_assessments(database, "bp", {})["items"]
    assert (kept["answer"], kept["first_answer"], kept["score"], kept["first_score"]) == (
        "serves",
        "short",
        4,
        2,
    )
    assert (kept["assessor"], kept["assessor_decision"], kept["assessor_at"]) == (
        "Priya Nair",
        "accepted",
        "2026-12-01T10:00:00Z",
    )
    assert kept["decisions"][0]["independence"] == "learner_unrecorded"
    legacy = protocol.get_session(database, "bp", "s")["session"]
    assert legacy["answers"] == {"a": "b"} and legacy["draft_state"] == "open"
    assert legacy["context"] == {} and legacy["autosaved_at"] is None
    with database.connection() as connection:
        assert connection.execute("SELECT COUNT(*) FROM protocol_assessments").fetchone()[0] == 0
        assert connection.execute("PRAGMA foreign_key_check").fetchall() == []
    # A later assessor decision supersedes the migrated one.
    assessments.assess(database, "asm_old", {"assessor": "Sam Lee", "decision": "revised"})
    assert len(assessments.list_assessments(database, "bp", {})["items"][0]["decisions"]) == 2


def test_deleting_a_notebook_removes_every_appended_record(tmp_path):
    database, blueprint_id, _, _, recorded = measured_trial(tmp_path)
    proof.record_review(
        database, blueprint_id,
        review(subject_id=recorded["id"], decision="accepted", reproduced_quantity="12.5"),
    )
    buyer_chain(database, blueprint_id)
    made = assessments.create_assessment(
        database, blueprint_id,
        {"session_id": "s1", "case_key": "c", "question": "q", "answer": "a", "learner": "Dana"},
    )
    assessments.assess(database, made["id"], {"assessor": "Priya", "decision": "accepted"})
    engagements.create_learning_record(database, blueprint_id, {"learner": "Dana", "case_key": "c"})
    store.delete_blueprint(database, blueprint_id)
    with database.connection() as connection:
        for table in (
            "measurement_definitions",
            "trial_measurements",
            "review_events",
            "commercial_artifacts",
            "assessment_versions",
            "assessor_decisions",
            "learning_records",
            "learning_events",
        ):
            assert connection.execute(f"SELECT COUNT(*) FROM {table}").fetchone()[0] == 0, table


# ------------------------------------------------------------------- routes
def test_the_routes_are_strict_and_return_named_errors(tmp_path):
    client = TestClient(create_app(Settings.for_test(tmp_path)))
    created = client.post("/api/blueprints", json={"title": "Routes", "mode": "business"})
    blueprint_id = created.json()["blueprint"]["id"]
    body = {
        "definition_key": "handling",
        "kind": "handling_time",
        "unit": "minutes",
        "direction": "lower_is_better",
        "eligible_population": "Released",
        "aggregation": "mean",
        "inclusion": "All",
        "time_window": "Week",
        "missing_data": "report_unknown",
    }
    url = f"/api/blueprints/{blueprint_id}/measurement-definitions"
    assert client.post(url, json=body).status_code == 201
    assert client.post(url, json={**body, "invented": 1}).status_code == 422
    definition_id = client.get(url).json()["items"][0]["id"]
    float_measure = client.post(
        "/api/trials/missing/measurements", json=measurement(definition_id, quantity=12.5)
    )
    assert float_measure.status_code == 422
    missing_trial = client.post("/api/trials/missing/measurements", json=measurement(definition_id))
    assert (missing_trial.status_code, missing_trial.json()["code"]) == (404, "not_found")
    started = client.post(
        f"/api/blueprints/{blueprint_id}/artifacts",
        json={
            "track": "buyer", "kind": "customer_problem", "scope": "AP queue",
            "evidence_label": "Call notes",
        },
    )
    assert started.status_code == 201 and started.json()["state"] == "customer_problem"
    skipped = client.post(
        f"/api/blueprints/{blueprint_id}/artifacts",
        json={
            "engagement_id": started.json()["id"], "kind": "invoice", "scope": "x",
            "evidence_label": "y", "amount_minor": 1, "currency": "USD", "occurred_on": "2026-11-02",
        },
    )
    assert (skipped.status_code, skipped.json()["code"]) == (409, "invalid_transition")
    fetched = client.get(f"/api/engagements/{started.json()['id']}")
    assert fetched.status_code == 200 and fetched.json()["allowed_next"] == [
        "budget_owner_interview",
        "sample_shared",
    ]
    learning = client.post(
        f"/api/blueprints/{blueprint_id}/learning-records",
        json={"learner": "Dana", "case_key": "c"},
    )
    assert learning.status_code == 201
    bad = client.post(
        f"/api/learning-records/{learning.json()['id']}/events", json={"state": "assessed"}
    )
    assert (bad.status_code, bad.json()["code"]) == (409, "invalid_transition")
    cancelled = client.post(
        f"/api/blueprints/{blueprint_id}/protocol-session/cancel", json={"session_id": "none"}
    )
    assert (cancelled.status_code, cancelled.json()["code"]) == (404, "no_draft")


def test_a_measurement_is_data_for_the_amended_after_data_mark(tmp_path):
    """R3-2: an authority or threshold amended once a measurement exists is marked."""
    database, blueprint_id, _, run_id = make_db(tmp_path)
    trial = make_trial(
        database, blueprint_id, run_id, basis="live_trial",
        approver="Controller", stopper="Ops lead", period="Four weeks",
        exception_handling="Escalate", rollback="Return", **PREREG,
    )

    def amend(value):
        return store.update_trial(
            database,
            trial["id"],
            {"amendments": [{"field": "stopper", "value": value, "reason": "r", "amended_by": "Ana"}]},
        )

    assert amend("Plant manager")["amended_after_data"] == []
    handling = definition(database, blueprint_id)
    export = add_source(database, blueprint_id, "Handling export")
    proof.record_measurement(
        database, trial["id"],
        measurement(handling["id"], sources=[{"source_id": export["id"], "row_locator": "row 1"}]),
    )
    assert amend("Site director")["amended_after_data"] == ["stopper"]


# ------------------------------------------------- PROOF-2: legacy historical report
def _route_client_with_trial(tmp_path):
    client = TestClient(create_app(Settings.for_test(tmp_path)))
    database = client.app.state.database  # type: ignore[attr-defined]
    created = store.create_blueprint(
        database, title="legacy", mode="business", graph=GraphIn(nodes=[], edges=[])
    )
    blueprint_id = created["blueprint"]["id"]
    child = store.fork_branch(
        database, created["branch_id"], child_id="br_legacy", name="Fork", base_rev=0
    )
    run = store.create_decision_run(
        database, blueprint_id, baseline_branch_id=created["branch_id"], baseline_rev=0,
        candidate_branch_id=child["id"], candidate_rev=0, metric="weekly_contribution_delta",
        engine_version="serial-week/1", output={"verdict": "ready"}, legacy_unchecked=True,
    )
    trial = make_trial(database, blueprint_id, run["id"], basis="live_trial", **PREREG,
                       approver="Owner", stopper="Owner", period="4 weeks",
                       exception_handling="Hold", rollback="Revert")
    return client, database, blueprint_id, trial


def test_a_legacy_saved_two_thousand_reopens_verbatim_as_a_historical_report(tmp_path):
    client, database, blueprint_id, trial = _route_client_with_trial(tmp_path)
    # The row exactly as schema 8 wrote it: free text, a verdict, no typed anything.
    with database.write() as connection:
        connection.execute(
            "INSERT INTO trial_observations(id,trial_id,observed) VALUES('obs_legacy',?,?)",
            (trial["id"], "saved $2,000"),
        )
    listed = client.get(f"/api/blueprints/{blueprint_id}/trials").json()["items"][0]
    entry = listed["observations"][-1]
    assert entry["observed"] == "saved $2,000"  # verbatim
    assert entry["historical_report"] is True and entry["amount_state"] == "unresolved"
    assert entry["measurements"] == [] and entry["status"] == "pending"
    gate = client.get(f"/api/trials/{trial['id']}/measurements").json()
    # Not "observed", not "independently_reviewed": nothing here is a measurement.
    assert gate["state"] == "historical_report" and gate["amount_state"] == "unresolved"
    assert gate["historical_reports"] == ["obs_legacy"] and gate["items"] == []
    # No reviewer, operator or independent, can accept it as observed.
    for role in ("operator", "independent"):
        refused = client.post(
            f"/api/blueprints/{blueprint_id}/reviews",
            json=review(
                subject_type="trial_observation", subject_id="obs_legacy", decision="accepted",
                reviewer_role=role, reviewer="Priya Nair",
            ),
        )
        assert refused.status_code == 409, refused.text
        assert refused.json()["code"] == "historical_report_unresolved"
    still = client.get(f"/api/trials/{trial['id']}/measurements").json()
    assert still["state"] == "historical_report"
    # A typed measurement plus a review is what moves it: the text stays as history.
    handling = definition(database, blueprint_id)
    source = add_source(database, blueprint_id, "Handling export")
    recorded = proof.record_measurement(
        database, trial["id"],
        measurement(handling["id"], sources=[{"source_id": source["id"], "row_locator": "rows 2-40"}]),
    )
    assert client.get(f"/api/trials/{trial['id']}/measurements").json()["state"] == "observed"
    accepted = client.post(
        f"/api/blueprints/{blueprint_id}/reviews",
        json=review(subject_id=recorded["id"], reproduced_quantity=recorded["quantity"]),
    )
    assert accepted.status_code == 201, accepted.text
    final = client.get(f"/api/trials/{trial['id']}/measurements").json()
    assert final["state"] == "independently_reviewed"
    kept = client.get(f"/api/blueprints/{blueprint_id}/trials").json()["items"][0]["observations"]
    assert kept[-1]["observed"] == "saved $2,000"


def test_a_text_with_a_recorder_and_figures_is_not_a_historical_report(tmp_path):
    database, blueprint_id, _, run_id = make_db(tmp_path)
    trial = make_trial(database, blueprint_id, run_id, **PREREG)
    store.update_trial(database, trial["id"], {"observed": "9 of 12 released", "recorded_by": "Ana"})
    entry = store.trial_observations(database, trial["id"])[-1]
    assert entry["historical_report"] is False and entry["amount_state"] is None
    assert proof.list_measurements(database, trial["id"])["state"] == "observed"
