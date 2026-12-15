"""Real source/locate/attach flow with invented local notes. No provider or field data."""

import re

import pytest
from fastapi.testclient import TestClient

from axiom import retrieval
from axiom.config import Settings
from axiom.main import create_app


@pytest.fixture
def client(tmp_path):
    with TestClient(create_app(Settings.for_test(tmp_path))) as http:
        yield http


class Board:
    def __init__(self, client):
        self.client = client
        self.graph = {"schema_version": 2, "nodes": [{
            "id": "step", "type": "card", "position": {"x": 12, "y": 10},
            "data": {"family": "process", "title": "AP review", "activeSeconds": 120},
        }], "edges": []}
        created = client.post("/api/blueprints", json={
            "title": "Local test", "mode": "business", "graph": self.graph,
        }).json()
        self.bp = created["blueprint"]["id"]
        self.path = "/api/branches/" + created["branch_id"]
        self.rev = created["rev"]

    def attach(self, key, quote, *, access="shareable", period=None, **updates):
        text = "☑ 😀\n" + quote
        source = self.client.post("/api/blueprints/" + self.bp + "/sources", json={
            "title": "PRIVATE TITLE", "text": text, "share_scope": access, "applicable_period": period,
        }).json()
        found = self.client.post("/api/sources/" + source["id"] + "/locate", json={
            "start": 4, "end": len(text), "quote": quote,
        }).json()
        assert found["status"] == "matched"
        self.graph["nodes"].append({
            "id": key, "type": "card", "position": {"x": 30, "y": 40},
            "data": {
                "family": "evidence", "title": "PRIVATE TITLE", "sourceId": source["id"],
                "sourceStart": found["span"]["start"], "sourceEnd": found["span"]["end"],
                "sourceSha256": found["source_sha256"], "quote": quote, "reviewer": "PRIVATE NAME",
                "review": "supported", "subject": "PO touch time", "period": "week A",
                "eligibility": "standard orders", "units": "seconds / order",
                "direction": "under two minutes", **updates,
            },
        })
        self.graph["edges"].append({
            "id": "link-" + key, "source": key, "target": "step", "relation": "attaches_evidence",
        })
        return source

    def save(self):
        saved = self.client.put(self.path, json={"graph": self.graph, "base_rev": self.rev})
        assert saved.status_code == 200, saved.text
        self.rev += 1

    def check(self, status=200, **extra):
        result = self.client.post(self.path + "/evidence-check", json={
            "target_id": "step", "claim_id": "main", "base_rev": self.rev, **extra,
        })
        assert result.status_code == status, result.text
        assert "PRIVATE" not in result.text and "SECRET" not in result.text
        assert result.headers["cache-control"] == "no-store"
        if status == 409:
            assert result.json()["code"] == "evidence_check_unavailable"
        return result.json()


def test_one_contrary_review_is_not_a_conflict_or_a_disproof(client):
    board = Board(client)
    board.attach("main", "Check took longer on one order.", review="contradicted")
    board.save()
    data = board.check()
    assert data["status"] == "counterevidence"
    assert data["next_check"]["question"] == "Which original record led the reviewer to dispute this claim?"
    assert "overturn" not in data["next_check"]["answer_that_changes"]


def test_finds_late_contrary_review_before_lexical_matches_but_never_calls_ai(client, monkeypatch):
    board = Board(client)
    board.attach("main", "Most PO checks take less than two minutes.")
    for i in range(9):
        board.attach("e" + str(i), f"PO checks take less than two minutes on day {i}.")
    board.attach("against", "An exception was slower.", review="contradicted")
    board.save()
    before = client.get(board.path).json()
    monkeypatch.setattr(client.app.state, "provider", None)
    data = board.check()
    assert data["version"] == "evidence-check/1"
    assert re.fullmatch("[0-9a-f]{64}", data["receipt"])
    assert board.check(expected_receipt=data["receipt"]) == data
    assert data["status"] == "counterevidence"
    assert len(data["items"]) == 3
    first, second, _ = data["items"]
    assert first["claim_id"] == "main" and first["anchor"] == "located"
    assert first["relation"] == "supports" and first["basis"] == "recorded_review"
    assert second["claim_id"] == "against" and second["relation"] == "contradicts"
    assert len(data["next_check"]["question"]) > 10
    assert "two minutes" not in str(data)
    assert client.get(board.path).json() == before


@pytest.mark.parametrize("updates,relation", [
    ({"reviewer": " "}, "insufficient"), ({"review": "unresolved"}, "insufficient"),
    ({"subject": None}, "insufficient"), ({"direction": ""}, "insufficient"),
    ({"period": "week B"}, "out_of_scope"), ({"units": "days"}, "out_of_scope"),
    ({"direction": "over two minutes"}, "out_of_scope"), ({"eligibility": "returns"}, "out_of_scope"),
])
def test_location_or_unrelated_review_does_not_imply_support(client, updates, relation):
    board = Board(client)
    board.attach("main", "The PO check was completed.", review="unresolved")
    board.attach("peer", "The PO check was not completed.", **{"review": "contradicted", **updates})
    board.save()
    data = board.check()
    assert data["status"] != "counterevidence"
    assert data["items"][0]["anchor"] == "located"
    assert data["items"][0]["relation"] == "insufficient"
    assert data["items"][1]["relation"] == relation


