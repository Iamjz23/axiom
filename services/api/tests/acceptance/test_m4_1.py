"""M4.1 — persist versioned sources and passage anchors.

Four VERIFY clauses, each with one test that would fail without the mechanism:

* re-importing identical bytes preserves the revision (and its capture time),
* changed bytes create another revision that is actually citable — the earlier
  revision keeps its own anchors,
* an old claim still resolves its original quote after a supersede, and reports a
  typed refusal (never a crash, never a substituted quote) once rights are revoked,
  the source is declared unreachable, or it is deleted,
* another workspace can neither enumerate sources/passages nor open one by id.

The last test binds the versioned-source contract artifact to the live database:
the lifecycle enum in `packages/contracts/source.schema.json` must equal the enum
that PostgreSQL actually enforces, and a real source must validate against it.
"""

from __future__ import annotations

import json
import re
from uuid import UUID, uuid4

import jsonschema
import pytest

from axiom.research.sources import (
    delete_source,
    digest_of,
    ingest_text,
    mark_superseded,
    mark_unavailable,
    passage_refusal,
    resolve_passage,
    revoke_rights,
)
from axiom.storage.access import grant_access, revoke_access
from axiom.storage.db import Database
from conftest import db_rows
from repo import ROOT

SCHEMA_PATH = ROOT / "packages" / "contracts" / "source.schema.json"
PACKET = "/v1/notebooks/{}/sources/packet"

V1 = "The portal takes eleven days.\nFinance rekeys each invoice.\n"
V2 = "The portal takes twelve days.\nFinance rekeys each invoice.\n"


def _line_chunks(body: str) -> list[dict]:
    """One chunk per non-empty line, with exact character spans."""
    chunks: list[dict] = []
    offset = 0
    for number, line in enumerate(body.splitlines(keepends=True), start=1):
        text = line.rstrip("\n")
        if text:
            chunks.append({
                "char_start": offset,
                "char_end": offset + len(text),
                "quote": text,
                "locator": {"kind": "line_range", "first": number, "last": number},
            })
        offset += len(line)
    return chunks


@pytest.fixture()
def notebook(owner):
    created = owner.create_notebook("Accounting versioned sources")
    return created["notebook_id"], created["branch_id"]


@pytest.fixture()
def db(database_url):
    database = Database(database_url).open()
    yield database
    database.close()


def _ingest(db: Database, notebook_id: str, body: str, *, key: str = "S-INTAKE",
            chunks: list[dict] | None = None, **kwargs):
    with db.transaction() as conn:
        return ingest_text(conn, notebook_id=UUID(notebook_id), source_key=key,
                           title="Intake note", origin="interview:ops-lead",
                           body=body, chunks=chunks, **kwargs)


def _claim(owner, notebook_id: str, branch_id: str, *, source_id, passage_id,
           quote: str) -> str:
    node_id = str(uuid4())
    status, body = owner.command(notebook_id, branch_id, [{
        "kind": "create_node", "node_id": node_id, "node_type": "claim",
        "title": "Portal intake takes eleven days",
        "body": f"From the intake note: {quote}",
        "epistemic_status": "sourced_report",
        "citations": [{"source_version_id": str(source_id),
                       "passage_id": str(passage_id), "stance": "supports"}],
    }])
    assert status == 200, body
    return node_id


def _evidence(owner, notebook_id: str, branch_id: str, node_id: str,
              revision: int = 1) -> dict:
    response = owner.client.get(
        f"/v1/notebooks/{notebook_id}/nodes/{node_id}/evidence",
        params={"branch": branch_id, "revision": revision},
    )
    assert response.status_code == 200, response.text
    return response.json()


def test_reimporting_identical_content_preserves_the_revision(notebook, db):
    """The identity rule the rest of the product leans on: bytes decide."""
    notebook_id, _ = notebook
    first = _ingest(db, notebook_id, V1)
    second = _ingest(db, notebook_id, V1)

    assert first.created is True
    assert second.created is False
    assert second.source_id == first.source_id
    assert second.revision == first.revision == 1
    assert second.passage_ids == first.passage_ids

    rows = db_rows(db.url,
                   "SELECT source_revision, digest, captured_at, status "
                   "FROM source_versions WHERE notebook_id = %s", (notebook_id,))
    assert len(rows) == 1, "identical bytes must not create a second revision"
    assert rows[0]["digest"] == digest_of(V1)
    assert rows[0]["status"] == "active"

    # A re-import is not a re-capture: the immutable version keeps its own date.
    again = db_rows(db.url,
                    "SELECT captured_at FROM source_versions WHERE notebook_id = %s",
                    (notebook_id,))
    assert again[0]["captured_at"] == rows[0]["captured_at"]


