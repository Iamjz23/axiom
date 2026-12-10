"""W6b / M5.2 / D-41: the durable failure-seeking loop.

The loop's arithmetic runs in the client against one frozen baseline. These tests
read the stored rows as well as the responses: what has to survive a reload is the
baseline the run replayed against, the settlements it charged, and the stop it
reached — not the browser's React state.
"""

from __future__ import annotations

import hashlib
import json
import sqlite3
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from axiom import db as db_module
from axiom import loop_api
from axiom.config import Settings
from axiom.db import MIGRATIONS_DIR, SCHEMA_VERSION, Database, apply_migration, split_statements
from axiom.main import create_app

EMPTY_GRAPH = {"schema_version": 1, "nodes": [], "edges": []}

BASELINE = {
    "engine_version": "routed-week/1",
    "requested_units": 10,
    "case_set": [8, 2],
    "nodes": [
        {"id": "clerk", "family": "constraint", "resourceId": "clerk", "availableSeconds": 1200},
        {"id": "reviewer", "family": "constraint", "resourceId": "reviewer", "availableSeconds": 1140},
        {"id": "step-std", "family": "process", "resourceId": "reviewer", "activeSeconds": 60},
        {"id": "step-exc", "family": "process", "resourceId": "reviewer", "activeSeconds": 360},
    ],
    "edges": [{"id": "e1", "source": "clerk", "target": "step-std"}],
}


def make_client(root: Path) -> TestClient:
    app = create_app(Settings.for_test(root))
    paths = {getattr(route, "path", "") for route in app.routes}
    if "/api/blueprints/{blueprint_id}/loop-runs" not in paths:
        # The one-line registration in main.py is another worker's file; without it
        # the suite still exercises this module's routes rather than failing green.
        app.include_router(loop_api.router)
    return TestClient(app)


def create_blueprint(client: TestClient, title: str = "Loop board") -> tuple[str, str]:
    response = client.post(
        "/api/blueprints", json={"title": title, "mode": "business", "graph": EMPTY_GRAPH}
    )
    assert response.status_code == 201, response.text
    body = response.json()
    return body["blueprint"]["id"], body["branch_id"]


def run_payload(branch_id: str, **overrides) -> dict:
    payload = {
        "branch_id": branch_id,
        "baseline_run_id": branch_id + "@0",
        "baseline": json.loads(json.dumps(BASELINE)),
        "objective": "Find a redesign that serves the same week for less review time.",
        "max_proposals": 6,
        "max_rounds": 3,
        "budget": {"max_replays": 3, "max_minutes": 10},
        "semantic_fingerprint": "round-1",
        "status": "paused",
        "stopping_reason": "unknown decisive evidence: machine_output_checked",
        "unresolved_evidence": ["machine_output_checked"],
        "proposals": [
            {
                "proposal_id": "mech-assist",
                "title": "Assist the review",
                "semantic_fingerprint": "candidate-assist",
                "status": "blocked_pending_evidence",
                "blocked_on": ["machine_output_checked"],
                "reason": "blocked pending evidence: machine_output_checked has no decided value",
                "charged": False,
            },
            {
                "proposal_id": "mech-prefill",
                "title": "Prefill the inputs",
                "semantic_fingerprint": "candidate-prefill",
                "status": "unresolved",
                "reason": "release is unknown",
                "cost_minutes": 1.0,
                "counterexamples": ["release unknown"],
            },
        ],
    }
    payload.update(overrides)
    return payload


def create_run(client: TestClient, blueprint_id: str, branch_id: str, **overrides) -> dict:
    response = client.post(
        f"/api/blueprints/{blueprint_id}/loop-runs", json=run_payload(branch_id, **overrides)
    )
    assert response.status_code == 201, response.text
    return response.json()


def stored_run(client: TestClient, run_id: str):
    with client.app.state.database.connection() as connection:  # type: ignore[attr-defined]
        return connection.execute("SELECT * FROM loop_runs WHERE id=?", (run_id,)).fetchone()


def stored_proposals(client: TestClient, run_id: str) -> list:
    with client.app.state.database.connection() as connection:  # type: ignore[attr-defined]
        return connection.execute(
            "SELECT * FROM loop_proposals WHERE loop_run_id=? ORDER BY round, rowid", (run_id,)
        ).fetchall()


