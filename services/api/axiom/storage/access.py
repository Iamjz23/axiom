"""Notebook access and session resolution.

Permissions are resolved server-side from the session cookie; nothing in the
request body can raise a caller's scope. A worker acts under a run grant that
is checked at dispatch and again at commit.
"""

from __future__ import annotations

import hashlib
import secrets
from dataclasses import dataclass
from datetime import datetime, timedelta, timezone
from typing import Any
from uuid import UUID, uuid4

from psycopg import Connection

from ..domain.errors import forbidden, not_found, unauthenticated

ROLE_RANK = {"viewer": 1, "editor": 2, "owner": 3}


@dataclass(frozen=True)
class Principal:
    user_id: UUID
    handle: str
    display_name: str
    session_id: UUID | None = None
    csrf_token: str | None = None

    @property
    def actor_kind(self) -> str:
        return "owner"


def _now() -> datetime:
    return datetime.now(timezone.utc)


def ensure_user(conn: Connection, handle: str, display_name: str | None = None,
                user_id: UUID | None = None) -> Principal:
    """Development identity fixture: idempotent user provisioning by handle."""
    row = conn.execute(
        "SELECT user_id, handle, display_name FROM users WHERE handle = %s", (handle,)
    ).fetchone()
    if row:
        return Principal(row["user_id"], row["handle"], row["display_name"])
    uid = user_id or uuid4()
    conn.execute(
        "INSERT INTO users (user_id, handle, display_name) VALUES (%s, %s, %s)",
        (uid, handle, display_name or handle.title()),
    )
    return Principal(uid, handle, display_name or handle.title())


def create_session(conn: Connection, user_id: UUID, ttl_seconds: int) -> tuple[UUID, str]:
    session_id = uuid4()
    csrf = secrets.token_urlsafe(32)
    conn.execute(
        "INSERT INTO sessions (session_id, user_id, csrf_token, expires_at) "
        "VALUES (%s, %s, %s, %s)",
        (session_id, user_id, csrf, _now() + timedelta(seconds=ttl_seconds)),
    )
    return session_id, csrf


def resolve_session(conn: Connection, session_id: str | None) -> Principal:
    if not session_id:
        raise unauthenticated()
    try:
        sid = UUID(str(session_id))
    except ValueError as exc:
        raise unauthenticated() from exc
    row = conn.execute(
        """SELECT s.session_id, s.csrf_token, s.expires_at, s.revoked_at,
                  u.user_id, u.handle, u.display_name
           FROM sessions s JOIN users u ON u.user_id = s.user_id
           WHERE s.session_id = %s""",
        (sid,),
    ).fetchone()
    if not row or row["revoked_at"] is not None or row["expires_at"] <= _now():
        raise unauthenticated()
    return Principal(row["user_id"], row["handle"], row["display_name"],
                     session_id=row["session_id"], csrf_token=row["csrf_token"])


def verify_csrf(principal: Principal, supplied: str | None) -> None:
    if not principal.csrf_token or not supplied:
        raise forbidden("Missing mutation token.")
    if not secrets.compare_digest(principal.csrf_token, supplied):
        raise forbidden("Invalid mutation token.")


def notebook_role(conn: Connection, notebook_id: UUID, user_id: UUID) -> str | None:
    row = conn.execute(
        """SELECT role FROM notebook_access
           WHERE notebook_id = %s AND user_id = %s AND revoked_at IS NULL""",
        (notebook_id, user_id),
    ).fetchone()
    return None if row is None else row["role"]


def notebook_summary(conn: Connection, notebook_id: UUID) -> dict[str, Any] | None:
    return conn.execute(
        "SELECT notebook_id, owner_id, title, head_seq, deletion_state, created_at, updated_at "
        "FROM notebooks WHERE notebook_id = %s",
        (notebook_id,),
    ).fetchone()


def require_notebook(conn: Connection, notebook_id: UUID, principal: Principal,
                     minimum: str = "viewer") -> dict[str, Any]:
    """Uniform not_found for unknown and inaccessible notebooks alike."""
    summary = notebook_summary(conn, notebook_id)
    if summary is None or summary["deletion_state"] == "deleted":
        raise not_found()
    role = notebook_role(conn, notebook_id, principal.user_id)
    if role is None or ROLE_RANK[role] < ROLE_RANK[minimum]:
        raise not_found()
    return summary


def browser_device_id(user_id: UUID) -> str:
    """Stable per-user device hint used only for presentation rows."""
    return hashlib.sha256(str(user_id).encode()).hexdigest()[:32]


def grant_access(conn: Connection, notebook_id: UUID, user_id: UUID, role: str = "owner") -> None:
    conn.execute(
        """INSERT INTO notebook_access (notebook_id, user_id, role)
           VALUES (%s, %s, %s)
           ON CONFLICT (notebook_id, user_id)
           DO UPDATE SET role = EXCLUDED.role, revoked_at = NULL""",
        (notebook_id, user_id, role),
    )


def revoke_access(conn: Connection, notebook_id: UUID, user_id: UUID) -> None:
    conn.execute(
        "UPDATE notebook_access SET revoked_at = now() "
        "WHERE notebook_id = %s AND user_id = %s AND revoked_at IS NULL",
        (notebook_id, user_id),
    )
