"""W9-R2: rehearsal-chain answers, per-currency import scale, one exponent table, pretest taken-time."""

from __future__ import annotations

import json
import sqlite3
from pathlib import Path

from axiom import artifacts_api, engagements, field, ledger
from axiom.currency import currency_exponent, exponent_table
from axiom.imports import batches
from axiom.imports.mapping import Mapping
from test_field import buyer_chain, cohort, enrol, first_day, make_db, problem
from test_field_forms import pretest
from test_import_round5 import make_db as make_import_db

REPO = Path(__file__).resolve().parents[2]


def rehearsal_chain(database, blueprint_id):
    first = engagements.record_artifact(
        database, blueprint_id,
        {"track": "buyer", "kind": "customer_problem", "scope": "s", "evidence_label": "n", "synthetic": True},
    )
    for kind, extra in (("sample_shared", {}), ("scoped_offer", {"amount_minor": 1000, "currency": "CAD"})):
        engagements.record_artifact(
            database, blueprint_id,
            {"track": "buyer", "kind": kind, "scope": "s", "evidence_label": "n",
             "engagement_id": first["id"], "synthetic": True, **extra},
        )
    return first["id"]


# ---------------------------------------------------------------- 1: absent flag inherits the chain's
def test_r2_1_decline_and_no_response_on_a_rehearsal_chain_succeed(tmp_path):
    database, blueprint_id, _, _ = make_db(tmp_path)
    chain = rehearsal_chain(database, blueprint_id)
    answered = artifacts_api.record_answer(
        database, blueprint_id,
        {"audience": "pilot", "answer": "declined", "engagement_id": chain, "decision_maker": "Dana",
         "observed_on": "2026-12-01", "scope": "x", "recorded_by": "A"},
    )
    assert answered["record"]["synthetic"] is True
    other = rehearsal_chain(database, blueprint_id)
    tracked = engagements.record_artifact(  # the tracking panel's body: no synthetic flag
        database, blueprint_id,
        {"engagement_id": other, "kind": "no_response", "scope": "x", "evidence_label": "d", "created_by": "A"},
    )
    assert tracked["synthetic"] is True


def test_r2_1_an_explicit_contradiction_is_still_refused(tmp_path):
    database, blueprint_id, _, _ = make_db(tmp_path)
    chain = rehearsal_chain(database, blueprint_id)
    refused = problem(
        engagements.record_artifact, database, blueprint_id,
        {"engagement_id": chain, "kind": "declined", "scope": "x", "evidence_label": "d", "synthetic": False},
    )
    assert refused.code == "synthetic_mismatch"


# ---------------------------------------------------------------- 2: import scale by currency
def jpy_mapping(currency):
    return Mapping(case_key="case", currency=currency, quantity="qty", unit_price="price", activity="activity")


def commit(database, blueprint_id, text, mapping):
    preview = batches.preview_import(database, blueprint_id, text, mapping)
    return preview, batches.commit_import(database, blueprint_id, text, mapping, preview["preview_fingerprint"])


def test_r2_2_a_jpy_price_is_scaled_by_its_own_exponent_and_cad_is_unchanged(tmp_path):
    database, blueprint_id = make_import_db(tmp_path)
    jpy_text = "case,activity,qty,price\nC1,open,1,1000\n"
    preview, receipt = commit(database, blueprint_id, jpy_text, jpy_mapping("JPY"))
    assert preview["cohort"]["value_minor"] == 1000 and preview["cohort"]["price_exponent"] == 0
    assert receipt["cohort"]["value_minor"] == 1000
    assert jpy_text and batches.preview_import(database, blueprint_id, "case,activity,qty,price\nC1,open,1,1000.5\n", jpy_mapping("JPY"))["totals"]["quarantined"] == 1
    cad = batches.preview_import(database, blueprint_id, "case,activity,qty,price\nC1,open,1,1000\n", jpy_mapping("CAD"))
    assert cad["cohort"]["value_minor"] == 100000 and cad["cohort"]["price_exponent"] == 2