def accepted(proposal_id: str, fingerprint: str, parent: str | None, cost: float = 1.0) -> dict:
    payload = {
        "proposal_id": proposal_id,
        "title": probe_title(proposal_id),
        "semantic_fingerprint": fingerprint,
        "status": "accepted",
        "reason": "serves 10 at 32 minutes",
        "cost_minutes": cost,
        "metrics": {"units": 10, "minutes": 32},
    }
    if parent is not None:
        payload["parent_proposal_id"] = parent
        payload["addresses"] = "machine_output_checked has no decided value"
    return payload


def probe_title(proposal_id: str) -> str:
    return "Candidate " + proposal_id


# ------------------------------------------------------------------ persistence


def test_a_loop_run_stores_the_frozen_baseline_not_the_live_graph(tmp_path):
    """Expected: the digest is the server's hash of the frozen bytes, and a later
    save of the branch does not change the baseline the run replayed against."""
    client = make_client(tmp_path)
    blueprint_id, branch_id = create_blueprint(client)

    run = create_run(client, blueprint_id, branch_id)

    canonical = json.dumps(
        {**BASELINE, "nodes": sorted(BASELINE["nodes"], key=lambda node: node["id"])},
        sort_keys=True,
        ensure_ascii=False,
        separators=(",", ":"),
    )
    assert run["baseline_digest"] == hashlib.sha256(canonical.encode("utf-8")).hexdigest()
    assert run["baseline"]["case_set"] == [8, 2]
    assert run["baseline_run_id"] == branch_id + "@0"
    assert run["policy_version"] == "loop-policy/1"
    assert run["rounds"] == 1
    # One replay: the unresolved proposal was replayed, the blocked one was not.
    assert run["replays"] == 1 and run["spent_minutes"] == 1.0

    # The branch moves on; the run's frozen baseline does not.
    response = client.put(
        f"/api/branches/{branch_id}",
        json={
            "base_rev": 0,
            "graph": {
                "schema_version": 1,
                "nodes": [
                    {
                        "id": "n1",
                        "position": {"x": 0, "y": 0},
                        "data": {"family": "demand", "title": "A later save"},
                    }
                ],
                "edges": [],
            },
        },
    )
    assert response.status_code == 200, response.text
    again = client.get(f"/api/blueprints/{blueprint_id}/loop-runs/{run['id']}").json()["run"]
    assert again["baseline_digest"] == run["baseline_digest"]
    assert again["baseline"] == run["baseline"]


def test_a_loop_run_survives_a_restart(tmp_path):
    """Expected: a second app on the same database resumes the same run and ledger."""
    client = make_client(tmp_path)
    blueprint_id, branch_id = create_blueprint(client)
    run = create_run(client, blueprint_id, branch_id)

    reopened = make_client(tmp_path)

    body = reopened.get(f"/api/blueprints/{blueprint_id}/loop-runs/{run['id']}").json()["run"]
    assert body["id"] == run["id"]
    assert body["status"] == "paused"
    assert [proposal["status"] for proposal in body["proposals"]] == [
        "blocked_pending_evidence",
        "unresolved",
    ]
    listed = reopened.get(f"/api/blueprints/{blueprint_id}/loop-runs").json()
    assert [item["id"] for item in listed["items"]] == [run["id"]]


# ------------------------------------------------------------- settled once


def test_a_settled_replay_is_never_charged_twice(tmp_path):
    """Expected: repeating a settled proposal in the next round is idempotent, and
    the ledger still shows one replay and one minute."""
    client = make_client(tmp_path)
    blueprint_id, branch_id = create_blueprint(client)
    run = create_run(client, blueprint_id, branch_id, status="running")

    advance = {
        "round": 2,
        "status": "done",
        "stopping_reason": "no acceptable redesign",
        "proposals": [
            accepted("mech-revised", "candidate-revised", "mech-assist"),
            # The same settled proposal, repeated verbatim: no second charge.
            {
                "proposal_id": "mech-prefill",
                "title": "Prefill the inputs",
                "semantic_fingerprint": "candidate-prefill",
                "status": "unresolved",
                "reason": "release is unknown",
                "cost_minutes": 1.0,
                "counterexamples": ["release unknown"],
            },
        ],
    }
    response = client.post(
        f"/api/blueprints/{blueprint_id}/loop-runs/{run['id']}/advance", json=advance
    )
    assert response.status_code == 200, response.text
    body = response.json()
    assert body["rounds"] == 2
    assert body["replays"] == 2  # prefill (round 1) + revised (round 2)
    assert body["spent_minutes"] == 2.0
    prefill = [p for p in body["proposals"] if p["proposal_id"] == "mech-prefill"][0]
    assert prefill["settled_at"] is not None

    # Repeating the same round's settlement changes nothing and charges nothing.
    indempotent = client.post(
        f"/api/blueprints/{blueprint_id}/loop-runs/{run['id']}/advance",
        json={**advance, "round": 3, "status": "paused"},
    )
    # The run is terminal (done), so a further advance is refused...
    assert indempotent.status_code == 409
    assert indempotent.json()["code"] == "loop_terminal"


