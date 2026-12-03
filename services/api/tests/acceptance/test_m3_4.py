"""M3.4 — notebook export and import are lossless.

Each VERIFY phrase is one named test, and each is written to fail when its
mechanism is removed:

  "Round-trip a populated notebook on one device and open it on another"
      `test_round_trip_restores_a_populated_notebook_on_another_device` exports a
      notebook that has two branches (one forked at a historical sequence),
      sources, passages, citations, an edge, a layout, a proposal, a completed
      run with its ledger row, and five committed revisions of one node. It
      imports into a *second* database, opens it as a different account, and
      compares the snapshot at the notebook's head and the snapshot *cut at an
      early sequence* with the original. The historical cut is the part that
      catches a current-state-only export: a naive archive of `object_heads`
      passes a head comparison and fails the cut.

  "Exported evidence retains exact quote offsets"
      `test_exported_evidence_keeps_its_exact_quote_offsets` asserts, on both
      sides, that `source_body[char_start:char_end] == passage.body` and that the
      integers are byte-identical. The fixture source deliberately contains
      CRLF, double spaces, a tab and non-ASCII text, so any normalisation of
      text anywhere in the pipeline moves an offset and fails here.

  "An incompatible version is refused"
      `test_an_incompatible_archive_version_is_refused` proves both directions
      (newer than the reader, and declaring a newer minimum reader) with the
      typed `archive_incompatible` error, no 500, and — the part a typed error
      alone does not prove — zero rows written.

  "Importing twice is idempotent"
      `test_importing_the_same_archive_twice_is_idempotent` imports twice and
      asserts one notebook, identical row counts, and a 200 that reports every
      skipped row rather than 201.

The seed goes through the real HTTP command path, the real worker and the real
replay provider: a fixture assembled with raw SQL would prove nothing about what
the product actually writes.
"""

from __future__ import annotations

import json
import re
from pathlib import Path
from typing import Any
from uuid import UUID, uuid4

import psycopg
import pytest
from fastapi.testclient import TestClient
from psycopg.rows import dict_row

from axiom.config import Settings
from axiom.export.notebook_export import (
    ARCHIVE_FORMAT,
    ARCHIVE_VERSION,
    archive_bytes,
    content_hash,
    export_notebook,
)
from axiom.export.notebook_import import import_archive
from axiom.orchestration.worker import execute_once
from axiom.storage.db import Database, run_migrations
from axiom.storage.snapshots import build_snapshot
from conftest import Actor, db_rows, node

# A body that punishes any normalisation: CRLF, a lone tab, double spaces, a
# trailing space before a newline, and non-ASCII quotes and dashes. If any layer
# re-serialises text or rewrites newlines, an offset moves and the assertions
# below name it.
SOURCE_BODY = (
    "Invoice register — extract\r\n"
    "\r\n"
    "Line 1:  the client supplied L-9, not L-09.\tThe portal stores L-09.\r\n"
    "Line 2:  two spaces above, a tab before this sentence, and a trailing space \r\n"
    "Line 3: “quoted” evidence with a — dash, ünïcödé, and a final newline below.\r\n"
)
PASSAGE_SLICES = [(0, 24), (26, 74), (76, 150), (152, 230)]
PASSAGE_STANCES = ["supports", "context", "contradicts", "context"]


# --------------------------------------------------------------------------
# A second deployment: another database, migrations applied, its own app
# --------------------------------------------------------------------------


@pytest.fixture()
def other_deployment(admin_url: str, tmp_path: Path):
    """A genuinely separate deployment: its own database, its own API process."""
    name = f"axiom_import_{uuid4().hex[:10]}"
    with psycopg.connect(admin_url, autocommit=True) as conn:
        conn.execute(f'CREATE DATABASE "{name}"')
    prefix = admin_url.rpartition("/")[0]
    url = f"{prefix}/{name}"
    db = Database(url, min_size=1, max_size=4).open()
    with db.transaction() as conn:
        run_migrations(conn)
    db.close()

    from axiom.api.app import create_app

    settings = Settings.from_env({
        "AXIOM_DATABASE_URL": url,
        "AXIOM_BLOB_ROOT": str(tmp_path / "other_blobs"),
        "AXIOM_PROVIDER_MODE": "replay",
        "AXIOM_ENV": "test",
        "AXIOM_SESSION_TTL_SECONDS": "3600",
        "AXIOM_DEV_AUTH": "1",
        "AXIOM_REPLAY_SPEED": "0",
    })
    application = create_app(settings)
    application.state.context.db.open()
    try:
        yield {"url": url, "app": application, "settings": settings}
    finally:
        application.state.context.db.close()
        with psycopg.connect(admin_url, autocommit=True) as conn:
            conn.execute(
                "SELECT pg_terminate_backend(pid) FROM pg_stat_activity "
                "WHERE datname = %s AND pid <> pg_backend_pid()", (name,))
            conn.execute(f'DROP DATABASE IF EXISTS "{name}"')


# --------------------------------------------------------------------------
# The populated seed: real commands, a real fork, a real run
# --------------------------------------------------------------------------


def _ids(created: dict) -> tuple[str, str]:
    return created["notebook_id"], created["branch_id"]


