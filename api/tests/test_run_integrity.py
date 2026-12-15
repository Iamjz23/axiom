"""W1c: what a frozen run may name, how a runner failure is reported, and what
the run fingerprint treats as the same decision.

Expected values are written first from the handbook text (freeze exchange:
"Reject unknown units and unsupported execution policy", "Distinguish revision
conflict, missing resource, unsupported format and temporary runner failure",
"stable ordering of sets, preserve meaningful sequence"), not from what the code
happens to return.
"""

from __future__ import annotations

import json
import random
import subprocess
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from axiom import replay, store
from axiom.config import Settings
from axiom.db import Database
from axiom.errors import ApiProblem
from axiom.graph import GraphIn
from axiom.main import create_app


@pytest.fixture(autouse=True)
def _artifact_reports_the_pinned_version(monkeypatch):
    """These tests stand in for the runner process, so the version check (R3-1)
    must not depend on whichever artifact happens to be built. The stale-artifact
    tests below override it."""
    monkeypatch.setattr(replay, "artifact_version", lambda: replay.RUNNER_VERSION)


def _stand_in_bundle(tmp_path, monkeypatch):
    """A fake subprocess needs its own pinned bytes too, even before a local build."""
    artifact = tmp_path / "stand-in.mjs"
    artifact.write_text("// synthetic bundle", encoding="utf-8")
    monkeypatch.setattr(replay, "ARTIFACT", artifact)
    # These stand-ins return only the evaluation body; they do not implement
    # the real CLI's separate --version protocol or use its process cache.
    monkeypatch.setattr(replay, "artifact_hash", lambda: replay.build_identity()[1][:12])


def node(node_id: str, seconds: int = 60, x: float = 0, y: float = 0, **data) -> dict:
    return {
        "id": node_id,
        "type": "card",
        "position": {"x": x, "y": y},
        "data": {"family": "process", "title": node_id, "activeSeconds": seconds, **data},
    }


def edge(edge_id: str, source: str, target: str) -> dict:
    return {
        "id": edge_id,
        "source": source,
        "target": target,
        "sourceHandle": "volume_out",
        "targetHandle": "volume_in",
        "relation": "flows_to",
    }


def make_client(tmp_path: Path):
    client = TestClient(create_app(Settings.for_test(tmp_path)))
    created = client.post(
        "/api/blueprints",
        json={"title": "Integrity", "mode": "business", "graph": {"nodes": [], "edges": []}},
    )
    assert created.status_code == 201, created.text
    body = created.json()
    child = client.post(
        f"/api/branches/{body['branch_id']}/fork",
        json={"child_id": "br_child", "name": "Fork", "base_rev": 0},
    )
    assert child.status_code == 201, child.text
    return client, body["blueprint"]["id"], body["branch_id"], "br_child"


def run_body(baseline_id: str, child_id: str, **overrides) -> dict:
    body = {
        "baseline_branch_id": baseline_id,
        "baseline_rev": 0,
        "candidate_branch_id": child_id,
        "candidate_rev": 0,
        "metric": "throughput",
        "engine_version": "serial-week/1",
        "output": {"rows": [], "currency": "CAD", "requested_units": 6},
        "case_set": [6],
        # A typed (empty) manifest: an absent one is frozen as unverified.
        "evidence_manifest": [],
        # These tests are about the engine, the runner and the policy, not the stale
        # check; the fingerprint's own tests are in test_decision_runs.py (D-02).
        "legacy_unchecked": True,
    }
    body.update(overrides)
    return body


# --- D-10: the allowlist -------------------------------------------------------


