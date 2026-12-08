"""Handbook section 5 step 7: a reviewer can reopen the row behind a claim."""

from __future__ import annotations

from pathlib import Path

import pytest

from axiom import store
from axiom.db import Database
from axiom.errors import ApiProblem
from axiom.graph import GraphIn
from axiom.imports import batches
from axiom.imports.mapping import Mapping

CSV = """InvoiceNo,StockCode,Quantity,InvoiceDate,UnitPrice
536365,85123A,6,2010-12-01 08:26,2.55
536365,71053,6,2010-12-01 08:26,3.39
536365,84406B,8,2010-12-01 08:26,2.75
536366,22632,4,2010-12-01 08:28,1.85
"""

MAPPING = Mapping(
    case_key="InvoiceNo",
    currency="GBP",
    quantity="Quantity",
    unit_price="UnitPrice",
    activity="StockCode",
    timestamp="InvoiceDate",
    time_format="%Y-%m-%d %H:%M",
    # An explicit offset: this platform ships no IANA database, and the importer
    # refuses a zone it cannot resolve rather than guessing one.
    time_zone="+00:00",
    locale="en-GB",
    delimiter=",",
)


def make_db(tmp_path: Path) -> tuple[Database, str]:
    database = Database(tmp_path / "imports.db")
    database.initialize()
    created = store.create_blueprint(
        database, title="Import reopen", mode="business", graph=GraphIn(nodes=[], edges=[])
    )
    return database, created["blueprint"]["id"]


def test_a_receipt_reopens_the_immutable_source_it_froze(tmp_path):
    database, blueprint_id = make_db(tmp_path)
    preview = batches.preview_import(database, blueprint_id, CSV, MAPPING)
    receipt = batches.commit_import(
        database, blueprint_id, CSV, MAPPING, preview["preview_fingerprint"]
    )
    detail = batches.get_import_detail(database, blueprint_id, receipt["id"])
    assert detail["id"] == receipt["id"]
    assert detail["source"]["text"] == CSV
    assert detail["source"]["share_scope"] == "private"
    assert detail["source"]["version"] == 1
    assert detail["totals"]["imported"] == 4


def test_a_case_trace_names_the_row_each_event_came_from(tmp_path):
    database, blueprint_id = make_db(tmp_path)
    preview = batches.preview_import(database, blueprint_id, CSV, MAPPING)
    batches.commit_import(database, blueprint_id, CSV, MAPPING, preview["preview_fingerprint"])
    trace = store.trace_for_case(database, blueprint_id, "536365")
    assert [event["row_locator"] for event in trace["events"]] == ["line 2", "line 3", "line 4"]
    assert all(event["case_key"] == "536365" for event in trace["events"])
    assert trace["complete"] is False


def test_an_unknown_receipt_is_not_found_rather_than_empty(tmp_path):
    database, blueprint_id = make_db(tmp_path)
    with pytest.raises(ApiProblem) as raised:
        batches.get_import_detail(database, blueprint_id, "imp_missing")
    assert raised.value.status == 404

def test_two_projects_can_import_the_same_file_without_losing_a_trace(tmp_path):
    """The observed-trace id was hashed from the case key, row and activity alone,
    so importing the same file into a second project collided with the first and
    INSERT OR IGNORE dropped every row: the second project got a receipt and an
    empty trace. Ids are per import, so both projects keep their own rows."""
    database, first = make_db(tmp_path)
    second_created = store.create_blueprint(
        database, title="Second project", mode="business", graph=GraphIn(nodes=[], edges=[])
    )
    second = second_created["blueprint"]["id"]
    for blueprint_id in (first, second):
        preview = batches.preview_import(database, blueprint_id, CSV, MAPPING)
        batches.commit_import(
            database, blueprint_id, CSV, MAPPING, preview["preview_fingerprint"]
        )
    first_trace = store.trace_for_case(database, first, "536365")
    second_trace = store.trace_for_case(database, second, "536365")
    assert len(first_trace["events"]) == 3
    assert len(second_trace["events"]) == 3
    assert {event["import_id"] for event in first_trace["events"]}.isdisjoint(
        {event["import_id"] for event in second_trace["events"]}
    )
