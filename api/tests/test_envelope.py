"""W2b / F05 / M1.4: one authorization envelope for every outward rendering.

The envelope is read in one transaction and returned in full, so export, print,
clipboard and provider packets are built from a single answer instead of three
reads that can each observe a different moment.
"""

from __future__ import annotations

import sqlite3
from datetime import datetime, timedelta
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from axiom import envelope, store
from axiom.config import Settings
from axiom.graph import GraphIn
from axiom.main import create_app

ALL_FACTS = set(envelope.FACT_IDS)


def _node(node_id: str, family: str, **data) -> dict:
    return {
        "id": node_id,
        "type": "card",
        "position": {"x": 0, "y": 0},
        "data": {"family": family, "title": node_id.title(), **data},
    }


def make_world(tmp_path: Path, *, raise_server_exceptions: bool = True):
    client = TestClient(
        create_app(Settings.for_test(tmp_path)),
        raise_server_exceptions=raise_server_exceptions,
    )
    database = client.app.state.database  # type: ignore[attr-defined]
    created = store.create_blueprint(
        database,
        title="Envelope check",
        mode="business",
        graph=GraphIn(
            nodes=[
                _node("release", "process", activeSeconds=None, batchSize=1, resourceId="reviewer"),
                _node("mid", "process", activeSeconds=None, batchSize=1, resourceId="reviewer"),
            ],
            edges=[],
        ),
    )
    blueprint_id = created["blueprint"]["id"]
    return client, database, blueprint_id, created["branch_id"]


def fetch(client, blueprint_id, branch_id=None, destination="markdown"):
    query = f"destination={destination}"
    if branch_id:
        query += f"&branch_id={branch_id}"
    return client.get(f"/api/blueprints/{blueprint_id}/outward-envelope?{query}")


def share_source(database, blueprint_id, *, title="Operator note", scope="shareable") -> str:
    return store.add_source(
        database,
        blueprint_id,
        title=title,
        text="The reviewer released four of eighteen exceptions after the cutoff.",
        share_scope=scope,
    )["id"]


def link(database, blueprint_id, child, parent, permission="shareable", branch_id=None):
    payload = {
        "child_kind": child[0],
        "child_id": child[1],
        "parent_kind": parent[0],
        "parent_id": parent[1],
        "permission": permission,
    }
    if branch_id:
        payload["branch_id"] = branch_id
    return store.add_claim_dependency(database, blueprint_id, payload)


def test_a_permitted_excerpt_passes_with_a_complete_envelope(tmp_path):
    """Positive control: nothing private, nothing blocked, nothing withheld."""
    client, database, blueprint_id, branch_id = make_world(tmp_path)
    source_id = share_source(database, blueprint_id)
    link(database, blueprint_id, ("calculation", "contribution"), ("source", source_id))

    response = fetch(client, blueprint_id, branch_id, "print")
    assert response.status_code == 200, response.text
    body = response.json()
    assert body["destination"] == "print"
    assert body["blueprint_id"] == blueprint_id
    assert body["branch_id"] == branch_id
    assert body["branch_revision"] == 0
    assert body["blocked"] == []
    assert body["restricted"] is False
    assert set(body["permitted_fact_ids"]) == ALL_FACTS
    assert body["withheld_fact_ids"] == []
    assert [(s["id"], s["version"], s["scope"]) for s in body["sources"]] == [
        (source_id, 1, "shareable")
    ]
    assert body["envelope_id"].startswith("env_")
    assert len(body["policy_revision"]) == 64
    assert len(body["permitted_fingerprint"]) == 64


