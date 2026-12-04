"""Grounding: what a claim rests on, how much of it is independent, and what kind
of statement each link is.

Four questions this module answers, and the shape of the lie each one prevents:

* **Lineage.** Two outlets republishing one wire story look like two independent
  corroborations and are one piece of evidence. The grouping here is computed from
  *stored* facts written at ingest — a whitespace/case-folded story fingerprint, the
  host+path key of the origin URL, and an explicit `mirror_of` declaration — and
  never from string similarity guessed at display time.
* **Epistemic kind.** A source saying "X happened" is not this system observing X.
  Every link is `reported` or `verified_local`, and `verified_local` carries the
  record of the local check that justifies it; a claim marked as a verified
  observation while every supporting link is a report is reported as a mismatch
  rather than dressed up.
* **Scope.** A rule that holds in one jurisdiction may not hold in another, so the
  jurisdiction and workspace scope of the revision travel with the quote, and a
  claim leaning on two jurisdictions says so.
* **Change.** When the cited revision was superseded, or the passage no longer
  resolves, the reader gets a typed proposal — re-anchor to the successor revision,
  re-verify the origin, or re-review — never a silent empty quote.
"""

from __future__ import annotations

import json
import re
from typing import Any
from uuid import UUID

from psycopg import Connection

from ..domain.errors import invalid_operation, not_found

STANCES = ("supports", "contradicts", "context")
OBSERVATION_KINDS = ("reported", "verified_local")
LOCAL_CHECK_RESULTS = ("confirmed", "not_confirmed")


# --------------------------------------------------------------------------
# Lineage: one story, however many outlets carried it
# --------------------------------------------------------------------------

class _UnionFind:
    """Union-find over source ids, so a mirror chain collapses transitively.

    A mirrors B and C mirrors B is one story with three carriers; two pairwise
    reports would leave the reader thinking C is independent of A.
    """

    def __init__(self) -> None:
        self.parent: dict[str, str] = {}

    def add(self, key: str) -> None:
        self.parent.setdefault(key, key)

    def find(self, key: str) -> str:
        self.add(key)
        root = key
        while self.parent[root] != root:
            root = self.parent[root]
        while self.parent[key] != root:
            self.parent[key], key = root, self.parent[key]
        return root

    def union(self, left: str, right: str) -> bool:
        left_root, right_root = self.find(left), self.find(right)
        if left_root == right_root:
            return False
        self.parent[right_root] = left_root
        return True


