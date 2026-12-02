"""HTTP routers for notebook creation, reads, event replay and command batches."""

from __future__ import annotations

import asyncio
import json
from typing import Any
from uuid import UUID

from fastapi import APIRouter, Query, Request, Response
from fastapi.responses import JSONResponse, StreamingResponse
from psycopg.rows import dict_row

from ..domain import commands as C
from ..domain.errors import invalid_request
from ..domain.errors import not_found as not_found_error
from ..storage import writer
from ..storage.access import require_notebook
from ..storage.projection import branch_state, run_row
from .auth import Context, MutationPrincipal, PrincipalDep, dev_sign_in

router = APIRouter(prefix="/v1")


# --------------------------------------------------------------------------
# Development identity fixture (never enabled in a hosted environment)
# --------------------------------------------------------------------------

@router.post("/dev/session")
def dev_session(payload: dict[str, Any], ctx: Context, response: Response):
    handle = str(payload.get("handle") or "").strip()
    if not handle:
        raise invalid_request("handle is required")
    result = dev_sign_in(ctx, handle, payload.get("display_name"))
    response.set_cookie(
        "axiom_session",
        result["session_id"],
        httponly=True,
        samesite="lax",
        secure=False,
        max_age=ctx.settings.session_ttl_seconds,
        path="/",
    )
    return {"schema_version": 1, "csrf_token": result["csrf_token"],
            "user": result["user"]}


@router.get("/me")
def me(principal: PrincipalDep):
    # The CSRF token is re-issued with the session so a page reload can still
    # mutate: the cookie proves identity, this token proves intent. It is bound
    # to the session row, not regenerated per read.
    return {
        "user": {"user_id": str(principal.user_id), "handle": principal.handle,
                 "display_name": principal.display_name},
        "csrf_token": principal.csrf_token,
    }


@router.get("/provider-status")
def provider_status(ctx: Context):
    return {"schema_version": 1, **ctx.settings.provider_status()}


# --------------------------------------------------------------------------
# Notebooks
# --------------------------------------------------------------------------

@router.get("/notebooks")
def list_notebooks(principal: PrincipalDep, ctx: Context,
                   cursor: str | None = None,
                   limit: int = Query(default=25, ge=1, le=100)):
    offset = 0
    if cursor:
        try:
            offset = int(cursor)
        except ValueError as exc:
            raise invalid_request("cursor is opaque; pass the value returned") from exc
    with ctx.db.connection() as conn:
        rows = conn.execute(
            """SELECT n.notebook_id, n.title, n.updated_at
               FROM notebooks n
               JOIN notebook_access a ON a.notebook_id = n.notebook_id
               WHERE a.user_id = %s AND a.revoked_at IS NULL AND n.deletion_state = 'active'
               ORDER BY n.updated_at DESC, n.notebook_id
               LIMIT %s OFFSET %s""",
            (principal.user_id, limit + 1, offset),
        ).fetchall()
    items = rows[:limit]
    next_cursor = str(offset + limit) if len(rows) > limit else None
    return {"items": [
        {"notebook_id": str(r["notebook_id"]), "title": r["title"],
         "updated_at": r["updated_at"].isoformat().replace("+00:00", "Z")}
        for r in items
    ], "next_cursor": next_cursor}


@router.post("/notebooks", status_code=201)
def create_notebook(payload: dict[str, Any], principal: MutationPrincipal, ctx: Context):
    try:
        notebook_id = UUID(str(payload.get("notebook_id")))
    except (ValueError, TypeError) as exc:
        raise invalid_request("notebook_id must be a client-generated UUID") from exc
    title = str(payload.get("title") or "").strip()
    if not 1 <= len(title) <= 240:
        raise invalid_request("title must be 1..240 characters")
    if payload.get("schema_version") != 1:
        raise invalid_request("schema_version must be 1")
    with ctx.db.transaction() as conn:
        result = writer.create_notebook(conn, notebook_id=notebook_id,
                                        owner_id=principal.user_id, title=title)
    body = {k: result[k] for k in ("schema_version", "notebook_id", "branch_id", "seq")}
    return JSONResponse(body, status_code=200 if result.get("replayed") else 201)


def _notebook_uuid(raw: str) -> UUID:
    try:
        return UUID(raw)
    except ValueError as exc:
        raise not_found_error() from exc


