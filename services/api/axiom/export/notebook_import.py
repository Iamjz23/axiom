"""Notebook import: validate a versioned archive and restore it whole.

Three promises, each enforced here rather than trusted:

* **The version is checked before anything is read.** An archive this build
  cannot understand is refused with `archive_incompatible` (422) naming both
  versions, never half-applied. The check is a version *window*: an archive
  declares the writer's `archive_version` and the oldest reader it accepts, so
  both "this is newer than me" and "I am older than it needs" fail once, early,
  with the same typed error. Nothing is written before that point, and the whole
  restore is one transaction, so a failure anywhere leaves the database exactly
  as it was.
* **Identifiers are restored, not regenerated.** The archive's notebook id,
  branch ids, object ids, command ids, run ids, passage ids and the
  `committed_seq`/head sequence all come back verbatim. Regenerating any of them
  would break every citation, every undo receipt and every fork's `base_seq`.
* **A second import is a no-op that reports its skip.** The notebook id is the
  identity. If it already exists for this account, nothing is written; the
  report carries the row counts that were skipped, the archive's hash, whether
  the existing notebook still matches that hash, and any warnings. Import never
  merges into a live notebook — merging is a different operation with different
  conflict semantics, and pretending an import is one is how edits get lost.

Offsets are re-verified on the way in: a passage must still address the exact
characters of its source version. A checksum-valid but hand-edited archive that
moved a quote would otherwise land as a citation pointing at the wrong words.
"""

from __future__ import annotations

import json
from datetime import datetime, timezone
from typing import Any
from uuid import UUID

from psycopg import Connection

from ..domain.errors import archive_incompatible, invalid_operation, not_found
from .notebook_export import (
    ARCHIVE_FORMAT,
    ARCHIVE_VERSION,
    CLAIM_EVIDENCE_COLUMNS,
    COMMAND_COLUMNS,
    EVENT_COLUMNS,
    HEAD_COLUMNS,
    LAYOUT_COLUMNS,
    LEDGER_COLUMNS,
    MIN_READER_VERSION,
    NOTEBOOK_COLUMNS,
    PASSAGE_COLUMNS,
    PLACEMENT_COLUMNS,
    PROPOSAL_META_COLUMNS,
    RUN_COLUMNS,
    RUN_STEP_COLUMNS,
    SOURCE_ALIAS_COLUMNS,
    SOURCE_COLUMNS,
    SOURCE_VERSION_COLUMNS,
    VERSION_COLUMNS,
    content_hash,
    export_notebook,
)

# Restore order is FK order, not the exporter's readability order: branches,
# then content and placement, then the heads the layouts point at, then evidence,
# receipts, runs and finally the event log.
INSERT_ORDER = (
    "branches", "object_versions", "object_placements", "object_heads", "layouts",
    "sources", "source_versions", "passages", "source_aliases", "claim_evidence",
    "commands", "runs", "run_steps", "usage_ledger", "proposals_meta",
    "notebook_events",
)

# Tables a later export added. An archive written before them is still readable:
# `_tables_in` requires only `INSERT_ORDER`, and these are read with `.get`.
OPTIONAL_TABLES: dict[str, tuple[str, ...]] = {
    "protected_notes": ("node_id", "reason", "created_at"),
}

UUID_COLUMNS = {
    "notebook_id", "branch_id", "parent_branch_id", "object_id", "actor_id",
    "command_id", "run_id", "parent_run_id", "step_id", "ledger_id", "account_id",
    "source_id", "passage_id", "claim_id", "verified_by", "proposal_id", "user_id",
    "device_id", "view_id", "node_id", "undone_by", "owner_id",
}
TIMESTAMP_COLUMNS = {
    "created_at", "updated_at", "recorded_at", "deleted_at", "captured_at",
    "published_at", "settled_at", "next_eligible_at", "lease_expires_at",
    "lifecycle_changed_at",
}
JSON_COLUMNS = {
    "data", "locator", "scope", "changes", "receipt", "affected", "inverse",
    "budget", "selected_node_ids", "output_ref", "evidence_ids",
}

