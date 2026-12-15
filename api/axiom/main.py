"""FastAPI application factory.

One origin in production: the built client is mounted at `/` after `/api`. In
development Vite proxies `/api` here, so the browser never needs a second origin
and no CORS configuration exists to get wrong.

Mutations are accepted only from loopback Hosts and documented loopback Origins.
That is the whole access model for this release: one operator, one laptop.
"""

from __future__ import annotations

import os
from pathlib import Path
from secrets import token_bytes
from urllib.parse import urlsplit

from fastapi import FastAPI, Request
from fastapi.exception_handlers import request_validation_exception_handler
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse
from fastapi.staticfiles import StaticFiles

from . import __version__
from .actions import PreviewCache, router as actions_router
from .ap_outcomes_api import router as ap_outcomes_router
from .ap_practice import router as ap_practice_router
from .bike_practice import router as bike_practice_router
from .case_receipt import router as case_router
from .case_reviews import router as case_reviews_router
from .transfer_qualification import router as transfer_qualification_router
from .evidence_check import router as evidence_check_router
from .artifacts_api import router as artifacts_router
from .import_depth_api import router as import_depth_router
from .config import Settings
from .db import Database
from .decision_scope import router as decision_scope_router
from .drawer import router as drawer_router
from .envelope import router as envelope_router
from .errors import ApiProblem
from .field import router as field_router
from .friction_api import router as friction_router
from .loop_api import router as loop_router
from .skills_api import router as skills_router
from .llm import provider_for
from .po_traces_api import router as po_traces_router
from .probe_api import router as probe_router
from .plan_probes import router as plan_probe_router
from .proof_routes import router as proof_router
from .routes import router as api_router
from .studio_api import router as studio_router
from .studio_export import WalkTickets, router as walk_router
from .synthesis import router as synthesis_router

ALLOWED_HOSTS = {"127.0.0.1", "localhost", "testserver"}
LOOPBACK_ORIGINS = {"127.0.0.1", "localhost", "::1"}
DOCUMENTED_DEV_ORIGINS = {
    "http://127.0.0.1:5173",
    "http://localhost:5173",
}
MUTATIONS = {"POST", "PUT", "PATCH", "DELETE"}


def _allowed_origin(origin: str, host: str) -> bool:
    """The app's own origin, plus the two documented dev origins (handbook 205).

    A packaged release is served from one origin, so the browser's own Origin
    equals the Host it connects to; that is allowed on any port. In development
    the Vite origin posts to the API, so the two documented origins stay
    allowed. Any other page on this machine is a different origin and is
    refused, which is the CSRF boundary the strict list was protecting.
    """
    try:
        parsed = urlsplit(origin)
    except ValueError:
        return False
    if parsed.scheme not in {"http", "https"} or parsed.hostname not in LOOPBACK_ORIGINS:
        return False
    if origin.rstrip("/") in DOCUMENTED_DEV_ORIGINS:
        return True
    return parsed.netloc.lower() == host.lower()


