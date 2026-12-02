"""Session lifecycle and the capability surfaces the client reads on load."""

from __future__ import annotations

from fastapi import APIRouter, Request, Response

from .auth import Context, PrincipalDep, SESSION_COOKIE

router = APIRouter(prefix="/v1")


@router.post("/session/sign-out")
def sign_out(principal: PrincipalDep, ctx: Context, response: Response,
             request: Request):
    with ctx.db.transaction() as conn:
        conn.execute(
            "UPDATE sessions SET revoked_at = now() WHERE session_id = %s",
            (principal.session_id,))
    response.delete_cookie(SESSION_COOKIE, path="/")
    return {"schema_version": 1, "signed_out": True}


@router.get("/capabilities")
def capabilities(principal: PrincipalDep, ctx: Context):
    """What this deployment can actually do right now, and what it cannot."""
    provider = ctx.settings.provider_status()
    return {
        "schema_version": 1,
        "notebook": True,
        "canvas": True,
        "phone_reader": True,
        "evidence": True,
        "challenge": True,
        "runs": True,
        "worker": True,
        "care": False,
        "industry_scan": False,
        "design_search": False,
        "debate": False,
        "learning": False,
        "voice": False,
        "memory": False,
        "provider": provider,
        "notes": {
            "care": "Frontier wake and bounded autonomous work arrive at M5/M8.",
            "industry_scan": "The versioned industry frame arrives at M6.7.",
            "debate": "Independent seats and recursive challenges arrive at M5.",
            "learning": "Teach-back, transfer and role practice arrive at M7.",
        },
    }
