"""Five-action boundary: strict previews, exact citations, budget, no writes."""

from __future__ import annotations

import json
from dataclasses import replace
from pathlib import Path

from fastapi.testclient import TestClient

from axiom import fixtures, store
from axiom.config import Settings
from axiom.main import create_app


def graph() -> dict:
    return {
        "schema_version": 1,
        "nodes": [
            {
                "id": "demand",
                "type": "card",
                "position": {"x": 0, "y": 0},
                "data": {
                    "family": "demand",
                    "title": "Bookkeeping packets",
                    "requestedUnits": 4,
                    "unitPriceCents": None,
                    "actor": "Client",
                },
            },
            {
                "id": "review",
                "type": "card",
                "position": {"x": 0, "y": 0},
                "data": {
                    "family": "process",
                    "title": "Reviewer sign-off",
                    "resourceId": "reviewer",
                    "batchSize": 1,
                    "activeSeconds": 1080,
                    "setupSeconds": 0,
                    "rateCentsPerHour": 4500,
                    "unitCents": 0,
                    "gates": [{"id": "authorized_reviewer", "state": "pass"}],
                },
            },
            {
                "id": "pool",
                "type": "card",
                "position": {"x": 0, "y": 0},
                "data": {
                    "family": "constraint",
                    "title": "Reviewer minutes",
                    "resourceId": "reviewer",
                    "availableSeconds": 7200,
                },
            },
            {
                "id": "score",
                "type": "card",
                "position": {"x": 0, "y": 0},
                "data": {"family": "economics", "title": "Cases released", "currency": "CAD"},
            },
            {
                "id": "evidence",
                "type": "card",
                "position": {"x": 0, "y": 0},
                "data": {
                    "family": "evidence",
                    "title": "First-pass completeness",
                    "quote": "Two of four packets were complete.",
                    "review": "assumed",
                },
            },
            {
                "id": "challenge",
                "type": "card",
                "position": {"x": 0, "y": 0},
                "data": {"family": "action", "title": "Challenge", "detail": "Which step blocks?"},
            },
        ],
        "edges": [
            {
                "id": "f1",
                "source": "demand",
                "target": "review",
                "sourceHandle": "volume_out",
                "targetHandle": "volume_in",
                "relation": "flows_to",
            },
            {
                "id": "f2",
                "source": "review",
                "target": "score",
                "sourceHandle": "volume_out",
                "targetHandle": "volume_in",
                "relation": "flows_to",
            },
            {
                "id": "p1",
                "source": "pool",
                "target": "review",
                "sourceHandle": "resource_out",
                "targetHandle": "resource_in",
                "relation": "uses_resource",
            },
            {
                "id": "e1",
                "source": "evidence",
                "target": "review",
                "sourceHandle": "evidence_out",
                "targetHandle": "evidence_in",
                "relation": "attaches_evidence",
            },
            {
                "id": "a1",
                "source": "challenge",
                "target": "review",
                "sourceHandle": "action_out",
                "targetHandle": "action_in",
                "relation": "targets",
            },
        ],
    }


class BadProvider:
    name = "bad"

    def generate(self, action, packet, response_schema=None, settings=None):
        return "not json at all"


class RaisingProvider:
    name = "raising"

    def generate(self, action, packet, response_schema=None, settings=None):
        raise TimeoutError("provider deadline exceeded")


class CaptureProvider:
    name = "capture"

    def __init__(self):
        self.packets = []
        self.schemas = []

    def generate(self, action, packet, response_schema=None, settings=None):
        self.packets.append(packet)
        self.schemas.append(response_schema)
        return json.dumps(fixtures.payload(action, packet))


class FabricatedProvider:
    name = "fabricated"

    def __init__(self, source_id: str):
        self.source_id = source_id

    def generate(self, action, packet, response_schema=None, settings=None):
        return json.dumps(
            {
                "payer": "Client",
                "trigger": "Packet",
                "outcome": "Accepted packet",
                "steps": [
                    {"key": "a", "title": "Step", "actor": "Clerk", "tag": "Rule Check"}
                ],
                "open_question": "Which file is late?",
                "citations": [
                    {"source_id": self.source_id, "quote": "This sentence is not in the span."}
                ],
            }
        )


