"""Persistence and route proof: revision CAS, fork independence, sources, anchors."""

from __future__ import annotations

from pathlib import Path

from fastapi.testclient import TestClient

from axiom import store
from axiom.config import Settings
from axiom.db import Database, backup_database
from axiom.main import create_app


def make_client(tmp_path: Path) -> TestClient:
    return TestClient(create_app(Settings.for_test(tmp_path)))


def graph(units: int = 6, price: int | None = 4800) -> dict:
    return {
        "schema_version": 1,
        "nodes": [
            {
                "id": "demand",
                "type": "card",
                "position": {"x": 40, "y": 40},
                "data": {
                    "family": "demand",
                    "title": "Shelf-label orders",
                    "requestedUnits": units,
                    "unitPriceCents": price,
                },
            },
            {
                "id": "print",
                "type": "card",
                "position": {"x": 400, "y": 300},
                "data": {
                    "family": "process",
                    "title": "Print labels",
                    "resourceId": "operator",
                    "batchSize": 1,
                    "activeSeconds": 720,
                    "setupSeconds": 0,
                    "rateCentsPerHour": 4500,
                    "reworkBps": 0,
                    "unitCents": 2700,
                    "repeatCents": 0,
                    "setupCents": 0,
                    "gates": [{"id": "proof_approved", "state": "pass"}],
                },
            },
            {
                "id": "operator-pool",
                "type": "card",
                "position": {"x": 760, "y": 300},
                "data": {
                    "family": "constraint",
                    "title": "Operator time",
                    "resourceId": "operator",
                    "availableSeconds": 6000,
                },
            },
            {
                "id": "score",
                "type": "card",
                "position": {"x": 760, "y": 40},
                "data": {
                    "family": "economics",
                    "title": "Shop contribution",
                    "currency": "CAD",
                    "fixedWeeklyCents": 0,
                },
            },
        ],
        "edges": [
            {
                "id": "flow-demand-print",
                "source": "demand",
                "target": "print",
                "sourceHandle": "volume_out",
                "targetHandle": "volume_in",
                "relation": "flows_to",
            },
            {
                "id": "flow-print-score",
                "source": "print",
                "target": "score",
                "sourceHandle": "volume_out",
                "targetHandle": "volume_in",
                "relation": "flows_to",
            },
            {
                "id": "pool-print",
                "source": "operator-pool",
                "target": "print",
                "sourceHandle": "resource_out",
                "targetHandle": "resource_in",
                "relation": "uses_resource",
            },
        ],
    }


def create(client: TestClient, payload: dict | None = None) -> dict:
    response = client.post(
        "/api/blueprints",
        json={"title": "Shelf labels", "mode": "business", "graph": graph()},
    )
    assert response.status_code == 201, response.text
    return response.json()


def test_empty_state_then_create_and_read(tmp_path: Path) -> None:
    client = make_client(tmp_path)
    assert client.get("/api/state").json() == {
        "blueprint": None,
        "branch": None,
        "sources": [],
        "private_logs": 0,
    }
    created = create(client)
    state = client.get("/api/state").json()
    assert state["blueprint"]["id"] == created["blueprint"]["id"]
    assert state["branch"]["id"] == created["branch_id"]
    assert state["branch"]["rev"] == 0
    assert state["branch"]["graph"]["nodes"][1]["data"]["activeSeconds"] == 720


def test_save_advances_one_revision_and_a_stale_writer_gets_409(tmp_path: Path) -> None:
    client = make_client(tmp_path)
    created = create(client)
    branch = created["branch_id"]
    first = client.put(
        f"/api/branches/{branch}", json={"base_rev": 0, "graph": graph(10)}
    )
    assert first.status_code == 200
    assert first.json()["rev"] == 1
    stale = client.put(f"/api/branches/{branch}", json={"base_rev": 0, "graph": graph(6)})
    assert stale.status_code == 409
    assert stale.json()["code"] == "revision_conflict"
    current = client.get(f"/api/branches/{branch}").json()
    assert current["rev"] == 1
    assert current["graph"]["nodes"][0]["data"]["requestedUnits"] == 10


