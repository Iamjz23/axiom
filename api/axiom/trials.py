"""Bounded field trials (handbook section 8; section 9 layout).

Handbook section 9's suggested layout names `trials.py` for "declare, observe,
amend and close a bounded trial". The transactional implementation lives in
`store.py`; this module is the named entry point, and it states the rules a trial
must satisfy so they are not buried in an insert statement.

Handbook section 8: a live trial agrees who can approve it, who can stop it, the
period, exception handling and rollback BEFORE it starts; every amendment is
appended as a dated observation, so a correction never erases what it replaced;
opening or closing a trial never writes revenue into the model automatically.
"""

from __future__ import annotations

from .store import (
    create_trial,
    list_trials,
    trial_observations,
    update_trial,
)

#: The controls a live trial must name before it starts (handbook section 8).
LIVE_TRIAL_CONTROLS = ("approver", "stopper", "period", "exception_handling", "rollback")

__all__ = [
    "create_trial",
    "list_trials",
    "trial_observations",
    "update_trial",
    "LIVE_TRIAL_CONTROLS",
]
