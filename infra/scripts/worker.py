"""Start the AXIOM worker as a windowless background process.

Windows quirk this exists for: spawning a console process (python, pg_ctl) allocates a
console window. On Windows 11 a new console is routed to Windows Terminal, so every
start pops a visible window. CREATE_NO_WINDOW (0x08000000) is the only flag that avoids
that; DETACHED_PROCESS instead creates a *new* console and pops a window. This rule is
enforced by tests/acceptance/test_host_windowless.py.
"""

from __future__ import annotations

import subprocess
import sys
from pathlib import Path

CREATE_NO_WINDOW = 0x08000000
REPO = Path(__file__).resolve().parents[2]
PYTHON = REPO / "services" / "api" / ".venv" / "Scripts" / "python.exe"


def main() -> int:
    if not PYTHON.exists():
        print(f"FAIL: no interpreter at {PYTHON}", file=sys.stderr)
        return 1
    creationflags = CREATE_NO_WINDOW if sys.platform == "win32" else 0
    proc = subprocess.Popen(
        [str(PYTHON), "-m", "axiom.cli", "worker"],
        cwd=str(REPO / "services" / "api"),
        stdout=subprocess.DEVNULL,
        stderr=subprocess.DEVNULL,
        creationflags=creationflags,
    )
    print(f"worker started pid={proc.pid}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
