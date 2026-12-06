"""FastAPI application factory.

One origin in production: the built client is mounted at `/` after `/api`. In
development Vite proxies `/api` here, so the browser never needs a second origin
and no CORS configuration exists to get wrong.
"""

from __future__ import annotations

from pathlib import Path

from fastapi import APIRouter, FastAPI
from fastapi.staticfiles import StaticFiles

from . import __version__
from .config import Settings
from .db import Database


def create_app(settings: Settings | None = None) -> FastAPI:
    settings = settings or Settings.from_env()
    settings.data_dir.mkdir(parents=True, exist_ok=True)
    database = Database(settings.db_path)
    database.initialize()

    app = FastAPI(
        title="AXIOM",
        version=__version__,
        docs_url="/api/docs",
        openapi_url="/api/openapi.json",
    )
    app.state.settings = settings
    app.state.database = database

    api = APIRouter(prefix="/api")

    @api.get("/health")
    def health() -> dict[str, object]:
        return {
            "ok": True,
            "version": __version__,
            "schema_version": 1,
            "engine_version": "serial-week/1",
            "mode": settings.mode,
        }

    app.include_router(api)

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