@pytest.mark.parametrize(
    "overrides, field",
    [
        ({"engine_version": "serial-week/99"}, "engine_version"),
        ({"engine_version": "anything-at-all"}, "engine_version"),
        ({"output": {"currency": "EUR"}}, "output.currency"),
        ({"contract": {"currency": "XYZ"}}, "contract.currency"),
        ({"output": {"requested_units": -1}}, "output.requested_units"),
        ({"output": {"requested_units": 2.5}}, "output.requested_units"),
        ({"contract": {"requested_units": "six"}}, "contract.requested_units"),
        ({"case_set": [6, 10_001]}, "case_set[1]"),
        ({"contract": {"policy_id": "axiom-run-policy/1"}}, "contract.policy_id"),
        ({"output": {"projection_policy": "made-up/7"}}, "output.projection_policy"),
    ],
)
def test_an_unsupported_engine_unit_or_policy_is_a_422_naming_the_field(
    tmp_path, overrides, field
):
    client, blueprint_id, baseline_id, child_id = make_client(tmp_path)
    response = client.post(
        f"/api/blueprints/{blueprint_id}/decision-runs",
        json=run_body(baseline_id, child_id, **overrides),
    )
    assert response.status_code == 422, response.text
    body = response.json()
    assert body["details"]["field"] == field
    assert field in body["message"]
    # Nothing was recorded for a refused request.
    listed = client.get(f"/api/blueprints/{blueprint_id}/decision-runs").json()["items"]
    assert listed == []


def test_the_preview_applies_the_same_engine_allowlist(tmp_path):
    client, blueprint_id, baseline_id, child_id = make_client(tmp_path)
    body = run_body(baseline_id, child_id, engine_version="serial-week/2")
    for key in ("output", "legacy_unchecked"):
        body.pop(key)
    response = client.post(f"/api/blueprints/{blueprint_id}/decision-runs/preview", json=body)
    assert response.status_code == 422
    assert response.json()["details"]["field"] == "engine_version"


def test_a_routed_run_on_a_board_without_a_split_is_refused(tmp_path, monkeypatch):
    """W2a: routed-week/1 is replayable now (see test_routed_runs.py), so the
    guard moves from "never verified" to "the board must be a routed week"."""
    client, blueprint_id, baseline_id, child_id = make_client(tmp_path)
    monkeypatch.setattr(replay, "available", lambda: True)
    monkeypatch.setattr(replay, "evaluate", lambda **kwargs: {"verdict": "ready"})
    response = client.post(
        f"/api/blueprints/{blueprint_id}/decision-runs",
        json=run_body(
            baseline_id,
            child_id,
            engine_version="routed-week/1",
            output={"verdict": "ready"},
        ),
    )
    assert response.status_code == 422, response.text
    assert response.json()["code"] == "engine_board_mismatch"
    assert response.json()["details"]["field"] == "engine_version"
    assert client.get(f"/api/blueprints/{blueprint_id}/decision-runs").json()["items"] == []


def test_a_caller_cannot_claim_a_verified_label(tmp_path):
    client, blueprint_id, baseline_id, child_id = make_client(tmp_path)
    response = client.post(
        f"/api/blueprints/{blueprint_id}/decision-runs",
        json=run_body(baseline_id, child_id, verification_status="verified"),
    )
    assert response.status_code == 422


# --- D-11: four distinct failure classes ---------------------------------------


def test_each_failure_class_has_its_own_status_and_code(tmp_path, monkeypatch):
    client, blueprint_id, baseline_id, child_id = make_client(tmp_path)
    url = f"/api/blueprints/{blueprint_id}/decision-runs"

    # 404 missing resource
    missing = client.post(url, json=run_body(baseline_id, "br_nope"))
    assert (missing.status_code, missing.json()["code"]) == (404, "not_found")

    # 409 revision conflict
    conflict = client.post(url, json=run_body(baseline_id, child_id, baseline_rev=7))
    assert (conflict.status_code, conflict.json()["code"]) == (409, "revision_conflict")

    # 422 unsupported format
    unsupported = client.post(url, json=run_body(baseline_id, child_id, engine_version="x/1"))
    assert (unsupported.status_code, unsupported.json()["code"]) == (422, "unsupported_engine")

    # 503 runner failure
    _stand_in_bundle(tmp_path, monkeypatch)
    monkeypatch.setattr(replay, "available", lambda: True)

    def crash(*args, **kwargs):
        return subprocess.CompletedProcess(args, 1, "", "boom")

    monkeypatch.setattr(replay.subprocess, "run", crash)
    failed = client.post(url, json=run_body(baseline_id, child_id))
    assert failed.status_code == 503
    assert failed.json()["code"] == "replay_unavailable"
    assert failed.json()["details"]["retryable"] is True
    assert "Retry" in failed.json()["message"]