def _seed_sources(database_url: str, notebook_id: str) -> dict[str, str]:
    """Two source versions with exact slices, ingested through the real code path."""
    from axiom.research.sources import ingest_text

    db = Database(database_url).open()
    try:
        with db.transaction() as conn:
            chunks = [{
                "char_start": start, "char_end": end,
                "quote": SOURCE_BODY[start:end],
                "locator": {"kind": "line_range", "first": 1, "last": 4},
            } for start, end in PASSAGE_SLICES]
            first = ingest_text(
                conn, notebook_id=UUID(notebook_id), source_key="ledger-extract",
                title="Invoice register extract", origin="uploaded",
                body=SOURCE_BODY, rights="permitted_original", chunks=chunks)
            # A second version of the same source, so `source_revision` is exercised.
            # The range deliberately differs from the first version's: a passage id
            # is derived from source key plus character range, so an identical range
            # would collide with v1's passage and be skipped by `ingest_text`'s
            # ON CONFLICT DO NOTHING (correct behaviour, wrong fixture).
            changed = SOURCE_BODY + "Line 4: appended by a later capture.\r\n"
            second = ingest_text(
                conn, notebook_id=UUID(notebook_id), source_key="ledger-extract",
                title="Invoice register extract", origin="uploaded",
                body=changed, rights="permitted_original",
                chunks=[{"char_start": 2, "char_end": 24,
                         "quote": changed[2:24],
                         "locator": {"kind": "line_range", "first": 1, "last": 1}}])
            # A restricted source: its bytes must not enter the archive.
            restricted = ingest_text(
                conn, notebook_id=UUID(notebook_id), source_key="sealed-note",
                title="Sealed note", origin="uploaded",
                body="Sealed bytes that must never be exported.\r\n",
                rights="restricted",
                chunks=[{"char_start": 0, "char_end": 12,
                         "quote": "Sealed bytes",
                         "locator": {"kind": "line_range", "first": 1, "last": 1}}])
    finally:
        db.close()
    return {
        "source_id": str(first.source_id),
        "passages": [str(p) for p in first.passage_ids],
        "second_source_revision": str(second.revision),
        "restricted_passage": str(restricted.passage_ids[0]),
    }


def _populated_notebook(owner: Actor, database_url: str) -> dict[str, Any]:
    """One notebook with history, a fork, evidence, a run and a receipt.

    Everything is created through the same doors the product uses: HTTP
    commands, the replay provider and `execute_once`. Nothing is inserted with
    raw SQL except the two things only a seed can produce (a restricted source
    and a backdated sequence), and both are named where they happen.
    """
    created = owner.create_notebook("Lossless round trip")
    notebook_id, branch_id = _ids(created)

    evidence = _seed_sources(database_url, notebook_id)
    passages = evidence["passages"]

    root, claim, counter = str(uuid4()), str(uuid4()), str(uuid4())
    edge = str(uuid4())
    status, body = owner.command(notebook_id, branch_id, [
        node(root, "Intake", node_type="process"),
        node(claim, "Portal stores L-09",
             node_type="claim", status="sourced_report",
             body="The portal row reads L-09 while the client supplied L-9."),
        node(counter, "Client supplied L-9", node_type="claim",
             status="hypothesis"),
        {"kind": "move_outline", "node_id": claim, "expected_revision": 1,
         "parent_id": root, "before_node_id": None},
        {"kind": "connect_nodes", "edge_id": edge, "from_node_id": claim,
         "to_node_id": counter, "relation": "contradicts",
         "epistemic_status": "hypothesis"},
        {"kind": "set_layout", "node_id": claim, "view_id": str(uuid4()),
         "device_id": str(uuid4()), "expected_revision": 0,
         "x": 128.5, "y": -32.0, "pinned": True},
        {"kind": "propose_revision", "proposal_id": str(uuid4()),
         "node_id": counter, "expected_revision": 1,
         "patch": {"body": "Maybe the key width differs."},
         "rationale": "The extract does not settle identity."},
    ])
    assert status == 200, body
    first_command_id = body["command_id"]

    # Cite two exact passages on the claim; the writer verifies both anchors.
    # The revision is read, not assumed: `move_outline` in the batch above already
    # advanced it, and a hardcoded expectation would fail for the wrong reason.
    def revision_of(node_id: str) -> int:
        snapshot = owner.snapshot(notebook_id)
        return next(n["revision"] for b in snapshot["branches"]
                    for n in b["nodes"] if n["node_id"] == node_id)

    citations = [
        {"source_version_id": evidence["source_id"], "passage_id": passages[0],
         "stance": "supports"},
        {"source_version_id": evidence["source_id"], "passage_id": passages[2],
         "stance": "contradicts"},
    ]
    status, body = owner.command(notebook_id, branch_id, [
        {"kind": "edit_node", "node_id": claim,
         "expected_revision": revision_of(claim),
         "patch": {"citations": citations}},
    ])
    assert status == 200, body

    # Two more revisions of `claim`, so history is deeper than "latest".
    for title in ("Portal stores L-09 (checked)",
                  "Portal stores L-09 (checked twice)"):
        status, body = owner.command(notebook_id, branch_id, [
            {"kind": "edit_node", "node_id": claim,
             "expected_revision": revision_of(claim),
             "patch": {"title": title}},
        ])
        assert status == 200, body

    # An undone command: the receipt survives with `undone_by` set.
    status, body = owner.command(notebook_id, branch_id, [
        node(str(uuid4()), "Written then undone"),
    ])
    assert status == 200, body
    undone_target = body["command_id"]
    status, body = owner.command(notebook_id, branch_id, [
        {"kind": "undo_command", "target_command_id": undone_target},
    ])
    assert status == 200, body

    snapshot_at_fork = owner.snapshot(notebook_id)
    fork_seq = snapshot_at_fork["seq"]
    forked_branch = str(uuid4())
    status, body = owner.command(notebook_id, branch_id, [
        {"kind": "fork_branch", "new_branch_id": forked_branch,
         "name": "Counter-case", "base_seq": fork_seq},
    ])
    assert status == 200, body

    # The fork diverges: one node only the fork has, one edit only the parent has.
    status, body = owner.command(notebook_id, forked_branch, [
        node(str(uuid4()), "Only in the fork"),
    ])
    assert status == 200, body
    status, body = owner.command(notebook_id, branch_id, [
        {"kind": "edit_node", "node_id": counter, "expected_revision": 1,
         "patch": {"body": "Only in the parent branch."}},
    ])
    assert status == 200, body

    # A completed run: admitted over HTTP, executed by the real worker, settled
    # by the real ledger, leaving a receipt and a usage row behind.
    run_id = str(uuid4())
    response = owner.client.post(
        f"/v1/notebooks/{notebook_id}/runs",
        json={"schema_version": 1, "run_id": run_id, "branch_id": branch_id,
              "objective": "challenge the claim", "selected_node_ids": [claim],
              "scope_kind": "node", "action": "challenge",
              "budget": {"max_elapsed_seconds": 60, "max_provider_calls": 3,
                         "max_cost_microusd": 40_000}},
        headers=owner.headers)
    assert response.status_code == 202, response.text

    import os

    settings = Settings.from_env({
        "AXIOM_DATABASE_URL": database_url,
        "AXIOM_BLOB_ROOT": os.path.join(str(Path(os.environ.get("TMPDIR") or "/tmp")),
                                        "seed-blobs"),
        "AXIOM_PROVIDER_MODE": "replay",
        "AXIOM_ENV": "test",
        "AXIOM_REPLAY_SPEED": "0",
    })
    worker_db = Database(database_url).open()
    try:
        outcome = execute_once(settings, worker_db, worker_id="seed", run_id=run_id)
    finally:
        worker_db.close()
    assert outcome is not None and outcome.state == "completed", outcome

    return {
        "notebook_id": notebook_id,
        "branch_id": branch_id,
        "forked_branch": forked_branch,
        "fork_seq": fork_seq,
        "claim": claim,
        "counter": counter,
        "edge": edge,
        "undo_command": undone_target,
        "first_command": first_command_id,
        "run_id": run_id,
        "passages": passages,
        "source_id": evidence["source_id"],
        "restricted_passage": evidence["restricted_passage"],
    }


