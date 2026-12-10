# EGM loop W8 round 1: spec conformance / implementation readiness

Reviewer: implementation-readiness Goldfish, fresh context. Mode: REVIEW.
Target: `git diff e661f3f..HEAD` (W8a-W8h, HEAD 722e39f) and its evidence records.
Spec: `AXIOM-v4-Implementation-Handbook.md`. Not re-reported (already known): absent decision-run manifest freezing as verified, `field.denominators` ignoring `as_of` for cash, Audit bag-of-words topic matching, duplicated `drills.py` constants, `paired.compare` dropping unlisted actions.

Targeted tests I ran, all green: `test_evaluation`, `test_paired`, `test_skills`, `test_cash_event_period`, `test_gate_source`, `test_evaluation_corpus`, `test_evidence_manifest`, `test_protocol_practice`, `test_import_projection`, `test_friction_records`, `test_drills`; vitest `stress`, `loop`, `routedProjection`, `protocolPanel`; `node --test routed.test.mjs` (24/24). The findings below are gaps between what those tests assert and what the handbook's acceptance text asks for, and between records and code. None is a failing test.

Overall: most W8a-W8g oracles are met by code and tests, and the new records are mostly honest about limits. The substantive gaps are in W8g (the drill and the perf probe), the human-study pin, one unreachable feature family (Audit/Stress), and a recovery dead end in the W8a freeze path.

---

## Findings

### 🟡 S1. Restore drill step 1 does not record the trial observation or decision-run fingerprint before migration
- Handbook line 625 (drill step 1): "Record counts by table, a selected old graph hash, source version + quote, trial observation and decision-run fingerprint."
- `api/axiom/drills.py:507-516` and `:541-546` read `trial_observations` and `decision_runs` only `if` those tables exist. The drill's pre-migration subject is the saved schema-13 fixture (`build_saved_project_v13`, `:463`). I ran `record_before(build_saved_project_v13(...))`: `schema 13`, `trial_observation None`, `decision_run None`, `field_observation None`.
- Trial and run facts are first recorded after migration, by `seed_journey` (`:884-982`). That makes them a post-upgrade comparison (step 4), not the "before migration" record the handbook asks for. `docs/v4/2026-12-09_M8-EVIDENCE.md` (step 1 row) lists only graph hash, source version and quote digest, but the RELEASE row (`2026-12-09_RELEASE.md:50`) calls the whole six-step drill "delivered" with no such caveat. `test_the_record_is_bound...` (`test_drills.py:311`) asserts hashes only.
- Fix: add a second pre-migration subject at the current schema (or a populated v13+ run) carrying a frozen run and a trial observation, and require both non-null in `record_before` for that subject. Otherwise state the limit in the M8 "Not covered" list and the RELEASE row.

### 🟡 S2. Step 6 (UI close) is accepted from a self-asserted, unbound JSON file
- Handbook line 630: close the drill in the UI, "record the observed time, data cutoff and any lost/reconciled edits. Publish the actual restore result."
- `drills.py:1066-1103` (`ui_close_recorded`) only checks that `docs/v4/restore-drill-ui.json` exists, has six `true` booleans, `observed_ms > 0`, a cutoff and integer edit counts. The file (`docs/v4/restore-drill-ui.json`) carries no commit, tree digest, schema number or database digest. The spec writes it only when `AXIOM_DRILL_RECORD=1` (`restore-drill.spec.ts:~190`).
- Consequence: the committed record passes the drill after any later code or schema change, and a hand-edited file passes. Step 6 is evidence of one past run, not a property the gate re-establishes. The M8 record says "all `true` in the last run" but nothing ties "last run" to this tree.
- Fix: write `code.commit` (or input digest) and `schema` into the record and have `ui_close_recorded` return `recorded: false` when they differ from the current gate inputs, or label the field as historical in the drill output.