@pytest.mark.parametrize("failure", ["timeout", "crash", "garbage", "cannot_start"])
def test_a_runner_failure_persists_nothing_and_the_same_key_can_retry(
    tmp_path, monkeypatch, failure
):
    _stand_in_bundle(tmp_path, monkeypatch)
    client, blueprint_id, baseline_id, child_id = make_client(tmp_path)
    url = f"/api/blueprints/{blueprint_id}/decision-runs"
    body = run_body(baseline_id, child_id, request_key="retry-after-503")
    monkeypatch.setattr(replay, "available", lambda: True)

    def broken(args, **kwargs):
        if failure == "timeout":
            raise subprocess.TimeoutExpired(args, 20)
        if failure == "cannot_start":
            raise FileNotFoundError("node")
        if failure == "crash":
            return subprocess.CompletedProcess(args, 1, "", "TypeError: x")
        return subprocess.CompletedProcess(args, 0, "not json", "")

    monkeypatch.setattr(replay.subprocess, "run", broken)
    response = client.post(url, json=body)
    assert response.status_code == 503, response.text
    assert response.json()["code"] == "replay_unavailable"
    assert client.get(url).json()["items"] == []

    # The runner recovers: the very same request now succeeds and is verified or
    # mismatched on its merits, with no stale unverified row in the way.
    good = {"rows": [], "currency": "CAD", "requested_units": 6}
    monkeypatch.setattr(
        replay.subprocess,
        "run",
        lambda args, **kwargs: subprocess.CompletedProcess(
            args, 0, json.dumps(replay.semantic_output(good)), ""
        ),
    )
    retried = client.post(url, json={**body, "output": good})
    assert retried.status_code == 201, retried.text
    assert retried.json()["verification_status"] in {"verified", "mismatch"}
    assert len(client.get(url).json()["items"]) == 1


def test_a_runner_that_rejects_the_request_is_unsupported_not_unavailable(
    tmp_path, monkeypatch
):
    _stand_in_bundle(tmp_path, monkeypatch)
    client, blueprint_id, baseline_id, child_id = make_client(tmp_path)
    monkeypatch.setattr(replay, "available", lambda: True)
    monkeypatch.setattr(
        replay.subprocess,
        "run",
        lambda args, **kwargs: subprocess.CompletedProcess(args, 2, "", "needs both graphs"),
    )
    response = client.post(
        f"/api/blueprints/{blueprint_id}/decision-runs", json=run_body(baseline_id, child_id)
    )
    assert response.status_code == 422
    assert response.json()["code"] == "replay_unsupported_format"


def test_a_failed_recheck_never_downgrades_a_verified_run(tmp_path, monkeypatch):
    client, blueprint_id, baseline_id, child_id = make_client(tmp_path)
    output = {"rows": [], "currency": "CAD", "requested_units": 6}
    monkeypatch.setattr(replay, "available", lambda: True)
    monkeypatch.setattr(replay, "evaluate", lambda **kwargs: replay.semantic_output(output))
    run = client.post(
        f"/api/blueprints/{blueprint_id}/decision-runs",
        json=run_body(baseline_id, child_id, output=output),
    ).json()
    assert run["verification_status"] == "verified"

    def timeout(**kwargs):
        raise replay.ReplayUnavailable("the replay timed out")

    monkeypatch.setattr(replay, "evaluate", timeout)
    again = client.post(f"/api/decision-runs/{run['id']}/replay")
    assert again.status_code == 503
    assert again.json()["code"] == "replay_unavailable"
    kept = client.get(f"/api/blueprints/{blueprint_id}/decision-runs").json()["items"][0]
    assert kept["verification_status"] == "verified"