def lineage_report(conn: Connection, *, notebook_id: UUID,
                   citations: list[dict[str, Any]]) -> dict[str, Any]:
    """Group the resolved citations that share one origin, and say how.

    Only *resolved* citations take part: an unavailable one has no source revision
    to compare, and grouping it by metadata it does not have would invent a
    relationship. Those citations already carry their typed refusal, and dissent
    that cannot be shown is counted separately rather than quietly dropped.

    `independent` is the number a reader would otherwise get wrong: it counts
    origin groups, not links, so two mirrors corroborate once.
    """
    members: dict[str, dict[str, Any]] = {}
    for citation in citations:
        source = citation.get("source") or {}
        if citation.get("status") != "resolved" or not source.get("source_id"):
            continue
        sid = str(source["source_id"])
        entry = members.setdefault(sid, {
            "source_id": sid,
            "revision": source.get("revision"),
            "title": source.get("title"),
            "origin": source.get("origin"),
            "jurisdiction": source.get("jurisdiction"),
            "story_fingerprint": source.get("story_fingerprint"),
            "origin_key": source.get("origin_key"),
            "mirror_of": None,
            "passage_ids": [],
            "stances": [],
        })
        entry["passage_ids"].append(citation["passage_id"])
        if citation["stance"] not in entry["stances"]:
            entry["stances"].append(citation["stance"])
        if source.get("mirror_of_source_id"):
            entry["mirror_of"] = {
                "source_id": str(source["mirror_of_source_id"]),
                "revision": source.get("mirror_of_revision"),
            }

    union = _UnionFind()
    edge_kind: dict[tuple[str, str], str] = {}

    def link(left: str, right: str, kind: str) -> None:
        if left == right:
            return
        if union.find(left) != union.find(right):
            union.union(left, right)
            pair = (left, right) if left < right else (right, left)
            edge_kind[pair] = kind

    # (a) A declared mirror. The strongest fact available: the harvester said so.
    for sid, member in members.items():
        target = (member.get("mirror_of") or {}).get("source_id")
        if target:
            union.add(target)
            link(target, sid, "declared_mirror")

    # (b) Identical story text after whitespace/case folding. This is what catches
    #     a syndicated story whose bytes differ because the second CMS reflowed it.
    by_fingerprint: dict[str, list[str]] = {}
    for sid, member in members.items():
        fingerprint = member.get("story_fingerprint")
        if fingerprint:
            by_fingerprint.setdefault(fingerprint, []).append(sid)
    for group in by_fingerprint.values():
        for other in group[1:]:
            link(group[0], other, "syndicated_text")

    # (c) The same address. Two captures of one URL under two source keys are one
    #     page: same host, same path, whatever the scheme, query or trailing slash.
    by_address: dict[str, list[str]] = {}
    for sid, member in members.items():
        key = member.get("origin_key")
        if key:
            by_address.setdefault(key, []).append(sid)
    for group in by_address.values():
        for other in group[1:]:
            link(group[0], other, "same_origin_address")

    groups: dict[str, list[str]] = {}
    for sid in members:
        groups.setdefault(union.find(sid), []).append(sid)

    lineage_groups: list[dict[str, Any]] = []
    citation_lineage: dict[tuple[str, str], dict[str, Any]] = {}
    for root, source_ids in groups.items():
        source_ids.sort()
        kinds = [kind for (left, right), kind in edge_kind.items()
                 if left in source_ids and right in source_ids]
        if len(source_ids) == 1:
            kind = "same_source"
        elif "declared_mirror" in kinds:
            kind = "declared_mirror"
        elif "syndicated_text" in kinds:
            kind = "syndicated_text"
        else:
            kind = "same_origin_address"
        origin = _origin_member(conn, notebook_id=notebook_id,
                               members=[members[s] for s in source_ids])
        passage_ids = [pid for s in source_ids for pid in members[s]["passage_ids"]]
        group_id = "lin-" + root[:8]
        lineage_groups.append({
            "group_id": group_id,
            "kind": kind,
            "source_ids": source_ids,
            "passage_ids": passage_ids,
            "members": [{
                "source_id": s,
                "revision": members[s]["revision"],
                "title": members[s]["title"],
                "origin": members[s]["origin"],
                "jurisdiction": members[s]["jurisdiction"],
                "story_fingerprint": members[s]["story_fingerprint"],
                "origin_key": members[s]["origin_key"],
                "mirror_of": members[s]["mirror_of"],
            } for s in source_ids],
            "origin": origin,
            "shares_origin": len(source_ids) > 1,
        })
        for sid in source_ids:
            for pid in members[sid]["passage_ids"]:
                for stance in members[sid]["stances"]:
                    citation_lineage[(pid, stance)] = {
                        "group_id": group_id,
                        "kind": kind,
                        "relation": "origin" if sid == (origin or {}).get("source_id")
                                    else "mirror",
                        "shares_origin_with": [p for p in passage_ids if p != pid],
                        "origin": origin,
                        "independent": len(source_ids) == 1,
                    }

    independent = {stance: 0 for stance in STANCES}
    counted: set[tuple[str, str]] = set()
    for citation in citations:
        if citation.get("status") != "resolved":
            continue
        key = (citation["passage_id"], citation["stance"])
        lineage = citation_lineage.get(key)
        if lineage is None:
            continue
        marker = (lineage["group_id"], citation["stance"])
        if marker in counted:
            continue
        counted.add(marker)
        independent[citation["stance"]] += 1

    mirrors = [
        {"passage_id": pid, "stance": stance, **lineage}
        for (pid, stance), lineage in citation_lineage.items()
        if not lineage["independent"]
    ]
    notes: list[str] = []
    shared = [g for g in lineage_groups if g["shares_origin"]]
    if shared:
        names = ", ".join(f"«{m['title']}»" for g in shared for m in g["members"])
        notes.append(
            "Two or more links share one origin "
            f"({names}); they corroborate this claim less than their number suggests."
        )
    return {
        "groups": sorted(lineage_groups, key=lambda g: g["group_id"]),
        "mirrors": sorted(mirrors, key=lambda m: (m["passage_id"], m["stance"])),
        "by_link": {f"{pid}:{stance}": value
                    for (pid, stance), value in citation_lineage.items()},
        "independent": independent,
        "notes": notes,
    }


