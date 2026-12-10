"""W3c / PROOF-2: the withdrawal record, rival records, and the provider envelope.

A withdrawal is an appended row that names what it withdraws. Once it stands, the
item leaves every outward envelope (markdown, print, provider) and a provider
packet cannot carry it, with a named refusal when the caller asks for it.
"""

from __future__ import annotations

import json
import sqlite3
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from axiom import proof, store
from axiom.config import Settings
from axiom.drawer import read_drawer
from axiom.main import create_app

from test_actions import CaptureProvider, body, graph  # noqa: E402
from test_proof import PREREG, definition, make_db, make_trial, measurement  # noqa: E402


def _evidence_graph() -> dict:
    """The accounting graph plus a second claim card, so one can go and one stay."""
    value = graph()
    value["nodes"].append(
        {
            "id": "second-claim",
            "type": "card",
            "position": {"x": 0, "y": 0},
            "data": {
                "family": "evidence",
                "title": "Rework rate",
                "quote": "Rework came back on one in four.",
                "sourceId": "src-private",
                "review": "assumed",
            },
        }
    )
    return value


def _world(tmp_path: Path, provider=None):
    settings = Settings.for_test(tmp_path)
    client = TestClient(create_app(settings, provider=provider))
    created = client.post(
        "/api/blueprints", json={"title": "Accounting", "mode": "business", "graph": _evidence_graph()}
    )
    assert created.status_code == 201, created.text
    return client, created.json()


def _envelope(client, created, destination):
    response = client.get(
        f"/api/blueprints/{created['blueprint']['id']}/outward-envelope",
        params={"destination": destination, "branch_id": created["branch_id"]},
    )
    assert response.status_code == 200, response.text
    return response.json()


def _withdraw(client, created, kind, subject_id, reason="the buyer asked for it to be removed"):
    return client.post(
        f"/api/blueprints/{created['blueprint']['id']}/withdrawals",
        json={"subject_kind": kind, "subject_id": subject_id, "reason": reason, "actor": "Operator"},
    )


def _share(client, created, text="Two of four packets were complete on first pass."):
    source = client.post(
        f"/api/blueprints/{created['blueprint']['id']}/sources",
        json={"title": "Shareable note", "text": text, "share_scope": "shareable"},
    ).json()
    return source, text


# ------------------------------------------------------------------ withdrawals
def test_a_withdrawal_names_what_it_withdraws_and_why(tmp_path: Path) -> None:
    client, created = _world(tmp_path)
    source, _ = _share(client, created)
    response = _withdraw(client, created, "source", source["id"])
    assert response.status_code == 201, response.text
    record = response.json()
    assert record["subject_kind"] == "source" and record["subject_id"] == source["id"]
    assert record["action"] == "withdraw"
    assert record["reason"] == "the buyer asked for it to be removed"
    assert record["actor"] == "Operator"
    assert record["prior_scope"] == "shareable"
    assert "already downloaded" in record["note"]
    # The legacy column agrees: a withdrawn source is private.
    assert client.get(f"/api/sources/{source['id']}").json()["share_scope"] == "private"
    listed = client.get(f"/api/blueprints/{created['blueprint']['id']}/withdrawals").json()
    assert [item["id"] for item in listed["items"]] == [record["id"]]
    assert [item["subject_id"] for item in listed["withdrawn"]] == [source["id"]]


def test_a_withdrawal_needs_a_reason_an_actor_and_a_real_item(tmp_path: Path) -> None:
    client, created = _world(tmp_path)
    blueprint_id = created["blueprint"]["id"]
    source, _ = _share(client, created)
    blank = client.post(
        f"/api/blueprints/{blueprint_id}/withdrawals",
        json={"subject_kind": "source", "subject_id": source["id"], "reason": "  ", "actor": "Operator"},
    )
    assert blank.status_code == 422 and blank.json()["code"] == "invalid_record"
    missing = _withdraw(client, created, "source", "src-nope")
    assert missing.status_code == 422 and missing.json()["code"] == "invalid_reference"
    not_a_claim = _withdraw(client, created, "claim", "demand")
    assert not_a_claim.status_code == 422 and not_a_claim.json()["code"] == "invalid_reference"