def test_changed_content_creates_a_second_citable_revision(notebook, db):
    """Same source identity, different bytes: v2 exists *and* has its own anchors.

    Without revision-scoped passage ids the new revision derives the old revision's
    ids, `ON CONFLICT DO NOTHING` swallows every insert, and v2 is stored with no
    passage at all — a revision nobody can cite.
    """
    notebook_id, _ = notebook
    chunks1 = _line_chunks(V1)
    chunks2 = _line_chunks(V2)
    # The spans are deliberately identical: only the bytes differ.
    assert [(c["char_start"], c["char_end"]) for c in chunks1] == \
           [(c["char_start"], c["char_end"]) for c in chunks2]

    rev1 = _ingest(db, notebook_id, V1, chunks=chunks1)
    rev2 = _ingest(db, notebook_id, V2, chunks=chunks2)

    assert rev2.source_id == rev1.source_id
    assert rev2.revision == 2
    assert rev2.digest != rev1.digest
    assert len(rev1.passage_ids) == len(rev2.passage_ids) == len(chunks1)
    # A new revision gets new anchors; reusing v1's would make the quote ambiguous.
    assert not set(rev1.passage_ids) & set(rev2.passage_ids)

    rows = db_rows(
        db.url,
        "SELECT source_revision, char_start, char_end, body FROM passages "
        "WHERE notebook_id = %s ORDER BY source_revision, char_start",
        (notebook_id,),
    )
    assert len(rows) == 2 * len(chunks1), "each revision must keep its own passages"
    for row in rows:
        body = V1 if row["source_revision"] == 1 else V2
        assert body[row["char_start"]:row["char_end"]] == row["body"]

    # Both revisions remain reachable by their own passage id, and each resolves
    # the words of the revision that owns it.
    with db.connection() as conn:
        old = resolve_passage(conn, notebook_id=UUID(notebook_id),
                              passage_id=rev1.passage_ids[0])
        new = resolve_passage(conn, notebook_id=UUID(notebook_id),
                              passage_id=rev2.passage_ids[0])
    assert old["body"] == chunks1[0]["quote"]
    assert new["body"] == chunks2[0]["quote"]
    assert old["source_revision"] == 1 and new["source_revision"] == 2
    assert old["lifecycle"] == "superseded", "a newer revision exists"
    assert old["superseded_by"] == 2
    assert old["status"] == "superseded"
    assert new["status"] == "active"


def test_a_superseded_revision_keeps_the_old_claim_resolvable(notebook, owner, db):
    """The deepest clause: the quote a claim was pinned to does not move."""
    notebook_id, branch_id = notebook
    rev1 = _ingest(db, notebook_id, V1, chunks=_line_chunks(V1))
    old_quote = _line_chunks(V1)[0]["quote"]
    claim = _claim(owner, notebook_id, branch_id, source_id=rev1.source_id,
                   passage_id=rev1.passage_ids[0], quote=old_quote)

    rev2 = _ingest(db, notebook_id, V2, chunks=_line_chunks(V2))
    assert rev2.revision == 2

    view = _evidence(owner, notebook_id, branch_id, claim, revision=1)
    citation = view["citations"][0]
    assert citation["status"] == "resolved", citation
    assert citation["quote"] == old_quote, "the old claim must quote the old bytes"
    assert citation["source"]["revision"] == 1
    assert citation["source"]["lifecycle"] == "superseded"
    assert citation["source"]["superseded_by"] == 2
    assert citation["source"]["lifecycle_reason"]

    # Retrieval, by contrast, offers the current text — not both versions at once.
    search = owner.client.get(f"/v1/notebooks/{notebook_id}/search",
                              params={"q": "portal"}).json()
    quotes = [item["quote"] for item in search["items"]]
    assert _line_chunks(V2)[0]["quote"] in quotes
    assert old_quote not in quotes

    # The API resolves the pinned passage directly, at its original revision.
    opened = owner.client.get(
        f"/v1/notebooks/{notebook_id}/passages/{rev1.passage_ids[0]}")
    assert opened.status_code == 200, opened.text
    assert opened.json()["quote"] == old_quote
    assert opened.json()["source"]["lifecycle"] == "superseded"