def test_nonpermitted_peers_are_never_ranked_or_exposed(client, monkeypatch):
    board = Board(client)
    board.attach("main", "PO review completed yesterday.")
    board.attach("SECRET", "PRIVATE intervention", access="private", review="contradicted")
    board.save()
    ranked = []
    original = retrieval.rank_spans

    def observe(rows, query):
        ranked.extend(rows)
        return original(rows, query)

    monkeypatch.setattr(retrieval, "rank_spans", observe)
    assert board.check()["status"] == "reviewed_only"
    assert "PRIVATE" not in str(ranked) and "SECRET" not in str(ranked)
    board.check(409, claim_id="SECRET")
    board.check(409, claim_id="not_attached")
    board.check(422, leaked="PRIVATE")


@pytest.mark.parametrize("kind", ["source", "claim"])
def test_withdrawal_or_stale_receipt_prevents_reuse(client, kind):
    board = Board(client)
    source = board.attach("main", "PO review completed yesterday.")
    board.save()
    receipt = board.check()["receipt"]
    board.check(409, expected_receipt="a" * 64)
    board.check(409, base_rev=0)
    result = client.post("/api/blueprints/" + board.bp + "/withdrawals", json={
        "subject_id": "main" if kind == "claim" else source["id"], "subject_kind": kind,
        "actor": "PRIVATE reviewer", "reason": "PRIVATE reason",
    })
    assert result.status_code == 201, result.text
    board.check(409, expected_receipt=receipt)
    board.check(409)


def test_replacement_invalidates_even_a_still_shareable_source(client):
    board = Board(client)
    source = board.attach("main", "PO review completed yesterday.")
    board.save()
    receipt = board.check()["receipt"]
    assert client.post("/api/blueprints/" + board.bp + "/sources", json={
        "title": "PRIVATE", "source_key": source["source_key"], "text": "PRIVATE correction",
        "share_scope": "shareable",
    }).status_code == 201
    board.check(409, expected_receipt=receipt)
    board.check(409)


@pytest.mark.parametrize("patch", [
    {"sourceSha256": "0" * 64}, {"sourceStart": 3}, {"sourceEnd": 10},
    {"quote": "PO review approved."}, {"sourceId": "unrelated"},
])
def test_mismatched_exact_pin_is_not_repaired_by_a_fuzzy_search(client, patch):
    board = Board(client)
    board.attach("main", "PO review not approved.")
    board.graph["nodes"][-1]["data"].update(patch)
    board.save()
    board.check(409)


def test_review_on_the_same_passage_is_not_counted_as_independent(client):
    board = Board(client)
    board.attach("main", "Only the hands-on step was timed.")
    board.attach("copy", "Only the hands-on step was timed.", review="contradicted")
    board.save()
    data = board.check()
    assert data["status"] == "insufficient"
    assert len(data["items"]) == 1
    assert data["items"][0]["reason_code"] == "review_conflict"


def test_recorded_source_period_cannot_be_relabelled_by_a_card(client):
    board = Board(client)
    board.attach("main", "Previous reporting period only.", period="week B")
    board.save()
    assert board.check()["status"] == "out_of_scope"


def test_no_anchor_is_missing_not_an_unsupported_inference(client):
    board = Board(client)
    board.attach("main", "Only the hands-on step was timed.")
    board.graph["nodes"][-1]["data"] = {"family": "evidence", "title": "Assumption"}
    board.save()
    data = board.check()
    assert data["status"] == "missing"
    assert data["items"][0]["anchor"] == "missing"


@pytest.mark.parametrize("patch", [
    {"policy_revision": ""}, {"permitted_fingerprint": None}, {"expires_at": "2000-01-01T00:00:00Z"},
    {"destination": "print"}, {"branch_revision": True},
])
def test_incomplete_policy_fails_closed_before_ranking(client, monkeypatch, patch):
    from axiom import envelope

    board = Board(client)
    board.attach("main", "PO check subject to review.")
    board.save()
    reader = envelope.read_envelope
    monkeypatch.setattr(envelope, "read_envelope", lambda *a, **kw: {**reader(*a, **kw), **patch})
    monkeypatch.setattr(retrieval, "rank_spans", lambda *a: pytest.fail("must authorize first"))
    board.check(409)


@pytest.mark.parametrize("supporters", [0, 5])
def test_conflicting_peer_reviews_are_not_buried_by_supporters(client, supporters):
    board = Board(client)
    board.attach("main", "PO checks typically take under two minutes.")
    for i in range(supporters):
        board.attach(f"e{i}", f"PO checks take under two minutes on shift {i}.")
    board.attach("agree", "Both checks were timed independently.")
    board.attach("disagree", "Both checks were timed independently.", review="contradicted")
    board.save()
    data = board.check()
    assert data["status"] == "insufficient"
    assert data["items"][0]["reason_code"] == "review_supports"
    assert data["items"][1]["reason_code"] == "review_conflict"
    assert len(data["items"]) == min(3, supporters + 2)
    assert board.check(expected_receipt=data["receipt"]) == data


def test_period_mismatch_cannot_create_a_review_conflict(client):
    board = Board(client)
    board.attach("main", "Both checks were timed independently.")
    board.attach("prior", "Both checks were timed independently.", review="contradicted", period="week B")
    board.save()
    data = board.check()
    assert data["status"] == "reviewed_only"
    assert [item["reason_code"] for item in data["items"]] == ["review_supports"]
