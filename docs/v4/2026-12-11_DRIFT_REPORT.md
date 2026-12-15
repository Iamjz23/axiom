# Drift report — 2026-12-11 (post-W9 audit at `34e991a`)

Full-handbook drift audit against `C:\Users\jerem\Downloads\AXIOM-v4-Implementation-Handbook.md` and `C:\Users\jerem\Projects\axiom` (`v4-completion` @ `34e991a`, schema 38), run sequentially by three isolated Goldfish auditors (`egm-codebase-details`, `egm-implementation-readiness`, `egm-design`) plus direct verification of `infra/ci/verify.sh`, `fixtures/recipes/`, and live UI checks (`M2.4`, `M8.2`, `UX-11`).

Only divergences and verified gaps are listed below. Core `serial-week/1`, `routed-week/1` engine arithmetic, `DATA-1..3`, `PROOF-1..3` ledgers, `M4`–`M7.1` backends, and `W9` field forms are implemented and backed by the `05d12c7` gate (`42` engine, `862` Python + `21` subtests, `941` web unit, `232` journeys) and `278/278` mutation sweep.

---

## AXIOM-v4-Implementation-Handbook.md

### Blockers
- **Observed routing mode (§4 Step 3 & Step 7, L290, L294):** `web/src/engine/routed.mjs` (`L142-178`) implements `observedList` (`ledger.basis = "observed"`, tested in `web/tests/engine/routed.test.mjs:679-880`), but `DecisionCard` (`api/axiom/graph.py:331-354`, `web/src/domain/types.ts:238-255`), `web/src/domain/routedProjection.ts` (`L80-113, 353-361`), and `web/src/inspector/NodeInspector.tsx` (`L759-870`) only support Scenario counts (`standardCases`, `exceptionCases`, `missingCases`). No UI, API, or projection path exists to enter, store, or replay an observed case list.
- **Paired evaluation metrics & stub overrides (§5 EVAL-1/2, M5.3, L230, L431-444):**
  - `api/axiom/paired.py:84` computes `entry["abstentions"] += 0 if row.get("valid_draft") else 1` instead of counting `row.get("abstained")`, causing `docs/v4/paired-evaluation.json` (`L135, 146, 168, 179, 369, 380, 402, 413`) to report `"abstained": 1` alongside `"abstentions": 0` for `challenge` and `battle-card`.
  - `scripts/paired_eval.py:57, 79-80` passes explicit `OfflineProvider` / `CapturingFixture` into `run_case(...)`, overriding `"provider": "stub"` negative citation controls (`v-misleading-citation`, `v-repeated-ambiguous` in `fixtures/evaluation/validation.json:191-264`) and turning `rejected_citations: 1` controls into `0` rejected (`8/8` useful).
  - `scripts/paired_eval.py:85, 94` injects `Settings.for_test` `1000000` micro-USD budget rather than `validation.json:22`'s `2000000`, ignores `--baseline` (`L71, 79`), and `docs/v4/paired-evaluation.json:675-679` omits `"unlisted_actions"` now emitted by `api/axiom/paired.py:161`.
- **Historical `as_of` immutability in `field.denominators` (§5 PROOF-1/2, UX-12):**
  - `api/axiom/field.py:525-532` (`_current_ids`) lacks an `as_of` cutoff, so corrections recorded after `as_of` drop pre-`as_of` `field_first_day` / `field_transfer_attempts` rows from `_learning_section` (`field.py:2156-2168`).
  - `_cohort_report` (`field.py:2273-2337`) calls `_current_ids` without `as_of` and does not filter `field_cohorts`, `field_usability_sessions`, `field_interviews`, `field_use_decisions`, or `field_destination_proofs` by `as_of`.
