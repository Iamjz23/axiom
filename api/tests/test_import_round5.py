"""Round 5 import findings (R5-1, R5-2, R5-4, R5-5, R5-6, R5-7)."""

from __future__ import annotations

from pathlib import Path

import pytest

from axiom import store
from axiom.db import Database
from axiom.errors import ApiProblem
from axiom.graph import GraphIn
from axiom.imports import batches
from axiom.imports.csv_reader import read_csv
from axiom.imports.events import instant
from axiom.imports.mapping import Mapping

MAPPING = Mapping(
    case_key="case",
    currency="CAD",
    quantity="qty",
    unit_price="price",
    activity="activity",
)


def make_db(tmp_path: Path) -> tuple[Database, str]:
    database = Database(tmp_path / "round5.db")
    database.initialize()
    created = store.create_blueprint(
        database, title="Round 5", mode="business", graph=GraphIn(nodes=[], edges=[])
    )
    return database, created["blueprint"]["id"]


def commit(database, blueprint_id: str, text: str, mapping: Mapping = MAPPING) -> dict:
    preview = batches.preview_import(database, blueprint_id, text, mapping)
    return batches.commit_import(
        database, blueprint_id, text, mapping, preview["preview_fingerprint"]
    )


# ------------------------------------------------------------------- R5-1

#: Line 3-5 is ONE record (a quoted note with two line breaks). Physical lines:
#: 1 header, 2 first record, 3-5 second record, 6 third record.
MULTILINE = (
    "case,activity,qty,price,note\n"
    "C1,open,1,2.00,plain\n"
    'C2,open,2,3.00,"first line\n'
    "second line\n"
    'third line"\n'
    "C3,open,3,4.00,plain\n"
)


def test_the_reader_keeps_physical_lines_apart_from_record_ordinals():
    _, rows = read_csv(MULTILINE)
    assert [(r.line, r.end_line, r.record) for r in rows] == [(2, 2, 1), (3, 5, 2), (6, 6, 3)]
    assert rows[1].row["note"] == "first line\nsecond line\nthird line"


def test_a_quoted_header_that_spans_lines_moves_every_line_after_it():
    _, rows = read_csv('case,"act\nivity",qty,price\nC1,open,1,2.00\n')
    assert [(r.line, r.end_line, r.record) for r in rows] == [(3, 3, 1)]


def test_blank_records_count_as_records_and_as_lines():
    _, rows = read_csv("case,activity\nC1,a\n\nC2,b\n")
    assert [(r.line, r.record) for r in rows] == [(2, 1), (4, 3)]


def test_a_reopened_case_after_a_multiline_field_points_at_the_whole_record(tmp_path):
    database, blueprint_id = make_db(tmp_path)
    receipt = commit(database, blueprint_id, MULTILINE)
    source = batches.get_import_detail(database, blueprint_id, receipt["id"])["source"]["text"]
    lines = source.split("\n")
    expected = {
        "C1": ("line 2", 2, 2, 1),
        "C2": ("lines 3-5", 3, 5, 2),
        "C3": ("line 6", 6, 6, 3),
    }
    for case_key, (locator, start, end, ordinal) in expected.items():
        (event,) = store.trace_for_case(database, blueprint_id, case_key)["events"]
        assert event["row_locator"] == locator
        assert (event["line_start"], event["line_end"], event["record_ordinal"]) == (
            start,
            end,
            ordinal,
        )
        # The lines the locator names ARE the record, and the case key is in them.
        record = "\n".join(lines[event["line_start"] - 1 : event["line_end"]])
        assert record.startswith(case_key + ",")
    third = store.trace_for_case(database, blueprint_id, "C2")["events"][0]
    assert "\n".join(lines[third["line_start"] - 1 : third["line_end"]]).endswith('third line"')


# ------------------------------------------------------------------- R5-2


