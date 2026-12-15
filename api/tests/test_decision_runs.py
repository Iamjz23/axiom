"""A published comparison is a frozen run, not a live re-render."""

from __future__ import annotations

import tempfile
from pathlib import Path

import pytest

from axiom import store
from axiom.db import Database
from axiom.errors import ApiProblem
from axiom.graph import GraphIn


def make_db(tmp_path: Path) -> tuple[Database, str, str, str]:
    database = Database(tmp_path / "runs.db")
    database.initialize()
    created = store.create_blueprint(
        database, title="Freeze check", mode="business", graph=GraphIn(nodes=[], edges=[])
    )
    blueprint_id = created["blueprint"]["id"]
    baseline_id = created["branch_id"]
    child = store.fork_branch(
        database, baseline_id, child_id="br_child", name="Fork", base_rev=0
    )
    return database, blueprint_id, baseline_id, child["id"]


def test_a_run_records_both_revisions_and_its_output(tmp_path):
    database, blueprint_id, baseline_id, child_id = make_db(tmp_path)
    run = store.create_decision_run(
        database,
        blueprint_id,
        baseline_branch_id=baseline_id,
        baseline_rev=0,
        candidate_branch_id=child_id,
        candidate_rev=0,
        metric="weekly_contribution_delta",
        engine_version="serial-week/1",
        output={"rows": [{"units": 6, "delta": 1200}], "verdict": "ready"},
        legacy_unchecked=True,
    )
    assert run["id"].startswith("run_")
    assert run["output"]["verdict"] == "ready"
    assert run["baseline_rev"] == 0
    listed = store.list_decision_runs(database, blueprint_id)["items"]
    assert [item["id"] for item in listed] == [run["id"]]


def test_a_stale_revision_cannot_be_frozen(tmp_path):
    database, blueprint_id, baseline_id, child_id = make_db(tmp_path)
    store.save_branch(database, baseline_id, 0, GraphIn(nodes=[], edges=[]))
    with pytest.raises(ApiProblem) as error:
        store.create_decision_run(
            database,
            blueprint_id,
            baseline_branch_id=baseline_id,
            baseline_rev=0,
            candidate_branch_id=child_id,
            candidate_rev=0,
            metric="contribution",
            engine_version="serial-week/1",
            output={},
            legacy_unchecked=True,
        )
    assert error.value.status == 409
    assert "Recompute" in error.value.message


def test_a_branch_from_another_blueprint_is_refused(tmp_path):
    database, blueprint_id, baseline_id, _ = make_db(tmp_path)
    other = store.create_blueprint(
        database, title="Elsewhere", mode="business", graph=GraphIn(nodes=[], edges=[])
    )
    with pytest.raises(ApiProblem) as error:
        store.create_decision_run(
            database,
            blueprint_id,
            baseline_branch_id=baseline_id,
            baseline_rev=0,
            candidate_branch_id=other["branch_id"],
            candidate_rev=0,
            metric="contribution",
            engine_version="serial-week/1",
            output={},
            legacy_unchecked=True,
        )
    assert error.value.status == 404

def test_a_frozen_run_keeps_the_inputs_a_later_save_overwrites(tmp_path):
    """Handbook 4: capturing branch_id + rev cannot reproduce an overwritten graph.

    The run copies both canonical snapshots, its contract, its case set, its
    evidence manifest and a fingerprint, so re-reading the run after a later edit
    still shows what was compared.
    """
    database, blueprint_id, baseline_id, child_id = make_db(tmp_path)
    run = store.create_decision_run(
        database,
        blueprint_id,
        baseline_branch_id=baseline_id,
        baseline_rev=0,
        candidate_branch_id=child_id,
        candidate_rev=0,
        metric="throughput",
        engine_version="serial-week/1",
        output={"rows": [{"units": 20, "delta": -1}]},
        contract={"metric": "throughput", "owner": "AP lead"},
        evidence_manifest=[{"id": "evidence-1", "review": "supported"}],
        case_set=[20],
        legacy_unchecked=True,
    )
    assert run["baseline_snapshot"] == {"schema_version": 1, "nodes": [], "edges": []}
    assert run["contract"] == {"metric": "throughput", "owner": "AP lead"}
    assert run["evidence_manifest"] == [{"id": "evidence-1", "review": "supported"}]
    assert run["case_set"] == [20]
    assert run["policy_version"] == store.POLICY_VERSION
    assert len(run["input_fingerprint"] or "") == 64

    # A later save advances the branch revision and rewrites its graph.
    node = {
        "id": "step-1",
        "type": "card",
        "position": {"x": 0, "y": 0},
        "data": {"family": "process", "title": "Later edit", "activeSeconds": 60},
    }
    store.save_branch(database, child_id, 0, GraphIn(nodes=[node], edges=[]))
    reread = store.list_decision_runs(database, blueprint_id)["items"][0]
    assert reread["candidate_snapshot"] == {"schema_version": 1, "nodes": [], "edges": []}
    assert reread["candidate_snapshot"] != store.get_branch(database, child_id)["graph"]
    assert reread["input_fingerprint"] == run["input_fingerprint"]


