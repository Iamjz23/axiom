"""Root conftest: keep a caller's PYTHONPATH from shadowing the project venv.

pytest imports this file before it imports any test module, so this runs ahead of
the suite's first `import fastapi` / `import pydantic`.

`pyvenv.cfg` pins `include-system-site-packages = false`, but `PYTHONPATH` is
prepended to `sys.path` regardless, ahead of the venv's own `site-packages`. A
harness that exports its site-packages (Hermes and some CI wrappers do) therefore
lets a foreign `pydantic` win, and the suite dies in an unrelated
`ImportError: cannot import name 'ArgsKwargs' from 'pydantic_core._pydantic_core'`.

Only package directories that are demonstrably not this project's are removed,
and the removal is announced rather than silent, so a genuine packaging mistake
is still visible in the log.
"""

from __future__ import annotations

import sys
from pathlib import Path

_VENV = Path(__file__).resolve().parent / ".venv"


def _is_foreign_package_dir(entry: str) -> bool:
    """True for a site-packages directory that does not belong to this venv."""
    if not entry:
        return False
    if Path(entry).name.lower() not in {"site-packages", "dist-packages"}:
        return False
    try:
        Path(entry).resolve().relative_to(_VENV)
    except (ValueError, OSError):
        return True  # a different environment's packages
    return False


for _entry in [p for p in sys.path if _is_foreign_package_dir(p)]:
    sys.path.remove(_entry)
    print(
        f"[conftest] removed foreign package dir from sys.path: {_entry}",
        file=sys.stderr,
    )
