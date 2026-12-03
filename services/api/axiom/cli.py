"""Operator CLI: migrate, serve, worker, seed, smoke, dev-session."""

from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path
from uuid import UUID, uuid4

from .config import Settings


def cmd_migrate(settings: Settings, args: argparse.Namespace) -> int:
    from .storage.db import Database, ensure_database, run_migrations

    ensure_database(settings.database_url)
    db = Database(settings.database_url).open()
    try:
        with db.transaction() as conn:
            applied = run_migrations(conn)
    finally:
        db.close()
    print(json.dumps({"applied": applied, "database": _safe_dsn(settings.database_url)}))
    return 0


def cmd_serve(settings: Settings, args: argparse.Namespace) -> int:
    import uvicorn

    from .api.app import create_app

    app = create_app(settings)
    uvicorn.run(app, host=args.host, port=args.port, log_level=args.log_level)
    return 0


def cmd_worker(settings: Settings, args: argparse.Namespace) -> int:
    from .orchestration.worker import run_worker_loop

    return run_worker_loop(settings, once=args.once, poll_seconds=args.poll_seconds)


def cmd_seed(settings: Settings, args: argparse.Namespace) -> int:
    from .research.seed_packet import seed_accounting_packet

    result = seed_accounting_packet(settings, handle=args.owner)
    print(json.dumps(result, indent=1))
    return 0


def cmd_seed_scale(settings: Settings, args: argparse.Namespace) -> int:
    """Create a notebook with `--nodes` real objects, through the real writer.

    Bulk rows inserted directly would not prove anything about the workspace: the
    profile has to exercise the same command path the UI uses.
    """
    from .runs.scale import seed_scale_notebook

    result = seed_scale_notebook(settings, handle=args.owner, nodes=args.nodes)
    print(json.dumps(result, indent=1))
    return 0


def cmd_smoke(settings: Settings, args: argparse.Namespace) -> int:
    from .runs.smoke import smoke_accounting

    result = smoke_accounting(settings, handle=args.owner)
    print(json.dumps(result, indent=1))
    return 0 if result.get("ok") else 1


def cmd_dev_session(settings: Settings, args: argparse.Namespace) -> int:
    from .api.auth import dev_sign_in
    from .api.auth import AppContext
    from .storage.db import Database

    db = Database(settings.database_url).open()
    try:
        result = dev_sign_in(AppContext(settings=settings, db=db), args.handle)
    finally:
        db.close()
    print(json.dumps(result, indent=1))
    return 0


def _safe_dsn(dsn: str) -> str:
    if "@" not in dsn:
        return dsn
    prefix, _, tail = dsn.rpartition("@")
    head, sep, _ = prefix.partition("://")
    return f"{head}{sep}***@{tail}"


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(prog="axiom", description="AXIOM operator CLI")
    parser.add_argument("--database-url", default=None)
    sub = parser.add_subparsers(dest="command", required=True)

    sub.add_parser("migrate", help="apply pending forward migrations")

    serve = sub.add_parser("serve", help="run the API")
    serve.add_argument("--host", default="127.0.0.1")
    serve.add_argument("--port", type=int, default=8000)
    serve.add_argument("--log-level", default="info")

    worker = sub.add_parser("worker", help="run one worker process")
    worker.add_argument("--once", action="store_true")
    worker.add_argument("--poll-seconds", type=float, default=1.0)

    seed = sub.add_parser("seed-accounting", help="load the Accounting packet")
    seed.add_argument("--owner", default="dev-alice")

    scale = sub.add_parser("seed-scale", help="create a large notebook for profiling")
    scale.add_argument("--owner", default="dev-alice")
    scale.add_argument("--nodes", type=int, default=100)

    smoke = sub.add_parser("smoke-accounting", help="run the Accounting smoke fixture")
    smoke.add_argument("--owner", default="dev-alice")

    session = sub.add_parser("dev-session", help="mint a development session")
    session.add_argument("--handle", default="dev-alice")

    args = parser.parse_args(argv)
    settings = Settings.from_env({"AXIOM_DATABASE_URL": args.database_url}
                                 if args.database_url else None)
    handlers = {
        "migrate": cmd_migrate,
        "serve": cmd_serve,
        "worker": cmd_worker,
        "seed-accounting": cmd_seed,
        "seed-scale": cmd_seed_scale,
        "smoke-accounting": cmd_smoke,
        "dev-session": cmd_dev_session,
    }
    return handlers[args.command](settings, args)


if __name__ == "__main__":
    sys.exit(main())
