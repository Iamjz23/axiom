"""Source routes: list, search, inspect a passage, and read claim evidence."""

from __future__ import annotations

import re
from datetime import datetime
from typing import Any
from uuid import UUID

from fastapi import APIRouter, Query

from ..domain.errors import invalid_request, not_found
from ..research.discover import (
    DiscoveryPolicy,
    latest_coverage_log,
    run_discovery,
)
from ..research.evidence import claim_evidence_view, explain_absence, link_evidence
from ..research.grounding import protect_local_note
from ..research.passage_search import search_passages
from ..research.seed_packet import (
    attach_accounting_packet,
    attach_grounding_packet,
    packet_source_count,
    seeding_packet_count,
)
from ..research.sources import resolve_passage
from ..retrieval.search import retrieve
from ..storage.access import require_notebook
from .auth import Context, MutationPrincipal, PrincipalDep
from .routes_notebooks import _notebook_uuid

router = APIRouter(prefix="/v1/notebooks/{notebook_id}")


def _uuid(raw: str) -> UUID:
    try:
        return UUID(str(raw))
    except ValueError as exc:
        raise not_found() from exc


@router.get("/sources")
def list_sources(notebook_id: str, principal: PrincipalDep, ctx: Context):
    """The current revision of every source this notebook can read.

    Deleted sources are absent (they are gone, not merely old). A source whose
    latest revision is superseded still has a newer one and reports that newer one,
    with `status` saying whether it is currently readable.
    """
    nid = _notebook_uuid(notebook_id)
    with ctx.db.connection() as conn:
        require_notebook(conn, nid, principal)
        rows = conn.execute(
            """SELECT DISTINCT ON (v.source_id)
                      v.source_id, v.source_revision, v.title, v.origin, v.author,
                      v.rights, v.synthetic, v.jurisdiction, v.digest, v.captured_at,
                      v.published_at, v.lifecycle, v.lifecycle_reason, v.status,
                      v.superseded_by,
                      (SELECT count(*) FROM passages p
                        WHERE p.notebook_id = v.notebook_id AND p.source_id = v.source_id
                          AND p.source_revision = v.source_revision
                          AND p.deleted_at IS NULL) AS passage_count
               FROM source_versions v
               JOIN sources s ON s.notebook_id = v.notebook_id
                 AND s.source_id = v.source_id
               WHERE v.notebook_id = %s AND v.deleted_at IS NULL AND s.deleted_at IS NULL
               ORDER BY v.source_id, v.source_revision DESC""",
            (nid,),
        ).fetchall()
    return {"items": [{
        "source_id": str(r["source_id"]),
        "revision": r["source_revision"],
        "title": r["title"],
        "origin": r["origin"],
        "author": r["author"],
        "rights": r["rights"],
        "synthetic": r["synthetic"],
        "jurisdiction": r["jurisdiction"],
        "digest": r["digest"],
        "passage_count": r["passage_count"],
        "captured_at": r["captured_at"].isoformat().replace("+00:00", "Z"),
        "published_at": (r["published_at"].isoformat().replace("+00:00", "Z")
                         if r["published_at"] else None),
        "status": r["status"],
        "lifecycle_reason": r["lifecycle_reason"],
        "superseded_by": r["superseded_by"],
    } for r in rows]}


@router.get("/search")
def search(notebook_id: str, principal: PrincipalDep, ctx: Context,
           q: str = Query(min_length=1, max_length=400),
           limit: int = Query(default=5, ge=1, le=30)):
    nid = _notebook_uuid(notebook_id)
    with ctx.db.connection() as conn:
        require_notebook(conn, nid, principal)
        hits = search_passages(conn, notebook_id=nid, query=q, limit=limit)
    return {"query": q, "items": [
        {"passage_id": h.passage_id, "source_id": h.source_id,
         "source_revision": h.source_revision, "title": h.title, "quote": h.quote,
         "locator": h.locator, "matched_terms": h.matched_terms,
         "rights": h.rights, "synthetic": h.synthetic, "lifecycle": h.lifecycle}
        for h in hits
    ], "omitted": 0}