def setup(tmp_path: Path, settings=None, provider=None):
    settings = settings or Settings.for_test(tmp_path)
    client = TestClient(create_app(settings, provider=provider))
    response = client.post(
        "/api/blueprints",
        json={"title": "Accounting", "mode": "business", "graph": graph()},
    )
    assert response.status_code == 201, response.text
    return client, response.json()


def body(created: dict, topic: str, revision: int = 0, spans=None) -> dict:
    return {
        "request_id": f"req-{topic}-{revision}",
        "blueprint_id": created["blueprint"]["id"],
        "branch_id": created["branch_id"],
        "base_rev": revision,
        "source_spans": spans or [],
        "args": {"topic": topic, "mode": "business"},
    }


def test_deconstruct_is_a_preview_and_writes_nothing(tmp_path: Path) -> None:
    client, created = setup(tmp_path)
    response = client.post("/api/deconstruct", json=body(created, "Accounting packet"))
    assert response.status_code == 200, response.text
    result = response.json()
    assert result["origin"] == "fixture"
    assert result["payload"]["payer"] == "Client"
    branch = client.get(f"/api/branches/{created['branch_id']}").json()
    assert branch["rev"] == 0
    assert [node["id"] for node in branch["graph"]["nodes"]] == [
        "demand",
        "review",
        "pool",
        "score",
        "evidence",
        "challenge",
    ]
    assert [edge["id"] for edge in branch["graph"]["edges"]] == ["f1", "f2", "p1", "e1", "a1"]


def test_two_dissimilar_topics_produce_different_artifacts(tmp_path: Path) -> None:
    client, created = setup(tmp_path)
    accounting = client.post("/api/deconstruct", json=body(created, "accounting intake")).json()
    dispatch = client.post(
        "/api/deconstruct",
        json={**body(created, "service dispatch"), "request_id": "req-dispatch"},
    ).json()
    accounting_titles = [step["title"] for step in accounting["payload"]["steps"]]
    dispatch_titles = [step["title"] for step in dispatch["payload"]["steps"]]
    assert accounting_titles != dispatch_titles
    assert dispatch["payload"]["payer"] == "Homeowner"


def test_stale_revision_is_refused_before_dispatch(tmp_path: Path) -> None:
    client, created = setup(tmp_path)
    response = client.post("/api/deconstruct", json=body(created, "Accounting", revision=3))
    assert response.status_code == 409
    assert response.json()["code"] == "revision_conflict"


def test_budget_refuses_before_any_provider_call(tmp_path: Path) -> None:
    settings = replace(Settings.for_test(tmp_path), daily_budget_microusd=500)
    client, created = setup(tmp_path, settings=settings)
    response = client.post("/api/deconstruct", json=body(created, "Accounting"))
    assert response.status_code == 402
    assert response.json()["code"] == "budget_exceeded"
    with client.app.state.database.connection() as connection:  # type: ignore[attr-defined]
        assert connection.execute("SELECT COUNT(*) FROM ai_runs").fetchone()[0] == 0


def test_malformed_output_falls_back_without_a_graph_write(tmp_path: Path) -> None:
    client, created = setup(tmp_path, provider=BadProvider())
    response = client.post("/api/deconstruct", json=body(created, "Accounting"))
    assert response.status_code == 200
    result = response.json()
    assert result["origin"] == "template"
    assert result["warnings"]
    branch = client.get(f"/api/branches/{created['branch_id']}").json()
    assert branch["rev"] == 0