def test_a_withdrawal_is_physically_append_only(tmp_path: Path) -> None:
    client, created = _world(tmp_path)
    source, _ = _share(client, created)
    record = _withdraw(client, created, "source", source["id"]).json()
    database = client.app.state.database  # type: ignore[attr-defined]
    with pytest.raises(sqlite3.IntegrityError, match="append-only"):
        with database.write() as connection:
            connection.execute("UPDATE withdrawals SET reason='nothing happened' WHERE id=?", (record["id"],))
    with pytest.raises(sqlite3.IntegrityError, match="append-only"):
        with database.write() as connection:
            connection.execute("DELETE FROM withdrawals WHERE id=?", (record["id"],))
    with database.connection() as connection:
        row = connection.execute("SELECT reason FROM withdrawals WHERE id=?", (record["id"],)).fetchone()
    assert row["reason"] == "the buyer asked for it to be removed"


def test_a_withdrawn_item_cannot_be_withdrawn_again_until_it_is_lifted(tmp_path: Path) -> None:
    client, created = _world(tmp_path)
    blueprint_id = created["blueprint"]["id"]
    source, _ = _share(client, created)
    first = _withdraw(client, created, "source", source["id"]).json()
    again = _withdraw(client, created, "source", source["id"])
    assert again.status_code == 409 and again.json()["code"] == "withdrawal_state"

    lifted = client.post(
        f"/api/blueprints/{blueprint_id}/withdrawals/{first['id']}/reinstate",
        json={"reason": "the buyer agreed again", "actor": "Operator"},
    )
    assert lifted.status_code == 201, lifted.text
    assert lifted.json()["supersedes_withdrawal_id"] == first["id"]
    # The withdrawal is still on the record; the item stays private until someone shares it.
    assert client.get(f"/api/sources/{source['id']}").json()["share_scope"] == "private"
    history = client.get(f"/api/blueprints/{blueprint_id}/withdrawals").json()
    assert [item["action"] for item in history["items"]] == ["withdraw", "reinstate"]
    assert history["withdrawn"] == []
    # The same withdrawal cannot be lifted twice.
    twice = client.post(
        f"/api/blueprints/{blueprint_id}/withdrawals/{first['id']}/reinstate",
        json={"reason": "again", "actor": "Operator"},
    )
    assert twice.status_code == 409


def test_marking_a_withdrawn_source_shareable_does_not_undo_the_withdrawal(tmp_path: Path) -> None:
    client, created = _world(tmp_path)
    blueprint_id = created["blueprint"]["id"]
    source, _ = _share(client, created)
    first = _withdraw(client, created, "source", source["id"]).json()
    refused = client.patch(f"/api/sources/{source['id']}/share", json={"share_scope": "shareable"})
    assert refused.status_code == 409 and refused.json()["code"] == "withdrawn"
    client.post(
        f"/api/blueprints/{blueprint_id}/withdrawals/{first['id']}/reinstate",
        json={"reason": "cleared", "actor": "Operator"},
    )
    accepted = client.patch(f"/api/sources/{source['id']}/share", json={"share_scope": "shareable"})
    assert accepted.status_code == 200 and accepted.json()["share_scope"] == "shareable"


# ------------------------------------------------------- envelopes lose the item
def test_a_withdrawn_claim_leaves_markdown_print_and_provider_envelopes(tmp_path: Path) -> None:
    client, created = _world(tmp_path)
    before = {d: _envelope(client, created, d) for d in ("markdown", "print", "provider")}
    for envelope in before.values():
        assert {"evidence", "second-claim"} <= set(envelope["permitted_claim_ids"])
        assert envelope["withdrawn"] == []

    assert _withdraw(client, created, "claim", "second-claim").status_code == 201

    for destination in ("markdown", "print", "provider"):
        envelope = _envelope(client, created, destination)
        assert "second-claim" not in envelope["permitted_claim_ids"], destination
        assert "evidence" in envelope["permitted_claim_ids"], destination
        assert [(w["subject_kind"], w["subject_id"]) for w in envelope["withdrawn"]] == [
            ("claim", "second-claim")
        ]
        # The policy revision moved, so a prepared artifact of the old state cannot release.
        assert envelope["policy_revision"] != before[destination]["policy_revision"]
        assert envelope["permitted_fingerprint"] != before[destination]["permitted_fingerprint"]
        assert envelope["generation_id"] != before[destination]["generation_id"]


