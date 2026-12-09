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
    review_observation,
    trial_observations,
    update_trial,
)

#: The controls a live trial must name before it starts (handbook section 8 and
#: M6.1). The frozen compared run is required alongside them and is checked
#: against the decision-run table, so it is a reference rather than a text control.
LIVE_TRIAL_CONTROLS = (
    "threshold",
    "baseline",
    "comparison_method",
    "schedule",
    "data_custodian",
    "shifted_burden",
    "next_review",
    "approver",
    "stopper",
    "period",
    "exception_handling",
    "rollback",
)
LIVE_TRIAL_RUN = "decision_run_id"

__all__ = [
    "create_trial",
    "list_trials",
    "review_observation",
    "trial_observations",
    "update_trial",
    "LIVE_TRIAL_CONTROLS",
    "LIVE_TRIAL_RUN",
]
