# Waves 4c–7 — Goldfish review

Scope: commits `44fbefb^..2f30d12` on `v4-completion`, read from the committed tree only (working-tree edits by another worker ignored). Verdict: the waves contain real work — the import depth, interruption tests and release-fixture migrations are not cosmetic — but the release evidence is not yet trustworthy. Five P1s let a wrong number, a false “caught”, or a replay against the wrong baseline survive. The wave should not be claimed as delivered until F-01 through F-05 are fixed with regressions.

## F-01 · P1 · `infra/ci/mutants.mjs:2346` (also :2250, :2312)

**Defect:** The new “credit only the intended failing test” rule is still a substring test. `judgeMutated` credits a real case when `counts.failed > 0` and `run.output.includes(expect)`. Node’s default reporter prints every test, including passing ones (`✔ intended test`); a different test can fail while the intended test passed, and the mutation is still recorded `caught` with `names_the_intended_test: true`. Probe: `judgeMutated("node", {output:"✔ intended test\n✖ different test\nℹ fail 1", status:1}, "intended test")` returns `{"caught":true}`. `failingTestName` (:2250) is recorded but never used for credit, so the receipt can claim the named test failed when it did not. This contradicts F11’s own catalogue entry and the receipt contract at :2534.

**Fix:** Require the parsed failing test to equal the intended test (per runner), not merely appear in output; for node, require a `✖` line containing it. Set `names_the_intended_test` from that parsed comparison. Add self-tests for all three runners with the intended test passing and another test failing.

## F-02 · P1 · `api/axiom/imports/rows.py:555-578`

**Defect:** Cancellation netting chooses `earlier[0]` before checking available units. If that first earlier sale is already fully reversed, the code marks the cancellation `unresolved` and never tries another earlier sale with units left. Probe: two one-unit sales of item A followed by two `-1` cancellations produces one `reversal` and one `unresolved`; the cohort keeps 1 unit/500 minor instead of netting to zero. The file can support the second reversal, so a resolvable cancellation is excluded from money. No test covers two cancellations against two sales.

**Fix:** Filter earlier candidates to those with `available > 0` before selecting, allocate in file/time order, and settle the remainder. Add the two-sales/two-cancellations case plus a partial-reversal case to `test_import_depth.py`.

## F-03 · P1 · `web/src/panels/LoopPanel.tsx:29,311,337-346`; `api/axiom/store.py:4391`

**Defect:** “Resume with a larger budget” changes only the client state. `resumeLoop(state, RESUME_BUDGET)` uses 6 replays/30 minutes, but the advance body sends no budget, and `advance_loop_run` checks `json.loads(run["budget_json"])` — the original 3/20. A run paused at 3 replays resumes in-session to a 4th replay, then the advance returns `loop_budget` 409 and the transaction rolls back; the panel has already shown the unsaved 4th settlement. The persisted ledger and the screen disagree.

**Fix:** Add a validated budget update to the advance/resume path (same transaction, never lowering below settled replays), persist it and return the applied budget; only update client state from the server response.

## F-04 · P1 · `web/src/panels/LoopPanel.tsx:98-177,212-225,252,311`

**Defect:** The run’s frozen baseline is stored by the server, but resume replays against the live graph. `request()` rebuilds `LoopRequest` from the current `nodes`/`edges`, `ApiRun`/`recordFromApi` never carry the returned `baseline`, and the restored state is advanced with `request()`. After a branch edit and reload, the same run re-evaluates previews and metrics on the edited graph while the UI still shows the frozen digest and branch name. This defeats the W6b claim that every round replays against one stored baseline.

**Fix:** Carry `baseline.nodes`/`baseline.edges` into the restored state and build the replay request from them; compare the computed digest with the stored one before advancing. Add a web test that edits the live graph, restores the run, and asserts metrics are unchanged.

## F-05 · P1 · `api/axiom/skills.py:100-110`; `api/axiom/evaluation.py:595-606,632-635`; `api/tests/test_skills.py:143`

**Defect:** The registry’s published rubric is not the rubric that decides `useful`. For `rewire`, `owner` is checked only when the payload contains one (:634), so a response with no owner gets `useful=True` (probe: met `["applicable patch","burden","rollback"]`, missing `[]`) even though `RUBRICS["rewire"]` requires `owner`. For `challenge`, the instrument adds `falsifiable prediction` and `failure if ignored` and conditionally omits `who can answer`/`answer that would change the decision`, so it measures a different set from the four published labels. The test only asserts the published labels are a subset of what was reported (:143), which cannot fail when a criterion disappears; the comment at :100-101 claims exact agreement.

