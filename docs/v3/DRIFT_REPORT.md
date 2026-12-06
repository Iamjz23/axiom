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
- **G7 - contact role not visible.** The Field Log list renders the contact role, question id and
  numerator/denominator, and the manual journey asserts they survive reload.
- **T07/G4 - source permission could not change.** `PATCH /api/sources/{id}/share` withdraws or
  grants permission without touching the immutable text; the drawer exposes it. Proven by
  `test_source_permission_can_change_without_touching_text` and the handbook journey.
- **T13/G4 - action excerpt preview.** A shareable source can be selected in the Preview drawer,
  its exact 200-code-point excerpt shown before sending, and only then included in the packet.
  Proven by `tests/e2e/preview.spec.ts`.
- **T05 - multi-pool display.** The score bar renders a pool table with state and used/available
  minutes, and Compare adds a Pools row. Proven by `tests/e2e/manual.spec.ts`.
- **T13 - repeated request id.** A repeated request id with the same fingerprint returns the
  in-memory preview and does not reserve again; a different fingerprint returns 409. Proven by
  `test_duplicate_request_id_replays_the_same_preview`.
- **T06 - project list.** The Projects drawer lists saved blueprints, opens a selected baseline
  or saved child, and the last opened project is restored after reload. Proven by
  `tests/e2e/projects.spec.ts`.
- **T13 - cancel.** The Preview drawer aborts the client request and discards a late response;
  the bounded server request may still finish and settle. Proven by the cancel control, the
  client abort path and `tests/e2e/preview.spec.ts` "cancelled".
- **T15 - Challenge preview wrote the current branch.** "Keep question" now forks first and
  writes the question on the child; the journey asserts the branch count moves from 2 to 3.
- **T07/G4 - Field Log permission.** `PATCH /api/logs/{id}/share` can make an observation
  shareable or private; the drawer exposes it, so the refusal message's remedy now exists.
  Proven by `test_a_private_observation_blocks_a_request` (block, share, retry succeeds).
- **G4 - export privacy across a fork.** The state/detail payload carries a blueprint-wide
  private-observation count; the document redacts it on a child branch too. Proven by the
  evidence journey's fork-and-export assertion.
- **T07 - requested volume apply.** A requested-volume log now updates the top-level engine
  input as well as the demand card; the result changes immediately and matches the save.
  Proven by the state unit test.
- **T19 - gate preconditions.** `verify.sh` clears `AXIOM_E2E_BASE`, `AXIOM_DB` and
  `AXIOM_WEB_DIST`, so it cannot silently test an arbitrary origin or database; the release
  rehearsal lists the install steps for a fresh checkout.
- **G3 - latency proof measured frame cadence.** The journey now waits for the rendered
  requested-load text to change and uses a blocked workload; p95 is 17.40 ms. Proven by
  `tests/e2e/latency.spec.ts`.

### Remaining accepted divergences

- **M9 / G10 is not run.** T20-T21 need a real posting and a human answer; `REHEARSAL.md` is
  intentionally blank. This is a release condition, not a software defect.
- **Hosted provider is not exercised.** The Gemini adapter exists but no key has been used;
  fixture mode is the release contract.
- **One active blueprint at a time.** The Projects drawer can switch saved blueprints; there
  is no concurrent workspace or collaboration.
- **Cancel discards the client preview.** The server request is bounded and may still finish
  and settle; there is no server-side cancellation endpoint.

No other drift was found in T01-T19 or gates G1-G9 after the full gate run.
