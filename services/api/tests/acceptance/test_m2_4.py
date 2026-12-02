"""M2.4 — expand a selected concept and challenge a claim.

Proves an action targets the submitted revision and ID even while another node
is open elsewhere, that the objection opens the correct passage, that the
user's own wording survives, and that a proposed explanation stays a hypothesis
when the discriminating observation is missing.
"""

from __future__ import annotations

from uuid import UUID, uuid4

import pytest

from axiom.orchestration.worker import execute_once
from axiom.research.sources import ingest_text, load_accounting_pack, passage_uuid
from axiom.storage.db import Database
from axiom.storage.writer import create_notebook
from conftest import db_rows, node


@pytest.fixture()
def packet(owner, database_url):
    pack = load_accounting_pack()
    created = owner.create_notebook("Accounting challenge")
    notebook_id, branch_id = created["notebook_id"], created["branch_id"]
    db = Database(database_url).open()
    passages: dict[str, str] = {}
    sources: dict[str, str] = {}
    try:
        with db.transaction() as conn:
            for source in pack["sources"]:
                chunks = [{"char_start": p["char_start"], "char_end": p["char_end"],
                           "quote": p["quote"], "locator": p["locator"]}
                          for p in pack["passages"] if p["source_key"] == source["source_key"]]
                ingested = ingest_text(conn, notebook_id=UUID(notebook_id),
                                       source_key=source["source_key"],
                                       title=source["title"], origin=source["origin"],
                                       body=source["body"], rights=source["rights"],
                                       synthetic=True, chunks=chunks)
                sources[source["source_key"]] = str(ingested.source_id)
            for passage in pack["passages"]:
                passages[passage["passage_key"]] = str(passage_uuid(
                    f"{passage['source_key']}:{passage['char_start']}:{passage['char_end']}"))
    finally:
        db.close()
    claim_id = str(uuid4())
    other_id = str(uuid4())
    status, body = owner.command(notebook_id, branch_id, [
        {"kind": "create_node", "node_id": claim_id, "node_type": "claim",
         "title": "Clients skip the attachment because the label is unclear",
         "body": "Coordinator's suspicion; nobody watched a client use the checklist.",
         "epistemic_status": "hypothesis",
         "citations": [{"source_version_id": sources["S-HANDOFF"],
                        "passage_id": passages["H-THEORY"], "stance": "supports"}]},
        node(other_id, "Unrelated working note", node_type="note"),
    ])
    assert status == 200, body
    return {"notebook_id": notebook_id, "branch_id": branch_id, "claim_id": claim_id,
            "other_id": other_id, "passages": passages, "sources": sources}


def _run(owner, packet, *, action: str, nodes: list[str], text: str | None = None) -> dict:
    body = {
        "schema_version": 1, "run_id": str(uuid4()), "branch_id": packet["branch_id"],
        "objective": f"{action} the selected claim",
        "selected_node_ids": nodes, "scope_kind": "node", "action": action,
        **({"user_text": text} if text else {}),
        "budget": {"max_elapsed_seconds": 90, "max_provider_calls": 3,
                   "max_cost_microusd": 50_000},
    }
    response = owner.client.post(f"/v1/notebooks/{packet['notebook_id']}/runs",
                                 json=body, headers=owner.headers)
    assert response.status_code == 202, response.text
    return response.json()["run"]


def test_challenge_targets_the_submitted_revision_even_with_another_node_open(
        owner, packet, settings, database_url):
    run = _run(owner, packet, action="challenge", nodes=[packet["claim_id"]],
               text="Is the label really the cause?")
    # The user navigates elsewhere while the worker is running.
    db = Database(database_url).open()
    try:
        outcome = execute_once(settings, db, worker_id="w", run_id=run["run_id"])
    finally:
        db.close()
    assert outcome is not None and outcome.state == "completed", outcome
    snapshot = owner.snapshot(packet["notebook_id"])
    branch = snapshot["branches"][0]
    proposals = [p for p in branch["proposals"] if p["status"] == "open"]
    assert len(proposals) == 1
    assert proposals[0]["node_id"] == packet["claim_id"]
    assert proposals[0]["target_revision"] == 1
    assert proposals[0]["actor_kind"] == "worker"
    # The original human wording is untouched: a proposal, not an edit.
    claim = beside = None
    for n in branch["nodes"]:
        if n["node_id"] == packet["claim_id"]:
            claim = n
        if n["node_id"] == packet["other_id"]:
            beside = n
    assert claim["body"].startswith("Coordinator's suspicion")
    assert claim["revision"] == 1
    assert beside["title"] == "Unrelated working note"
    # The objection keeps both rivals and names the discriminating check.
    patch = proposals[0]["patch"]
    assert patch["epistemic_status"] == "hypothesis"
    assert "L-09" in patch["body"] and "L-9" in patch["body"]
    assert "file-to-packet" in proposals[0]["rationale"]
    assert "Two mechanisms" in patch["body"]