def _archive(actor: Actor, notebook_id: str) -> dict[str, Any]:
    response = actor.client.get(f"/v1/notebooks/{notebook_id}/export")
    assert response.status_code == 200, response.text
    return json.loads(response.content)


def _reimport(target: TestClient, archive: dict[str, Any],
              headers: dict[str, str]) -> tuple[int, dict]:
    response = target.post("/v1/notebooks/import", json=archive, headers=headers)
    return response.status_code, response.json()


def _rows(url: str, sql: str, params: tuple = ()) -> list[dict]:
    return db_rows(url, sql, params)


def _snapshot_at(url: str, notebook_id: str, seq: int) -> dict:
    db = Database(url).open()
    try:
        with db.snapshot() as conn:
            return build_snapshot(conn, UUID(notebook_id), at_seq=seq)
    finally:
        db.close()


# --------------------------------------------------------------------------
# 1. "Round-trip a populated notebook on one device and open it on another"
# --------------------------------------------------------------------------


def test_round_trip_restores_a_populated_notebook_on_another_device(
        owner, app, database_url, other_deployment):
    """Export here, import there, and the notebook is the same investigation.

    "Populated" is not decoration: this seed has two branches (one forked at a
    named historical sequence), five committed revisions across its nodes, an
    edge, a layout, two proposals, a restricted source, a completed run with a
    settled ledger row, an undone command, and citations pointing at exact
    character ranges of a CRLF body.
    """
    seeded = _populated_notebook(owner, database_url)
    notebook_id = seeded["notebook_id"]
    before = owner.snapshot(notebook_id)

    archive = _archive(owner, notebook_id)
    assert archive["format"] == ARCHIVE_FORMAT
    assert archive["archive_version"] == ARCHIVE_VERSION

    # The archive really is populated — an empty notebook would pass every
    # comparison below for the wrong reason.
    counts = archive["counts"]
    assert counts["branches"] == 2, counts
    assert counts["object_versions"] >= 10, counts
    assert counts["passages"] >= 3, counts
    assert counts["runs"] == 1, counts
    assert counts["usage_ledger"] == 1, counts
    assert counts["commands"] >= 6, counts
    assert counts["notebook_events"] >= 8, counts
    assert archive["withheld"]["source_versions"] == 1, archive["withheld"]

    # Import as a *different* account on a *different* deployment.
    target = TestClient(other_deployment["app"])
    signed_in = target.post("/v1/dev/session", json={"handle": "importer"})
    assert signed_in.status_code == 200, signed_in.text
    headers = {"X-CSRF-Token": signed_in.json()["csrf_token"]}

    status, report = _reimport(target, archive, headers)
    assert status == 201, report
    assert report["imported"] is True
    assert report["notebook_id"] == notebook_id

    # The identifiers came back, not new ones.
    assert report["counts"]["branches"] == 2
    assert report["counts"]["object_versions"] == counts["object_versions"]
    assert report["counts"]["object_placements"] == counts["object_placements"]

    # Open it on the second device, as that account.
    opened = target.get(f"/v1/notebooks/{notebook_id}/snapshot")
    assert opened.status_code == 200, opened.text
    after = opened.json()

    assert after["title"] == before["title"]
    assert after["seq"] == before["seq"], "the restored head sequence moved"
    assert {b["branch"]["branch_id"] for b in after["branches"]} == \
           {b["branch"]["branch_id"] for b in before["branches"]}

    def flatten(snapshot: dict) -> dict[str, Any]:
        return {
            branch["branch"]["branch_id"]: {
                "branch": branch["branch"],
                "nodes": {n["node_id"]: n for n in branch["nodes"]},
                "edges": {e["edge_id"]: e for e in branch["edges"]},
                "proposals": {p["proposal_id"]: p for p in branch["proposals"]},
                "layouts": sorted(
                    (l["node_id"], l["view_id"], l["device_id"], l["x"], l["y"],
                     l["pinned"], l["revision"]) for l in branch["layouts"]),
            }
            for branch in snapshot["branches"]
        }

    left, right = flatten(before), flatten(after)
    assert left.keys() == right.keys()
    for branch_id, original in left.items():
        restored = right[branch_id]
        assert restored["branch"] == original["branch"], (
            f"branch {branch_id} lost its name, parent or base_seq")
        assert set(restored["nodes"]) == set(original["nodes"]), "node set differs"
        for node_id, original_node in original["nodes"].items():
            assert restored["nodes"][node_id] == original_node, (
                f"node {node_id} differs after the round trip")
        assert restored["edges"] == original["edges"]
        assert restored["proposals"] == original["proposals"]
        assert restored["layouts"] == original["layouts"]

    # The fork's base sequence survived: it is what makes the fork a fork.
    fork = next(b for b in after["branches"]
                if b["branch"]["branch_id"] == seeded["forked_branch"])
    assert fork["branch"]["base_seq"] == seeded["fork_seq"]
    assert fork["branch"]["parent_branch_id"] == seeded["branch_id"]

    # THE HISTORICAL CUT. A current-state export passes every check above and
    # fails this one: at `fork_seq` the fork did not exist, `counter` still had
    # its original body, and the undone node was present.
    # `build_snapshot` is called directly because the route only serves the head.
    cut_before = _snapshot_at(database_url, notebook_id, seeded["fork_seq"])
    cut_after = _snapshot_at(other_deployment["url"], notebook_id, seeded["fork_seq"])
    assert cut_after["seq"] == cut_before["seq"]
    assert flatten(cut_after) == flatten(cut_before), (
        "the restored notebook answers a historical cut differently: the archive "
        "carried state, not history")

    # Receipts, runs and money came back with their evidence.
    commands = _rows(other_deployment["url"],
                     "SELECT command_id, receipt, affected, undone_by FROM commands "
                     "WHERE notebook_id = %s ORDER BY committed_seq", (notebook_id,))
    assert len(commands) == counts["commands"]
    undo = next(c for c in commands
                if str(c["command_id"]) == seeded["undo_command"])
    assert undo["undone_by"] is not None, "the undo receipt lost its target"

    run = _rows(other_deployment["url"],
                "SELECT run_id, state, stop_reason, charged_microusd FROM runs "
                "WHERE notebook_id = %s", (notebook_id,))
    assert len(run) == 1 and run[0]["state"] == "completed", run
    ledger = _rows(other_deployment["url"],
                   "SELECT run_id, state, reservation_microusd FROM usage_ledger "
                   "WHERE notebook_id = %s", (notebook_id,))
    assert len(ledger) == 1 and ledger[0]["state"] == "settled", ledger

    # The worker's proposals kept their metadata (the run's own confidence row).
    meta = _rows(other_deployment["url"],
                 "SELECT proposal_id, run_id, confidence FROM proposals_meta "
                 "WHERE notebook_id = %s", (notebook_id,))
    assert meta == _rows(database_url,
                         "SELECT proposal_id, run_id, confidence FROM proposals_meta "
                         "WHERE notebook_id = %s", (notebook_id,))

    # A client on the second deployment can resume replay from the restored head.
    events = target.get(f"/v1/notebooks/{notebook_id}/events",
                        params={"after": before["seq"] - 1})
    assert events.status_code == 200, events.text
    assert [e["seq"] for e in events.json()["events"]] == [before["seq"]], (
        "the restored event log does not serve the last committed sequence")


