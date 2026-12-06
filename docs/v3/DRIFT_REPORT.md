# AXIOM v3 - drift report

**Date:** 2026-12-05 · **Scope:** `docs/v3/AXIOM-v3-Handbook.md` vs branch `v3` after the EGM
gap-closure pass. Baseline for the pass: `0ab4a70`. Method: three fresh-context audits
(handbook tickets, release gates, structural code review), then the checklist, fixes, full
gate and a second diff review.

## AXIOM-v3-Handbook.md

### Drift closed in this pass

- **T09/G6 - one practice family of three.** Added accountable-handoff and missing-input
  builders in `web/src/domain/mastery.ts`; the family is part of the fingerprint, so a family
  switch cannot inherit mastery. Proven by `web/tests/unit/mastery.test.ts` and
  `tests/e2e/drill.spec.ts`.
- **T11 - no business/role/workflow lenses.** Added a view-only lens to
  `web/src/state/blueprint.ts`, a lens line in `web/src/canvas/Card.tsx`, and the control in
  `web/src/screens/Blueprint.tsx`. Proven by `tests/e2e/handbook.spec.ts`.
- **T07 - no four-tab card drawer.** The inspector now exposes How it works / Inputs /
  Evidence / Practice while keeping every `field-*` control. Proven by the same journey.
- **T07/G4 - source versions unexposed.** The Source drawer can add a new version with the
  same `source_key`; old versions remain listed. Proven by the same journey.
- **T08 - no low/base/high comparison.** `sensitivity()` evaluates both saved branches at
  three volumes and the Compare drawer renders them. Proven by
  `web/tests/unit/compare.test.ts` and the handbook journey.
- **T11 - candidate contract and readiness.** Candidate records now carry payer, decision
  owner, burden owner, new burden, discriminating-test flag and low/base/high cases. Ready
  requires an available sample, a passed condition, an owner, a stop rule and a positive base
  case. Proven by `tests/e2e/opportunity.spec.ts`.
- **T13/G4 - privacy filter.** Private sources and private Field Log observations are refused
  before any provider call (`api/axiom/actions.py`); the external document withholds derived
  figures when private evidence exists (`web/src/domain/documents.ts`). Proven by
  `api/tests/test_actions.py` and `tests/e2e/evidence.spec.ts`.
- **T10/G8 - print/export integrity.** The document carries its revision and a LOCAL DRAFT
  label, prints the current branch, hides the open drawer while printing, and includes the
  locally resolved Battle Card selection. Proven by `tests/e2e/export.spec.ts` and
  `tests/e2e/print.spec.ts`.
- **T05 - capacity hardcoded to the pool named `operator`.** Score bar, compare and practice
  now read the first pool or the process's own pool, so the accounting route reports
  104 of 120 minutes. Proven by `tests/e2e/manual.spec.ts`.
- **T06 - duplicate node id after reload.** `nextNodeNumber` is derived from loaded node ids;
  a second "Add process" after reload creates `step-2`, not a duplicate `step-1`. Proven by
  `tests/e2e/board.spec.ts`.
- **T07 - unit mismatch in "Use this input".** Field Log values are converted at the boundary
  (minutes/hours to seconds, dollars/CAD/USD to cents); 12 minutes no longer becomes 12
  seconds. Proven by `web/tests/unit/fieldlog.test.ts`.
- **T15 - stale preview could be applied.** Accept/Apply compares the captured branch id and
  `base_rev` with the current branch and revision and refuses a stale preview. Proven by
  `tests/e2e/preview.spec.ts` (both an edited revision and a sibling branch).
- **T15 - queued save could be dropped on a branch switch.** `flushSave` drains the in-flight
  and queued saves before switching or forking. The branch identity is part of the action
  result, so an old preview cannot write to a sibling that happens to share the same revision.
- **G4 - provider packet still carried local evidence prose.** `_public_nodes` strips quote,
  source title and local detail before any provider call; a capturing provider test asserts the
  packet contains none of them.
- **G1 - selected branch not restored.** The selected branch id is stored locally and reloaded;
  the child survives a reload. Proven by `tests/e2e/fork.spec.ts`.
- **G9 - keyboard path unverified.** A keyboard-only journey reaches the slider and changes the
  result. Proven by `tests/e2e/handbook.spec.ts`.
- **G5 - timeout/malformed-provider fixtures.** A raising provider and a malformed-output
  provider both fall back with no branch write. Proven by `api/tests/test_actions.py`.
- **G7 - contact role not visible.** The Field Log list renders the contact role, and the
  manual journey asserts it survives reload. Proven by `tests/e2e/manual.spec.ts`.
- **G3 - latency proof measured frame cadence.** The journey now waits for the rendered
  requested-load text to change and uses a blocked workload; p95 is 17.40 ms. Proven by
  `tests/e2e/latency.spec.ts`.

### Remaining accepted divergences

- **M9 / G10 is not run.** T20-T21 need a real posting and a human answer; `REHEARSAL.md` is
  intentionally blank. This is a release condition, not a software defect.
- **Hosted provider is not exercised.** The Gemini adapter exists but no key has been used;
  fixture mode is the release contract.
- **Multi-pool display is a summary.** The score bar names the first pool and lists blocked
  pools; it does not render a per-pool table.
- **Repeated action request id returns 409.** It does not replay a stored preview.
- **One blueprint at a time.** The handbook's personal edition assumes one operator; branch
  selection is supported, a project picker is not.
- **No cancel for a live provider call.** The app makes one bounded synchronous request; the
  30-second timeout is the stop path, and there is no long-running stream to cancel.

No other drift was found in T01-T19 or gates G1-G9 after the full gate run.