# --- D-12: semantic digest ------------------------------------------------------


def _digest(nodes: list[dict], edges: list[dict], policy: str = store.POLICY_VERSION) -> str:
    graph = json.dumps({"schema_version": 1, "nodes": nodes, "edges": edges})
    return store._run_fingerprint(  # noqa: SLF001
        "serial-week/1", "a", graph, "b", graph, metric="throughput", policy=policy
    )


def test_node_edge_order_and_position_never_change_the_digest_but_values_do():
    rng = random.Random(20261209)
    nodes = [node(f"n{i}", 60 + i, x=i, y=i) for i in range(8)]
    edges = [edge(f"e{i}", f"n{i}", f"n{i + 1}") for i in range(7)]
    expected = _digest(nodes, edges)
    for _ in range(40):
        shuffled_nodes = [
            {**item, "position": {"x": rng.uniform(-500, 500), "y": rng.uniform(-500, 500)}}
            for item in rng.sample(nodes, len(nodes))
        ]
        shuffled_edges = rng.sample(edges, len(edges))
        assert _digest(shuffled_nodes, shuffled_edges) == expected
    # A numeric field change is a different decision, in whichever position.
    for index in range(len(nodes)):
        changed = [dict(item) for item in nodes]
        changed[index] = node(f"n{index}", 61 + index, x=index, y=index)
        assert _digest(rng.sample(changed, len(changed)), edges) != expected
    # So is a different edge set.
    assert _digest(nodes, edges[:-1]) != expected


def test_a_sequence_inside_a_card_keeps_its_meaning():
    """Gates and scenarios are ordered lists; permuting them is an edit."""
    first = node("a", gates=[{"id": "g1"}, {"id": "g2"}])
    second = node("a", gates=[{"id": "g2"}, {"id": "g1"}])
    assert _digest([first], []) != _digest([second], [])


def test_an_earlier_policy_keeps_its_own_algorithm_and_old_runs_stay_verifiable(tmp_path):
    """/2 hashed set order; a run frozen under /2 must still re-derive its digest."""
    nodes = [node("b"), node("a")]
    assert _digest(nodes, [], "axiom-run-policy/2") != _digest(
        list(reversed(nodes)), [], "axiom-run-policy/2"
    )
    assert _digest(nodes, [], "axiom-run-policy/2") != _digest(nodes, [])

    database = Database(tmp_path / "old.db")
    database.initialize()
    created = store.create_blueprint(
        database,
        title="Old",
        mode="business",
        graph=GraphIn(nodes=[node("b"), node("a")], edges=[]),
    )
    blueprint_id, baseline_id = created["blueprint"]["id"], created["branch_id"]
    child = store.fork_branch(database, baseline_id, child_id="br_c", name="C", base_rev=0)
    run = store.create_decision_run(
        database,
        blueprint_id,
        baseline_branch_id=baseline_id,
        baseline_rev=0,
        candidate_branch_id=child["id"],
        candidate_rev=0,
        metric="throughput",
        engine_version="serial-week/1",
        output={},
        request_key="old-policy-run",
        legacy_unchecked=True,
    )
    # Rewrite the row as a run frozen before the change: /2 policy, /2 digest.
    with database.connection() as connection:
        row = connection.execute("SELECT * FROM decision_runs WHERE id=?", (run["id"],)).fetchone()
        old_digest = store._run_fingerprint(  # noqa: SLF001
            row["engine_version"],
            row["baseline_branch_id"],
            row["baseline_snapshot_json"],
            row["candidate_branch_id"],
            row["candidate_snapshot_json"],
            metric=row["metric"],
            policy="axiom-run-policy/2",
        )
    with database.write() as connection:
        connection.execute(
            "UPDATE decision_runs SET policy_version=?, input_fingerprint=? WHERE id=?",
            ("axiom-run-policy/2", old_digest, run["id"]),
        )
    assert old_digest != run["input_fingerprint"]
    with database.connection() as connection:
        row = connection.execute("SELECT * FROM decision_runs WHERE id=?", (run["id"],)).fetchone()
    assert store.recompute_run_fingerprint(row) == old_digest

    # A retry that carries the NEW digest of the same stored inputs still names
    # this run instead of conflicting.
    again = store.create_decision_run(
        database,
        blueprint_id,
        baseline_branch_id=baseline_id,
        baseline_rev=0,
        candidate_branch_id=child["id"],
        candidate_rev=0,
        metric="throughput",
        engine_version="serial-week/1",
        output={},
        request_key="old-policy-run",
        expected_input_fingerprint=run["input_fingerprint"],
    )
    assert again["id"] == run["id"]
    assert again["policy_version"] == "axiom-run-policy/2"
    with pytest.raises(ApiProblem) as conflict:
        store.create_decision_run(
            database,
            blueprint_id,
            baseline_branch_id=baseline_id,
            baseline_rev=0,
            candidate_branch_id=child["id"],
            candidate_rev=0,
            metric="throughput",
            engine_version="serial-week/1",
            output={},
            request_key="old-policy-run",
            expected_input_fingerprint="0" * 64,
        )
    assert conflict.value.code == "idempotency_conflict"