# Columns added by a later migration that an older archive legitimately lacks.
# `archive_version` stays 1: the lifecycle is derivable from what every archive
# already carries (a later revision superseded the earlier one; a tombstone is a
# deletion), so demanding it would reject readable archives for no gain.
OPTIONAL_COLUMNS: dict[str, dict[str, Any]] = {
    "source_versions": {
        "lifecycle": "active",
        "lifecycle_reason": None,
        # The column is NOT NULL; an archive that predates it never recorded a
        # transition, so the honest value is the moment it was restored.
        "lifecycle_changed_at": "__import_time__",
        "superseded_by": None,
    },
}


def _adapt(column: str, value: Any) -> Any:
    if value is None:
        return None
    if column in UUID_COLUMNS:
        return UUID(str(value))
    if column in TIMESTAMP_COLUMNS:
        return _timestamp(value)
    if column in JSON_COLUMNS:
        return json.dumps(value, ensure_ascii=False)
    return value


def _timestamp(value: Any) -> datetime:
    if isinstance(value, datetime):
        return value
    parsed = datetime.fromisoformat(str(value).replace("Z", "+00:00"))
    return parsed if parsed.tzinfo else parsed.replace(tzinfo=timezone.utc)


def _insert(conn: Connection, *, table: str, columns: tuple[str, ...],
            rows: list[dict[str, Any]], notebook_id: UUID) -> int:
    if not rows:
        return 0
    names = ("notebook_id",) + columns
    sql = (f"INSERT INTO {table} ({', '.join(names)}) "
           f"VALUES ({', '.join(['%s'] * len(names))})")
    optional = OPTIONAL_COLUMNS.get(table) or {}
    for row in rows:
        values = [notebook_id]
        for column in columns:
            if column not in row:
                if column in optional:
                    default = optional[column]
                    values.append(
                        datetime.now(timezone.utc)
                        if default == "__import_time__" else default)
                    continue
                raise invalid_operation(
                    f"archive row for {table} is missing column {column!r}")
            values.append(_adapt(column, row[column]))
        conn.execute(sql, tuple(values))
    return len(rows)


def _fill_grounding(conn: Connection, notebook_id: UUID) -> int:
    """Derive the grounding facts an archive that predates them cannot carry.

    An archive written before `007` has no story fingerprint, origin key, mirror
    pointer or observation kind. The bytes it *does* carry prove all but the mirror
    pointer: the fingerprint and the origin key are pure functions of stored text,
    and every claim_evidence row it carries is a source's reported assertion —
    that was the only kind which existed. Filling them here (rather than defaulting
    them in the reader) keeps one definition of each value for new and old data,
    which is the difference between a migration and an inconsistency.
    """
    from ..research.sources import origin_key, story_fingerprint

    rows = conn.execute(
        """SELECT source_id, source_revision, body, origin, story_fingerprint, origin_key
           FROM source_versions WHERE notebook_id = %s""",
        (notebook_id,),
    ).fetchall()
    filled = 0
    for row in rows:
        if row["story_fingerprint"] and row["origin_key"] is not None:
            continue
        conn.execute(
            """UPDATE source_versions
                  SET story_fingerprint = coalesce(story_fingerprint, %s),
                      origin_key = coalesce(origin_key, %s)
                WHERE notebook_id = %s AND source_id = %s AND source_revision = %s""",
            (story_fingerprint(row["body"]) if row["body"] else None,
             origin_key(row["origin"]), notebook_id, row["source_id"],
             row["source_revision"]),
        )
        filled += 1
    return filled