def test_fork_is_a_child_at_the_captured_revision(tmp_path: Path) -> None:
    client = make_client(tmp_path)
    created = create(client)
    parent = created["branch_id"]
    client.put(f"/api/branches/{parent}", json={"base_rev": 0, "graph": graph(6)})
    fork = client.post(
        f"/api/branches/{parent}/fork",
        json={"child_id": "child-1", "name": "Pooled", "base_rev": 1, "graph": graph(10)},
    )
    assert fork.status_code == 201, fork.text
    child = fork.json()
    assert child["parent_id"] == parent
    assert child["parent_rev"] == 1
    assert child["name"] == "Pooled"
    assert child["graph"]["nodes"][0]["data"]["requestedUnits"] == 10
    parent_now = client.get(f"/api/branches/{parent}").json()
    assert parent_now["graph"]["nodes"][0]["data"]["requestedUnits"] == 6


def test_a_malformed_graph_is_rejected_before_storage(tmp_path: Path) -> None:
    client = make_client(tmp_path)
    created = create(client)
    broken = graph()
    broken["edges"][0]["sourceHandle"] = "cash"
    response = client.put(
        f"/api/branches/{created['branch_id']}", json={"base_rev": 0, "graph": broken}
    )
    assert response.status_code == 422
    assert client.get(f"/api/branches/{created['branch_id']}").json()["rev"] == 0

    unknown = graph()
    unknown["nodes"][0]["data"]["invented_field"] = 1
    response = client.put(
        f"/api/branches/{created['branch_id']}", json={"base_rev": 0, "graph": unknown}
    )
    assert response.status_code == 422


def test_a_per_unit_cost_round_trips_with_its_intent(tmp_path: Path) -> None:
    """M1.1: the amount and its basis survive save and reload, and a
    contradiction is refused before storage."""
    client = make_client(tmp_path)
    created = create(client)
    branch = created["branch_id"]

    known = graph()
    known["nodes"][3]["data"].update({"variableBasis": "known", "variableCentsPerUnit": 25})
    response = client.put(f"/api/branches/{branch}", json={"base_rev": 0, "graph": known})
    assert response.status_code in (200, 201), response.text
    saved = client.get(f"/api/branches/{branch}").json()["graph"]
    assert saved["nodes"][3]["data"]["variableBasis"] == "known"
    assert saved["nodes"][3]["data"]["variableCentsPerUnit"] == 25

    # A known cost without an amount, and an excluded cost with one, are both
    # contradictions: the record must say exactly one thing.
    for basis, cents in (("known", None), ("excluded", 25), ("unknown", 25)):
        contradictory = graph()
        contradictory["nodes"][3]["data"].update(
            {"variableBasis": basis, "variableCentsPerUnit": cents}
        )
        refused = client.put(
            f"/api/branches/{branch}", json={"base_rev": 1, "graph": contradictory}
        )
        assert refused.status_code == 422, f"{basis}/{cents} was accepted"
    assert client.get(f"/api/branches/{branch}").json()["rev"] == 1

    # Explicit zero is a known amount, not an absence.
    zero = graph()
    zero["nodes"][3]["data"].update({"variableBasis": "known", "variableCentsPerUnit": 0})
    accepted = client.put(f"/api/branches/{branch}", json={"base_rev": 1, "graph": zero})
    assert accepted.status_code in (200, 201), accepted.text
    stored = client.get(f"/api/branches/{branch}").json()["graph"]
    assert stored["nodes"][3]["data"]["variableCentsPerUnit"] == 0

    # A pre-M1.1 record has no basis and still loads: legacy is readable.
    legacy = graph()
    legacy["nodes"][3]["data"].pop("variableBasis", None)
    accepted = client.put(f"/api/branches/{branch}", json={"base_rev": 2, "graph": legacy})
    assert accepted.status_code in (200, 201), accepted.text


def test_sources_are_immutable_and_quote_anchors_are_exact(tmp_path: Path) -> None:
    client = make_client(tmp_path)
    created = create(client)
    blueprint = created["blueprint"]["id"]
    text = "Buyer approval is required before printing. Packing follows. Buyer approval is required before printing."
    response = client.post(
        f"/api/blueprints/{blueprint}/sources",
        json={"title": "Estimator profile", "text": text, "source_type": "posting"},
    )
    assert response.status_code == 201, response.text
    source = response.json()
    assert len(source["sha256"]) == 64
    assert client.get(f"/api/sources/{source['id']}").json()["text"] == text

    quote = "Buyer approval is required"
    matched = client.post(
        f"/api/sources/{source['id']}/locate",
        json={"start": 0, "end": len(quote), "quote": quote},
    ).json()
    assert matched["status"] == "matched"
    assert matched["context"]["match"] == quote

    missing = client.post(
        f"/api/sources/{source['id']}/locate",
        json={"start": 0, "end": len(text), "quote": "Buyer approval is required!"},
    ).json()
    assert missing["status"] == "missing"

    repeated = client.post(
        f"/api/sources/{source['id']}/locate",
        json={"start": 0, "end": len(text), "quote": quote},
    ).json()
    assert repeated["status"] == "ambiguous"