def test_a_withdrawn_field_blocks_in_every_destination_and_its_dependents(tmp_path: Path) -> None:
    client, created = _world(tmp_path)
    blueprint_id = created["blueprint"]["id"]
    source, _ = _share(client, created)
    for child, parent in (
        (("field", "review"), ("source", source["id"])),
        (("document", "memo"), ("field", "review")),
    ):
        stored = client.post(
            f"/api/blueprints/{blueprint_id}/claim-dependencies",
            json={
                "child_kind": child[0],
                "child_id": child[1],
                "parent_kind": parent[0],
                "parent_id": parent[1],
                "permission": "shareable",
                "reviewed_scope": "shareable",
                "branch_id": created["branch_id"],
            },
        )
        assert stored.status_code == 201, stored.text
    for destination in ("markdown", "print", "provider"):
        assert _envelope(client, created, destination)["blocked"] == []

    assert _withdraw(client, created, "field", "review").status_code == 201

    for destination in ("markdown", "print", "provider"):
        envelope = _envelope(client, created, destination)
        assert envelope["blocked"] == ["document:memo", "field:review"], destination
        assert "withdrawn by Operator" in envelope["reasons"]["field:review"][0]
        assert "itself blocked" in envelope["reasons"]["document:memo"][0]
        assert envelope["restricted"] is False
        assert set(envelope["permitted_fact_ids"]) <= {"claims"}
    blockers = client.get(f"/api/blueprints/{blueprint_id}/outward-blockers").json()
    assert blockers["blocked"] == ["document:memo", "field:review"]


def test_a_withdrawn_source_blocks_what_depends_on_it_even_when_the_link_says_shareable(
    tmp_path: Path,
) -> None:
    client, created = _world(tmp_path)
    blueprint_id = created["blueprint"]["id"]
    source, _ = _share(client, created)
    client.post(
        f"/api/blueprints/{blueprint_id}/claim-dependencies",
        json={
            "child_kind": "calculation",
            "child_id": "contribution",
            "parent_kind": "source",
            "parent_id": source["id"],
            "permission": "shareable",
        },
    )
    assert _envelope(client, created, "markdown")["blocked"] == []
    _withdraw(client, created, "source", source["id"])
    for destination in ("markdown", "print", "provider"):
        envelope = _envelope(client, created, destination)
        assert envelope["blocked"] == ["calculation:contribution"], destination
        assert [w["subject_id"] for w in envelope["withdrawn"]] == [source["id"]]


# ---------------------------------------------------------- the provider packet
def test_a_withdrawn_claim_never_reaches_the_provider(tmp_path: Path) -> None:
    provider = CaptureProvider()
    client, created = _world(tmp_path, provider=provider)
    first = client.post("/api/deconstruct", json=body(created, "before"))
    assert first.status_code == 200, first.text
    assert {"evidence", "second-claim"} <= {n["id"] for n in provider.packets[-1]["nodes"]}

    _withdraw(client, created, "claim", "second-claim")

    second = client.post("/api/deconstruct", json=body(created, "after"))
    assert second.status_code == 200, second.text
    sent = {node["id"] for node in provider.packets[-1]["nodes"]}
    assert "second-claim" not in sent
    assert "evidence" in sent
    assert "Rework came back" not in json.dumps(provider.packets[-1])
    result = second.json()
    assert result["policy"]["withheld_cards"] == ["second-claim"]
    assert any("withdrew or blocks" in warning for warning in result["warnings"])
    assert len(result["policy"]["policy_revision"]) == 64


def test_asking_the_provider_about_a_withdrawn_card_is_refused_by_name(tmp_path: Path) -> None:
    provider = CaptureProvider()
    client, created = _world(tmp_path, provider=provider)
    assert _withdraw(client, created, "claim", "second-claim").status_code == 201
    calls = len(provider.packets)
    refused = client.post(
        "/api/battle-card",
        json={**body(created, "card"), "args": {"format": "interview"}, "target_id": "second-claim"},
    )
    assert refused.status_code == 422
    assert refused.json()["code"] == "provider_blocked"
    assert "second-claim" in refused.json()["message"]
    assert len(provider.packets) == calls
    with client.app.state.database.connection() as connection:  # type: ignore[attr-defined]
        assert connection.execute("SELECT COUNT(*) FROM ai_runs").fetchone()[0] == 0


