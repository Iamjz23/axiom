"""Handbook 4 line 294: one port rule in validation, projection and save/load.

An edge that omits its handles used to be accepted and stored with nulls; the
browser projections require the literal port names, so the graph could be saved
but never computed. The API now normalises the declared default on write.
"""

from __future__ import annotations

from fastapi.testclient import TestClient

from axiom.config import Settings
from axiom.main import create_app

GRAPH = {
    "schema_version": 1,
    "nodes": [
        {"id": "demand", "type": "card", "position": {"x": 0, "y": 0},
         "data": {"family": "demand", "title": "Orders", "requestedUnits": 6}},
        {"id": "step", "type": "card", "position": {"x": 300, "y": 0},
         "data": {"family": "process", "title": "Make", "activeSeconds": 600}},
        {"id": "score", "type": "card", "position": {"x": 600, "y": 0},
         "data": {"family": "economics", "title": "Result", "currency": "CAD"}},
    ],
    # The handles are deliberately absent: the pre-fix server stored null here.
    "edges": [
        {"id": "e1", "source": "demand", "target": "step", "relation": "flows_to"},
        {"id": "e2", "source": "step", "target": "score", "relation": "flows_to"},
    ],
}


def test_omitted_handles_are_stored_as_the_declared_ports(tmp_path):
    client = TestClient(create_app(Settings.for_test(tmp_path)))
    created = client.post("/api/blueprints", json={"title": "Ports", "mode": "business", "graph": GRAPH})
    assert created.status_code == 201, created.text
    branch = client.get("/api/branches/" + created.json()["branch_id"]).json()
    assert [(edge["sourceHandle"], edge["targetHandle"]) for edge in branch["graph"]["edges"]] == [
        ("volume_out", "volume_in"),
        ("volume_out", "volume_in"),
    ]


def test_a_split_wire_without_an_arm_is_still_refused(tmp_path):
    client = TestClient(create_app(Settings.for_test(tmp_path)))
    graph = {
        "schema_version": 2,
        "nodes": [
            {"id": "demand", "type": "card", "position": {"x": 0, "y": 0},
             "data": {"family": "demand", "title": "Orders", "requestedUnits": 6}},
            {"id": "split", "type": "card", "position": {"x": 300, "y": 0},
             "data": {"family": "decision", "title": "Route", "attribute": "kind",
                      "standardWhen": "a", "missing": "hold", "holdGate": "g",
                      "holdPlacement": "before_exception", "standardCases": 5, "exceptionCases": 1}},
            {"id": "score", "type": "card", "position": {"x": 600, "y": 0},
             "data": {"family": "economics", "title": "Result", "currency": "CAD"}},
        ],
        "edges": [
            {"id": "e1", "source": "demand", "target": "split", "relation": "flows_to"},
            {"id": "e2", "source": "split", "target": "score", "relation": "flows_to"},
        ],
    }
    response = client.post("/api/blueprints", json={"title": "Bad arm", "mode": "business", "graph": graph})
    assert response.status_code == 422, response.text
    assert "standard_out or exception_out" in response.text
