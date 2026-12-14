"""Synthetic rehearsal is not a source, customer observation or authorization."""

import json
import re

import pytest

from axiom import envelope, replay, store
from axiom.errors import ApiProblem
from test_studio import branch, client, packet, post


def create(client):
    from axiom.practice_scope import create_ap_practice

    with client.app.state.database.write() as tx:
        created = create_ap_practice(tx)
    return created["blueprint"]["id"], created["branch_id"]


def read(client, bp, root, rev=0):
    from axiom.practice_scope import read_ap_scope

    with client.app.state.database.connection() as tx:
        tx.execute("BEGIN")
        return read_ap_scope(tx, blueprint_id=bp, branch_id=root, base_rev=rev)


def denied(client, bp, root, code="practice_stale", rev=0):
    with pytest.raises(ApiProblem) as error:
        read(client, bp, root, rev)
    assert error.value.code == code
    assert "PRIVATE" not in str(error.value)


def test_pinned_receipt_is_stable_bound_to_one_synthetic_ap_and_not_an_answer_key(client):
    bp, root = create(client)
    proof = read(client, bp, root)
    assert proof == read(client, bp, root)
    assert set(proof) == {
        "decision_id", "base_rev", "branch_id", "ordinal", "policy_revision",
        "evidence_revision", "engine_version", "runner_version", "graph_fingerprint",
    }
    assert proof["base_rev"] == 0 and proof["branch_id"] == root and proof["ordinal"] == 10
    assert proof["engine_version"] == "routed-week/1" and proof["runner_version"] == replay.RUNNER_VERSION
    for key in ("decision_id", "evidence_revision", "policy_revision", "graph_fingerprint"):
        assert re.fullmatch("[0-9a-f]{64}", proof[key]), key
    other, another = create(client)
    assert proof["decision_id"] != read(client, other, another)["decision_id"]
    denied(client, bp, another, "practice_not_found")
    denied(client, other, root, "practice_not_found")
    denied(client, bp, root, rev=1)
    denied(client, bp, root, rev=False)


def test_practice_marker_cannot_be_imported_faked_by_title_or_used_on_ordinary_ap(client):
    body = packet()
    body["title"] = "Synthetic practice · Missed invoice"
    assert client.post("/api/studio/import", json={**body, "practice": "ap-practice/1"}).status_code == 422
    bp, key = post(client, body)
    denied(client, bp, key, "practice_not_found")
    assert "practice_branch_id" not in client.get(f"/api/blueprints/{bp}/studio").json()
    assert client.put(f"/api/branches/{key}", json={"base_rev": 0, "graph": branch(client, key)["graph"]}).status_code == 200


def test_immutable_practice_root_survives_what_if_and_never_poses_as_ground_truth(client):
    bp, root = create(client)
    db = client.app.state.database
    original = read(client, bp, root)
    info = client.get(f"/api/blueprints/{bp}/studio").json()
    assert info["meta"]["practice"] == "ap-practice/1"
    assert info["practice_branch_id"] == root and info["ground_truth_branch_id"] is None
    graph = branch(client, root)["graph"]
    graph["nodes"][4]["data"]["activeSeconds"] = 330
    edit = {"base_rev": 0, "graph": graph}
    refused = client.put(f"/api/branches/{root}", json=edit)
    assert refused.status_code == 409 and refused.json()["code"] == "practice_baseline_locked"
    assert client.post(f"/api/branches/{root}/fork", json={**edit, "name": "What-If", "child_id": "ap-alt"}).status_code == 201
    assert client.put("/api/branches/ap-alt", json=edit).status_code == 200
    assert read(client, bp, root) == original
    denied(client, bp, "ap-alt", "practice_not_found")
    for key in (root, "ap-alt"):
        status = envelope.read_envelope(db, bp, "print", key)
        assert status["synthetic"] and not status["sources"]
    assert branch(client, root)["graph"]["nodes"][4]["data"]["activeSeconds"] == 360


@pytest.mark.parametrize("scope", ["private", "shareable"])
def test_an_added_source_ends_fixture_only_scope_even_if_later_shared(client, scope):
    bp, root = create(client)
    db = client.app.state.database
    source = store.add_source(db, bp, title="PRIVATE", text="PRIVATE", share_scope=scope)
    denied(client, bp, root)
    if scope == "private":
        store.set_source_share(db, source["id"], "shareable")
        denied(client, bp, root)
    assert envelope.read_envelope(db, bp, "print", root)["synthetic"]