def _derive_lifecycle(conn: Connection, notebook_id: UUID) -> int:
    """Backfill supersession for an archive that predates the lifecycle columns.

    The archive already proves it: if a later revision of the same source is
    present, the earlier one was replaced. Doing this after the rows are written
    keeps the insert order (and the checksum) untouched, and an archive that does
    carry the columns is left exactly as it was.
    """
    rows = conn.execute(
        """UPDATE source_versions v
              SET lifecycle = 'superseded',
                  superseded_by = later.successor,
                  lifecycle_reason = coalesce(
                      v.lifecycle_reason,
                      'a later revision was present in the imported archive'),
                  lifecycle_changed_at = now()
             FROM (
                 SELECT notebook_id, source_id, source_revision,
                        lead(source_revision) OVER (
                            PARTITION BY notebook_id, source_id
                            ORDER BY source_revision) AS successor
                   FROM source_versions
                  WHERE notebook_id = %s
             ) AS later
            WHERE v.notebook_id = later.notebook_id
              AND v.source_id = later.source_id
              AND v.source_revision = later.source_revision
              AND later.successor IS NOT NULL
              AND v.deleted_at IS NULL
              AND v.lifecycle = 'active'
            RETURNING v.source_revision""",
        (notebook_id,),
    ).fetchall()
    return len(rows)


def _tables_in(archive: dict[str, Any]) -> dict[str, list[dict[str, Any]]]:
    notebook = archive.get("notebook")
    if not isinstance(notebook, dict):
        raise invalid_operation("archive has no notebook document")
    missing = [name for name in INSERT_ORDER if not isinstance(notebook.get(name), list)]
    if missing:
        raise invalid_operation(
            "archive is incomplete: " + ", ".join(missing) + " must be arrays")
    return {name: notebook[name] for name in INSERT_ORDER}


def validate_archive(archive: Any) -> dict[str, Any]:
    """Refuse anything this build cannot import, before a row is written."""
    if not isinstance(archive, dict):
        raise invalid_operation("an import body must be one JSON object")
    if archive.get("format") != ARCHIVE_FORMAT:
        raise invalid_operation(
            f"not an AXIOM notebook archive: format is {archive.get('format')!r}, "
            f"expected {ARCHIVE_FORMAT!r}")

    raw_version = archive.get("archive_version")
    if not isinstance(raw_version, int) or isinstance(raw_version, bool):
        raise invalid_operation("archive_version must be an integer")
    raw_reader = archive.get("min_reader_version", MIN_READER_VERSION)
    if not isinstance(raw_reader, int) or isinstance(raw_reader, bool):
        raise invalid_operation("min_reader_version must be an integer")

    # Two independent ways to be incompatible, and both are typed. Version 0 or a
    # negative one is not "old": it never existed.
    if raw_version < 1:
        raise invalid_operation(
            f"archive_version {raw_version} is not a version this product ever wrote")
    if raw_version > ARCHIVE_VERSION:
        raise archive_incompatible(
            f"this archive was produced by archive_version {raw_version}; this "
            f"deployment reads up to {ARCHIVE_VERSION}. Upgrade the reader, or "
            "re-export from a build that writes a version it can read.")
    if raw_reader > ARCHIVE_VERSION:
        raise archive_incompatible(
            f"this archive declares that a reader must be at least version "
            f"{raw_reader}; this deployment is version {ARCHIVE_VERSION}. "
            "Upgrade before importing.")

    notebook = archive.get("notebook")
    if not isinstance(notebook, dict):
        raise invalid_operation("archive has no notebook document")
    meta = notebook.get("notebook")
    if not isinstance(meta, dict):
        raise invalid_operation("archive notebook block is missing")
    for column in ("notebook_id", "title", "head_seq"):
        if column not in meta:
            raise invalid_operation(f"archive notebook block is missing {column!r}")
    try:
        UUID(str(meta["notebook_id"]))
    except ValueError as exc:
        raise invalid_operation("archive notebook_id is not a UUID") from exc
    if int(meta["head_seq"]) < 1:
        raise invalid_operation("archive head_seq must be at least 1")
    if meta.get("deletion_state", "active") != "active":
        raise invalid_operation(
            "this archive holds a deleted notebook; there is nothing to restore")

    tables = _tables_in(archive)
    if not tables["branches"]:
        raise invalid_operation("archive carries no branches")
    if not any(int(branch.get("fork_seq") or 0) == 0
               or branch.get("parent_branch_id") is None
               for branch in tables["branches"]):
        raise invalid_operation("archive carries no root branch")

    declared = archive.get("counts")
    if isinstance(declared, dict):
        for name, rows in tables.items():
            expected = declared.get(name)
            if isinstance(expected, int) and expected != len(rows):
                raise invalid_operation(
                    f"archive declares {expected} {name} rows but carries {len(rows)}; "
                    "the file was truncated or edited")

    recorded = archive.get("content_sha256")
    if not isinstance(recorded, str) or len(recorded) != 64:
        raise invalid_operation("archive has no content_sha256")
    if content_hash(notebook) != recorded:
        raise invalid_operation(
            "archive content_sha256 does not match its contents; the file was "
            "modified after export")
    return tables


