"""Command line: serve the local app, back up the database.

`python -m axiom serve` is the only launcher. It adds `api/` to the import path
itself so it works from the repository root once the package is installed.
"""

from __future__ import annotations

import argparse
import os
import shutil
from datetime import datetime, timezone
from pathlib import Path

API_ROOT = Path(__file__).resolve().parents[1]


def _serve(args: argparse.Namespace) -> int:
    import uvicorn

    if args.data_dir:
        os.environ["AXIOM_DATA_DIR"] = str(Path(args.data_dir).expanduser().resolve())
    if args.no_static:
        os.environ["AXIOM_WEB_DIST"] = str(Path(args.data_dir or API_ROOT) / "__missing__")
    uvicorn.run(
        "axiom.main:create_app",
        factory=True,
        host=args.host,
        port=args.port,
        app_dir=str(API_ROOT),
        log_level=args.log_level,
        reload=args.reload,
        reload_dirs=[str(API_ROOT)] if args.reload else None,
    )
    return 0


def _backup(args: argparse.Namespace) -> int:
    from .config import Settings
    from .db import backup_database

    settings = Settings.from_env()
    if not settings.db_path.exists():
        raise SystemExit(f"No database at {settings.db_path}")
    destination = Path(args.to).expanduser().resolve()
    if destination.suffix == ".db":
        target = destination
    else:
        stamp = datetime.now(timezone.utc).strftime("%Y%m%dT%H%M%SZ")
        target = destination / f"axiom-{stamp}.db"
    backup_database(settings.db_path, target)
    print(target)
    return 0


def _smoke(args: argparse.Namespace) -> int:
    from .config import Settings
    from .smoke import describe, report, run

    settings = Settings.from_env()
    if args.check:
        print(report({"configuration": describe(settings)}))
        return 0 if settings.mode == "live" else 2
    result = run(settings, args.action)
    print(report(result))
    return 0 if result.get("ok") else 1


def _validate_import(args: argparse.Namespace) -> int:
    import json
    import sys

    from .errors import ApiProblem
    from .studio import validate_path

    try:
        packet = validate_path(Path(args.file))
    except (OSError, ApiProblem) as exc:
        message = exc.message if isinstance(exc, ApiProblem) else "Unable to read the selected file."
        print(json.dumps({"valid": False, "message": message}), file=sys.stderr)
        return 2
    print(json.dumps({"valid": True, "version": packet.version, "nodes": len(packet.graph.nodes),
                      "edges": len(packet.graph.edges), "domain_kpis": len(packet.domain_kpis)}))
    return 0


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(prog="axiom", description="AXIOM local service")
    sub = parser.add_subparsers(dest="command", required=True)

    validate = sub.add_parser("validate-import", help="validate a Studio .axiom.json packet offline; no writes")
    validate.add_argument("file")
    validate.set_defaults(handler=_validate_import)

    serve = sub.add_parser("serve", help="serve the API and the built client")
    serve.add_argument("--host", default="127.0.0.1")
    serve.add_argument("--port", type=int, default=8000)
    serve.add_argument("--data-dir", default=None)
    serve.add_argument("--no-static", action="store_true", help="API only, no web/dist mount")
    serve.add_argument("--reload", action="store_true")
    serve.add_argument("--log-level", default="info")
    serve.set_defaults(handler=_serve)

    smoke = sub.add_parser(
        "smoke",
        help="one authorized live provider call, measured (spends real money)",
    )
    smoke.add_argument("--action", default="deconstruct", help="which of the five actions")
    smoke.add_argument(
        "--check", action="store_true", help="report the resolved provider and send nothing"
    )
    smoke.set_defaults(handler=_smoke)

    backup = sub.add_parser("backup", help="copy the SQLite database with sqlite3.backup")
    backup.add_argument("--to", default="data/backups", help="directory or .db file")
    backup.set_defaults(handler=_backup)
    return parser


def main(argv: list[str] | None = None) -> int:
    args = build_parser().parse_args(argv)
    return int(args.handler(args))


if __name__ == "__main__":
    raise SystemExit(main())
