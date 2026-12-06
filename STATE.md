# Loop state — AXIOM v3

**Pause:** false
**Pattern:** handoff-cap / release verification
**Last updated:** 2026-12-05

## High priority

- [ ] Load Loop constraints and budget; record the run.
- [ ] Run loop-triage over the current tree and open handbook items.
- [ ] Run an independent loop-verifier pass on the latest change.
- [ ] Run egm-review-loop against the handbook with fresh Goldfish reviewers.
- [ ] Resolve review findings, re-run `infra/ci/verify.sh`, commit.
- [ ] Record M9 as human-gated, not run.

## Watchlist

- M9 / T20-T21: real posting and human answer required.
- Hosted provider: no key; fixture mode is the release contract.
- Server-side cancellation endpoint: client cancel only.
- Idempotent preview replay is process-local; a restart returns 409.

## Exit condition

No Blocker or Major finding remains from the loop verifier and the EGM review loop, and the full
gate is `CI OK`.