@router.get("/notebooks/{notebook_id}/snapshot")
def get_snapshot(notebook_id: str, principal: PrincipalDep, ctx: Context):
    nid = _notebook_uuid(notebook_id)
    with ctx.db.connection() as conn:
        summary = require_notebook(conn, nid, principal)
        seq = int(summary["head_seq"])
        branches = conn.execute(
            "SELECT branch_id FROM branches WHERE notebook_id = %s ORDER BY created_seq, branch_id",
            (nid,),
        ).fetchall()
        states = [branch_state(conn, nid, b["branch_id"], seq) for b in branches]
        runs = conn.execute(
            "SELECT * FROM runs WHERE notebook_id = %s ORDER BY created_at, run_id", (nid,)
        ).fetchall() if _has_runs_table(conn) else []
    return {
        "schema_version": 1,
        "notebook_id": str(nid),
        "title": summary["title"],
        "seq": seq,
        "branches": states,
        "runs": [run_row(r) for r in runs],
    }


def _has_runs_table(conn) -> bool:
    return conn.execute("SELECT to_regclass('public.runs') AS t").fetchone()["t"] is not None


@router.get("/notebooks/{notebook_id}/events")
def get_events(notebook_id: str, principal: PrincipalDep, ctx: Context,
               after: int = Query(default=0, ge=0)):
    nid = _notebook_uuid(notebook_id)
    with ctx.db.connection() as conn:
        summary = require_notebook(conn, nid, principal)
        if after > int(summary["head_seq"]):
            raise invalid_request("cursor is ahead of the notebook head")
        events = _events_since(conn, nid, after)
    return {"schema_version": 1, "notebook_id": str(nid),
            "head_seq": int(summary["head_seq"]), "events": events}


def _events_since(conn, notebook_id: UUID, after: int, limit: int = 500) -> list[dict]:
    rows = conn.execute(
        """SELECT * FROM notebook_events WHERE notebook_id = %s AND seq > %s
           ORDER BY seq LIMIT %s""",
        (notebook_id, after, limit),
    ).fetchall()
    return [_event_json(r) for r in rows]


def _event_json(row: dict[str, Any]) -> dict[str, Any]:
    return {
        "schema_version": 1,
        "notebook_id": str(row["notebook_id"]),
        "branch_id": str(row["branch_id"]),
        "seq": int(row["seq"]),
        "event_kind": row["event_kind"],
        "command_id": str(row["command_id"]) if row["command_id"] else None,
        "run_id": str(row["run_id"]) if row["run_id"] else None,
        "actor_kind": row["actor_kind"],
        "actor_id": str(row["actor_id"]),
        "recorded_at": row["recorded_at"].isoformat().replace("+00:00", "Z"),
        "changes": row["changes"],
    }


@router.get("/notebooks/{notebook_id}/stream")
async def stream_events(notebook_id: str, request: Request, principal: PrincipalDep,
                        ctx: Context, after: int = Query(default=0, ge=0)):
    """Same-origin authenticated SSE. Sequence numbers are durable; heartbeats are not."""
    nid = _notebook_uuid(notebook_id)

    def authorize() -> int:
        with ctx.db.connection() as conn:
            summary = require_notebook(conn, nid, principal)
            return int(summary["head_seq"])

    head = authorize()

    async def generator():
        cursor = after
        idle = 0.0
        while True:
            if await request.is_disconnected():
                break
            with ctx.db.connection() as conn:
                events = _events_since(conn, nid, cursor)
            if events:
                for event in events:
                    cursor = event["seq"]
                    yield f"id: {cursor}\nevent: notebook\ndata: {json.dumps(event)}\n\n"
                idle = 0.0
            else:
                idle += 0.25
                if idle >= 15:
                    idle = 0.0
                    yield ": heartbeat\n\n"
            await asyncio.sleep(0.25)

    return StreamingResponse(generator(), media_type="text/event-stream",
                             headers={"Cache-Control": "no-store",
                                      "X-Accel-Buffering": "no",
                                      "X-Notebook-Seq": str(head)})


@router.post("/notebooks/{notebook_id}/commands", status_code=200)
def post_command(notebook_id: str, payload: dict[str, Any],
                 principal: MutationPrincipal, ctx: Context):
    nid = _notebook_uuid(notebook_id)
    envelope = C.parse_envelope(payload)
    with ctx.db.transaction() as conn:
        summary = require_notebook(conn, nid, principal, minimum="editor")
        if int(summary["head_seq"]) < 0:  # pragma: no cover - guard against corruption
            raise not_found_error()
        receipt = writer.commit_command(conn, notebook_id=nid,
                                        principal_id=principal.user_id,
                                        actor_kind="owner", envelope=envelope)
    return {k: receipt[k] for k in
            ("schema_version", "notebook_id", "branch_id", "command_id", "seq")}
