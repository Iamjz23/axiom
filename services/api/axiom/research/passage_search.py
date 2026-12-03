"""Notebook-scoped passage search.

Filter on notebook, rights and deletion *before* ranking. Lexical search is the
guaranteed path; a later milestone adds an optional vector lane behind a flag.
Every hit states why it matched and which source family it came from.
"""

from __future__ import annotations

from dataclasses import dataclass
from typing import Any
from uuid import UUID

from psycopg import Connection

from ..domain.errors import invalid_operation


@dataclass(frozen=True)
class SearchHit:
    passage_id: str
    source_id: str
    source_revision: int
    title: str
    quote: str
    locator: dict[str, Any]
    rank: float
    matched_terms: list[str]
    rights: str
    synthetic: bool
    lifecycle: str = "active"


def search_passages(
    conn: Connection,
    *,
    notebook_id: UUID,
    query: str,
    limit: int = 5,
    source_ids: list[UUID] | None = None,
    as_of_revision: dict[UUID, int] | None = None,
) -> list[SearchHit]:
    query = query.strip()
    if not query:
        raise invalid_operation("a search needs a query")
    if limit < 1 or limit > 30:
        raise invalid_operation("limit must be between 1 and 30")
    # Retrieval answers "what does this notebook currently say". A superseded
    # revision is still stored and still citable by an old claim, but returning it
    # beside its replacement would show the same fact twice with different words.
    # A historical (as-of) query is the one case that asks for the older lane.
    # `unavailable` is kept: we still hold the capture, and hiding it would make a
    # source we can read look absent instead of flagged.
    current_only = as_of_revision is None
    rows = conn.execute(
        """
        WITH scoped AS (
            SELECT p.passage_id, p.source_id, p.source_revision, p.body, p.locator,
                   v.title, v.rights, v.synthetic, v.lifecycle,
                   ts_rank_cd(p.search_vector,
                              websearch_to_tsquery('english', %(query)s)) AS rank,
                   p.search_vector @@ websearch_to_tsquery('english', %(query)s) AS hit
            FROM passages p
            JOIN source_versions v
              ON v.notebook_id = p.notebook_id AND v.source_id = p.source_id
             AND v.source_revision = p.source_revision
            JOIN sources s ON s.notebook_id = p.notebook_id AND s.source_id = p.source_id
            WHERE p.notebook_id = %(notebook)s
              AND p.deleted_at IS NULL
              AND v.deleted_at IS NULL AND s.deleted_at IS NULL
              AND v.rights <> 'restricted'
              AND (NOT %(current_only)s
                   OR v.lifecycle IN ('active', 'unavailable'))
        )
        SELECT * FROM scoped
        WHERE hit
        ORDER BY rank DESC, passage_id
        LIMIT %(limit)s
        """,
        {"notebook": notebook_id, "query": query, "limit": limit,
         "current_only": current_only},
    ).fetchall()
    hits: list[SearchHit] = []
    for row in rows:
        if source_ids and row["source_id"] not in source_ids:
            continue
        if as_of_revision and row["source_id"] in as_of_revision:
            if row["source_revision"] > as_of_revision[row["source_id"]]:
                continue
        terms = [term for term in query.lower().split() if term in row["body"].lower()]
        hits.append(SearchHit(
            passage_id=str(row["passage_id"]), source_id=str(row["source_id"]),
            source_revision=row["source_revision"], title=row["title"],
            quote=row["body"], locator=row["locator"], rank=float(row["rank"]),
            matched_terms=terms, rights=row["rights"], synthetic=row["synthetic"],
            lifecycle=row["lifecycle"],
        ))
    return hits


def passage_for_citation(conn: Connection, *, notebook_id: UUID,
                         passage_key_index: dict[str, str], key: str) -> str | None:
    return passage_key_index.get(key)