def test_repeating_the_same_round_is_idempotent_while_the_run_is_open(tmp_path):
    """Expected: re-sending a settled proposal with the same verdict costs nothing."""
    client = make_client(tmp_path)
    blueprint_id, branch_id = create_blueprint(client)
    run = create_run(client, blueprint_id, branch_id, status="running")
    round_two = {
        "round": 2,
        "status": "paused",
        "stopping_reason": "budget: 2/3 replays",
        "proposals": [
            {
                "proposal_id": "mech-prefill",
                "title": "Prefill the inputs",
                "semantic_fingerprint": "candidate-prefill",
                "status": "unresolved",
                "reason": "release is unknown",
                "cost_minutes": 1.0,
                "counterexamples": ["release unknown"],
            }
        ],
    }
    first = client.post(
        f"/api/blueprints/{blueprint_id}/loop-runs/{run['id']}/advance", json=round_two
    )
    assert first.status_code == 200, first.text
    again = client.post(
        f"/api/blueprints/{blueprint_id}/loop-runs/{run['id']}/advance",
        json={**round_two, "round": 3},
    )
    assert again.status_code == 200, again.text
    assert again.json()["replays"] == 1
    assert again.json()["spent_minutes"] == 1.0


def test_a_settled_proposal_is_not_re_decided(tmp_path):
    """Expected: a different verdict for a settled proposal is a 409, not an edit."""
    client = make_client(tmp_path)
    blueprint_id, branch_id = create_blueprint(client)
    run = create_run(client, blueprint_id, branch_id, status="running")

    response = client.post(
        f"/api/blueprints/{blueprint_id}/loop-runs/{run['id']}/advance",
        json={
            "round": 2,
            "status": "paused",
            "proposals": [
                {
                    "proposal_id": "mech-prefill",
                    "title": "Prefill the inputs",
                    "semantic_fingerprint": "candidate-prefill",
                    "status": "accepted",
                    "reason": "changed my mind",
                    "cost_minutes": 1.0,
                }
            ],
        },
    )
    assert response.status_code == 409, response.text
    assert response.json()["code"] == "loop_settled"
    # Nothing was written: the ledger still shows the original verdict.
    row = [p for p in stored_proposals(client, run["id"]) if p["id"] == "mech-prefill"][0]
    assert row["status"] == "unresolved" and row["charged"] == 1


# ------------------------------------------------------------------- budgets


def test_the_budget_refuses_a_round_that_would_overspend(tmp_path):
    """Expected: 409 loop_budget, and the round is not half-written."""
    client = make_client(tmp_path)
    blueprint_id, branch_id = create_blueprint(client)
    run = create_run(
        client,
        blueprint_id,
        branch_id,
        status="running",
        budget={"max_replays": 1, "max_minutes": 1},
    )

    response = client.post(
        f"/api/blueprints/{blueprint_id}/loop-runs/{run['id']}/advance",
        json={
            "round": 2,
            "status": "paused",
            "proposals": [accepted("mech-second", "candidate-second", None)],
        },
    )
    assert response.status_code == 409, response.text
    assert response.json()["code"] == "loop_budget"
    body = client.get(f"/api/blueprints/{blueprint_id}/loop-runs/{run['id']}").json()["run"]
    assert body["rounds"] == 1
    assert [p["proposal_id"] for p in body["proposals"]] == ["mech-assist", "mech-prefill"]