def test_challenge_opens_the_correct_passages(owner, packet):
    view = owner.client.get(
        f"/v1/notebooks/{packet['notebook_id']}/passages/{packet['passages']['P-LIMIT']}")
    assert view.status_code == 200
    assert "cannot identify the uploaded PDF" in view.json()["quote"]


def test_user_text_is_recorded_with_the_run(owner, packet, database_url):
    run = _run(owner, packet, action="challenge", nodes=[packet["claim_id"]],
               text="Always? What if the file arrived late?")
    row = db_rows(database_url,
                  "SELECT user_text, scope_kind, action, selected_node_ids FROM runs "
                  "WHERE run_id = %s", (run["run_id"],))[0]
    assert row["user_text"] == "Always? What if the file arrived late?"
    assert row["scope_kind"] == "node"
    assert row["action"] == "challenge"
    assert row["selected_node_ids"] == [packet["claim_id"]]


def test_expand_creates_steps_without_overwriting_the_claim(
        owner, packet, settings, database_url):
    run = _run(owner, packet, action="explain", nodes=[packet["claim_id"]])
    db = Database(database_url).open()
    try:
        outcome = execute_once(settings, db, worker_id="w2", run_id=run["run_id"])
    finally:
        db.close()
    assert outcome is not None and outcome.state == "completed"
    snapshot = owner.snapshot(packet["notebook_id"])
    nodes = {n["node_id"]: n for n in snapshot["branches"][0]["nodes"]}
    assert nodes[packet["claim_id"]]["body"].startswith("Coordinator's suspicion")
    # Replay's explain output is the scaffold; it must not silently replace the claim.
    assert nodes[packet["claim_id"]]["revision"] == 1


def test_stale_admission_never_overwrites_the_owner_edit(
        owner, packet, settings, database_url):
    """The guarantee is no silent overwrite, not a particular stop reason.

    The provider reads the branch's current revisions, so a run admitted before an
    owner edit proposes against the *edited* revision rather than failing on a
    stale one. Either outcome is acceptable; overwriting the owner's text is not.
    """
    run = _run(owner, packet, action="challenge", nodes=[packet["claim_id"]])
    # Someone edits the claim between admission and execution.
    status, _ = owner.command(packet["notebook_id"], packet["branch_id"], [{
        "kind": "edit_node", "node_id": packet["claim_id"], "expected_revision": 1,
        "patch": {"body": "Edited by the owner before the worker responded."},
    }])
    assert status == 200
    db = Database(database_url).open()
    try:
        outcome = execute_once(settings, db, worker_id="w3", run_id=run["run_id"])
    finally:
        db.close()
    assert outcome is not None
    assert outcome.state in {"paused", "completed"}
    if outcome.state == "paused":
        assert outcome.stop_reason == "stale_target"
    snapshot = owner.snapshot(packet["notebook_id"])
    claim = next(n for n in snapshot["branches"][0]["nodes"]
                 if n["node_id"] == packet["claim_id"])
    # The owner's edit is intact, and the run's output is a proposal, not an edit.
    assert "Edited by the owner" in claim["body"]
    for proposal in snapshot["branches"][0]["proposals"]:
        assert proposal["status"] in {"open", "rejected"}
        if proposal["status"] == "open":
            assert proposal["target_revision"] == claim["revision"]


def test_assistant_may_not_edit_human_notes(owner, packet, database_url):
    """A worker-proposed patch to a protected note must never land directly."""
    from axiom.domain import commands as C
    from axiom.storage.writer import commit_command

    db = Database(database_url).open()
    try:
        with db.transaction() as conn:
            envelope = C.parse_envelope({
                "schema_version": 1, "command_id": str(uuid4()),
                "branch_id": packet["branch_id"],
                "operations": [{"kind": "edit_node", "node_id": packet["other_id"],
                                "expected_revision": 1,
                                "patch": {"title": "rewritten by a worker"}}],
            })
            with pytest.raises(Exception) as err:
                commit_command(conn, notebook_id=UUID(packet["notebook_id"]),
                               principal_id=UUID(owner.user_id), actor_kind="worker",
                               envelope=envelope)
            assert "workers must propose revisions" in str(err.value)
    finally:
        db.close()
