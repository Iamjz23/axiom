"""W9-R4: a saved import is never made unreadable by the ISO check; observed_at allows clock skew."""

from __future__ import annotations

import json
from datetime import datetime, timedelta, timezone

import pytest

from axiom.errors import ApiProblem
from axiom.imports import batches, diff
from axiom.imports.mapping import Mapping
from test_field import make_db as make_field_db, problem
from test_import_round5 import make_db as make_import_db
from test_w9_r3 import TEXT, mapping, taken


def rewrite_currency(database, import_id, code):
    with database.write() as connection:
        row = connection.execute("SELECT mapping_json FROM imports WHERE id=?", (import_id,)).fetchone()
        data = json.loads(row["mapping_json"])
        data["currency"] = code
        connection.execute("UPDATE imports SET mapping_json=? WHERE id=?", (json.dumps(data), import_id))


@pytest.mark.parametrize("code", ["HRK", "hrk", "CLF"])
def test_r4_1_a_committed_import_with_a_non_table_code_still_reads_and_diffs(tmp_path, code):
    database, blueprint_id = make_import_db(tmp_path)
    preview = batches.preview_import(database, blueprint_id, TEXT, mapping("USD"))
    receipt = batches.commit_import(database, blueprint_id, TEXT, mapping("USD"), preview["preview_fingerprint"])
    rewrite_currency(database, receipt["id"], code)
    rows = batches.import_rows(database, blueprint_id, receipt["id"])
    assert rows["cohort"]["value_minor"] == 100000  # the stored exponent (2), not the code
    result = diff.second_export_changes(database, blueprint_id, TEXT, None, receipt["id"])
    assert result is not None


def test_r4_1_a_new_withdrawn_code_is_refused_and_a_current_four_place_code_is_accepted(tmp_path):
    database, blueprint_id = make_import_db(tmp_path)
    with pytest.raises(ApiProblem, match="ISO 4217"):
        batches.preview_import(database, blueprint_id, TEXT, mapping("HRK"))
    preview = batches.preview_import(database, blueprint_id, TEXT, mapping("CLF"))
    assert preview["cohort"]["price_exponent"] == 4
    for code in ("ZWG", "XCG"):
        assert batches.preview_import(database, blueprint_id, TEXT, mapping(code))["cohort"]["price_exponent"] == 2


def test_r4_2_observed_at_allows_five_minutes_of_clock_skew(tmp_path):
    database, blueprint_id, _, _ = make_field_db(tmp_path)

    def at(minutes):
        return (datetime.now(timezone.utc) + timedelta(minutes=minutes)).isoformat()

    assert taken(database, blueprint_id, at(2), "ok")["observed_at"]
    assert problem(taken, database, blueprint_id, at(10), "late").code == "observed_in_future"