def test_the_envelope_expires_soon_after_it_is_issued(tmp_path):
    client, _database, blueprint_id, branch_id = make_world(tmp_path)
    body = fetch(client, blueprint_id, branch_id).json()
    issued = datetime.fromisoformat(body["issued_at"].replace("Z", "+00:00"))
    expires = datetime.fromisoformat(body["expires_at"].replace("Z", "+00:00"))
    assert (expires - issued).total_seconds() == body["ttl_seconds"] == 300
    # A short life: a prepared artifact is a statement about one moment.
    assert body["ttl_seconds"] <= 600
    second = fetch(client, blueprint_id, branch_id).json()
    assert second["envelope_id"] != body["envelope_id"]


def test_an_unknown_destination_is_refused(tmp_path):
    client, _database, blueprint_id, branch_id = make_world(tmp_path)
    for destination in ("email", "", "PRINT"):
        response = client.get(
            f"/api/blueprints/{blueprint_id}/outward-envelope"
            f"?destination={destination}&branch_id={branch_id}"
        )
        assert response.status_code == 422, destination
    assert client.get(f"/api/blueprints/{blueprint_id}/outward-envelope").status_code == 422
    for destination in ("markdown", "print", "provider", "clipboard"):
        assert fetch(client, blueprint_id, branch_id, destination).json()["destination"] == destination


def test_ownership_is_checked(tmp_path):
    client, database, blueprint_id, _branch_id = make_world(tmp_path)
    other = store.create_blueprint(
        database,
        title="Someone else",
        mode="business",
        graph=GraphIn(nodes=[_node("x", "process", activeSeconds=None)], edges=[]),
    )
    assert fetch(client, "bp_missing").status_code == 404
    foreign = fetch(client, blueprint_id, other["branch_id"])
    assert foreign.status_code == 404
    assert fetch(client, blueprint_id, "br_missing").status_code == 404


def test_a_scope_change_between_two_reads_changes_the_policy_revision(tmp_path):
    client, database, blueprint_id, branch_id = make_world(tmp_path)
    source_id = share_source(database, blueprint_id)
    first = fetch(client, blueprint_id, branch_id).json()
    unchanged = fetch(client, blueprint_id, branch_id).json()
    assert unchanged["policy_revision"] == first["policy_revision"]

    store.set_source_share(database, source_id, "private")
    second = fetch(client, blueprint_id, branch_id).json()
    assert second["policy_revision"] != first["policy_revision"]
    assert second["sources"][0]["scope"] == "private"
    assert second["restricted"] is True
    assert set(second["permitted_fact_ids"]) <= {"claims"}  # no claim card exists to withhold

    # And a private observation is part of the same revision.
    store.set_source_share(database, source_id, "shareable")
    log = store.add_field_log(
        database,
        branch_id,
        {
            "node_id": "release",
            "input_key": "activeSeconds",
            "observed_at": "2026-12-01",
            "source_type": "operator_report",
            "sample_scope": "two timed runs",
            "observation": "Two timed runs of the release step.",
            "value_text": "12",
            "unit": "minutes",
            "verdict": "unresolved",
            "share_scope": "shareable",
            "base_rev": 0,
        },
    )
    shareable_log = fetch(client, blueprint_id, branch_id).json()
    store.set_log_share(database, log["id"], "private")
    private_log = fetch(client, blueprint_id, branch_id).json()
    assert private_log["policy_revision"] != shareable_log["policy_revision"]
    assert private_log["restricted"] is True


def test_a_withdrawn_root_blocks_the_leaf_through_three_links(tmp_path):
    """PROOF-2: the chain is walked to its root, not only to the direct parent."""
    client, database, blueprint_id, branch_id = make_world(tmp_path)
    root = share_source(database, blueprint_id)
    link(database, blueprint_id, ("field", "release"), ("source", root), branch_id=branch_id)
    link(database, blueprint_id, ("field", "mid"), ("field", "release"), branch_id=branch_id)
    link(
        database,
        blueprint_id,
        ("calculation", "contribution"),
        ("field", "mid"),
        branch_id=branch_id,
    )
    assert fetch(client, blueprint_id, branch_id).json()["blocked"] == []

    store.set_source_share(database, root, "private")
    body = fetch(client, blueprint_id, branch_id).json()
    assert body["blocked"] == [
        "calculation:contribution",
        "field:mid",
        "field:release",
    ]
    path = " ".join(body["reasons"]["calculation:contribution"])
    assert "itself blocked" in path
    assert f"source {root}" in path
    # A blocked chain withholds every modeled fact, not only the leaf.
    assert set(body["permitted_fact_ids"]) <= {"claims"}