def test_the_fingerprint_separates_two_different_inputs(tmp_path):
    database, blueprint_id, baseline_id, child_id = make_db(tmp_path)
    common = dict(
        baseline_branch_id=baseline_id,
        baseline_rev=0,
        candidate_branch_id=child_id,
        candidate_rev=0,
        metric="throughput",
        engine_version="serial-week/1",
        output={},
    )
    first = store.create_decision_run(database, blueprint_id, **common, legacy_unchecked=True)
    store.save_branch(
        database, child_id, 0, GraphIn(nodes=[
            {
                "id": "step-1",
                "type": "card",
                "position": {"x": 0, "y": 0},
                "data": {"family": "process", "title": "Changed", "activeSeconds": 120},
            }
        ], edges=[]),
    )
    second = store.create_decision_run(
        database, blueprint_id, **{**common, "candidate_rev": 1},
        legacy_unchecked=True,
    )
    assert first["input_fingerprint"] != second["input_fingerprint"]
def test_a_card_move_does_not_change_the_semantic_fingerprint(tmp_path):
    """Handbook 4: "Branch layout positions can change independently of the
    semantic fingerprint." Dragging a card is not a different decision."""
    database, blueprint_id, baseline_id, child_id = make_db(tmp_path)
    step = {
        "id": "step-1",
        "type": "card",
        "position": {"x": 0, "y": 0},
        "data": {"family": "process", "title": "Match receipt", "activeSeconds": 480},
    }
    store.save_branch(database, child_id, 0, GraphIn(nodes=[step], edges=[]))
    common = dict(
        baseline_branch_id=baseline_id,
        baseline_rev=0,
        candidate_branch_id=child_id,
        metric="throughput",
        engine_version="serial-week/1",
        output={},
    )
    first = store.create_decision_run(database, blueprint_id, candidate_rev=1, **common, legacy_unchecked=True)
    moved = {**step, "position": {"x": 420, "y": 260}}
    store.save_branch(database, child_id, 1, GraphIn(nodes=[moved], edges=[]))
    second = store.create_decision_run(database, blueprint_id, candidate_rev=2, **common, legacy_unchecked=True)
    assert second["input_fingerprint"] == first["input_fingerprint"]
    # The snapshot still records where the card was, so the run is reproducible.
    assert first["candidate_snapshot"]["nodes"][0]["position"] == {"x": 0, "y": 0}


def test_the_fingerprint_covers_contract_evidence_and_cases(tmp_path):
    """Handbook 4: "Fingerprint the normalized values, units, gate identities,
    scope, authority and engine version." Two runs whose contract, evidence
    manifest or case set differ can reach different verdicts, so they are not the
    same comparison and must not share a fingerprint."""
    database, blueprint_id, baseline_id, child_id = make_db(tmp_path)
    # Real sources: the manifest is resolved against the notebook's own records.
    first = store.add_source(database, blueprint_id, title="Note one", text="one", source_key="k1")
    second = store.add_source(database, blueprint_id, title="Note two", text="two", source_key="k2")

    def pin(source: dict) -> list[dict]:
        return [{"kind": "source", "id": source["id"], "version": source["version"]}]

    def freeze(**overrides):
        payload = dict(
            baseline_branch_id=baseline_id,
            baseline_rev=0,
            candidate_branch_id=child_id,
            candidate_rev=0,
            metric="weekly_contribution_delta",
            engine_version="serial-week/1",
            output={"verdict": "check_first"},
            contract={"owner": "Shop owner", "stop": "late delivery"},
            evidence_manifest=pin(first),
            case_set=[6, 8, 10],
        )
        payload.update(overrides)
        return store.create_decision_run(database, blueprint_id, **payload, legacy_unchecked=True)

    base = freeze()
    assert freeze()["input_fingerprint"] == base["input_fingerprint"]
    assert freeze(contract={"owner": "AP lead", "stop": "late delivery"})["input_fingerprint"] != base["input_fingerprint"]
    assert freeze(evidence_manifest=pin(second))["input_fingerprint"] != base["input_fingerprint"]
    assert freeze(case_set=[6, 8, 12])["input_fingerprint"] != base["input_fingerprint"]
    assert freeze(metric="throughput")["input_fingerprint"] != base["input_fingerprint"]


