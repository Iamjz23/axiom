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
from .sources import passage_refusal, resolve_passage, verify_citation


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
    """Claim text plus every exact passage it links to, with both stances kept.

    A claim pinned at an old revision must show the words it was pinned to, so a
    superseded revision still resolves: the quote is read from the immutable
    version the citation names, never from "the current text of that source". What
    can stop it is current access — revoked rights, a deletion, or an origin we
    can no longer reach — and each refusal is reported with its own code instead of
    one anonymous "unavailable".
    """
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
    linkable: list[tuple[UUID, str]] = []
    for citation in data.get("citations") or []:
        entry: dict[str, Any] = {
            "passage_id": citation["passage_id"],
            "stance": citation["stance"],
        }
        try:
            pid = UUID(str(citation["passage_id"]))
        except ValueError:
            reason = "unknown_passage"
        else:
            reason = passage_refusal(conn, notebook_id=notebook_id, passage_id=pid)
        if reason is not None:
            # Ask why *before* handing the id to the resolver: the reason is a
            # domain fact, not a substring of an error message.
            entry.update({
                "status": "unavailable",
                "reason": reason,
                "quote": None,
                "explanation": _explain_reason(reason),
            })
            resolved.append(entry)
            continue
        passage = resolve_passage(conn, notebook_id=notebook_id, passage_id=pid)
        linkable.append((pid, citation["stance"]))
        entry.update({
            "passage_id": str(passage["passage_id"]),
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
                "lifecycle": passage["lifecycle"],
                "superseded_by": passage["superseded_by"],
                "lifecycle_reason": passage["lifecycle_reason"],
            },
        })
        if passage["lifecycle"] == "unavailable":
            # The words are the ones we captured and the digest still matches, so
            # they are shown — but not as currently verifiable, and no new citation
            # to them will be admitted.
            entry["warning"] = "source_unavailable"
            entry["explanation"] = _explain_reason("source_unavailable")
        resolved.append(entry)
    # Store/compare evidence links for each revision so a later change is visible.
    for pid, stance in linkable:
        conn.execute(
            """INSERT INTO claim_evidence
                 (notebook_id, branch_id, claim_id, claim_revision, passage_id, stance)
               VALUES (%s, %s, %s, %s, %s, %s)
               ON CONFLICT DO NOTHING""",
            (notebook_id, branch_id, node_id, node["revision"], pid, stance),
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


def _explain_reason(reason: str) -> str:
    return {
        "rights_revoked": "rights for this source no longer permit display",
        "source_deleted": "the source was deleted from this notebook",
        "source_unavailable": "the original cannot currently be reached; the capture "
                              "must be re-verified before this quote is shown again",
        "passage_deleted": "the passage was deleted",
        "unknown_passage": "this citation names no passage in this notebook",
    }.get(reason, "unavailable")


def explain_absence(conn: Connection, *, notebook_id: UUID, passage_id: str) -> str:
    """Say why a passage cannot be shown, without leaking its content.

    A thin wrapper so the route and the evidence view cannot drift into two
    different vocabularies for the same refusal.
    """
    try:
        pid = UUID(str(passage_id))
    except ValueError:
        return "unknown_passage"
    reason = passage_refusal(conn, notebook_id=notebook_id, passage_id=pid)
    if reason is not None:
        return reason
    # The passage is readable by every access rule, so the only remaining way the
    # resolver refuses is the mechanical offset check.
    row = conn.execute(
        """SELECT p.body, p.char_start, p.char_end, v.body AS source_body
           FROM passages p JOIN source_versions v
             ON v.notebook_id = p.notebook_id AND v.source_id = p.source_id
            AND v.source_revision = p.source_revision
           WHERE p.notebook_id = %s AND p.passage_id = %s""",
        (notebook_id, pid),
    ).fetchone()
    if row is not None and row["source_body"][row["char_start"]:row["char_end"]] != row["body"]:
        return "anchor_drift"
    return "unavailable"
