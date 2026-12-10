"""W8f1: a gate's source is a structured `sourceId`, owned by the notebook that saves it.

Before, the link lived as text inside `measured`. The strict graph model now accepts the key and
the save refuses a source that belongs to another notebook (or to none).
"""

from __future__ import annotations

from pathlib import Path

from fastapi.testclient import TestClient

from axiom.config import Settings
from axiom.main import create_app
from tests.corpus_harness import GRAPH_BUILDERS


def make_client(root: Path) -> TestClient:
    return TestClient(create_app(Settings.for_test(root)))


def notebook(client: TestClient, title: str) -> dict:
    created = client.post(
        "/api/blueprints", json={"title": title, "mode": "business", "graph": GRAPH_BUILDERS["accounting"]()}
    ).json()
    source = client.post(
        f"/api/blueprints/{created['blueprint']['id']}/sources",
        json={"title": f"{title} note", "text": "The buyer agreed to the fee.", "share_scope": "shareable"},
    ).json()
    return {"branch_id": created["branch_id"], "blueprint_id": created["blueprint"]["id"], "source": source}


def with_gate(graph: dict, gate: dict) -> dict:
    graph = {**graph, "nodes": [dict(node) for node in graph["nodes"]]}
    target = next(node for node in graph["nodes"] if node["data"].get("family") == "process")
    target["data"] = {**target["data"], "gates": [gate]}
    return graph


def test_a_gate_keeps_a_structured_source_the_notebook_owns(tmp_path: Path) -> None:
    client = make_client(tmp_path)
    book = notebook(client, "Own")
    graph = client.get(f"/api/branches/{book['branch_id']}").json()["graph"]
    gate = {"id": "buyer_accepts_fee", "state": "pass", "sourceId": book["source"]["id"]}
    saved = client.put(f"/api/branches/{book['branch_id']}", json={"base_rev": 0, "graph": with_gate(graph, gate)})
    assert saved.status_code == 200, saved.text
    stored = client.get(f"/api/branches/{book['branch_id']}").json()["graph"]
    gates = [g for node in stored["nodes"] for g in node["data"].get("gates", [])]
    assert gates and gates[0]["sourceId"] == book["source"]["id"]


def test_a_gate_source_from_another_notebook_is_refused_at_save(tmp_path: Path) -> None:
    client = make_client(tmp_path)
    mine = notebook(client, "Mine")
    theirs = notebook(client, "Theirs")
    graph = client.get(f"/api/branches/{mine['branch_id']}").json()["graph"]
    foreign = {"id": "buyer_accepts_fee", "state": "pass", "sourceId": theirs["source"]["id"]}
    refused = client.put(f"/api/branches/{mine['branch_id']}", json={"base_rev": 0, "graph": with_gate(graph, foreign)})
    assert refused.status_code == 422 and refused.json()["code"] == "invalid_gate_source"
    ghost = {"id": "buyer_accepts_fee", "state": "pass", "sourceId": "src_nobody"}
    assert client.put(
        f"/api/branches/{mine['branch_id']}", json={"base_rev": 0, "graph": with_gate(graph, ghost)}
    ).status_code == 422
    # Nothing was written.
    assert client.get(f"/api/branches/{mine['branch_id']}").json()["rev"] == 0


def test_the_strict_model_still_refuses_unknown_gate_keys_and_reads_legacy_measured_text(tmp_path: Path) -> None:
    client = make_client(tmp_path)
    book = notebook(client, "Legacy")
    graph = client.get(f"/api/branches/{book['branch_id']}").json()["graph"]
    legacy = {"id": "buyer_accepts_fee", "state": "pass", "measured": f"source {book['source']['id']} · Legacy note"}
    assert client.put(
        f"/api/branches/{book['branch_id']}", json={"base_rev": 0, "graph": with_gate(graph, legacy)}
    ).status_code == 200
    junk = {"id": "buyer_accepts_fee", "state": "pass", "source_id": "x"}
    assert client.put(
        f"/api/branches/{book['branch_id']}", json={"base_rev": 1, "graph": with_gate(graph, junk)}
    ).status_code == 422


def test_a_new_notebook_cannot_start_with_a_gate_that_cites_a_source(tmp_path: Path) -> None:
    client = make_client(tmp_path)
    graph = with_gate(GRAPH_BUILDERS["accounting"](), {"id": "g", "state": "pass", "sourceId": "src_x"})
    response = client.post("/api/blueprints", json={"title": "New", "mode": "business", "graph": graph})
    assert response.status_code == 422 and response.json()["code"] == "invalid_gate_source"