def test_the_policy_version_names_the_fingerprint_algorithm():
    """R46 changed what the fingerprint hashes without recording it. A frozen run's
    policy_version is how a reader knows which identity function produced it, so a
    change to the inputs must be a new version, and this pins the current one."""
    from axiom import store

    assert store.POLICY_VERSION == "axiom-run-policy/5"
    database, blueprint_id, baseline_id, child_id = make_db(Path(tempfile.mkdtemp()))
    frozen = store.create_decision_run(
        database,
        blueprint_id,
        baseline_branch_id=baseline_id,
        baseline_rev=0,
        candidate_branch_id=child_id,
        candidate_rev=0,
        metric="weekly_contribution_delta",
        engine_version="serial-week/1",
        output={"verdict": "check_first"},
        legacy_unchecked=True,
    )
    assert frozen["policy_version"] == store.POLICY_VERSION

def test_a_preview_resolves_both_snapshots_without_writing(tmp_path):
    """M1.3: the read-only half of a freeze returns the pair and its fingerprint."""
    database, blueprint_id, baseline_id, child_id = make_db(tmp_path)
    preview = store.preview_decision_run(
        database,
        blueprint_id,
        baseline_branch_id=baseline_id,
        baseline_rev=0,
        candidate_branch_id=child_id,
        candidate_rev=0,
        metric="throughput",
        engine_version="serial-week/1",
        contract={"metric": "throughput"},
        case_set=[6],
    )
    assert preview["baseline"] == {
        "branch_id": baseline_id,
        "rev": 0,
        "graph": {"schema_version": 1, "nodes": [], "edges": []},
    }
    assert preview["candidate"]["branch_id"] == child_id
    assert len(preview["input_fingerprint"]) == 64
    assert preview["policy_version"] == store.POLICY_VERSION
    assert store.list_decision_runs(database, blueprint_id)["items"] == []


def test_a_freeze_rejects_a_fingerprint_the_screen_did_not_show(tmp_path):
    """The contract is an input: a caller cannot freeze a different one.

    The two-tab case is the revision check; this is the other half. The panel
    shows a contract and a case set, and the freeze must match exactly what the
    preview returned, or the recorded output would answer a different question.
    """
    database, blueprint_id, baseline_id, child_id = make_db(tmp_path)
    preview = store.preview_decision_run(
        database,
        blueprint_id,
        baseline_branch_id=baseline_id,
        baseline_rev=0,
        candidate_branch_id=child_id,
        candidate_rev=0,
        metric="throughput",
        engine_version="serial-week/1",
        contract={"metric": "throughput", "requested_units": 6},
        case_set=[6],
    )
    with pytest.raises(ApiProblem) as error:
        store.create_decision_run(
            database,
            blueprint_id,
            baseline_branch_id=baseline_id,
            baseline_rev=0,
            candidate_branch_id=child_id,
            candidate_rev=0,
            metric="throughput",
            engine_version="serial-week/1",
            output={"rows": []},
            contract={"metric": "throughput", "requested_units": 999},
            case_set=[6],
            expected_input_fingerprint=preview["input_fingerprint"],
        )
    assert error.value.status == 409
    assert error.value.code == "stale_comparison"
    assert store.list_decision_runs(database, blueprint_id)["items"] == []


def test_a_preview_before_a_save_cannot_be_frozen_after_it(tmp_path):
    """The two-tab case: the baseline moved between display and freeze."""
    database, blueprint_id, baseline_id, child_id = make_db(tmp_path)
    preview = store.preview_decision_run(
        database,
        blueprint_id,
        baseline_branch_id=baseline_id,
        baseline_rev=0,
        candidate_branch_id=child_id,
        candidate_rev=0,
        metric="throughput",
        engine_version="serial-week/1",
        case_set=[6],
    )
    store.save_branch(
        database,
        baseline_id,
        0,
        GraphIn(nodes=[], edges=[]),
    )
    with pytest.raises(ApiProblem) as error:
        store.create_decision_run(
            database,
            blueprint_id,
            baseline_branch_id=baseline_id,
            baseline_rev=0,
            candidate_branch_id=child_id,
            candidate_rev=0,
            metric="throughput",
            engine_version="serial-week/1",
            output={"rows": []},
            case_set=[6],
            expected_input_fingerprint=preview["input_fingerprint"],
        )
    assert error.value.status == 409
    assert error.value.code == "revision_conflict"


def test_an_identical_retry_returns_the_recorded_run(tmp_path, monkeypatch):
    """A timeout after commit must not make the same request freeze twice."""
    monkeypatch.setattr(store.replay, "available", lambda: False)
    database, blueprint_id, baseline_id, child_id = make_db(tmp_path)
    arguments = dict(
        baseline_branch_id=baseline_id,
        baseline_rev=0,
        candidate_branch_id=child_id,
        candidate_rev=0,
        metric="throughput",
        engine_version="serial-week/1",
        output={"rows": [{"units": 6}]},
        case_set=[6],
        request_key="retry-key-1",
    )
    first = store.create_decision_run(database, blueprint_id, **arguments, legacy_unchecked=True)
    second = store.create_decision_run(database, blueprint_id, **arguments, legacy_unchecked=True)
    assert second["id"] == first["id"]
    assert len(store.list_decision_runs(database, blueprint_id)["items"]) == 1
    assert second["verification_status"] == "historical_unverified"
    assert second["verification"]["status"] == "unavailable"
    assert "replay" in second["verification"]["reason"]


