"""Five-action boundary: strict previews, exact citations, budget, no writes."""

from __future__ import annotations

import json
import threading
from dataclasses import replace
from pathlib import Path

import httpx

from fastapi.testclient import TestClient

from axiom import fixtures, store
from axiom.config import Settings
from axiom.llm import ProviderCallError, ProviderResponse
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
                    "quoteContext": "SECRET-CONTEXT: the internal note around the quote.",
                    "sourceTitle": "Private source title",
                    "sourceId": "src-private",
                    "subject": "SECRET-SUBJECT",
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


class PricedProvider(CaptureProvider):
    """A live-shaped provider that reports the gateway's own cost, as OpenCode does."""

    name = "priced"

    def __init__(self, list_cost: float = 0.01051957):
        super().__init__()
        self.usage = {
            "prompt_tokens": 615,
            "completion_tokens": 8738,
            "completion_tokens_details": {"reasoning_tokens": 8542},
            "opencode": {"list_cost": list_cost, "billing_source": "go"},
        }

    def generate(self, action, packet, response_schema=None, settings=None):
        # The usage belongs to the call, so it travels in the call's envelope.
        text = super().generate(action, packet, response_schema, settings)
        return ProviderResponse(text, self.usage)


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


def test_a_misquoted_citation_is_dropped_and_the_draft_is_kept(tmp_path: Path) -> None:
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
    # The fabricated anchor never reaches the branch; the draft itself survives.
    assert result["origin"] == "live"
    assert result["payload"]["citations"] == []
    assert any("citation(s) were dropped" in warning for warning in result["warnings"])


def test_a_fixture_citation_is_an_exact_span(tmp_path: Path) -> None:
    client, created = setup(tmp_path)
    prefix = "Audit note: "
    text = "Two of four packets were complete on first pass."
    source = client.post(
        f"/api/blueprints/{created['blueprint']['id']}/sources",
        json={
            "title": "Packet note",
            "text": prefix + text,
            "share_scope": "shareable",
        },
    ).json()
    response = client.post(
        "/api/deconstruct",
        json={
            **body(created, "Accounting"),
            "source_spans": [
                {"source_id": source["id"], "start": len(prefix), "end": len(prefix) + len(text)}
            ],
        },
    )
    assert response.status_code == 200
    result = response.json()
    assert result["origin"] == "fixture"
    citation = result["payload"]["citations"][0]
    assert citation["source_id"] == source["id"]
    assert citation["quote"] == text
    assert citation["target_key"] == "intake"
    assert citation["excerpt_id"] == "ex_1"
    assert citation["start"] == len(prefix)
    assert citation["end"] == len(prefix) + len(text)
    assert len(citation["sha256"]) == 64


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


def test_battle_card_can_use_a_projected_candidate_id(tmp_path: Path) -> None:
    graph_payload = graph()
    score = next(node for node in graph_payload["nodes"] if node["id"] == "score")
    score["data"]["candidates"] = [
        {"id": "cand-1", "mechanism": "Structured intake", "nextTest": "Time clean forms"},
    ]
    client = TestClient(create_app(Settings.for_test(tmp_path)))
    created = client.post(
        "/api/blueprints",
        json={"title": "Pilot", "mode": "business", "graph": graph_payload},
    ).json()
    response = client.post(
        "/api/battle-card",
        json={
            "request_id": "req-card-pilot",
            "blueprint_id": created["blueprint"]["id"],
            "branch_id": created["branch_id"],
            "base_rev": 0,
            "args": {"format": "pilot"},
        },
    )
    assert response.status_code == 200, response.text
    assert response.json()["payload"]["experiment_id"] == "cand-1"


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
        assert "quoteContext" not in node["data"]
        assert "sourceTitle" not in node["data"]
        assert "detail" not in node["data"]
        assert "failure" not in node["data"]
        if node["data"].get("family") == "evidence":
            assert "title" not in node["data"]
            assert "subject" not in node["data"]
            assert node["data"]["review"] == "assumed"
    serialized = json.dumps(provider.packets)
    assert "SECRET-CONTEXT" not in serialized
    assert "Private source title" not in serialized
    assert "SECRET-SUBJECT" not in serialized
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