def test_the_handbook_acceptance_fixture_previews_two_explained_issues(tmp_path):
    """DATA-1: two whole-item rows with quantities 1.9 and abc give zero
    financially eligible rows and two explained issues."""
    database, blueprint_id = make_db(tmp_path)
    text = "case,activity,qty,price\nC1,pack,1.9,2.00\nC2,pack,abc,2.00\n"
    preview = batches.preview_import(database, blueprint_id, text, MAPPING)
    assert preview["totals"]["imported"] == 0
    assert preview["totals"]["quarantined"] == 2
    assert preview["cohorts"]["imported"] == 0 and preview["cohorts"]["quarantined"] == 2
    assert [(p["row"], p["code"]) for p in preview["problems"]] == [
        (2, "fractional_quantity"),
        (3, "bad_quantity"),
    ]
    assert all(p["reason"] for p in preview["problems"])
    with pytest.raises(ApiProblem) as refused:
        batches.commit_import(
            database, blueprint_id, text, MAPPING, preview["preview_fingerprint"]
        )
    assert (refused.value.status, refused.value.code) == (422, "no_eligible_cases")
    assert refused.value.details["quarantined"] == 2
    assert batches.list_imports(database, blueprint_id)["items"] == []


# ------------------------------------------------------------------- R5-4


def test_open_and_exception_counts_cover_every_case_not_just_the_displayed_forty(tmp_path):
    database, blueprint_id = make_db(tmp_path)
    lines = ["case,activity,qty,price"]
    for number in range(1, 61):
        lines.append(f"C{number:03d},sale,1,1.00")
    for number in range(61, 71):  # ten cancellation-only (exception, open) cases
        lines.append(f"C{number:03d},cancel,-1,1.00")
    text = "\n".join(lines) + "\n"
    preview = batches.preview_import(database, blueprint_id, text, MAPPING)
    assert len(preview["cases"]) == 40  # the display list is still bounded
    assert preview["cohorts"]["exception_cases"] == 10
    assert preview["cohorts"]["open_cases"] == 10
    assert preview["cohorts"]["distinct_cases"] == 70


# ------------------------------------------------------------------- R5-5


def test_a_negative_price_is_quarantined_with_a_named_reason(tmp_path):
    database, blueprint_id = make_db(tmp_path)
    text = "case,activity,qty,price\nC1,sale,2,-5.00\nC2,sale,-1,-5.00\nC3,sale,1,5.00\n"
    preview = batches.preview_import(database, blueprint_id, text, MAPPING)
    assert preview["totals"]["quarantined"] == 2
    assert preview["totals"]["imported"] == 1
    assert [(p["row"], p["code"]) for p in preview["problems"]] == [
        (2, "negative_price"),
        (3, "negative_price"),
    ]
    assert preview["cohort"]["value_minor"] == 500


# ------------------------------------------------------------------- R5-6


def test_ragged_rows_are_quarantined_not_truncated_or_padded(tmp_path):
    database, blueprint_id = make_db(tmp_path)
    text = (
        "case,activity,qty,price\n"
        "C1,sale,2,3.00\n"
        "C2,sale,2,3.00,SPILL\n"  # a delimiter inside an unquoted value
        "C3,sale,2\n"  # a cell is missing
        "C4,sale,1,1.00\n"
    )
    preview = batches.preview_import(database, blueprint_id, text, MAPPING)
    assert [(p["row"], p["code"]) for p in preview["problems"]] == [
        (3, "extra_columns"),
        (4, "missing_columns"),
    ]
    assert preview["totals"]["imported"] == 2
    assert preview["totals"]["quarantined"] == 2
    assert preview["cohort"]["value_minor"] == 2 * 300 + 100
    receipt = commit(database, blueprint_id, text)
    assert receipt["totals"]["quarantined"] == 2
    # A ragged record has no usable case, so it leaves no keyed event.
    assert store.trace_for_case(database, blueprint_id, "C2")["events"] == []
    assert store.trace_for_case(database, blueprint_id, "C3")["events"] == []
    assert len(store.trace_for_case(database, blueprint_id, "C1")["events"]) == 1


# ------------------------------------------------------------------- R5-7


def test_naive_timestamps_are_ordered_as_utc_including_before_1970(tmp_path):
    from datetime import datetime

    assert instant(datetime(1969, 12, 31, 23, 59, 59)) == -1.0
    assert instant(datetime(1901, 1, 1)) < instant(datetime(1969, 1, 1)) < instant(datetime(2026, 1, 1))
    database, blueprint_id = make_db(tmp_path)
    mapping = Mapping(
        case_key="case",
        currency="CAD",
        quantity="qty",
        unit_price="price",
        activity="activity",
        timestamp="at",
        time_format="%Y-%m-%d",
    )
    text = (
        "case,activity,qty,price,at\n"
        "C1,second,1,1.00,1965-06-02\n"
        "C1,first,1,1.00,1965-06-01\n"
        "C1,third,1,1.00,1970-01-01\n"
    )
    commit(database, blueprint_id, text, mapping)
    trace = store.trace_for_case(database, blueprint_id, "C1")
    assert [event["activity"] for event in trace["events"]] == ["first", "second", "third"]
    assert {event["ordering"] for event in trace["events"]} == {"known"}