def test_field_log_needs_the_current_node_and_keeps_its_revision(tmp_path: Path) -> None:
    client = make_client(tmp_path)
    created = create(client)
    branch = created["branch_id"]
    body = {
        "base_rev": 0,
        "node_id": "print",
        "input_key": "activeSeconds",
        "observed_at": "2026-12-01",
        "source_type": "operator_report",
        "sample_scope": "one timed run",
        "observation": "The proof step took two extra minutes.",
        "value_text": "840",
        "unit": "seconds",
        "verdict": "supported",
    }
    saved = client.post(f"/api/branches/{branch}/logs", json=body)
    assert saved.status_code == 201, saved.text
    assert saved.json()["branch_rev"] == 0
    items = client.get(f"/api/branches/{branch}/logs").json()["items"]
    assert len(items) == 1
    assert items[0]["verdict"] == "supported"

    stale = client.post(f"/api/branches/{branch}/logs", json={**body, "node_id": "ghost"})
    assert stale.status_code == 422
    assert stale.json()["code"] == "stale_anchor"


def test_drill_attempt_is_anchored_and_kept(tmp_path: Path) -> None:
    client = make_client(tmp_path)
    created = create(client)
    branch = created["branch_id"]
    body = {
        "base_rev": 0,
        "node_id": "print",
        "phase": "mechanism",
        "family": "capacity_and_bottleneck",
        "variant_id": "cap-mechanism-12-100-10",
        "input_fingerprint": "cap|12|100|10|print",
        "answers": [8, "operator"],
        "score": 2,
        "assisted": False,
    }
    saved = client.post(f"/api/branches/{branch}/drill-attempts", json=body)
    assert saved.status_code == 201, saved.text
    assert saved.json()["score"] == 2
    assert saved.json()["answers"] == [8, "operator"]
    assert len(client.get(f"/api/branches/{branch}/drill-attempts").json()["items"]) == 1

    stale = client.post(
        f"/api/branches/{branch}/drill-attempts", json={**body, "node_id": "ghost"}
    )
    assert stale.status_code == 422
    assert stale.json()["code"] == "stale_anchor"


def test_a_field_log_verdict_can_change_and_the_record_can_be_deleted(tmp_path: Path) -> None:
    client = make_client(tmp_path)
    created = create(client)
    branch = created["branch_id"]
    body = {
        "base_rev": 0,
        "node_id": "print",
        "observed_at": "2026-12-01",
        "source_type": "operator_report",
        "sample_scope": "one timed run",
        "observation": "The proof step took two extra minutes.",
        "verdict": "unresolved",
    }
    saved = client.post(f"/api/branches/{branch}/logs", json=body)
    assert saved.status_code == 201, saved.text
    log_id = saved.json()["id"]

    changed = client.patch(f"/api/logs/{log_id}", json={"verdict": "contradicted"})
    assert changed.status_code == 200, changed.text
    assert changed.json()["verdict"] == "contradicted"
    assert client.get(f"/api/branches/{branch}/logs").json()["items"][0]["verdict"] == "contradicted"

    assert client.delete(f"/api/logs/{log_id}").status_code == 200
    assert client.get(f"/api/branches/{branch}/logs").json()["items"] == []
    assert client.delete(f"/api/logs/{log_id}").status_code == 404


def test_a_drill_attempt_can_be_deleted(tmp_path: Path) -> None:
    client = make_client(tmp_path)
    created = create(client)
    branch = created["branch_id"]
    body = {
        "base_rev": 0,
        "node_id": "print",
        "phase": "mechanism",
        "family": "capacity_and_bottleneck",
        "variant_id": "cap-mechanism-12-100-10",
        "input_fingerprint": "cap|12|100|10|print",
        "answers": [8, "operator"],
        "score": 2,
        "assisted": False,
    }
    saved = client.post(f"/api/branches/{branch}/drill-attempts", json=body)
    assert saved.status_code == 201, saved.text
    attempt_id = saved.json()["id"]
    assert (
        client.delete(f"/api/branches/{branch}/drill-attempts/{attempt_id}").status_code == 200
    )
    assert client.get(f"/api/branches/{branch}/drill-attempts").json()["items"] == []


