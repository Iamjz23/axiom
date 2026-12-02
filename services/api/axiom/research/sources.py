"""Versioned sources and exact passage anchors.

Identity rules that the rest of the product depends on:

* A source ID is stable per notebook; re-importing identical bytes preserves the
  version, changed bytes create a new revision.
* A passage points at a character range inside an immutable version, so a quote
  can be re-checked mechanically rather than trusted.
* Only permitted rights reach a citation; a restricted or deleted passage fails
  resolution instead of degrading silently.
"""

from __future__ import annotations

import hashlib
import json
import re
from dataclasses import dataclass
from pathlib import Path
from typing import Any
from uuid import NAMESPACE_URL, UUID, uuid5

from psycopg import Connection

from ..domain.errors import invalid_operation, not_found

ACCOUNTING_PACK = Path(__file__).resolve().parents[4] / "evals" / "cases" / "accounting"
PASSAGE_NAMESPACE = UUID("7c9e6679-7425-40de-944b-e07fc1f90ae7")


def stable_id(kind: str, key: str) -> UUID:
    """Deterministic ids for fixture-backed records (replayable across runs)."""
    return uuid5(NAMESPACE_URL, f"axiom:{kind}:{key}")


def passage_uuid(passage_key: str) -> UUID:
    return uuid5(PASSAGE_NAMESPACE, f"passage:{passage_key}")


def source_uuid(source_key: str) -> UUID:
    return uuid5(PASSAGE_NAMESPACE, f"source:{source_key}")


def digest_of(text: str) -> str:
    return "sha256:" + hashlib.sha256(text.encode("utf-8")).hexdigest()


def normalize_search_text(text: str) -> str:
    """A separate search copy: lowercase, collapsed whitespace, no markup.

    Quote offsets always refer to the unmodified body, never this copy.
    """
    return re.sub(r"\s+", " ", text.replace("|", " ")).strip().lower()


@dataclass(frozen=True)
class IngestedSource:
    source_id: UUID
    revision: int
    digest: str
    passage_ids: list[UUID]
    created: bool


def ingest_text(
    conn: Connection,
    *,
    notebook_id: UUID,
    source_key: str,
    title: str,
    origin: str,
    body: str,
    rights: str = "permitted_original",
    synthetic: bool = False,
    jurisdiction: str | None = None,
    author: str | None = None,
    published_at: str | None = None,
    chunks: list[dict[str, Any]] | None = None,
) -> IngestedSource:
    """Store one source version and its passages; idempotent on content digest."""
    if not body.strip():
        raise invalid_operation("an imported source needs readable text")
    if rights not in {"permitted_synthetic", "permitted_original",
                      "permitted_reference", "restricted"}:
        raise invalid_operation("unknown rights class")
    sid = source_uuid(source_key)
    digest = digest_of(body)
    existing = conn.execute(
        """SELECT source_id, source_revision FROM source_versions
           WHERE notebook_id = %s AND digest = %s""",
        (notebook_id, digest),
    ).fetchone()
    if existing is not None:
        passage_rows = conn.execute(
            "SELECT passage_id FROM passages WHERE notebook_id = %s AND source_id = %s "
            "AND source_revision = %s ORDER BY char_start",
            (notebook_id, existing["source_id"], existing["source_revision"]),
        ).fetchall()
        return IngestedSource(existing["source_id"], existing["source_revision"], digest,
                              [r["passage_id"] for r in passage_rows], created=False)

    conn.execute(
        "INSERT INTO sources (notebook_id, source_id) VALUES (%s, %s) ON CONFLICT DO NOTHING",
        (notebook_id, sid),
    )
    latest = conn.execute(
        "SELECT coalesce(max(source_revision), 0) AS rev FROM source_versions "
        "WHERE notebook_id = %s AND source_id = %s",
        (notebook_id, sid),
    ).fetchone()["rev"]
    revision = int(latest) + 1
    conn.execute(
        """INSERT INTO source_versions
             (notebook_id, source_id, source_revision, title, origin, author, digest,
              rights, jurisdiction, scope, body, synthetic, published_at, captured_at)
           VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, now())""",
        (notebook_id, sid, revision, title, origin, author, digest, rights,
         jurisdiction, json.dumps({"synthetic": synthetic}), body, synthetic,
         published_at),
    )
    passage_ids: list[UUID] = []
    anchors = chunks or section_chunks(body)
    for anchor in anchors:
        pid = passage_uuid(f"{source_key}:{anchor['char_start']}:{anchor['char_end']}")
        conn.execute(
            """INSERT INTO passages
                 (notebook_id, passage_id, source_id, source_revision, locator,
                  char_start, char_end, body, search_text)
               VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s)
               ON CONFLICT (notebook_id, passage_id) DO NOTHING""",
            (notebook_id, pid, sid, revision, json.dumps(anchor["locator"]),
             anchor["char_start"], anchor["char_end"], anchor["quote"],
             normalize_search_text(anchor["quote"])),
        )
        passage_ids.append(pid)
    return IngestedSource(sid, revision, digest, passage_ids, created=True)


