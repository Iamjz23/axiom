"""Handbook section 5 step 7: a reviewer can reopen the row behind a claim."""

from __future__ import annotations

from dataclasses import replace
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

def test_a_child_case_names_its_parent_and_its_siblings(tmp_path):
    """Handbook 4 line 191 and 5 line 266: "Use two object types linked by parent
    ID. A second offer increases offer workload on an existing application ...
    prevent duplicate aggregation." Line items (the case) hang off one order (the
    parent), and the trace names the sibling lines under that order, once each."""
    database, blueprint_id = make_db(tmp_path)
    csv = "\n".join(
        [
            "OrderNo,InvoiceNo,StockCode,Quantity,InvoiceDate,UnitPrice",
            "PO-900,536365,85123A,6,2010-12-01 08:26,2.55",
            "PO-900,536365,71053,6,2010-12-01 08:26,3.39",
            "PO-900,536367,22632,4,2010-12-01 08:28,1.85",
        ]
    )
    mapping = replace(MAPPING, parent_key="OrderNo")
    preview = batches.preview_import(database, blueprint_id, csv, mapping)
    batches.commit_import(database, blueprint_id, csv, mapping, preview["preview_fingerprint"])

    trace = store.trace_for_case(database, blueprint_id, "536365")
    assert trace["parent_key"] == "PO-900"
    # Each sibling appears once, whatever its activity count.
    keys = [sibling["case_key"] for sibling in trace["siblings"]]
    assert keys == sorted(set(keys))
    assert "536367" in keys


def test_a_parent_key_is_optional(tmp_path):
    """A file with no parent column imports exactly as before."""
    database, blueprint_id = make_db(tmp_path)
    preview = batches.preview_import(database, blueprint_id, CSV, MAPPING)
    batches.commit_import(database, blueprint_id, CSV, MAPPING, preview["preview_fingerprint"])
    trace = store.trace_for_case(database, blueprint_id, "536365")
    assert trace["parent_key"] is None
    assert trace["siblings"] == []

def test_a_parent_column_the_file_lacks_is_refused(tmp_path):
    """Naming a parent column that is not in the file imported every row with a
    NULL parent and no warning, so the link silently did not exist."""
    database, blueprint_id = make_db(tmp_path)
    mapping = replace(MAPPING, parent_key="NoSuchColumn")
    # The batch layer turns a mapping problem into a 422 with the same sentence.
    with pytest.raises(ApiProblem) as raised:
        batches.preview_import(database, blueprint_id, CSV, mapping)
    assert raised.value.status == 422
    assert "parent_key" in raised.value.message


def test_the_http_mapping_accepts_a_parent_column():
    """The route model is strict, so a field the Mapping has but the model does
    not is unwritable through the product - only through an in-process test."""
    from axiom.routes import ImportMappingIn

    model = ImportMappingIn(case_key="InvoiceNo", currency="GBP", parent_key="OrderNo")
    assert model.parent_key == "OrderNo"

def test_a_case_under_two_parents_reports_both(tmp_path):
    """One item can sit on two open orders. The trace took the first event's
    parent and hid the other, so the sibling list described only one of them."""
    database, blueprint_id = make_db(tmp_path)
    csv = "\n".join(
        [
            "OrderNo,InvoiceNo,StockCode,Quantity,InvoiceDate,UnitPrice",
            "PO-1,536365,85123A,6,2010-12-01 08:26,2.55",
            "PO-2,536365,85123A,6,2010-12-01 08:27,2.55",
            "PO-1,536367,22632,4,2010-12-01 08:28,1.85",
            "PO-2,536368,22633,2,2010-12-01 08:29,1.95",
        ]
    )
    mapping = replace(MAPPING, parent_key="OrderNo")
    preview = batches.preview_import(database, blueprint_id, csv, mapping)
    batches.commit_import(database, blueprint_id, csv, mapping, preview["preview_fingerprint"])

    trace = store.trace_for_case(database, blueprint_id, "536365")
    assert trace["parent_keys"] == ["PO-1", "PO-2"]
    assert trace["parent_key"] == "PO-1"
    # Siblings from BOTH parents are visible, once each.
    keys = [sibling["case_key"] for sibling in trace["siblings"]]
    assert keys == sorted(set(keys))
    assert "536367" in keys and "536368" in keys


def test_siblings_do_not_leak_across_projects(tmp_path):
    """The sibling query is scoped by blueprint: a second project importing the
    same order id must not appear in the first project's trace."""
    database, first = make_db(tmp_path)
    second_created = store.create_blueprint(
        database, title="Second", mode="business", graph=GraphIn(nodes=[], edges=[])
    )
    second = second_created["blueprint"]["id"]
    csv_first = "OrderNo,InvoiceNo,StockCode,Quantity,InvoiceDate,UnitPrice\nPO-1,536365,A,6,2010-12-01 08:26,2.55\nPO-1,536366,B,4,2010-12-01 08:27,1.85"
    csv_second = "OrderNo,InvoiceNo,StockCode,Quantity,InvoiceDate,UnitPrice\nPO-1,900001,C,1,2010-12-01 08:26,1.00"
    mapping = replace(MAPPING, parent_key="OrderNo")
    for blueprint_id, text in ((first, csv_first), (second, csv_second)):
        preview = batches.preview_import(database, blueprint_id, text, mapping)
        batches.commit_import(database, blueprint_id, text, mapping, preview["preview_fingerprint"])

    trace = store.trace_for_case(database, first, "536365")
    keys = [sibling["case_key"] for sibling in trace["siblings"]]
    assert "900001" not in keys
    assert "536366" in keys

