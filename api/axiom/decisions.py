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
    preview_decision_run,
    replay_decision_run,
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
    "verification_status",
    "verification_json",
    "request_key",
)

#: Everything a caller supplies. The optional three may be omitted; the rest are
#: required keywords on `create_decision_run`. The five snapshot/fingerprint/
#: policy columns are derived inside its transaction, never passed.
DECISION_RUN_INPUTS = (
    "baseline_branch_id",
    "baseline_rev",
    "candidate_branch_id",
    "candidate_rev",
    "metric",
    "engine_version",
    "output",
    "contract",
    "evidence_manifest",
    "case_set",
)

#: Caller-supplied controls that are not part of the stored comparison: the
#: fingerprint the displayed screen showed, the policy the preview ran under
#: (a different one is a 409 `policy_mismatch`), and the retry key.
DECISION_RUN_CONTROLS = (
    "expected_input_fingerprint",
    "expected_policy_version",
    "request_key",
    # D-02: a legacy client that cannot supply the fingerprint says so, and the
    # run records `stale_check: unchecked`. Without it the fingerprint is required.
    "legacy_unchecked",
)

#: Derived inside the freeze: the canonical snapshots, fingerprint, policy and
#: the verification state a replay may later fill in.
DECISION_RUN_DERIVED = (
    "baseline_snapshot_json",
    "candidate_snapshot_json",
    "input_fingerprint",
    "policy_version",
    "verification_status",
    "verification_json",
)

__all__ = [
    "create_decision_run",
    "list_decision_runs",
    "preview_decision_run",
    "replay_decision_run",
    "DECISION_RUN_FIELDS",
    "DECISION_RUN_INPUTS",
    "DECISION_RUN_DERIVED",
]