def test_a_private_source_withholds_every_modeled_quantity(tmp_path: Path) -> None:
    """One restriction covers the packet the way it covers the printed page.

    The expected set is written out here on purpose: checking membership in the
    implementation's own constant would pass even if a field were forgotten.
    """
    provider = CaptureProvider()
    client, created = setup(tmp_path, provider=provider)
    # A demand card that carries the service terms as well as the volume.
    graph = created_graph = client.get(f"/api/branches/{created['branch_id']}").json()["graph"]
    for node in created_graph["nodes"]:
        if node["data"].get("family") == "demand":
            node["data"]["promisedDays"] = 2
            node["data"]["buyerMaxDays"] = 3
    client.put(
        f"/api/branches/{created['branch_id']}",
        json={"base_rev": 0, "graph": graph},
    )
    source = client.post(
        f"/api/blueprints/{created['blueprint']['id']}/sources",
        json={
            "title": "Private note",
            "text": "A private timing note that must not reach a provider.",
            "share_scope": "private",
        },
    )
    assert source.status_code == 201
    response = client.post("/api/deconstruct", json={**body(created, "Accounting"), "base_rev": 1})
    assert response.status_code == 200, response.text
    packet = provider.packets[-1]
    QUANTITATIVE = {
        "requestedUnits",
        "unitPriceCents",
        "promisedDays",
        "buyerMaxDays",
        "activeSeconds",
        "setupSeconds",
        "batchSize",
        "reworkBps",
        "rateCentsPerHour",
        "unitCents",
        "repeatCents",
        "setupCents",
        "availableSeconds",
        "fixedWeeklyCents",
        "actualCashCents",
        "assumedBenefitCents",
        "measuredResultCents",
    }
    sent = {key for node in packet["nodes"] for key in (node.get("data") or {})}
    leaked = sorted(sent & QUANTITATIVE)
    assert not leaked, leaked
    # The structure still travels, so the assistant can ask a useful question.
    assert any((node.get("data") or {}).get("family") == "process" for node in packet["nodes"])
    assert any(
        "Every modeled quantity was withheld" in warning
        for warning in response.json()["warnings"]
    )

    # Marking the source shareable releases the numbers again.
    share = client.patch(f"/api/sources/{source.json()['id']}/share", json={"share_scope": "shareable"})
    assert share.status_code == 200
    again = client.post(
        "/api/deconstruct",
        json={**body(created, "Accounting"), "base_rev": 1, "request_id": "req-after-share"},
    )
    assert again.status_code == 200, again.text
    released = {
        key for node in provider.packets[-1]["nodes"] for key in (node.get("data") or {})
    }
    assert {"requestedUnits", "promisedDays", "buyerMaxDays"} <= released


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

def test_the_ledger_settles_the_provider_reported_cost(tmp_path: Path) -> None:
    """A reservation is a ceiling, not an invoice.

    OpenCode Go reports usage.opencode.list_cost per request. When that is present
    the ledger must settle the real charge, not the reserved maximum.
    """
    provider = PricedProvider(list_cost=0.01051957)
    client, created = setup(tmp_path, provider=provider)
    response = client.post("/api/deconstruct", json=body(created, "Accounting packet"))
    assert response.status_code == 200, response.text
    assert response.json()["origin"] == "live"

    usage = client.get("/api/usage").json()
    settled = usage["by_status"].get("settled")
    assert settled is not None
    # 0.01051957 USD is 10,520 micro-USD, not the 250,000 micro-USD reservation.
    assert settled["charged_microusd"] == 10_520
    assert settled["requests"] == 1
    assert usage["spent_or_held_microusd"] == 10_520


def test_a_provider_without_a_cost_report_keeps_the_reservation(tmp_path: Path) -> None:
    client, created = setup(tmp_path, provider=CaptureProvider())
    assert client.post("/api/deconstruct", json=body(created, "Accounting")).status_code == 200
    settled = client.get("/api/usage").json()["by_status"]["settled"]
    assert settled["charged_microusd"] == 250_000

class CitingProvider(CaptureProvider):
    """A provider that cites a source it was never given."""

    name = "citing"

    def generate(self, action, packet, response_schema=None, settings=None):
        payload = fixtures.payload(action, packet)
        if action == "deconstruct":
            payload["citations"] = [
                {"source_id": "src_never_sent", "quote": "a sentence the packet does not contain"}
            ]
        return json.dumps(payload)


