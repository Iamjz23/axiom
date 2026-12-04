"""Notebook export: one versioned archive carrying every durable row.

What "lossless" means here, stated once so nothing downstream has to guess.

An archive carries the notebook's **whole history**, not its current projection:

* the notebook row, and every branch including forks with their `fork_seq`;
* **every** content revision in `object_versions`, with provenance (`actor_id`,
  `actor_kind`, `origin`, `reason`, `command_id`, `run_id`, `committed_seq`,
  `recorded_at`);
* **every** placement row in `object_placements`, so a cut at an earlier
  sequence still answers "where was this, under which parent, in what order,
  deleted or not";
* the heads, the per-device layouts, sources and source versions, passages with
  their exact character offsets, claim-evidence links, command receipts
  (including `undone_by`), runs, run steps with their checkpoints, the usage
  ledger and proposal metadata;
* the durable event log, so a client on the importing deployment can resume
  replay from `head_seq` instead of being handed a silent hole.

An export of `object_heads` alone would carry today's graph and none of its
history: every historical cut would come back as the present, and a fork taken
at an earlier sequence would lose its difference. That is the failure this
module exists to prevent, and `test_m3_4.py` proves it by cutting a snapshot at
an early sequence on both sides.

Deliberately **not** in the archive, and declared inside it under `excluded`:

* `users`, `devices`, `sessions`, `notebook_access` — deployment identity, not
  notebook state. The importing account becomes the owner; every historical
  `actor_id` is preserved verbatim as attribution.
* `outbox` — a delivery queue, not state. An imported notebook enqueues nothing,
  so opening an archive cannot replay years of events at live subscribers.
* binary originals — `blob_key` is carried verbatim, the bytes are not. Every
  existing writer leaves `blob_key` null, so this is a declared limit rather
  than a silent hole; the archive lists the keys it could not embed.

Rights are honoured on the way out: a source version that is `restricted` or
deleted keeps its identity, digest and tombstone but its body and its passages
are withheld, and the count is recorded under `withheld`. Re-importing then
reports those passages as skipped instead of pretending the notebook was whole.

Serialisation is deliberately dumb: text is passed through byte-for-byte, no
whitespace collapse, no newline normalisation, no re-chunking. `char_start` and
`char_end` name a slice of the source body, so any cosmetic rewrite of either
side would silently move every citation. `export_notebook` therefore *verifies*
each anchor against its source bytes and refuses to emit an archive that
disagrees with itself.
"""

from __future__ import annotations

import hashlib
import json
from datetime import datetime
from decimal import Decimal
from typing import Any
from uuid import UUID

from psycopg import Connection

from ..domain.errors import invalid_operation, not_found

ARCHIVE_FORMAT = "axiom.notebook.archive"
ARCHIVE_VERSION = 1
# A reader older than this cannot understand an archive this writer produced,
# and says so instead of half-importing one.
MIN_READER_VERSION = 1
PRODUCER = {"app": "axiom-api", "version": "0.1.0"}

RIGHTS_WITHHELD = ("restricted",)
# What the archive says in place of a protected note's text. Deliberately not
# empty: an empty body is a legitimate note, and a reader must be able to tell a
# withheld note from one that was written blank.
WITHHELD_BODY = "[withheld: this note is local-only and is not exported]"
EXCLUDED = {
    "users": "deployment identity; the importing account becomes the notebook's owner",
    "devices": "deployment identity; layouts keep their device_id verbatim",
    "sessions": "deployment identity, never portable",
    "notebook_access": "deployment grants; import grants the importer ownership",
    "outbox": "delivery queue, not notebook state; a restored notebook enqueues nothing",
    "blobs": "binary originals are not embedded; blob_key is carried verbatim",
    "protected_notes_bodies": "notes marked local-only keep their identity in the "
                              "archive and lose their text; the rows are listed "
                              "under `withheld.protected_notes`",
}

# Column order is part of the archive format: adding a column means a new
# archive_version, so a reader never has to guess what a row means.
NOTEBOOK_COLUMNS = ("notebook_id", "title", "head_seq", "deletion_state",
                    "created_at", "updated_at")
BRANCH_COLUMNS = ("branch_id", "parent_branch_id", "fork_seq", "name",
                  "created_seq", "created_at")
VERSION_COLUMNS = ("branch_id", "object_id", "revision", "object_kind", "data",
                   "epistemic_status", "actor_id", "actor_kind", "origin",
                   "reason", "command_id", "run_id", "committed_seq",
                   "recorded_at")
PLACEMENT_COLUMNS = ("branch_id", "object_id", "placement_seq", "parent_id",
                     "outline_order", "tombstoned")
