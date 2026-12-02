"""Acceptance harness shared by the ticket checks.

Each ticket's `test_mX_Y.py` imports `Harness` so the same fixtures (a real
PostgreSQL database, two accounts, a seeded Accounting packet) back every
claim in `docs/tickets/`.
"""

from __future__ import annotations

import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from conftest import Actor, db_rows, node  # noqa: E402,F401
