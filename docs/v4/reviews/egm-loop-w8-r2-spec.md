# EGM loop W8 round 2: spec conformance / implementation readiness

Reviewer: implementation-readiness Goldfish, fresh context, Mode: REVIEW. Target: `git diff e661f3f..HEAD` (HEAD ec444f5) and the W8 records. Spec: `AXIOM-v4-Implementation-Handbook.md`.
Not re-reported: audit negation bypass/word boundaries; `as_of` ignored for trials; stress `skeptical_buyer` accepting any excerpt; re-anchor picking the wrong occurrence; UI-record digest missing server files; re-anchor message for locate length limits. S5 (runbook pin) stays settled.

Targeted tests run, all green: `test_cash_event_period`, `test_drills`, `test_paired`, `test_skills`, `test_evidence_manifest`, `test_decision_runs`; vitest `reanchor`, `protocolPanel`. I recomputed `drills.ui_input_digest()` (matches `docs/v4/restore-drill-ui.json`, `bound_to_current_tree: True`), the perf budgets from `perf-baseline.json` (every budget equals ceil5(2 x p95) or the stated rule), and the test counts cited in the records (`test_evidence_manifest` 20, `protocolPanel` 16, `protocolPractice` 14, `protocol-durable` 9, `edge-source-return` 2, `reanchor` unit 7 / e2e 2, `scrutiny-actions` 3: all match).

## Round-1 PROPOSE FIX items: status

| Item | Result |
|---|---|
| B1 absent manifest | Met (`store.py:1892`, `:2133-2135`; test `test_a_freeze_without_a_manifest_says_so_and_is_never_verified`). Limit noted in finding 5. |
| B2 as_of for cash/pilots | Code met; semantics and docstring contradict (finding 1). |
| B3 audit topics | Met apart from the already-known bypasses. |
| B4 duplicated drills constants | Met (`drills.py:26-37`, one definition each). |
| B5 paired default | Met (`paired.py` `SERVED_SKILLS` default, `unlisted_actions` guard, two tests). |
| S1 step 1 facts | Met as a recorded departure (typed `not_present_in_schema`, M8 row 1, RELEASE M8.3, `test_drills.py:321-324`); wording nit in finding 3. |
| S2 UI close binding | Met for what it hashes (`drills.py:1078-1128`, `test_drills.py:359-371`); process gap in finding 2. |
| S3/S4/S12 perf | Met: every recorded budget asserted (`perf-probe.spec.ts:1130-1140`, `failedFlags`), input-to-paint budget 1365, representative budgets own-baseline, committed budgets recomputed by the second test, raw sample arrays for open/drag/keyboard/commit/edit/rapid input-to-paint/both sweeps/representative. |
| S6 Audit/Stress/Teach UI | Met (`ActionPanel`, `ScrutinyForms.tsx`, `scrutiny-actions.spec.ts`); limit in finding 6. |
| S7 stale card | Met apart from the known re-anchor defects. |
| S8 UX-04 | Isolate + source + return now on one wire (`edge-source-return.spec.ts` test 1); wording nit in finding 4. |
| S9-S11, S13-S15 records and picker tests | Met; the record edits match the code. |

Human-gated items (M2.1/M2.4, M7.2/M7.3, M8.1/M8.2, UX-11, screen reader, live provider, real public files) are not described as done in any file I read; RELEASE rows still say "not run".

## Findings

### 1. 🟡 Major - `as_of` fix filters by event date, so a back-dated entry still changes an earlier report; the docstring and the test comment promise otherwise

