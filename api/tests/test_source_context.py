"""DATA-3: a source states its context, and order evidence stays observational."""

from __future__ import annotations

from pathlib import Path

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from axiom import store
from axiom.errors import ApiProblem
from axiom.db import Database
from axiom.graph import GraphIn
from axiom.imports import batches
from axiom.imports.mapping import Mapping
from axiom.routes import router

TEXT = "\n".join(
    [
        "case,activity,time,parent",
        "A1,start,2026-01-01T00:00:00Z,ORD-1",
        "A1,complete,2026-01-01T00:10:00Z,ORD-1",
        "A2,start,2026-01-01T00:20:00Z,ORD-2",
        "A2,complete,2026-01-01T00:30:00Z,ORD-2",
        "A3,start,,ORD-3",
        "A3,complete,,ORD-3",
    ]
)

MAPPING = Mapping(
    case_key="case",
    currency="CAD",
    activity="activity",
    timestamp="time",
    parent_key="parent",
    time_format="%Y-%m-%dT%H:%M:%SZ",
)


def make_db(tmp_path: Path, title: str = "Context") -> tuple[Database, str]:
    database = Database(tmp_path / f"{title.replace(' ', '_')}.db")
    database.initialize()
    created = store.create_blueprint(
        database, title=title, mode="business", graph=GraphIn(nodes=[], edges=[])
    )
    return database, created["blueprint"]["id"]


def test_a_source_states_why_where_and_when(tmp_path):
    database, blueprint_id = make_db(tmp_path)
    source = store.add_source(
        database,
        blueprint_id,
        title="October purchase-order extract",
        text="Synthetic rows for the sequence check.",
        purpose="Understand the release queue before proposing a change",
        region="Ontario",
        applicable_period="2026-10",
        owner_role="AP lead",
        refresh_policy="Manual refresh from a monthly export; re-map if the header changes",
    )
    assert source["purpose"].startswith("Understand")
    assert source["region"] == "Ontario"
    assert source["applicable_period"] == "2026-10"
    assert source["owner_role"] == "AP lead"
    assert source["refresh_policy"].startswith("Manual")
    fetched = store.get_source(database, source["id"])
    assert fetched["applicable_period"] == "2026-10"


def test_a_source_without_context_says_not_stated(tmp_path):
    database, blueprint_id = make_db(tmp_path)
    source = store.add_source(database, blueprint_id, title="Undated note", text="No context.")
    assert source["purpose"] is None
    assert source["region"] is None


def test_sequence_edges_come_only_from_known_order_and_name_their_coverage(tmp_path):
    database, blueprint_id = make_db(tmp_path)
    preview = batches.preview_import(database, blueprint_id, TEXT, MAPPING)
    batches.commit_import(database, blueprint_id, TEXT, MAPPING, preview["preview_fingerprint"])
    evidence = store.sequence_evidence(database, blueprint_id)
    assert evidence["cases"] == 3
    assert evidence["known_order_cases"] == 2
    assert evidence["missing_order_cases"] == 1
    assert evidence["missing_order_case_keys"] == ["A3"]
    assert len(evidence["edges"]) == 1
    edge = evidence["edges"][0]
    assert (edge["from"], edge["to"], edge["count"]) == ("start", "complete", 2)
    assert edge["cases"] == ["A1", "A2"]
    # The statement is a relationship in the sample, not a causal claim.
    assert "Preceded in this sample" in evidence["statement"]
    assert "not a causal claim" in evidence["statement"]


def test_one_event_can_name_several_objects_without_duplicating_it(tmp_path):
    database, blueprint_id = make_db(tmp_path)
    preview = batches.preview_import(database, blueprint_id, TEXT, MAPPING)
    batches.commit_import(database, blueprint_id, TEXT, MAPPING, preview["preview_fingerprint"])
    trace = store.trace_for_case(database, blueprint_id, "A1")
    first = trace["events"][0]
    link_types = {(link["object_type"], link["object_key"]) for link in first["objects"]}
    assert ("case", "A1") in link_types
    assert ("parent", "ORD-1") in link_types

    # A shipment handling event can cover a second order without a second event
    # (and so without charging the handling cost twice).
    store.link_event_object(
        database,
        blueprint_id,
        first["id"],
        object_type="order",
        object_key="ORD-2",
        relationship="involves",
    )
    again = store.trace_for_case(database, blueprint_id, "A1")
    assert len(again["events"]) == len(trace["events"])
    refreshed = next(event for event in again["events"] if event["id"] == first["id"])
    keys = {(link["object_type"], link["object_key"]) for link in refreshed["objects"]}
    assert ("order", "ORD-2") in keys
    assert ("parent", "ORD-1") in keys
    assert len(refreshed["objects"]) == 3


