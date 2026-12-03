"""Start the AXIOM API as a windowless background process (gate helper).

Same rule as `worker.py`: a console process allocates a window, so
CREATE_NO_WINDOW is required. `axiom.cli serve` binds routes at import and never
reloads, so this is the only correct way to pick up a source change.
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
        [str(PYTHON), "-m", "axiom.cli", "serve", "--port", "8000"],
        cwd=str(REPO / "services" / "api"),
        stdout=subprocess.DEVNULL,
        stderr=subprocess.DEVNULL,
        creationflags=creationflags,
    )
    print(f"api started pid={proc.pid}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
