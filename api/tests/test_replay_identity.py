"""E03: receipts name the two actual executables, exact ordered inputs and policy."""

from __future__ import annotations

import hashlib
import json
import os
import subprocess

import pytest

from axiom import replay


def byte_swap(path):
    before = path.stat()
    raw = path.read_bytes()
    path.write_bytes(bytes([raw[0] ^ 1]) + raw[1:])
    os.utime(path, ns=(before.st_atime_ns, before.st_mtime_ns))
    assert path.stat().st_size == before.st_size
    assert path.stat().st_mtime_ns == before.st_mtime_ns


@pytest.fixture
def binaries(tmp_path, monkeypatch):
    """Independent synthetic files; never edit or execute the installed bundle."""
    runner, bundle = tmp_path / "wrapper.mjs", tmp_path / "replay.mjs"
    runner.write_bytes(b"fixture wrapper")
    bundle.write_bytes(b"fixture bundle")
    monkeypatch.setattr(replay, "RUNNER", runner)
    monkeypatch.setattr(replay, "ARTIFACT", bundle)
    monkeypatch.setattr(replay, "node_executable", lambda: "node")
    monkeypatch.setattr(replay, "_VERSION_CACHE", {})
    return runner, bundle


def hashed(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


def answer(args, version=replay.RUNNER_VERSION, payload=None):
    text = version + " " + hashed(replay.ARTIFACT)[:12] + " axiom-run-policy/5" if args[-1] == "--version" else json.dumps(
        payload if payload is not None else {"verdict": "same"}
    )
    return subprocess.CompletedProcess(args, 0, text, "")


def request(**fields):
    return dict(
        baseline_graph='{"schema_version":1,"nodes":[],"edges":[]}',
        candidate_graph='{"schema_version":2,"nodes":[{"id":"PRIVATE_UNIT"}],"edges":[]}',
        output={"verdict": "same"}, policy="axiom-run-policy/4",
    ) | fields


@pytest.mark.parametrize("which", [0, 1], ids=["wrapper", "bundle"])
def test_rebuild_with_identical_size_and_timestamp_cannot_reuse_an_old_identity(
    monkeypatch, binaries, which,
):
    checks = []

    def run(args, **_):
        checks.append(args[-1])
        return answer(args, replay.RUNNER_VERSION if len(checks) == 1 else "axiom-replay/1")

    monkeypatch.setattr(replay.subprocess, "run", run)
    replay.check_artifact()
    replay.check_artifact()
    assert checks == ["--version"]
    byte_swap(binaries[which])
    with pytest.raises(replay.ReplayStaleArtifact):
        replay.check_artifact()
    assert checks == ["--version", "--version"]


@pytest.mark.parametrize("which", [0, 1], ids=["wrapper", "bundle"])
@pytest.mark.parametrize("phase", ["probe", "evaluation"])
def test_midflight_rebuild_is_retryable_not_verified_or_mismatched(
    monkeypatch, binaries, which, phase,
):
    changed = False

    def run(args, **_):
        nonlocal changed
        value = answer(args)
        if not changed and (args[-1] == "--version") == (phase == "probe"):
            byte_swap(binaries[which])
            changed = True
        return value

    monkeypatch.setattr(replay.subprocess, "run", run)
    with pytest.raises(replay.ReplayUnavailable):
        replay.verify(**request())
    assert changed
    status, evidence = replay.verify(**request())
    assert status == "verified"
    assert evidence["binding"]["bundle_sha256"] == hashed(binaries[1])
    assert evidence["binding"]["wrapper_sha256"] == hashed(binaries[0])


def test_receipt_names_exact_graphs_bundle_policy_and_output_without_user_strings(monkeypatch, binaries):
    monkeypatch.setattr(replay.subprocess, "run", lambda args, **_: answer(args))
    arguments = request()
    status, evidence = replay.verify(**arguments)
    assert status == "verified"
    binding = evidence["binding"]
    assert binding == {
        "version": "replay-binding/1", "runner": replay.RUNNER_VERSION,
        "engine": replay.SERIAL_ENGINE, "policy": arguments["policy"],
        "canonical": "sorted-json-utf8/1", "semantic": "semantic-keys/1",
        "baseline_schema": 1, "candidate_schema": 2,
        "bundle_sha256": hashed(binaries[1]), "wrapper_sha256": hashed(binaries[0]),
        "baseline_sha256": replay.digest(json.loads(arguments["baseline_graph"])),
        "candidate_sha256": replay.digest(json.loads(arguments["candidate_graph"])),
        "semantic_keys_sha256": replay.digest(sorted(replay.semantic_output({}, replay.SERIAL_ENGINE, arguments["policy"]))),
        "result_sha256": evidence["replay_digest"],
    }
    assert "PRIVATE_UNIT" not in json.dumps(evidence)
    assert evidence["runner_hash"] == binding["bundle_sha256"][:12]
    reordered = '{"edges":[],"nodes":[{"id":"PRIVATE_UNIT"}],"schema_version":2}'
    assert replay.verify(**request(candidate_graph=reordered))[1]["binding"] == binding
    first = '{"rows":[{"id":"A"},{"id":"B"}]}'
    second = '{"rows":[{"id":"B"},{"id":"A"}]}'
    assert (replay.verify(**request(candidate_graph=first))[1]["binding"]["candidate_sha256"]
            != replay.verify(**request(candidate_graph=second))[1]["binding"]["candidate_sha256"])
    status, mismatch = replay.verify(**request(output={"verdict": "tampered"}))
    assert status == "mismatch" and mismatch["binding"] == binding
    assert mismatch["output_digest"] != mismatch["binding"]["result_sha256"]
    older = replay.verify(**request(policy="axiom-run-policy/3"))[1]["binding"]
    assert older["semantic_keys_sha256"] != binding["semantic_keys_sha256"]


def test_missing_build_and_unsupported_input_never_gain_a_binding(monkeypatch, binaries):
    def unsupported(args, **_):
        if args[-1] == "--version":
            return answer(args)
        return subprocess.CompletedProcess(args, 2, "", "unsupported test input")

    monkeypatch.setattr(replay.subprocess, "run", unsupported)
    with pytest.raises(replay.ReplayUnsupported):
        replay.verify(**request())
    monkeypatch.setattr(replay, "ARTIFACT", binaries[1].with_name("not-built.mjs"))
    status, evidence = replay.verify(**request())
    assert status == "historical_unverified" and "binding" not in evidence


def test_real_ledger_round_trip_keeps_full_identity_and_preserves_earlier_proof(tmp_path):
    from axiom import store
    from axiom.db import Database
    from axiom.graph import GraphIn

    if not replay.available():
        pytest.skip("build the real replay bundle first")
    database = Database(tmp_path / "scope.db")
    database.initialize()
    raw = json.loads((replay.ROOT / "fixtures/studio/ap.axiom.json").read_bytes())["graph"]
    parent = store.create_blueprint(database, title="Rehearsal", mode="business", graph=GraphIn.model_validate(raw))
    bp, branch = parent["blueprint"]["id"], parent["branch_id"]
    child = store.fork_branch(database, branch, child_id="br_binding", name="Candidate", base_rev=0)
    args = dict(
        baseline_branch_id=branch, baseline_rev=0, candidate_branch_id=child["id"],
        candidate_rev=0, engine_version=replay.ROUTED_ENGINE, metric="throughput", evidence_manifest=[],
    )
    preview = store.preview_decision_run(database, bp, **args)
    baseline, candidate = (preview[key]["graph"] for key in ("baseline", "candidate"))
    ledger = replay.evaluate(
        baseline_graph=json.dumps(baseline), candidate_graph=json.dumps(candidate),
        baseline_name="Original", candidate_name="Candidate", engine_version=replay.ROUTED_ENGINE,
    )
    assert ledger["ledgers"]["candidate"]["ledger"]["completed"] == 9
    output = {**ledger, "baseline": {"name": "Original", "rev": 0}, "candidate": {"name": "Candidate", "rev": 0}}
    row = store.create_decision_run(
        database, bp, **args, output=output, expected_input_fingerprint=preview["input_fingerprint"],
    )
    assert row["verification_status"] == "verified"
    proof = row["verification"]["binding"]
    assert proof["runner"] == replay.RUNNER_VERSION and proof["engine"] == replay.ROUTED_ENGINE
    assert proof["baseline_sha256"] == replay.digest(baseline)
    assert proof["candidate_sha256"] == replay.digest(candidate)
    assert proof["bundle_sha256"] == hashed(replay.ARTIFACT)
    assert proof["wrapper_sha256"] == hashed(replay.RUNNER)
    assert proof["result_sha256"] == row["verification"]["output_digest"]
    assert proof["policy"] == row["policy_version"]
    refreshed = store.replay_decision_run(database, row["id"])
    assert refreshed["verification_status"] == "verified"
    assert refreshed["verification"]["binding"] == refreshed["verification"]["history"][0]["binding"] == proof


def test_a_misreported_build_hash_must_not_receive_verification(monkeypatch, binaries):
    def wrong(args, **_):
        if args[-1] == "--version":
            return subprocess.CompletedProcess(args, 0, replay.RUNNER_VERSION + " " + "0" * 12 + " axiom-run-policy/5", "")
        return answer(args)

    monkeypatch.setattr(replay.subprocess, "run", wrong)
    with pytest.raises(replay.ReplayUnavailable):
        replay.verify(**request())


def test_unreadable_output_never_mints_an_empty_proof(monkeypatch, binaries):
    monkeypatch.setattr(replay.subprocess, "run", lambda args, **_: answer(args, payload=[]))
    with pytest.raises(replay.ReplayUnavailable):
        replay.verify(**request())
