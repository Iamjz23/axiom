"""Application factory, error mapping and static hosting."""

from __future__ import annotations

from contextlib import asynccontextmanager
from pathlib import Path

from fastapi import FastAPI, HTTPException, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, JSONResponse
from fastapi.staticfiles import StaticFiles

from ..config import Settings
from ..domain.errors import AxiomError
from ..storage.db import Database, run_migrations
from .auth import AppContext

# <repo>/services/api/axiom/api/app.py -> parents[4] is the repo root.
WEB_DIST = Path(__file__).resolve().parents[4] / "apps" / "web" / "dist"


def create_app(settings: Settings | None = None, db: Database | None = None) -> FastAPI:
    settings = settings or Settings.from_env()
    database = db or Database(settings.database_url)

    @asynccontextmanager
    async def lifespan(app: FastAPI):
        database.open()
        yield
        database.close()

    app = FastAPI(title="AXIOM notebook and run API", version="0.1.0",
                  lifespan=lifespan)
    app.state.context = AppContext(settings=settings, db=database)

    @app.exception_handler(AxiomError)
    async def axiom_error_handler(_: Request, exc: AxiomError) -> JSONResponse:
        return JSONResponse(exc.to_payload(), status_code=exc.status)

    # The browser talks to the same origin in production. During local
    # development Vite proxies /v1, so no cross-origin credential is needed.
    app.add_middleware(
        CORSMiddleware,
        allow_origins=["http://localhost:5173", "http://127.0.0.1:5173"],
        allow_credentials=True,
        allow_methods=["*"],
        allow_headers=["*"],
    )

    from .routes_branches import router as branches_router
    from .routes_debate import router as debate_router
    from .routes_decisions import router as decisions_router
    from .routes_experiments import router as experiments_router
    from .routes_export import router as export_router
    from .routes_frontier import router as frontier_router
    from .routes_notebooks import router as notebooks_router
    from .routes_runs import router as runs_router
    from .routes_scenarios import router as scenarios_router
    from .routes_sources import router as sources_router
    from .routes_sessions import router as sessions_router

    app.include_router(notebooks_router)
    app.include_router(runs_router)
    app.include_router(sources_router)
    app.include_router(sessions_router)
    app.include_router(branches_router)
    app.include_router(export_router)
    app.include_router(frontier_router)
    app.include_router(debate_router)
    app.include_router(scenarios_router)
    app.include_router(experiments_router)
    app.include_router(decisions_router)

    @app.get("/healthz")
    def healthz() -> dict:
        return {
            "status": "ok" if database.ping() else "degraded",
            "environment": settings.environment,
            "provider": settings.provider_status(),
            "schema": database.scalar(
                "SELECT coalesce(max(version), 'none') FROM schema_migrations")
            if database.ping() else None,
        }

    if WEB_DIST.is_dir():
        assets = WEB_DIST / "assets"
        if assets.is_dir():
            app.mount("/assets", StaticFiles(directory=str(assets)), name="assets")
        index_file = WEB_DIST / "index.html"

        @app.get("/{full_path:path}", include_in_schema=False)
        def spa(full_path: str):
            """Serve real files, and hand client routes back to the app shell.

            A deep link like /n/<uuid> is a client route: it must return index.html
            rather than 404, or a reload or a shared URL breaks the investigation.
            API paths are excluded so a mistyped endpoint still fails loudly.
            """
            if full_path.startswith(("v1/", "healthz")):
                raise HTTPException(status_code=404, detail="Not Found")
            candidate = (WEB_DIST / full_path).resolve()
            if full_path and candidate.is_file() and WEB_DIST in candidate.parents:
                return FileResponse(candidate)
            return FileResponse(index_file)

    return app


def apply_migrations(settings: Settings | None = None) -> list[str]:
    settings = settings or Settings.from_env()
    database = Database(settings.database_url)
    database.open()
    try:
        with database.transaction() as conn:
            return run_migrations(conn)
    finally:
        database.close()


app = create_app()