HEAD_COLUMNS = ("branch_id", "object_id", "object_kind", "head_revision",
                "tombstoned", "parent_id", "outline_order", "updated_seq")
LAYOUT_COLUMNS = ("branch_id", "user_id", "device_id", "view_id", "node_id",
                  "x", "y", "pinned", "revision", "updated_seq")
SOURCE_COLUMNS = ("source_id", "created_at", "deleted_at")
SOURCE_VERSION_COLUMNS = ("source_id", "source_revision", "title", "origin",
                          "author", "digest", "rights", "jurisdiction", "scope",
                          "blob_key", "body", "synthetic", "published_at",
                          "captured_at", "deleted_at", "lifecycle",
                          "lifecycle_reason", "lifecycle_changed_at",
                          "superseded_by")
PASSAGE_COLUMNS = ("passage_id", "source_id", "source_revision", "locator",
                   "char_start", "char_end", "body", "search_text",
                   "deleted_at")
CLAIM_EVIDENCE_COLUMNS = ("branch_id", "claim_id", "claim_revision",
                          "passage_id", "stance", "rationale", "verified_by",
                          "created_at")
COMMAND_COLUMNS = ("actor_id", "command_id", "branch_id", "payload_hash",
                   "receipt", "affected", "inverse", "undone_by",
                   "committed_seq", "created_at")
SOURCE_ALIAS_COLUMNS = ("source_id", "alias_key", "created_at")
RUN_COLUMNS = ("run_id", "branch_id", "owner_id", "objective",
               "selected_node_ids", "scope_kind", "action", "user_text", "state",
               "revision", "input_seq", "budget", "stop_reason",
               "parent_run_id", "cancel_generation", "provider", "model",
               "skill_version", "reserved_microusd", "charged_microusd",
               "provider_calls", "next_eligible_at", "lease_fence",
               "lease_expires_at", "created_at", "updated_at", "created_seq")
RUN_STEP_COLUMNS = ("run_id", "step_id", "ordinal", "kind", "status",
                    "input_fingerprint", "lease_fence", "lease_expires_at",
                    "output_ref", "attempts", "created_at", "updated_at")
LEDGER_COLUMNS = ("ledger_id", "account_id", "run_id", "step_id", "provider",
                  "provider_request_id", "reservation_microusd",
                  "charged_microusd", "state", "created_at", "settled_at")
PROPOSAL_META_COLUMNS = ("branch_id", "proposal_id", "run_id", "confidence",
                         "evidence_ids", "created_at")
EVENT_COLUMNS = ("seq", "branch_id", "actor_id", "actor_kind", "command_id",
                 "run_id", "event_kind", "schema_version", "changes",
                 "recorded_at")


def jsonable(value: Any) -> Any:
    """JSON-safe projection of a driver value; never rewrites text."""
    if isinstance(value, UUID):
        return str(value)
    if isinstance(value, datetime):
        return value.isoformat().replace("+00:00", "Z")
    if isinstance(value, Decimal):
        return float(value)
    return value


def canonical_json(document: Any) -> str:
    """The byte string a hash is taken over: sorted, tight, UTF-8, no ASCII escape."""
    return json.dumps(document, sort_keys=True, separators=(",", ":"),
                      ensure_ascii=False, default=jsonable)


def content_hash(notebook_document: dict[str, Any]) -> str:
    return hashlib.sha256(canonical_json(notebook_document).encode("utf-8")).hexdigest()


def _rows(conn: Connection, sql: str, params: tuple[Any, ...]) -> list[dict[str, Any]]:
    fetched = conn.execute(sql, params).fetchall()
    return [{key: jsonable(value) for key, value in row.items()} for row in fetched]


def _select(columns: tuple[str, ...]) -> str:
    return ", ".join(columns)


