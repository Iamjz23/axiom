"""Source routes: list, search, inspect a passage, and read claim evidence."""

from __future__ import annotations

from typing import Any
from uuid import UUID

from fastapi import APIRouter, Query

from ..domain.errors import invalid_request, not_found
from ..research.evidence import claim_evidence_view, explain_absence
from ..research.passage_search import search_passages
from ..research.sources import resolve_passage
from ..storage.access import require_notebook
from .auth import Context, PrincipalDep
from .routes_notebooks import _notebook_uuid

router = APIRouter(prefix="/v1/notebooks/{notebook_id}")


def _uuid(raw: str) -> UUID:
    try:
        return UUID(str(raw))
    except ValueError as exc:
        raise not_found() from exc


@router.get("/sources")
def list_sources(notebook_id: str, principal: PrincipalDep, ctx: Context):
    nid = _notebook_uuid(notebook_id)
    with ctx.db.connection() as conn:
        require_notebook(conn, nid, principal)
        rows = conn.execute(
            """SELECT DISTINCT ON (v.source_id)
                      v.source_id, v.source_revision, v.title, v.origin, v.rights,
                      v.synthetic, v.jurisdiction, v.digest, v.captured_at,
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
        "rights": r["rights"],
        "synthetic": r["synthetic"],
        "jurisdiction": r["jurisdiction"],
        "digest": r["digest"],
        "passage_count": r["passage_count"],
        "captured_at": r["captured_at"].isoformat().replace("+00:00", "Z"),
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
         "rights": h.rights, "synthetic": h.synthetic}
        for h in hits
    ], "omitted": 0}


@router.get("/passages/{passage_id}")
def get_passage(notebook_id: str, passage_id: str, principal: PrincipalDep,
                ctx: Context):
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
            "rights": passage["rights"],
            "synthetic": passage["synthetic"],
            "jurisdiction": passage["jurisdiction"],
            "digest": passage["digest"],
        },
    }


@router.get("/nodes/{node_id}/evidence")
def node_evidence(notebook_id: str, node_id: str, principal: PrincipalDep,
                  ctx: Context, branch: str | None = None,
                  revision: int | None = None):
    nid = _notebook_uuid(notebook_id)
    if not branch:
        raise invalid_request("branch is required to resolve evidence")
    with ctx.db.transaction() as conn:
        require_notebook(conn, nid, principal)
        view = claim_evidence_view(conn, notebook_id=nid, branch_id=_uuid(branch),
                                   node_id=_uuid(node_id), revision=revision)
    return view
