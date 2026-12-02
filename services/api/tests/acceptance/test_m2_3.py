"""M2.3 — retrieve a source passage and inspect the claim.

Proves the whole chain source → passage → claim is real: exact quote, exact
locator, real version, real rights. A missing locator, a wrong version, a
restricted passage or a passage from another notebook cannot display as support.
"""

from __future__ import annotations

from uuid import UUID, uuid4

import pytest

from axiom.research.sources import (
    ingest_text,
    load_accounting_pack,
    passage_uuid,
    source_uuid,
)
from axiom.storage.db import Database
from conftest import node


@pytest.fixture()
def seeded(owner, database_url):
    """The Accounting packet in the owner's notebook, with a claim citing P-KEY."""
    from axiom.storage.writer import create_notebook

    pack = load_accounting_pack()
    created = owner.create_notebook("Accounting evidence")
    notebook_id = created["notebook_id"]
    branch_id = created["branch_id"]
    db = Database(database_url).open()
    indexes: dict[str, str] = {}
    source_ids: dict[str, str] = {}
    try:
        with db.transaction() as conn:
            for source in pack["sources"]:
                chunks = [{"char_start": p["char_start"], "char_end": p["char_end"],
                           "quote": p["quote"], "locator": p["locator"]}
                          for p in pack["passages"] if p["source_key"] == source["source_key"]]
                ingested = ingest_text(
                    conn, notebook_id=UUID(notebook_id), source_key=source["source_key"],
                    title=source["title"], origin=source["origin"], body=source["body"],
                    rights=source["rights"], synthetic=True, chunks=chunks)
                source_ids[source["source_key"]] = str(ingested.source_id)
            for passage in pack["passages"]:
                indexes[passage["passage_key"]] = str(passage_uuid(
                    f"{passage['source_key']}:{passage['char_start']}:{passage['char_end']}"))
    finally:
        db.close()
    claim_id = str(uuid4())
    status, body = owner.command(notebook_id, branch_id, [{
        "kind": "create_node", "node_id": claim_id, "node_type": "claim",
        "title": "A key-format mismatch hid an uploaded schedule",
        "body": "The portal recorded a PDF under L-09 while the checklist searched L-9.",
        "epistemic_status": "hypothesis",
        "citations": [
            {"source_version_id": source_ids["S-PORTAL"],
             "passage_id": indexes["P-KEY"], "stance": "supports"},
            {"source_version_id": source_ids["S-PORTAL"],
             "passage_id": indexes["P-LIMIT"], "stance": "context"},
        ],
    }])
    assert status == 200, body
    return {
        "notebook_id": notebook_id, "branch_id": branch_id, "claim_id": claim_id,
        "passages": indexes, "sources": source_ids,
    }


def test_citation_matches_the_stored_source_exactly(owner, seeded):
    response = owner.client.get(
        f"/v1/notebooks/{seeded['notebook_id']}/nodes/{seeded['claim_id']}/evidence",
        params={"branch": seeded["branch_id"]})
    assert response.status_code == 200, response.text
    body = response.json()
    assert body["target"]["epistemic_status"] == "hypothesis"
    assert body["stance_summary"] == {"supports": 1, "contradicts": 0, "context": 1,
                                      "unavailable": 0}
    supports = next(c for c in body["citations"] if c["stance"] == "supports")
    assert supports["status"] == "resolved"
    assert supports["quote"].startswith("For P19 the portal recorded a PDF under case key L-09")
    assert supports["locator"] == {"kind": "line_range", "first": 3, "last": 3}
    assert supports["source"]["synthetic"] is True
    assert supports["source"]["rights"] == "permitted_synthetic"
    assert len(supports["source"]["digest"]) == len("sha256:") + 64


def test_passage_lookup_returns_the_quote_and_source(owner, seeded):
    passage_id = seeded["passages"]["L-19"]
    response = owner.client.get(
        f"/v1/notebooks/{seeded['notebook_id']}/passages/{passage_id}")
    assert response.status_code == 200
    body = response.json()
    assert body["quote"] == ("P19 | missing signed schedule | accepted | staff rescue | "
                             "8 | 18")
    assert body["source"]["title"] == "Intake desk shift export"