def _origin_member(conn: Connection, *, notebook_id: UUID,
                   members: list[dict[str, Any]]) -> dict[str, Any] | None:
    """Which carrier is the origin of this group, said as a fact with a reason.

    A declared mirror chain names its own root. Otherwise the earliest capture is
    the origin — not a guess about who wrote it first, but the earliest one we hold
    — and the label says exactly that.
    """
    if not members:
        return None
    mirrored = {(m.get("mirror_of") or {}).get("source_id") for m in members}
    mirrored.discard(None)
    roots = [m for m in members if m["source_id"] not in mirrored] or members
    rows = conn.execute(
        """SELECT source_id, source_revision, captured_at
           FROM source_versions
           WHERE notebook_id = %s AND source_id = ANY(%s)""",
        (notebook_id, [UUID(m["source_id"]) for m in roots]),
    ).fetchall()
    captured = {str(r["source_id"]): (r["captured_at"], r["source_revision"])
                for r in rows}
    roots.sort(key=lambda m: (captured.get(m["source_id"], (None, 0))[0] is None,
                              captured.get(m["source_id"], (None, 0))[0],
                              m["source_id"]))
    chosen = roots[0]
    declared = bool(chosen["source_id"] not in mirrored)
    return {
        "source_id": chosen["source_id"],
        "revision": chosen["revision"],
        "title": chosen["title"],
        "origin": chosen["origin"],
        "basis": "declared_mirror" if declared and len(members) > 1 and mirrored
                 else "earliest_capture",
    }


# --------------------------------------------------------------------------
# Epistemic kind: a report is not an observation
# --------------------------------------------------------------------------

def epistemic_report(*, claim_status: str, citations: list[dict[str, Any]]) -> dict[str, Any]:
    """Count what kind of statement each link is, and catch a promotion.

    The promotion is the failure this exists to stop: a claim marked
    `verified_observation` whose support is entirely a source's assertion is being
    rendered as something we saw ourselves. The view says so in words and marks the
    claim rather than rewriting either the claim or the link.
    """
    resolved = [c for c in citations if c.get("status") == "resolved"]
    reported = [c for c in resolved if c.get("observation", {}).get("kind") == "reported"]
    verified = [c for c in resolved
                if c.get("observation", {}).get("kind") == "verified_local"]
    supporting_reports = [c for c in reported if c["stance"] == "supports"]
    supporting_verified = [c for c in verified if c["stance"] == "supports"]
    mismatch = (claim_status == "verified_observation"
                and bool(supporting_reports) and not supporting_verified)
    note = None
    if mismatch:
        note = (
            "This claim is marked as a verified observation, but every supporting "
            "link is a source's reported assertion. Either the status is wrong or a "
            "local check is missing; the inspector will not show the report as our "
            "own observation."
        )
    return {
        "claim_status": claim_status,
        "reported_links": len(reported),
        "verified_local_links": len(verified),
        "supporting_reports": len(supporting_reports),
        "supporting_verified_local": len(supporting_verified),
        "promotion_detected": mismatch,
        "note": note,
    }