@router.get("/retrieval")
def retrieval(notebook_id: str, principal: PrincipalDep, ctx: Context,
              q: str | None = Query(default=None, max_length=400),
              branch: str | None = Query(default=None),
              seed: str | None = Query(default=None),
              as_of: str | None = Query(default=None),
              as_of_seq: int | None = Query(default=None, ge=0),
              limit: int = Query(default=8, ge=1, le=40),
              budget_chars: int = Query(default=4000, ge=80, le=20000),
              max_depth: int = Query(default=2, ge=1, le=4),
              max_nodes: int = Query(default=12, ge=1, le=48),
              max_item_chars: int = Query(default=600, ge=80, le=4000)):
    """Scoped retrieval: ranked passages plus the typed graph around a seed node.

    The scope is decided in SQL, in the same statement that ranks — see
    `retrieval/search.py`. What arrives here is one question and one answer, never
    a ranked list somebody else filtered afterwards.

    An empty answer carries `status` and `unsupported_reason`, so "we searched and
    found nothing", "there is no evidence here at all" and "your query held no
    searchable words" stay distinguishable.
    """
    nid = _notebook_uuid(notebook_id)
    cut_at: datetime | None = None
    if as_of:
        try:
            cut_at = datetime.fromisoformat(as_of.replace("Z", "+00:00"))
        except ValueError as exc:
            raise invalid_request(
                "as_of must be an ISO-8601 timestamp, e.g. 2026-03-02T09:00:00Z"
            ) from exc
        if cut_at.tzinfo is None:
            raise invalid_request("as_of must carry a timezone offset (use Z for UTC)")
    if not q and not seed:
        raise invalid_request("retrieval needs q, seed, or both")
    with ctx.db.connection() as conn:
        require_notebook(conn, nid, principal)
        return retrieve(
            conn, notebook_id=nid, principal_id=principal.user_id,
            branch_id=_uuid(branch) if branch else None,
            query=q, seed_node_id=_uuid(seed) if seed else None,
            as_of=cut_at, as_of_seq=as_of_seq, limit=limit,
            context_budget_chars=budget_chars, max_depth=max_depth,
            max_nodes=max_nodes, max_item_chars=max_item_chars,
        )


@router.get("/passages/{passage_id}")
def get_passage(notebook_id: str, passage_id: str, principal: PrincipalDep,
                ctx: Context):
    """Open one passage by id, at the exact revision its citation names.

    A superseded revision still opens — a claim pinned to it must be checkable —
    but a refusal says which condition stopped it: `rights_revoked`,
    `source_unavailable` or `source_deleted`.
    """
    nid = _notebook_uuid(notebook_id)
    with ctx.db.connection() as conn:
        require_notebook(conn, nid, principal)
        try:
            passage = resolve_passage(conn, notebook_id=nid, passage_id=_uuid(passage_id))
        except Exception as exc:
            reason = explain_absence(conn, notebook_id=nid, passage_id=passage_id)
            raise not_found(f"passage unavailable ({reason})") from exc
    return {
        "passage_id": str(passage["passage_id"]),
        "quote": passage["body"],
        "locator": passage["locator"],
        "source": {
            "source_id": str(passage["source_id"]),
            "revision": passage["source_revision"],
            "title": passage["title"],
            "origin": passage["origin"],
            "author": passage["author"],
            "rights": passage["rights"],
            "synthetic": passage["synthetic"],
            "jurisdiction": passage["jurisdiction"],
            "digest": passage["digest"],
            "published_at": (passage["published_at"].isoformat().replace("+00:00", "Z")
                             if passage["published_at"] else None),
            "captured_at": passage["captured_at"].isoformat().replace("+00:00", "Z"),
            "lifecycle": passage["lifecycle"],
            "superseded_by": passage["superseded_by"],
            "lifecycle_reason": passage["lifecycle_reason"],
        },
    }


@router.get("/nodes/{node_id}/evidence")
def node_evidence(notebook_id: str, node_id: str, principal: PrincipalDep,
                  ctx: Context, branch: str | None = None,
                  revision: int | None = None):
    """The evidence inspector: span, scope, epistemic kind, lineage, dissent."""
    nid = _notebook_uuid(notebook_id)
    if not branch:
        raise invalid_request("branch is required to resolve evidence")
    with ctx.db.transaction() as conn:
        require_notebook(conn, nid, principal)
        view = claim_evidence_view(conn, notebook_id=nid, branch_id=_uuid(branch),
                                   node_id=_uuid(node_id), revision=revision)
    return view


@router.post("/nodes/{node_id}/evidence", status_code=201)
def attach_claim_evidence(notebook_id: str, node_id: str, payload: dict[str, Any],
                          principal: MutationPrincipal, ctx: Context):
    """Attach support, contradiction or background links to a claim revision.

    An explicit attach step, because adding dissent is not editing the claim: a
    reader must be able to put a contradicting passage against a revision without
    rewriting the words it contradicts. Each link declares whether it is a source's
    reported assertion or a verified local observation, and the second is refused
    without the record of the check that justifies it.
    """
    nid = _notebook_uuid(notebook_id)
    branch = str(payload.get("branch_id") or "").strip()
    if not branch:
        raise invalid_request("branch_id is required to attach evidence")
    links = payload.get("links")
    if not isinstance(links, list) or not links:
        raise invalid_request("links must be a non-empty list")
    revision = payload.get("claim_revision")
    if not isinstance(revision, int) or revision < 1:
        raise invalid_request("claim_revision must be a positive integer")
    with ctx.db.transaction() as conn:
        require_notebook(conn, nid, principal, minimum="editor")
        view = link_evidence(conn, notebook_id=nid, branch_id=_uuid(branch),
                             node_id=_uuid(node_id), claim_revision=revision,
                             links=[link for link in links if isinstance(link, dict)])
    return view