def test_r2_2_a_legacy_jpy_row_keeps_its_stored_scale_and_still_reconciles(tmp_path):
    database, blueprint_id = make_import_db(tmp_path)
    text = "case,activity,qty,price\nC1,open,1,1000\n"
    _, receipt = commit(database, blueprint_id, text, jpy_mapping("JPY"))
    # Make the row what schema 37 wrote: scaled by two places whatever the currency.
    connection = sqlite3.connect(database.path)
    connection.execute("UPDATE imports SET value_minor=100000, price_exponent=2 WHERE id=?", (receipt["id"],))
    connection.commit()
    connection.close()
    rows = batches.import_rows(database, blueprint_id, receipt["id"])
    assert rows["cohort"]["value_minor"] == 100000 and rows["cohort"]["price_exponent"] == 2
    assert rows["reconciliation"]["ok"] is True


def test_r2_2_the_migration_gives_legacy_rows_the_two_place_scale(tmp_path):
    from axiom.db import Database

    database = Database(tmp_path / "fresh.db")
    database.initialize()
    columns = {r[1]: r for r in sqlite3.connect(database.path).execute("PRAGMA table_info(imports)")}
    assert columns["price_exponent"][4] == "2"
    migration = (REPO / "api/axiom/migrations/038_field_clock_confidence.sql").read_text(encoding="utf-8")
    assert "ALTER TABLE imports ADD COLUMN price_exponent INTEGER NOT NULL DEFAULT 2" in migration


# ---------------------------------------------------------------- 3: one exponent table
def test_r2_3_the_ledger_reads_the_server_table_and_the_web_fixture_matches_it():
    assert ledger.format_minor(2400, "UGX") == "UGX 2,400"
    assert ledger.format_minor(2400, "IQD") == "IQD 2.400"
    assert ledger.format_minor(2400, "CAD") == "CAD 24.00"
    fixture = json.loads((REPO / "web/src/domain/currencyExponents.json").read_text(encoding="utf-8"))
    assert fixture == exponent_table()


# ---------------------------------------------------------------- 4: pretest judged by taken time
def pretest_taken(database, blueprint_id, observed_at, session_id):
    from axiom import assessments

    return assessments.create_assessment(
        database, blueprint_id,
        {"learner": "L1", "session_id": session_id, "case_key": "case-a", "question": "q", "answer": "serves",
         "score": 2, "binding_correct": False, "revision": 1, "help_used": [], "observed_at": observed_at},
    )


def test_r2_4_a_paper_pretest_is_judged_by_when_it_was_taken(tmp_path):
    database, blueprint_id, _, _ = make_db(tmp_path)
    learning = cohort(database, blueprint_id)
    one = enrol(database, blueprint_id, learning["id"], "learner", "L1")
    early = pretest_taken(database, blueprint_id, "2026-11-30", "p-early")  # entered today, taken before
    late = pretest_taken(database, blueprint_id, "2026-12-02", "p-late")  # taken after the first day
    assert problem(first_day, database, blueprint_id, one["id"], pretest_assessment_id=late["id"]).code == "pretest_after_first_day"
    kept = first_day(database, blueprint_id, one["id"], pretest_assessment_id=early["id"])
    assert kept["pretest"]["score"] == 2


def test_r2_4_a_pretest_already_another_enrolments_is_refused(tmp_path):
    database, blueprint_id, _, _ = make_db(tmp_path)
    learning = cohort(database, blueprint_id)
    one = enrol(database, blueprint_id, learning["id"], "learner", "L1")
    mine = pretest_taken(database, blueprint_id, "2026-11-30", "p1")
    first_day(database, blueprint_id, one["id"], pretest_assessment_id=mine["id"])
    connection = sqlite3.connect(database.path)
    connection.row_factory = sqlite3.Row
    other = dict(connection.execute("SELECT * FROM field_enrolments WHERE id=?", (one["id"],)).fetchone())
    other["id"] = "enr_other"
    error = problem(field._link_pretest, connection, blueprint_id, mine["id"], "case-a", other, "2026-12-01T10:00:00Z")
    assert error.code == "pretest_already_used"