def test_missing_ancestry_blocks(tmp_path):
    client, database, blueprint_id, branch_id = make_world(tmp_path)
    # A parent source that was never saved is recorded as unknown, never guessed.
    link(
        database,
        blueprint_id,
        ("field", "release"),
        ("source", "src_never_saved"),
        branch_id=branch_id,
    )
    body = fetch(client, blueprint_id, branch_id).json()
    assert body["blocked"] == ["field:release"]
    assert "missing" in body["reasons"]["field:release"][0]

    # A parent that existed when it was reviewed and has since disappeared blocks too.
    keeper = share_source(database, blueprint_id, title="Soon gone")
    link(
        database,
        blueprint_id,
        ("field", "mid"),
        ("source", keeper),
        branch_id=branch_id,
    )
    assert "field:mid" not in fetch(client, blueprint_id, branch_id).json()["blocked"]
    with database.write() as connection:
        connection.execute("PRAGMA foreign_keys = OFF")
        connection.execute("DELETE FROM sources WHERE id=?", (keeper,))
    body = fetch(client, blueprint_id, branch_id).json()
    assert "field:mid" in body["blocked"]
    assert "missing" in body["reasons"]["field:mid"][0]


def test_cyclic_ancestry_blocks_even_when_every_link_is_shareable(tmp_path):
    client, database, blueprint_id, branch_id = make_world(tmp_path)
    link(database, blueprint_id, ("field", "release"), ("field", "mid"), branch_id=branch_id)
    link(database, blueprint_id, ("field", "mid"), ("field", "release"), branch_id=branch_id)
    body = fetch(client, blueprint_id, branch_id).json()
    assert body["blocked"] == ["field:mid", "field:release"]
    assert any("cycle" in reason for reason in body["reasons"]["field:release"])


def test_a_claim_card_survives_when_its_own_source_is_shareable(tmp_path):
    """The excerpt rule: a private record elsewhere withholds numbers but not a
    claim that traces to a shareable source; a blocked claim and an unattributed
    one are withheld."""
    client, database, blueprint_id, branch_id = make_world(tmp_path)
    shared = share_source(database, blueprint_id, title="Shared note")
    share_source(database, blueprint_id, title="Private note", scope="private")
    graph = store.get_branch(database, branch_id)["graph"]
    graph["nodes"] += [
        _node("claim-ok", "evidence", sourceId=shared, review="supported"),
        _node("claim-blocked", "evidence", sourceId=shared, review="supported"),
        _node("claim-loose", "evidence", review="assumed"),
    ]
    store.save_branch(database, branch_id, 0, GraphIn(**graph))
    link(
        database,
        blueprint_id,
        ("field", "claim-blocked"),
        ("source", "src_never_saved"),
        branch_id=branch_id,
    )
    body = fetch(client, blueprint_id, branch_id).json()
    assert body["restricted"] is True
    assert body["permitted_claim_ids"] == ["claim-ok"]
    assert "claims" in body["permitted_fact_ids"]
    # Numbers and the selection do not leave while anything is restricted.
    assert "contribution" not in body["permitted_fact_ids"]
    assert "selection" not in body["permitted_fact_ids"]
    assert body["branch_revision"] == 1