# --------------------------------------------------------------------------
# Scope: jurisdiction and workspace
# --------------------------------------------------------------------------

def scope_report(citations: list[dict[str, Any]]) -> dict[str, Any]:
    """Where the cited rules apply, and whether this claim straddles borders."""
    jurisdictions: list[str] = []
    resolved_scopes: list[dict[str, Any]] = []
    for citation in citations:
        source = citation.get("source") or {}
        if citation.get("status") != "resolved":
            continue
        jurisdiction = source.get("jurisdiction")
        if jurisdiction and jurisdiction not in jurisdictions:
            jurisdictions.append(jurisdiction)
        scope = source.get("scope") or {}
        resolved_scopes.append({
            "passage_id": citation["passage_id"],
            "jurisdiction": jurisdiction,
            "scope": scope,
        })
    notes: list[str] = []
    if len(jurisdictions) > 1:
        notes.append(
            "This claim leans on passages from more than one jurisdiction "
            f"({', '.join(jurisdictions)}); a rule that holds in one may not hold "
            "in the other."
        )
    return {
        "jurisdictions": jurisdictions,
        "mixed": len(jurisdictions) > 1,
        "by_link": resolved_scopes,
        "notes": notes,
    }


# --------------------------------------------------------------------------
# Change: propose an edit instead of failing silently
# --------------------------------------------------------------------------

def _normalized(text: str) -> str:
    return re.sub(r"\s+", " ", text).strip().lower()


def proposed_edits(conn: Connection, *, notebook_id: UUID,
                   citations: list[dict[str, Any]],
                   target_revision: int) -> list[dict[str, Any]]:
    """A typed proposal for every link a source change has invalidated.

    Three outcomes, and each names the action a reader must take:

    * `re_anchor` — the source gained a revision and the quoted words are still in
      it, at this exact offset or after whitespace folding. The patch points the
      citation at the successor revision's passage that contains them.
    * `re_verify` — the capture is intact but its origin cannot currently be
      reached. Nothing is proposed for the words; the origin must be re-checked and
      then the link re-reviewed.
    * `re_review` — the words are gone from the successor, or the passage/source was
      deleted. The reader has to decide; the view will not invent a quote.

    The patch is offered, never applied: applying it is a normal revision edit that
    keeps the old revision (and its old citation) in history.
    """
    proposals: list[dict[str, Any]] = []
    for citation in citations:
        source = citation.get("source") or {}
        reason = citation.get("reason")
        status = citation.get("status")
        lifecycle = source.get("lifecycle")
        superseded_by = source.get("superseded_by")
        needs = (status != "resolved") or lifecycle in ("superseded", "unavailable")
        if not needs:
            continue
        base = {
            "passage_id": citation["passage_id"],
            "stance": citation["stance"],
            "observation_kind": (citation.get("observation") or {}).get("kind", "reported"),
            "expected_revision": target_revision,
        }
        if status == "resolved" and lifecycle == "superseded" and superseded_by:
            proposals.append({
                **base,
                **_reanchor(conn, notebook_id=notebook_id, citation=citation,
                            successor=int(superseded_by)),
            })
            continue
        if lifecycle == "unavailable" or reason == "source_unavailable":
            # The words are ours and still correct; what lapsed is the ability to
            # check them against the original, so nothing is re-anchored.
            proposals.append({
                **base,
                "kind": "re_verify",
                "reason": "the source's origin is currently unreachable; re-check the "
                          "original, then re-review this link",
            })
            continue
        proposals.append({
            **base,
            "kind": "re_review",
            "reason": _review_reason(reason, lifecycle),
        })
    return proposals


