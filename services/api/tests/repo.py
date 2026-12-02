"""Locate the repository root from inside the service package.

The API package lives at <repo>/services/api/axiom, so tests resolve upward to
the first parent that contains `pnpm-workspace.yaml` rather than counting levels.
"""

from __future__ import annotations

from pathlib import Path


def repo_root() -> Path:
    here = Path(__file__).resolve()
    for parent in here.parents:
        if (parent / "pnpm-workspace.yaml").exists():
            return parent
    rel = Path(__file__).resolve().parents[3]
    return rel


ROOT = repo_root()