def test_a_recheck_reports_whether_the_recorded_digest_still_follows(tmp_path, monkeypatch):
    client, blueprint_id, baseline_id, child_id = make_client(tmp_path)
    monkeypatch.setattr(replay, "available", lambda: False)
    run = client.post(
        f"/api/blueprints/{blueprint_id}/decision-runs", json=run_body(baseline_id, child_id)
    ).json()
    # R4-1: a recheck needs a runner (no runner is a 503, tested above); the digest
    # question is about the stored snapshots, so any answer will do here.
    monkeypatch.setattr(replay, "available", lambda: True)
    monkeypatch.setattr(replay, "evaluate", lambda **kwargs: {})
    rechecked = client.post(f"/api/decision-runs/{run['id']}/replay").json()
    assert rechecked["verification"]["input_fingerprint_matches"] is True


# --- R3-1: a built artifact of another version is a 503, never a mismatch ---------


def test_a_stale_artifact_is_a_503_naming_both_versions_and_writes_nothing(
    tmp_path, monkeypatch
):
    _stand_in_bundle(tmp_path, monkeypatch)
    client, blueprint_id, baseline_id, child_id = make_client(tmp_path)
    url = f"/api/blueprints/{blueprint_id}/decision-runs"
    monkeypatch.setattr(replay, "available", lambda: True)
    monkeypatch.setattr(replay, "artifact_version", lambda: "axiom-replay/1")
    ran = []
    monkeypatch.setattr(
        replay.subprocess, "run", lambda args, **kwargs: ran.append(args) or None
    )
    response = client.post(url, json=run_body(baseline_id, child_id, request_key="stale-key-1"))
    assert response.status_code == 503, response.text
    body = response.json()
    assert body["code"] == "replay_unavailable"
    assert f"artifact version axiom-replay/1, expected {replay.RUNNER_VERSION}" in body["message"]
    assert body["details"]["artifact_version"] == "axiom-replay/1"
    assert body["details"]["expected_version"] == replay.RUNNER_VERSION == "axiom-replay/8"
    assert body["details"]["retryable"] is False
    assert ran == []  # the stale bundle never evaluated anything
    assert client.get(url).json()["items"] == []

    # Rebuilt: the same request key now succeeds.
    monkeypatch.setattr(replay, "artifact_version", lambda: replay.RUNNER_VERSION)
    good = {"rows": [], "currency": "CAD", "requested_units": 6}
    monkeypatch.setattr(replay, "evaluate", lambda **kwargs: replay.semantic_output(good))
    retried = client.post(
        url, json=run_body(baseline_id, child_id, request_key="stale-key-1", output=good)
    )
    assert retried.status_code == 201, retried.text
    assert retried.json()["verification_status"] == "verified"


