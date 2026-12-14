"""A synthetic second-domain rehearsal can never stand in for a real transfer."""

import json

import pytest

from axiom import bike_inspection, envelope, replay, store, studio_export
from axiom.errors import ApiProblem
from test_ap_practice import REVISION, begin, client


def review(client):
    row, url = begin(client)
    reply = client.post(url, json={"decisionId": row["decisionId"], "revision": REVISION})
    assert reply.status_code == 200 and reply.json()["stage"] == "review"
    return row


def read(client, bp):
    from axiom.bike_scope import read_bike_scope
    with client.app.state.database.connection() as tx:
        tx.execute("BEGIN")
        return read_bike_scope(tx, blueprint_id=bp)


@pytest.mark.parametrize("path,code", [
    ("/api/blueprints/b/bike-practice", "invalid_bike_practice"),
    ("/api/field/transfers/t/attestation", "invalid_attestation"),
])
def test_rejects_free_text_without_echo_or_cache(client, path, code):
    bad = client.post(path, json={"assessor": "NeverEchoThisSecret"})
    assert bad.status_code == 422 and bad.json()["code"] == code
    assert bad.headers["cache-control"] == "no-store"
    assert "NeverEchoThisSecret" not in bad.text


def test_no_bike_result_before_irreversible_ap_review(client, monkeypatch):
    row, _ = begin(client)
    monkeypatch.setattr(studio_export, "replay_plan", lambda *_: pytest.fail("premature replay"))
    with pytest.raises(ApiProblem) as error:
        read(client, row["blueprintId"])
    assert (error.value.status, error.value.code) == (409, "bike_practice_locked")


def test_three_real_witnesses_no_board_writes_or_hidden_answers(client, monkeypatch):
    row = review(client)
    original = studio_export.replay_plan
    observed = []

    def spy(graph, build):
        answer = original(graph, build)
        ledger = answer["ledgers"]["candidate"]
        observed.append((ledger["completed"], ledger["held"], ledger["deferred"],
                         ledger["retryAttempts"], [p["usedSeconds"] for p in ledger["pools"]]))
        if len(observed) == 1:
            assert [r for r in answer["plan"]["attempts"] if r[0] == 4] == [
                [4, 7, 1, 0, 0], [4, 1, 1, 0, 0], [4, 11, 1, 0, 3, 1]]
        return answer

    monkeypatch.setattr(studio_export, "replay_plan", spy)
    receipt = read(client, row["blueprintId"])
    assert observed == [(5, 0, 1, 1, [300, 60, 1320]), (6, 0, 0, 1, [300, 90, 1440]),
                        (4, 2, 0, 0, [300, 0, 1080])]
    assert receipt == {
        "branch_id": row["branchId"], "base_rev": 0, "ap_decision_id": row["decisionId"],
        "ordinal": 4, "engine_version": "routed-week/3", "runner_version": "axiom-replay/8",
        "graph_fingerprint": "36303ed13302d9987b2b72f7d48a75d85067aef72f91778cccf7024f2619e301",
        "evidence_revision": bike_inspection.BIKE_EVIDENCE_REVISION,
        "policy_revision": receipt["policy_revision"], "decision_id": receipt["decision_id"],
    }
    assert len(receipt["decision_id"]) == 64 and receipt["decision_id"] != row["decisionId"]
    assert read(client, row["blueprintId"]) == receipt
    with client.app.state.database.connection() as tx:
        assert tx.execute("SELECT count(*) FROM blueprints").fetchone()[0] == 1
        assert tx.execute("SELECT count(*) FROM assessments").fetchone()[0] == 1
        assert [tuple(r) for r in tx.execute("SELECT id,rev FROM branches")] == [(row["branchId"], 0)]


@pytest.mark.parametrize("index", [1, 2, 3])
def test_even_a_same_count_different_atomic_charge_refuses_receipt(client, monkeypatch, index):
    row = review(client)
    original = studio_export.replay_plan
    calls = 0

    def changed(*args):
        nonlocal calls
        result = original(*args)
        calls += 1
        if calls == index:
            result["plan"]["attempts"][0][-1] = 3
        return result

    monkeypatch.setattr(studio_export, "replay_plan", changed)
    with pytest.raises(ApiProblem) as error:
        read(client, row["blueprintId"])
    assert calls == index and error.value.code == "bike_practice_unavailable"


def test_never_reads_source_or_replays_after_rehearsal_receives_a_source(client, monkeypatch):
    row = review(client)
    store.add_source(client.app.state.database, row["blueprintId"], title="Fiction", text="Fake customer")
    monkeypatch.setattr(studio_export, "replay_plan", lambda *_: pytest.fail("stale scope"))
    with pytest.raises(ApiProblem) as error:
        read(client, row["blueprintId"])
    assert error.value.status == 409 and "customer" not in str(error.value)


@pytest.mark.parametrize("bad", ["expiry", "graph", "identity", "no_transaction"])
def test_version_and_snapshot_guards(client, monkeypatch, tmp_path, bad):
    from axiom import bike_scope
    row = review(client)
    if bad == "expiry":
        original = envelope.read_envelope
        monkeypatch.setattr(envelope, "read_envelope", lambda *a, **k: {
            **original(*a, **k), "expires_at": "2001-01-01T00:00:00Z"})
    elif bad == "graph":
        changed = tmp_path / "test.json"
        source = json.loads(bike_scope._BIKE.read_bytes())
        source["nodes"][0]["id"] = "NeverEchoThisSecret"
        changed.write_text(json.dumps(source), encoding="utf8")
        monkeypatch.setattr(bike_scope, "_BIKE", changed)
    elif bad == "identity":
        original = studio_export.replay_plan
        def swapped(*a, **k):
            result = original(*a, **k)
            monkeypatch.setattr(replay, "build_identity", lambda: ("e"*64, "a"*64))
            return result
        monkeypatch.setattr(studio_export, "replay_plan", swapped)
    with pytest.raises(ApiProblem) as error:
        if bad == "no_transaction":
            with client.app.state.database.connection() as tx:
                bike_scope.read_bike_scope(tx, blueprint_id=row["blueprintId"])
        else:
            read(client, row["blueprintId"])
    assert error.value.status in (409, 503) and "NeverEchoThisSecret" not in str(error.value)
