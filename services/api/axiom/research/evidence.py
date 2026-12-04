"""Claim evidence: resolve a citation to an exact authorized passage.

Admission is where the product's honesty lives: a citation is accepted only if
the passage exists, belongs to the source version it names, is readable under
current rights and its stored quote still matches the source bytes.

Inspection is where it is *shown*, and M4.3 added four things a reader needs
beside the quote: the span and its address, the jurisdiction and scope the rule
belongs to, whether the link is a source's report or our own local check, and how
much of the apparent corroboration is really one origin republished. All four come
from stored facts, composed by `research/grounding.py`; nothing here re-derives a
fingerprint or guesses similarity at display time.
"""

from __future__ import annotations

import json
from typing import Any
from uuid import UUID

from psycopg import Connection

from ..domain.errors import AxiomError, invalid_operation, not_found
from .grounding import (
    dumps,
    epistemic_report,
    lineage_report,
    proposed_edits,
    protection_of,
    require_local_check,
    scope_report,
)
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


def link_evidence(conn: Connection, *, notebook_id: UUID, branch_id: UUID,
                  node_id: UUID, claim_revision: int,
                  links: list[dict[str, Any]], actor_kind: str = "owner") -> dict[str, Any]:
    """Attach support, contradiction or background links to one claim revision.

    This is the explicit attach step, separate from rewriting the claim: a reader
    may add a contradicting passage to a revision without editing its text, and the
    link records *what kind of statement* it is. A `verified_local` link is refused
    unless it carries the record of an actual local check, and a worker may never
    declare one — a model's output is a report about a source, never this system's
    own observation.

    All-or-nothing: one unreadable link refuses the batch, so a caller can never end
    up with half the support it asked for and no way to tell which half landed.
    """
    if not links:
        raise invalid_operation("attaching evidence needs at least one link")
    node = conn.execute(
        """SELECT object_id, revision FROM object_versions
           WHERE notebook_id = %s AND branch_id = %s AND object_id = %s
             AND revision = %s""",
        (notebook_id, branch_id, node_id, claim_revision),
    ).fetchone()
    if node is None:
        raise not_found("no such claim revision in this branch")
    prepared: list[dict[str, Any]] = []
    seen: set[tuple[str, str]] = set()
    for link in links:
        stance = link.get("stance")
        if stance not in ("supports", "contradicts", "context"):
            raise invalid_operation(
                "a link's stance is supports, contradicts or context (background)")
        observation_kind = link.get("observation_kind") or "reported"
        check = require_local_check(observation_kind=observation_kind,
                                    local_check=link.get("local_check"),
                                    stance=stance, actor_kind=actor_kind)
        verified = verify_citation(conn, notebook_id=notebook_id,
                                   source_version_id=link.get("source_version_id"),
                                   passage_id=link.get("passage_id"))
        key = (str(verified["passage_id"]), stance)
        if key in seen:
            raise invalid_operation("one link cannot repeat the same passage and stance")
        seen.add(key)
        prepared.append({
            "passage_id": verified["passage_id"],
            "stance": stance,
            "observation_kind": observation_kind,
            "local_check": check or None,
        })
    for item in prepared:
        conn.execute(
            """INSERT INTO claim_evidence
                 (notebook_id, branch_id, claim_id, claim_revision, passage_id,
                  stance, observation_kind, local_check)
               VALUES (%s, %s, %s, %s, %s, %s, %s, %s)
               ON CONFLICT (notebook_id, branch_id, claim_id, claim_revision,
                            passage_id, stance)
               DO UPDATE SET observation_kind = EXCLUDED.observation_kind,
                             local_check = EXCLUDED.local_check""",
            (notebook_id, branch_id, node_id, claim_revision, item["passage_id"],
             item["stance"], item["observation_kind"], dumps(item["local_check"])),
        )
    return claim_evidence_view(conn, notebook_id=notebook_id, branch_id=branch_id,
                               node_id=node_id, revision=claim_revision)