def create_app(settings: Settings | None = None, provider=None) -> FastAPI:
    settings = settings or Settings.from_env()
    settings.data_dir.mkdir(parents=True, exist_ok=True)
    database = Database(settings.db_path)
    database.initialize()
    # Completed imports leave no temporary bytes; a crash between commit and
    # unlink is retried here rather than leaking a file per restart.
    try:
        from . import store as _store

        _store.sweep_staging(database)
    except Exception:  # noqa: BLE001 - a sweep must never block startup
        pass

    app = FastAPI(
        title="AXIOM",
        version=__version__,
        docs_url="/api/docs",
        openapi_url="/api/openapi.json",
    )
    app.state.settings = settings
    app.state.database = database
    app.state.provider = provider or provider_for(settings)
    app.state.preview_cache = PreviewCache()
    app.state.inspection_key = token_bytes(32)
    app.state.inspection_enabled = os.environ.get("AXIOM_DISABLE_DISCOVERY") != "1"
    app.state.walk_tickets = WalkTickets()

    private_checks = {
        "/sources": ("invalid_source", "Check the source fields and project scope."),
        "/case-intake": ("invalid_case_intake", "Use a title and one complete nonblank record up to 200,000 characters."),
        "/inspect-decision": ("invalid_inspection", "Check the selected references and local confirmation."),
        "/case-reviews": ("invalid_case_review", "Check review fields and linked lines."),
        "/case-receipt": ("invalid_case_receipt", "Choose a current source, revision and complete line mappings."),
        "/plan-probes": ("invalid_plan_probe", "Choose a known capacity or work time on a saved plan."),
        "/bike-practice": ("invalid_bike_practice", "Choose the required practice answers."),
        "/attestation": ("invalid_attestation", "Check the required assessment and declaration fields."),
        "/ap-practice": ("invalid_ap_practice", "Choose all the required practice answers."),
        "/evidence-check": ("invalid_evidence_check", "Select a saved claim and its current target."),
        "/ap-outcomes": ("invalid_ap_outcomes", "Confirm the mapped case scope and observation window."),
        "/po-traces": ("invalid_po_traces", "Confirm the selected purchase-line trace and its scope."),
    }

    @app.middleware("http")
    async def loopback_guard(request: Request, call_next):
        if request.method in MUTATIONS:
            host = (request.headers.get("host") or "").split(":")[0]
            if host not in ALLOWED_HOSTS:
                return JSONResponse(
                    status_code=403, headers={"Cache-Control": "no-store"},
                    content={"code": "forbidden_host", "message": "This app serves loopback only."},
                )
            origin = request.headers.get("origin")
            if origin and not _allowed_origin(origin, request.headers.get("host") or ""):
                return JSONResponse(
                    status_code=403, headers={"Cache-Control": "no-store"},
                    content={"code": "forbidden_origin", "message": "Unexpected origin for a mutation."},
                )
        response = await call_next(request)
        if request.url.path.endswith(tuple(private_checks)) or request.url.path.startswith("/api/sources/") or (
            request.method == "PUT" and request.url.path.startswith("/api/branches/")
        ):
            # Reopening must revalidate the current permission and revision.
            response.headers["Cache-Control"] = "no-store"
        return response

    @app.exception_handler(RequestValidationError)
    async def validation_error(request: Request, error: RequestValidationError) -> JSONResponse:
        # Never reflect unrecognized text, quote excerpts or mapped row values.
        for suffix, (code, message) in private_checks.items():
            if request.url.path.endswith(suffix):
                return JSONResponse(status_code=422, content={"code": code, "message": message})
        if (request.method == "PUT" and request.url.path.startswith("/api/branches/")
                and isinstance(error.body, dict) and "command_id" in error.body):
            return JSONResponse(status_code=422, content={
                "code": "invalid_save_command", "message": "Check this save command and its draft.",
            })
        if "/studio-export/" in request.url.path:
            return JSONResponse(status_code=422, headers={"Cache-Control": "no-store"}, content={
                "code": "invalid_export", "message": "Use the saved revision and prepare again.",
            })
        # FastAPI's normal validation response echoes the invalid input. A
        # proposal can carry the board and private fallback-owner information.
        if (request.url.path.endswith("/fork") and isinstance(error.body, dict)
                and "synthesis" in error.body):
            return JSONResponse(status_code=422, content={
                "code": "invalid_synthesis",
                "message": "Check the selected step, versions, review inputs and fallback owner.",
            })
        # Failed case-bound attempts can disclose an entire private cohort
        # through Pydantic's "input". A forged version is no safer than v4.
        if (isinstance(error.body, dict) and "graph" in error.body and
                (request.url.path == "/api/blueprints" or request.url.path.startswith("/api/branches/"))):
            message = "Check the graph version, draft inputs and case order."
            # Keep actionable legacy port diagnostics, never their interpolated IDs.
            for issue in error.errors():
                reason = issue.get("msg", "")
                if reason.endswith("a decision leaves by standard_out or exception_out"):
                    message = "Connect a decision using standard_out or exception_out."
                    break
                if "needs graph schema version 2; upgrade the graph" in reason:
                    message = "A decision needs graph schema version 2 or later."
                    break
            return JSONResponse(status_code=422, headers={"Cache-Control": "no-store"}, content={
                "code": "invalid_graph", "message": message,
            })
        return await request_validation_exception_handler(request, error)

    @app.exception_handler(ApiProblem)
    async def problem_handler(_request: Request, problem: ApiProblem) -> JSONResponse:
        content: dict[str, object] = {"code": problem.code, "message": problem.message}
        if problem.details:
            content["details"] = problem.details
        return JSONResponse(status_code=problem.status, content=content)

    app.include_router(api_router)
    app.include_router(case_router)
    app.include_router(case_reviews_router)
    app.include_router(decision_scope_router)
    app.include_router(ap_outcomes_router)
    app.include_router(ap_practice_router)
    app.include_router(bike_practice_router)
    app.include_router(evidence_check_router)
    app.include_router(po_traces_router)
    app.include_router(studio_router)
    app.include_router(walk_router)
    app.include_router(synthesis_router)
    app.include_router(actions_router)
    app.include_router(envelope_router)
    app.include_router(probe_router)
    app.include_router(plan_probe_router)
    app.include_router(proof_router)
    app.include_router(drawer_router)
    app.include_router(field_router)
    app.include_router(transfer_qualification_router)
    app.include_router(loop_router)
    app.include_router(friction_router)
    app.include_router(artifacts_router)
    app.include_router(import_depth_router)
    app.include_router(skills_router)

    dist = Path(settings.web_dist)
    if dist.is_dir():
        app.mount("/", StaticFiles(directory=str(dist), html=True), name="web")
    else:

        @app.get("/")
        def development_root() -> dict[str, str]:
            return {
                "app": "axiom",
                "version": __version__,
                "note": "web/dist is not built; run `pnpm build` or use the Vite dev server",
            }

    return app