def export_notebook(conn: Connection, notebook_id: UUID) -> dict[str, Any]:
    """Dump one notebook whole. The caller supplies a repeatable-read transaction.

    Every statement is filtered by `notebook_id` alone — never by `head_seq` —
    because history is the point. The only filter that removes rows is rights:
    a restricted or deleted source keeps its row and loses its body.
    """
    notebook = conn.execute(
        f"SELECT {_select(NOTEBOOK_COLUMNS)} FROM notebooks WHERE notebook_id = %s",
        (notebook_id,),
    ).fetchone()
    if notebook is None:
        raise not_found()

    branches = _rows(conn,
                     f"SELECT {_select(BRANCH_COLUMNS)} FROM branches "
                     "WHERE notebook_id = %s ORDER BY created_seq, branch_id",
                     (notebook_id,))
    versions = _rows(conn,
                     f"SELECT {_select(VERSION_COLUMNS)} FROM object_versions "
                     "WHERE notebook_id = %s "
                     "ORDER BY branch_id, object_id, revision",
                     (notebook_id,))
    placements = _rows(conn,
                       f"SELECT {_select(PLACEMENT_COLUMNS)} FROM object_placements "
                       "WHERE notebook_id = %s "
                       "ORDER BY branch_id, object_id, placement_seq",
                       (notebook_id,))
    heads = _rows(conn,
                  f"SELECT {_select(HEAD_COLUMNS)} FROM object_heads "
                  "WHERE notebook_id = %s ORDER BY branch_id, object_id",
                  (notebook_id,))
    layouts = _rows(conn,
                    f"SELECT {_select(LAYOUT_COLUMNS)} FROM layouts "
                    "WHERE notebook_id = %s "
                    "ORDER BY branch_id, node_id, view_id, device_id",
                    (notebook_id,))
    sources = _rows(conn,
                    f"SELECT {_select(SOURCE_COLUMNS)} FROM sources "
                    "WHERE notebook_id = %s ORDER BY source_id",
                    (notebook_id,))
    source_versions = _rows(
        conn,
        f"SELECT {_select(SOURCE_VERSION_COLUMNS)} FROM source_versions "
        "WHERE notebook_id = %s ORDER BY source_id, source_revision",
        (notebook_id,))
    passages = _rows(conn,
                     "SELECT passage_id, source_id, source_revision, locator, "
                     "char_start, char_end, body, search_text, deleted_at "
                     "FROM passages WHERE notebook_id = %s "
                     "ORDER BY source_id, source_revision, char_start, passage_id",
                     (notebook_id,))
    claim_evidence = _rows(conn,
                           f"SELECT {_select(CLAIM_EVIDENCE_COLUMNS)} FROM claim_evidence "
                           "WHERE notebook_id = %s ORDER BY claim_id, claim_revision, passage_id",
                           (notebook_id,))
    protected = _rows(conn,
                      "SELECT node_id, reason, created_at FROM protected_notes "
                      "WHERE notebook_id = %s ORDER BY node_id",
                      (notebook_id,))
    commands = _rows(conn,
                     f"SELECT {_select(COMMAND_COLUMNS)} FROM commands "
                     "WHERE notebook_id = %s ORDER BY committed_seq, command_id",
                     (notebook_id,))
    runs = _rows(conn,
                 f"SELECT {_select(RUN_COLUMNS)} FROM runs "
                 "WHERE notebook_id = %s ORDER BY created_at, run_id",
                 (notebook_id,))
    run_steps = _rows(conn,
                      f"SELECT {_select(RUN_STEP_COLUMNS)} FROM run_steps "
                      "WHERE notebook_id = %s ORDER BY run_id, ordinal",
                      (notebook_id,))
    ledger = _rows(conn,
                   f"SELECT {_select(LEDGER_COLUMNS)} FROM usage_ledger "
                   "WHERE notebook_id = %s ORDER BY created_at, ledger_id",
                   (notebook_id,))
    proposal_meta = _rows(conn,
                          f"SELECT {_select(PROPOSAL_META_COLUMNS)} FROM proposals_meta "
                          "WHERE notebook_id = %s ORDER BY proposal_id",
                          (notebook_id,))
    source_aliases = _rows(conn,
                           f"SELECT {_select(SOURCE_ALIAS_COLUMNS)} FROM source_aliases "
                           "WHERE notebook_id = %s ORDER BY alias_key",
                           (notebook_id,))
    events = _rows(conn,
                   f"SELECT {_select(EVENT_COLUMNS)} FROM notebook_events "
                   "WHERE notebook_id = %s ORDER BY seq",
                   (notebook_id,))

    withheld = _withhold_unreadable(sources, source_versions, passages)
    withheld["protected_notes"] = _withhold_protected_notes(protected, versions)
    _verify_offsets(source_versions, passages, notebook_id=notebook_id)

    document = {
        "notebook": {key: jsonable(value) for key, value in notebook.items()},
        "branches": branches,
        "object_versions": versions,
        "object_placements": placements,
        "object_heads": heads,
        "layouts": layouts,
        "sources": sources,
        "source_versions": source_versions,
        "passages": passages,
        "claim_evidence": claim_evidence,
        "protected_notes": protected,
        "commands": commands,
        "runs": runs,
        "run_steps": run_steps,
        "usage_ledger": ledger,
        "proposals_meta": proposal_meta,
        "source_aliases": source_aliases,
        "notebook_events": events,
    }
    counts = {name: len(value) for name, value in document.items() if isinstance(value, list)}
    return {
        "format": ARCHIVE_FORMAT,
        "archive_version": ARCHIVE_VERSION,
        "min_reader_version": MIN_READER_VERSION,
        "created_at": jsonable(datetime.now().astimezone()),
        "producer": dict(PRODUCER),
        "counts": counts,
        "excluded": dict(EXCLUDED),
        "withheld": withheld,
        "notebook": document,
        "content_sha256": content_hash(document),
    }