def test_an_unbindable_citation_is_dropped_not_fatal(tmp_path: Path) -> None:
    """A fabricated citation loses the citation, not the whole draft.

    This was the live failure: a case with an evidence card but no source made the
    model cite something absent, and the route answered with a template every time.
    """
    client, created = setup(tmp_path, provider=CitingProvider())
    response = client.post("/api/deconstruct", json=body(created, "Accounting packet"))
    assert response.status_code == 200, response.text
    result = response.json()
    assert result["origin"] == "live"
    assert result["payload"]["citations"] == []
    assert any("citation(s) were dropped" in warning for warning in result["warnings"])
    assert any("src_never_sent" in warning for warning in result["warnings"])

class RefusingProvider(CaptureProvider):
    """A provider whose gateway refuses before generating anything."""

    name = "refusing"

    def __init__(self, status: int = 402):
        super().__init__()
        self.status = status

    def generate(self, action, packet, response_schema=None, settings=None):
        request = httpx.Request("POST", "https://opencode.ai/inference/go/v1/chat/completions")
        response = httpx.Response(self.status, request=request, json={"error": "payment required"})
        raise httpx.HTTPStatusError("payment required", request=request, response=response)


def test_a_refused_request_releases_the_reservation(tmp_path: Path) -> None:
    """A 4xx from the gateway billed nothing, so the day is not charged for it."""
    client, created = setup(tmp_path, provider=RefusingProvider(402))
    response = client.post("/api/deconstruct", json=body(created, "Accounting packet"))
    assert response.status_code == 200, response.text
    result = response.json()
    assert result["origin"] == "template"
    assert any("refused this request (HTTP 402)" in warning for warning in result["warnings"])
    usage = client.get("/api/usage").json()
    assert usage["spent_or_held_microusd"] == 0
    assert usage["by_status"]["settled"]["charged_microusd"] == 0


class RacingProvider(CaptureProvider):
    """Reports a different gateway cost per request, and ALSO parks the latest on
    the instance the way the old adapter did, so a reader of shared state is wrong
    exactly when two requests overlap."""

    name = "racing"
    COSTS = {"alpha": 0.002, "beta": 0.009}

    def __init__(self):
        super().__init__()
        self.last_usage = None
        self.generated = {"alpha": threading.Event(), "beta": threading.Event()}

    def generate(self, action, packet, response_schema=None, settings=None):
        topic = packet["args"]["topic"]
        text = super().generate(action, packet, response_schema, settings)
        usage = {"opencode": {"list_cost": self.COSTS[topic]}}
        self.last_usage = usage
        self.generated[topic].set()
        return ProviderResponse(text, usage)


def test_two_simultaneous_calls_each_settle_their_own_usage(tmp_path: Path, monkeypatch) -> None:
    """D-58: usage was read from shared provider state after the generation lock
    was released. Alpha finishes generating, then beta runs and overwrites the
    shared field BEFORE alpha reads it. Each request must still settle its own
    amount: alpha 2,000 micro-USD, beta 9,000."""
    from axiom import actions

    provider = RacingProvider()
    client, created = setup(tmp_path, provider=provider)
    real = actions._validate_refs

    def hold_alpha_until_beta_has_generated(action, payload, packet, pools):
        if packet["args"]["topic"] == "alpha":
            assert provider.generated["beta"].wait(10), "beta never generated"
        return real(action, payload, packet, pools)

    monkeypatch.setattr(actions, "_validate_refs", hold_alpha_until_beta_has_generated)
    results: dict[str, int] = {}

    def call(topic: str) -> None:
        results[topic] = client.post("/api/deconstruct", json=body(created, topic)).status_code

    alpha = threading.Thread(target=call, args=("alpha",))
    alpha.start()
    assert provider.generated["alpha"].wait(10)
    beta = threading.Thread(target=call, args=("beta",))
    beta.start()
    alpha.join(30)
    beta.join(30)
    assert results == {"alpha": 200, "beta": 200}
    # Beta overwrote the shared field before alpha settled.
    assert provider.last_usage == {"opencode": {"list_cost": 0.009}}

    with client.app.state.database.connection() as connection:  # type: ignore[attr-defined]
        charged = {
            row["request_id"]: row["charged_microusd"]
            for row in connection.execute("SELECT request_id, charged_microusd FROM ai_runs")
        }
    assert charged == {"req-alpha-0": 2_000, "req-beta-0": 9_000}