def test_the_locate_context_shows_the_surrounding_sentences(tmp_path: Path) -> None:
    client = make_client(tmp_path)
    created = create(client)
    blueprint = created["blueprint"]["id"]
    text = (
        "First sentence here. Second sentence here. "
        "Approval is required before printing. Fourth sentence. Fifth sentence."
    )
    source = client.post(
        f"/api/blueprints/{blueprint}/sources",
        json={"title": "Profile", "text": text, "source_type": "posting"},
    ).json()
    quote = "Approval is required before printing."
    start = text.index(quote)
    located = client.post(
        f"/api/sources/{source['id']}/locate",
        json={"start": start, "end": start + len(quote), "quote": quote},
    ).json()
    assert located["status"] == "matched"
    assert "Second sentence here." in located["context"]["prefix"]
    assert "Fourth sentence." in located["context"]["suffix"]


def test_a_context_edge_needs_its_label(tmp_path: Path) -> None:
    client = make_client(tmp_path)
    payload = graph()
    payload["edges"].append(
        {
            "id": "ctx-money",
            "source": "demand",
            "target": "print",
            "sourceHandle": "context_out",
            "targetHandle": "context_in",
            "relation": "context",
            "contextLabel": "money",
        }
    )
    created = client.post(
        "/api/blueprints",
        json={"title": "Context", "mode": "business", "graph": payload},
    )
    assert created.status_code == 201, created.text
    stored = client.get(f"/api/branches/{created.json()['branch_id']}").json()["graph"]
    assert any(
        edge["relation"] == "context" and edge.get("contextLabel") == "money"
        for edge in stored["edges"]
    )

    unlabelled = graph()
    unlabelled["edges"].append(
        {
            "id": "ctx-unlabelled",
            "source": "demand",
            "target": "print",
            "sourceHandle": "context_out",
            "targetHandle": "context_in",
            "relation": "context",
        }
    )
    refused = client.post(
        "/api/blueprints",
        json={"title": "Context", "mode": "business", "graph": unlabelled},
    )
    assert refused.status_code == 422


def test_a_card_rejects_another_family_field(tmp_path: Path) -> None:
    client = make_client(tmp_path)
    payload = graph()
    payload["nodes"][0]["data"]["activeSeconds"] = 60
    refused = client.post(
        "/api/blueprints",
        json={"title": "Wrong family", "mode": "business", "graph": payload},
    )
    assert refused.status_code == 422


def test_unicode_quote_anchors_through_the_route(tmp_path: Path) -> None:
    client = make_client(tmp_path)
    created = create(client)
    blueprint = created["blueprint"]["id"]
    text = "Tailleur — approbation requise avant l’impression. Le dossier suit."
    source = client.post(
        f"/api/blueprints/{blueprint}/sources",
        json={"title": "Unicode", "text": text, "source_type": "posting"},
    ).json()
    quote = "approbation requise"
    start = text.index(quote)
    located = client.post(
        f"/api/sources/{source['id']}/locate",
        json={"start": start, "end": start + len(quote), "quote": quote},
    ).json()
    assert located["status"] == "matched"
    assert located["context"]["match"] == quote


