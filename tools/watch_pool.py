"""Report live PostgreSQL connection pressure so a gate failure can be attributed.

The symptom this exists to settle: one browser spec fails per gate run, a different
spec each time, always passing alone. That pattern fits a shared resource being
exhausted for a moment under load, and the API's pool is capped at 8 connections in
one process serving 54 sequential specs — but "fits" is not evidence.

Run it BESIDE a gate: it samples pg_stat_activity every 250ms and prints the high-water
mark, so a number at or above the cap turns a suspicion into a measurement.

Run: env -u PYTHONPATH services/api/.venv/Scripts/python.exe tools/watch_pool.py
"""

from __future__ import annotations

import sys
import time
from pathlib import Path

REPO = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(REPO / "services" / "api"))

SAMPLE_SECONDS = float(sys.argv[1]) if len(sys.argv) > 1 else 60.0


def main() -> int:
    import psycopg

    from axiom.config import Settings

    dsn = Settings.from_env().database_url
    peak = 0
    peak_state = ""
    samples = 0
    deadline = time.time() + SAMPLE_SECONDS

    with psycopg.connect(dsn, autocommit=True) as conn:
        while time.time() < deadline:
            row = conn.execute(
                """SELECT count(*) AS total,
                          count(*) FILTER (WHERE state = 'active') AS active,
                          count(*) FILTER (WHERE wait_event_type = 'Lock') AS locked,
                          string_agg(DISTINCT coalesce(state, '?'), ',' order by
                                     coalesce(state, '?')) AS states
                     FROM pg_stat_activity
                    WHERE datname = current_database()"""
            ).fetchone()
            total, active, locked, states = row
            samples += 1
            if total > peak:
                peak = total
                peak_state = f"total={total} active={active} locked={locked} states={states}"
            time.sleep(0.25)

    print(f"samples: {samples} over {SAMPLE_SECONDS:.0f}s")
    print(f"peak connections: {peak}  ({peak_state})")
    if peak >= 8:
        print("AT OR ABOVE the API pool cap (8): exhaustion is a real candidate")
        return 1
    print("below the API pool cap (8): pool exhaustion is NOT the explanation")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