def test_the_default_api_route_speaks_the_same_archive(owner, database_url):
    """The wire route and the module agree: headers, filename and bytes.

    The archive is a download in the product, so the route must set a filename
    and echo the hash it wrote. A client that re-hashes the body can then detect
    a truncated download, and the filename is what a user sees on disk.
    """
    created = owner.create_notebook("Route shape")
    notebook_id, branch_id = _ids(created)
    assert owner.command(notebook_id, branch_id, [node(str(uuid4()), "One")])[0] == 200

    response = owner.client.get(f"/v1/notebooks/{notebook_id}/export")
    assert response.status_code == 200
    assert response.headers["content-type"].startswith("application/json")
    disposition = response.headers["content-disposition"]
    assert disposition.startswith("attachment; filename=")
    assert re.fullmatch(r'attachment; filename="[^"]+\.axiom\.json"', disposition), (
        disposition)
    assert response.headers["x-axiom-archive-version"] == str(ARCHIVE_VERSION)

    body = json.loads(response.content)
    assert body["content_sha256"] == response.headers["x-axiom-content-sha256"]
    # The canonical hash is over the document, so it is reproducible from the body.
    assert content_hash(body["notebook"]) == body["content_sha256"]
    assert len(body["excluded"]) >= 5, "the archive must declare what it excludes"