def test_resuming_under_the_stored_budget_keeps_the_next_replay(tmp_path):
    """Expected: the resume posts the stored budget, the next replay settles inside
    it, and the response returns the same applied budget the ledger used."""
    client = make_client(tmp_path)
    blueprint_id, branch_id = create_blueprint(client)
    run = create_run(
        client,
        blueprint_id,
        branch_id,
        status="running",
        budget={"max_replays": 2, "max_minutes": 20},
    )
    assert run["replays"] == 1
    assert run["budget"] == {"max_replays": 2, "max_minutes": 20.0}

    response = client.post(
        f"/api/blueprints/{blueprint_id}/loop-runs/{run['id']}/advance",
        json={
            "round": 2,
            "status": "done",
            "stopping_reason": "no acceptable redesign",
            "budget": {"max_replays": 2, "max_minutes": 20},
            "proposals": [accepted("mech-second", "candidate-second", None)],
        },
    )
    assert response.status_code == 200, response.text
    body = response.json()
    assert body["budget"] == {"max_replays": 2, "max_minutes": 20.0}
    assert body["replays"] == 2
    assert body["spent_minutes"] == 2.0
    stored = stored_run(client, run["id"])
    assert json.loads(stored["budget_json"]) == {"max_replays": 2, "max_minutes": 20.0}
    assert stored["rounds"] == 2
    assert len(stored_proposals(client, run["id"])) == 3


def test_a_resume_cannot_restate_the_budget_it_was_not_run_under(tmp_path):
    """Expected: a larger or smaller budget in the advance body is a 409 before
    anything is written. The run's budget is fixed with its baseline; a different
    budget is a new run, so the panel must never promise one."""
    client = make_client(tmp_path)
    blueprint_id, branch_id = create_blueprint(client)
    run = create_run(
        client,
        blueprint_id,
        branch_id,
        status="running",
        budget={"max_replays": 3, "max_minutes": 20},
    )
    assert run["replays"] == 1

    for budget in (
        {"max_replays": 4, "max_minutes": 20},
        {"max_replays": 2, "max_minutes": 20},
        {"max_replays": 3, "max_minutes": 19},
    ):
        response = client.post(
            f"/api/blueprints/{blueprint_id}/loop-runs/{run['id']}/advance",
            json={
                "round": 2,
                "status": "paused",
                "budget": budget,
                "proposals": [accepted("mech-second", "candidate-second", None)],
            },
        )
        assert response.status_code == 409, (budget, response.text)
        assert response.json()["code"] == "loop_budget"

    # Nothing from the refused rounds was written: one settled replay, two
    # proposals, still round 1 and still the original budget.
    stored = stored_run(client, run["id"])
    assert json.loads(stored["budget_json"]) == {"max_replays": 3, "max_minutes": 20.0}
    assert stored["rounds"] == 1
    assert len(stored_proposals(client, run["id"])) == 2


def test_the_run_response_carries_the_stored_baseline_for_a_resume(tmp_path):
    """Expected: the run response returns the frozen nodes, edges, requested units
    and case set a reload needs, so the client never rebuilds a replay from live
    branch state."""
    client = make_client(tmp_path)
    blueprint_id, branch_id = create_blueprint(client)
    run = create_run(client, blueprint_id, branch_id)

    baseline = run["baseline"]
    assert baseline["nodes"] == sorted(BASELINE["nodes"], key=lambda node: node["id"])
    assert baseline["edges"] == BASELINE["edges"]
    assert baseline["requested_units"] == 10
    assert baseline["engine_version"] == "routed-week/1"
    assert baseline["case_set"] == [8, 2]
    # Read back and listed responses carry the same bytes, not a live branch.
    reread = client.get(f"/api/blueprints/{blueprint_id}/loop-runs/{run['id']}").json()["run"]
    listed = client.get(f"/api/blueprints/{blueprint_id}/loop-runs").json()["items"][0]
    assert reread["baseline"] == baseline
    assert listed["baseline"] == baseline


def test_a_round_beyond_the_declared_maximum_is_refused(tmp_path):
    client = make_client(tmp_path)
    blueprint_id, branch_id = create_blueprint(client)
    run = create_run(client, blueprint_id, branch_id, status="running", max_rounds=1)

    response = client.post(
        f"/api/blueprints/{blueprint_id}/loop-runs/{run['id']}/advance",
        json={"round": 2, "status": "paused", "proposals": []},
    )
    assert response.status_code == 409, response.text
    assert response.json()["code"] == "loop_limit"


def test_a_round_cannot_skip_one(tmp_path):
    client = make_client(tmp_path)
    blueprint_id, branch_id = create_blueprint(client)
    run = create_run(client, blueprint_id, branch_id, status="running")

    response = client.post(
        f"/api/blueprints/{blueprint_id}/loop-runs/{run['id']}/advance",
        json={"round": 3, "status": "paused", "proposals": []},
    )
    assert response.status_code == 409, response.text
    assert response.json()["code"] == "loop_round_conflict"


# -------------------------------------------------------- duplicates, revisions


