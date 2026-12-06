# Loop state - AXIOM v3

**Pause:** false
**Pattern:** handoff-cap / release verification
**Last updated:** 2026-12-05

## High priority

- [x] Load Loop constraints and budget; record the run.
- [x] Run loop-triage over the current tree and open handbook items.
- [x] Run an independent loop-verifier pass on the latest change.
- [x] Run egm-review-loop against the release record with fresh Goldfish reviewers.
- [x] Resolve review findings, re-run `infra/ci/verify.sh`, commit.
- [x] Record M9 as human-gated, not run.

## Watchlist

- M9 / T20-T21: real posting and human answer required.
- Hosted provider: no key; fixture mode is the release contract.
- Server-side cancellation endpoint: client cancel only.
- Idempotent preview replay is process-local; a restart returns 409.

## Exit condition

Met: loop-verifier APPROVE, both Goldfish reviewers [✅ LGTM], full gate `CI OK`.