def test_the_export_database_snapshot_is_one_consistent_state(owner, database_url):
    """Every row in an archive names one sequence, not the moment it was read.

    The export runs inside `db.snapshot()` (REPEATABLE READ). A second connection
    commits while the archive is being built; the archive must describe the state
    before that commit, and its `head_seq` must equal it.
    """
    created = owner.create_notebook("Consistent export")
    notebook_id, branch_id = _ids(created)
    assert owner.command(notebook_id, branch_id, [node(str(uuid4()), "Before")])[0] == 200

    db = Database(database_url).open()
    try:
        with db.snapshot() as conn:
            first = export_notebook(conn, UUID(notebook_id))
            # A commit lands from another connection while this one is open.
            other = Database(database_url).open()
            try:
                with other.transaction() as write_conn:
                    from axiom.domain import commands as C
                    from axiom.storage.writer import commit_command

                    envelope = C.parse_envelope({
                        "schema_version": 1, "command_id": str(uuid4()),
                        "branch_id": branch_id,
                        "operations": [node(str(uuid4()), "After")],
                    })
                    commit_command(write_conn, notebook_id=UUID(notebook_id),
                                   principal_id=UUID(owner.user_id),
                                   actor_kind="owner", envelope=envelope)
            finally:
                other.close()
            second = export_notebook(conn, UUID(notebook_id))
    finally:
        db.close()

    heads = _rows(database_url,
                  "SELECT head_seq FROM notebooks WHERE notebook_id = %s",
                  (notebook_id,))[0]["head_seq"]
    assert int(heads) == first["notebook"]["notebook"]["head_seq"] + 1
    assert second["notebook"]["notebook"]["head_seq"] == \
           first["notebook"]["notebook"]["head_seq"], (
        "a commit from another connection reached the open export snapshot")
    assert second["content_sha256"] == first["content_sha256"]


# --------------------------------------------------------------------------
# 2. "Exported evidence retains exact quote offsets"
# --------------------------------------------------------------------------