def test_a_duplicate_semantic_fingerprint_is_never_replayed(tmp_path):
    """Expected: a second candidate with the same fingerprint is a 409 both inside a
    create round and across rounds, and no second row is written."""
    client = make_client(tmp_path)
    blueprint_id, branch_id = create_blueprint(client)

    duplicate_round = run_payload(branch_id)
    duplicate_round["proposals"] = [
        duplicate_round["proposals"][0],
        {
            "proposal_id": "mech-assist-copy",
            "title": "Assist the review (again)",
            "semantic_fingerprint": "candidate-assist",
            "status": "rejected",
            "reason": "hard failure",
            "cost_minutes": 1.0,
        },
    ]
    response = client.post(f"/api/blueprints/{blueprint_id}/loop-runs", json=duplicate_round)
    assert response.status_code == 409, response.text
    assert response.json()["code"] == "duplicate_fingerprint"

    run = create_run(client, blueprint_id, branch_id, status="running")
    across = client.post(
        f"/api/blueprints/{blueprint_id}/loop-runs/{run['id']}/advance",
        json={
            "round": 2,
            "status": "paused",
            "proposals": [
                {
                    "proposal_id": "mech-prefill-copy",
                    "title": "Prefill, again",
                    "semantic_fingerprint": "candidate-prefill",
                    "status": "accepted",
                    "cost_minutes": 1.0,
                }
            ],
        },
    )
    assert across.status_code == 409, across.text
    assert across.json()["code"] == "duplicate_fingerprint"
    assert len(stored_proposals(client, run["id"])) == 2


def test_a_revision_names_its_parent_and_the_failure_it_answers(tmp_path):
    """Expected: a parent without the failure, another run's parent, and a failure
    with no parent are all refused."""
    client = make_client(tmp_path)
    blueprint_id, branch_id = create_blueprint(client)
    run = create_run(client, blueprint_id, branch_id, status="running")

    no_failure = client.post(
        f"/api/blueprints/{blueprint_id}/loop-runs/{run['id']}/advance",
        json={
            "round": 2,
            "status": "paused",
            "proposals": [
                {
                    "proposal_id": "mech-vague",
                    "title": "A vague revision",
                    "semantic_fingerprint": "candidate-vague",
                    "status": "accepted",
                    "parent_proposal_id": "mech-assist",
                    "cost_minutes": 1.0,
                }
            ],
        },
    )
    assert no_failure.status_code == 422, no_failure.text
    assert no_failure.json()["code"] == "validation_error"

    failure_only = client.post(
        f"/api/blueprints/{blueprint_id}/loop-runs/{run['id']}/advance",
        json={
            "round": 2,
            "status": "paused",
            "proposals": [
                {
                    "proposal_id": "mech-orphan",
                    "title": "A failure with no parent",
                    "semantic_fingerprint": "candidate-orphan",
                    "status": "rejected",
                    "addresses": "something failed",
                    "cost_minutes": 1.0,
                }
            ],
        },
    )
    assert failure_only.status_code == 422, failure_only.text

    unknown_parent = client.post(
        f"/api/blueprints/{blueprint_id}/loop-runs/{run['id']}/advance",
        json={
            "round": 2,
            "status": "paused",
            "proposals": [
                {
                    "proposal_id": "mech-missing-parent",
                    "title": "Revises nothing here",
                    "semantic_fingerprint": "candidate-missing",
                    "status": "accepted",
                    "parent_proposal_id": "mech-not-in-this-run",
                    "addresses": "something failed",
                    "cost_minutes": 1.0,
                }
            ],
        },
    )
    assert unknown_parent.status_code in (409, 422), unknown_parent.text


def test_a_revision_is_stored_with_its_parent_and_its_failure(tmp_path):
    client = make_client(tmp_path)
    blueprint_id, branch_id = create_blueprint(client)
    run = create_run(client, blueprint_id, branch_id, status="running")

    response = client.post(
        f"/api/blueprints/{blueprint_id}/loop-runs/{run['id']}/advance",
        json={
            "round": 2,
            "status": "done",
            "stopping_reason": "accepted: 1 design(s)",
            "parent_proposal_id": "mech-assist",
            "semantic_fingerprint": "round-2",
            "proposals": [accepted("mech-revised", "candidate-revised", "mech-assist")],
        },
    )
    assert response.status_code == 200, response.text
    body = response.json()
    revised = [p for p in body["proposals"] if p["proposal_id"] == "mech-revised"][0]
    assert revised["round"] == 2
    assert revised["parent_proposal_id"] == "mech-assist"
    assert revised["addresses"] == "machine_output_checked has no decided value"
    assert body["parent_proposal_id"] == "mech-assist"
    row = stored_proposals(client, run["id"])[2]
    assert row["parent_proposal_id"] == "mech-assist" and row["round"] == 2


