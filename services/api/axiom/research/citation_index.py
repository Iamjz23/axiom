"""Resolve fixture passage keys to authorized citation references.

A provider may only cite from the context it was given. For the seeded packet
the fixture names passages by stable key (`P-KEY`); this module turns those keys
into the exact `(source_version_id, passage_id)` pairs the writer will verify,
so a proposal cannot cite something the run was not allowed to read.
"""

from __future__ import annotations

from typing import Any
from uuid import UUID

from psycopg import Connection

from .sources import passage_uuid


def passage_index(conn: Connection, notebook_id: UUID) -> dict[str, dict[str, str]]:
    """Map every readable passage in this notebook to its citation reference.

    Keys are the fixture keys when a source was ingested from the Accounting
    pack (deterministic ids), and the passage id itself otherwise.
    """
    rows = conn.execute(
        """SELECT p.passage_id, p.source_id, p.source_revision, p.body, p.char_start,
                  v.title, v.synthetic
           FROM passages p
           JOIN source_versions v
             ON v.notebook_id = p.notebook_id AND v.source_id = p.source_id
            AND v.source_revision = p.source_revision
           JOIN sources s ON s.notebook_id = p.notebook_id AND s.source_id = p.source_id
           WHERE p.notebook_id = %s AND p.deleted_at IS NULL
             AND v.deleted_at IS NULL AND s.deleted_at IS NULL
             AND v.rights <> 'restricted'""",
        (notebook_id,),
    ).fetchall()
    index: dict[str, dict[str, str]] = {}
    known = _known_passages()
    by_uuid = {passage_uuid(key): (short, key) for short, key in known.items()}
    for row in rows:
        reference = {
            "source_version_id": str(row["source_id"]),
            "passage_id": str(row["passage_id"]),
        }
        index[str(row["passage_id"])] = reference
        if row["synthetic"]:
            # A fixture may cite by short key ("P-KEY") or by the content-addressed
            # composite key; register both so either style resolves.
            aliases = by_uuid.get(row["passage_id"])
            if aliases is not None:
                short_key, long_key = aliases
                index[short_key] = reference
                index[long_key] = reference
    return index


def _known_passages() -> dict[str, str]:
    """Short fixture key -> content-addressed composite key."""
    from .sources import load_accounting_pack

    return {
        p["passage_key"]: f"{p['source_key']}:{p['char_start']}:{p['char_end']}"
        for p in load_accounting_pack()["passages"]
    }


def _known_keys() -> list[str]:
    return list(_known_passages().values())


def fixture_key_for(passage: dict[str, Any]) -> str:
    return f"{passage['source_key']}:{passage['char_start']}:{passage['char_end']}"


def resolve_citations(index: dict[str, dict[str, str]],
                      cites: list[dict[str, str]]) -> list[dict[str, str]]:
    """Keep only citations this notebook can actually resolve."""
    resolved: list[dict[str, str]] = []
    for cite in cites:
        reference = index.get(cite["passage"])
        if reference is None:
            continue
        resolved.append({
            "source_version_id": reference["source_version_id"],
            "passage_id": reference["passage_id"],
            "stance": cite["stance"],
        })
    return resolved