def _review_reason(reason: str | None, lifecycle: str | None) -> str:
    return {
        "rights_revoked": "rights for this source no longer permit display; the link "
                          "cannot be re-anchored, only withdrawn or replaced",
        "source_deleted": "the source was deleted from this notebook; withdraw the "
                          "citation or replace it with another",
        "passage_deleted": "the passage was deleted while its source remains; re-read "
                           "the source and choose a passage that still exists",
        "unknown_passage": "this citation names no passage in this notebook; it was "
                           "written against a revision this notebook never held",
        "anchor_drift": "the stored offset no longer slices to its quote, so the "
                        "citation cannot be re-checked mechanically; re-import the "
                        "source before relying on it",
    }.get(reason or "", "this link can no longer be resolved; re-read the source and "
                        "decide whether it still supports the claim")


def _reanchor(conn: Connection, *, notebook_id: UUID, citation: dict[str, Any],
              successor: int) -> dict[str, Any]:
    """Point an old citation at the successor revision, if the words survived."""
    source = citation["source"]
    source_id = UUID(str(source["source_id"]))
    quote = citation.get("quote") or ""
    row = conn.execute(
        """SELECT body FROM source_versions
           WHERE notebook_id = %s AND source_id = %s AND source_revision = %s""",
        (notebook_id, source_id, successor),
    ).fetchone()
    if row is None or not row["body"]:
        return {
            "kind": "re_review",
            "reason": f"revision {successor} is not stored, so there is nothing to "
                      "re-anchor to",
        }
    body = row["body"]
    at = body.find(quote) if quote else -1
    match = "exact" if at >= 0 else None
    if at < 0 and quote:
        # The words may be the same with the layout changed. Folding whitespace and
        # case is a real comparison of the text, not a similarity score: the folded
        # strings must *contain* one another, so a paraphrased revision still fails.
        folded_body = _normalized(body)
        folded_quote = _normalized(quote)
        at_folded = folded_body.find(folded_quote) if folded_quote else -1
        if at_folded >= 0:
            match = "normalized"
            at = _offset_in_original(body, at_folded)
    if at < 0:
        return {
            "kind": "re_review",
            "reason": f"the quoted words are not in revision {successor}; the source "
                      "was rewritten around this claim and it must be re-read",
        }
    passage = conn.execute(
        """SELECT passage_id, body FROM passages
           WHERE notebook_id = %s AND source_id = %s AND source_revision = %s
             AND char_start <= %s AND char_end >= %s AND deleted_at IS NULL
           ORDER BY char_start LIMIT 1""",
        (notebook_id, source_id, successor, at, at + len(quote or " ")),
    ).fetchone()
    if passage is None:
        return {
            "kind": "re_review",
            "reason": f"the words survive in revision {successor} but no passage "
                      "covers them; the source needs re-importing with its anchors",
        }
    return {
        "kind": "re_anchor",
        "match": match,
        "to_passage_id": str(passage["passage_id"]),
        "to_revision": successor,
        "to_quote": passage["body"],
        "reason": f"revision {successor} replaced the cited revision and still "
                  f"contains the quoted words ({match} match); re-anchor to it",
    }


def _offset_in_original(body: str, folded_index: int) -> int:
    """Map a folded-string index back to the original body, for the anchor search.

    Folding only removes runs of whitespace, so walking the original while counting
    folded characters lands on the original offset of a folded position. Used only
    to find which passage covers the words; the citation still names a passage.
    """
    folded = 0
    index = 0
    while index < len(body):
        if folded >= folded_index:
            return index
        if body[index].isspace():
            while index < len(body) and body[index].isspace():
                index += 1
            folded += 1
        else:
            index += 1
            folded += 1
    return len(body)


# --------------------------------------------------------------------------
# Protection: a local-only note
# --------------------------------------------------------------------------