def test_backup_restores_the_branch_source_and_log(tmp_path: Path) -> None:
    client = make_client(tmp_path)
    created = create(client)
    blueprint = created["blueprint"]["id"]
    branch = created["branch_id"]
    source = client.post(
        f"/api/blueprints/{blueprint}/sources",
        json={"title": "Packet note", "text": "Of four packets, two were complete on first pass."},
    ).json()
    client.post(
        f"/api/branches/{branch}/logs",
        json={
            "base_rev": 0,
            "node_id": "print",
            "input_key": "activeSeconds",
            "source_id": source["id"],
            "observed_at": "2026-12-01",
            "source_type": "synthetic",
            "sample_scope": "one rescue",
            "observation": "The signed schedule arrived after the first check.",
            "value_text": "780",
            "unit": "seconds",
            "verdict": "contradicted",
        },
    )
    client.post(
        f"/api/branches/{branch}/drill-attempts",
        json={
            "base_rev": 0,
            "node_id": "print",
            "phase": "mechanism",
            "family": "capacity_and_bottleneck",
            "variant_id": "cap-mechanism-12-100-10",
            "input_fingerprint": "cap|12|100|10|print",
            "answers": [8, "operator"],
            "score": 2,
            "assisted": False,
        },
    )
    live = tmp_path / "data" / "axiom.db"
    restored_path = backup_database(live, tmp_path / "restored.db")
    restored = Database(restored_path)
    restored.initialize()

    state = store.get_state(restored)
    assert state["blueprint"]["id"] == blueprint
    assert state["branch"]["id"] == branch
    assert state["branch"]["rev"] == 0
    assert store.get_source(restored, source["id"])["text"].startswith("Of four packets")
    logs = store.list_field_logs(restored, branch)["items"]
    assert len(logs) == 1
    assert logs[0]["verdict"] == "contradicted"
    assert logs[0]["value_text"] == "780"
    attempts = store.list_drill_attempts(restored, branch)["items"]
    assert len(attempts) == 1
    assert attempts[0]["score"] == 2
    assert not attempts[0]["assisted"]

def test_candidate_cases_round_trip(tmp_path: Path) -> None:
    client = make_client(tmp_path)
    graph_payload = graph()
    economics = next(node for node in graph_payload["nodes"] if node["id"] == "score")
    economics["data"]["candidates"] = [
        {
            "id": "c1",
            "mechanism": "Structured intake",
            "nextTest": "Time clean forms",
            "sampleAccess": "available",
            "cases": {"low": "4", "base": "6", "high": "8"},
        }
    ]
    response = client.post(
        "/api/blueprints",
        json={"title": "Cases", "mode": "business", "graph": graph_payload},
    )
    assert response.status_code == 201, response.text
    branch = client.get(f"/api/branches/{response.json()['branch_id']}").json()
    score = next(node for node in branch["graph"]["nodes"] if node["id"] == "score")
    assert score["data"]["candidates"][0]["cases"] == {
        "low": "4",
        "base": "6",
        "high": "8",
    }

def test_restored_database_serves_the_same_branch_through_the_app(tmp_path: Path) -> None:
    client = make_client(tmp_path)
    created = create(client)
    source = client.post(
        f"/api/blueprints/{created['blueprint']['id']}/sources",
        json={
            "title": "Shareable note",
            "text": "Two of four packets were complete on first pass.",
            "share_scope": "shareable",
        },
    )
    assert source.status_code == 201
    live = tmp_path / "data" / "axiom.db"
    restored_path = backup_database(live, tmp_path / "restored-app.db")
    settings = Settings(
        root=tmp_path,
        data_dir=tmp_path / "restored-data",
        db_path=restored_path,
        web_dist=tmp_path / "dist",
    )
    reopened = TestClient(create_app(settings))
    state = reopened.get("/api/state").json()
    assert state["blueprint"]["id"] == created["blueprint"]["id"]
    assert state["branch"]["id"] == created["branch_id"]
    assert state["branch"]["rev"] == 0
    assert state["sources"][0]["title"] == "Shareable note"
    # The restored tree pairs the same contribution inputs with the same engine.
    health = reopened.get("/api/health").json()
    assert health["engine_version"] == "serial-week/1"
    original = client.get(f"/api/branches/{created['branch_id']}").json()["graph"]
    restored = reopened.get(f"/api/branches/{created['branch_id']}").json()["graph"]
    assert restored == original

def test_source_permission_can_change_without_touching_text(tmp_path: Path) -> None:
    client = make_client(tmp_path)
    created = create(client)
    text = "Buyer approval is required before printing."
    source = client.post(
        f"/api/blueprints/{created['blueprint']['id']}/sources",
        json={"title": "Private note", "text": text},
    ).json()
    assert source["share_scope"] == "private"
    changed = client.patch(
        f"/api/sources/{source['id']}/share", json={"share_scope": "shareable"}
    )
    assert changed.status_code == 200, changed.text
    assert changed.json()["share_scope"] == "shareable"
    assert client.get(f"/api/sources/{source['id']}").json()["text"] == text
    withdrawn = client.patch(
        f"/api/sources/{source['id']}/share", json={"share_scope": "private"}
    )
    assert withdrawn.json()["share_scope"] == "private"