def test_a_stale_artifact_does_not_downgrade_a_verified_run_on_recheck(tmp_path, monkeypatch):
    client, blueprint_id, baseline_id, child_id = make_client(tmp_path)
    output = {"rows": [], "currency": "CAD", "requested_units": 6}
    monkeypatch.setattr(replay, "available", lambda: True)
    monkeypatch.setattr(replay, "evaluate", lambda **kwargs: replay.semantic_output(output))
    run = client.post(
        f"/api/blueprints/{blueprint_id}/decision-runs",
        json=run_body(baseline_id, child_id, output=output),
    ).json()
    assert run["verification_status"] == "verified"
    monkeypatch.undo()
    _stand_in_bundle(tmp_path, monkeypatch)
    monkeypatch.setattr(replay, "available", lambda: True)
    monkeypatch.setattr(replay, "artifact_version", lambda: "unversioned")
    again = client.post(f"/api/decision-runs/{run['id']}/replay")
    assert again.status_code == 503
    assert "artifact version unversioned" in again.json()["message"]
    kept = client.get(f"/api/blueprints/{blueprint_id}/decision-runs").json()["items"][0]
    assert kept["verification_status"] == "verified"


def test_a_missing_runner_on_recheck_is_a_503_and_never_downgrades_a_verified_run(
    tmp_path, monkeypatch
):
    """R4-1: no runner at recheck is a refusal, not `historical_unverified`."""
    client, blueprint_id, baseline_id, child_id = make_client(tmp_path)
    output = {"rows": [], "currency": "CAD", "requested_units": 6}
    monkeypatch.setattr(replay, "available", lambda: True)
    monkeypatch.setattr(replay, "evaluate", lambda **kwargs: replay.semantic_output(output))
    run = client.post(
        f"/api/blueprints/{blueprint_id}/decision-runs",
        json=run_body(baseline_id, child_id, output=output),
    ).json()
    assert run["verification_status"] == "verified"
    monkeypatch.setattr(replay, "available", lambda: False)
    again = client.post(f"/api/decision-runs/{run['id']}/replay")
    assert again.status_code == 503
    assert again.json()["code"] == "replay_unavailable"
    kept = client.get(f"/api/blueprints/{blueprint_id}/decision-runs").json()["items"][0]
    assert kept["verification_status"] == "verified"
    assert kept["verification"] == run["verification"]


def test_a_mismatch_on_recheck_keeps_the_earlier_verified_event_in_history(tmp_path, monkeypatch):
    """R4-1: a genuine disagreement is a new event; the earlier match stays readable."""
    client, blueprint_id, baseline_id, child_id = make_client(tmp_path)
    output = {"rows": [], "currency": "CAD", "requested_units": 6}
    monkeypatch.setattr(replay, "available", lambda: True)
    monkeypatch.setattr(replay, "evaluate", lambda **kwargs: replay.semantic_output(output))
    run = client.post(
        f"/api/blueprints/{blueprint_id}/decision-runs",
        json=run_body(baseline_id, child_id, output=output),
    ).json()
    monkeypatch.setattr(
        replay,
        "evaluate",
        lambda **kwargs: {**replay.semantic_output(output), "requested_units": 7},
    )
    rechecked = client.post(f"/api/decision-runs/{run['id']}/replay").json()
    assert rechecked["verification_status"] == "mismatch"
    history = rechecked["verification"]["history"]
    assert [entry["status"] for entry in history] == ["verified"]
    assert history[0]["output_digest"] == run["verification"]["output_digest"]
    # A third check that agrees again adds a second entry; nothing is erased.
    monkeypatch.setattr(replay, "evaluate", lambda **kwargs: replay.semantic_output(output))
    third = client.post(f"/api/decision-runs/{run['id']}/replay").json()
    assert third["verification_status"] == "verified"
    assert [entry["status"] for entry in third["verification"]["history"]] == [
        "verified",
        "mismatch",
    ]