def _existing_counts(conn: Connection, notebook_id: UUID) -> dict[str, int]:
    counts: dict[str, int] = {}
    for table in INSERT_ORDER:
        row = conn.execute(
            f"SELECT count(*) AS n FROM {table} WHERE notebook_id = %s",
            (notebook_id,),
        ).fetchone()
        counts[table] = int(row["n"])
    return counts


def _warn_passages(archive: dict[str, Any], tables: dict[str, list[dict[str, Any]]]) -> list[dict[str, str]]:
    """Report citations that name a passage the archive could not carry."""
    warnings: list[dict[str, str]] = []
    passage_ids = {str(p["passage_id"]) for p in tables["passages"]}
    withheld = int((archive.get("withheld") or {}).get("passages") or 0)
    dangling = 0
    for version in tables["object_versions"]:
        citations = (version.get("data") or {}).get("citations") or []
        for citation in citations:
            if str(citation.get("passage_id")) not in passage_ids:
                dangling += 1
    if dangling:
        warnings.append({
            "code": "citations_without_passage",
            "message": (f"{dangling} citation(s) name a passage this archive does "
                        f"not carry ({withheld} passage(s) were withheld for rights "
                        "or deletion at export). They import as unavailable, exactly "
                        "as they were at export."),
        })
    if withheld:
        warnings.append({
            "code": "archive_withheld_material",
            "message": (f"the exporting deployment withheld {withheld} passage(s) and "
                        f"{(archive.get('withheld') or {}).get('source_versions', 0)} "
                        "source version(s) for rights or deletion; their metadata was "
                        "restored, their bytes were never in the archive."),
        })
    return warnings


def _verify_offsets(tables: dict[str, list[dict[str, Any]]]) -> None:
    bodies = {(v["source_id"], v["source_revision"]): v.get("body")
              for v in tables["source_versions"]}
    for passage in tables["passages"]:
        body = bodies.get((passage["source_id"], passage["source_revision"]))
        if body is None:
            continue
        start, end = int(passage["char_start"]), int(passage["char_end"])
        if end <= start:
            raise invalid_operation(
                f"passage {passage['passage_id']} has an empty character range")
        if body[start:end] != passage["body"]:
            raise invalid_operation(
                f"passage {passage['passage_id']} claims characters {start}:{end} of "
                f"source {passage['source_id']} v{passage['source_revision']}, but "
                "that slice is not its quote; the archive's evidence offsets are "
                "wrong and importing it would publish a wrong citation",
                target_id=str(passage["passage_id"]))