def test_revoked_rights_refuse_the_old_quote_with_a_typed_reason(notebook, owner, db):
    """Rights are checked at read time; a refusal names itself and leaks nothing."""
    notebook_id, branch_id = notebook
    rev1 = _ingest(db, notebook_id, V1, chunks=_line_chunks(V1))
    old_quote = _line_chunks(V1)[0]["quote"]
    claim = _claim(owner, notebook_id, branch_id, source_id=rev1.source_id,
                   passage_id=rev1.passage_ids[0], quote=old_quote)

    with db.transaction() as conn:
        assert revoke_rights(conn, notebook_id=UUID(notebook_id),
                             source_id=rev1.source_id) == 1

    view = _evidence(owner, notebook_id, branch_id, claim, revision=1)
    citation = view["citations"][0]
    assert citation["status"] == "unavailable"
    assert citation["reason"] == "rights_revoked"
    assert citation["quote"] is None
    assert "source" not in citation, "a revoked quote must not carry its provenance"
    assert old_quote not in json.dumps(view["citations"]),         "a revoked quote must not leak through evidence"

    opened = owner.client.get(
        f"/v1/notebooks/{notebook_id}/passages/{rev1.passage_ids[0]}")
    assert opened.status_code == 404, opened.text
    assert "rights_revoked" in opened.text
    assert old_quote not in opened.text

    # A new claim may not cite revoked text either.
    with db.connection() as conn:
        assert passage_refusal(conn, notebook_id=UUID(notebook_id),
                               passage_id=rev1.passage_ids[0]) == "rights_revoked"
    status, body = owner.command(notebook_id, branch_id, [{
        "kind": "create_node", "node_id": str(uuid4()), "node_type": "claim",
        "title": "A second claim", "body": "", "epistemic_status": "sourced_report",
        "citations": [{"source_version_id": str(rev1.source_id),
                       "passage_id": str(rev1.passage_ids[0]), "stance": "supports"}],
    }])
    assert status == 422, body
    assert "restricted" in body["message"]


def test_an_unreachable_source_refuses_new_citations_but_keeps_old_ones_typed(
        notebook, owner, db):
    """"Unavailable" is neither deleted nor fine: reachable once, not now."""
    notebook_id, branch_id = notebook
    rev1 = _ingest(db, notebook_id, V1, chunks=_line_chunks(V1))
    old_quote = _line_chunks(V1)[0]["quote"]
    claim = _claim(owner, notebook_id, branch_id, source_id=rev1.source_id,
                   passage_id=rev1.passage_ids[0], quote=old_quote)

    with db.transaction() as conn:
        mark_unavailable(conn, notebook_id=UUID(notebook_id),
                         source_id=rev1.source_id, revision=1,
                         reason="origin returned 404 on re-check")

    rows = db_rows(db.url,
                   "SELECT lifecycle, status, lifecycle_reason FROM source_versions "
                   "WHERE notebook_id = %s AND source_id = %s AND source_revision = 1",
                   (notebook_id, rev1.source_id))
    assert rows[0]["lifecycle"] == "unavailable"
    assert rows[0]["status"] == "unavailable"
    assert "404" in rows[0]["lifecycle_reason"]

    # Reading a capture we still hold is allowed; relying on it anew is not.
    view = _evidence(owner, notebook_id, branch_id, claim, revision=1)
    citation = view["citations"][0]
    assert citation["status"] == "resolved"
    assert citation["quote"] == old_quote
    assert citation["warning"] == "source_unavailable"
    assert citation["source"]["lifecycle"] == "unavailable"
    assert "re-verified" in citation["explanation"]

    status, body = owner.command(notebook_id, branch_id, [{
        "kind": "create_node", "node_id": str(uuid4()), "node_type": "claim",
        "title": "Citing an unreachable source", "body": "",
        "epistemic_status": "hypothesis",
        "citations": [{"source_version_id": str(rev1.source_id),
                       "passage_id": str(rev1.passage_ids[0]), "stance": "context"}],
    }])
    assert status == 422, body
    assert "currently unavailable" in body["message"]

    # Opening the passage directly still shows the captured words, flagged.
    opened = owner.client.get(
        f"/v1/notebooks/{notebook_id}/passages/{rev1.passage_ids[0]}")
    assert opened.status_code == 200, opened.text
    assert opened.json()["quote"] == old_quote
    assert opened.json()["source"]["lifecycle"] == "unavailable"

    # Retrieval shows it too, marked, rather than pretending the source vanished.
    search = owner.client.get(f"/v1/notebooks/{notebook_id}/search",
                              params={"q": "portal"}).json()["items"]
    assert [item["lifecycle"] for item in search] == ["unavailable"]

    # The listed source is visible with its condition, not silently dropped.
    listed = owner.client.get(f"/v1/notebooks/{notebook_id}/sources").json()["items"]
    assert listed[0]["status"] == "unavailable"
    assert listed[0]["lifecycle_reason"].startswith("origin returned 404")

    # A newer capture does not erase the fact that the old origin went dark: the
    # revision keeps "unavailable" and records which revision replaced it.
    rev2 = _ingest(db, notebook_id, V2, chunks=_line_chunks(V2))
    rows = db_rows(db.url,
                   "SELECT source_revision, lifecycle, status, superseded_by "
                   "FROM source_versions WHERE notebook_id = %s ORDER BY source_revision",
                   (notebook_id,))
    assert [r["status"] for r in rows] == ["unavailable", "active"]
    assert rows[0]["superseded_by"] == rev2.revision == 2