def test_a_retry_with_a_different_contract_is_a_conflict(tmp_path):
    database, blueprint_id, baseline_id, child_id = make_db(tmp_path)
    base = dict(
        baseline_branch_id=baseline_id,
        baseline_rev=0,
        candidate_branch_id=child_id,
        candidate_rev=0,
        metric="throughput",
        engine_version="serial-week/1",
        output={"rows": []},
        case_set=[6],
        request_key="retry-key-2",
    )
    store.create_decision_run(database, blueprint_id, **base, legacy_unchecked=True)
    with pytest.raises(ApiProblem) as error:
        store.create_decision_run(
            database,
            blueprint_id,
            **{**base, "case_set": [99]},
            legacy_unchecked=True,
        )
    assert error.value.status == 409
    assert error.value.code == "idempotency_conflict"

def test_a_replayed_run_is_verified_and_a_disagreement_is_a_mismatch(tmp_path, monkeypatch):
    """M1.3: the label is computed from a replay, never supplied by the caller."""
    database, blueprint_id, baseline_id, child_id = make_db(tmp_path)
    output = {
        "comparable": True,
        "reasons": [],
        "verdict": "ready",
        "verdict_reason": "The candidate is never worse on a comparable measure.",
        "rows": [
            {"label": "Served units", "left": "6", "right": "6", "delta": 0},
        ],
        "currency": "CAD",
        "requested_units": 6,
    }
    monkeypatch.setattr(store.replay, "available", lambda: True)
    monkeypatch.setattr(store.replay, "evaluate", lambda **kwargs: dict(output))
    arguments = dict(
        baseline_branch_id=baseline_id,
        baseline_rev=0,
        candidate_branch_id=child_id,
        candidate_rev=0,
        metric="throughput",
        engine_version="serial-week/1",
        evidence_manifest=[],
        output=output,
    )
    verified = store.create_decision_run(database, blueprint_id, **arguments, legacy_unchecked=True)
    assert verified["verification_status"] == "verified"
    assert verified["verification"]["output_digest"] == verified["verification"]["replay_digest"]
    assert verified["verification"]["runner"] == store.replay.RUNNER_VERSION

    # The same submitted output against a runner that disagrees cannot acquire
    # a verified label; the disagreement stays on the record.
    monkeypatch.setattr(
        store.replay,
        "evaluate",
        lambda **kwargs: {**output, "verdict": "parked"},
    )
    mismatch = store.create_decision_run(database, blueprint_id, **arguments, legacy_unchecked=True)
    assert mismatch["verification_status"] == "mismatch"
    assert mismatch["verification"]["output_digest"] != mismatch["verification"]["replay_digest"]

def test_a_saved_run_is_rechecked_from_its_snapshots_after_restart(tmp_path, monkeypatch):
    """M1.3: reopening the notebook and replaying keeps the disagreement visible."""
    database, blueprint_id, baseline_id, child_id = make_db(tmp_path)
    output = {
        "comparable": True,
        "reasons": [],
        "verdict": "ready",
        "verdict_reason": "recorded",
        "rows": [{"label": "Served units", "left": "6", "right": "6", "delta": 0}],
        "currency": "CAD",
        "requested_units": 6,
        "baseline": {"name": "Baseline", "rev": 0},
        "candidate": {"name": "Fork", "rev": 0},
    }
    monkeypatch.setattr(store.replay, "available", lambda: True)
    # The runner returns the semantic output only; identity fields stay in the
    # recorded output and never enter the arithmetic digest.
    semantic = store.replay.semantic_output(output)
    monkeypatch.setattr(store.replay, "evaluate", lambda **kwargs: dict(semantic))
    run = store.create_decision_run(
        database,
        blueprint_id,
        baseline_branch_id=baseline_id,
        baseline_rev=0,
        candidate_branch_id=child_id,
        candidate_rev=0,
        metric="throughput",
        engine_version="serial-week/1",
        evidence_manifest=[],
        output=output,
        legacy_unchecked=True,
    )
    assert run["verification_status"] == "verified"

    # A later replay (a new process, a changed runner) disagrees: the label
    # moves, the recorded output does not.
    monkeypatch.setattr(
        store.replay, "evaluate", lambda **kwargs: {**semantic, "verdict": "parked"}
    )
    rechecked = store.replay_decision_run(database, run["id"])
    assert rechecked["verification_status"] == "mismatch"
    assert rechecked["output"] == run["output"]
    assert rechecked["verification"]["status"] == "mismatch"
    # R3-7: what the freeze recorded about itself survives a replay.
    assert run["verification"]["policy_version"] == run["policy_version"]
    assert rechecked["verification"]["policy_version"] == run["policy_version"]
    assert rechecked["verification"]["contract_resolution"] == run["verification"]["contract_resolution"]
    assert rechecked["verification"]["stale_check"] == run["verification"]["stale_check"]