- Handbook UX-12 (the counts must stay reproducible per period; the report is "counted on" a date).
- `api/axiom/field.py:2146-2147` admits a row when `(occurred_on or created_at)[:10] <= as_of`. `field.py:2268-2270` (docstring of `denominators`) says a record "entered ... after it contributes to nothing, so the same date reports the same state whenever it is read".
- `api/tests/test_cash_event_period.py:173-195` shows the opposite: the chain is entered on 2027-03-30 (`_now` monkeypatched), yet the report as of 2027-02-01 contains the 2027-01 invoice (`("2027-01","100000","0")`) while the comment on the next assertion says "nothing of it existed on 1 February". The report is internally split: the invoice (event-dated) is in, the `scoped_offer` (no event date, filtered by entry day) is out, so a chain appears with cash but with `pilots.offered == 0`. Reading the same `as_of` before and after a back-dated entry gives different answers.
- `docs/v4/2026-12-09_M8-EVIDENCE.md:111-118` records the rule truthfully ("event date ... for a record with none, the day it was entered") but not the consequence, and `RELEASE`/M8 still lean on the docstring's reproducibility claim.
- Fix: either (a) state the semantic in the docstring and M8 record ("as of an event date, not a knowledge date; a back-dated entry changes earlier reports") and drop the "whenever it is read" sentence and the misleading test comment, or (b) filter by `created_at` as well (`created_at[:10] <= as_of` AND event date `<= as_of`) so a stored report is reproducible. Add a test that enters a back-dated invoice after the read and compares the two reads.

### 2. 🟡 Major - The digest-bound UI close turns the committed test suite red on any client edit, and no record or gate step says how to re-record

- Handbook drill step 6 (line 630): close in the UI and "publish the actual restore result".
- `api/tests/test_drills.py:362` asserts `ui_close_recorded(UI_RECORD)["recorded"] is True` for the committed file. `ui_input_digest` (`drills.py:1078-1105`) covers `web/src`, `drills.py`, `db.py`, migrations and the spec, so any later edit to those (including the pending fixes for the reported round-2 bugs, which touch `web/src` and `api/axiom`) fails this test until `restore-drill.spec.ts` is rerun with `AXIOM_DRILL_RECORD=1`. `infra/ci/verify.sh:87` runs only `scripts/restore_drill.py`; nothing in the gate re-records. The only remedy text is the `reason` string inside `ui_close_recorded`, which the test does not print.
- `docs/v4/2026-12-09_M8-EVIDENCE.md:17` and `RELEASE.md:50` say a record from another tree reopens step 6, but neither lists "re-record the UI close" as a step before the final gate. `STATE.md` pending list (final gate, mutation sweep, EGM review) omits it too.
- Also the committed record says `code.commit` a28cc52 with `dirty: true`, while the digest it is bound to is the ec444f5 tree. The M8 text reads "bound to the input digest above", which is accurate, but the `commit` field names a commit whose tree differs.
- Fix: add "rerun `AXIOM_DRILL_RECORD=1 playwright test tests/e2e/restore-drill.spec.ts`, commit `restore-drill-ui.json`, then run the gate" to the STATE pending list and the RELEASE gate paragraph; have `test_drills.py:362` assert with the reason as its message; note in the record that `code.commit`/`dirty` are informational and the digest is the binding.

### 3. 🟢 Nit - The step-1 absent marker is emitted whenever no row exists, not only when the table is missing

- Handbook line 627. `api/axiom/drills.py` `record_before` (about `:501-533`): `absent = {"status": "not_present_in_schema", ...}` is returned for `trial`/`run` whenever the `SELECT` finds no row, including a current-schema notebook whose tables exist but are empty. The label then asserts the schema lacks the table. Only the schema-13 fixture is used today, so it is accurate in practice.
- Fix: use `not_present_in_schema` only when `_has_table` is false and `no_rows` otherwise, or rename the status to `none_recorded`.

### 4. 🟢 Nit - UX-REDESIGN-PLAN says UX-04 is met "with no departure", while its own text records the departure

