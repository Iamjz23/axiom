"""Session-bound authentication and CSRF enforcement for the browser client.

The hosted beta uses a secure HttpOnly cookie plus a session-bound CSRF token.
The development identity fixture is explicitly opt-in and isolated to the
development environment; it exists so CI and local runs need no provider.
"""

from __future__ import annotations

from dataclasses import dataclass
from typing import Annotated
from uuid import UUID

from fastapi import Depends, Header, Request
from psycopg import Connection

from ..config import Settings
from ..domain.errors import forbidden, unauthenticated
from ..storage.access import Principal, create_session, ensure_user, resolve_session
from ..storage.db import Database

SESSION_COOKIE = "axiom_session"


@dataclass
class AppContext:
    settings: Settings
    db: Database


def get_context(request: Request) -> AppContext:
    return request.app.state.context


Context = Annotated[AppContext, Depends(get_context)]


def current_principal(request: Request, ctx: Context) -> Principal:
    with ctx.db.connection() as conn:
        return resolve_session(conn, request.cookies.get(SESSION_COOKIE))


PrincipalDep = Annotated[Principal, Depends(current_principal)]


def require_csrf(
    ctx: Context,
    principal: PrincipalDep,
    x_csrf_token: Annotated[str | None, Header(alias="X-CSRF-Token")] = None,
) -> Principal:
    from ..storage.access import verify_csrf

    verify_csrf(principal, x_csrf_token)
    return principal


MutationPrincipal = Annotated[Principal, Depends(require_csrf)]


def require_owner_of_worker(ctx: AppContext, supplied: str | None) -> str:
    """Worker calls carry a separate credential, never a user session."""
    if not ctx.settings.worker_token:
        raise forbidden("worker access is not configured")
    if not supplied or supplied != ctx.settings.worker_token:
        raise forbidden("worker credential rejected")
    return "worker"


def dev_sign_in(ctx: AppContext, handle: str, display_name: str | None = None) -> dict:
    if not ctx.settings.dev_auth_enabled:
        raise forbidden("development identity fixture is disabled")
    with ctx.db.transaction() as conn:
        principal = ensure_user(conn, handle, display_name)
        session_id, csrf = create_session(conn, principal.user_id,
                                          ctx.settings.session_ttl_seconds)
    return {
        "session_id": str(session_id),
        "csrf_token": csrf,
        "user": {
            "user_id": str(principal.user_id),
            "handle": principal.handle,
            "display_name": principal.display_name,
        },
    }


def issue_session_for(conn: Connection, user_id: UUID, ttl_seconds: int) -> tuple[UUID, str]:
    return create_session(conn, user_id, ttl_seconds)


def reject_unauthenticated() -> None:
    raise unauthenticated()
