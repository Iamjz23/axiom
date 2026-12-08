"""Frozen decision runs (handbook section 4, "decision_runs"; section 9 layout).

Handbook section 4 names `decisions.py` as the module that "freezes two revisions
and an evidence manifest", and section 9's suggested layout lists it beside
`trials.py`. The implementation lives in `store.py` with the other transactional
operations, because a freeze is one short transaction over the same connection
factory as everything else. This module is the named entry point the layout asks
for: it re-exports the operations and documents what a frozen run means, so a
reader looking for `decisions.py` finds the contract rather than a dead path.

A frozen run is immutable by construction: it stores both canonical graph
snapshots, the contract, the case set, the evidence manifest, an input
fingerprint, a policy version and the engine version. A later edit to either
branch cannot change what the run was evaluated on.
"""

from __future__ import annotations

from .store import (
    create_decision_run,
    list_decision_runs,
)

#: Every column a frozen run stores, in the order the table declares them.
#: Kept beside the module so a reader can check a run's completeness against the
#: schema without reading the insert statement. The first six are the arguments
#: `create_decision_run` takes; the rest are derived inside its transaction.
DECISION_RUN_FIELDS = (
    "baseline_branch_id",
    "baseline_rev",
    "candidate_branch_id",
    "candidate_rev",
    "metric",
    "engine_version",
    "output_json",
    "baseline_snapshot_json",
    "candidate_snapshot_json",
    "contract_json",
    "evidence_manifest_json",
    "case_set_json",
    "input_fingerprint",
    "policy_version",
)

#: The subset a caller supplies; everything else is computed from the input.
DECISION_RUN_INPUTS = DECISION_RUN_FIELDS[:6]

__all__ = [
    "create_decision_run",
    "list_decision_runs",
    "DECISION_RUN_FIELDS",
    "DECISION_RUN_INPUTS",
]