def test_a_provider_that_reports_no_usage_never_borrows_anothers(tmp_path: Path) -> None:
    """A call whose envelope carries no usage keeps its reservation, even when the
    adapter object still holds a stale value from some earlier call."""
    quiet = CaptureProvider()
    quiet.last_usage = {"opencode": {"list_cost": 0.001}}
    client, created = setup(tmp_path, provider=quiet)
    assert client.post("/api/deconstruct", json=body(created, "second")).status_code == 200
    settled = client.get("/api/usage").json()["by_status"]["settled"]
    assert settled["charged_microusd"] == 250_000


class TruncatingProvider(CaptureProvider):
    """The gateway answered and billed, then the answer failed the contract."""

    name = "truncating"

    def __init__(self, usage):
        super().__init__()
        self.usage = usage

    def generate(self, action, packet, response_schema=None, settings=None):
        raise ProviderCallError("The provider stopped at the token limit before one JSON object.", self.usage)


def test_a_failed_call_settles_at_the_usage_it_reported(tmp_path: Path) -> None:
    """R1-10: `ProviderCallError.usage` is the call's own bill. A truncated answer
    that cost 0.002 USD settles at 2,000 micro-USD, not the 250,000 reservation."""
    provider = TruncatingProvider({"opencode": {"list_cost": 0.002}})
    client, created = setup(tmp_path, provider=provider)
    response = client.post("/api/deconstruct", json=body(created, "Truncated"))
    assert response.status_code == 200, response.text
    # The person still gets the labeled template, and the measure carries the charge.
    assert response.json()["origin"] == "template"
    assert response.json()["measures"]["charge_microusd"] == 2_000
    assert response.json()["measures"]["charge_state"] == "settled"
    settled = client.get("/api/usage").json()["by_status"]["settled"]
    assert settled["charged_microusd"] == 2_000
    assert client.get("/api/usage").json()["spent_or_held_microusd"] == 2_000


def test_a_failed_call_with_no_report_still_holds_the_reservation(tmp_path: Path) -> None:
    for usage in (None, {}, {"opencode": {}}, {"opencode": {"list_cost": "free"}}):
        sub = tmp_path / f"case-{abs(hash(json.dumps(usage, default=str)))}"
        sub.mkdir()
        client, created = setup(sub, provider=TruncatingProvider(usage))
        assert client.post("/api/deconstruct", json=body(created, "Truncated")).status_code == 200
        settled = client.get("/api/usage").json()["by_status"]["settled"]
        assert settled["charged_microusd"] == 250_000, usage


class BadAnswerProvider(CaptureProvider):
    """The gateway answered and reported usage; the text is not a valid draft."""

    name = "bad-answer"

    def __init__(self, text: str, usage):
        super().__init__()
        self.text = text
        self.usage = usage

    def generate(self, action, packet, response_schema=None, settings=None):
        return ProviderResponse(self.text, self.usage)


def test_an_answer_that_fails_json_or_schema_settles_at_its_reported_usage(tmp_path: Path) -> None:
    """R1-10 (re-opened): the answer arrived with its own bill, then failed to parse
    or validate. The reservation is not held when the call reported its cost."""
    usage = {"opencode": {"list_cost": 0.003}}
    for index, text in enumerate(("this is not json at all", json.dumps({"unexpected": True}))):
        sub = tmp_path / f"bad-{index}"
        sub.mkdir()
        client, created = setup(sub, provider=BadAnswerProvider(text, usage))
        response = client.post("/api/deconstruct", json=body(created, "Bad answer"))
        assert response.status_code == 200, response.text
        assert response.json()["origin"] == "template"
        assert response.json()["measures"]["charge_microusd"] == 3_000, text
        settled = client.get("/api/usage").json()["by_status"]["settled"]
        assert settled["charged_microusd"] == 3_000, text
        assert client.get("/api/usage").json()["spent_or_held_microusd"] == 3_000

    # With no report, the reservation is held as before.
    sub = tmp_path / "bad-unreported"
    sub.mkdir()
    client, created = setup(sub, provider=BadAnswerProvider("not json", None))
    assert client.post("/api/deconstruct", json=body(created, "Bad answer")).status_code == 200
    assert client.get("/api/usage").json()["by_status"]["settled"]["charged_microusd"] == 250_000