@router.post("/nodes/{node_id}/protection", status_code=201)
def protect_note(notebook_id: str, node_id: str, payload: dict[str, Any],
                 principal: MutationPrincipal, ctx: Context):
    """Mark a note local-only: never exported, never rewritten by an automated writer.

    Protection is a fact about the note, recorded once, with the reason. It is not
    a patch field, because the frozen node contract has no such field and adding one
    would change the wire shape of every node for a single flag.
    """
    nid = _notebook_uuid(notebook_id)
    branch = str(payload.get("branch_id") or "").strip()
    reason = str(payload.get("reason") or "").strip()
    if not branch:
        raise invalid_request("branch_id is required to protect a note")
    if not reason:
        raise invalid_request("protecting a note needs a reason; the reader has to "
                             "know why it is withheld")
    with ctx.db.transaction() as conn:
        require_notebook(conn, nid, principal, minimum="editor")
        protection = protect_local_note(conn, notebook_id=nid, branch_id=_uuid(branch),
                                        node_id=_uuid(node_id), reason=reason)
    return protection


@router.get("/discovery")
def get_discovery(notebook_id: str, principal: PrincipalDep, ctx: Context):
    """The most recent coverage log, read from storage.

    No run happens on a GET: a read must never retrieve anything. `empty` says
    the notebook has no discovery log yet, which is different from a log that
    recorded no sources — the second has a gap table and this does not.
    """
    nid = _notebook_uuid(notebook_id)
    with ctx.db.connection() as conn:
        require_notebook(conn, nid, principal)
        log = latest_coverage_log(conn, notebook_id=nid)
    if log is None:
        return {"schema_version": 1, "status": "empty", "log": None}
    return {"schema_version": 1, "status": "ok", **log}


@router.post("/discovery", status_code=201)
def start_discovery(notebook_id: str, payload: dict[str, Any],
                    principal: MutationPrincipal, ctx: Context):
    """Run one bounded discovery for a topic and return its coverage log.

    `mode` defaults to `local_only`, which is the mode that makes no outbound
    request at all: a caller has to ask for `network` explicitly, and in this
    build that request is refused because there is no live search provider. The
    refusal is a 503 with a reason, never an empty result — an empty result would
    read as "the web has nothing", which is the one thing this run cannot say.

    `denied_origins` is a per-run rights decision, applied before a request is
    made, and a denied origin lands in the gap log rather than vanishing.
    """
    nid = _notebook_uuid(notebook_id)
    topic = str(payload.get("topic") or "").strip()
    if not topic:
        raise invalid_request("a discovery run needs a topic")
    mode = str(payload.get("mode") or "local_only").strip().lower()
    origins = payload.get("denied_origins")
    if origins is not None and not isinstance(origins, list):
        raise invalid_request("denied_origins must be a list of host names")
    policy = DiscoveryPolicy(
        mode=mode,
        denied_origins=tuple(
            re.sub(r"^[a-z]+://", "", str(item).strip()).split("/", 1)[0].lower()
            for item in (origins or []) if str(item).strip()),
        max_results=int(payload.get("max_results") or 8),
    )
    with ctx.db.transaction() as conn:
        require_notebook(conn, nid, principal, minimum="editor")
        run = run_discovery(conn, notebook_id=nid, topic=topic, policy=policy)
    return run.to_payload()


@router.post("/sources/packet", status_code=201)
def attach_packet(notebook_id: str, payload: dict[str, Any],
                  principal: MutationPrincipal, ctx: Context):
    """Attach the reference source packet to this notebook.

    This is the explicit evidence step for a notebook started from a word: the
    topic is saved the moment it is typed, and authorized material arrives only
    when the user asks for it. Without this, a notebook created in the product
    has no passages, so every claim would be unsupported by construction.

    Idempotent: re-attaching imports nothing twice, because source versions are
    content-addressed and passage ids derive from source key and character range.
    """
    nid = _notebook_uuid(notebook_id)
    packet = str(payload.get("packet") or "").strip()
    if packet not in ("accounting-reference-v1", "grounding-adversarial-v1"):
        raise invalid_request(
            "packet must be accounting-reference-v1 or grounding-adversarial-v1; "
            "other packets need their own rights and locator review before import"
        )
    with ctx.db.transaction() as conn:
        require_notebook(conn, nid, principal, minimum="editor")
        if packet == "grounding-adversarial-v1":
            before = seeding_packet_count(conn, nid)
            attached = attach_grounding_packet(conn, nid)
            after = seeding_packet_count(conn, nid)
            passage_count = sum(len(s["passages"]) for s in attached["sources"])
        else:
            before = packet_source_count(conn, nid)
            attached = attach_accounting_packet(conn, nid)
            after = packet_source_count(conn, nid)
            passage_count = sum(len(s["passages"]) for s in attached["sources"])
    return {
        "schema_version": 1,
        "notebook_id": str(nid),
        "packet": packet,
        "imported": after > before,
        "source_count": after,
        "passage_count": passage_count,
        "sources": attached["sources"],
    }