# ----------------------------------------------------------------- stop, status


def test_an_operator_stop_is_final_and_idempotent(tmp_path):
    client = make_client(tmp_path)
    blueprint_id, branch_id = create_blueprint(client)
    run = create_run(client, blueprint_id, branch_id)

    stopped = client.post(
        f"/api/blueprints/{blueprint_id}/loop-runs/{run['id']}/stop",
        json={"reason": "operator stopped: the week moved to another owner"},
    )
    assert stopped.status_code == 200, stopped.text
    assert stopped.json()["status"] == "stopped"
    assert "operator stopped" in stopped.json()["stopping_reason"]

    again = client.post(
        f"/api/blueprints/{blueprint_id}/loop-runs/{run['id']}/stop",
        json={"reason": "operator stopped: twice"},
    )
    assert again.status_code == 200
    assert again.json()["stopping_reason"].startswith("operator stopped: the week")

    advance = client.post(
        f"/api/blueprints/{blueprint_id}/loop-runs/{run['id']}/advance",
        json={"round": 2, "status": "running", "proposals": []},
    )
    assert advance.status_code == 409
    assert advance.json()["code"] == "loop_terminal"


def test_a_finished_run_cannot_be_stopped_into_a_different_outcome(tmp_path):
    client = make_client(tmp_path)
    blueprint_id, branch_id = create_blueprint(client)
    run = create_run(
        client,
        blueprint_id,
        branch_id,
        status="no_acceptable_redesign",
        stopping_reason="no acceptable redesign",
    )

    response = client.post(
        f"/api/blueprints/{blueprint_id}/loop-runs/{run['id']}/stop",
        json={"reason": "operator stopped"},
    )
    assert response.status_code == 409
    assert response.json()["code"] == "loop_terminal"


# ------------------------------------------------------------------- ownership


def test_a_run_is_invisible_from_another_notebook(tmp_path):
    """Expected: read, list, advance and stop every ask the owning notebook."""
    client = make_client(tmp_path)
    blueprint_id, branch_id = create_blueprint(client, "Owner")
    other_id, other_branch = create_blueprint(client, "Other")
    run = create_run(client, blueprint_id, branch_id)

    assert client.get(f"/api/blueprints/{other_id}/loop-runs/{run['id']}").status_code == 404
    assert client.get(f"/api/blueprints/{other_id}/loop-runs").json()["items"] == []
    assert (
        client.post(
            f"/api/blueprints/{other_id}/loop-runs/{run['id']}/advance",
            json={"round": 2, "status": "paused", "proposals": []},
        ).status_code
        == 404
    )
    assert (
        client.post(
            f"/api/blueprints/{other_id}/loop-runs/{run['id']}/stop",
            json={"reason": "not mine"},
        ).status_code
        == 404
    )
    # A branch of the other notebook is not a baseline this one may freeze.
    wrong_branch = client.post(
        f"/api/blueprints/{other_id}/loop-runs", json=run_payload(branch_id)
    )
    assert wrong_branch.status_code == 422
    assert wrong_branch.json()["code"] == "invalid_reference"
    assert other_branch  # the other blueprint exists and its branch was refused


def test_a_baseline_decision_run_of_another_notebook_is_refused(tmp_path):
    client = make_client(tmp_path)
    blueprint_id, branch_id = create_blueprint(client, "Owner")
    other_id, other_branch = create_blueprint(client, "Other")

    # A decision run recorded in the other notebook.
    from axiom import store

    with client.app.state.database.write() as connection:  # type: ignore[attr-defined]
        connection.execute(
            """INSERT INTO decision_runs(id,blueprint_id,baseline_branch_id,baseline_rev,
                                          candidate_branch_id,candidate_rev,metric,engine_version,
                                          output_json)
               VALUES('run_other',?,?,0,?,0,'throughput','serial/1','{}')""",
            (other_id, other_branch, other_branch),
        )

    response = client.post(
        f"/api/blueprints/{blueprint_id}/loop-runs",
        json=run_payload(branch_id, baseline_run_id="run_other"),
    )
    assert response.status_code == 422, response.text
    assert response.json()["code"] == "invalid_reference"

    # The same run id inside its own notebook is accepted.
    inside = client.post(
        f"/api/blueprints/{other_id}/loop-runs",
        json=run_payload(other_branch, baseline_run_id="run_other"),
    )
    assert inside.status_code == 201, inside.text
    assert inside.json()["baseline_run_id"] == "run_other"