def test_provider_timeout_falls_back_without_a_graph_write(tmp_path: Path) -> None:
    client, created = setup(tmp_path, provider=RaisingProvider())
    response = client.post("/api/deconstruct", json=body(created, "Accounting"))
    assert response.status_code == 200
    assert response.json()["origin"] == "template"
    assert response.json()["warnings"]
    assert client.get(f"/api/branches/{created['branch_id']}").json()["rev"] == 0
    with client.app.state.database.connection() as connection:  # type: ignore[attr-defined]
        row = connection.execute(
            "SELECT status, charged_microusd, reserved_microusd FROM ai_runs"
        ).fetchone()
    assert row[0] == "uncertain"
    assert row[1] is None
    assert row[2] > 0


def test_malformed_output_settles_the_reservation_for_a_live_provider(tmp_path: Path) -> None:
    client, created = setup(tmp_path, provider=BadProvider())
    response = client.post("/api/deconstruct", json=body(created, "Accounting"))
    assert response.status_code == 200
    with client.app.state.database.connection() as connection:  # type: ignore[attr-defined]
        row = connection.execute(
            "SELECT status, charged_microusd FROM ai_runs"
        ).fetchone()
    assert row[0] == "settled"
    assert row[1] > 0


def test_the_provider_receives_the_action_response_schema(tmp_path: Path) -> None:
    provider = CaptureProvider()
    client, created = setup(tmp_path, provider=provider)
    assert client.post("/api/deconstruct", json=body(created, "Accounting")).status_code == 200
    assert provider.schemas[0] is not None
    assert provider.schemas[0]["type"] == "OBJECT"
    assert "steps" in provider.schemas[0]["properties"]


def test_the_packet_is_the_target_and_six_neighbours() -> None:
    from axiom.actions import _neighbourhood

    nodes = [{"id": f"n{index}", "data": {}} for index in range(20)]
    edges = [{"source": "n0", "target": f"n{index}"} for index in range(1, 15)]
    packet = _neighbourhood(nodes, edges, "n0")
    assert len(packet) == 7
    assert packet[0]["id"] == "n0"
    assert len(_neighbourhood(nodes, edges, None)) == 20


def test_more_than_three_excerpts_is_a_validation_error(tmp_path: Path) -> None:
    client, created = setup(tmp_path)
    spans = [
        {"source_id": f"src-{index}", "start": 0, "end": 10} for index in range(4)
    ]
    response = client.post(
        "/api/deconstruct", json={**body(created, "Accounting"), "source_spans": spans}
    )
    assert response.status_code == 422


def test_excerpt_text_is_capped_at_twelve_thousand_characters(tmp_path: Path) -> None:
    provider = CaptureProvider()
    client, created = setup(tmp_path, provider=provider)
    text = "A sentence about a packet. " * 1_000
    source = client.post(
        f"/api/blueprints/{created['blueprint']['id']}/sources",
        json={"title": "Long note", "text": text, "share_scope": "shareable"},
    ).json()
    response = client.post(
        "/api/deconstruct",
        json={
            **body(created, "Accounting"),
            "source_spans": [{"source_id": source["id"], "start": 0, "end": len(text)}],
        },
    )
    assert response.status_code == 200, response.text
    assert len(provider.packets[0]["spans"][0]["quote"]) == 12_000


def test_challenge_target_must_be_a_process_card(tmp_path: Path) -> None:
    client, created = setup(tmp_path)
    invalid = {
        "request_id": "req-challenge-evidence",
        "blueprint_id": created["blueprint"]["id"],
        "branch_id": created["branch_id"],
        "base_rev": 0,
        "target_id": "evidence",
        "args": {},
    }
    response = client.post("/api/challenge", json=invalid)
    assert response.status_code == 422
    assert response.json()["code"] == "invalid_target"

    valid = {**invalid, "request_id": "req-challenge-review", "target_id": "review"}
    response = client.post("/api/challenge", json=valid)
    assert response.status_code == 200, response.text
    assert response.json()["payload"]["target_id"] == "review"


