"""Versioned sources and exact passage anchors.

Identity rules that the rest of the product depends on:

* A source ID is stable per notebook; re-importing identical bytes preserves the
  version, changed bytes create a new revision.
* A passage points at a character range inside an immutable version, so a quote
  can be re-checked mechanically rather than trusted.
* A revision's lifecycle says what happened to it, and the three states stay
  distinct: `superseded` (a newer revision exists and still resolves the old
  words), `unavailable` (the capture is intact, the original cannot be reached,
  so it must be re-verified before it is cited again) and deleted (the tombstone,
  which never resolves).
* Only permitted rights reach a citation; a revoked, deleted or unreachable
  passage fails resolution with its own reason instead of degrading silently.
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


def passage_id_for(source_key: str, revision: int, char_start: int,
                   char_end: int) -> UUID:
    """Stable anchor id for one span of one revision.

    Revision 1 keeps the fixture-shaped id (`source_key:start:end`) because the
    seed packet, the citation index and the shipped fixture all name passages that
    way. A later revision must NOT reuse it: the same character span in different
    bytes is a different quote, and reusing the id made `ON CONFLICT DO NOTHING`
    discard every anchor of the new revision, leaving a revision nobody could cite.
    """
    if revision == 1:
        return passage_uuid(f"{source_key}:{char_start}:{char_end}")
    return passage_uuid(f"{source_key}:r{revision}:{char_start}:{char_end}")


def source_uuid(source_key: str) -> UUID:
    return uuid5(PASSAGE_NAMESPACE, f"source:{source_key}")


def digest_of(text: str) -> str:
    return "sha256:" + hashlib.sha256(text.encode("utf-8")).hexdigest()


def story_fingerprint(text: str) -> str:
    """A wire story's own identity, robust to the reflow between mirrors.

    `digest_of` answers "are these the same bytes", which is the wrong question for
    a syndicated story: the second outlet reflows the paragraphs, swaps the byline
    wrapper and drops the photo, so the bytes differ while the story does not. This
    folds whitespace and case and hashes what is left, so two captures of one story
    share it while their digests do not. It is written once at ingest and compared
    as a stored value later; no reader re-derives it, and no reader guesses from
    string similarity at display time.

    The digests being equal is *not* this function's job: identical bytes already
    collapse onto one revision through `UNIQUE (notebook_id, digest)`, and this
    fingerprint deliberately returns the same value for that case too.
    """
    collapsed = re.sub(r"\s+", " ", text).strip().lower()
    return hashlib.sha256(collapsed.encode("utf-8")).hexdigest()


# Duplicated from `importer.is_http_url` rather than imported: the importer imports
# this module, so the arrow only points one way. A test asserts the two agree.
_HTTP_URL_RE = re.compile(r"^https?://[^\s/$.?#][^\s]*$", re.IGNORECASE)


def origin_key(origin: str | None) -> str | None:
    """Host + path of an http(s) origin, lowercased, so its mirrors compare equal.

    Scheme, a `www.` prefix, a tracking query, a fragment and a trailing slash all
    address the same page: `http://www.example.com/a?utm_source=x` and
    `https://example.com/a/` are one address. A non-http origin (a file path, an
    interview label) has no key at all, because there is no address to compare.
    """
    if not origin or not _HTTP_URL_RE.match(str(origin).strip()):
        return None
    without_scheme = re.sub(r"^[A-Za-z][A-Za-z0-9+.-]*://", "", str(origin).strip())
    without_query = re.sub(r"[?#].*$", "", without_scheme)
    without_www = re.sub(r"^www\.", "", without_query, flags=re.IGNORECASE)
    return without_www.rstrip("/").lower() or None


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
    supersede_reason: str | None = None,
    scope_extra: dict[str, Any] | None = None,
    mirror_of: tuple[UUID, int] | None = None,
) -> IngestedSource:
    """Store one source version and its passages; idempotent on content digest.

    Three outcomes, and the caller can tell them apart from the return value:

    * identical bytes that are still readable -> the existing revision, unchanged;
    * identical bytes whose revision was deleted -> refused, because returning it
      would resurrect removed material as if it had never been deleted;
    * different bytes -> the next revision, with the previous one recorded as
      superseded by it (`supersede_reason` explains why in the reader's words).
    """
    if not body.strip():
        raise invalid_operation("an imported source needs readable text")
    if rights not in {"permitted_synthetic", "permitted_original",
                      "permitted_reference", "restricted"}:
        raise invalid_operation("unknown rights class")
    sid = source_uuid(source_key)
    digest = digest_of(body)
    existing = conn.execute(
        """SELECT source_id, source_revision, deleted_at, lifecycle
           FROM source_versions
           WHERE notebook_id = %s AND digest = %s""",
        (notebook_id, digest),
    ).fetchone()
    if existing is not None:
        if existing["deleted_at"] is not None:
            raise invalid_operation(
                "this notebook's copy of that source was deleted; re-importing the "
                "same bytes would resurrect material the owner removed. Restore it "
                "deliberately instead of importing it again."
            )
        passage_rows = conn.execute(
            "SELECT passage_id FROM passages WHERE notebook_id = %s AND source_id = %s "
            "AND source_revision = %s ORDER BY char_start",
            (notebook_id, existing["source_id"], existing["source_revision"]),
        ).fetchall()
        return IngestedSource(existing["source_id"], existing["source_revision"], digest,
                              [r["passage_id"] for r in passage_rows], created=False)

    source_row = conn.execute(
        "SELECT deleted_at FROM sources WHERE notebook_id = %s AND source_id = %s",
        (notebook_id, sid),
    ).fetchone()
    if source_row is not None and source_row["deleted_at"] is not None:
        raise invalid_operation(
            "this source was deleted in this notebook; a deleted source cannot gain "
            "a new revision. Restore it deliberately first."
        )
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
    mirror_source, mirror_revision = (mirror_of if mirror_of else (None, None))
    if mirror_source is not None:
        # A declared mirror names a revision that must already exist: a pointer at
        # a row that is not there would make the origin claim unverifiable while
        # looking perfectly healthy.
        origin_row = conn.execute(
            """SELECT 1 FROM source_versions
               WHERE notebook_id = %s AND source_id = %s AND source_revision = %s""",
            (notebook_id, mirror_source, mirror_revision),
        ).fetchone()
        if origin_row is None:
            raise invalid_operation(
                f"revision {mirror_revision} of source {mirror_source} is not stored, "
                "so it cannot be named as this capture's origin; store the original first")
        if mirror_source == sid:
            raise invalid_operation(
                "a source cannot be a mirror of itself; a later revision of the same "
                "source is a supersede, not a mirror")
    conn.execute(
        """INSERT INTO source_versions
             (notebook_id, source_id, source_revision, title, origin, author, digest,
              rights, jurisdiction, scope, body, synthetic, published_at, captured_at,
              story_fingerprint, origin_key, mirror_of_source_id, mirror_of_revision)
           VALUES (%s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, %s, now(),
                   %s, %s, %s, %s)""",
        (notebook_id, sid, revision, title, origin, author, digest, rights,
         jurisdiction,
         json.dumps({"synthetic": synthetic, **(scope_extra or {})}),
         body, synthetic, published_at,
         story_fingerprint(body), origin_key(origin),
         mirror_source, mirror_revision),
    )
    if revision > 1:
        # The earlier revision is now superseded by a fact we just wrote, not by an
        # inference a reader would have to re-derive from `max(source_revision)`.
        mark_superseded(conn, notebook_id=notebook_id, source_id=sid,
                        revision=revision - 1, superseded_by=revision,
                        reason=supersede_reason or (
                            f"re-imported with changed content; revision {revision} "
                            "replaces it"))
    passage_ids: list[UUID] = []
    anchors = chunks or section_chunks(body)
    for anchor in anchors:
        pid = passage_id_for(source_key, revision, anchor["char_start"],
                             anchor["char_end"])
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
    """Load a passage with its source version, enforcing current access + rights.

    Refusals are typed, not uniform: the caller (and the reader) must be able to
    tell "the owner deleted this" from "rights were revoked".

    An `unavailable` revision still resolves here. The quote lives in our immutable
    capture and is re-checked against its digest, so losing sight of the origin does
    not make the words wrong — but the caller must not present them as currently
    verifiable. `verify_citation` refuses to *create* a new citation to one.
    """
    row = conn.execute(
        """SELECT p.*, v.title, v.origin, v.rights, v.synthetic, v.jurisdiction,
                  v.digest, v.body AS source_body, v.deleted_at AS source_deleted_at,
                  v.lifecycle, v.lifecycle_reason, v.superseded_by, v.status,
                  v.author, v.published_at, v.captured_at, v.scope,
                  v.story_fingerprint, v.origin_key,
                  v.mirror_of_source_id, v.mirror_of_revision,
                  s.deleted_at AS source_row_deleted_at
           FROM passages p
           JOIN source_versions v
             ON v.notebook_id = p.notebook_id AND v.source_id = p.source_id
            AND v.source_revision = p.source_revision
           JOIN sources s ON s.notebook_id = p.notebook_id AND s.source_id = p.source_id
           WHERE p.notebook_id = %s AND p.passage_id = %s""",
        (notebook_id, passage_id),
    ).fetchone()
    reason = _refusal_of(row, require_rights=require_rights, for_citation=False)
    if reason is not None:
        raise not_found(f"passage unavailable ({reason})")
    # Mechanical check: the stored quote must still be the bytes it claims.
    if row["source_body"][row["char_start"]:row["char_end"]] != row["body"]:
        raise invalid_operation("passage anchor no longer matches its source version")
    return row


def _refusal_of(row: Any, *, require_rights: bool, for_citation: bool) -> str | None:
    """One place that decides whether a passage may be used, and why not.

    The broadest cause wins: when a whole source was deleted, its passage rows are
    tombstoned too, and reporting `passage_deleted` for that would point the reader
    at the wrong remedy ("this quote was removed") instead of the source.

    `for_citation` is the one difference between reading and relying: an
    unreachable origin does not stop us showing a capture we still hold, but it
    does stop us attaching that capture to a new claim as if it were re-verified.
    """
    if row is None:
        return "unknown_passage"
    if row["source_deleted_at"] is not None or row["source_row_deleted_at"] is not None:
        return "source_deleted"
    if row["deleted_at"] is not None:
        return "passage_deleted"
    if require_rights and row["rights"] == "restricted":
        return "rights_revoked"
    if for_citation and row["lifecycle"] == "unavailable":
        return "source_unavailable"
    return None


def passage_refusal(conn: Connection, *, notebook_id: UUID,
                    passage_id: UUID | str, for_citation: bool = False) -> str | None:
    """Why this passage cannot be used, as a stable code; None when it can."""
    row = conn.execute(
        """SELECT p.deleted_at, v.rights, v.deleted_at AS source_deleted_at,
                  v.lifecycle, s.deleted_at AS source_row_deleted_at
           FROM passages p
           JOIN source_versions v
             ON v.notebook_id = p.notebook_id AND v.source_id = p.source_id
            AND v.source_revision = p.source_revision
           JOIN sources s ON s.notebook_id = p.notebook_id AND s.source_id = p.source_id
           WHERE p.notebook_id = %s AND p.passage_id::text = %s""",
        (notebook_id, str(passage_id)),
    ).fetchone()
    return _refusal_of(row, require_rights=True, for_citation=for_citation)


def mark_superseded(conn: Connection, *, notebook_id: UUID, source_id: UUID,
                    revision: int, superseded_by: int, reason: str) -> bool:
    """Record that a later revision replaced this one, and why. False if it did not.

    Refuses to name a successor that does not exist: a `superseded_by` pointing at
    a row that is not there would make an old claim's provenance unverifiable while
    looking perfectly healthy.

    An `unavailable` revision keeps that state when it is superseded — the origin
    being unreachable is still true of that capture — and it keeps the reason that
    explains it; `superseded_by` records the replacement separately. Only `active`
    becomes `superseded`, so no state is silently overwritten by a newer capture.
    """
    if superseded_by <= revision:
        raise invalid_operation(
            "a superseded revision must name a later revision as its successor")
    if not str(reason).strip():
        raise invalid_operation("superseding a revision needs a reason")
    successor = conn.execute(
        """SELECT 1 FROM source_versions
           WHERE notebook_id = %s AND source_id = %s AND source_revision = %s""",
        (notebook_id, source_id, superseded_by),
    ).fetchone()
    if successor is None:
        raise invalid_operation(
            f"revision {superseded_by} is not stored, so it cannot be the successor "
            f"of revision {revision}; store the newer revision first")
    row = conn.execute(
        """UPDATE source_versions
              SET lifecycle_reason = CASE WHEN lifecycle = 'active' THEN %s
                                          ELSE lifecycle_reason END,
                  lifecycle = CASE WHEN lifecycle = 'active' THEN 'superseded'
                                   ELSE lifecycle END,
                  superseded_by = %s, lifecycle_changed_at = now()
            WHERE notebook_id = %s AND source_id = %s AND source_revision = %s
              AND deleted_at IS NULL
            RETURNING source_revision""",
        (reason, superseded_by, notebook_id, source_id, revision),
    ).fetchone()
    return row is not None


def mark_unavailable(conn: Connection, *, notebook_id: UUID, source_id: UUID,
                     revision: int, reason: str) -> None:
    """The capture is intact but the original cannot currently be reached."""
    if not str(reason).strip():
        raise invalid_operation("declaring a source unavailable needs a reason")
    row = conn.execute(
        """UPDATE source_versions
              SET lifecycle = 'unavailable', lifecycle_reason = %s,
                  lifecycle_changed_at = now()
            WHERE notebook_id = %s AND source_id = %s AND source_revision = %s
              AND deleted_at IS NULL AND lifecycle <> 'superseded'
            RETURNING source_revision""",
        (reason, notebook_id, source_id, revision),
    ).fetchone()
    if row is None:
        raise not_found("no readable revision of that source to mark unavailable")


def revoke_rights(conn: Connection, *, notebook_id: UUID, source_id: UUID) -> int:
    """Restrict every live revision of a source; returns how many changed.

    Rights are their own fact, not a lifecycle state: the revision is still
    readable in principle, the permission to show it went away. Folding it into
    `lifecycle` would erase "which revision replaced which" every time a licence
    lapsed.
    """
    rows = conn.execute(
        """UPDATE source_versions
              SET rights = 'restricted'
            WHERE notebook_id = %s AND source_id = %s
              AND deleted_at IS NULL AND rights <> 'restricted'
            RETURNING source_revision""",
        (notebook_id, source_id),
    ).fetchall()
    return len(rows)


CITATION_REFUSAL = {
    "unknown_passage": "citation references an unavailable passage",
    "passage_deleted": "citation references an unavailable passage",
    "source_deleted": "citation references an unavailable passage",
    "rights_revoked": "citation references a restricted passage",
    "source_unavailable": (
        "citation references a source that is currently unavailable; re-verify the "
        "original before citing it again"),
}


def verify_citation(conn: Connection, *, notebook_id: UUID, source_version_id: str,
                    passage_id: str) -> dict[str, Any]:
    """A citation must name an existing, readable passage in the named version.

    Admission is stricter than reading: a passage we can still display from a
    capture may not become *new* evidence while its origin is unreachable, and the
    refusal says which condition failed rather than one generic message.
    """
    try:
        pid = UUID(str(passage_id))
        svid = UUID(str(source_version_id))
    except ValueError as exc:
        raise invalid_operation("citation ids must be UUIDs") from exc
    row = conn.execute(
        """SELECT p.passage_id, p.source_id, p.source_revision, p.deleted_at,
                  v.rights, v.lifecycle, v.deleted_at AS source_deleted_at,
                  s.deleted_at AS source_row_deleted_at
           FROM passages p JOIN source_versions v
             ON v.notebook_id = p.notebook_id AND v.source_id = p.source_id
            AND v.source_revision = p.source_revision
           JOIN sources s ON s.notebook_id = p.notebook_id AND s.source_id = p.source_id
           WHERE p.notebook_id = %s AND p.passage_id = %s""",
        (notebook_id, pid),
    ).fetchone()
    reason = _refusal_of(row, require_rights=True, for_citation=True)
    if reason is not None:
        raise invalid_operation(CITATION_REFUSAL[reason])
    if row["source_id"] != svid:
        raise invalid_operation("citation pairs a passage with the wrong source version")
    return row


def delete_source(conn: Connection, *, notebook_id: UUID, source_id: UUID,
                  reason: str | None = None) -> int:
    """Remove current access first, then purge dependent passages."""
    conn.execute(
        """UPDATE sources SET deleted_at = now()
           WHERE notebook_id = %s AND source_id = %s AND deleted_at IS NULL""",
        (notebook_id, source_id),
    )
    conn.execute(
        """UPDATE source_versions SET deleted_at = now(),
                  lifecycle_reason = coalesce(%s, lifecycle_reason)
           WHERE notebook_id = %s AND source_id = %s AND deleted_at IS NULL""",
        (reason, notebook_id, source_id))
    deleted = conn.execute(
        "UPDATE passages SET deleted_at = now() "
        "WHERE notebook_id = %s AND source_id = %s AND deleted_at IS NULL "
        "RETURNING passage_id",
        (notebook_id, source_id),
    ).fetchall()
    return len(deleted)


def load_accounting_pack() -> dict[str, Any]:
    return json.loads((ACCOUNTING_PACK / "source_pack.json").read_text(encoding="utf-8"))


def load_blueprint_fixture() -> dict[str, Any]:
    path = Path(__file__).resolve().parents[4] / "packages" / "contracts" / "fixtures" / \
        "accounting_blueprint.json"
    return json.loads(path.read_text(encoding="utf-8"))