**Fix:** Make `_criteria` emit exactly the registry tuple for each action, unconditionally (report missing fields as missing), and assert set equality between `RUBRICS[action]` and `criteria_met | criteria_missing` in `test_skills.py`. Add a no-owner rewire case asserting `useful is False`.

## F-06 · P2 · `web/src/state/blueprint.ts:382-400`; `web/src/domain/routeEdit.ts:7`

**Defect:** Split insertion bypasses the connection contract. `planSplitInsertion` runs `planInsert` for the split, then appends `split→exceptionStep` and `exceptionStep→after` edges directly. When `after` already receives volume (the seed’s `print→score`), the appended edge is exactly what `validateConnection` refuses at `connections.ts:159-164` (“A step takes one incoming wire”). The e2e/state tests assert both arms exist, so they lock the bypass. The module comment says every gesture asks the plan module “so one input mode cannot accept a wire another refuses”; the insertion menu does not.

**Fix:** Validate every appended edge through `planConnect`/`validateConnection` (or make the routed outcome boundary an explicit exception and apply it everywhere), and add an equivalence test comparing the inserted graph with the same wires made by click/form gestures. Preview and apply already share one plan; keep that, but do not append unvalidated edges after it.

## F-07 · P2 · `api/axiom/imports/diff.py:45-56,58-75,178`

**Defect:** A second-export preview can report a “correction” for a row whose own values did not change. `_facts` includes derived netting fields (`cancellation_status`, `cancellation_units`, `reversal_units`), but `_changed_fields` only compares quantity, price, role, activity, disposition and raw columns. Adding a cancellation changes the original sale’s `reversal_units`; `_facts` differs, the row is appended to `corrected` with `fields: []`, and the corrected counters move. The docstring says a correction is a changed amount or actor; this is a derived state change counted in the correction denominator.

**Fix:** Base the match/change decision on the row’s own content only; report netting changes as a separate derived category, or recompute both sides under the same netting and compare only source fields.

## F-08 · P2 · `docs/v4/2026-12-09_RELEASE.md:53-58`; `docs/v4/2026-12-09_M3-EVIDENCE.md:158-162`

**Defect:** The release dossier’s failed-case scope contradicts the evidence page it cites. The dossier says the old route completes 6 cases at 18 reviewer minutes; M3-EVIDENCE says the old route is “the ten cases at the recorded baseline (30 minutes), not a capacity-floored count inside the routed pool.” Both cannot describe the same comparison. The 6/18 figure is a capacity-floored subset while the routed 20-of-19 asks for the full ten, so the dossier compares different denominators and makes the failure look like a throughput comparison it is not.

**Fix:** State the ten-case/30-minute baseline and the 20-of-19 routed request, or explicitly label the 6-case reading as capacity-floored and reconcile it with M3’s stated rule.

## F-09 · P2 · `web/src/domain/layers.ts:102-108,118-119`

**Defect:** The Decision layer can name an unrelated claim as the authority. When no endpoint has a reviewer-named gate or an attached claim, `claimPool` falls back to every evidence card on the branch, and both `authority` and `missing` then name `claimPool[0]`. The wire’s decision is presented as resting on a claim that is not attached to either end. The docstring says the reading “does not invent” an authority; this is a branch-wide guess.

**Fix:** Use only attached evidence and endpoint gates; if none is present, return “No authority source is recorded” and “No missing approval is recorded” instead of a branch claim. Add a wire with no attached evidence and an unrelated evidence card.

## F-10 · P2 · `api/axiom/artifacts_api.py:657-678`; `api/axiom/engagements.py:340`

**Defect:** A recorded decline or no-response loses its observed date. `AnswerIn` requires `observed_on`, but `record_answer` passes no date to `engagements.record_artifact`, which writes `_now()` into `created_at`; the post-artifact log then prints `_date(row["created_at"])`. A refusal observed on 1 December and entered on 10 December appears dated 10 December, so the release’s dated “decline/no-response retained” record is false at the exact field it preserves.

**Fix:** Persist `observed_on` separately (or pass a validated observed date into the artifact record) and read that in the tracking slots; keep `created_at` as entry time. Add an as-of/date assertion in `test_artifacts_tracking.py`.