def test_a_retry_with_a_different_pair_is_a_conflict(tmp_path, monkeypatch):
    """A request key identifies one body; a reversed pair is a different body."""
    monkeypatch.setattr(store.replay, "available", lambda: False)
    database, blueprint_id, baseline_id, child_id = make_db(tmp_path)
    arguments = dict(
        baseline_branch_id=baseline_id,
        baseline_rev=0,
        candidate_branch_id=child_id,
        candidate_rev=0,
        metric="throughput",
        engine_version="serial-week/1",
        output={"rows": []},
        case_set=[6],
        request_key="pair-key-1",
    )
    first = store.create_decision_run(database, blueprint_id, **arguments, legacy_unchecked=True)
    with pytest.raises(ApiProblem) as error:
        store.create_decision_run(
            database,
            blueprint_id,
            **{
                **arguments,
                "baseline_branch_id": child_id,
                "candidate_branch_id": baseline_id,
            },
            legacy_unchecked=True,
        )
    assert error.value.status == 409
    assert error.value.code == "idempotency_conflict"
    assert len(store.list_decision_runs(database, blueprint_id)["items"]) == 1
    assert store.list_decision_runs(database, blueprint_id)["items"][0]["id"] == first["id"]


def test_a_retry_with_a_different_output_is_a_conflict(tmp_path, monkeypatch):
    monkeypatch.setattr(store.replay, "available", lambda: False)
    database, blueprint_id, baseline_id, child_id = make_db(tmp_path)
    arguments = dict(
        baseline_branch_id=baseline_id,
        baseline_rev=0,
        candidate_branch_id=child_id,
        candidate_rev=0,
        metric="throughput",
        engine_version="serial-week/1",
        output={"rows": [{"label": "Served units", "left": "6", "right": "6", "delta": 0}]},
        case_set=[6],
        request_key="output-key-1",
    )
    store.create_decision_run(database, blueprint_id, **arguments, legacy_unchecked=True)
    with pytest.raises(ApiProblem) as error:
        store.create_decision_run(
            database,
            blueprint_id,
            **{
                **arguments,
                "output": {"rows": [{"label": "Served units", "left": "0", "right": "6", "delta": 6}]},
            },
            legacy_unchecked=True,
        )
    assert error.value.status == 409
    assert error.value.code == "idempotency_conflict"


def test_the_freeze_does_not_hold_the_write_lock_across_the_replay(tmp_path, monkeypatch):
    """The replay spawns a process; a 20 s lock made concurrent saves fail.

    The probe writes to another notebook from inside verify. With the old
    ordering that write waited out the 5 s busy timeout and raised; now it
    completes while the freeze is still being verified.
    """
    database, blueprint_id, baseline_id, child_id = make_db(tmp_path)
    other = store.create_blueprint(
        database, title="Elsewhere", mode="business", graph=GraphIn(nodes=[], edges=[])
    )
    other_branch = other["branch_id"]

    def verify_writing(**kwargs):
        store.save_branch(database, other_branch, 0, GraphIn(nodes=[], edges=[]))
        return "verified", {"status": "verified"}

    monkeypatch.setattr(store.replay, "available", lambda: True)
    monkeypatch.setattr(store.replay, "verify", verify_writing)
    run = store.create_decision_run(
        database,
        blueprint_id,
        baseline_branch_id=baseline_id,
        baseline_rev=0,
        candidate_branch_id=child_id,
        candidate_rev=0,
        metric="throughput",
        engine_version="serial-week/1",
        evidence_manifest=[],
        output={"rows": []},
        legacy_unchecked=True,
    )
    assert run["verification_status"] == "verified"
    assert store.get_branch(database, other_branch)["rev"] == 1

def test_a_retry_after_a_later_save_returns_the_recorded_run(tmp_path, monkeypatch):
    """Handbook §2: a timeout after commit returns the original record on retry.

    The retry still names the revisions it displayed; those are no longer the
    stored ones, but the request is the same request and its run exists.
    """
    monkeypatch.setattr(store.replay, "available", lambda: False)
    database, blueprint_id, baseline_id, child_id = make_db(tmp_path)
    arguments = dict(
        baseline_branch_id=baseline_id,
        baseline_rev=0,
        candidate_branch_id=child_id,
        candidate_rev=0,
        metric="throughput",
        engine_version="serial-week/1",
        output={"rows": []},
        case_set=[6],
        request_key="retry-after-save-1",
    )
    first = store.create_decision_run(database, blueprint_id, **arguments, legacy_unchecked=True)
    store.save_branch(
        database,
        baseline_id,
        0,
        GraphIn(
            nodes=[
                {
                    "id": "later",
                    "type": "card",
                    "position": {"x": 0, "y": 0},
                    "data": {"family": "process", "title": "Later edit", "activeSeconds": 60},
                }
            ],
            edges=[],
        ),
    )
    retried = store.create_decision_run(database, blueprint_id, **arguments, legacy_unchecked=True)
    assert retried["id"] == first["id"]
    assert len(store.list_decision_runs(database, blueprint_id)["items"]) == 1

