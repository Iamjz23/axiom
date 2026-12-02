"""Claim evidence: resolve a citation to an exact authorized passage.

Admission is where the product's honesty lives: a citation is accepted only if
the passage exists, belongs to the source version it names, is readable under
current rights and its stored quote still matches the source bytes.
"""

from __future__ import annotations

from typing import Any
from uuid import UUID

from psycopg import Connection

from ..domain.errors import invalid_operation, not_found
from .sources import resolve_passage, verify_citation


def validate_citations(conn: Connection, *, notebook_id: UUID,
                       citations: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """Reject any citation that is unreadable; never partially admit a list."""
    seen: set[tuple[str, str, str]] = set()
    for citation in citations:
        key = (citation["source_version_id"], citation["passage_id"], citation["stance"])
        if key in seen:
            raise invalid_operation("a revision cannot repeat the same citation")
        seen.add(key)
        verify_citation(conn, notebook_id=notebook_id,
                        source_version_id=citation["source_version_id"],
                        passage_id=citation["passage_id"])
    return citations


def claim_evidence_view(conn: Connection, *, notebook_id: UUID, branch_id: UUID,
                        node_id: UUID, revision: int | None = None) -> dict[str, Any]:
    """Claim text plus every exact passage it links to, with both stances kept."""
    node = conn.execute(
        """SELECT node_id, branch_id, revision, data, epistemic_status
           FROM (
             SELECT v.*, v.object_id AS node_id
             FROM object_versions v
             WHERE v.notebook_id = %s AND v.branch_id = %s AND v.object_id = %s
             ORDER BY v.revision DESC LIMIT 1
           ) latest""", (notebook_id, branch_id, node_id),
    ).fetchone() if revision is None else conn.execute(
        """SELECT object_id AS node_id, branch_id, revision, data, epistemic_status
           FROM object_versions
           WHERE notebook_id = %s AND branch_id = %s AND object_id = %s AND revision = %s""",
        (notebook_id, branch_id, node_id, revision),
    ).fetchone()
    if node is None:
        raise not_found()
    data = node["data"]
    resolved = []
    for citation in data.get("citations") or []:
        try:
            passage = resolve_passage(conn, notebook_id=notebook_id,
                                      passage_id=UUID(citation["passage_id"]))
        except Exception:
            resolved.append({
                "passage_id": citation["passage_id"],
                "stance": citation["stance"],
                "status": "unavailable",
                "quote": None,
            })
            continue
        resolved.append({
            "passage_id": str(passage["passage_id"]),
            "stance": citation["stance"],
            "status": "resolved",
            "quote": passage["body"],
            "locator": passage["locator"],
            "source": {
                "source_id": str(passage["source_id"]),
                "revision": passage["source_revision"],
                "title": passage["title"],
                "origin": passage["origin"],
                "rights": passage["rights"],
                "synthetic": passage["synthetic"],
                "jurisdiction": passage["jurisdiction"],
                "digest": passage["digest"],
            },
        })
    # Store/compare evidence links for each revision so a later change is visible.
    for citation in data.get("citations") or []:
        conn.execute(
            """INSERT INTO claim_evidence
                 (notebook_id, branch_id, claim_id, claim_revision, passage_id, stance)
               VALUES (%s, %s, %s, %s, %s, %s)
               ON CONFLICT DO NOTHING""",
            (notebook_id, branch_id, node_id, node["revision"],
             UUID(citation["passage_id"]), citation["stance"]),
        )
    return {
        "target": {
            "node_id": str(node_id),
            "revision": node["revision"],
            "title": data["title"],
            "body": data.get("body", ""),
            "node_type": data["node_type"],
            "epistemic_status": node["epistemic_status"],
        },
        "citations": resolved,
        "stance_summary": {
            "supports": sum(1 for c in resolved if c["stance"] == "supports"),
            "contradicts": sum(1 for c in resolved if c["stance"] == "contradicts"),
            "context": sum(1 for c in resolved if c["stance"] == "context"),
            "unavailable": sum(1 for c in resolved if c["status"] != "resolved"),
        },
    }


def explain_absence(conn: Connection, *, notebook_id: UUID, passage_id: str) -> str:
    """Say why a passage cannot be shown, without leaking its content."""
    row = conn.execute(
        """SELECT p.deleted_at, v.rights, v.deleted_at AS vdel, s.deleted_at AS sdel
           FROM passages p
           JOIN source_versions v ON v.notebook_id = p.notebook_id
             AND v.source_id = p.source_id AND v.source_revision = p.source_revision
           JOIN sources s ON s.notebook_id = p.notebook_id AND s.source_id = p.source_id
           WHERE p.notebook_id = %s AND p.passage_id::text = %s""",
        (notebook_id, passage_id),
    ).fetchone()
    if row is None:
        return "unknown passage"
    if row["deleted_at"] or row["vdel"] or row["sdel"]:
        return "source withdrawn"
    if row["rights"] == "restricted":
        return "rights do not permit display"
    return "unavailable"