def test_changed_graph_pin_at_same_revision_invalidates_scope(client, monkeypatch):
    from axiom import practice_scope

    bp, root = create(client)
    monkeypatch.setattr(practice_scope, "_GRAPH", "0" * 64)
    denied(client, bp, root)


def test_a_revisionless_rewrite_is_refused_by_storage_and_a_revised_row_loses_its_scope(client):
    import sqlite3

    bp, root = create(client)
    graph = branch(client, root)["graph"]
    graph["nodes"][4]["data"]["activeSeconds"] = 331
    with client.app.state.database.write() as tx:
        with pytest.raises(sqlite3.IntegrityError, match="revision must advance"):
            tx.execute("UPDATE branches SET graph_json=? WHERE id=?", (json.dumps(graph), root))
        # Simulate an independent import tool advancing the row. Not even the
        # new revision can stand in for the immutable server-created packet.
        tx.execute("UPDATE branches SET graph_json=?,rev=rev+1 WHERE id=?", (json.dumps(graph), root))
    denied(client, bp, root, rev=1)


@pytest.mark.parametrize("patch", [
    {"withdrawn": [{"withdrawal_id": "removed"}]}, {"blocked": ["claim"]},
    {"branch_revision": 1}, {"branch_id": "wrong"}, {"restricted": True},
    {"destination": "provider"}, {"withheld_fact_ids": ["release"]}, {"synthetic": False},
])
def test_a_malformed_or_unsafe_permission_read_never_issues_a_receipt(client, monkeypatch, patch):
    bp, root = create(client)
    original = envelope.read_envelope
    monkeypatch.setattr(envelope, "read_envelope", lambda *a, **kw: {**original(*a, **kw), **patch})
    denied(client, bp, root)


def test_server_replay_unavailable_or_wrong_answer_cannot_authorize_rehearsal(client, monkeypatch):
    bp, root = create(client)
    monkeypatch.setattr(replay, "evaluate", lambda **kwargs: {"engine_version": replay.ROUTED_ENGINE})
    denied(client, bp, root, "practice_unavailable")
    monkeypatch.setattr(replay, "available", lambda: False)
    denied(client, bp, root, "practice_unavailable")


def test_caller_rollback_leaves_no_rehearsal_or_source(client):
    from axiom.practice_scope import create_ap_practice

    db = client.app.state.database
    with pytest.raises(RuntimeError):
        with db.write() as tx:
            bp = create_ap_practice(tx)["blueprint"]["id"]
            raise RuntimeError("first prediction could not be stored")
    with db.connection() as tx:
        assert tx.execute("SELECT 1 FROM blueprints WHERE id=?", (bp,)).fetchone() is None
        assert tx.execute("SELECT 1 FROM studio_imports WHERE blueprint_id=?", (bp,)).fetchone() is None


@pytest.mark.parametrize("path", ["/api/ap-practice", "/api/blueprints/ordinary/ap-practice"])
def test_practice_validation_never_echoes_unrecognized_answers(client, path):
    response = client.post(path, json={"prediction": {"PRIVATE": "PRIVATE_EVIDENCE"}})
    assert response.status_code == 422
    assert response.json()["code"] == "invalid_ap_practice"
    assert response.headers["cache-control"] == "no-store"
    assert "PRIVATE" not in response.text


def test_cannot_create_practice_without_a_bound_transaction_or_with_a_changed_fixture(client, monkeypatch, tmp_path):
    from axiom import practice_scope

    db = client.app.state.database
    with db.connection() as tx, pytest.raises(ApiProblem) as problem:
        practice_scope.create_ap_practice(tx)
    assert problem.value.code == "practice_unavailable"
    tampered = packet()
    tampered["graph"]["nodes"][4]["data"]["activeSeconds"] = 330
    changed = tmp_path / "alternate.axiom.json"
    changed.write_text(json.dumps(tampered), encoding="utf-8")
    monkeypatch.setattr(practice_scope, "_AP", changed)
    with pytest.raises(ApiProblem) as problem, db.write() as tx:
        practice_scope.create_ap_practice(tx)
    assert problem.value.code == "practice_unavailable"
    with db.connection() as tx:
        assert tx.execute("SELECT COUNT(*) FROM studio_imports").fetchone()[0] == 0