def test_a_private_observation_named_by_a_field_withholds_that_lineage(tmp_path):
    """Lineage: the field's own observation is private, so its fact and every
    cumulative result containing it is withheld, as the client rule states."""
    client, database, blueprint_id, branch_id = make_world(tmp_path)
    log = store.add_field_log(
        database,
        branch_id,
        {
            "node_id": "release",
            "input_key": "activeSeconds",
            "observed_at": "2026-12-01",
            "source_type": "operator_report",
            "sample_scope": "two timed runs",
            "observation": "Two timed runs of the release step.",
            "value_text": "12",
            "unit": "minutes",
            "verdict": "unresolved",
            "share_scope": "shareable",
            "base_rev": 0,
        },
    )
    graph = store.get_branch(database, branch_id)["graph"]
    release = next(node for node in graph["nodes"] if node["id"] == "release")
    release["data"]["fieldMeta"] = {"activeSeconds": {"claimId": log["id"]}}
    store.save_branch(database, branch_id, 0, GraphIn(**graph))
    clean = fetch(client, blueprint_id, branch_id).json()
    assert set(clean["permitted_fact_ids"]) == ALL_FACTS

    store.set_log_share(database, log["id"], "private")
    body = fetch(client, blueprint_id, branch_id).json()
    # restricted (a private observation exists) withholds everything modeled.
    assert body["restricted"] is True
    assert set(body["withheld_fact_ids"]) >= {"minutes", "contribution", "fee"}


def test_a_failed_permission_read_returns_an_error_and_no_envelope(tmp_path, monkeypatch):
    client, _database, blueprint_id, branch_id = make_world(tmp_path, raise_server_exceptions=False)

    def broken(_db, _blueprint_id):
        raise sqlite3.OperationalError("database is locked")

    monkeypatch.setattr(store, "outward_blockers", broken)
    response = fetch(client, blueprint_id, branch_id)
    assert response.status_code == 500
    assert "envelope_id" not in response.text
    assert "permitted_fact_ids" not in response.text


def test_a_write_cannot_land_in_the_middle_of_the_read(tmp_path, monkeypatch):
    """One consistent read: while the envelope is being assembled, a second
    connection cannot commit a scope change into it."""
    client, database, blueprint_id, branch_id = make_world(tmp_path)
    source_id = share_source(database, blueprint_id)
    real = store.outward_blockers
    outcome: dict[str, object] = {}

    def probing(db, bid):
        competing = sqlite3.connect(str(database.path), isolation_level=None, timeout=0.05)
        try:
            competing.execute("BEGIN IMMEDIATE")
            competing.execute("UPDATE sources SET share_scope='private' WHERE id=?", (source_id,))
            try:
                competing.execute("COMMIT")
                outcome["committed"] = True
            except sqlite3.OperationalError as error:
                outcome["committed"] = False
                outcome["error"] = str(error)
                competing.execute("ROLLBACK")
        except sqlite3.OperationalError as error:
            outcome["committed"] = False
            outcome["error"] = str(error)
        finally:
            competing.close()
        return real(db, bid)

    monkeypatch.setattr(store, "outward_blockers", probing)
    body = fetch(client, blueprint_id, branch_id).json()
    assert outcome["committed"] is False, outcome
    assert body["sources"][0]["scope"] == "shareable"
    assert body["blocked"] == []


@pytest.mark.parametrize("destination", ["markdown", "print", "provider", "clipboard"])
def test_every_destination_gets_the_same_policy(tmp_path, destination):
    """Handbook 406: the same policy applies to prose, exports, print, clipboard
    and provider packets."""
    client, database, blueprint_id, branch_id = make_world(tmp_path)
    root = share_source(database, blueprint_id)
    link(database, blueprint_id, ("field", "release"), ("source", root), branch_id=branch_id)
    store.set_source_share(database, root, "private")
    body = fetch(client, blueprint_id, branch_id, destination).json()
    assert body["blocked"] == ["field:release"]
    assert set(body["permitted_fact_ids"]) <= {"claims"}