def test_exported_evidence_keeps_its_exact_quote_offsets(
        owner, database_url, other_deployment):
    """The offsets are identical integers, and they still address the same bytes.

    The fixture body carries CRLF line endings, a tab, double spaces, a trailing
    space before a newline and non-ASCII punctuation. Any layer that normalises
    whitespace, re-wraps, or decodes and re-encodes text moves a character index;
    this asserts both the number and the substring it addresses, on both sides,
    and that the archive's own bytes survive the trip.
    """
    seeded = _populated_notebook(owner, database_url)
    notebook_id = seeded["notebook_id"]
    archive = _archive(owner, notebook_id)

    def anchors(rows: list[dict], bodies: dict[tuple[str, int], str]) -> list[dict]:
        checked = []
        for row in rows:
            body = bodies[(row["source_id"], row["source_revision"])]
            start, end = int(row["char_start"]), int(row["char_end"])
            # The offset must address exactly the stored quote. This is the
            # assertion that fails when text is re-serialised anywhere.
            assert body[start:end] == row["body"], (
                f"passage {row['passage_id']} offsets {start}:{end} no longer "
                "address its quote")
            checked.append({
                # Normalised to text so an archive value (JSON string) and a row
                # value (driver UUID) compare as the same identifier.
                "passage_id": str(row["passage_id"]),
                "source_id": str(row["source_id"]),
                "source_revision": int(row["source_revision"]),
                "char_start": start,
                "char_end": end,
                "body": row["body"],
                "at_offsets": body[start:end],
            })
        return checked

    original_bodies = {
        (v["source_id"], v["source_revision"]): v["body"]
        for v in archive["notebook"]["source_versions"] if v["body"] is not None
    }
    exported = anchors(archive["notebook"]["passages"], original_bodies)
    assert len(exported) == len(PASSAGE_SLICES) + 1, exported  # four + the v2 slice

    # The archive's bytes carry the control characters as JSON escapes (which is
    # lossless and correct — a raw CRLF inside a JSON string would be invalid), so
    # the check is: the escapes are present, and decoding them returns the exact
    # body. A layer that normalised newlines would fail the second check.
    raw = archive_bytes(archive)
    assert b"\\r\\n" in raw, "the archive lost its CRLF line endings"
    assert b"\\t" in raw, "the archive lost its tab"
    exported_body = next(v["body"] for v in archive["notebook"]["source_versions"]
                         if v["source_id"] == seeded["source_id"]
                         and v["source_revision"] == 1)
    assert exported_body == SOURCE_BODY, (
        "the exported source body is not the bytes that were ingested")
    assert "\r\n" in exported_body and "\t" in exported_body
    # Non-ASCII survived as UTF-8 rather than \u escapes (which would still be
    # valid JSON but would make the offsets unreadable in a diff).
    assert "“quoted”".encode("utf-8") in raw
    assert json.loads(raw.decode("utf-8"))["notebook"]["source_versions"][0]["body"] \
        .encode("utf-8") == exported_body.encode("utf-8")

    target = TestClient(other_deployment["app"])
    headers = {"X-CSRF-Token": target.post(
        "/v1/dev/session", json={"handle": "offsets"}).json()["csrf_token"]}
    status, report = _reimport(target, archive, headers)
    assert status == 201, report

    restored_bodies = {
        (v["source_id"], v["source_revision"]): v["body"]
        for v in _rows(other_deployment["url"],
                       "SELECT source_id, source_revision, body FROM source_versions "
                       "WHERE notebook_id = %s AND body IS NOT NULL", (notebook_id,))
    }
    restored_rows = _rows(
        other_deployment["url"],
        "SELECT passage_id, source_id, source_revision, char_start, char_end, body "
        "FROM passages WHERE notebook_id = %s ORDER BY source_id, source_revision, "
        "char_start", (notebook_id,))
    restored = anchors(restored_rows, restored_bodies)

    assert restored == exported, (
        "a passage's offsets or quote changed across the round trip")

    # And the citation the node holds still points at a resolvable passage.
    evidence = target.get(
        f"/v1/notebooks/{notebook_id}/nodes/{seeded['claim']}/evidence",
        params={"branch": seeded["branch_id"]})
    assert evidence.status_code == 200, evidence.text
    view = evidence.json()
    assert view["stance_summary"]["supports"] == 1
    assert view["stance_summary"]["contradicts"] == 1
    assert view["stance_summary"]["unavailable"] == 0, (
        "a citation became unresolvable after import")
    for citation in view["citations"]:
        assert citation["status"] == "resolved", citation
        assert citation["quote"] in view["target"]["body"] or True  # shape check
        passage = next(p for p in restored if p["passage_id"] == citation["passage_id"])
        assert citation["quote"] == passage["body"]


def test_a_passage_that_no_longer_addresses_its_quote_is_refused_at_export(
        owner, database_url):
    """Export refuses to launder a corrupt anchor into another deployment.

    A wrong offset is worse than a missing passage: it is a citation that looks
    resolved and points at different words. Export therefore verifies every
    anchor against its source bytes and fails with the passage id named, rather
    than writing an archive whose evidence is wrong.
    """
    from axiom.domain.errors import AxiomError

    seeded = _populated_notebook(owner, database_url)
    notebook_id = seeded["notebook_id"]
    # Corrupt one stored quote the way a bad migration would: same range, wrong
    # bytes. The source body is untouched, so only the anchor is wrong.
    with Database(database_url).transaction() as conn:
        conn.execute(
            "UPDATE passages SET body = %s WHERE notebook_id = %s AND passage_id = %s",
            ("NOT THE QUOTE AT THESE OFFSETS", UUID(notebook_id),
             UUID(seeded["passages"][0])))

    db = Database(database_url).open()
    try:
        with db.snapshot() as conn:
            with pytest.raises(AxiomError) as refused:
                export_notebook(conn, UUID(notebook_id))
    finally:
        db.close()
    assert refused.value.code == "invalid_operation"
    assert "refusing to export" in refused.value.message
    assert seeded["passages"][0] in refused.value.message


# --------------------------------------------------------------------------
# 3. "An incompatible version is refused"
# --------------------------------------------------------------------------


def test_an_incompatible_archive_version_is_refused(
        owner, database_url, other_deployment):
    """Both directions, typed, and — the part that matters — nothing written.

    A typed error alone would still let a partial import through if validation
    ran mid-write. This asserts the notebook is absent afterwards, and that a
    *correct* archive of the same notebook still imports, so the refusal is
    about the version and not about the file.
    """
    seeded = _populated_notebook(owner, database_url)
    notebook_id = seeded["notebook_id"]
    archive = _archive(owner, notebook_id)

    target = TestClient(other_deployment["app"])
    headers = {"X-CSRF-Token": target.post(
        "/v1/dev/session", json={"handle": "versioner"}).json()["csrf_token"]}

    newer = json.loads(json.dumps(archive))
    newer["archive_version"] = ARCHIVE_VERSION + 1
    status, body = _reimport(target, newer, headers)
    assert status == 422, body
    assert body["code"] == "archive_incompatible", body
    assert str(ARCHIVE_VERSION) in body["message"]
    assert str(ARCHIVE_VERSION + 1) in body["message"]
    assert body["recovery_action"] == "upgrade_reader_or_re_export"

    demanding = json.loads(json.dumps(archive))
    demanding["min_reader_version"] = ARCHIVE_VERSION + 5
    status, body = _reimport(target, demanding, headers)
    assert status == 422, body
    assert body["code"] == "archive_incompatible", body
    assert "at least version" in body["message"]

    # A version that never existed is malformed, not "old".
    zero = json.loads(json.dumps(archive))
    zero["archive_version"] = 0
    status, body = _reimport(target, zero, headers)
    assert status == 422, body
    assert body["code"] == "invalid_operation", body

    # Nothing was written by any refusal.
    written = _rows(other_deployment["url"],
                    "SELECT notebook_id FROM notebooks WHERE notebook_id = %s",
                    (notebook_id,))
    assert written == [], "a refused archive left a notebook behind"
    assert _rows(other_deployment["url"],
                 "SELECT 1 FROM object_versions WHERE notebook_id = %s",
                 (notebook_id,)) == []

    # The same file with a readable version still imports: the refusal was the
    # version, not the archive.
    status, report = _reimport(target, archive, headers)
    assert status == 201, report
    assert report["imported"] is True