- Handbook UX-04 (line 484): two arrows between the same role and process; identify both without colour, isolate the cohort, open the source, return to the same selection.
- `UX-REDESIGN-PLAN.md:253-263` ("R1-B") says the combination is exercised on one wire and there is no departure, yet adds that annotations carry no cohort by design. The two same-role/process arrows still cannot isolate a cohort; the one-wire journey is a route arm (`edge-source-return.spec.ts`, test 1, wire `apr-apr-flow-split-exception`) that is not one of the annotation pair. This satisfies the round-1 resolution (one edge with isolate + source + return) but is a recorded departure from the literal sentence.
- Fix: replace "no departure" with "the annotation pair and the isolate/source/return wire are different wires; annotations carry no cohort".

### 5. 🟢 Nit - M1 record keeps the superseded sentence, and runs frozen before R1-A keep `verified`

- `docs/v4/2026-12-09_M1-EVIDENCE.md:141-143` still reads "a freeze with no manifest records `not_supplied` and keeps its arithmetic status"; the correction sits 220 lines later (`:362-376`). A reader of the M1.3 section gets the old rule.
- `api/axiom/store.py:2140-2145` returns an already-`verified` run "as recorded" when a recheck would demote it, so a notebook whose runs were frozen without a manifest before R1-A keeps `verified`. The record says "a recheck never promotes it" but does not say existing runs are not demoted.
- Fix: edit the old sentence in place (or strike it) and add one line to the R1-A paragraph: "runs frozen without a manifest before this change keep their recorded status".

### 6. 🟢 Nit - Stress "frozen contract" is two editable numbers, and the record does not say so

- Handbook AI-1 Stress (line 418): reads "Frozen contract, candidate patch, scenario suite, budget".
- `web/src/panels/ScrutinyForms.tsx:276-308` sends `contract: {demand_units, capacity_units}` typed or defaulted from the board (`:317-319`: "unless you change them"); no frozen run is chosen and the result is not tied to a run id. `M5-EVIDENCE.md:263-266` lists "contract" among the inputs with no limit (the limit for Teach/defend's audience is stated; this one is not).
- Fix: add "the contract is the board's demand/capacity as edited, not a frozen run's contract" to the R1-A M5 paragraph, or offer a run picker that fills the contract from a frozen run.

### 7. 🟢 Nit - V4-WORK-QUEUE wave 8 row and table are stale after the round-1 commits

- `docs/v4/V4-WORK-QUEUE.md` (wave table row 8): "W8h records in review"; ticket table W8h row: "this wave (see the commit that lands it)". W8h landed as `722e39f`, and the round-1 fixes `a28cc52` (R1-A) and `ec444f5` (R1-B) are not listed although the paragraph says the table is `git log --oneline e661f3f..HEAD`.
- Fix: list `722e39f`, `357f2d5` (round 1 reports), `a28cc52` and `ec444f5`; change the row-8 status to "W8a-W8h and EGM round 1 fixes committed; round 2, final gate, mutation sweep pending".

### 8. 🟢 Nit - Performance records do not mention what the re-derived budgets absorbed

- Handbook UX-08 (line 492): measure long tasks and time to a visibly correct result.
- `perf-baseline.json` records a 662 ms long task during rapid edits (`rapidEditViewport.longestTaskMs`) and a keyboard p95 that the previous baseline put over its then-budget (48.1 vs 45); the new budgets (longest task 1325, keyboard 50) are exactly twice the new observations, so they cannot fail on this machine. This follows the handbook's "budgets from the baseline" and `budgetBasis` says so, but RELEASE/M8 present only "all budgets pass", with no note that one rapid-edit long task of 0.66 s is inside the baseline.
- Fix: add one sentence to the RELEASE performance bullet naming the 662 ms rapid-edit long task as the baseline's own worst case and that budgets are derived from it, not a user-facing target.

## Verified as met (no finding)
Typed absent manifest, paired default, drills typed manifest, digest function and its binding test, perf budget derivation/assertions/raw samples, UX-04 one-wire journey, Audit/Stress/Teach tabs, run-link picker tests, and every count cited in the corrected records.