def test_a_sibling_appears_once_whatever_object_types_it_was_recorded_as(tmp_path):
    """The sibling list answers "which other cases sit under this parent". The
    same case recorded as two object types is still one sibling, so the list
    groups by case key and reports the types as a set."""
    database, blueprint_id = make_db(tmp_path)
    csv = "\n".join(
        [
            "OrderNo,InvoiceNo,StockCode,Quantity,InvoiceDate,UnitPrice",
            "PO-1,536365,A,6,2010-12-01 08:26,2.55",
            "PO-1,536366,B,4,2010-12-01 08:27,1.85",
        ]
    )
    mapping = replace(MAPPING, parent_key="OrderNo")
    preview = batches.preview_import(database, blueprint_id, csv, mapping)
    batches.commit_import(database, blueprint_id, csv, mapping, preview["preview_fingerprint"])

    # Record the same sibling case a second time under a different object type.
    with database.write() as connection:
        connection.execute(
            """INSERT INTO case_events(id,blueprint_id,import_id,case_key,event_identity,
                                       activity,recorded_at,lifecycle,role,row_locator,ordering,
                                       parent_key,object_type)
               SELECT 'evt_alt', blueprint_id, import_id, case_key, 'alt-identity',
                      activity, recorded_at, lifecycle, role, row_locator, ordering,
                      parent_key, 'offer'
               FROM case_events WHERE case_key='536366' LIMIT 1"""
        )

    trace = store.trace_for_case(database, blueprint_id, "536365")
    keys = [sibling["case_key"] for sibling in trace["siblings"]]
    assert keys.count("536366") == 1
    sibling = next(item for item in trace["siblings"] if item["case_key"] == "536366")
    assert "offer" in sibling["object_types"]


def test_a_row_names_its_actor_and_an_empty_cell_stays_empty(tmp_path):
    """Handbook 4 names "role" in the event record, and section 5 forbids what the
    BPI exercise calls assigning "a named human owner from an empty actor field".
    The role is read from the mapped column; an empty cell stays None."""
    database, blueprint_id = make_db(tmp_path)
    csv = "\n".join(
        [
            "InvoiceNo,StockCode,Quantity,InvoiceDate,UnitPrice,Clerk",
            "536365,A,6,2010-12-01 08:26,2.55,AC",
            "536365,B,6,2010-12-01 08:27,3.39,",
        ]
    )
    mapping = replace(MAPPING, role="Clerk")
    preview = batches.preview_import(database, blueprint_id, csv, mapping)
    batches.commit_import(database, blueprint_id, csv, mapping, preview["preview_fingerprint"])
    trace = store.trace_for_case(database, blueprint_id, "536365")
    roles = [event["role"] for event in trace["events"]]
    # One named clerk, one empty cell that did NOT become a person.
    assert "AC" in roles
    assert None in roles
    assert all(role in {"AC", None} for role in roles)


def test_a_role_column_the_file_lacks_is_refused(tmp_path):
    database, blueprint_id = make_db(tmp_path)
    mapping = replace(MAPPING, role="NoSuchColumn")
    with pytest.raises(ApiProblem) as raised:
        batches.preview_import(database, blueprint_id, CSV, mapping)
    assert "role" in raised.value.message


def test_a_second_pass_at_the_same_activity_is_kept_and_marked_rework(tmp_path):
    """Handbook 5 step 6: "Annotate rework rather than deduplicating it away." A
    case that matches the same invoice twice is doing the work again, so the event
    is kept and marked; dropping it would hide the loop the trace exists to show."""
    database, blueprint_id = make_db(tmp_path)
    csv = "\n".join(
        [
            "InvoiceNo,StockCode,Quantity,InvoiceDate,UnitPrice",
            "536365,MATCH,6,2010-12-01 08:26,2.55",
            "536365,MATCH,6,2010-12-01 09:10,2.55",
            "536365,RELEASE,6,2010-12-01 09:20,2.55",
        ]
    )
    preview = batches.preview_import(database, blueprint_id, csv, MAPPING)
    batches.commit_import(database, blueprint_id, csv, MAPPING, preview["preview_fingerprint"])
    trace = store.trace_for_case(database, blueprint_id, "536365")
    activities = [event["activity"] for event in trace["events"]]
    # Nothing is dropped: three rows, three events.
    assert len(activities) == 3
    assert activities.count("MATCH") == 1
    assert activities.count("rework: MATCH") == 1
    assert "RELEASE" in activities


def test_a_single_pass_at_each_activity_is_not_marked_rework(tmp_path):
    """The annotation marks a real repetition, not every event."""
    database, blueprint_id = make_db(tmp_path)
    csv = "\n".join(
        [
            "InvoiceNo,StockCode,Quantity,InvoiceDate,UnitPrice",
            "536365,MATCH,6,2010-12-01 08:26,2.55",
            "536365,RELEASE,6,2010-12-01 09:20,2.55",
        ]
    )
    preview = batches.preview_import(database, blueprint_id, csv, MAPPING)
    batches.commit_import(database, blueprint_id, csv, MAPPING, preview["preview_fingerprint"])
    trace = store.trace_for_case(database, blueprint_id, "536365")
    assert all(not event["activity"].startswith("rework:") for event in trace["events"])
