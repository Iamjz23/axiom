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
    first = store.create_decision_run(database, blueprint_id, **common)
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
        database, blueprint_id, **{**common, "candidate_rev": 1}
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
    first = store.create_decision_run(database, blueprint_id, candidate_rev=1, **common)
    moved = {**step, "position": {"x": 420, "y": 260}}
    store.save_branch(database, child_id, 1, GraphIn(nodes=[moved], edges=[]))
    second = store.create_decision_run(database, blueprint_id, candidate_rev=2, **common)
    assert second["input_fingerprint"] == first["input_fingerprint"]
    # The snapshot still records where the card was, so the run is reproducible.
    assert first["candidate_snapshot"]["nodes"][0]["position"] == {"x": 0, "y": 0}


def test_the_fingerprint_covers_contract_evidence_and_cases(tmp_path):
    """Handbook 4: "Fingerprint the normalized values, units, gate identities,
    scope, authority and engine version." Two runs whose contract, evidence
    manifest or case set differ can reach different verdicts, so they are not the
    same comparison and must not share a fingerprint."""
    database, blueprint_id, baseline_id, child_id = make_db(tmp_path)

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
            evidence_manifest=["src-1"],
            case_set=[6, 8, 10],
        )
        payload.update(overrides)
        return store.create_decision_run(database, blueprint_id, **payload)

    base = freeze()
    assert freeze()["input_fingerprint"] == base["input_fingerprint"]
    assert freeze(contract={"owner": "AP lead", "stop": "late delivery"})["input_fingerprint"] != base["input_fingerprint"]
    assert freeze(evidence_manifest=["src-2"])["input_fingerprint"] != base["input_fingerprint"]
    assert freeze(case_set=[6, 8, 12])["input_fingerprint"] != base["input_fingerprint"]
    assert freeze(metric="throughput")["input_fingerprint"] != base["input_fingerprint"]


def test_the_policy_version_names_the_fingerprint_algorithm():
    """R46 changed what the fingerprint hashes without recording it. A frozen run's
    policy_version is how a reader knows which identity function produced it, so a
    change to the inputs must be a new version, and this pins the current one."""
    from axiom import store

    assert store.POLICY_VERSION == "axiom-run-policy/2"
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
    )
    assert frozen["policy_version"] == store.POLICY_VERSION
