"""M2.2 — one word becomes a blueprint through two adapters.

Proves: replay is repeatable; an invalid edge commits nothing; a hosted run with
no credential fails visibly and never substitutes replay; the run state machine
records provider provenance; and the worker commits typed operations that the
event stream then delivers.
"""

from __future__ import annotations

import json
from uuid import uuid4

import pytest

from axiom.config import Settings
from axiom.orchestration import runs as R
from axiom.orchestration.worker import execute_once
from axiom.providers.replay import fixture_node_id, ReplayProvider
from axiom.providers.base import ProviderContext
from conftest import db_rows

ACCOUNTING_QUERY = "/v1/notebooks/{nb}/runs"


def _start_run(owner, notebook_id: str, branch_id: str, *, action: str = "explain",
               nodes: list[str] | None = None, scope_kind: str = "node",
               budget: dict | None = None) -> dict:
    body = {
        "schema_version": 1,
        "run_id": str(uuid4()),
        "branch_id": branch_id,
        "objective": "Explain the client intake bottleneck",
        "selected_node_ids": nodes or [],
        "scope_kind": scope_kind,
        "action": action,
        "budget": budget or {"max_elapsed_seconds": 90, "max_provider_calls": 3,
                             "max_cost_microusd": 50_000},
    }
    response = owner.client.post(ACCOUNTING_QUERY.format(nb=notebook_id), json=body,
                                 headers=owner.headers)
    return response.status_code, response.json()


def test_run_admission_records_scope_and_pins_the_snapshot(owner):
    created = owner.create_notebook("Accounting")
    status, body = _start_run(owner, created["notebook_id"], created["branch_id"])
    assert status == 202, body
    run = body["run"]
    assert run["state"] == "queued"
    assert run["input_seq"] == created["seq"]
    assert body["seq"] >= created["seq"]


def test_replay_blueprint_commits_once_and_is_repeatable(owner, settings, database_url):
    created = owner.create_notebook("Accounting")
    notebook_id, branch_id = created["notebook_id"], created["branch_id"]
    from axiom.storage.db import Database

    db = Database(database_url).open()
    try:
        status, body = _start_run(owner, notebook_id, branch_id)
        assert status == 202
        run_id = body["run"]["run_id"]
        first = execute_once(settings, db, worker_id="w1", run_id=run_id)
        assert first is not None and first.state == "completed", first
        snapshot = owner.snapshot(notebook_id)
        titles = sorted(n["title"] for b in snapshot["branches"] for n in b["nodes"])
        assert "Accounting" in titles
        assert "Client intake" in titles
        assert "Who decides a packet is complete?" in titles
        # Rival hypotheses stay hypotheses, not verified facts.
        statuses = {n["title"]: n["epistemic_status"] for b in snapshot["branches"]
                    for n in b["nodes"]}
        assert statuses["A key-format mismatch hid an uploaded schedule"] == "hypothesis"
        # A second pass over the same run writes nothing: the run is terminal.
        second = execute_once(settings, db, worker_id="w2", run_id=run_id)
        assert second is not None and second.operations == 0
        assert second.state == "completed"
        nodes_after = sorted(n["title"] for b in owner.snapshot(notebook_id)["branches"]
                             for n in b["nodes"])
        assert nodes_after == titles
    finally:
        db.close()