def section_chunks(body: str, *, target_tokens: int = 600) -> list[dict[str, Any]]:
    """Line-aware chunks of roughly `target_tokens`, never a citation unit alone."""
    lines = body.splitlines(keepends=True)
    chunks: list[dict[str, Any]] = []
    offset = 0
    block: list[str] = []
    block_start = 0
    approx_tokens = 0
    for line in lines:
        if not block:
            block_start = offset
        block.append(line)
        approx_tokens += max(1, len(line.split()))
        offset += len(line)
        if approx_tokens >= target_tokens:
            text = "".join(block)
            first = body.count("\n", 0, block_start) + 1
            last = first + text.count("\n") - (1 if text.endswith("\n") else 0)
            chunks.append({
                "char_start": block_start,
                "char_end": block_start + len(text.rstrip("\n")),
                "quote": text.rstrip("\n"),
                "locator": {"kind": "line_range", "first": first, "last": max(first, last)},
            })
            block, approx_tokens = [], 0
    if block:
        text = "".join(block)
        first = body.count("\n", 0, block_start) + 1
        last = first + text.count("\n") - (1 if text.endswith("\n") else 0)
        chunks.append({
            "char_start": block_start,
            "char_end": block_start + len(text.rstrip("\n")),
            "quote": text.rstrip("\n"),
            "locator": {"kind": "line_range", "first": first, "last": max(first, last)},
        })
    return chunks


def resolve_passage(conn: Connection, *, notebook_id: UUID, passage_id: UUID,
                    require_rights: bool = True) -> dict[str, Any]:
    """Load a passage with its source version, enforcing current access + rights."""
    row = conn.execute(
        """SELECT p.*, v.title, v.origin, v.rights, v.synthetic, v.jurisdiction,
                  v.digest, v.body AS source_body, v.deleted_at AS source_deleted_at,
                  s.deleted_at AS source_row_deleted_at
           FROM passages p
           JOIN source_versions v
             ON v.notebook_id = p.notebook_id AND v.source_id = p.source_id
            AND v.source_revision = p.source_revision
           JOIN sources s ON s.notebook_id = p.notebook_id AND s.source_id = p.source_id
           WHERE p.notebook_id = %s AND p.passage_id = %s""",
        (notebook_id, passage_id),
    ).fetchone()
    if row is None or row["deleted_at"] is not None:
        raise not_found("passage unavailable")
    if row["source_deleted_at"] is not None or row["source_row_deleted_at"] is not None:
        raise not_found("passage unavailable")
    if require_rights and row["rights"] == "restricted":
        raise not_found("passage unavailable")
    # Mechanical check: the stored quote must still be the bytes it claims.
    if row["source_body"][row["char_start"]:row["char_end"]] != row["body"]:
        raise invalid_operation("passage anchor no longer matches its source version")
    return row


def verify_citation(conn: Connection, *, notebook_id: UUID, source_version_id: str,
                    passage_id: str) -> dict[str, Any]:
    """A citation must name an existing passage in the named source version."""
    try:
        pid = UUID(str(passage_id))
        svid = UUID(str(source_version_id))
    except ValueError as exc:
        raise invalid_operation("citation ids must be UUIDs") from exc
    row = conn.execute(
        """SELECT p.passage_id, p.source_id, p.source_revision, v.rights, p.deleted_at
           FROM passages p JOIN source_versions v
             ON v.notebook_id = p.notebook_id AND v.source_id = p.source_id
            AND v.source_revision = p.source_revision
           WHERE p.notebook_id = %s AND p.passage_id = %s""",
        (notebook_id, pid),
    ).fetchone()
    if row is None or row["deleted_at"] is not None:
        raise invalid_operation("citation references an unavailable passage")
    if row["source_id"] != svid:
        raise invalid_operation("citation pairs a passage with the wrong source version")
    if row["rights"] == "restricted":
        raise invalid_operation("citation references a restricted passage")
    return row


def delete_source(conn: Connection, *, notebook_id: UUID, source_id: UUID) -> int:
    """Remove current access first, then purge dependent passages."""
    conn.execute(
        "UPDATE sources SET deleted_at = now() WHERE notebook_id = %s AND source_id = %s",
        (notebook_id, source_id),
    )
    conn.execute(
        "UPDATE source_versions SET deleted_at = now() "
        "WHERE notebook_id = %s AND source_id = %s", (notebook_id, source_id))
    deleted = conn.execute(
        "UPDATE passages SET deleted_at = now() "
        "WHERE notebook_id = %s AND source_id = %s RETURNING passage_id",
        (notebook_id, source_id),
    ).fetchall()
    return len(deleted)


def load_accounting_pack() -> dict[str, Any]:
    return json.loads((ACCOUNTING_PACK / "source_pack.json").read_text(encoding="utf-8"))


def load_blueprint_fixture() -> dict[str, Any]:
    path = Path(__file__).resolve().parents[4] / "packages" / "contracts" / "fixtures" / \
        "accounting_blueprint.json"
    return json.loads(path.read_text(encoding="utf-8"))