def test_a_source_version_changes_the_evidence_fingerprint(tmp_path):
    """M1.3: which source versions enter the calculation is a frozen input.

    Both versions are real rows added through the store (the same operation the
    sources route calls), so the digest is of what the server resolved.
    """
    database, blueprint_id, baseline_id, child_id = make_db(tmp_path)
    common = dict(
        baseline_branch_id=baseline_id,
        baseline_rev=0,
        candidate_branch_id=child_id,
        candidate_rev=0,
        metric="throughput",
        engine_version="serial-week/1",
        case_set=[6],
    )
    version_one = store.add_source(
        database, blueprint_id, title="Supplier", text="v1 text", source_key="supplier"
    )
    assert version_one["version"] == 1
    fingerprint_one = store.preview_decision_run(
        database,
        blueprint_id,
        evidence_manifest=[{"kind": "source", "id": version_one["id"], "version": 1}],
        **common,
    )["input_fingerprint"]

    version_two = store.add_source(
        database, blueprint_id, title="Supplier", text="v2 text", source_key="supplier"
    )
    assert version_two["version"] == 2
    fingerprint_two = store.preview_decision_run(
        database,
        blueprint_id,
        evidence_manifest=[{"kind": "source", "id": version_two["id"], "version": 2}],
        **common,
    )["input_fingerprint"]
    assert fingerprint_one != fingerprint_two

    # The old pin is no longer current: the server says so instead of hashing it.
    with pytest.raises(ApiProblem) as stale:
        store.preview_decision_run(
            database,
            blueprint_id,
            evidence_manifest=[{"kind": "source", "id": version_one["id"], "version": 1}],
            **common,
        )
    assert (stale.value.status, stale.value.code) == (409, "evidence_stale")


# --- D-02 (R1-5): the stale check is required unless a legacy client says otherwise ---


def _freeze_arguments(baseline_id: str, child_id: str) -> dict:
    return dict(
        baseline_branch_id=baseline_id,
        baseline_rev=0,
        candidate_branch_id=child_id,
        candidate_rev=0,
        metric="throughput",
        engine_version="serial-week/1",
        output={"rows": [], "currency": "CAD", "requested_units": 0},
        evidence_manifest=[],
    )


def test_a_freeze_without_the_fingerprint_is_refused_by_name(tmp_path):
    database, blueprint_id, baseline_id, child_id = make_db(tmp_path)
    with pytest.raises(ApiProblem) as error:
        store.create_decision_run(
            database, blueprint_id, **_freeze_arguments(baseline_id, child_id)
        )
    assert (error.value.status, error.value.code) == (422, "fingerprint_required")
    assert error.value.details == {"field": "expected_input_fingerprint"}
    # Nothing was written for the refused request.
    assert store.list_decision_runs(database, blueprint_id)["items"] == []


def test_a_legacy_client_records_that_its_stale_check_was_skipped(tmp_path):
    database, blueprint_id, baseline_id, child_id = make_db(tmp_path)
    run = store.create_decision_run(
        database,
        blueprint_id,
        **_freeze_arguments(baseline_id, child_id),
        legacy_unchecked=True,
    )
    assert run["verification"]["stale_check"] == "unchecked"


def test_a_fingerprinted_freeze_records_a_checked_stale_test(tmp_path):
    database, blueprint_id, baseline_id, child_id = make_db(tmp_path)
    arguments = _freeze_arguments(baseline_id, child_id)
    preview_keys = (
        "baseline_branch_id baseline_rev candidate_branch_id candidate_rev metric engine_version evidence_manifest"
    ).split()
    preview = store.preview_decision_run(
        database, blueprint_id, **{key: arguments[key] for key in preview_keys}
    )
    run = store.create_decision_run(
        database,
        blueprint_id,
        **arguments,
        expected_input_fingerprint=preview["input_fingerprint"],
    )
    assert run["verification"]["stale_check"] == "checked"
    # A wrong fingerprint is still the 409 it always was, with or without the flag.
    with pytest.raises(ApiProblem) as stale:
        store.create_decision_run(
            database,
            blueprint_id,
            **arguments,
            expected_input_fingerprint="0" * 64,
            legacy_unchecked=True,
        )
    assert (stale.value.status, stale.value.code) == (409, "stale_comparison")