def claim_evidence_view(conn: Connection, *, notebook_id: UUID, branch_id: UUID,
                        node_id: UUID, revision: int | None = None) -> dict[str, Any]:
    """Claim text plus every exact passage it links to, with both stances kept.

    A claim pinned at an old revision must show the words it was pinned to, so a
    superseded revision still resolves: the quote is read from the immutable
    version the citation names, never from "the current text of that source". What
    can stop it is current access — revoked rights, a deletion, or an origin we
    can no longer reach — and each refusal is reported with its own code instead of
    one anonymous "unavailable".

    A stored offset that no longer slices to its quote is another refusal and it
    fails closed (`anchor_drift`): the words are not shown, because there is no
    verified span to show, whatever the passage row claims.
    """
    node = _claim_version(conn, notebook_id=notebook_id, branch_id=branch_id,
                          node_id=node_id, revision=revision)
    data = node["data"]
    links = _links_of(conn, notebook_id=notebook_id, branch_id=branch_id,
                      node_id=node_id, revision=node["revision"], data=data)
    resolved: list[dict[str, Any]] = []
    integrity = {"links": len(links), "offsets_verified": 0,
                 "offset_refused": 0, "ids_rejected": 0}
    linkable: list[tuple[UUID, str]] = []
    for link in links:
        entry: dict[str, Any] = {
            "passage_id": link["passage_id"],
            "stance": link["stance"],
            "observation": {"kind": link["observation_kind"],
                            "local_check": link["local_check"]},
        }
        try:
            pid = UUID(str(link["passage_id"]))
        except ValueError:
            pid = None
            reason = "unknown_passage"
            integrity["ids_rejected"] += 1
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
        if pid is None:  # pragma: no cover - reason is set whenever pid is not
            raise invalid_operation("evidence link names no passage")
        try:
            passage = resolve_passage(conn, notebook_id=notebook_id, passage_id=pid)
        except AxiomError as exc:
            if exc.code == "not_found":  # pragma: no cover - lost between the two reads
                raise
            # The row is readable by every access rule, so the only thing left is
            # the mechanical slice check — and a quote whose bytes are wrong must
            # never be rendered as though it were the source's words.
            integrity["offset_refused"] += 1
            entry.update({
                "status": "unavailable",
                "reason": "anchor_drift",
                "quote": None,
                "explanation": _explain_reason("anchor_drift"),
            })
            resolved.append(entry)
            continue
        integrity["offsets_verified"] += 1
        linkable.append((pid, link["stance"]))
        entry.update({
            "passage_id": str(passage["passage_id"]),
            "status": "resolved",
            "quote": passage["body"],
            "locator": passage["locator"],
            "span": {
                "char_start": passage["char_start"],
                "char_end": passage["char_end"],
                # The mechanical proof, recomputed here and reported: a reader can
                # see that the slice equals the quote instead of trusting the row.
                "slice_matches_quote":
                    passage["source_body"][passage["char_start"]:passage["char_end"]]
                    == passage["body"],
            },
            "source": {
                "source_id": str(passage["source_id"]),
                "revision": passage["source_revision"],
                "title": passage["title"],
                "origin": passage["origin"],
                "rights": passage["rights"],
                "synthetic": passage["synthetic"],
                "jurisdiction": passage["jurisdiction"],
                "scope": passage["scope"] if isinstance(passage["scope"], dict) else {},
                "digest": passage["digest"],
                "published_at": _iso(passage["published_at"]),
                "captured_at": _iso(passage["captured_at"]),
                "lifecycle": passage["lifecycle"],
                "superseded_by": passage["superseded_by"],
                "lifecycle_reason": passage["lifecycle_reason"],
                "story_fingerprint": passage["story_fingerprint"],
                "origin_key": passage["origin_key"],
                "mirror_of_source_id": (str(passage["mirror_of_source_id"])
                                        if passage["mirror_of_source_id"] else None),
                "mirror_of_revision": passage["mirror_of_revision"],
            },
        })
        if passage["lifecycle"] == "unavailable":
            # The words are the ones we captured and the digest still matches, so
            # they are shown — but not as currently verifiable, and no new citation
            # to them will be admitted.
            entry["warning"] = "source_unavailable"
            entry["explanation"] = _explain_reason("source_unavailable")
        resolved.append(entry)
    # Record the links this revision carries, so a later source change is visible
    # against the revision that relied on it. `DO NOTHING` is deliberate: an
    # explicit link's stored observation kind must never be reset to the default.
    for pid, stance in linkable:
        conn.execute(
            """INSERT INTO claim_evidence
                 (notebook_id, branch_id, claim_id, claim_revision, passage_id, stance)
               VALUES (%s, %s, %s, %s, %s, %s)
               ON CONFLICT DO NOTHING""",
            (notebook_id, branch_id, node_id, node["revision"], pid, stance),
        )

    lineage = lineage_report(conn, notebook_id=notebook_id, citations=resolved)
    scope = scope_report(resolved)
    epistemic = epistemic_report(claim_status=node["epistemic_status"], citations=resolved)
    for citation in resolved:
        lineage_of_link = lineage["by_link"].get(
            f"{citation['passage_id']}:{citation['stance']}")
        if lineage_of_link is not None:
            citation["lineage"] = lineage_of_link
        citation["scope_note"] = _scope_note(citation)
    return {
        "target": {
            "node_id": str(node_id),
            "revision": node["revision"],
            "title": data["title"],
            "body": data.get("body", ""),
            "node_type": data["node_type"],
            "epistemic_status": node["epistemic_status"],
            "protection": protection_of(conn, notebook_id=notebook_id,
                                        node_id=node_id),
        },
        "citations": resolved,
        "stance_summary": {
            "supports": sum(1 for c in resolved if c["stance"] == "supports"),
            "contradicts": sum(1 for c in resolved if c["stance"] == "contradicts"),
            "context": sum(1 for c in resolved if c["stance"] == "context"),
            "unavailable": sum(1 for c in resolved if c["status"] != "resolved"),
        },
        "grounding": {
            "lineage": lineage,
            "scope": scope,
            "epistemic": epistemic,
            "dissent": _dissent(resolved),
            "proposed_edits": proposed_edits(conn, notebook_id=notebook_id,
                                             citations=resolved,
                                             target_revision=node["revision"]),
            "integrity": {**integrity, "resolved": len(linkable)},
        },
    }