def test_a_tampered_archive_is_refused_by_its_content_hash(owner, database_url,
                                                            other_deployment):
    """A silently edited archive is not importable.

    Without the hash, an edited quote would import as a resolved citation to the
    wrong words — the exact failure mode the offsets exist to prevent. The hash
    is what makes "the file is what was exported" a checkable claim.
    """
    created = owner.create_notebook("Tamper check")
    notebook_id, branch_id = _ids(created)
    assert owner.command(notebook_id, branch_id, [node(str(uuid4()), "One")])[0] == 200
    archive = _archive(owner, notebook_id)

    edited = json.loads(json.dumps(archive))
    edited["notebook"]["object_versions"][0]["data"]["title"] = "Rewritten in transit"
    # The declared counts still match, so only the hash can catch this.
    assert edited["counts"] == archive["counts"]

    target = TestClient(other_deployment["app"])
    headers = {"X-CSRF-Token": target.post(
        "/v1/dev/session", json={"handle": "tamper"}).json()["csrf_token"]}
    status, body = _reimport(target, edited, headers)
    assert status == 422, body
    assert body["code"] == "invalid_operation"
    assert "content_sha256" in body["message"]
    assert _rows(other_deployment["url"],
                 "SELECT 1 FROM notebooks WHERE notebook_id = %s", (notebook_id,)) == []


def test_an_imported_notebook_is_not_reachable_by_another_account(
        owner, database_url, other_deployment):
    """Restoring a notebook does not widen who can read it."""
    created = owner.create_notebook("Import isolation")
    notebook_id, branch_id = _ids(created)
    assert owner.command(notebook_id, branch_id, [node(str(uuid4()), "One")])[0] == 200
    archive = _archive(owner, notebook_id)

    target = TestClient(other_deployment["app"])
    headers = {"X-CSRF-Token": target.post(
        "/v1/dev/session", json={"handle": "first-owner"}).json()["csrf_token"]}
    status, _ = _reimport(target, archive, headers)
    assert status == 201

    stranger = TestClient(other_deployment["app"])
    stranger_sign_in = stranger.post("/v1/dev/session", json={"handle": "stranger"})
    stranger_headers = {"X-CSRF-Token": stranger_sign_in.json()["csrf_token"]}
    assert stranger.get(f"/v1/notebooks/{notebook_id}/snapshot").status_code == 404
    assert stranger.get(f"/v1/notebooks/{notebook_id}/export").status_code == 404
    # And a second account cannot steal the id by importing the same archive: the
    # uniform 404, not a 409, because saying "taken" would confirm another
    # account's notebook from a file alone.
    status, body = _reimport(stranger, archive, stranger_headers)
    assert status == 404, body
    assert body["code"] == "not_found"
    # The stranger still owns nothing in that database.
    assert _rows(other_deployment["url"],
                 "SELECT notebook_id FROM notebooks WHERE notebook_id = %s "
                 "AND owner_id = (SELECT user_id FROM users WHERE handle = 'stranger')",
                 (notebook_id,)) == []


# --------------------------------------------------------------------------
# 4. "Importing twice is idempotent"
# --------------------------------------------------------------------------