# ---------------------------------------------------------------------------
# Prepared print: generation ID, expiry, release (D-05)
# ---------------------------------------------------------------------------


def release(client, blueprint_id, envelope_id, generation_id):
    return client.post(
        f"/api/blueprints/{blueprint_id}/print-artifacts/release",
        json={"envelope_id": envelope_id, "generation_id": generation_id},
    )


def prepare_print(client, blueprint_id, branch_id):
    body = fetch(client, blueprint_id, branch_id, "print").json()
    return body["envelope_id"], body["generation_id"], body


def test_a_prepared_print_carries_an_expiry_and_a_generation_id(tmp_path):
    client, _database, blueprint_id, branch_id = make_world(tmp_path)
    envelope_id, generation_id, body = prepare_print(client, blueprint_id, branch_id)
    assert generation_id.startswith("gen_") and len(generation_id) == 20
    assert body["expires_at"] > body["issued_at"]

    released = release(client, blueprint_id, envelope_id, generation_id)
    assert released.status_code == 200, released.text
    assert released.json()["released"] is True
    assert released.json()["generation_id"] == generation_id
    assert released.json()["expires_at"] == body["expires_at"]


def test_the_generation_changes_with_the_branch_scope_and_destination(tmp_path):
    client, database, blueprint_id, branch_id = make_world(tmp_path)
    source_id = share_source(database, blueprint_id)
    base = fetch(client, blueprint_id, branch_id, "print").json()["generation_id"]
    assert fetch(client, blueprint_id, branch_id, "print").json()["generation_id"] == base
    assert fetch(client, blueprint_id, branch_id, "markdown").json()["generation_id"] != base

    store.set_source_share(database, source_id, "private")
    after_scope = fetch(client, blueprint_id, branch_id, "print").json()["generation_id"]
    assert after_scope != base

    graph = store.get_branch(database, branch_id)["graph"]
    graph["nodes"].append(_node("extra", "process", activeSeconds=None))
    store.save_branch(database, branch_id, 0, GraphIn(**graph))
    assert fetch(client, blueprint_id, branch_id, "print").json()["generation_id"] != after_scope


def test_an_expired_print_is_refused_with_a_named_error(tmp_path, monkeypatch):
    client, _database, blueprint_id, branch_id = make_world(tmp_path)
    envelope_id, generation_id, body = prepare_print(client, blueprint_id, branch_id)
    expires = datetime.fromisoformat(body["expires_at"].replace("Z", "+00:00"))

    monkeypatch.setattr(envelope, "_now", lambda: expires - timedelta(seconds=1))
    assert release(client, blueprint_id, envelope_id, generation_id).status_code == 200

    monkeypatch.setattr(envelope, "_now", lambda: expires)
    refused = release(client, blueprint_id, envelope_id, generation_id)
    assert refused.status_code == 410
    assert refused.json()["code"] == "print_expired"
    # Once refused it stays refused; the artifact is gone, not merely late.
    monkeypatch.setattr(envelope, "_now", lambda: expires - timedelta(seconds=1))
    assert release(client, blueprint_id, envelope_id, generation_id).json()["code"] == "print_unknown"


def test_a_different_generation_id_is_refused(tmp_path):
    client, _database, blueprint_id, branch_id = make_world(tmp_path)
    envelope_id, generation_id, _ = prepare_print(client, blueprint_id, branch_id)
    refused = release(client, blueprint_id, envelope_id, "gen_0000000000000000")
    assert refused.status_code == 409
    assert refused.json()["code"] == "print_generation_mismatch"
    # The right ID still works: a wrong guess does not consume the artifact.
    assert release(client, blueprint_id, envelope_id, generation_id).status_code == 200