def _claim_version(conn: Connection, *, notebook_id: UUID, branch_id: UUID,
                   node_id: UUID, revision: int | None) -> Any:
    if revision is None:
        node = conn.execute(
            """SELECT node_id, branch_id, revision, data, epistemic_status
               FROM (
                 SELECT v.*, v.object_id AS node_id
                 FROM object_versions v
                 WHERE v.notebook_id = %s AND v.branch_id = %s AND v.object_id = %s
                 ORDER BY v.revision DESC LIMIT 1
               ) latest""", (notebook_id, branch_id, node_id),
        ).fetchone()
    else:
        node = conn.execute(
            """SELECT object_id AS node_id, branch_id, revision, data, epistemic_status
               FROM object_versions
               WHERE notebook_id = %s AND branch_id = %s AND object_id = %s
                 AND revision = %s""",
            (notebook_id, branch_id, node_id, revision),
        ).fetchone()
    if node is None:
        raise not_found()
    return node


def _links_of(conn: Connection, *, notebook_id: UUID, branch_id: UUID,
              node_id: UUID, revision: int, data: dict[str, Any]) -> list[dict[str, Any]]:
    """The union of the revision's own citations and its stored evidence links.

    A link attached without rewriting the claim (the explicit attach step) lives
    only in `claim_evidence`, and a citation written into the revision lives in both
    once the view has seen it. Merging by (passage, stance) means neither store can
    hide a link the other holds, and the stored observation kind wins because it is
    the one that carries the check.
    """
    merged: dict[tuple[str, str], dict[str, Any]] = {}
    for citation in data.get("citations") or []:
        key = (str(citation["passage_id"]), citation["stance"])
        merged[key] = {"passage_id": key[0], "stance": citation["stance"],
                       "observation_kind": "reported", "local_check": None}
    rows = conn.execute(
        """SELECT passage_id, stance, observation_kind, local_check
           FROM claim_evidence
           WHERE notebook_id = %s AND branch_id = %s AND claim_id = %s
             AND claim_revision = %s""",
        (notebook_id, branch_id, node_id, revision),
    ).fetchall()
    for row in rows:
        key = (str(row["passage_id"]), row["stance"])
        check = row["local_check"]
        if isinstance(check, str):
            check = json.loads(check)
        merged[key] = {"passage_id": key[0], "stance": row["stance"],
                       "observation_kind": row["observation_kind"],
                       "local_check": check}
    return sorted(merged.values(), key=lambda link: (link["stance"], link["passage_id"]))