def test_the_freeze_route_requires_the_fingerprint_unless_it_declares_a_legacy_client(tmp_path):
    from fastapi.testclient import TestClient

    from axiom.config import Settings
    from axiom.main import create_app

    # R1-5: the flag only works where the operator enabled it (the suite's
    # conftest enables it for every test settings object).
    client = TestClient(create_app(Settings.for_test(tmp_path)))
    created = client.post(
        "/api/blueprints",
        json={"title": "Route", "mode": "business", "graph": {"nodes": [], "edges": []}},
    ).json()
    blueprint_id, baseline = created["blueprint"]["id"], created["branch_id"]
    assert (
        client.post(
            f"/api/branches/{baseline}/fork",
            json={"child_id": "br_route", "name": "Fork", "base_rev": 0},
        ).status_code
        == 201
    )
    body = {
        "baseline_branch_id": baseline,
        "baseline_rev": 0,
        "candidate_branch_id": "br_route",
        "candidate_rev": 0,
        "metric": "throughput",
        "engine_version": "serial-week/1",
        "output": {"rows": [], "currency": "CAD", "requested_units": 0},
    }
    url = f"/api/blueprints/{blueprint_id}/decision-runs"
    refused = client.post(url, json=body)
    assert refused.status_code == 422, refused.text
    assert refused.json()["code"] == "fingerprint_required"
    assert client.get(url).json()["items"] == []

    preview = client.post(
        f"{url}/preview",
        json={key: body[key] for key in body if key != "output"},
    ).json()
    checked = client.post(url, json={**body, "expected_input_fingerprint": preview["input_fingerprint"]})
    assert checked.status_code == 201, checked.text
    assert checked.json()["verification"]["stale_check"] == "checked"

    legacy = client.post(url, json={**body, "legacy_unchecked": True, "request_key": "legacy-key-1"})
    assert legacy.status_code == 201, legacy.text
    assert legacy.json()["verification"]["stale_check"] == "unchecked"
    # A recheck keeps the recorded fact.
    rechecked = client.post(f"/api/decision-runs/{legacy.json()['id']}/replay").json()
    assert rechecked["verification"]["stale_check"] == "unchecked"


def test_a_blank_contract_term_is_read_the_way_the_screen_reads_it(tmp_path):
    """R1-17: both sides strip the same characters (`api/tests/fixtures/term_normalization.json`)."""
    import json

    table = json.loads(
        (Path(__file__).parent / "fixtures" / "term_normalization.json").read_text(encoding="utf-8")
    )
    for entry in table["cases"]:
        assert store._text_term(entry["input"]) == entry["expected"], repr(entry["input"])
    # Python's own strip() would have called these blank or trimmed them differently.
    assert "\x1c".strip() == "" and store._text_term("\x1c") is None
    assert store._text_term("﻿") is None
    assert store._text_term("​") == "​"


def test_the_legacy_flag_is_refused_unless_the_server_allows_it(tmp_path):
    """R1-5: `legacy_unchecked` is not a request-level escape hatch."""
    from fastapi.testclient import TestClient

    from axiom.config import Settings
    from axiom.main import create_app

    import dataclasses

    settings = dataclasses.replace(Settings.for_test(tmp_path), allow_legacy_unchecked=False)
    client = TestClient(create_app(settings))
    created = client.post(
        "/api/blueprints",
        json={"title": "Route", "mode": "business", "graph": {"nodes": [], "edges": []}},
    ).json()
    blueprint_id, baseline = created["blueprint"]["id"], created["branch_id"]
    assert (
        client.post(
            f"/api/branches/{baseline}/fork",
            json={"child_id": "br_route", "name": "Fork", "base_rev": 0},
        ).status_code
        == 201
    )
    body = {
        "baseline_branch_id": baseline,
        "baseline_rev": 0,
        "candidate_branch_id": "br_route",
        "candidate_rev": 0,
        "metric": "throughput",
        "engine_version": "serial-week/1",
        "output": {"rows": [], "currency": "CAD", "requested_units": 0},
        "legacy_unchecked": True,
    }
    url = f"/api/blueprints/{blueprint_id}/decision-runs"
    refused = client.post(url, json=body)
    assert refused.status_code == 422, refused.text
    assert refused.json()["code"] == "legacy_unchecked_disabled"
    assert client.get(url).json()["items"] == []


def test_the_legacy_setting_reads_the_environment(tmp_path):
    from axiom.config import Settings

    assert Settings.from_env({}, tmp_path).allow_legacy_unchecked is False
    assert Settings.from_env({"AXIOM_ALLOW_LEGACY_UNCHECKED": "1"}, tmp_path).allow_legacy_unchecked is True