def test_the_routes_return_the_range_a_reopen_needs(tmp_path):
    """R5-1 end to end through HTTP: preview, accept, read the trace, read the source."""
    from fastapi.testclient import TestClient

    from axiom.config import Settings
    from axiom.main import create_app

    client = TestClient(create_app(Settings.for_test(tmp_path)))
    blueprint_id = client.post(
        "/api/blueprints",
        json={"title": "R", "mode": "business", "graph": {"schema_version": 1, "nodes": [], "edges": []}},
    ).json()["blueprint"]["id"]
    mapping = {
        "case_key": "case",
        "currency": "CAD",
        "quantity": "qty",
        "unit_price": "price",
        "activity": "activity",
    }
    preview = client.post(
        f"/api/blueprints/{blueprint_id}/imports/preview", json={"text": MULTILINE, "mapping": mapping}
    ).json()
    receipt = client.post(
        f"/api/blueprints/{blueprint_id}/imports",
        json={"text": MULTILINE, "mapping": mapping, "preview_fingerprint": preview["preview_fingerprint"]},
    ).json()
    trace = client.get(f"/api/blueprints/{blueprint_id}/imports/trace/C3").json()
    event = trace["events"][0]
    assert (event["line_start"], event["line_end"], event["record_ordinal"]) == (6, 6, 3)
    source = client.get(f"/api/blueprints/{blueprint_id}/imports/{receipt['id']}").json()["source"]["text"]
    assert source.split("\n")[event["line_start"] - 1].startswith("C3,")


# ------------------------------------------------------------------- R5-8


def test_a_stage_is_read_and_cancelled_only_through_its_own_notebook(tmp_path):
    import io

    database, first = make_db(tmp_path)
    second = store.create_blueprint(
        database, title="Other", mode="business", graph=GraphIn(nodes=[], edges=[])
    )["blueprint"]["id"]
    staged = store.stage_import(
        database, first, source=io.BytesIO(b"case,activity,qty,price\nC1,a,1,1.00\n")
    )
    for action in (store.get_staged_import, store.cancel_staged_import):
        with pytest.raises(ApiProblem) as refused:
            action(database, staged["id"], second)
        assert (refused.value.status, refused.value.code) == (404, "not_found")
    # The refused cancel left it untouched, and its own notebook still can.
    assert store.get_staged_import(database, staged["id"], first)["state"] == "staged"
    assert store.cancel_staged_import(database, staged["id"], first)["state"] == "cancelled"


def test_the_stage_routes_are_scoped_to_the_notebook(tmp_path):
    from fastapi.testclient import TestClient

    from axiom.config import Settings
    from axiom.main import create_app

    client = TestClient(create_app(Settings.for_test(tmp_path)))
    graph = {"schema_version": 1, "nodes": [], "edges": []}
    ids = [
        client.post("/api/blueprints", json={"title": name, "mode": "business", "graph": graph}).json()[
            "blueprint"
        ]["id"]
        for name in ("A", "B")
    ]
    staged = client.post(
        f"/api/blueprints/{ids[0]}/imports/stage",
        content=b"case,activity\nC1,a\n",
        headers={"content-type": "text/csv"},
    ).json()
    assert client.get(f"/api/blueprints/{ids[1]}/imports/staged/{staged['id']}").status_code == 404
    assert client.delete(f"/api/blueprints/{ids[1]}/imports/staged/{staged['id']}").status_code == 404
    assert client.get(f"/api/blueprints/{ids[0]}/imports/staged/{staged['id']}").status_code == 200
    # The unscoped route is gone.
    assert client.get(f"/api/imports/staged/{staged['id']}").status_code in (404, 405)
    assert client.delete(f"/api/blueprints/{ids[0]}/imports/staged/{staged['id']}").json()["state"] == "cancelled"