def test_a_deleted_source_refuses_the_old_quote_and_stays_deleted(notebook, owner, db):
    """Deleted is a tombstone on identity, revision and passage; it never resurrects."""
    notebook_id, branch_id = notebook
    rev1 = _ingest(db, notebook_id, V1, chunks=_line_chunks(V1))
    old_quote = _line_chunks(V1)[0]["quote"]
    claim = _claim(owner, notebook_id, branch_id, source_id=rev1.source_id,
                   passage_id=rev1.passage_ids[0], quote=old_quote)

    with db.transaction() as conn:
        assert delete_source(conn, notebook_id=UUID(notebook_id),
                             source_id=rev1.source_id) == len(rev1.passage_ids)

    view = _evidence(owner, notebook_id, branch_id, claim, revision=1)
    assert view["citations"][0]["status"] == "unavailable"
    assert view["citations"][0]["reason"] == "source_deleted"
    assert view["citations"][0]["quote"] is None

    opened = owner.client.get(
        f"/v1/notebooks/{notebook_id}/passages/{rev1.passage_ids[0]}")
    assert opened.status_code == 404
    assert "source_deleted" in opened.text

    # All three rows agree, and the reflected status is `deleted`, not `active`.
    rows = db_rows(db.url,
                   "SELECT deleted_at, status FROM source_versions WHERE notebook_id = %s",
                   (notebook_id,))
    assert rows[0]["deleted_at"] is not None and rows[0]["status"] == "deleted"
    assert db_rows(db.url, "SELECT deleted_at FROM sources WHERE notebook_id = %s",
                   (notebook_id,))[0]["deleted_at"] is not None
    assert db_rows(db.url, "SELECT count(*) AS n FROM passages "
                           "WHERE notebook_id = %s AND deleted_at IS NULL",
                   (notebook_id,))[0]["n"] == 0

    listed = owner.client.get(f"/v1/notebooks/{notebook_id}/sources").json()["items"]
    assert listed == [], "a deleted source is not enumerable"

    # Re-importing the deleted bytes must not resurrect it silently.
    with db.transaction() as conn:
        with pytest.raises(Exception) as err:
            ingest_text(conn, notebook_id=UUID(notebook_id), source_key="S-INTAKE",
                        title="Intake note", origin="interview:ops-lead", body=V1)
    assert "deleted" in str(err.value).lower()


def test_supersede_is_explicit_and_rejects_contradictory_states(notebook, db):
    """`superseded_by` is a fact with a reason, and the database refuses nonsense."""
    notebook_id, _ = notebook
    rev1 = _ingest(db, notebook_id, V1, chunks=_line_chunks(V1))
    with db.transaction() as conn:
        # No successor yet: claiming supersession would be a lie.
        with pytest.raises(Exception) as err:
            mark_superseded(conn, notebook_id=UUID(notebook_id),
                            source_id=rev1.source_id, revision=1, superseded_by=7,
                            reason="corrected page")
        assert "successor" in str(err.value)

    rev2 = _ingest(db, notebook_id, V2, chunks=_line_chunks(V2))
    rows = db_rows(db.url,
                   "SELECT source_revision, lifecycle, superseded_by, lifecycle_reason "
                   "FROM source_versions WHERE notebook_id = %s ORDER BY source_revision",
                   (notebook_id,))
    assert rows[0]["lifecycle"] == "superseded" and rows[0]["superseded_by"] == 2
    assert rows[1]["lifecycle"] == "active" and rows[1]["superseded_by"] is None

    # A state outside the enum, and an "active" revision with a successor, are both
    # refused by PostgreSQL itself rather than by convention.
    for sql in (
        "UPDATE source_versions SET lifecycle = 'archived' WHERE notebook_id = %s",
        "UPDATE source_versions SET superseded_by = 2 "
        "WHERE notebook_id = %s AND source_revision = 2",
    ):
        with pytest.raises(Exception):
            with db.transaction() as conn:
                conn.execute(sql, (notebook_id,))