# ------------------------------------------------------- guards at the schema


def test_the_frozen_baseline_is_immutable_at_the_schema(tmp_path):
    """Expected: a raw writer cannot repoint the run at another baseline."""
    client = make_client(tmp_path)
    blueprint_id, branch_id = create_blueprint(client)
    run = create_run(client, blueprint_id, branch_id)

    path = client.app.state.database.path  # type: ignore[attr-defined]
    connection = sqlite3.connect(path)
    try:
        with pytest.raises(sqlite3.IntegrityError, match="replays against the baseline"):
            connection.execute(
                "UPDATE loop_runs SET baseline_json='{}' WHERE id=?", (run["id"],)
            )
        connection.rollback()
    finally:
        connection.close()


def test_a_settled_proposal_cannot_be_uncharged_at_the_schema(tmp_path):
    client = make_client(tmp_path)
    blueprint_id, branch_id = create_blueprint(client)
    run = create_run(client, blueprint_id, branch_id)
    path = client.app.state.database.path  # type: ignore[attr-defined]
    connection = sqlite3.connect(path)
    try:
        with pytest.raises(sqlite3.IntegrityError, match="settled proposal"):
            connection.execute(
                "UPDATE loop_proposals SET charged=0 WHERE loop_run_id=? AND id='mech-prefill'",
                (run["id"],),
            )
        connection.rollback()
        with pytest.raises(sqlite3.IntegrityError, match="settled proposal"):
            connection.execute(
                "UPDATE loop_proposals SET status='accepted' WHERE loop_run_id=? AND id='mech-prefill'",
                (run["id"],),
            )
        connection.rollback()
    finally:
        connection.close()


# ------------------------------------------------------------------ validation


@pytest.mark.parametrize(
    "overrides, message",
    [
        # A baseline that is not a frozen graph, caught by this module's own check.
        ({"baseline": {"nope": True}}, "frozen baseline"),
        ({"baseline": {"nodes": "no", "edges": []}}, "frozen baseline"),
        ({"objective": "   "}, "objective"),
        # The rest are the route's strict model: 422 before the store is reached.
        ({"max_proposals": 0}, None),
        ({"max_rounds": 0}, None),
        ({"budget": {"max_replays": -1, "max_minutes": 1}}, None),
        ({"semantic_fingerprint": ""}, None),
        ({"status": "nonsense"}, None),
    ],
)
def test_an_invalid_run_is_refused(tmp_path, overrides, message):
    client = make_client(tmp_path)
    blueprint_id, branch_id = create_blueprint(client)
    payload = run_payload(branch_id)
    payload.update(overrides)
    response = client.post(f"/api/blueprints/{blueprint_id}/loop-runs", json=payload)
    assert response.status_code == 422, response.text
    if message:
        assert message.lower() in json.dumps(response.json()).lower()


def test_a_blocked_candidate_is_never_charged(tmp_path):
    """AI-2: an undecided hard gate blocks the candidate; it was not replayed."""
    client = make_client(tmp_path)
    blueprint_id, branch_id = create_blueprint(client)
    response = client.post(
        f"/api/blueprints/{blueprint_id}/loop-runs",
        json=run_payload(
            branch_id,
            status="paused",
            proposals=[
                {
                    "proposal_id": "mech-assist",
                    "title": "Assist the review",
                    "semantic_fingerprint": "candidate-assist",
                    "status": "blocked_pending_evidence",
                    "blocked_on": ["machine_output_checked"],
                    "reason": "blocked pending evidence: machine_output_checked",
                    "cost_minutes": 1.0,
                }
            ],
        ),
    )
    assert response.status_code == 422, response.text
    assert "nothing is charged" in response.json()["message"]


# ------------------------------------------------------------------ migration


def _v33_database(path: Path) -> Path:
    """A notebook built the way the previous release reached schema 33."""
    connection = sqlite3.connect(path)
    connection.executescript(
        (Path(__file__).parent / "fixtures" / "schema_v1.sql").read_text(encoding="utf-8")
    )
    connection.close()
    connection = db_module.connect(path)
    try:
        for step in range(2, 34):
            apply_migration(
                connection, step, db_module.migration_script(step).read_text(encoding="utf-8")
            )
        assert connection.execute("PRAGMA user_version").fetchone()[0] == 33
    finally:
        connection.close()
    return path