def test_claim_level_uncertainty_is_explicit_for_an_unsourced_query(owner, seeded):
    """Asking about something outside the pack yields no supported answer."""
    response = owner.client.get(
        f"/v1/notebooks/{seeded['notebook_id']}/search",
        params={"q": "profit margin per partner"})
    assert response.status_code == 200
    assert response.json()["items"] == []

    passage = owner.client.get(
        f"/v1/notebooks/{seeded['notebook_id']}/search",
        params={"q": "portal key L-09"})
    assert passage.status_code == 200
    items = passage.json()["items"]
    assert items and "L-09" in items[0]["quote"]
    assert "portal" in items[0]["matched_terms"]


def test_wrong_version_or_restricted_passage_cannot_display(owner, seeded, database_url):
    """A citation that pairs a passage with the wrong version is rejected."""
    bad = {
        "kind": "create_node", "node_id": str(uuid4()), "node_type": "claim",
        "title": "Badly cited", "epistemic_status": "inference",
        "citations": [{"source_version_id": str(uuid4()),
                       "passage_id": seeded["passages"]["P-KEY"], "stance": "supports"}],
    }
    status, body = owner.command(seeded["notebook_id"], seeded["branch_id"], [bad])
    assert status == 422
    assert body["code"] == "invalid_operation"
    assert "wrong source version" in body["message"]

    unknown = {**bad, "citations": [{"source_version_id": seeded["sources"]["S-PORTAL"],
                                     "passage_id": str(uuid4()), "stance": "supports"}]}
    status, body = owner.command(seeded["notebook_id"], seeded["branch_id"], [unknown])
    assert status == 422
    assert "unavailable passage" in body["message"]

    # Restrict the source: the existing citation becomes unavailable, not wrong.
    db = Database(database_url).open()
    try:
        with db.transaction() as conn:
            conn.execute(
                "UPDATE source_versions SET rights = 'restricted' WHERE notebook_id = %s",
                (UUID(seeded["notebook_id"]),))
    finally:
        db.close()
    view = owner.client.get(
        f"/v1/notebooks/{seeded['notebook_id']}/nodes/{seeded['claim_id']}/evidence",
        params={"branch": seeded["branch_id"]}).json()
    assert view["stance_summary"]["unavailable"] == 2
    assert all(c["quote"] is None for c in view["citations"])


def test_another_notebook_cannot_read_the_passage(owner, other, seeded):
    response = other.client.get(
        f"/v1/notebooks/{seeded['notebook_id']}/passages/{seeded['passages']['P-KEY']}")
    assert response.status_code == 404
    assert "L-09" not in response.text


def test_offsets_are_mechanically_checked(owner, seeded, database_url):
    """A tampered passage body must fail resolution instead of displaying."""
    db = Database(database_url).open()
    try:
        with db.transaction() as conn:
            conn.execute(
                "UPDATE passages SET body = %s WHERE notebook_id = %s AND passage_id = %s",
                ("tampered quote", UUID(seeded["notebook_id"]),
                 UUID(seeded["passages"]["P-KEY"])))
    finally:
        db.close()
    response = owner.client.get(
        f"/v1/notebooks/{seeded['notebook_id']}/passages/{seeded['passages']['P-KEY']}")
    assert response.status_code in (404, 422)


def test_search_is_scoped_by_notebook_and_rights(owner, other, seeded, database_url):
    """A second account's identical query sees nothing from this notebook."""
    db = Database(database_url).open()
    try:
        with db.transaction() as conn:
            other_nb = uuid4()
            conn.execute(
                "INSERT INTO notebooks (notebook_id, owner_id, title, head_seq) "
                "VALUES (%s, %s, 'Bob private', 0)",
                (other_nb, UUID(other.user_id)))
            conn.execute(
                "INSERT INTO notebook_access (notebook_id, user_id, role) "
                "VALUES (%s, %s, 'owner')", (other_nb, UUID(other.user_id)))
            conn.execute(
                "INSERT INTO branches (notebook_id, branch_id, parent_branch_id, fork_seq, "
                "name, created_seq) VALUES (%s, %s, NULL, NULL, 'main', 1)",
                (other_nb, uuid4()))
            ingest_text(conn, notebook_id=other_nb, source_key="bob-doc",
                        title="Bob's own note", origin="local",
                        body="Portal key L-09 appears in Bob's own document too.")
    finally:
        db.close()
    hits = owner.client.get(
        f"/v1/notebooks/{seeded['notebook_id']}/search", params={"q": "portal key"}).json()["items"]
    assert all(h["source_id"] != str(source_uuid("bob-doc")) for h in hits)
    assert hits, "the owner still sees their own evidence"