def test_another_workspace_cannot_enumerate_or_open_ids(owner, other, db):
    """A second workspace sees nothing — not a list, not a search, not one id."""
    notebook_id = owner.create_notebook("Accounting isolation")["notebook_id"]
    attached = owner.client.post(PACKET.format(notebook_id),
                                 json={"schema_version": 1,
                                       "packet": "accounting-reference-v1"},
                                 headers=owner.headers)
    assert attached.status_code == 201, attached.text
    listed = owner.client.get(f"/v1/notebooks/{notebook_id}/sources").json()["items"]
    assert len(listed) == 3
    passages = owner.client.get(f"/v1/notebooks/{notebook_id}/search",
                                params={"q": "portal"}).json()["items"]
    passage_id = passages[0]["passage_id"]

    def _nothing(actor) -> None:
        sources = actor.client.get(f"/v1/notebooks/{notebook_id}/sources")
        assert sources.status_code == 404, sources.text
        search = actor.client.get(f"/v1/notebooks/{notebook_id}/search",
                                  params={"q": "portal"})
        assert search.status_code == 404, search.text
        opened = actor.client.get(
            f"/v1/notebooks/{notebook_id}/passages/{passage_id}")
        assert opened.status_code == 404, opened.text
        for body in (sources.text, search.text, opened.text):
            assert "Portal" not in body and "Treasury" not in body

    _nothing(other)

    # Access is the switch, and it is recorded in notebook_access.
    with db.transaction() as conn:
        grant_access(conn, UUID(notebook_id), UUID(other.user_id), "viewer")
    granted = other.client.get(f"/v1/notebooks/{notebook_id}/sources")
    assert granted.status_code == 200, granted.text
    assert len(granted.json()["items"]) == 3

    with db.transaction() as conn:
        revoke_access(conn, UUID(notebook_id), UUID(other.user_id))
    _nothing(other)


def test_the_source_contract_matches_the_database(notebook, db):
    """The JSON-Schema artifact and the live CHECK constraint cannot drift."""
    schema = json.loads(SCHEMA_PATH.read_text(encoding="utf-8"))
    jsonschema.Draft202012Validator.check_schema(schema)

    notebook_id, _ = notebook
    rev1 = _ingest(db, notebook_id, V1, chunks=_line_chunks(V1),
                   author="Ops lead", published_at="2026-01-09T00:00:00Z")
    # A second revision, so the artifact is validated against a real supersede and
    # not only against the trivial all-active case.
    rev2 = _ingest(db, notebook_id, V2, chunks=_line_chunks(V2),
                   author="Ops lead", published_at="2026-02-03T00:00:00Z")
    document = {
        "identity": db_rows(
            db.url, "SELECT notebook_id, source_id, created_at, deleted_at "
                    "FROM sources WHERE notebook_id = %s", (notebook_id,))[0],
        "revisions": db_rows(
            db.url,
            "SELECT notebook_id, source_id, source_revision, title, origin, author, "
            "digest, rights, jurisdiction, scope, blob_key, body, synthetic, "
            "published_at, captured_at, deleted_at, lifecycle, lifecycle_reason, "
            "lifecycle_changed_at, superseded_by, status FROM source_versions "
            "WHERE notebook_id = %s ORDER BY source_revision", (notebook_id,)),
        "passages": db_rows(
            db.url,
            "SELECT notebook_id, passage_id, source_id, source_revision, locator, "
            "char_start, char_end, body, deleted_at FROM passages "
            "WHERE notebook_id = %s ORDER BY char_start", (notebook_id,)),
    }
    document = json.loads(json.dumps(document, default=str))
    jsonschema.validate(document, schema)
    assert document["revisions"][0]["author"] == "Ops lead"
    assert document["revisions"][0]["superseded_by"] == 2
    assert [r["status"] for r in document["revisions"]] == ["superseded", "active"]
    assert {UUID(p["passage_id"]) for p in document["passages"]} == \
        set(rev1.passage_ids) | set(rev2.passage_ids)

    # PostgreSQL is the authority for the enum; the artifact must repeat it exactly.
    # `status` is generated from the stored lifecycle *and* the tombstone, so both
    # definitions are read rather than assuming where `deleted` comes from.
    constraint = db_rows(
        db.url,
        "SELECT pg_get_constraintdef(oid) AS definition FROM pg_constraint "
        "WHERE conname = 'source_versions_lifecycle_allowed'")[0]["definition"]
    generated = db_rows(
        db.url,
        "SELECT pg_get_expr(d.adbin, d.adrelid) AS expression "
        "FROM pg_attrdef d JOIN pg_attribute a "
        "  ON a.attrelid = d.adrelid AND a.attnum = d.adnum "
        "WHERE a.attrelid = 'source_versions'::regclass AND a.attname = 'status'"
    )[0]["expression"]
    enforced = set(re.findall(r"'([a-z_]+)'", constraint + generated))
    assert enforced == {"active", "superseded", "unavailable", "deleted"}, enforced
    assert enforced == set(schema["$defs"]["LifecycleState"]["enum"])