def test_invalid_edge_from_a_provider_commits_nothing(owner, settings, database_url):
    from axiom.providers.base import ProviderDraft
    from axiom.storage.db import Database

    created = owner.create_notebook("Invalid edge")
    notebook_id, branch_id = created["notebook_id"], created["branch_id"]
    status, body = _start_run(owner, notebook_id, branch_id)
    assert status == 202
    run_id = body["run"]["run_id"]

    class BrokenProvider:
        name = "replay"

        def complete(self, context):  # noqa: ANN001
            return ProviderDraft(operations=[
                {"kind": "create_node", "node_id": str(uuid4()), "node_type": "concept",
                 "title": "Valid first step", "epistemic_status": "unknown"},
                {"kind": "connect_nodes", "edge_id": str(uuid4()),
                 "from_node_id": str(uuid4()), "to_node_id": str(uuid4()),
                 "relation": "depends_on", "epistemic_status": "inference"},
            ], charged_microusd=0)

    import axiom.providers.registry as registry

    monkeypatch = pytest.MonkeyPatch()
    monkeypatch.setattr(registry, "provider_for",
                        lambda settings, requested: BrokenProvider())
    db = Database(database_url).open()
    try:
        outcome = execute_once(settings, db, worker_id="w-invalid", run_id=run_id)
    finally:
        db.close()
        monkeypatch.undo()
    assert outcome is not None
    assert outcome.state == "paused"
    assert outcome.stop_reason in {"validation_failed", "needs_evidence"}
    snapshot = owner.snapshot(notebook_id)
    nodes = [n for b in snapshot["branches"] for n in b["nodes"]]
    assert nodes == [], "no operation from a failed batch may land"
    events = db_rows(database_url,
                     "SELECT event_kind, changes FROM notebook_events "
                     "WHERE notebook_id = %s ORDER BY seq", (notebook_id,))
    # Durable run-state events exist; no command_committed event was ever written.
    assert [e["event_kind"] for e in events].count("command_committed") == 0
    assert "paused" in json.dumps(events)


def test_hosted_without_a_credential_fails_visibly(owner, settings, database_url):
    from axiom.storage.db import Database

    created = owner.create_notebook("Hosted missing key")
    notebook_id, branch_id = created["notebook_id"], created["branch_id"]
    # Admit a run that names the hosted route explicitly.
    with Database(database_url).transaction() as conn:
        R.admit_run(
            conn, notebook_id=__import__("uuid").UUID(notebook_id),
            branch_id=__import__("uuid").UUID(branch_id),
            owner_id=__import__("uuid").UUID(owner.user_id), run_id=uuid4(),
            objective="live call", selected_node_ids=[], budget=R.RunLimits(90, 3, 50000),
            scope_kind="node", action="explain", user_text=None,
            provider="hosted", model="generic-fast-1",
            policy_calls=3, policy_cost=50000, policy_seconds=90,
        )
    hosted_settings = type(settings)(**{**settings.__dict__, "provider_mode": "hosted",
                                        "hosted_api_key": None})
    db = Database(database_url).open()
    try:
        with db.transaction() as conn:
            row = conn.execute("SELECT run_id FROM runs WHERE notebook_id = %s LIMIT 1",
                               (notebook_id,)).fetchone()
        outcome = execute_once(hosted_settings, db, worker_id="w-hosted",
                               run_id=str(row["run_id"]))
    finally:
        db.close()
    assert outcome is not None
    assert outcome.state == "failed"
    assert outcome.stop_reason == "unavailable"
    assert any("no credential" in note or "credential" in note for note in outcome.notes)
    snapshot = owner.snapshot(notebook_id)
    assert all(not b["nodes"] for b in snapshot["branches"])
    run_state = db_rows(database_url,
                        "SELECT state, stop_reason, provider FROM runs WHERE notebook_id = %s",
                        (notebook_id,))[0]
    assert run_state["state"] == "failed"
    assert run_state["provider"] == "hosted"


def test_replay_and_provider_provenance_are_recorded(owner, settings, database_url):
    from axiom.storage.db import Database

    created = owner.create_notebook("Provenance")
    notebook_id, branch_id = created["notebook_id"], created["branch_id"]
    status, body = _start_run(owner, notebook_id, branch_id)
    db = Database(database_url).open()
    try:
        execute_once(settings, db, worker_id="w-prov", run_id=body["run"]["run_id"])
    finally:
        db.close()
    row = db_rows(database_url,
                  "SELECT provider, provider_calls, charged_microusd, state "
                  "FROM runs WHERE notebook_id = %s", (notebook_id,))[0]
    assert row["provider"] == "replay"
    assert row["provider_calls"] == 1
    assert row["state"] == "completed"
    version = db_rows(database_url,
                      "SELECT actor_kind, run_id FROM object_versions "
                      "WHERE notebook_id = %s LIMIT 1", (notebook_id,))[0]
    assert version["actor_kind"] == "worker"
    assert str(version["run_id"]) == body["run"]["run_id"]