def test_drill_returns_a_family_from_the_offered_catalog(tmp_path: Path) -> None:
    client, created = setup(tmp_path)
    response = client.post(
        "/api/drill",
        json={
            "request_id": "req-drill",
            "blueprint_id": created["blueprint"]["id"],
            "branch_id": created["branch_id"],
            "base_rev": 0,
            "args": {"phase": "transfer", "families": ["accountable_handoff"]},
        },
    )
    assert response.status_code == 200, response.text
    payload = response.json()["payload"]
    assert payload["family"] == "accountable_handoff"
    assert payload["phase"] == "transfer"
    assert "approver" in payload["lead_in"].lower()


def test_a_citation_outside_the_selected_span_falls_back(tmp_path: Path) -> None:
    seed_client, created = setup(tmp_path)
    source = seed_client.post(
        f"/api/blueprints/{created['blueprint']['id']}/sources",
        json={
            "title": "Packet note",
            "text": "Two of four packets were complete on first pass.",
            "share_scope": "shareable",
        },
    ).json()
    client = TestClient(
        create_app(Settings.for_test(tmp_path), provider=FabricatedProvider(source["id"]))
    )
    spans = [{"source_id": source["id"], "start": 0, "end": 44}]
    response = client.post(
        "/api/deconstruct",
        json={**body(created, "Accounting"), "source_spans": spans},
    )
    assert response.status_code == 200
    result = response.json()
    assert result["origin"] == "template"
    assert any("contract" in warning for warning in result["warnings"])


def test_a_fixture_citation_is_an_exact_span(tmp_path: Path) -> None:
    client, created = setup(tmp_path)
    text = "Two of four packets were complete on first pass."
    source = client.post(
        f"/api/blueprints/{created['blueprint']['id']}/sources",
        json={
            "title": "Packet note",
            "text": text,
            "share_scope": "shareable",
        },
    ).json()
    response = client.post(
        "/api/deconstruct",
        json={
            **body(created, "Accounting"),
            "source_spans": [{"source_id": source["id"], "start": 0, "end": len(text)}],
        },
    )
    assert response.status_code == 200
    result = response.json()
    assert result["origin"] == "fixture"
    assert result["payload"]["citations"] == [{"source_id": source["id"], "quote": text}]


def test_battle_card_selects_existing_ids_only(tmp_path: Path) -> None:
    client, created = setup(tmp_path)
    response = client.post(
        "/api/battle-card",
        json={
            "request_id": "req-card",
            "blueprint_id": created["blueprint"]["id"],
            "branch_id": created["branch_id"],
            "base_rev": 0,
            "args": {"format": "interview"},
        },
    )
    assert response.status_code == 200, response.text
    payload = response.json()["payload"]
    assert payload["claim_ids"] == ["evidence"]
    assert payload["question_ids"] == ["challenge"]


def test_rewire_returns_a_typed_insert_step(tmp_path: Path) -> None:
    client, created = setup(tmp_path)
    response = client.post(
        "/api/rewire",
        json={
            "request_id": "req-rewire",
            "blueprint_id": created["blueprint"]["id"],
            "branch_id": created["branch_id"],
            "base_rev": 0,
            "args": {"desired_outcome": "catch missing fields"},
        },
    )
    assert response.status_code == 200, response.text
    payload = response.json()["payload"]
    assert payload["edits"][0]["op"] == "insert_step"
    assert payload["edits"][0]["target_id"] in {"review", "demand", "pool", "score"}
    assert payload["edits"][0]["seconds"] == 60
    branch = client.get(f"/api/branches/{created['branch_id']}").json()
    assert branch["rev"] == 0


def test_a_private_source_cannot_be_sent_to_the_provider(tmp_path: Path) -> None:
    client, created = setup(tmp_path)
    text = "Two of four packets were complete on first pass."
    source = client.post(
        f"/api/blueprints/{created['blueprint']['id']}/sources",
        json={"title": "Private note", "text": text},
    ).json()
    response = client.post(
        "/api/deconstruct",
        json={
            **body(created, "Accounting"),
            "source_spans": [{"source_id": source["id"], "start": 0, "end": len(text)}],
        },
    )
    assert response.status_code == 422
    assert response.json()["code"] == "private_source"
    with client.app.state.database.connection() as connection:  # type: ignore[attr-defined]
        assert connection.execute("SELECT COUNT(*) FROM ai_runs").fetchone()[0] == 0


