"""AXIOM service package: domain, storage, API, worker and provider adapters."""

import sys as _sys
from pathlib import Path as _Path

__version__ = "0.1.0"


def _drop_foreign_package_dirs() -> list[str]:
    """Remove another environment's site-packages that leaked in via PYTHONPATH.

    A venv pins ``include-system-site-packages = false``, but ``PYTHONPATH`` is
    prepended to ``sys.path`` anyway, ahead of this environment's own packages. A
    caller that exports its site-packages (an agent harness, a CI wrapper) then
    lets a foreign ``pydantic``/``fastapi`` shadow the pinned ones, and every entry
    point dies with ``ImportError: cannot import name 'ArgsKwargs'``.

    Only directories named ``site-packages``/``dist-packages`` that live outside
    the running interpreter's prefix are removed, so this cannot hide a genuine
    packaging mistake in the project itself. Returns what it removed so the CLI
    can say so rather than silently changing the import path.
    """
    prefix = _Path(_sys.prefix).resolve()
    removed: list[str] = []
    for entry in list(_sys.path):
        if not entry:
            continue
        path = _Path(entry)
        if path.name.lower() not in {"site-packages", "dist-packages"}:
            continue
        try:
            path.resolve().relative_to(prefix)
        except (ValueError, OSError):
            _sys.path.remove(entry)
            removed.append(entry)
    return removed


for _entry in _drop_foreign_package_dirs():
    print(
        f"[axiom] ignored foreign package directory from PYTHONPATH: {_entry}",
        file=_sys.stderr,
    )
