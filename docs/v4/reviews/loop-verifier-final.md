# Loop verifier — final (v4-completion @ e9b330a)

## Verdict: APPROVE

One line: all four prior rejection reasons are closed in code and regression tests, the gate and mutation receipts reproduce exactly, and the full API/web suites pass with no skips; only minor documentation/test-strength findings remain.

### Repo and scope

HEAD `e9b330ae6ad58685e5250a24aec2eee5c6e7fa50` on `v4-completion`; `git status --porcelain` was empty before this verdict. `git merge-base --is-ancestor f5046a5 HEAD` exit 0. The verdict is the only file this verifier writes. `f5046a5..HEAD` changes only `STATE.md`, `docs/v4`, and `egm_lite_checklist.md`; no working input changed after the gate.

### The four prior rejection reasons

1. **Version conflict — closed.** `api/axiom/fixtures.py:122-136` now keys a conflict on `(source_id, source_version_id)`: it skips only when both the source *and* version match. Probe at HEAD: same source/same version → `None`; same source/v1 vs v2 → `('four minutes…', 'twelve minutes…')`; two sources → conflict. `api/tests/test_evaluation_corpus.py:235-262` asserts the same-version negative, the two-source positive, and the new two-version positive. The re-anchored mutant `W7c-conflict-two-sources` was re-run: **caught**, reported failing `test_conflict_detection_needs_two_sources_not_only_two_numbers` (baseline 6 passed, restored 6 passed).

2. **Drill snapshot — closed.** `api/tests/test_drills.py:105-121` builds the v13 database, snapshots it, rewrites the pre-upgrade `field_logs` row, snapshots again, and asserts `drills.snapshot_preserved(before, after) is False`. The helpers are the ones the drill uses (`api/axiom/drills.py:401-424`, including `pre_upgrade_rows_survived`). Targeted pytest for this test passed; the full API suite includes it.

3. **Counterfactual pool load — closed.** `web/tests/unit/compare.test.ts:501` asserts `side.poolLoads.every((pool) => pool.usedMinutes === null)` for the incomplete-load case. `web/src/domain/compare.ts:528-530` maps missing `usedTicks` to `null` rather than `minimumTicks`; `web/src/engine/simulate.mjs:142-143` emits `usedTicks: null` and a `minimumTicks` lower bound. The assertion is not vacuous: the engine still returns one requested pool for that graph. Targeted compare suite 24/24 passed.

4. **Work-layer multi-wire — closed.** `web/src/domain/layers.ts:280-287` now filters `uses_resource` wires whose source is a `constraint` card and takes `.at(-1)`, matching `web/src/domain/project.ts:100-106` (last constraint wire wins). `web/tests/unit/layers.test.ts:185-217` adds a second constraint wire and asserts the text names **Backup pool** and not **Operator time**. Targeted layers suite 9/9 passed.

### Gate receipt

- Receipt: commit `f5046a5efd670eaf84abfe4e2b27b71067d9a38f` (ancestor of HEAD), `dirty=false`, 499 inputs, digest `d105cb1433c2d2c8f645ba44dd514f226da04aa97615efcaa5c2a9ccf26a9d90`.
- I rebuilt the input list with the shipped `INPUT_ROOTS`/`SKIP` over `git ls-files --cached --others --exclude-standard`: **499 files, digest `d105cb14…` — exact**, no missing inputs.
- I re-derived the receipt from the stored transcript at HEAD with `receipt.mjs`: **CI OK**, 499 inputs, same digest, engine **36**, Python **720** + **21** subtests, web unit **805**, journeys **196**, schema **35**, release **4.0.0**, bundle **1,229.01 kB / 358.94 kB gzip**, failed **0**. The log's own final line records `f5046a5efd67 · dirty=false · 499 inputs · digest d105cb14…`.

### Mutation receipt

- 239 entries, exactly the `CASES` ids once each and in order: **236 real + 3 controls**.
- All 236 real cases are `caught`, every one names the intended test, has non-zero exit and non-empty clean/restored runs. Controls `CONTROL-no-op`, `CONTROL-no-op-receipt`, `CONTROL-no-op-web` are all **NOT CAUGHT**. Receipt commit `f5046a5`.
- The updated `W7c-conflict-two-sources` entry is present, caught, and names the new version-conflict test.

### Re-runs (independent)

- `node --test infra/ci/mutants.test.mjs`: **26 passed, 0 failed, 0 skipped**.
- `node --test infra/ci/receipt.test.mjs`: **28 passed, 0 failed, 0 skipped**.
- `pytest api/tests`: **720 passed, 1 warning, 21 subtests passed in 124.20s**, exit 0.
- `pnpm --filter web typecheck`: exit 0.
- `pnpm --filter web test`: **75 files, 805 tests passed**, exit 0.
- `pnpm --filter web build`: exit 0; **1,229.01 kB, gzip 358.94 kB**.
- Engine suite: **36 passed, 0 skipped**.
- Targeted regressions: API version-conflict + drill snapshot **2 passed**; web compare + layers **33 passed**.
- Journeys were not re-run per instruction (no Playwright, port 8011); the gate transcript records **196 passed**.

### No cheating / docs

- No test was skipped or disabled in any re-run. The `ccee947..HEAD` diff adds no `.skip`/`.only`/`xit`/`xfail`/pytest skip and changes no runner config or lockfile.
- Documented counts match the receipts: `STATE.md:9-13`, `docs/v4/2026-12-09_RELEASE.md:78-79`, `docs/v4/2026-12-10_DRIFT_REPORT.md:13-14`, `egm_lite_checklist.md:205-207`, and `docs/v4/reviews/egm-review-loop-final.md:41-46` all state 36 engine / 720 Python + 21 subtests / 805 web / 196 journeys / 499 inputs / schema 35 / 236-236 mutation.

### Remaining (minor, non-blocking) findings

1. `STATE.md:11` still records the previous build size **1,210.33 kB (353.86 gzip)**; the gate receipt, gate log and a fresh build all say **1,229.01 kB (358.94 gzip)**. Cosmetic documentation drift only.
2. The new layers two-wire case uses two **constraint** wires, so it still passes under the pre-fix unfiltered code: it protects last-wins, but not the constraint-source filter itself. The shipped filter is correct and matches `project.ts`; a future regression in the filter would not be caught by this test or by the existing `M3.3-work-id-pool` mutant.
3. The drill snapshot test exercises `snapshot_of`/`snapshot_preserved` directly; it would not catch removal of the `snapshot_preserved` call from `run_all` (the report-level `pre_upgrade_rows_survived` assertion would still need the call to produce its value, but a hard-coded `True` would not fail this test).

None of these changes a receipt number, a test result, or any of the four closures.
