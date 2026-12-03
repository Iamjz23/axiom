"""Resolve fixture passage keys to authorized citation references.

A provider may only cite from the context it was given. The seeded packet names
passages by stable key (`P-KEY`); this module turns those keys into the exact
`(source_version_id, passage_id)` pairs the writer will verify, so a proposal
cannot cite something the run was not allowed to read.
"""

from __future__ import annotations

from uuid import UUID

from psycopg import Connection

from .sources import load_accounting_pack, passage_uuid

READABLE = """
SELECT p.passage_id, p.source_id, v.synthetic
FROM passages p
JOIN source_versions v
  ON v.notebook_id = p.notebook_id AND v.source_id = p.source_id
 AND v.source_revision = p.source_revision
JOIN sources s ON s.notebook_id = p.notebook_id AND s.source_id = p.source_id
WHERE p.notebook_id = %s
  AND p.deleted_at IS NULL AND v.deleted_at IS NULL AND s.deleted_at IS NULL
  AND v.rights <> 'restricted'
  AND v.lifecycle = 'active'
"""


def passage_index(conn: Connection, notebook_id: UUID) -> dict[str, dict[str, str]]:
    """Every readable passage, reachable by its id and by any fixture key.

    A synthetic passage imported from the Accounting pack is addressable by both
    its short key (`P-KEY`) and its content-addressed composite key, because the
    fixture and the seed each name it in one of those styles.
    """
    aliases = {passage_uuid(composite): (short, composite)
               for composite, short in _fixture_keys().items()}
    index: dict[str, dict[str, str]] = {}
    for row in conn.execute(READABLE, (notebook_id,)).fetchall():
        reference = {"source_version_id": str(row["source_id"]),
                     "passage_id": str(row["passage_id"])}
        index[reference["passage_id"]] = reference
        if row["synthetic"]:
            for key in aliases.get(row["passage_id"], ()):
                index[key] = reference
    return index


def _fixture_keys() -> dict[str, str]:
    """Composite key -> short fixture key, from the Accounting pack."""
    return {
        f"{p['source_key']}:{p['char_start']}:{p['char_end']}": p["passage_key"]
        for p in load_accounting_pack()["passages"]
    }


def resolve_citations(index: dict[str, dict[str, str]],
                      cites: list[dict[str, str]]) -> list[dict[str, str]]:
    """Keep only citations this notebook can resolve; drop the rest.

    An unresolvable key means the run was never authorized to read that passage,
    so it is omitted rather than committed as a dead reference that would look
    like support.
    """
    resolved = []
    for cite in cites:
        reference = index.get(cite["passage"])
        if reference is None:
            continue
        resolved.append({**reference, "stance": cite["stance"]})
    return resolved
