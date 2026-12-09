"""Bounded field trials (handbook section 8; section 9 layout).

Handbook section 9's suggested layout names `trials.py` for "declare, observe,
amend and close a bounded trial". The transactional implementation lives in
`store.py`; this module is the named entry point, and it states the rules a trial
must satisfy so they are not buried in an insert statement.

Handbook section 8: a live trial agrees who can approve it, who can stop it, the
period, exception handling and rollback BEFORE it starts; every amendment is
appended as a dated observation, so a correction never erases what it replaced;
opening or closing a trial never writes revenue into the model automatically.
The control set itself lives in `trial_controls.py`, one owner for the store and
the flags.
"""

from __future__ import annotations

from .store import (
    create_trial,
    list_trials,
    review_observation,
    revise_observation_evidence,
    trial_observations,
    update_trial,
)
from .trial_controls import CONTROLS, LIVE_TRIAL_CONTROLS, LIVE_TRIAL_RUN

__all__ = [
    "CONTROLS",
    "LIVE_TRIAL_CONTROLS",
    "LIVE_TRIAL_RUN",
    "create_trial",
    "list_trials",
    "review_observation",
    "revise_observation_evidence",
    "trial_observations",
    "update_trial",
]