def test_the_schema_file_is_published_by_the_contract_directory():
    """`source.schema.json` is a real contract artifact, not an empty placeholder."""
    schema = json.loads(SCHEMA_PATH.read_text(encoding="utf-8"))
    assert schema["$schema"].endswith("2020-12/schema")
    assert schema["x-axiom-schema-version"] == 1
    assert {"identity", "revisions", "passages"} <= set(schema["properties"])
    assert set(schema["$defs"]["LifecycleState"]["enum"]) == {
        "active", "superseded", "unavailable", "deleted"}


def test_an_export_carries_the_lifecycle_and_a_pre_lifecycle_archive_still_imports(
        owner, notebook, db, admin_url):
    """The archive is part of "persisted", and it must not reject older archives.

    Two separate promises: an archive written today states each revision's
    lifecycle, and an archive written before 006 (no lifecycle columns at all)
    still imports — with supersession re-derived from the revisions it does carry
    rather than silently flattened to "active".
    """
    import psycopg

    from axiom.export.notebook_export import content_hash
    from axiom.export.notebook_import import import_archive
    from axiom.storage.access import ensure_user
    from axiom.storage.db import run_migrations

    notebook_id, _ = notebook
    _ingest(db, notebook_id, V1, chunks=_line_chunks(V1))
    _ingest(db, notebook_id, V2, chunks=_line_chunks(V2))

    exported = owner.client.get(f"/v1/notebooks/{notebook_id}/export")
    assert exported.status_code == 200, exported.text
    archive = json.loads(exported.content)
    versions = archive["notebook"]["source_versions"]
    assert [v["lifecycle"] for v in versions] == ["superseded", "active"]
    assert versions[0]["superseded_by"] == 2
    assert versions[0]["lifecycle_reason"]

    # Simulate an archive written before the lifecycle columns existed.
    for version in versions:
        for column in ("lifecycle", "lifecycle_reason", "lifecycle_changed_at",
                       "superseded_by"):
            version.pop(column)
    archive["content_sha256"] = content_hash(archive["notebook"])

    name = f"axiom_m41_{uuid4().hex[:10]}"
    with psycopg.connect(admin_url, autocommit=True) as conn:
        conn.execute(f'CREATE DATABASE "{name}"')
    url = admin_url.rpartition("/")[0] + f"/{name}"
    try:
        target = Database(url).open()
        with target.transaction() as conn:
            run_migrations(conn)
            importer = ensure_user(conn, f"importer-{uuid4().hex[:6]}")
            import_archive(conn, archive, owner_id=importer.user_id)
        rows = db_rows(url,
                       "SELECT source_revision, lifecycle, superseded_by, status "
                       "FROM source_versions WHERE notebook_id = %s "
                       "ORDER BY source_revision", (notebook_id,))
        assert rows[0]["lifecycle"] == "superseded"
        assert rows[0]["superseded_by"] == 2
        assert rows[0]["status"] == "superseded"
        assert rows[1]["status"] == "active"
        target.close()
    finally:
        with psycopg.connect(admin_url, autocommit=True) as conn:
            conn.execute(
                "SELECT pg_terminate_backend(pid) FROM pg_stat_activity "
                "WHERE datname = %s AND pid <> pg_backend_pid()", (name,))
            conn.execute(f'DROP DATABASE IF EXISTS "{name}"')
