"""The worker loop must outlive one bad run.

Ticket: M4.6 surfaced this as a pre-existing defect while verifying something else. The
browser gate had been failing eight phone specs at a uniform ~45s several times across the
session, and each time the cause was a DEAD WORKER rather than the code under test. This is
why: `run_worker_loop` caught only KeyboardInterrupt, so any exception escaping
`execute_once` terminated the process, and one fenced run silently ended work for the rest
of the session.

Why a worker-level test rather than relying on the browser gate: the gate can only report
"a worker died" as eight unrelated timeouts. This asserts the property directly.
"""

from __future__ import annotations

from typing import Any

import pytest

from axiom.orchestration import leases, worker


def test_the_loop_survives_a_fencing_error(monkeypatch: pytest.MonkeyPatch) -> None:
    """A fenced step is normal and must not terminate the worker.

    A run can be cancelled or re-leased while this worker holds it; losing the lease is
    the designed outcome. If it kills the process, every queued run behind it stalls.
    """
    calls: list[int] = []

    def fake_execute(*_: Any, **__: Any) -> Any:
        calls.append(len(calls))
        if len(calls) == 1:
            raise leases.FencingError("lease 1 is stale: run is held at fence 2")
        raise KeyboardInterrupt  # end the loop on the second iteration

    monkeypatch.setattr(worker, "execute_once", fake_execute)
    monkeypatch.setattr(worker, "Database", lambda *a, **k: _NullDb())

    code = worker.run_worker_loop(_Settings(), poll_seconds=0.0)

    assert len(calls) >= 2, (
        "the loop stopped at the first FencingError: one fenced run would kill the worker "
        "for the rest of the session, and every queued run behind it stalls"
    )
    assert code == 0


def test_the_loop_survives_an_unexpected_error(monkeypatch: pytest.MonkeyPatch) -> None:
    """Any other exception is also survivable: a dead worker converts one failure into a
    dead queue, which is strictly worse than a logged error."""
    calls: list[int] = []

    def fake_execute(*_: Any, **__: Any) -> Any:
        calls.append(len(calls))
        if len(calls) == 1:
            raise RuntimeError("something unplanned")
        raise KeyboardInterrupt

    monkeypatch.setattr(worker, "execute_once", fake_execute)
    monkeypatch.setattr(worker, "Database", lambda *a, **k: _NullDb())

    code = worker.run_worker_loop(_Settings(), poll_seconds=0.0)
    assert len(calls) >= 2, "an unexpected exception killed the worker loop"
    assert code == 0


def test_once_mode_still_surfaces_a_failure(monkeypatch: pytest.MonkeyPatch) -> None:
    """`once=True` is used by tests and one-shot runs: there, a failure must be reported
    rather than swallowed into a retry, because there is no next iteration to hide in."""

    def fake_execute(*_: Any, **__: Any) -> Any:
        raise RuntimeError("boom")

    monkeypatch.setattr(worker, "execute_once", fake_execute)
    monkeypatch.setattr(worker, "Database", lambda *a, **k: _NullDb())

    assert worker.run_worker_loop(_Settings(), once=True, poll_seconds=0.0) == 1


class _NullDb:
    def open(self) -> "_NullDb":
        return self

    def close(self) -> None:
        return None


class _Settings:
    database_url = "postgresql://unused/unused"