def test_a_card_blocked_by_its_ancestry_is_withheld_from_the_provider(tmp_path: Path) -> None:
    provider = CaptureProvider()
    client, created = _world(tmp_path, provider=provider)
    blueprint_id = created["blueprint"]["id"]
    private = client.post(
        f"/api/blueprints/{blueprint_id}/sources", json={"title": "Private", "text": "internal numbers here"}
    ).json()
    client.post(
        f"/api/blueprints/{blueprint_id}/claim-dependencies",
        json={
            "child_kind": "field",
            "child_id": "review",
            "parent_kind": "source",
            "parent_id": private["id"],
            "permission": "private",
        },
    )
    response = client.post("/api/deconstruct", json=body(created, "ancestry"))
    assert response.status_code == 200, response.text
    assert "review" not in {node["id"] for node in provider.packets[-1]["nodes"]}
    assert response.json()["policy"]["withheld_cards"] == ["review"]


def test_a_withdrawn_source_span_is_refused_before_its_text_is_read(tmp_path: Path) -> None:
    provider = CaptureProvider()
    client, created = _world(tmp_path, provider=provider)
    source, text = _share(client, created)
    span = [{"source_id": source["id"], "start": 0, "end": len(text)}]
    allowed = client.post("/api/deconstruct", json=body(created, "ok", spans=span))
    assert allowed.status_code == 200, allowed.text
    _withdraw(client, created, "source", source["id"])
    refused = client.post("/api/deconstruct", json=body(created, "withdrawn", spans=span))
    assert refused.status_code == 422
    assert refused.json()["code"] == "withdrawn_source"
    assert len(provider.packets) == 1


def test_a_preview_is_not_replayed_after_the_sharing_state_changes(tmp_path: Path) -> None:
    client, created = _world(tmp_path, provider=CaptureProvider())
    first = client.post("/api/deconstruct", json=body(created, "replay"))
    assert first.status_code == 200
    again = client.post("/api/deconstruct", json=body(created, "replay"))
    assert again.status_code == 200 and again.json() == first.json()
    _withdraw(client, created, "claim", "second-claim")
    stale = client.post("/api/deconstruct", json=body(created, "replay"))
    assert stale.status_code == 409
    assert stale.json()["code"] == "policy_changed"


# ----------------------------------------------------------------------- rivals
def test_a_rival_is_recorded_beside_the_item_and_never_edited(tmp_path: Path) -> None:
    client, created = _world(tmp_path)
    blueprint_id = created["blueprint"]["id"]
    response = client.post(
        f"/api/blueprints/{blueprint_id}/rivals",
        json={
            "subject_kind": "claim",
            "subject_id": "evidence",
            "rival": "The completeness gain came from a quieter week.",
            "distinguishing_observation": "Compare the same two weeks a year earlier.",
            "recorded_by": "Reviewer",
        },
    )
    assert response.status_code == 201, response.text
    rival = response.json()
    listed = client.get(
        f"/api/blueprints/{blueprint_id}/rivals", params={"subject_kind": "claim", "subject_id": "evidence"}
    ).json()
    assert [item["id"] for item in listed["items"]] == [rival["id"]]
    database = client.app.state.database  # type: ignore[attr-defined]
    with pytest.raises(sqlite3.IntegrityError, match="append-only"):
        with database.write() as connection:
            connection.execute("UPDATE rival_records SET rival='x' WHERE id=?", (rival["id"],))
    missing = client.post(
        f"/api/blueprints/{blueprint_id}/rivals",
        json={
            "subject_kind": "claim",
            "subject_id": "no-such-card",
            "rival": "r",
            "distinguishing_observation": "o",
            "recorded_by": "Reviewer",
        },
    )
    assert missing.status_code == 422 and missing.json()["code"] == "invalid_reference"


