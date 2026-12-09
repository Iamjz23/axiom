"""One owner for the live-trial control set (handbook section 8 and M6.1).

The store's refusal, the record's `controls_complete` flag, the
`preregistered` flag and the named module all read this tuple, so adding a
control cannot leave a derived flag stale.
"""

from __future__ import annotations

CONTROLS = {
    "decision_run_id": "the frozen compared run",
    "threshold": "the threshold",
    "baseline": "the baseline",
    "comparison_method": "the comparison method",
    "schedule": "the intended schedule",
    "data_custodian": "the data custodian",
    "next_review": "the review date",
    "shifted_burden": "how shifted burden is measured",
    "approver": "who can approve it",
    "stopper": "who can stop it",
    "period": "the period",
    "exception_handling": "exception handling",
    "rollback": "rollback",
}

LIVE_TRIAL_RUN = "decision_run_id"

#: The text controls a live trial must name; the run is a checked reference.
LIVE_TRIAL_CONTROLS = tuple(key for key in CONTROLS if key != LIVE_TRIAL_RUN)

#: The preregistration fields, all of which must be set before a strategy is
#: frozen (the run is required separately).
PREREGISTRATION_FIELDS = (
    "threshold",
    "baseline",
    "comparison_method",
    "schedule",
    "data_custodian",
    "shifted_burden",
    "next_review",
)

#: Everything a live trial committed to before it began: the preregistration and
#: the five controls. In place these cannot change once the trial exists (D-43);
#: a correction is an appended amendment that keeps the original.
FROZEN_AFTER_START = tuple(
    dict.fromkeys(
        (*PREREGISTRATION_FIELDS, *(key for key in LIVE_TRIAL_CONTROLS))
    )
)

__all__ = [
    "CONTROLS",
    "FROZEN_AFTER_START",
    "LIVE_TRIAL_CONTROLS",
    "LIVE_TRIAL_RUN",
    "PREREGISTRATION_FIELDS",
]
