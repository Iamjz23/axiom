"""Typed domain errors mapped to one wire error envelope."""

from __future__ import annotations

from dataclasses import dataclass, field
from typing import Any


@dataclass
class AxiomError(Exception):
    code: str
    message: str
    status: int = 422
    target_id: str | None = None
    current_revision: int | None = None
    current_seq: int | None = None
    field_errors: list[dict[str, str]] = field(default_factory=list)
    recovery_action: str | None = None

    def to_payload(self) -> dict[str, Any]:
        payload: dict[str, Any] = {"code": self.code, "message": self.message}
        if self.target_id:
            payload["target_id"] = self.target_id
        if self.current_revision is not None:
            payload["current_revision"] = self.current_revision
        if self.current_seq is not None:
            payload["current_seq"] = self.current_seq
        if self.field_errors:
            payload["field_errors"] = self.field_errors
        if self.recovery_action:
            payload["recovery_action"] = self.recovery_action
        return payload


def invalid_request(message: str, **kw: Any) -> AxiomError:
    return AxiomError("invalid_request", message, status=400, **kw)


def unauthenticated(message: str = "Session missing or expired.") -> AxiomError:
    return AxiomError("unauthenticated", message, status=401,
                      recovery_action="sign_in")


def forbidden(message: str = "Not permitted for this principal.") -> AxiomError:
    return AxiomError("forbidden", message, status=403)


def not_found(message: str = "Resource not found.") -> AxiomError:
    # Uniform response for unknown and inaccessible ids: never leak existence.
    return AxiomError("not_found", message, status=404)


def revision_conflict(target_id: str, current_revision: int | None,
                      message: str) -> AxiomError:
    return AxiomError("revision_conflict", message, status=409,
                      target_id=str(target_id), current_revision=current_revision,
                      recovery_action="refresh_and_reapply")


def idempotency_mismatch(message: str = "Command id reused with a different payload.") -> AxiomError:
    return AxiomError("idempotency_mismatch", message, status=409,
                      recovery_action="new_command_id")


def undo_conflict(message: str) -> AxiomError:
    return AxiomError("undo_conflict", message, status=409,
                      recovery_action="fork_or_manual_revert")


def history_unavailable(message: str) -> AxiomError:
    return AxiomError("history_unavailable", message, status=410,
                      recovery_action="refresh_snapshot")


def cursor_expired(notebook_id: str, after: int, retained_from: int,
                   head: int) -> AxiomError:
    """The client's cursor precedes the retained window; only a snapshot can repair it.

    `recovery_action` is deliberately actionable rather than a code: a client that
    receives this must fetch the snapshot and resume from its `seq`, not retry the
    same cursor. 410 is terminal for this cursor.
    """
    return AxiomError(
        "cursor_expired",
        f"cursor {after} is older than the retained event window "
        f"(first retained sequence is {retained_from}); the events needed to "
        f"continue are gone. Fetch a fresh snapshot and resume from its seq.",
        status=410,
        current_seq=head,
        recovery_action=f"fetch /v1/notebooks/{notebook_id}/snapshot and resume "
                        f"from its seq",
    )


def invalid_operation(message: str, **kw: Any) -> AxiomError:
    return AxiomError("invalid_operation", message, status=422, **kw)


def budget_limit(message: str) -> AxiomError:
    return AxiomError("budget_limit", message, status=429,
                      recovery_action="raise_budget_or_resume")


def unavailable(message: str) -> AxiomError:
    return AxiomError("unavailable", message, status=503,
                      recovery_action="retry_idempotent")


def archive_incompatible(message: str, **kw: Any) -> AxiomError:
    """An archive this build cannot read. Never a partial import, never a 500.

    Distinct from `invalid_operation` on purpose: a caller must be able to tell
    "this file is newer/older than me, upgrade one side" from "this file is
    malformed". Retrying, or repairing the body, cannot fix the first.
    """
    return AxiomError("archive_incompatible", message, status=422,
                      recovery_action="upgrade_reader_or_re_export", **kw)