### 🟡 S3. Perf probe: representative-graph keyboard budget fails in the committed baseline and is never asserted; the visible-correct-result measure has no budget
- Handbook UX-08 (line 492): set p95 budgets, "Measure long tasks, dropped frames and the time to a visibly correct result."
- `docs/v4/perf-baseline.json:347-354`: `representative.keyboard` p95 48.1 ms against budget 45, `"passed": false`. `tests/e2e/perf-probe.spec.ts:1021-1033` asserts no `representative.*` edit, commit or keyboard budget (the `representativeKeyboard` stats are computed at `:841` and `:1005-1008` but not `expect`ed). So a failed budget is committed as the baseline, and no record (RELEASE:98-101, M8) mentions it.
- `rapidEditViewport.inputToPaint` (the time to a visibly correct result under rapid edits) is p50 405 ms / p95 719 ms with no budget and no assertion. The only gate on that scenario is `longestTaskMs <= 1505` (spec `:1032`), which is about twice the observed 702 ms.
- Fix: assert the representative edit/commit/keyboard budgets, or record the keyboard miss as a known deviation in the evidence; add an `inputToPaint` p95 budget derived from the baseline, or state that no budget exists for it.

### 🟡 S4. Perf baseline retains raw samples for only two of the measures
- Handbook line 492: "Retain raw samples and browser/device/version."
- `perf-baseline.json` has raw arrays only at `/commit/samplesMs` (20) and `/edit/samplesMs` (100). Open (cold n=1, warm 10), drag, keyboard, rapid-edit input-to-paint, both sweeps' evaluation/paint/total, and every `representative.*` measure keep summary statistics only. Hardware and browser are present.
- Fix: write the per-sample arrays for every measure (the spec already collects them), or say which measures keep only summaries.

### 🟡 S5. HUMAN-STUDY-RUNBOOK pins the study build to a commit that has none of the W8 instruments
- The runbook (`HUMAN-STUDY-RUNBOOK.md:5`, `:392`, and the `$release = ...code.commit` step) says the pinned release is the commit in `docs/v4/gate-receipt.json` and that "the app is at schema 37". It then documents Finalize, Amend, assessor decision, the First day/return/use/proof tab and event-dated cash.
- HEAD's committed receipt names `f5046a5` (schema 35, `versions.schema: 35`). The uncommitted working-tree receipt names `e661f3f` (the pre-W8 parent, `dirty:false`) and its `gate.log` points outside the repo (`../../AppData/Local/Temp/.../gate-verify.log`). A receipt written before the W8h commit can only name a commit that lacks W8c/W8f2, so a facilitator who follows the runbook builds a tree whose UI does not match the steps.
- This is a human-gated item (M7.2/M7.3). It is not described as done, but the instructions as committed are unrunnable until the final gate runs at the W8h tip.
- Fix: do not commit the working-tree receipt; rerun the gate at the W8h commit, then update the receipt, and keep its log path inside the repo. Until then add a visible "pin pending the W8 gate" line to the runbook.

### 🟡 S6. Audit, Stress and Teach/defend (the W8e AI-1 outputs) are not reachable from the ordinary UI
- Handbook AI-1 (lines 414-424) defines Stress and Audit as skills the user runs. `web/src/panels/ActionPanel.tsx:19` offers only `deconstruct | challenge | rewire`; `web/src/api/client.ts:1890` types `runAction` as `deconstruct | challenge | rewire | drill | battle-card`. A repo-wide grep finds no UI call for `audit`, `stress` or `teach-defend` except the read-only registry list (`tests/e2e/skills.spec.ts` asserts the panel makes no mutation).
- The M5 record (W8e paragraph) and RELEASE do not say the outputs are API-only, and `test_skills.py` exercises them through HTTP only. The new Audit/Stress behaviour (spike fails capacity, skeptical buyer opens a question, quote cannot support cash) has no browser entry.
- Fix: either add Audit and Stress to the action panel (with the frozen run / suite as inputs), or add "API only; no UI entry" to the W8e record, the RELEASE row and the drift table's W8e line.