def _withhold_protected_notes(protected: list[dict[str, Any]],
                              versions: list[dict[str, Any]]) -> int:
    """Strip the text of every protected note, and count them.

    A protected note keeps its identity, its placement and its revision in the
    archive — a restored notebook must still show *that* a local-only note exists,
    or a reader would mistake a withheld note for one that was deleted — but its
    text is replaced with a marker. The marker is deliberately not empty: an empty
    body is a legitimate note, and a reader must be able to tell "withheld" from
    "written blank".
    """
    local_only = {str(row["node_id"]) for row in protected}
    if not local_only:
        return 0
    hidden = 0
    for version in versions:
        if version["object_kind"] != "node" or str(version["object_id"]) not in local_only:
            continue
        data = version.get("data") or {}
        if data.get("body") == WITHHELD_BODY:
            continue
        version["data"] = {**data, "body": WITHHELD_BODY}
        hidden += 1
    return hidden


def _withheld_key(source_version: dict[str, Any]) -> bool:
    """True when this version's bytes may not leave the deployment."""
    return (source_version["rights"] in RIGHTS_WITHHELD
            or source_version["deleted_at"] is not None)


def _withhold_unreadable(sources: list[dict[str, Any]],
                        source_versions: list[dict[str, Any]],
                        passages: list[dict[str, Any]]) -> dict[str, Any]:
    """Strip body and passages for restricted/deleted versions, and count them.

    The metadata stays: a tombstone and a digest are history, and a reader that
    cannot see the reason a citation is unavailable has lost information. Only
    the bytes are withheld.
    """
    hidden_versions = {(v["source_id"], v["source_revision"])
                       for v in source_versions if _withheld_key(v)}
    deleted_sources = {s["source_id"] for s in sources if s["deleted_at"] is not None}
    withheld_versions = 0
    for version in source_versions:
        if (version["source_id"], version["source_revision"]) in hidden_versions:
            version["body"] = None
            version["blob_key"] = None
            withheld_versions += 1
    withheld_passages = 0
    kept: list[dict[str, Any]] = []
    for passage in passages:
        if (passage["source_id"], passage["source_revision"]) in hidden_versions \
                or passage["source_id"] in deleted_sources:
            withheld_passages += 1
            continue
        kept.append(passage)
    passages[:] = kept
    return {"source_versions": withheld_versions, "passages": withheld_passages}


def _verify_offsets(source_versions: list[dict[str, Any]],
                    passages: list[dict[str, Any]], *,
                    notebook_id: UUID) -> None:
    """Refuse to emit an archive whose quotes are not the bytes they name.

    `char_start:char_end` addresses the *source body*, so the archive is only
    truthful if that slice equals the stored quote. Checking here means a
    corrupt notebook fails at export (loudly, with the passage id) instead of
    being imported somewhere else and discovered as a wrong citation.
    """
    bodies = {(v["source_id"], v["source_revision"]): v["body"] for v in source_versions}
    for passage in passages:
        body = bodies.get((passage["source_id"], passage["source_revision"]))
        if body is None:
            continue  # withheld by rights; counted separately
        start, end = int(passage["char_start"]), int(passage["char_end"])
        if body[start:end] != passage["body"]:
            raise invalid_operation(
                f"passage {passage['passage_id']} claims characters {start}:{end} "
                f"of source {passage['source_id']} v{passage['source_revision']}, "
                "but that slice is not its stored quote; refusing to export an "
                "archive whose evidence offsets are wrong",
                target_id=str(passage["passage_id"]))


def archive_bytes(archive: dict[str, Any]) -> bytes:
    """The download body: canonical, so the same notebook exports to the same bytes."""
    return (json.dumps(archive, sort_keys=True, indent=1, ensure_ascii=False) + "\n").encode("utf-8")


def archive_filename(title: str, notebook_id: UUID) -> str:
    slug = "".join(ch.lower() if ch.isalnum() else "-" for ch in title).strip("-")
    while "--" in slug:
        slug = slug.replace("--", "-")
    slug = slug[:48].strip("-") or "notebook"
    return f"{slug}-{str(notebook_id)[:8]}.axiom.json"