def import_archive(conn: Connection, archive: dict[str, Any], *,
                   owner_id: UUID) -> dict[str, Any]:
    """Restore one archive into this deployment. Caller owns the transaction.

    Returns the report the route serves: what was written, what was skipped, and
    every warning that keeps the result from being mistaken for "everything".
    """
    tables = validate_archive(archive)
    notebook_meta = archive["notebook"]["notebook"]
    notebook_id = UUID(str(notebook_meta["notebook_id"]))
    digest = str(archive["content_sha256"])

    existing = conn.execute(
        "SELECT notebook_id, owner_id FROM notebooks WHERE notebook_id = %s",
        (notebook_id,),
    ).fetchone()
    if existing is not None:
        # The uniform rule: an id that is not this account's answers exactly like
        # an unknown id. Saying "taken" would confirm the existence of another
        # account's notebook from a file alone.
        if existing["owner_id"] != owner_id:
            raise not_found("this notebook id is not available for import")
        return _no_op_report(conn, archive, notebook_id=notebook_id, digest=digest)

    _verify_offsets(tables)

    meta = {column: notebook_meta.get(column) for column in NOTEBOOK_COLUMNS}
    meta["notebook_id"] = notebook_id
    meta["owner_id"] = owner_id
    names = ("notebook_id", "owner_id") + NOTEBOOK_COLUMNS[1:]
    conn.execute(
        f"INSERT INTO notebooks ({', '.join(names)}) "
        f"VALUES ({', '.join(['%s'] * len(names))})",
        (notebook_id, owner_id) + tuple(
            _adapt(column, meta[column]) for column in NOTEBOOK_COLUMNS[1:]),
    )
    conn.execute(
        "INSERT INTO notebook_access (notebook_id, user_id, role) "
        "VALUES (%s, %s, 'owner') ON CONFLICT (notebook_id, user_id) DO NOTHING",
        (notebook_id, owner_id),
    )

    # Branches first, with the parent link withheld until every branch exists:
    # a fork's FOREIGN KEY is satisfied by the row, not by the insert order.
    branch_rows = tables["branches"]
    for branch in branch_rows:
        conn.execute(
            """INSERT INTO branches
                 (notebook_id, branch_id, parent_branch_id, fork_seq, name,
                  created_seq, created_at)
               VALUES (%s, %s, NULL, NULL, %s, %s, %s)""",
            (notebook_id, UUID(str(branch["branch_id"])), branch["name"],
             int(branch["created_seq"]), _adapt("created_at", branch.get("created_at"))),
        )
    for branch in branch_rows:
        if branch.get("parent_branch_id"):
            conn.execute(
                "UPDATE branches SET parent_branch_id = %s, fork_seq = %s "
                "WHERE notebook_id = %s AND branch_id = %s",
                (UUID(str(branch["parent_branch_id"])), int(branch["fork_seq"]),
                 notebook_id, UUID(str(branch["branch_id"]))),
            )

    shapes: dict[str, tuple[str, ...]] = {
        "object_versions": VERSION_COLUMNS,
        "object_placements": PLACEMENT_COLUMNS,
        "object_heads": HEAD_COLUMNS,
        "layouts": LAYOUT_COLUMNS,
        "sources": SOURCE_COLUMNS,
        "source_versions": SOURCE_VERSION_COLUMNS,
        "passages": PASSAGE_COLUMNS,
        "source_aliases": SOURCE_ALIAS_COLUMNS,
        "claim_evidence": CLAIM_EVIDENCE_COLUMNS,
        "commands": COMMAND_COLUMNS,
        "runs": RUN_COLUMNS,
        "run_steps": RUN_STEP_COLUMNS,
        "usage_ledger": LEDGER_COLUMNS,
        "proposals_meta": PROPOSAL_META_COLUMNS,
        "notebook_events": EVENT_COLUMNS,
    }

    written: dict[str, int] = {"notebooks": 1, "branches": len(branch_rows)}
    for table in INSERT_ORDER:
        if table == "branches":
            continue
        if table == "runs":
            # `parent_run_id` is a self-reference: insert the rows unparented, then
            # link them, so a continuation whose parent sorts later still lands.
            parented = [r for r in tables["runs"] if r.get("parent_run_id")]
            written["runs"] = _insert(
                conn, table=table,
                columns=tuple(c for c in RUN_COLUMNS if c != "parent_run_id"),
                rows=[{k: v for k, v in r.items() if k != "parent_run_id"}
                      for r in tables["runs"]],
                notebook_id=notebook_id)
            for row in parented:
                conn.execute(
                    "UPDATE runs SET parent_run_id = %s "
                    "WHERE notebook_id = %s AND run_id = %s",
                    (UUID(str(row["parent_run_id"])), notebook_id,
                     UUID(str(row["run_id"]))),
                )
            continue
        written[table] = _insert(conn, table=table, columns=shapes[table],
                                 rows=tables[table], notebook_id=notebook_id)

    # An optional table the archive carries (or one a newer export writes) is
    # restored the same way; a pre-M4.3 archive simply has none of these rows.
    optional = archive["notebook"].get("protected_notes")
    if isinstance(optional, list) and optional:
        written["protected_notes"] = _insert(
            conn, table="protected_notes", columns=OPTIONAL_TABLES["protected_notes"],
            rows=optional, notebook_id=notebook_id)
    written.setdefault("protected_notes", 0)

    _fill_grounding(conn, notebook_id)

    # The head sequence is written last. The row was already inserted with the
    # archived value, so this is a restatement rather than a change — but it keeps
    # the one number every reader trusts as the final write of the transaction,
    # which is the order `commit_command` uses when it advances a head.
    conn.execute(
        "UPDATE notebooks SET head_seq = %s, updated_at = %s WHERE notebook_id = %s",
        (int(notebook_meta["head_seq"]),
         _adapt("updated_at", notebook_meta.get("updated_at")), notebook_id),
    )
    _derive_lifecycle(conn, notebook_id)

    return {
        "schema_version": 1,
        "notebook_id": str(notebook_id),
        "imported": True,
        "already_present": False,
        "archive": _archive_summary(archive),
        "counts": written,
        "skipped": {name: 0 for name in ("notebooks",) + INSERT_ORDER},
        "withheld": dict(archive.get("withheld") or {}),
        "warnings": _warn_passages(archive, tables),
    }