def test_a_scope_change_after_preparing_refuses_the_print(tmp_path):
    client, database, blueprint_id, branch_id = make_world(tmp_path)
    source_id = share_source(database, blueprint_id)
    envelope_id, generation_id, _ = prepare_print(client, blueprint_id, branch_id)
    store.set_source_share(database, source_id, "private")
    refused = release(client, blueprint_id, envelope_id, generation_id)
    assert refused.status_code == 409
    assert refused.json()["code"] == "print_generation_mismatch"
    assert "changed after this print was prepared" in refused.json()["message"]


def test_a_branch_save_after_preparing_refuses_the_print(tmp_path):
    client, database, blueprint_id, branch_id = make_world(tmp_path)
    envelope_id, generation_id, _ = prepare_print(client, blueprint_id, branch_id)
    graph = store.get_branch(database, branch_id)["graph"]
    graph["nodes"].append(_node("extra", "process", activeSeconds=None))
    store.save_branch(database, branch_id, 0, GraphIn(**graph))
    refused = release(client, blueprint_id, envelope_id, generation_id)
    assert refused.json()["code"] == "print_generation_mismatch"


def test_only_a_prepared_print_can_be_released(tmp_path):
    client, database, blueprint_id, branch_id = make_world(tmp_path)
    other = store.create_blueprint(
        database,
        title="Someone else",
        mode="business",
        graph=GraphIn(nodes=[_node("x", "process", activeSeconds=None)], edges=[]),
    )["blueprint"]["id"]
    envelope_id, generation_id, _ = prepare_print(client, blueprint_id, branch_id)
    unknown = release(client, blueprint_id, "env_made_up", generation_id)
    assert (unknown.status_code, unknown.json()["code"]) == (404, "print_unknown")
    # Another project cannot release this one's artifact.
    foreign = release(client, other, envelope_id, generation_id)
    assert (foreign.status_code, foreign.json()["code"]) == (404, "print_unknown")
    # A markdown envelope is not a print artifact.
    markdown = fetch(client, blueprint_id, branch_id, "markdown").json()
    again = release(client, blueprint_id, markdown["envelope_id"], markdown["generation_id"])
    assert again.json()["code"] == "print_unknown"


def test_a_restricted_claim_never_reaches_the_printed_envelope(tmp_path):
    """The chain: board claim -> envelope -> print release. A claim whose ancestry
    runs through three links to a private root is absent from the print envelope,
    and withdrawing the root afterwards stops a print already prepared."""
    client, database, blueprint_id, branch_id = make_world(tmp_path)
    root = share_source(database, blueprint_id, title="Root note")
    graph = store.get_branch(database, branch_id)["graph"]
    graph["nodes"] += [
        _node("claim-chain", "evidence", sourceId=root, review="supported"),
        _node("claim-clean", "evidence", sourceId=root, review="supported"),
    ]
    store.save_branch(database, branch_id, 0, GraphIn(**graph))
    link(database, blueprint_id, ("field", "release"), ("source", root), branch_id=branch_id)
    link(database, blueprint_id, ("calculation", "mid"), ("field", "release"), branch_id=branch_id)
    link(database, blueprint_id, ("field", "claim-chain"), ("calculation", "mid"), branch_id=branch_id)

    prepared = fetch(client, blueprint_id, branch_id, "print").json()
    assert prepared["blocked"] == []
    assert prepared["permitted_claim_ids"] == ["claim-chain", "claim-clean"]
    assert release(client, blueprint_id, prepared["envelope_id"], prepared["generation_id"]).status_code == 200

    store.set_source_share(database, root, "private")
    # Prepared before the withdrawal: refused at the printer.
    refused = release(client, blueprint_id, prepared["envelope_id"], prepared["generation_id"])
    assert refused.json()["code"] == "print_generation_mismatch"
    # Prepared again: the chain is blocked to the leaf and the claim is absent.
    after = fetch(client, blueprint_id, branch_id, "print").json()
    assert after["blocked"] == ["calculation:mid", "field:claim-chain", "field:release"]
    assert "claim-chain" not in after["permitted_claim_ids"]
    assert after["permitted_claim_ids"] == []
    assert set(after["permitted_fact_ids"]) <= {"claims"}
    # The second prepare is itself releasable: the gate is about freshness, not about blocking.
    assert release(client, blueprint_id, after["envelope_id"], after["generation_id"]).status_code == 200