### 🟡 S7. A source re-versioned after a card was attached leaves freeze permanently refused, with no UI recovery
- W8a (handbook M1.3 and line 282): the user "must see recompute/reconfirm".
- `evidence.py` `resolve_manifest` refuses (409 `evidence_stale`) any compared card whose bound source row has a newer version, even when the client lists no source (`test_an_evidence_card_bound_to_a_superseded_source_cannot_be_verified`, `test_evidence_manifest.py:333`). The Compare panel (`ComparePanel.tsx:637-646`) answers by reloading sources and saying "check the evidence cards and freeze again". The card's `sourceId` still names the old row, and the only code path that sets `sourceId` on a card is creating a new evidence card (`web/src/state/blueprint.ts:1955-1975`, `SourcesDrawer.tsx:170`). I found no rebind control. The next freeze returns the same 409.
- No web test (unit or e2e) exercises the `evidence_*` branch of `ComparePanel.freeze` (`grep` of `web/tests` and `tests/e2e` finds none). The "reconfirm" half of the acceptance is therefore API-tested only.
- Fix: offer "Use current version" on the stale card (rebinding `sourceId`, span and sha, reset review to unresolved), name the stale cards in the panel message from `details.changes`, and add a journey: attach, edit the source in another tab, freeze, see the refusal, rebind, freeze verified.

### 🟡 S8. UX-04 acceptance is split across two different arrows
- Handbook UX-04 acceptance (line 484): draw two arrows between the same role and process (approval, material). A person identifies both without colour, **isolates the affected cohort, opens its source and returns to the same selection**.
- `tests/e2e/edge-source-return.spec.ts` test 1 checks the two annotations (label, line pattern, source open and return) but asserts `data-cohort="none"` and that `#edge-isolate-cohort` has count 0. Isolation is exercised only in test 2, on a route arm of the AP pack, which has no source open or return step. The combination the handbook states is never shown on one edge. `UX-REDESIGN-PLAN.md` records that annotations carry no cohort as the design, but does not say this departs from the acceptance sentence.
- Fix: either make the annotation inspector isolate the cohort of the process it touches, or record the departure against the acceptance text.

### 🟢 S9. Observed routing mode exists only in the engine; the queue row reads as a user feature
- Handbook split step 3 (line 290) asks for observed mode with "contradictory or unknown annotations and source references". `routed.mjs` (`observedList`, `:74-131`) accepts only `route: standard|exception|unknown` with an optional `source`; there is no contradictory annotation. `routedProjection.ts` compiles scenario counts only, so no board or panel can produce an observed list. M3-EVIDENCE G3 says so ("no editor surface produces an observed list yet"), which is honest.
- `V4-WORK-QUEUE.md:98` lists "observed routing mode" as a W8b deliverable with no caveat, and the drift gap was "observed routing mode refused". Fix: add "engine only; no editor surface" to that row.

### 🟢 S10. Evidence pages contradict themselves or the code
- `2026-12-09_M1-EVIDENCE.md:153`: "only the candidate board's cards and their sources are derived". `evidence.py:193-196` builds `boards` from both baseline and candidate, and `test_a_source_used_only_by_the_baseline_board_is_checked_too` (`test_evidence_manifest.py:363`) covers it. The limit text understates the code.
- `2026-12-09_M1-EVIDENCE.md` limit also says the Compare panel sends no field logs; handbook line 120 asks for "applied field-log versions". Disclosed, but RELEASE row M1.3 (`:20`) says "delivered" without the limit.
- `2026-12-09_M7-EVIDENCE.md:58`: "(no API or schema change)" sits directly above a list that says schema 36 added the typed columns.
- `V4-WORK-QUEUE.md:140`: "no UI field yet sets `missingCases` on a split" is stale after the G2 "Cases with no classification" field.
- `2026-12-09_M3-EVIDENCE.md:238-250` "Open" still lists M3.3 and M3.4 as open, after the G1-G3 section and against RELEASE rows 29-30 ("delivered").
- `REPRODUCERS.md:121` F09 row still says the observer, links and times "travel in the reserved answers key `__practice`; no schema change" and that the web surface adds no mutants. Schema 36 moved them to typed columns, and `infra/ci/mutants.mjs:227-243,2173-2175` has three `W8c2-*` mutants.
- Test counts: M7 and REPRODUCERS cite `protocolPanel.test.tsx` (9) and `protocol-durable.spec.ts` (8); the files hold 13 and 9 tests. M1 cites 16 tests for `test_evidence_manifest.py`; it has 19.
- Fix: correct the lines, or drop the counts in favour of file names.