def test_a_candidate_evaluation_round_trips_with_its_input_digest(tmp_path: Path) -> None:
    """A verdict stored in the branch carries the digest it was computed from.

    The client writes these fields; if the server model does not accept them the
    whole save answers 422 and the branch silently stops advancing.
    """
    client = make_client(tmp_path)
    graph = {
        "schema_version": 1,
        "nodes": [
            {
                "id": "demand",
                "type": "card",
                "position": {"x": 0, "y": 0},
                "data": {"family": "demand", "title": "Orders", "requestedUnits": 6},
            },
            {
                "id": "score",
                "type": "card",
                "position": {"x": 0, "y": 0},
                "data": {
                    "family": "economics",
                    "title": "Contribution",
                    "currency": "CAD",
                    "candidates": [
                        {
                            "id": "cand-1",
                            "mechanism": "Cheaper stock",
                            "nextTest": "Replay ten orders",
                            "metric": "throughput",
                            "evaluation": {
                                "computedAt": "2026-12-07T10:00:00Z",
                                "verdict": "ready",
                                "metric": "throughput",
                                "reasons": ["Every tested case improves"],
                                "question": None,
                                "rows": [{"units": 6, "baseline": 6, "candidate": 7, "delta": 1}],
                                "baselineRev": 1,
                                "candidateRev": 2,
                                "fingerprint": "abc123",
                                "units": 6,
                                # Handbook M1.1: the client writes the floor of an
                                # incomplete load on every recompute.
                                "lowerBounds": [
                                    {
                                        "units": 6,
                                        "side": "candidate",
                                        "pool": "reviewer",
                                        "minutes": 12.5,
                                    }
                                ],
                            },
                        }
                    ],
                },
            },
        ],
        "edges": [],
    }
    created = client.post(
        "/api/blueprints", json={"title": "Digest", "mode": "business", "graph": graph}
    )
    assert created.status_code == 201, created.text
    branch = client.get(f"/api/branches/{created.json()['branch_id']}").json()
    stored = branch["graph"]["nodes"][1]["data"]["candidates"][0]["evaluation"]
    assert stored["fingerprint"] == "abc123"
    assert stored["units"] == 6
    assert stored["lowerBounds"] == [
        {"units": 6, "side": "candidate", "pool": "reviewer", "minutes": 12.5}
    ]

def test_a_retried_fork_returns_the_child_it_created(tmp_path: Path) -> None:
    """Handbook 9: a successful retry can return the original outcome."""
    client = make_client(tmp_path)
    created = client.post(
        "/api/blueprints",
        json={"title": "Fork", "mode": "business", "graph": graph()},
    ).json()
    parent = created["branch_id"]
    first = client.post(
        f"/api/branches/{parent}/fork",
        json={"child_id": "br_retry", "name": "Retry", "base_rev": 0},
    )
    assert first.status_code == 201, first.text
    retry = client.post(
        f"/api/branches/{parent}/fork",
        json={"child_id": "br_retry", "name": "Retry", "base_rev": 0},
    )
    assert retry.status_code == 201, retry.text
    assert retry.json()["id"] == "br_retry"
    assert retry.json().get("replayed") is True
    # A different parent behind the same id is still a conflict, not a silent hit.
    other = client.post(
        "/api/blueprints",
        json={"title": "Other", "mode": "business", "graph": graph()},
    ).json()
    conflict = client.post(
        f"/api/branches/{other['branch_id']}/fork",
        json={"child_id": "br_retry", "name": "Retry", "base_rev": 0},
    )
    assert conflict.status_code == 409

