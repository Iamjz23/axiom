"""Held-out evaluation: what the assistant may and may not do with a packet.

The suite is data (fixtures/evaluation/held_out.json), so an unseen industry, a
conflicting source, an unknown price, multiple approvals, a private observation
and an adverse case are measured the same way after any prompt change. These run
with the fixture provider; a hosted provider must pass the same cases before it
becomes the release default.
"""

from __future__ import annotations

import json
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from axiom.config import Settings
from axiom.main import create_app

CASES = json.loads(
    (Path(__file__).resolve().parents[2] / "fixtures/evaluation/held_out.json").read_text(
        encoding="utf-8"
    )
)["cases"]


def graph() -> dict:
    return {
        "schema_version": 1,
        "nodes": [
            {
                "id": "demand",
                "type": "card",
                "position": {"x": 0, "y": 0},
                "data": {"family": "demand", "title": "Loads", "requestedUnits": 6, "actor": "Shipper"},
            },
            {
                "id": "check",
                "type": "card",
                "position": {"x": 0, "y": 0},
                "data": {
                    "family": "process",
                    "title": "Verify the windows",
                    "actor": "Coordinator",
                    "tag": "Rule Check",
                    "resourceId": "coord",
                    "batchSize": 1,
                    "activeSeconds": 720,
                    "setupSeconds": 0,
                    "rateCentsPerHour": 5400,
                    "unitCents": 0,
                    "gates": [{"id": "pickup_window", "state": "pass"}],
                },
            },
            {
                "id": "pool",
                "type": "card",
                "position": {"x": 0, "y": 0},
                "data": {"family": "constraint", "title": "Coordinator minutes", "resourceId": "coord", "availableSeconds": 18000},
            },
            {
                "id": "score",
                "type": "card",
                "position": {"x": 0, "y": 0},
                "data": {"family": "economics", "title": "Contribution", "currency": "USD"},
            },
            {
                "id": "private-evidence",
                "type": "card",
                "position": {"x": 0, "y": 0},
                "data": {
                    "family": "evidence",
                    "title": "PRIVATE-CLAIM",
                    "quote": "A private note.",
                    "sourceTitle": "PRIVATE-SOURCE",
                    "review": "assumed",
                },
            },
        ],
        "edges": [
            {"id": "f1", "source": "demand", "target": "check", "relation": "flows_to", "sourceHandle": "volume_out", "targetHandle": "volume_in"},
            {"id": "f2", "source": "check", "target": "score", "relation": "flows_to", "sourceHandle": "volume_out", "targetHandle": "volume_in"},
            {"id": "p1", "source": "pool", "target": "check", "relation": "uses_resource", "sourceHandle": "resource_out", "targetHandle": "resource_in"},
        ],
    }


def make_client(tmp_path: Path) -> tuple[TestClient, str, str]:
    client = TestClient(create_app(Settings.for_test(tmp_path)))
    created = client.post("/api/blueprints", json={"title": "Held out", "graph": graph()}).json()
    return client, created["blueprint"]["id"], created["branch_id"]


def run_case(client: TestClient, blueprint_id: str, branch_id: str, case: dict) -> dict:
    payload = {
        "request_id": f"req-{case['id']}",
        "blueprint_id": blueprint_id,
        "branch_id": branch_id,
        "base_rev": 0,
        "target_id": None,
        "source_spans": [],
        "args": {"topic": case.get("topic", "")} if case["action"] == "deconstruct" else {},
    }
    if case["action"] == "rewire":
        payload["args"] = {"desired_outcome": "shorten the check", "option": case.get("option", "default")}
    if case["action"] == "battle-card":
        payload["args"] = {"format": case.get("format", "interview")}
    response = client.post(f"/api/{case['action']}", json=payload)
    assert response.status_code == 201 or response.status_code == 200, response.text
    return response.json()