def protection_of(conn: Connection, *, notebook_id: UUID,
                  node_id: UUID) -> dict[str, Any] | None:
    row = conn.execute(
        """SELECT reason, created_at FROM protected_notes
           WHERE notebook_id = %s AND node_id = %s""",
        (notebook_id, node_id),
    ).fetchone()
    if row is None:
        return None
    return {
        "protected": True,
        "reason": row["reason"],
        "since": row["created_at"].isoformat().replace("+00:00", "Z"),
        "note": "this note is local-only: it is never exported and no automated "
                "writer may replace its text",
    }


def protect_local_note(conn: Connection, *, notebook_id: UUID, branch_id: UUID,
                       node_id: UUID, reason: str) -> dict[str, Any]:
    """Record that a note is local-only, and refuse to protect what is not a note.

    The note must exist in this branch and must actually be a note. Protecting, say,
    a claim would withhold the evidence that makes it reviewable while leaving the
    claim visible, which is worse than either showing it or removing it. Protection
    is idempotent in the sense that matters: re-protecting keeps the first reason,
    because a second reason would let a later writer quietly rewrite why it is
    withheld.
    """
    if not str(reason).strip():
        raise invalid_operation("protecting a note needs a reason")
    head = conn.execute(
        """SELECT h.object_kind, v.data, v.epistemic_status
           FROM object_heads h
           JOIN object_versions v
             ON v.notebook_id = h.notebook_id AND v.branch_id = h.branch_id
            AND v.object_id = h.object_id AND v.revision = h.head_revision
           WHERE h.notebook_id = %s AND h.branch_id = %s AND h.object_id = %s
             AND h.tombstoned = false""",
        (notebook_id, branch_id, node_id),
    ).fetchone()
    if head is None or head["object_kind"] != "node":
        raise not_found("no such note in this branch")
    if head["data"].get("node_type") != "note":
        raise invalid_operation(
            f"only a note can be protected; {node_id} is a "
            f"{head['data'].get('node_type')}, and withholding it would hide the "
            "evidence a reader needs to review it")
    conn.execute(
        """INSERT INTO protected_notes (notebook_id, node_id, reason)
           VALUES (%s, %s, %s)
           ON CONFLICT (notebook_id, node_id) DO NOTHING""",
        (notebook_id, node_id, str(reason).strip()),
    )
    return protection_of(conn, notebook_id=notebook_id, node_id=node_id) or {}


def require_local_check(*, observation_kind: str, local_check: Any,
                        stance: str, actor_kind: str) -> dict[str, Any]:
    """Admission rules for a link's epistemic kind, in one place.

    Called from the write path before anything is stored, so the database's CHECK
    constraints are the second line and not the only one.
    """
    if observation_kind not in OBSERVATION_KINDS:
        raise invalid_operation("a link is either a reported assertion or a verified "
                                "local observation")
    if actor_kind == "worker" and observation_kind == "verified_local":
        raise invalid_operation(
            "a worker may not declare a verified local observation: a model's output "
            "is a report about a source, never this system's own check"
        )
    if observation_kind == "reported":
        if local_check is not None:
            raise invalid_operation(
                "a reported assertion carries no local check; recording one would "
                "let a reader mistake the source's claim for our inspection")
        return {}
    if not isinstance(local_check, dict):
        raise invalid_operation(
            "a verified local observation needs the record of the check that "
            "justifies it (method, checked_at, result)")
    missing = [field for field in ("method", "checked_at", "result")
               if not local_check.get(field)]
    if missing:
        raise invalid_operation(
            "a verified local observation is missing its check's "
            + ", ".join(sorted(missing)))
    result = str(local_check["result"])
    if result not in LOCAL_CHECK_RESULTS:
        raise invalid_operation("a local check records `confirmed` or `not_confirmed`")
    if stance == "supports" and result != "confirmed":
        raise invalid_operation(
            "a local check that did not confirm the claim cannot support it; record "
            "the contradictory finding with stance `contradicts`")
    return dict(local_check)


def dumps(value: Any) -> str | None:
    """jsonb payloads are stored as text through psycopg; None stays None."""
    return None if value is None else json.dumps(value, sort_keys=True)