def test_the_version_is_read_from_the_artifact_and_cached_per_build(monkeypatch, tmp_path):
    artifact = tmp_path / "replay.mjs"
    artifact.write_text("// built", encoding="utf-8")
    monkeypatch.undo()  # drop the autouse stub so the real function runs
    monkeypatch.setattr(replay, "ARTIFACT", artifact)
    monkeypatch.setattr(replay, "_VERSION_CACHE", {})
    calls = []

    def fake(args, **kwargs):
        calls.append(args)
        return subprocess.CompletedProcess(args, 0, "axiom-replay/1\n", "")

    monkeypatch.setattr(replay.subprocess, "run", fake)
    assert replay.artifact_version() == "axiom-replay/1"
    assert replay.artifact_version() == "axiom-replay/1"
    assert len(calls) == 1 and calls[0][-1] == "--version"
    with pytest.raises(replay.ReplayStaleArtifact):
        replay.check_artifact()
    artifact.write_text("// rebuilt with more bytes", encoding="utf-8")
    monkeypatch.setattr(
        replay.subprocess,
        "run",
        lambda args, **kwargs: subprocess.CompletedProcess(args, 0, replay.RUNNER_VERSION + " 0123456789ab axiom-run-policy/5", ""),
    )
    replay.check_artifact()  # a rebuild is noticed


def test_the_bundle_hash_is_read_from_the_version_line_and_recorded_with_a_verification(
    monkeypatch, tmp_path
):
    """R4-7: `--version` prints "<version> <hash>"; the version is checked, the hash recorded."""
    artifact = tmp_path / "replay.mjs"
    artifact.write_text("// built", encoding="utf-8")
    monkeypatch.undo()
    monkeypatch.setattr(replay, "ARTIFACT", artifact)
    monkeypatch.setattr(replay, "_VERSION_CACHE", {})
    line = f"{replay.RUNNER_VERSION} 0123456789ab axiom-run-policy/5\n"
    monkeypatch.setattr(
        replay.subprocess,
        "run",
        lambda args, **kwargs: subprocess.CompletedProcess(args, 0, line, ""),
    )
    assert replay.artifact_version() == replay.RUNNER_VERSION
    assert replay.artifact_hash() == "0123456789ab"
    replay.check_artifact()  # the hash does not disturb the version check
    # A runner from before the hash prints the version alone: no hash, no failure.
    monkeypatch.setattr(replay, "_VERSION_CACHE", {})
    monkeypatch.setattr(
        replay.subprocess,
        "run",
        lambda args, **kwargs: subprocess.CompletedProcess(args, 0, replay.RUNNER_VERSION, ""),
    )
    assert replay.artifact_hash() is None


def test_a_verification_records_which_bundle_answered(tmp_path, monkeypatch):
    client, blueprint_id, baseline_id, child_id = make_client(tmp_path)
    output = {"rows": [], "currency": "CAD", "requested_units": 6}
    monkeypatch.setattr(replay, "available", lambda: True)
    monkeypatch.setattr(replay, "artifact_hash", lambda: "0123456789ab")
    monkeypatch.setattr(replay, "evaluate", lambda **kwargs: replay.semantic_output(output))
    run = client.post(
        f"/api/blueprints/{blueprint_id}/decision-runs",
        json=run_body(baseline_id, child_id, output=output),
    ).json()
    assert run["verification"]["runner_hash"] == "0123456789ab"
    rechecked = client.post(f"/api/decision-runs/{run['id']}/replay").json()
    assert rechecked["verification"]["runner_hash"] == "0123456789ab"
    assert rechecked["verification"]["history"][0]["runner_hash"] == "0123456789ab"


def test_the_built_artifact_reports_the_version_the_api_pins(monkeypatch):
    monkeypatch.undo()  # Exercise the real CLI rather than the autouse version stub.
    if not replay.available():
        pytest.skip("the replay bundle is not built (npm run build:replay in web/)")
    replay._VERSION_CACHE.clear()
    assert replay.artifact_version() == replay.RUNNER_VERSION
