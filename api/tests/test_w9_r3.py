"""W9-R3: one normalised currency code, observed_at as a real ISO taken-time."""

from __future__ import annotations

import pytest

from axiom import assessments
from axiom.imports import batches
from axiom.errors import ApiProblem
from axiom.imports.mapping import Mapping
from test_field import cohort, enrol, first_day, make_db, problem
from test_import_round5 import make_db as make_import_db

TEXT = "case,activity,qty,price\nC1,open,1,1000\n"


def mapping(currency):
    return Mapping(case_key="case", currency=currency, quantity="qty", unit_price="price", activity="activity")


def test_r3_1_a_lower_case_currency_previews_commits_and_reconciles_at_its_exponent(tmp_path):
    database, blueprint_id = make_import_db(tmp_path)
    preview = batches.preview_import(database, blueprint_id, TEXT, mapping("jpy"))
    assert preview["cohort"]["currency"] == "JPY" and preview["cohort"]["price_exponent"] == 0
    receipt = batches.commit_import(database, blueprint_id, TEXT, mapping("jpy"), preview["preview_fingerprint"])
    assert receipt["cohort"]["price_exponent"] == 0 and receipt["cohort"]["value_minor"] == 1000
    rows = batches.import_rows(database, blueprint_id, receipt["id"])
    assert rows["cohort"]["value_minor"] == 1000 and rows["reconciliation"]["ok"] is True


def test_r3_1_a_non_iso_code_is_refused(tmp_path):
    database, blueprint_id = make_import_db(tmp_path)
    with pytest.raises(ApiProblem, match="ISO 4217"):
        batches.preview_import(database, blueprint_id, TEXT, mapping("XYZ"))


def taken(database, blueprint_id, observed_at, session_id):
    return assessments.create_assessment(
        database, blueprint_id,
        {"learner": "L1", "session_id": session_id, "case_key": "case-a", "question": "q", "answer": "serves",
         "score": 2, "binding_correct": False, "revision": 1, "help_used": [], "observed_at": observed_at},
    )


def test_r3_2_observed_at_is_normalised_unparseable_is_422_and_it_is_in_the_view(tmp_path):
    database, blueprint_id, _, _ = make_db(tmp_path)
    one = taken(database, blueprint_id, "20261130", "a")
    assert one["observed_at"] == "2026-11-30"
    two = taken(database, blueprint_id, "20261130T1000", "b")
    assert two["observed_at"] == "2026-11-30T10:00"
    assert problem(taken, database, blueprint_id, "not-a-date", "c").code == "invalid_time"


def test_r3_2_a_basic_format_date_before_the_first_day_is_accepted(tmp_path):
    database, blueprint_id, _, _ = make_db(tmp_path)
    learning = cohort(database, blueprint_id)
    one = enrol(database, blueprint_id, learning["id"], "learner", "L1")
    early = taken(database, blueprint_id, "20261130T1000", "e")
    kept = first_day(database, blueprint_id, one["id"], pretest_assessment_id=early["id"])
    assert kept["pretest"]["score"] == 2


def test_r3_3_a_future_observed_at_is_refused(tmp_path):
    database, blueprint_id, _, _ = make_db(tmp_path)
    assert problem(taken, database, blueprint_id, "2999-01-01", "f").code == "observed_in_future"