def _real_serial_output(database, blueprint_id, baseline_id, child_id, *, archived=False):
    from axiom import replay

    preview = store.preview_decision_run(
        database,
        blueprint_id,
        baseline_branch_id=baseline_id,
        baseline_rev=0,
        candidate_branch_id=child_id,
        candidate_rev=0,
        metric="throughput",
        engine_version="serial-week/1",
        evidence_manifest=[],
    )
    import json

    replayed = replay.evaluate(
        baseline_graph=json.dumps(preview["baseline"]["graph"]),
        candidate_graph=json.dumps(preview["candidate"]["graph"]),
        baseline_name="Baseline",
        candidate_name="Fork",
        _archive_comparison=archived,
    )
    output = {
        **replayed,
        "baseline": {"name": "Baseline", "rev": 0},
        "candidate": {"name": "Fork", "rev": 0},
    }
    return preview, output


def test_the_sweep_is_digested_so_an_edited_sweep_is_a_mismatch(tmp_path):
    """R2-1: the sweep shown under "verified" is computed by the replay entry. A
    run whose recorded sweep says something else than the snapshots do is a
    mismatch, not a verified run."""
    from axiom import replay

    if not replay.available():
        pytest.skip("the replay bundle is not built (npm run build:replay in web/)")
    database, blueprint_id, baseline_id, child_id = make_db(tmp_path)
    preview, output = _real_serial_output(database, blueprint_id, baseline_id, child_id)
    assert output["sweep"]["summary"]
    arguments = dict(
        baseline_branch_id=baseline_id,
        baseline_rev=0,
        candidate_branch_id=child_id,
        candidate_rev=0,
        metric="throughput",
        engine_version="serial-week/1",
        evidence_manifest=[],
        expected_input_fingerprint=preview["input_fingerprint"],
    )
    honest = store.create_decision_run(database, blueprint_id, output=output, **arguments)
    assert honest["policy_version"] == "axiom-run-policy/5"
    assert honest["verification_status"] == "verified"

    edited = {**output, "sweep": {**output["sweep"], "summary": "The candidate always wins."}}
    liar = store.create_decision_run(
        database, blueprint_id, output=edited, request_key="sweep-edit-1", **arguments
    )
    assert liar["verification_status"] == "mismatch"
    missing = {key: value for key, value in output.items() if key != "sweep"}
    absent = store.create_decision_run(
        database, blueprint_id, output=missing, request_key="sweep-absent-1", **arguments
    )
    assert absent["verification_status"] == "mismatch"


def test_a_run_from_before_the_sweep_was_digested_still_re_derives(tmp_path):
    """R2-1: a /3 run never digested its sweep. Replaying it covers the keys it was
    verified under, so it neither turns into a mismatch nor is promoted."""
    from axiom import replay

    if not replay.available():
        pytest.skip("the replay bundle is not built (npm run build:replay in web/)")
    database, blueprint_id, baseline_id, child_id = make_db(tmp_path)
    # Generate actual legacy keys, not a current answer relabeled by SQL.
    preview, output = _real_serial_output(database, blueprint_id, baseline_id, child_id, archived=True)
    older = {key: value for key, value in output.items() if key != "sweep"}
    run = store.create_decision_run(
        database,
        blueprint_id,
        baseline_branch_id=baseline_id,
        baseline_rev=0,
        candidate_branch_id=child_id,
        candidate_rev=0,
        metric="throughput",
        engine_version="serial-week/1",
        evidence_manifest=[],
        output={**older, "sweep": {"summary": "recorded from the render"}},
        expected_input_fingerprint=preview["input_fingerprint"],
    )
    assert run["verification_status"] == "mismatch"  # since /4 the sweep is digested
    with database.write() as connection:
        connection.execute(
            "UPDATE decision_runs SET policy_version=? WHERE id=?",
            ("axiom-run-policy/3", run["id"]),
        )
    rechecked = store.replay_decision_run(database, run["id"])
    assert rechecked["verification_status"] == "verified"
    assert rechecked["output"]["sweep"] == {"summary": "recorded from the render"}
    # Both readers identify the same unavailable routes on an empty board.
    # The distinct, sealed C04 snapshots exercise the relabeling negative.
    _, current = _real_serial_output(database, blueprint_id, baseline_id, child_id)
    assert current["reasons"] == older["reasons"] == [
        "Baseline has no computable route.", "Fork has no computable route."
    ]
    assert replay.digests_sweep("axiom-run-policy/3") is False
    assert replay.digests_sweep("axiom-run-policy/4") is True
    assert replay.digests_sweep(None) is False
    assert "sweep" not in replay.semantic_output(output, "serial-week/1", "axiom-run-policy/3")
    assert "sweep" in replay.semantic_output(output, "serial-week/1", "axiom-run-policy/4")
    assert "sweep" not in replay.semantic_output(output, "routed-week/1", "axiom-run-policy/4")
