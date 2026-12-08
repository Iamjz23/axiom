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

#: What a published decision must carry to be reproducible.
DECISION_RUN_FIELDS = (
    "baseline_branch_id",
    "baseline_rev",
    "candidate_branch_id",
    "candidate_rev",
    "metric",
    "engine_version",
    "output",
    "baseline_graph",
    "candidate_graph",
    "contract",
    "case_set",
    "evidence_manifest",
    "input_fingerprint",
    "policy_version",
)

__all__ = ["create_decision_run", "list_decision_runs", "DECISION_RUN_FIELDS"]
