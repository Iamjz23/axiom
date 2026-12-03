"""HTTP routers for notebook creation, reads, event replay and command batches."""

from __future__ import annotations

from typing import Any
from uuid import UUID

from fastapi import APIRouter, Header, Query, Request, Response
from fastapi.responses import JSONResponse, StreamingResponse

from ..domain import commands as C
from ..domain.errors import cursor_expired, invalid_request
from ..domain.errors import not_found as not_found_error
from ..storage import writer
from ..storage.access import require_notebook
from ..storage.snapshots import build_snapshot
from . import events as replay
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
    """The authoritative read: rows and `seq` come from one database snapshot."""
    nid = _notebook_uuid(notebook_id)
    with ctx.db.snapshot() as conn:
        require_notebook(conn, nid, principal)
        return build_snapshot(conn, nid)


@router.get("/notebooks/{notebook_id}/events")
def get_events(notebook_id: str, principal: PrincipalDep, ctx: Context,
               after: int = Query(default=0, ge=0)):
    """A JSON replay page. Same cursor rules as the SSE route, without a socket."""
    nid = _notebook_uuid(notebook_id)
    with ctx.db.connection() as conn:
        require_notebook(conn, nid, principal)
        replay.require_resumable(conn, nid, after)
        page = replay.read_page(conn, nid, after)
    return {"schema_version": 1, "notebook_id": str(nid),
            "head_seq": page.head_seq, "events": page.events}


def _cursor_from(after: str | None, last_event_id: str | None) -> int:
    """Last-Event-ID wins: a browser's native reconnect sends the last id it saw.

    The contract makes it an explicit header so a resuming client never has to
    repeat the query parameter, and requires a cursor on every handshake rather
    than defaulting to 0 (which would silently replay from the beginning).
    """
    raw = last_event_id if last_event_id is not None else after
    if raw is None:
        raise invalid_request("a cursor is required: send after or Last-Event-ID")
    if not raw.isdigit():
        raise invalid_request("cursor must be a non-negative decimal sequence")
    return int(raw)


@router.get("/notebooks/{notebook_id}/stream")
async def stream_events(notebook_id: str, request: Request, principal: PrincipalDep,
                        ctx: Context, after: str | None = Query(default=None),
                        last_event_id: str | None = Header(
                            default=None, alias="Last-Event-ID")):
    """Same-origin authenticated SSE. Durable events consume seq; nothing else does.

    The cursor is checked before a single header is written: one below the
    retention floor gets 410 + snapshot guidance instead of a stream that starts
    from zero and silently loses the client's real position.
    """
    nid = _notebook_uuid(notebook_id)
    cursor = _cursor_from(after, last_event_id)

    def authorize() -> int:
        with ctx.db.connection() as conn:
            require_notebook(conn, nid, principal)
            return replay.require_resumable(conn, nid, cursor)

    head = authorize()

    def load(after_seq: int) -> tuple[list[dict], int]:
        with ctx.db.connection() as conn:
            page = replay.read_page(conn, nid, after_seq)
            # Retention can move while a stream is open. Close so the next
            # handshake answers 410 instead of serving a hole.
            if after_seq < page.head_seq and after_seq + 1 < page.retained_from_seq:
                raise cursor_expired(str(nid), after_seq, page.retained_from_seq,
                                     page.head_seq)
            return page.events, page.head_seq

    def load_progress() -> dict:
        with ctx.db.connection() as conn:
            return replay.progress_snapshot(conn, nid)

    async def generator():
        async for frame in replay.replay_frames(
            after=cursor, load=load, notebook_id=str(nid),
            load_progress=load_progress,
            is_disconnected=request.is_disconnected,
        ):
            yield frame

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