def _dissent(citations: list[dict[str, Any]]) -> dict[str, Any]:
    """Contradiction is preserved, and its independence is reported separately.

    The mirror rule reduces corroboration; it must never reduce dissent. A
    contradicting passage that is itself a republished copy is still reported as
    one dissent *and* flagged as a mirror, so a reader cannot conclude the
    disagreement is broader than it is — or narrower.
    """
    contradictions = [c for c in citations if c["stance"] == "contradicts"]
    resolved = [c for c in contradictions if c.get("status") == "resolved"]
    mirrored = [c for c in resolved
                if not (c.get("lineage") or {}).get("independent", True)]
    notes: list[str] = []
    if resolved:
        notes.append(
            f"{len(resolved)} contradicting passage"
            f"{'' if len(resolved) == 1 else 's'} preserved; a claim is shown with "
            "its dissent, not only its support."
        )
    if mirrored:
        notes.append(
            f"{len(mirrored)} of the contradicting passages share an origin with "
            "another link, so they represent fewer independent objections than "
            "their count suggests."
        )
    unavailable = [c for c in contradictions if c.get("status") != "resolved"]
    if unavailable:
        reasons = sorted({c.get("reason") or "unavailable" for c in unavailable})
        notes.append(
            f"{len(unavailable)} contradicting passage"
            f"{'' if len(unavailable) == 1 else 's'} cannot be shown "
            f"({', '.join(reasons)}); the absence is reported rather than erased."
        )
    return {
        "contradicting": len(resolved),
        "mirrored": len(mirrored),
        "unavailable": len(unavailable),
        "preserved": True,
        "notes": notes,
    }


def _scope_note(citation: dict[str, Any]) -> str | None:
    """One sentence the reader needs beside the quote, in the quote's own terms."""
    source = citation.get("source") or {}
    if citation.get("status") != "resolved":
        return None
    jurisdiction = source.get("jurisdiction")
    scope = source.get("scope") or {}
    parts: list[str] = []
    parts.append(f"applies to {jurisdiction}" if jurisdiction
                 else "jurisdiction not stated")
    if scope.get("synthetic"):
        parts.append("synthetic fixture, not an observation of a live counterparty")
    if scope.get("workspace"):
        parts.append(f"workspace {scope['workspace']}")
    published = source.get("published_at")
    if published:
        parts.append(f"published {published[:10]}")
    return "; ".join(parts)


def _iso(value: Any) -> str | None:
    return value.isoformat().replace("+00:00", "Z") if value is not None else None


def _explain_reason(reason: str) -> str:
    return {
        "rights_revoked": "rights for this source no longer permit display",
        "source_deleted": "the source was deleted from this notebook",
        "source_unavailable": "the original cannot currently be reached; the capture "
                              "must be re-verified before this quote is shown again",
        "passage_deleted": "the passage was deleted",
        "unknown_passage": "this citation names no passage in this notebook",
        "anchor_drift": "the stored offset no longer slices to its quote, so there is "
                        "no verified span to show; re-import the source",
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