def test_a_claim_card_is_permitted_only_when_every_parent_in_its_chain_is_a_graph_node(tmp_path):
    """R1-13: the journey's first setup used parent ids that are not nodes of the
    branch graph, so the server recorded them as unknown and blocked the claim at
    the very first print. A chain whose field and calculation parents exist is
    clear, and the claim card is in the permitted list until the root is withdrawn."""
    client = TestClient(create_app(Settings.for_test(tmp_path)))
    database = client.app.state.database  # type: ignore[attr-defined]
    created = store.create_blueprint(
        database,
        title="Claim chain",
        mode="business",
        graph=GraphIn(
            nodes=[
                _node("demand", "demand"),
                _node("score", "economics"),
                _node("proof-evidence", "evidence", review="assumed"),
            ],
            edges=[],
        ),
    )
    blueprint_id = created["blueprint"]["id"]

    # Unknown parents block the claim from the first read.
    bad_root = share_source(database, blueprint_id, title="Unlinked root")
    link(database, blueprint_id, ("field", "ghost"), ("source", bad_root))
    link(database, blueprint_id, ("calculation", "phantom"), ("field", "ghost"))
    link(database, blueprint_id, ("field", "proof-evidence"), ("calculation", "phantom"))
    first = fetch(client, blueprint_id, destination="print").json()
    assert "field:proof-evidence" in first["blocked"]
    assert "proof-evidence" not in first["permitted_claim_ids"]

    clean_client = TestClient(create_app(Settings.for_test(tmp_path / "clean")))
    clean_db = clean_client.app.state.database  # type: ignore[attr-defined]
    made = store.create_blueprint(
        clean_db,
        title="Claim chain",
        mode="business",
        graph=GraphIn(
            nodes=[
                _node("demand", "demand"),
                _node("score", "economics"),
                _node("proof-evidence", "evidence", review="assumed"),
            ],
            edges=[],
        ),
    )
    clean_id = made["blueprint"]["id"]
    root = share_source(clean_db, clean_id)
    link(clean_db, clean_id, ("field", "demand"), ("source", root))
    link(clean_db, clean_id, ("calculation", "score"), ("field", "demand"))
    link(clean_db, clean_id, ("field", "proof-evidence"), ("calculation", "score"))
    body = fetch(clean_client, clean_id, destination="print").json()
    assert body["blocked"] == []
    assert "proof-evidence" in body["permitted_claim_ids"]

    store.set_source_share(clean_db, root, "private")
    after = fetch(clean_client, clean_id, destination="print").json()
    assert "field:proof-evidence" in after["blocked"]
    assert "proof-evidence" not in after["permitted_claim_ids"]


def test_the_envelope_says_a_notebook_of_only_synthetic_sources_is_a_rehearsal(tmp_path):
    """PROOF-2: the client prints the synthetic label from this flag in every export."""
    client, database, blueprint_id, branch_id = make_world(tmp_path)
    # No source yet: nothing says it is synthetic.
    assert fetch(client, blueprint_id, branch_id).json()["synthetic"] is False
    store.add_source(
        database, blueprint_id, title="Training note", text="Rehearsal text.",
        source_type="synthetic",
    )
    for destination in envelope.DESTINATIONS:
        body = fetch(client, blueprint_id, branch_id, destination).json()
        assert body["synthetic"] is True, destination
    # Positive control: one real source and the notebook is no longer labelled a rehearsal.
    store.add_source(
        database, blueprint_id, title="Controller export", text="Real AP rows.",
        source_type="pasted",
    )
    assert fetch(client, blueprint_id, branch_id).json()["synthetic"] is False
