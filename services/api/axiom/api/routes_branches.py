"""Branch, proposal and history routes."""

from __future__ import annotations

from typing import Any
from uuid import UUID, uuid4

from fastapi import APIRouter, Query

from ..domain.errors import invalid_request, not_found
from ..notebooks.branches import compare_branches, fork_branch, list_branches
from ..storage.access import require_notebook
from .auth import Context, MutationPrincipal, PrincipalDep
from .routes_notebooks import _notebook_uuid

router = APIRouter(prefix="/v1/notebooks/{notebook_id}")


def _uuid(raw: str) -> UUID:
    try:
        return UUID(str(raw))
    except ValueError as exc:
        raise not_found() from exc


@router.get("/branches")
def get_branches(notebook_id: str, principal: PrincipalDep, ctx: Context):
    nid = _notebook_uuid(notebook_id)
    with ctx.db.connection() as conn:
        require_notebook(conn, nid, principal)
        items = list_branches(conn, notebook_id=nid)
    return {"items": items}


@router.post("/branches")
def post_branch(notebook_id: str, payload: dict[str, Any],
                principal: MutationPrincipal, ctx: Context):
    nid = _notebook_uuid(notebook_id)
    branch_id = _uuid(payload.get("branch_id"))
    new_branch_id = _uuid(payload.get("new_branch_id"))
    name = str(payload.get("name") or "").strip()
    base_seq = int(payload.get("base_seq") or 0)
    if not name:
        raise invalid_request("a fork needs a name")
    with ctx.db.transaction() as conn:
        require_notebook(conn, nid, principal, minimum="editor")
        receipt = fork_branch(conn, notebook_id=nid, branch_id=branch_id,
                              new_branch_id=new_branch_id, name=name,
                              base_seq=base_seq, actor_id=principal.user_id,
                              command_id=_uuid(payload.get("command_id")))
    return {**receipt, "new_branch_id": str(new_branch_id)}


@router.get("/compare")
def compare(notebook_id: str, principal: PrincipalDep, ctx: Context,
            left: str = Query(), right: str = Query()):
    nid = _notebook_uuid(notebook_id)
    with ctx.db.connection() as conn:
        require_notebook(conn, nid, principal)
        diff = compare_branches(conn, notebook_id=nid, left=_uuid(left),
                                right=_uuid(right))
    return diff


@router.get("/history")
def history(notebook_id: str, principal: PrincipalDep, ctx: Context,
            branch: str | None = None, node: str | None = None,
            limit: int = Query(default=50, ge=1, le=200)):
    """Every revision of an object, newest first, with actor and reason."""
    nid = _notebook_uuid(notebook_id)
    with ctx.db.connection() as conn:
        require_notebook(conn, nid, principal)
        params: list[Any] = [nid]
        sql = ("SELECT object_id, branch_id, revision, object_kind, data, "
               "epistemic_status, actor_id, actor_kind, origin, reason, committed_seq, "
               "command_id, recorded_at FROM object_versions WHERE notebook_id = %s")
        if branch:
            sql += " AND branch_id = %s"
            params.append(_uuid(branch))
        if node:
            sql += " AND object_id = %s"
            params.append(_uuid(node))
        sql += " ORDER BY committed_seq DESC, object_id, revision DESC LIMIT %s"
        params.append(limit)
        rows = conn.execute(sql, params).fetchall()
    return {"items": [{
        "object_id": str(r["object_id"]), "branch_id": str(r["branch_id"]),
        "revision": r["revision"], "object_kind": r["object_kind"],
        "title": r["data"].get("title"),
        "epistemic_status": r["epistemic_status"],
        "actor_kind": r["actor_kind"], "actor_id": str(r["actor_id"]),
        "origin": r["origin"], "reason": r["reason"], "seq": int(r["committed_seq"]),
        # The command that produced this revision. Undo takes this id, so without
        # it the history surface cannot offer a working undo at all.
        "command_id": str(r["command_id"]) if r["command_id"] else None,
        "recorded_at": r["recorded_at"].isoformat().replace("+00:00", "Z"),
    } for r in rows]}


@router.get("/proposals")
def proposals(notebook_id: str, principal: PrincipalDep, ctx: Context,
              status: str = Query(default="open")):
    nid = _notebook_uuid(notebook_id)
    with ctx.db.connection() as conn:
        require_notebook(conn, nid, principal)
        rows = conn.execute(
            """SELECT * FROM (
                 SELECT DISTINCT ON (object_id) object_id, branch_id, revision, data,
                        epistemic_status, actor_id, actor_kind, recorded_at
                 FROM object_versions
                 WHERE notebook_id = %s AND object_kind = 'proposal'
                 ORDER BY object_id, revision DESC) latest
               WHERE data->>'status' = %s
               ORDER BY recorded_at DESC""",
            (nid, status),
        ).fetchall()
    return {"items": [{
        "proposal_id": str(r["object_id"]), "branch_id": str(r["branch_id"]),
        "node_id": r["data"]["node_id"],
        "target_revision": r["data"]["target_revision"],
        "patch": r["data"]["patch"], "rationale": r["data"]["rationale"],
        "status": r["data"]["status"],
        "actor_kind": r["actor_kind"], "actor_id": str(r["actor_id"]),
        "recorded_at": r["recorded_at"].isoformat().replace("+00:00", "Z"),
    } for r in rows]}