def routed_graph(schema_version: int = 2) -> dict:
    """A minimal routed week: demand → intake → decision → two arms → outcome."""
    card = lambda node_id, family, x, **data: {
        "id": node_id,
        "type": "card",
        "position": {"x": x, "y": 0},
        "data": {"family": family, "title": node_id, **data},
    }
    return {
        "schema_version": schema_version,
        "nodes": [
            card("demand", "demand", 0, requestedUnits=10),
            card("intake", "process", 100, activeSeconds=60, resourceId="clerk"),
            card(
                "split",
                "decision",
                200,
                attribute="receipt_match",
                standardWhen="verified",
                missing="hold",
                holdGate="authorized_release",
                holdPlacement="before_exception",
                standardCases=8,
                exceptionCases=2,
                missingCases=1,
            ),
            card("standard", "process", 300, activeSeconds=60, resourceId="reviewer"),
            card("exception", "process", 400, activeSeconds=360, resourceId="reviewer"),
            card("clerk", "constraint", 500, resourceId="clerk", availableSeconds=1200),
            card("reviewer", "constraint", 600, resourceId="reviewer", availableSeconds=1140),
            card("score", "economics", 700, currency="CAD", fixedWeeklyCents=0),
        ],
        "edges": [
            {"id": "e1", "source": "demand", "target": "intake", "sourceHandle": "volume_out", "targetHandle": "volume_in", "relation": "flows_to"},
            {"id": "e2", "source": "intake", "target": "split", "sourceHandle": "volume_out", "targetHandle": "volume_in", "relation": "flows_to"},
            {"id": "e3", "source": "split", "target": "standard", "sourceHandle": "standard_out", "targetHandle": "volume_in", "relation": "flows_to"},
            {"id": "e4", "source": "split", "target": "exception", "sourceHandle": "exception_out", "targetHandle": "volume_in", "relation": "flows_to"},
            {"id": "e5", "source": "standard", "target": "score", "sourceHandle": "volume_out", "targetHandle": "volume_in", "relation": "flows_to"},
            {"id": "e6", "source": "exception", "target": "score", "sourceHandle": "volume_out", "targetHandle": "volume_in", "relation": "flows_to"},
            {"id": "r1", "source": "clerk", "target": "intake", "sourceHandle": "resource_out", "targetHandle": "resource_in", "relation": "uses_resource"},
            {"id": "r2", "source": "reviewer", "target": "standard", "sourceHandle": "resource_out", "targetHandle": "resource_in", "relation": "uses_resource"},
            {"id": "r3", "source": "reviewer", "target": "exception", "sourceHandle": "resource_out", "targetHandle": "resource_in", "relation": "uses_resource"},
        ],
    }


def test_a_routed_graph_round_trips_as_schema_two(tmp_path: Path) -> None:
    client = make_client(tmp_path)
    created = create(client)
    # D-06: a schema-1 baseline is never upgraded in place; the split is saved on
    # the fork that owns it.
    fork = client.post(
        f"/api/branches/{created['branch_id']}/fork",
        json={"child_id": "br_routed", "name": "Routed", "base_rev": 0},
    )
    assert fork.status_code == 201, fork.text
    graph = routed_graph()
    response = client.put(
        "/api/branches/br_routed", json={"base_rev": 0, "graph": graph}
    )
    assert response.status_code in (200, 201), response.text
    saved = client.get("/api/branches/br_routed").json()["graph"]
    assert saved["schema_version"] == 2
    split = next(node for node in saved["nodes"] if node["data"]["family"] == "decision")
    assert split["data"]["standardCases"] == 8
    # W1a: cases with an unknown classification survive save and reload.
    assert split["data"]["missingCases"] == 1
    assert split["data"]["holdGate"] == "authorized_release"


def test_a_missing_case_count_is_a_whole_bounded_number(tmp_path: Path) -> None:
    """G2: the inspector's missing-observation count is validated on the server too."""
    client = make_client(tmp_path)
    created = create(client)
    fork = client.post(
        f"/api/branches/{created['branch_id']}/fork",
        json={"child_id": "br_missing", "name": "Missing", "base_rev": 0},
    )
    assert fork.status_code == 201, fork.text
    for refused in (-1, 2.5, 10_001, "many"):
        graph = routed_graph()
        next(n for n in graph["nodes"] if n["data"]["family"] == "decision")["data"][
            "missingCases"
        ] = refused
        response = client.put("/api/branches/br_missing", json={"base_rev": 0, "graph": graph})
        assert response.status_code == 422, (refused, response.text)
    # Zero and an unrecorded count are both kept as stated.
    for kept in (0, None):
        graph = routed_graph()
        next(n for n in graph["nodes"] if n["data"]["family"] == "decision")["data"][
            "missingCases"
        ] = kept
        rev = client.get("/api/branches/br_missing").json()["rev"]
        response = client.put("/api/branches/br_missing", json={"base_rev": rev, "graph": graph})
        assert response.status_code in (200, 201), response.text
        saved = client.get("/api/branches/br_missing").json()["graph"]
        split = next(n for n in saved["nodes"] if n["data"]["family"] == "decision")
        assert split["data"].get("missingCases") == kept