def test_an_event_object_link_cannot_cross_notebooks(tmp_path):
    """Handbook 5: every dependency edge enforces notebook ownership."""
    database, blueprint_id = make_db(tmp_path)
    preview = batches.preview_import(database, blueprint_id, TEXT, MAPPING)
    batches.commit_import(database, blueprint_id, TEXT, MAPPING, preview["preview_fingerprint"])
    event_id = store.trace_for_case(database, blueprint_id, "A1")["events"][0]["id"]
    other = store.create_blueprint(
        database, title="Another notebook", mode="business", graph=GraphIn()
    )["blueprint"]["id"]

    with pytest.raises(ApiProblem) as raised:
        store.link_event_object(
            database,
            other,
            event_id,
            object_type="order",
            object_key="ORD-X",
            relationship="involves",
        )

    assert raised.value.status == 404
    with database.connection() as connection:
        count = connection.execute(
            "SELECT COUNT(*) FROM event_objects WHERE event_id=? AND object_key=?",
            (event_id, "ORD-X"),
        ).fetchone()[0]
    assert count == 0


def test_the_event_object_route_refuses_a_foreign_notebook(tmp_path):
    """The scoped route is the entry point clients use; it must enforce ownership."""
    database, blueprint_id = make_db(tmp_path)
    preview = batches.preview_import(database, blueprint_id, TEXT, MAPPING)
    batches.commit_import(database, blueprint_id, TEXT, MAPPING, preview["preview_fingerprint"])
    event_id = store.trace_for_case(database, blueprint_id, "A1")["events"][0]["id"]
    other = store.create_blueprint(
        database, title="Another notebook", mode="business", graph=GraphIn()
    )["blueprint"]["id"]

    app = FastAPI()
    app.state.database = database
    app.include_router(router)
    client = TestClient(app)
    # The minimal app has no problem handler; TestClient surfaces the ApiProblem,
    # which is the same 404 the production handler returns.
    with pytest.raises(ApiProblem) as raised:
        client.post(
            f"/api/blueprints/{other}/case-events/{event_id}/objects",
            json={"object_type": "order", "object_key": "ORD-X"},
        )
    assert raised.value.status == 404
    with database.connection() as connection:
        count = connection.execute(
            "SELECT COUNT(*) FROM event_objects WHERE event_id=? AND object_key=?",
            (event_id, "ORD-X"),
        ).fetchone()[0]
    assert count == 0


def test_sequence_evidence_is_scoped_to_one_import(tmp_path):
    """DATA-3: a second import must not order one snapshot against another."""
    database, blueprint_id = make_db(tmp_path, "Imports")
    first_text = "\n".join(
        [
            "case,activity,time,parent",
            "A1,start,2026-01-01T00:00:00Z,ORD-1",
            "A1,complete,2026-01-01T00:10:00Z,ORD-1",
            "B1,observe,2026-01-01T00:20:00Z,ORD-2",
        ]
    )
    second_text = "\n".join(
        [
            "case,activity,time,parent",
            "A1,complete,2026-01-02T01:00:00Z,ORD-1",
            "A1,start,2026-01-02T01:10:00Z,ORD-1",
        ]
    )
    first_preview = batches.preview_import(database, blueprint_id, first_text, MAPPING)
    first = batches.commit_import(
        database, blueprint_id, first_text, MAPPING, first_preview["preview_fingerprint"]
    )
    second_preview = batches.preview_import(database, blueprint_id, second_text, MAPPING)
    second = batches.commit_import(
        database, blueprint_id, second_text, MAPPING, second_preview["preview_fingerprint"]
    )

    latest = store.sequence_evidence(database, blueprint_id)
    assert latest["import_id"] == second["id"]
    # Only the second import's order: complete then start, once.
    assert [(edge["from"], edge["to"], edge["count"]) for edge in latest["edges"]] == [
        ("complete", "start", 1)
    ]
    # A one-event case is named, not counted as a known-order case.
    assert latest["single_event_cases"] == 0
    first_scope = store.sequence_evidence(database, blueprint_id, first["id"])
    assert first_scope["import_id"] == first["id"]
    assert [(edge["from"], edge["to"], edge["count"]) for edge in first_scope["edges"]] == [
        ("start", "complete", 1)
    ]
    assert first_scope["single_event_cases"] == 1
    assert first_scope["single_event_case_keys"] == ["B1"]
    assert first_scope["known_order_cases"] == 1
    assert first_scope["cases"] == 2