### 🟢 S11. RELEASE dossier still describes the old gate as "the release tip"
- `2026-12-09_RELEASE.md:77-79` ("on the release tip", schema 35, 499-input digest) and `:96-98` ("the independent verifier reproduced ... at the final tip") describe `f5046a5`, while the app is at schema 37 and W8 is unrun. The sentence "The receipt is the authority for the final tip" mitigates it. Reword to "the 2026-12-10 gate at `f5046a5`" and mark the verifier statement as pre-W8.

### 🟢 S12. Perf `budgetBasis` is not reproducible from the committed baseline
- `perf-baseline.json` `budgetBasis` says other budgets are "twice the p95 of the baseline recorded here, rounded up to 5 ms". From the committed numbers: warm open 2 x 325 = 650 (budget 700), commit 2 x 552 = 1104 (budget 1150), keyboard 2 x 22.6 = 45.2 (budget 45). The spec comment (`perf-probe.spec.ts:38-47`) cites an earlier baseline (345, 17.1, 574, 22.5, 751 ms). Either regenerate the budgets from the committed file or word the basis as "from an earlier run".

### 🟢 S13. Frozen-run picker in the protocol panel has no test
- UX-09 asks the record to link the frozen run. `ProtocolPracticeFields.tsx:101-115` offers a `#protocol-run` select, and the backend validates the link (`test_proof.py`), but no unit or journey selects a run (`grep decision_run|protocol-run` in `web/tests` and `tests/e2e` is empty apart from null fixtures). M7 limitation 3 says the run "is selectable in the panel". Add one `protocolPanel` unit that selects a run and checks the saved `decision_run_id`.

### 🟢 S14. Shadow "historical" record is written by the current runner
- Handbook step 3 (line 629): old-vs-old exactly, then classify new-vs-old differences. `fixtures/release/shadow/recorded.json` is produced by `record_shadow` (`drills.py:651-686`) with the present `axiom-replay/4` runner, so the "historical" digests are post-repair outputs. The drill can detect future drift, but cannot show a classified difference caused by W1-W7 repairs (for example the unknown-cost repair the handbook names). M8 "Not covered" says the pairs are synthetic but not that the record post-dates the repairs. Say so, or pin one digest recorded from a pre-repair commit.

### 🟢 S15. A counterexample can silently lose its exact inputs
- AI-2 (line 425): "Preserve exact counterexample inputs." `stress.ts` `encodeCounterexample` drops parameters, then gate, then inputs to fit 500 characters (`inputsOmitted`). The panel prints "inputs too long to store", so it is disclosed to the reader, but the retired candidate is then not replayable. The M5 record states the drop order without saying a retirement can end up unreplayable. Raise the limit or store the inputs in a second line.

---

## Gaps checked and met (no finding)
- W8a: server-resolved typed manifest, 404/409/422 codes, commit-time recheck, both boards' cards, mutants present.
- W8b: `requiredGates` (merge fail > unknown > pass), missing-classification field and journey with a hand-checkable result (6 released, 4 held), observed-mode hand fixture (7 + 2 + 1 unknown: reviewer 19 min, clerk 10).
- W8c: per-case drafts, typed practice columns (schema 36 is a rebuild with FK check), finalize/amend, inconclusive decision, trial join, lost-response retry; journeys cover close/reload/other project/amend.
- W8d: buyer scenarios fail on a recorded refusal and block on no value, structured replayable counterexample, `LoopPanel` passes `hardScenarios`/`decisiveEvidence` on first run and resume, journey retires from the UI.
- W8e: legacy "saved $2,000" historical report, synthetic label on every document kind and destination, reviewed-column projection.
- W8f: cash by `occurred_on` (schema 37), start mode derived from the action, pending-source retry, field-session forms.
- W8h: EVALUATION-MEASURES covers all 8 skills (2+3+3+5+2+4+2+2 = 23), `DATA1-*` mutant ids exist in `mutants.mjs`.
- Human-gated items (M2.1/M2.4, M7.2/M7.3, M8.1/M8.2, UX-11, screen-reader user, live provider, real public files) are not described as done anywhere I read.