- **Release & restore-drill receipt drift (§3 M0.2, §8 L625-632):**
  - `docs/v4/restore-drill-ui.json` (`L10-14`) carries `"commit": "10a384863c2c2ccd05c09a194710eb6b5d8ca0f5"`, `"dirty": true`, and `"input_digest_sha256": "7c49808c..."`, which does not match `05d12c7` / `34e991a` or `STATE.md:16` (`5133946`, `6df913d88...`).
  - `infra/ci/verify.sh:81, 87, 90, 99` runs `mutants.test.mjs` (not `mutants.mjs`, which ran out-of-band in 4 shards), and runs `restore_drill.py` before `web build` and `playwright test` without `AXIOM_DRILL_RECORD=1`.

### Majors
- **Post-split downstream reunion blocked (§4 Step 1 & fixture L288, L301-312):** `web/src/domain/connections.ts:47-62` (`allowsOutcomeMerge`) restricts merges strictly to `economics` nodes (`L53`), and `routedProjection.ts:162, 203-207` rejects shared post-split steps (`shared_step`), preventing a shared process step before Outcome.
- **Routed board pool wiring mismatch (§4 Step 4 & Step 7, L291, L294):** `routedProjection.ts:238-248, 398, 452` reads only `process.data.resourceId` and ignores `uses_resource` wires, while `NodeInspector.tsx:585-757` exposes no `resourceId` field on `process` cards and `routeEdit.ts:322-402` does not sync `resourceId`.
- **Counterfactual & sensitivity routed gaps (§4 L331-332, UX-05 L486):**
  - `CounterfactualPanel.tsx:240-245` (`applyFlip`) sets `standardCases + exceptionCases = total` without preserving `missingCases`, triggering `count_mismatch` when `missingCases > 0`; routed mode also restricts sweeps to `exceptions` only (`L124-127, 468-476`).
  - `ComparePanel.tsx:233-242` replaces `#sweep-block` in routed mode with a synchronous fixed table and `routedComparison.ts:144-173` compares against `decision.data.baselineSeconds` rather than the baseline branch's own graph; serial mode `ComparePanel.tsx:1187` hardcodes `"Reviewer minutes"`.
- **Challenge loop runs 2 of 6 mechanism presets (§4 L334-335):** `web/src/panels/LoopPanel.tsx:126-129` (`CANDIDATES`) only runs `collect_earlier` and `assist_and_review`, omitting `standardize_artifact`, `batch_compatible`, and `change_ownership` (all typed in `mechanisms.ts:1582-1589`; `change_offer` is non-executable). Legacy `web/src/domain/presets.ts` with demo constants remains.
- **Workspace shell, layer/case drill-down, & live UX-11 findings (UX-02, UX-04, UX-07, UX-11):**
  - `Blueprint.tsx` (2,398 lines) still exposes 21+ flat top-bar buttons; floating `div.board-toolbar` occludes top-row canvas cards (`Invoice exceptions`, `Clerk minutes`, `Reviewer minutes`, `Exceptions released`); at `1280x799`, `Weekly result` is clipped below the fold.
  - `Card.tsx:80-113` (`lensLine`) has no branch for `data.family === "decision"`, falling through to `action` text; `resultStrip.ts:86-98` foregrounds `"Modeled contribution / week"` on custom non-pack routed boards even with unknown price.
  - `Board.tsx:375-384, 540-582` (`#route-case-set`) reads only manual `exceptionRegister` rows and ignores `routed.mjs`'s `result.trace`; `Case contract` and `Register` contradict on `EXC-2055` (`held` vs `released`); `Inspector -> Evidence` tab on Evidence cards displays `"Claims attached to this card: none."` while claim source details sit under `Inputs` (and hide `private` share scope).
  - `FieldRecordsPanel.tsx:76-90` uses `aria-pressed` instead of `aria-selected` on `role="tab"` and omits `role="tabpanel"`.
  - `InterviewRecord.tsx:101-125, 265-383` (`addCase`) leaks `sourceId`, `artifactDate`, `artifactWhere`, and `shareable` across added cases, permits submit without `Recorded by`, and accepts 0-case interviews without warning.