def test_a_decision_needs_schema_two_and_its_own_ports(tmp_path: Path) -> None:
    client = make_client(tmp_path)
    created = create(client)

    # A decision card in a schema-1 graph is refused before storage.
    legacy = routed_graph(schema_version=1)
    legacy["schema_version"] = 1
    response = client.put(
        f"/api/branches/{created['branch_id']}", json={"base_rev": 0, "graph": legacy}
    )
    assert response.status_code == 422
    assert "schema version 2" in response.text

    # A process may not use a decision port. The schema-2 attempts run on a fork,
    # where an explicit upgrade is allowed.
    fork = client.post(
        f"/api/branches/{created['branch_id']}/fork",
        json={"child_id": "br_ports", "name": "Ports", "base_rev": 0},
    )
    assert fork.status_code == 201, fork.text
    target = "br_ports"
    wrong = routed_graph()
    wrong["edges"][4]["sourceHandle"] = "standard_out"
    response = client.put(
        f"/api/branches/{target}", json={"base_rev": 0, "graph": wrong}
    )
    assert response.status_code == 422

    # A third volume wire into the reunion is refused.
    crowded = routed_graph()
    crowded["nodes"].append(
        {
            "id": "third",
            "type": "card",
            "position": {"x": 800, "y": 0},
            "data": {"family": "process", "title": "third", "activeSeconds": 60, "resourceId": "reviewer"},
        }
    )
    crowded["edges"].append(
        {"id": "e7", "source": "third", "target": "score", "sourceHandle": "volume_out", "targetHandle": "volume_in", "relation": "flows_to"}
    )
    response = client.put(
        f"/api/branches/{target}", json={"base_rev": 0, "graph": crowded}
    )
    assert response.status_code == 422

    # One decision port cannot send two wires.
    doubled = routed_graph()
    doubled["edges"][2]["target"] = "exception"
    response = client.put(
        f"/api/branches/{target}", json={"base_rev": 0, "graph": doubled}
    )
    assert response.status_code == 422

def test_a_pilot_offer_round_trips_with_its_buyer_terms(tmp_path: Path) -> None:
    """M4.3: the buyer, alternative, authority, scope and kill question persist."""
    client = make_client(tmp_path)
    created = create(client)
    branch = client.get(f"/api/branches/{created['branch_id']}").json()
    graph = branch["graph"]
    economics = next(node for node in graph["nodes"] if node["data"]["family"] == "economics")
    offer = {
        "shape": "diagnostic",
        "feeCents": 250_000,
        "buyer": "Finance function",
        "buyerAlternative": "a spreadsheet review",
        "switchingCost": "two days of staff time",
        "purchaseAuthority": "Finance director",
        "quotedScope": "one release queue",
        "killQuestion": "Would the release owner change one gate?",
        "payer": "",
        "paidOutcome": "",
        "deliverable": "A dated diagnosis.",
        "duration": "two weeks",
        "ownerInputs": "one interview",
        "paymentTrigger": "on delivery",
        "successRule": "the constraint is named",
        "stopRule": "the evidence stops",
        "rollback": "return the fee",
    }
    economics["data"]["pilotOffer"] = offer
    economics["data"]["offerOptions"] = [
        {**offer, "shape": "diagnostic"},
        {**offer, "shape": "workflow_fix", "feeCents": 600_000},
        {**offer, "shape": "recurring", "feeCents": 90_000},
    ]
    response = client.put(
        f"/api/branches/{created['branch_id']}",
        json={"base_rev": branch["rev"], "graph": graph},
    )
    assert response.status_code in (200, 201), response.text
    saved = client.get(f"/api/branches/{created['branch_id']}").json()["graph"]
    saved_economics = next(node for node in saved["nodes"] if node["data"]["family"] == "economics")
    assert saved_economics["data"]["pilotOffer"]["buyer"] == "Finance function"
    assert saved_economics["data"]["pilotOffer"]["killQuestion"].startswith("Would the release")
    assert [entry["shape"] for entry in saved_economics["data"]["offerOptions"]] == [
        "diagnostic",
        "workflow_fix",
        "recurring",
    ]