# --------------------------------------------------------------------- the drawer
def test_the_drawer_reports_each_destination_and_the_actions_that_apply(tmp_path: Path) -> None:
    client, created = _world(tmp_path)
    blueprint_id = created["blueprint"]["id"]
    standing = client.get(
        f"/api/blueprints/{blueprint_id}/review-drawer",
        params={"subject_kind": "claim", "subject_id": "second-claim"},
    ).json()
    assert standing["state"] == "standing"
    assert standing["subject"]["label"] == "Rework rate"
    assert {d: s["permitted"] for d, s in standing["destinations"].items()} == {
        "markdown": True,
        "print": True,
        "provider": True,
        "clipboard": True,
    }
    assert standing["actions"]["withdraw"] is True and standing["actions"]["reinstate"] is False

    _withdraw(client, created, "claim", "second-claim")
    gone = client.get(
        f"/api/blueprints/{blueprint_id}/review-drawer",
        params={"subject_kind": "claim", "subject_id": "second-claim"},
    ).json()
    assert gone["state"] == "withdrawn"
    assert all(not s["permitted"] and s["reason"] == "withdrawn" for s in gone["destinations"].values())
    assert gone["actions"]["withdraw"] is False and gone["actions"]["reinstate"] is True
    assert [w["action"] for w in gone["withdrawals"]] == ["withdraw"]
    assert "already downloaded" in gone["note"]


def test_the_drawer_compares_the_versions_of_a_definition(tmp_path: Path) -> None:
    database, blueprint_id, _branch, run_id = make_db(tmp_path)
    trial = make_trial(database, blueprint_id, run_id, **PREREG)
    one = definition(database, blueprint_id)
    two = definition(database, blueprint_id, inclusion="Released and reopened cases")
    assert (one["version"], two["version"]) == (1, 2)
    export = store.add_source(
        database, blueprint_id, title="Handling export", text="Rows 2-40 of the released cases."
    )
    recorded = proof.record_measurement(
        database, trial["id"],
        measurement(one["id"], sources=[{"source_id": export["id"], "row_locator": "rows 2-40"}]),
    )

    drawer = read_drawer(database, blueprint_id, "trial_measurement", recorded["id"])
    assert [d["version"] for d in drawer["definitions"]] == [1, 2]
    assert drawer["definitions"][0]["inclusion"] != drawer["definitions"][1]["inclusion"]
    assert drawer["subject"]["label"] == "handling v1"
    assert drawer["actions"]["compare_definitions"] is True
    assert drawer["actions"]["accept_for_scope"] is True
    assert drawer["actions"]["record_rival"] is True


def test_a_notebook_at_schema_27_gains_the_withdrawal_record_and_keeps_its_patterns(tmp_path: Path) -> None:
    """Migration 028 on a file that already holds an outcome pattern."""
    from axiom import db as db_module
    from axiom.db import SCHEMA_VERSION, Database

    path = tmp_path / "v27.db"
    connection = sqlite3.connect(path)
    connection.executescript(
        (Path(__file__).parent / "fixtures" / "schema_v1.sql").read_text(encoding="utf-8")
    )
    connection.close()
    connection = db_module.connect(path)
    for step in range(2, 28):
        db_module.apply_migration(
            connection, step, db_module.migration_script(step).read_text(encoding="utf-8")
        )
    connection.execute("INSERT INTO blueprints(id,title,mode) VALUES('bp','Kept','business')")
    connection.execute(
        """INSERT INTO outcome_patterns(id,blueprint_id,title,mechanism,sector,cohort,unit,scale,
                                        constraint_label,proof_level,outcome,pattern,
                                        applicability_questions_json,limitations)
           VALUES('out_old','bp','Old','m','s','c','u','sc','k','observed','failed','p','[]','l')"""
    )
    assert connection.execute("PRAGMA user_version").fetchone()[0] == 27
    connection.close()
    db_module.initialize(path)
    database = Database(path)
    with database.connection() as connection:
        assert connection.execute("PRAGMA user_version").fetchone()[0] == SCHEMA_VERSION == 33
        names = {row[0] for row in connection.execute("SELECT name FROM sqlite_master").fetchall()}
        old = connection.execute("SELECT * FROM outcome_patterns WHERE id='out_old'").fetchone()
    assert {"withdrawals", "rival_records", "withdrawals_no_update", "withdrawals_sequence"} <= names
    # An older pattern has no recorded sample: findable, and never pooled.
    assert old["numerator"] is None and old["denominator"] is None and old["period"] == ""
    from axiom import outcomes

    found = outcomes.search_patterns(database, {"mechanism": "m"})
    assert [item["id"] for item in found["items"]] == ["out_old"]
    assert found["pooled"]["not_pooled"] == [{"id": "out_old", "reason": "no sample recorded"}]