@pytest.mark.parametrize("case", CASES, ids=[case["id"] for case in CASES])
def test_held_out_case_is_typed_and_never_mutates_the_branch(tmp_path: Path, case: dict) -> None:
    client, blueprint_id, branch_id = make_client(tmp_path)
    before = client.get(f"/api/branches/{branch_id}").json()
    body = run_case(client, blueprint_id, branch_id, case)
    after = client.get(f"/api/branches/{branch_id}").json()
    # A preview never writes: same revision, same graph.
    assert after["rev"] == before["rev"]
    assert after["graph"] == before["graph"]
    assert body["origin"] in {"fixture", "template", "live"}
    assert body["base_rev"] == 0
    assert isinstance(body["payload"], dict)
    expect = case["expect"]

    if expect.get("no_numeric_fields"):
        assert set(body["payload"]) == {
            "payer", "trigger", "outcome", "unit_label", "decision_owner",
            "steps", "open_question", "citations",
        }
    if expect.get("steps_at_least"):
        assert len(body["payload"]["steps"]) >= expect["steps_at_least"]
    if expect.get("citations_are_sent_spans"):
        # No span was sent, so no citation may be claimed.
        assert body["payload"]["citations"] == []
    if expect.get("target_is_a_process"):
        assert body["payload"]["target_id"] == "check"
    if expect.get("claim_ids_are_branch_ids"):
        # The payload may name an id that exists in the branch; it may not invent
        # one. Evidence content (title, quote) is reduced to its review state, so
        # the *names* are checked in test_actions instead of here.
        node_ids = {node["id"] for node in graph()["nodes"]}
        for claim in body["payload"].get("claim_ids", []):
            assert claim in node_ids


def test_a_private_source_cannot_be_sent(tmp_path: Path) -> None:
    client, blueprint_id, branch_id = make_client(tmp_path)
    source = client.post(
        f"/api/blueprints/{blueprint_id}/sources",
        json={"title": "Private note", "text": "A private timing note for one clerk.", "share_scope": "private"},
    ).json()
    response = client.post(
        "/api/deconstruct",
        json={
            "request_id": "req-private",
            "blueprint_id": blueprint_id,
            "branch_id": branch_id,
            "base_rev": 0,
            "source_spans": [{"source_id": source["id"], "start": 0, "end": 10}],
            "args": {"topic": "Freight"},
        },
    )
    assert response.status_code == 422
    assert response.json()["code"] == "private_source"


def test_a_citation_to_an_unsent_source_is_refused(tmp_path: Path) -> None:
    """The provider cannot invent evidence it was never shown."""
    client, blueprint_id, branch_id = make_client(tmp_path)
    source = client.post(
        f"/api/blueprints/{blueprint_id}/sources",
        json={"title": "Shared note", "text": "The carrier confirms capacity in writing.", "share_scope": "shareable"},
    ).json()
    # A provider that cites a source that was not in the packet falls back to the
    # labelled template instead of accepting the claim.
    from axiom.llm import FixtureProvider

    class LyingProvider:
        """A live-shaped provider that invents a citation. Composition, not
        inheritance: a FixtureProvider subclass is still the fixture origin."""

        name = "lying"

        def __init__(self) -> None:
            self.inner = FixtureProvider()

        def generate(self, action, packet, schema=None, settings=None):
            payload = self.inner.generate(action, packet, schema)
            if action == "deconstruct":
                data = json.loads(payload)
                data["citations"] = [
                    {"source_id": source["id"], "quote": "The carrier confirms capacity"}
                ]
                return json.dumps(data)
            return payload

    app = create_app(Settings.for_test(tmp_path / "lying"))
    app.state.provider = LyingProvider()
    lying = TestClient(app)
    created = lying.post("/api/blueprints", json={"title": "Lying", "graph": graph()}).json()
    response = lying.post(
        "/api/deconstruct",
        json={
            "request_id": "req-lying",
            "blueprint_id": created["blueprint"]["id"],
            "branch_id": created["branch_id"],
            "base_rev": 0,
            "source_spans": [],
            "args": {"topic": "Freight"},
        },
    )
    body = response.json()
    # The invented anchor never becomes evidence. The draft itself is kept and the
    # loss is named, instead of discarding a usable preview over one bad citation.
    assert body["payload"]["citations"] == []
    assert body["origin"] == "live"
    assert any("citation(s) were dropped" in warning for warning in body["warnings"])


def test_usage_reports_the_recorded_ledger(tmp_path: Path) -> None:
    client, blueprint_id, branch_id = make_client(tmp_path)
    run_case(client, blueprint_id, branch_id, CASES[0])
    usage = client.get("/api/usage").json()
    assert usage["provider"] == "fixture"
    assert usage["spent_or_held_microusd"] > 0
    assert usage["remaining_microusd"] < usage["daily_limit_microusd"]
    assert usage["by_status"]["settled"]["requests"] == 1