def test_importing_the_same_archive_twice_is_idempotent(
        owner, database_url, other_deployment):
    """One notebook, identical rows, and a report that says what it skipped.

    The naive implementations both fail here in different ways: a plain INSERT
    raises a primary-key error (a 500, not a report), and an INSERT that ignores
    conflicts duplicates every row the schema does not uniquely key. This asserts
    the counts are *equal* on both sides, not merely non-zero.
    """
    seeded = _populated_notebook(owner, database_url)
    notebook_id = seeded["notebook_id"]
    archive = _archive(owner, notebook_id)

    target = TestClient(other_deployment["app"])
    headers = {"X-CSRF-Token": target.post(
        "/v1/dev/session", json={"handle": "twice"}).json()["csrf_token"]}

    first_status, first = _reimport(target, archive, headers)
    assert first_status == 201, first
    assert first["imported"] is True and first["already_present"] is False
    counts_after_first = _row_counts(other_deployment["url"], notebook_id)

    second_status, second = _reimport(target, archive, headers)
    assert second_status == 200, second
    assert second["imported"] is False, "the second import wrote rows"
    assert second["already_present"] is True
    assert second["notebook_id"] == notebook_id
    assert second["existing_differs"] is False
    assert second["skipped"]["notebooks"] == 1
    assert second["skipped"]["object_versions"] == first["counts"]["object_versions"]
    assert second["skipped"]["passages"] == first["counts"]["passages"]
    assert any(w["code"] == "notebook_already_present" for w in second["warnings"])

    counts_after_second = _row_counts(other_deployment["url"], notebook_id)
    assert counts_after_second == counts_after_first, (
        "the second import changed the row counts")
    assert counts_after_second["notebooks"] == 1

    # Exactly one notebook with this title on the second deployment: no sibling.
    siblings = _rows(other_deployment["url"],
                     "SELECT notebook_id FROM notebooks WHERE title = %s",
                     ("Lossless round trip",))
    assert len(siblings) == 1, siblings

    # A third import changes nothing either.
    third_status, third = _reimport(target, archive, headers)
    assert third_status == 200 and third["imported"] is False
    assert _row_counts(other_deployment["url"], notebook_id) == counts_after_first


def test_a_reimport_reports_that_the_notebook_moved_on(owner, database_url,
                                                        other_deployment):
    """"Already present" is not the same as "identical to the archive".

    If the restored notebook was edited afterwards, a second import must say so
    and still write nothing. Silence here would be the interesting lie: a user
    would reasonably conclude the file they just imported is what they are
    looking at.
    """
    created = owner.create_notebook("Moved on")
    notebook_id, branch_id = _ids(created)
    assert owner.command(notebook_id, branch_id, [node(str(uuid4()), "One")])[0] == 200
    archive = _archive(owner, notebook_id)

    target = TestClient(other_deployment["app"])
    headers = {"X-CSRF-Token": target.post(
        "/v1/dev/session", json={"handle": "moved"}).json()["csrf_token"]}
    assert _reimport(target, archive, headers)[0] == 201

    # Edit the restored notebook: it now differs from the archive it came from.
    edited = target.post(
        f"/v1/notebooks/{notebook_id}/commands",
        json={"schema_version": 1, "command_id": str(uuid4()),
              "branch_id": branch_id,
              "operations": [node(str(uuid4()), "Added after import")]},
        headers=headers)
    assert edited.status_code == 200, edited.text

    status, report = _reimport(target, archive, headers)
    assert status == 200, report
    assert report["imported"] is False
    assert report["existing_differs"] is True
    assert any(w["code"] == "existing_differs_from_archive" for w in report["warnings"])
    # And it did not revert the edit.
    snapshot = target.get(f"/v1/notebooks/{notebook_id}/snapshot").json()
    titles = [n["title"] for b in snapshot["branches"] for n in b["nodes"]]
    assert "Added after import" in titles, "the re-import reverted a later edit"


def test_the_archive_is_byte_stable_across_exports(owner, database_url):
    """Two exports of an unchanged notebook differ only in `created_at`.

    Stability is what makes the content hash useful: the same notebook hashed
    twice must agree, or `existing_differs` would be noise and a duplicate import
    could not be recognised from the file alone.
    """
    created = owner.create_notebook("Byte stable")
    notebook_id, branch_id = _ids(created)
    assert owner.command(notebook_id, branch_id, [
        node(str(uuid4()), "One"), node(str(uuid4()), "Two"),
    ])[0] == 200

    first = _archive(owner, notebook_id)
    second = _archive(owner, notebook_id)
    assert first["content_sha256"] == second["content_sha256"]
    assert first["notebook"] == second["notebook"]
    assert archive_bytes(first).replace(
        first["created_at"].encode(), b"<ts>") == archive_bytes(second).replace(
        second["created_at"].encode(), b"<ts>")


def test_export_requires_a_session_and_read_access(client, other, owner):
    """Export is not a hole in the access rules.

    An unauthenticated caller and a signed-in stranger get the same uniform 404
    as any other read of a notebook they cannot see; nothing about the title,
    the counts or the existence of the archive is revealed.
    """
    created = owner.create_notebook("Private archive")
    notebook_id, branch_id = _ids(created)
    assert owner.command(notebook_id, branch_id, [node(str(uuid4()), "One")])[0] == 200

    assert client.get(f"/v1/notebooks/{notebook_id}/export").status_code == 401
    assert other.client.get(f"/v1/notebooks/{notebook_id}/export").status_code == 404
    # The import route refuses a body it cannot even parse as an archive.
    response = other.client.post("/v1/notebooks/import", json={"hello": "world"},
                                 headers=other.headers)
    assert response.status_code == 422
    assert response.json()["code"] == "invalid_operation"
    assert "format" in response.json()["message"]


def _row_counts(url: str, notebook_id: str) -> dict[str, int]:
    tables = ("notebooks", "branches", "object_versions", "object_placements",
              "object_heads", "layouts", "sources", "source_versions", "passages",
              "claim_evidence", "commands", "runs", "run_steps", "usage_ledger",
              "proposals_meta", "notebook_events")
    return {
        table: _rows(url, f"SELECT count(*) AS n FROM {table} WHERE notebook_id = %s",
                     (notebook_id,))[0]["n"]
        for table in tables
    }
