"""FastAPI application factory.

One origin in production: the built client is mounted at `/` after `/api`. In
development Vite proxies `/api` here, so the browser never needs a second origin
and no CORS configuration exists to get wrong.

Mutations are accepted only from loopback Hosts and documented loopback Origins.
That is the whole access model for this release: one operator, one laptop.
"""

from __future__ import annotations

from pathlib import Path
from urllib.parse import urlsplit

from fastapi import FastAPI, Request
from fastapi.responses import JSONResponse
from fastapi.staticfiles import StaticFiles

from . import __version__
from .actions import PreviewCache, router as actions_router
from .config import Settings
from .db import Database
from .errors import ApiProblem
from .llm import provider_for
from .routes import router as api_router

ALLOWED_HOSTS = {"127.0.0.1", "localhost", "testserver"}
LOOPBACK_ORIGINS = {"127.0.0.1", "localhost", "::1"}
MUTATIONS = {"POST", "PUT", "PATCH", "DELETE"}


def _loopback_origin(origin: str) -> bool:
    """Any port on this machine is the same operator; a foreign origin is not.

    The port is deliberately not pinned: the CLI accepts any `--port`, and a
    browser sends `Origin` on its own same-origin POSTs.
    """
    try:
        parsed = urlsplit(origin)
    except ValueError:
        return False
    return parsed.scheme in {"http", "https"} and parsed.hostname in LOOPBACK_ORIGINS


def create_app(settings: Settings | None = None, provider=None) -> FastAPI:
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
    app.state.provider = provider or provider_for(settings)
    app.state.preview_cache = PreviewCache()

    @app.middleware("http")
    async def loopback_guard(request: Request, call_next):
        if request.method in MUTATIONS:
            host = (request.headers.get("host") or "").split(":")[0]
            if host not in ALLOWED_HOSTS:
                return JSONResponse(
                    status_code=403,
                    content={"code": "forbidden_host", "message": "This app serves loopback only."},
                )
            origin = request.headers.get("origin")
            if origin and not _loopback_origin(origin):
                return JSONResponse(
                    status_code=403,
                    content={"code": "forbidden_origin", "message": "Unexpected origin for a mutation."},
                )
        return await call_next(request)

    @app.exception_handler(ApiProblem)
    async def problem_handler(_request: Request, problem: ApiProblem) -> JSONResponse:
        return JSONResponse(
            status_code=problem.status,
            content={"code": problem.code, "message": problem.message},
        )

    app.include_router(api_router)
    app.include_router(actions_router)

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