- **`ai_runs.action` CHECK constraint bypassed via `PRAGMA` (§5 AI-1, PROOF-1):** `api/axiom/schema.sql:153` still allows only the 5 legacy actions, while `api/axiom/actions.py:44-51, 835-849` sets `PRAGMA ignore_check_constraints=ON` for `audit`, `stress`, and `teach-defend`.
- **Standard/staged import routes reject `DATA-1`/`DATA-3` fields (§5 DATA-1/3):** `api/axiom/routes.py:167-186` (`ImportMappingIn`) omits `item_key`, `object_keys`, and `grain` (only `api/axiom/import_depth_api.py:33-54` accepts them).
- **Protocol draft assistance overwrite & commercial/field edge cases (§5 PROOF-1, UX-09, UX-12):**
  - `api/axiom/protocol.py:739-741` discards `draft["assistance_json"]` on `finalize_session` if non-empty `prompts` is passed.
  - `api/axiom/schema.sql:895-898` (`commercial_artifacts_money` trigger) omits `scoped_offer` and `signed_order` currency consistency; `api/axiom/proof_routes.py:97-132` (`ArtifactIn`) omits `observed_on` read by `engagements.py:242-247`.
  - `api/axiom/field.py:2017-2021` (`record_usability`) validates `mm:ss` task offsets against clock length but omits ISO task timestamps and `active_minutes <= length`.
- **Restore drill depth gaps (§8 L627-629):** `api/axiom/drills.py:341` tests a synthetic SQL error string instead of mid-migration failure on actual migration scripts (`014`–`038`), `open_under_original_runtime` (`L567-606`) checks SQLite table/column parity rather than an old binary, and `fixtures/release/shadow/recorded.json` has `classifications: []`.

### Nits
- `package.json:5` and `api/pyproject.toml:4` still describe `AXIOM v3`.
- `api/tests/corpus_harness.py:286-288`, `test_skills.py:40-42`, `test_import_depth.py:29-31` keep stale comments about `main.py` not mounting routers (`main.py:124-125` mounts both).
- `ComparePanel.tsx:642` serializes `deferredNodes`-backed `sweep` after comparing with `freshSweep` (`L595-596`); `CommercialArtifactForm.tsx:37` initializes `kind` to `"cash_receipt"`; drag-connect on `context` pins always defaults to `"information"` (`Blueprint.tsx:2404`); `Counts -> Recorded sessions` proof lines omit `(rehearsal)` on rehearsal entries; UI strings contain `"a operator"` / `"a interview"`.

---

## docs/v4/ (Release, Qualification, State & Evidence Records)

- **`STATE.md` (`L16, 24`):** Still cites stale `restore-drill-ui.json` commit `5133946` and digest `6df913d88...` (file is at `10a3848` / `7c49808c...`), and retains an obsolete `# Loop state - AXIOM v4 (handbook 2026-12-08) - CLOSED 2026-12-10` banner below the W8/W9 addendum.
- **`docs/v4/2026-12-09_RELEASE.md` (`L1, 18-34, 97, 161-167`):** Title/filename remain dated `2026-12-09` while documenting `2026-12-11` W9 records; `L97` cites an independent verifier from pre-W8 (`f5046a5`), while both W8 and W9 EGM loops stopped at their 5-round cap without two consecutive clean rounds (not formally converged).
- **`docs/v4/2026-12-09_M5-EVIDENCE.md` (`L99-113`):** Still prints an obsolete 5-action paired table instead of the 8-action `validation.json` results in `paired-evaluation.json`.
- **`docs/v4/QUALIFICATION.md`:** Still dates `2026-12-10` and states M2.4 / M8.2 / UX-11 as `"not run"` (correct as field status — note only solo-proxy runs exist so far on `2026-12-11` in `C:\Users\jerem\Documents\AXIOM-solo\`, which do NOT close any external gate).
