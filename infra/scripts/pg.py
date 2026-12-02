#!/usr/bin/env python3
"""Start/stop the pinned local PostgreSQL without creating a console window.

Windows-specific reason this exists: `pg_ctl start` and a bare `postgres.exe`
each allocate a console, and Windows 11 hands every new console to Windows
Terminal — so the server shows up as a window or tab that stays for its whole
lifetime. Launching through `subprocess` with CREATE_NO_WINDOW *alone* allocates
no console, so there is nothing to render. Do not add DETACHED_PROCESS: a
detached process gets a new console, which reproduces the window.

Usage:  python infra/scripts/pg.py start|stop|status|psql [args]|reset|init
"""

from __future__ import annotations

import os
import shutil
import subprocess
import sys
import time
from pathlib import Path

LOCAL = Path(os.environ.get("LOCALAPPDATA", Path.home() / "AppData" / "Local"))
PGBIN = Path(os.environ.get("AXIOM_PG_BIN", LOCAL / "axiom" / "tools" / "pgsql" / "bin"))
PGDATA = Path(os.environ.get("AXIOM_PGDATA", LOCAL / "axiom" / "pgdata"))
PORT = os.environ.get("AXIOM_PG_PORT", "55432")
LOG = Path(os.environ.get("AXIOM_PG_LOG", LOCAL / "axiom" / "pg.log"))
ERRLOG = LOG.with_suffix(".err.log")
IS_WINDOWS = os.name == "nt"
EXE = ".exe" if IS_WINDOWS else ""

# CREATE_NO_WINDOW allocates NO console at all, so nothing can be rendered.
# Do NOT add DETACHED_PROCESS: a detached process is given a *new* console, and
# Windows 11 hands every new console to Windows Terminal, which opens a visible
# tab. That combination is what produced a popped terminal per server start.
HIDDEN = 0x08000000 if IS_WINDOWS else 0
FLAGS = HIDDEN


def tool(name: str) -> str:
    return str(PGBIN / f"{name}{EXE}")


def alive() -> bool:
    if not Path(tool("psql")).exists():
        return False
    try:
        result = subprocess.run(
            [tool("psql"), "-h", "127.0.0.1", "-p", PORT, "-U", "postgres",
             "-tAc", "select 1"],
            capture_output=True, text=True, timeout=8,
            creationflags=HIDDEN if IS_WINDOWS else 0,
        )
    except Exception:
        return False
    return result.returncode == 0 and "1" in result.stdout


def start() -> int:
    if alive():
        print(f"postgres already up on {PORT}")
        return 0
    pidfile = PGDATA / "postmaster.pid"
    if pidfile.exists():
        pidfile.unlink(missing_ok=True)
    LOG.parent.mkdir(parents=True, exist_ok=True)
    with open(LOG, "ab") as out, open(ERRLOG, "ab") as err:
        subprocess.Popen(
            [tool("postgres"), "-D", str(PGDATA), "-p", PORT,
             "-c", "listen_addresses=127.0.0.1"],
            stdout=out, stderr=err, stdin=subprocess.DEVNULL,
            creationflags=FLAGS if IS_WINDOWS else 0,
            close_fds=True,
        )
    for _ in range(60):
        if alive():
            print(f"postgres up on {PORT} (windowless, pid file {PGDATA / 'postmaster.pid'})")
            return 0
        time.sleep(0.5)
    tail = ERRLOG.read_text(errors="ignore")[-800:] if ERRLOG.exists() else ""
    print(f"postgres did not become ready; see {LOG} / {ERRLOG}\n{tail}", file=sys.stderr)
    return 1


def stop() -> int:
    if not alive():
        print(f"postgres already down on {PORT}")
        return 0
    result = subprocess.run([tool("pg_ctl"), "-D", str(PGDATA), "-m", "fast", "-w", "stop"],
                            capture_output=True, text=True,
                            creationflags=HIDDEN if IS_WINDOWS else 0)
    print((result.stdout or result.stderr).strip())
    return result.returncode


def status() -> int:
    if not alive():
        print(f"postgres is down on {PORT}")
        return 1
    result = subprocess.run(
        [tool("psql"), "-h", "127.0.0.1", "-p", PORT, "-U", "postgres", "-tAc",
         "select 'up '||current_setting('server_version')||' port '||current_setting('port')"],
        capture_output=True, text=True,
        creationflags=HIDDEN if IS_WINDOWS else 0)
    print(result.stdout.strip() or result.stderr.strip())
    return result.returncode


def init() -> int:
    if (PGDATA / "PG_VERSION").exists():
        print(f"cluster already initialised at {PGDATA}")
        return 0
    PGDATA.parent.mkdir(parents=True, exist_ok=True)
    result = subprocess.run(
        [tool("initdb"), "-D", str(PGDATA), "-U", "postgres", "--auth=trust",
         "--encoding=UTF8", "--locale=C"],
        capture_output=True, text=True,
        creationflags=HIDDEN if IS_WINDOWS else 0)
    print(result.stdout.strip()[-400:] or result.stderr.strip()[-400:])
    return result.returncode


def psql(extra: list[str]) -> int:
    # Capture and re-emit: with no console allocated (CREATE_NO_WINDOW) psql's
    # inherited stdout is not reliably flushed to a piped parent, so route the
    # bytes through this process explicitly.
    result = subprocess.run(
        [tool("psql"), "-h", "127.0.0.1", "-p", PORT, "-U", "postgres", *extra],
        capture_output=True, text=True,
        creationflags=HIDDEN if IS_WINDOWS else 0)
    if result.stdout:
        sys.stdout.write(result.stdout)
        sys.stdout.flush()
    if result.stderr:
        sys.stderr.write(result.stderr)
        sys.stderr.flush()
    return result.returncode


def reset() -> int:
    return psql(["-c", "DROP DATABASE IF EXISTS axiom_dev"])


def main(argv: list[str]) -> int:
    if not PGBIN.exists():
        print(f"postgres binaries are not installed at {PGBIN}", file=sys.stderr)
        return 2
    command = argv[1] if len(argv) > 1 else "status"
    handlers = {"start": start, "stop": stop, "status": status, "init": init,
                "reset": reset}
    if command in handlers:
        return handlers[command]()
    if command == "psql":
        return psql(argv[2:])
    print(__doc__)
    return 2


if __name__ == "__main__":
    sys.exit(main(sys.argv))