def test_provider_packet_strips_local_evidence_prose(tmp_path: Path) -> None:
    provider = CaptureProvider()
    client, created = setup(tmp_path, provider=provider)
    response = client.post("/api/deconstruct", json=body(created, "Accounting"))
    assert response.status_code == 200, response.text
    assert provider.packets
    for node in provider.packets[0]["nodes"]:
        assert "quote" not in node["data"]
        assert "sourceTitle" not in node["data"]
        assert "detail" not in node["data"]
    assert response.json()["branch_id"] == created["branch_id"]


def test_a_private_observation_is_excluded_not_blocking(tmp_path: Path) -> None:
    provider = CaptureProvider()
    client, created = setup(tmp_path, provider=provider)
    log = client.post(
        f"/api/branches/{created['branch_id']}/logs",
        json={
            "base_rev": 0,
            "node_id": "review",
            "observed_at": "2026-12-01",
            "source_type": "operator_report",
            "sample_scope": "one rescue",
            "observation": "A private timing note.",
            "verdict": "unresolved",
        },
    )
    assert log.status_code == 201, log.text
    response = client.post("/api/deconstruct", json=body(created, "Accounting"))
    assert response.status_code == 200, response.text
    assert response.json()["origin"] == "live"
    assert "A private timing note." not in json.dumps(provider.packets)
    with client.app.state.database.connection() as connection:  # type: ignore[attr-defined]
        row = connection.execute(
            "SELECT status, charged_microusd FROM ai_runs WHERE request_id=?",
            ("req-Accounting-0",),
        ).fetchone()
    assert row[0] in {"settled", "reserved"}

    shared = client.patch(
        f"/api/logs/{log.json()['id']}/share", json={"share_scope": "shareable"}
    )
    assert shared.status_code == 200, shared.text
    retried = client.post(
        "/api/deconstruct",
        json={**body(created, "Accounting"), "request_id": "req-after-share"},
    )
    assert retried.status_code == 200, retried.text


def test_fixture_payloads_are_versioned() -> None:
    from axiom import fixtures

    assert fixtures.FIXTURE_VERSION.startswith("v1-")


class BadRiskProvider:
    name = "bad-risk"

    def generate(self, action, packet, response_schema=None, settings=None):
        if action == "battle-card":
            return json.dumps(
                {
                    "format": "interview",
                    "claim_ids": ["evidence"],
                    "risk_ids": ["not-a-node"],
                    "question_ids": ["challenge"],
                    "experiment_id": None,
                }
            )
        return json.dumps(fixtures.payload(action, packet))


def test_battle_card_rejects_an_unresolved_risk_id(tmp_path: Path) -> None:
    client, created = setup(tmp_path, provider=BadRiskProvider())
    response = client.post(
        "/api/battle-card",
        json={
            "request_id": "req-card-bad-risk",
            "blueprint_id": created["blueprint"]["id"],
            "branch_id": created["branch_id"],
            "base_rev": 0,
            "args": {"format": "interview"},
        },
    )
    assert response.status_code == 200, response.text
    assert response.json()["origin"] == "template"


def test_duplicate_request_id_replays_the_same_preview(tmp_path: Path) -> None:
    client, created = setup(tmp_path)
    payload = body(created, "Accounting")
    assert client.post("/api/deconstruct", json=payload).status_code == 200
    duplicate = client.post("/api/deconstruct", json=payload)
    assert duplicate.status_code == 200
    assert duplicate.json()["request_id"] == payload["request_id"]
    with client.app.state.database.connection() as connection:  # type: ignore[attr-defined]
        assert connection.execute("SELECT COUNT(*) FROM ai_runs").fetchone()[0] == 1
    conflict = client.post(
        "/api/deconstruct",
        json={**payload, "args": {"topic": "service dispatch", "mode": "business"}},
    )
    assert conflict.status_code == 409
    assert conflict.json()["code"] == "request_conflict"
