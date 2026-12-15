"""Policy /5 changes ordinary comparisons only; runner /8 ledger shapes stay fixed."""
import json
import subprocess

import pytest

from axiom import replay, store
from axiom.errors import ApiProblem


def serial(fixed):
    def c(key, family, **data):
        return dict(id=key, type="card", position=dict(x=0, y=0), data=dict(family=family, title=key, **data))
    def wire(a, b, resource=False):
        name = "resource" if resource else "volume"
        return dict(id=a+"-"+b, source=a, target=b, sourceHandle=name+"_out", targetHandle=name+"_in",
                    relation="uses_resource" if resource else "flows_to")
    return dict(schema_version=1, nodes=[
        c("d", "demand", requestedUnits=10000, unitLabel="order", decisionOwner="Shop",
          unitPriceCents=900719925475, promisedDays=2, buyerMaxDays=5),
        c("p", "process", resourceId="operator", batchSize=1, activeSeconds=1,
          setupSeconds=0, rateCentsPerHour=0, reworkBps=0, unitCents=0, repeatCents=0,
          setupCents=0, gates=[dict(id="proof_approved", state="pass", reviewer="Lead")]),
        c("r", "constraint", resourceId="operator", availableSeconds=10000),
        c("e", "economics", currency="CAD", perspective="shop", fixedWeeklyCents=fixed,
          variableBasis="known", variableCentsPerUnit=0),
    ], edges=[wire("d", "p"), wire("p", "e"), wire("r", "p", True)])


def test_ordinary_policy_changes_but_single_plan_identity_does_not():
    for engine in (replay.SERIAL_ENGINE, replay.ROUTED_ENGINE):
        assert store.policy_identity(engine)["policy_version"] == "axiom-run-policy/5"
        assert store._run_fingerprint(engine, "a", "{}", "b", "{}") != store._run_fingerprint(
            engine, "a", "{}", "b", "{}", policy="axiom-run-policy/4")
    for engine in replay.PLAN_ENGINES:
        assert store.policy_identity(engine)["policy_version"] == "axiom-run-policy/4"
        assert store._run_fingerprint(engine, "a", "{}", "b", "{}") == store._run_fingerprint(
            engine, "a", "{}", "b", "{}", policy="axiom-run-policy/4")


@pytest.mark.parametrize("key", ["comparison_policy", "archive_window_v5", "archive_v4"])
@pytest.mark.parametrize("field", ["contract", "output"])
def test_internal_policy_controls_never_accepted_from_a_submission(key, field):
    with pytest.raises(ApiProblem) as error:
        store.validate_run_request(replay.SERIAL_ENGINE, **{field: {key: "archive_v4"}})
    assert error.value.status == 422 and error.value.code == "unsupported_policy"
    assert error.value.details["field"] == f"{field}.{key}"


@pytest.mark.parametrize("suffix", ["", " axiom-run-policy/4", " axiom-run-policy/5 extra"])
def test_same_runner_without_compiled_current_capability_cannot_answer(tmp_path, monkeypatch, suffix):
    bundle = tmp_path / "old.mjs"
    bundle.write_bytes(b"old")
    monkeypatch.setattr(replay, "ARTIFACT", bundle)
    monkeypatch.setattr(replay, "_VERSION_CACHE", {})
    calls = []

    def old(args, **_):
        calls.append(args)
        return subprocess.CompletedProcess(args, 0, "axiom-replay/8 0123456789ab" + suffix, "")

    monkeypatch.setattr(replay.subprocess, "run", old)
    with pytest.raises(replay.ReplayStaleArtifact):
        replay.check_artifact()
    assert len(calls) == 1 and calls[0][-1] == "--version"


def test_frozen_serial_c05_keeps_the_exact_old_tie_but_no_new_freeze_can_claim_it():
    args = dict(baseline_graph=json.dumps(serial(9007)), candidate_graph=json.dumps(serial(9008)))
    # Captured before changing the runner at 8898a8ba. The old output said
    # tie even though the decimal strings in the hand-checked answers differ.
    current = replay.evaluate(**args)
    assert current["verdict"] == "left"
    assert replay.evaluate(baseline_graph=args["candidate_graph"],
                           candidate_graph=args["baseline_graph"])["verdict"] == "right"
    old = replay.evaluate(**args, _archive_comparison=True)
    assert old["verdict"] == "tie"
    assert replay.digest(old) == "edb0c3dd60a9d10e0d2dbdb41c3449d2d8f92a5f075bd73bb715f7cbeafda240"
    args.update(engine_version=replay.SERIAL_ENGINE, output=old, recorded_runner="axiom-replay/8")
    for n in (2, 3, 4):
        policy = f"axiom-run-policy/{n}"
        status, proof = replay.verify(**args, policy=policy)
        assert status == "verified" and proof["binding"]["policy"] == policy
    assert replay.verify(**args, policy="axiom-run-policy/5")[0] == "mismatch"