def _archive_summary(archive: dict[str, Any]) -> dict[str, Any]:
    producer = archive.get("producer") or {}
    return {
        "format": archive.get("format"),
        "archive_version": archive.get("archive_version"),
        "created_at": archive.get("created_at"),
        "content_sha256": archive.get("content_sha256"),
        "producer": {"app": producer.get("app"), "version": producer.get("version")},
    }


def _no_op_report(conn: Connection, archive: dict[str, Any], *,
                  notebook_id: UUID, digest: str) -> dict[str, Any]:
    """The second import: nothing written, everything reported.

    `existing_differs` is the interesting field. It compares the archive's hash
    with a hash of the notebook as it stands *now*, computed by the same exporter
    this deployment would use. Equal means "this is the same notebook, untouched";
    different means the notebook has moved on since (or the archive is a sibling
    export of the same ids), which the caller must resolve, never this function.
    """
    current = export_notebook(conn, notebook_id)
    skipped = _existing_counts(conn, notebook_id)
    skipped["notebooks"] = 1
    warnings: list[dict[str, str]] = [{
        "code": "notebook_already_present",
        "message": ("this notebook id already exists on this deployment; nothing "
                    "was written. Import never merges into a live notebook."),
    }]
    differs = current["content_sha256"] != digest
    if differs:
        warnings.append({
            "code": "existing_differs_from_archive",
            "message": ("the notebook already here no longer matches this archive "
                        "(it was edited after the first import, or this is a "
                        "different export of the same ids). Nothing was overwritten."),
        })
    return {
        "schema_version": 1,
        "notebook_id": str(notebook_id),
        "imported": False,
        "already_present": True,
        "archive": _archive_summary(archive),
        "counts": {name: 0 for name in ("notebooks", "branches") + INSERT_ORDER},
        "skipped": skipped,
        "existing_differs": differs,
        "existing_content_sha256": current["content_sha256"],
        "withheld": dict(archive.get("withheld") or {}),
        "warnings": warnings,
    }