def test_migration_034_is_atomic_and_keeps_the_notebook(tmp_path):
    """Expected: a failing statement in 034 rolls the whole file back to 33 with no
    loop table; a clean re-run reaches 35 and keeps every row."""
    path = _v33_database(tmp_path / "v33.db")
    connection = sqlite3.connect(path)
    connection.execute("INSERT INTO blueprints(id,title,mode) VALUES('bp34','Kept','business')")
    connection.execute(
        """INSERT INTO branches(id,blueprint_id,name,rev,graph_json)
           VALUES('br34','bp34','Baseline',0,'{"schema_version":1,"nodes":[],"edges":[]}')"""
    )
    connection.commit()
    connection.close()

    script = db_module.migration_script(34).read_text(encoding="utf-8")
    statements = split_statements(script)
    broken = "\n".join(statements[:1] + ["INSERT INTO no_such_table_w6b VALUES (1);"] + statements[1:])
    connection = db_module.connect(path)
    try:
        with pytest.raises(sqlite3.OperationalError, match="no_such_table_w6b"):
            apply_migration(connection, 34, broken)
        assert connection.execute("PRAGMA user_version").fetchone()[0] == 33
        names = {
            row[0]
            for row in connection.execute("SELECT name FROM sqlite_master WHERE type='table'")
        }
        assert "loop_runs" not in names and "loop_proposals" not in names
        assert connection.execute("PRAGMA integrity_check").fetchone()[0] == "ok"
    finally:
        connection.close()

    Database(path).initialize()
    with Database(path).connection() as read:
        assert read.execute("PRAGMA user_version").fetchone()[0] == SCHEMA_VERSION == 35
        names = {
            row[0] for row in read.execute("SELECT name FROM sqlite_master WHERE type='table'")
        }
        assert {"loop_runs", "loop_proposals"} <= names
        title = read.execute("SELECT title FROM blueprints WHERE id='bp34'").fetchone()[0]
        assert title == "Kept"


def test_a_fresh_install_has_the_loop_tables_at_schema_35(tmp_path):
    client = make_client(tmp_path)
    with client.app.state.database.connection() as connection:  # type: ignore[attr-defined]
        assert connection.execute("PRAGMA user_version").fetchone()[0] == SCHEMA_VERSION == 35
        runs = {
            row[1]: row[2]
            for row in connection.execute("PRAGMA table_info(loop_runs)").fetchall()
        }
        proposals = {
            row[1]: row[2]
            for row in connection.execute("PRAGMA table_info(loop_proposals)").fetchall()
        }
    assert {
        "id",
        "blueprint_id",
        "branch_id",
        "baseline_run_id",
        "baseline_digest",
        "baseline_json",
        "objective",
        "policy_version",
        "max_proposals",
        "max_rounds",
        "budget_json",
        "status",
        "rounds",
        "parent_proposal_id",
        "semantic_fingerprint",
        "counterexamples_json",
        "new_costs_json",
        "unresolved_evidence_json",
        "stopping_reason",
        "created_at",
        "updated_at",
    } == set(runs)
    assert {
        "id",
        "loop_run_id",
        "round",
        "parent_proposal_id",
        "title",
        "semantic_fingerprint",
        "addresses",
        "status",
        "reason",
        "hard_failure",
        "blocked_on_json",
        "counterexamples_json",
        "new_costs_json",
        "metrics_json",
        "cost_minutes",
        "charged",
        "settled_at",
        "created_at",
    } == set(proposals)
    assert MIGRATIONS_DIR.joinpath("034_loop_runs.sql").is_file()

def test_two_runs_in_one_notebook_may_reuse_a_proposal_id(tmp_path):
    """The loop's proposal id is unique inside a run, not across runs.

    The client derives deterministic proposal ids, so a second run on the same
    notebook proposes the same names. The run scopes the primary key; without that,
    the second save raised UNIQUE constraint failed: loop_proposals.id.
    """
    client = make_client(tmp_path)
    blueprint_id, branch_id = create_blueprint(client)
    first = create_run(client, blueprint_id, branch_id)
    second = create_run(
        client,
        blueprint_id,
        branch_id,
        semantic_fingerprint="round-2",
        stopping_reason="no acceptable redesign",
    )
    assert first["id"] != second["id"]
    for run in (first, second):
        proposals = stored_proposals(client, run["id"])
        assert [row["id"] for row in proposals] == [proposal["proposal_id"] for proposal in run["proposals"]]