def test_routed_legacy_comparison_only_keeps_approval_under_the_archived_reader():
    from pathlib import Path
    fixture = Path(__file__).parents[2] / "fixtures/studio/ap.axiom.json"
    original = json.loads(fixture.read_text("utf-8"))["graph"]
    baseline = json.dumps(original)
    next(n for n in original["nodes"] if n["data"]["family"] == "demand")["data"]["decisionOwner"] = "Changed"
    args = dict(baseline_graph=baseline, candidate_graph=json.dumps(original), engine_version=replay.ROUTED_ENGINE)
    current = replay.evaluate(**args)
    assert current["comparable"] is False and current["verdict"] == "undetermined"
    assert current["reasons"] == ["The decision owners differ."]
    historical = replay.evaluate(**args, _archive_comparison=True)
    # Byte-for-byte semantic digest collected from the 8898a8ba runner.
    assert replay.digest(historical) == "2749145d1efc6be77c3bec97e4d69be59ab65f5a5d2a91181125d727fcd977fa"
    assert historical["comparable"] is True and historical["verdict"] == "right"
    for n in (2, 3, 4):
        assert replay.verify(**args, output=historical, recorded_runner="axiom-replay/8",
                             policy=f"axiom-run-policy/{n}")[0] == "verified"
    assert replay.verify(**args, output=historical, policy="axiom-run-policy/5")[0] == "mismatch"


def test_equal_serial_shapes_do_not_erase_saved_graph_version():
    old, new = serial(9007), serial(9007)
    new["schema_version"] = 2
    args = dict(baseline_graph=json.dumps(old), candidate_graph=json.dumps(new))
    current = replay.evaluate(**args)
    assert current["comparable"] is False and current["verdict"] == "undetermined"
    assert any("version" in s.lower() for s in current["reasons"])
    assert replay.evaluate(**args, _archive_comparison=True)["verdict"] == "tie"


def test_c04_relabeling_a_current_owner_mismatch_cannot_verify_as_archived(tmp_path):
    """Unlike empty boards, C04 really produced two different answers."""
    from axiom.db import Database
    from axiom.graph import GraphIn

    database = Database(tmp_path / "owner-policy.db")
    database.initialize()
    original, changed = serial(9007), serial(9007)
    changed["nodes"][0]["data"]["decisionOwner"] = "Different reviewer"
    project = store.create_blueprint(
        database, title="C04", mode="business", graph=GraphIn.model_validate(original)
    )
    branch = project["branch_id"]
    project_id = project["blueprint"]["id"]
    child = store.fork_branch(
        database, branch, child_id="br_owner", name="Fork",
        base_rev=0, graph=GraphIn.model_validate(changed),
    )
    terms = dict(
        baseline_branch_id=branch, baseline_rev=0, candidate_branch_id=child["id"],
        candidate_rev=0, metric="throughput", engine_version=replay.SERIAL_ENGINE,
        evidence_manifest=[],
    )
    preview = store.preview_decision_run(database, project_id, **terms)
    args = dict(
        baseline_graph=json.dumps(preview["baseline"]["graph"]),
        candidate_graph=json.dumps(preview["candidate"]["graph"]),
        baseline_name="Baseline", candidate_name="Fork",
    )
    labels = dict(baseline={"name": "Baseline", "rev": 0}, candidate={"name": "Fork", "rev": 0})
    archived = {**replay.evaluate(**args, _archive_comparison=True), **labels}
    current = {**replay.evaluate(**args), **labels}
    assert archived["comparable"] is True and archived["verdict"] == "tie"
    assert archived["reasons"] == []
    assert current["comparable"] is False and current["verdict"] == "undetermined"
    assert current["reasons"] == ["The decision owners differ."]
    run = store.create_decision_run(
        database, project_id, **terms, output=current,
        expected_input_fingerprint=preview["input_fingerprint"],
    )
    assert run["policy_version"] == "axiom-run-policy/5" and run["verification_status"] == "verified"
    # Merely changing the stored label cannot turn the new answer into an old one.
    with database.write() as connection:
        connection.execute(
            "UPDATE decision_runs SET policy_version=? WHERE id=?", ("axiom-run-policy/3", run["id"])
        )
    mismatch = store.replay_decision_run(database, run["id"])
    assert mismatch["verification_status"] == "mismatch"
    assert mismatch["output"]["reasons"] == current["reasons"]
    # Positive witness: the actual prior answer on the same snapshots still verifies.
    with database.write() as connection:
        connection.execute(
            "UPDATE decision_runs SET output_json=? WHERE id=?", (json.dumps(archived), run["id"])
        )
    genuine = store.replay_decision_run(database, run["id"])
    assert genuine["verification_status"] == "verified"
    assert genuine["output"]["reasons"] == []
    assert genuine["output"]["verdict"] == "tie"
