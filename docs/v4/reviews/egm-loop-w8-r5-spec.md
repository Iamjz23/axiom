# EGM loop over W8 - round 5 spec / implementation-readiness report

Scope: `git diff e661f3f..HEAD` (22 commits), the W8 gap table and the 2026-12-10 records. Read-only;
no gate, Playwright or mutation harness run. Spot-run: `test_drills.py` (passes, so the committed UI-close digest
matches the tree), W8a/W8c/W8f api tests, and vitest for loop, routedProjection, stress and protocolPanel (92 pass).
All test and mutant ids cited in the added 2026-12-10 paragraphs exist (`infra/ci/mutants.mjs`, api and web tests).
Schema 37 matches `api/axiom/db.py:18` and `037_event_date_friction.sql`; the protocol-test counts (14, 16) match.
No human-gated item is described as done. Handbook acceptances checked in code and tests for UX-09/F09 (practice
context frozen at trial join, `protocol.py:935-1000`), M5.2 (retire with counterexample; underdetermined demand stays open,
`loop.test.ts:625,763`), UX-06 exact sentence (`pendingSource.ts:25`), UX-12 event-month cash (`field.py:2127-2187`).

## Findings

### 1. Major - the stated reason for the keyboard budget change is not in the baseline
`docs/v4/2026-12-09_RELEASE.md:101` and `docs/v4/2026-12-09_M8-EVIDENCE.md:142` say the keyboard budget moved from 45 to
50 ms because "the baseline keyboard p95 was 48.1 ms". `docs/v4/perf-baseline.json` has `keyboard.p95Ms = 24.2`, with
`budgetP95Ms = 50`, which is `ceil5(2 x 24.2)`. At `729e534` it was 22.6 with budget 45, which is `ceil5(2 x 22.6)`. 48.1 appears
in no committed baseline. The budget moved because the baseline was refreshed, not because a 48 ms p95 exceeded 45.
Handbook UX-08 (line 507) asks for budgets from the baseline. The formula holds, but the record states a number and a
cause the file does not show.
Fix: replace both sentences with "keyboard p95 rose from 22.6 to 24.2 ms on refresh, so the derived budget moved from 45 to
50 ms". Delete 48.1.

### 2. Minor (Major-adjacent) - the wave table and commit list stop at EGM round 2
`docs/v4/V4-WORK-QUEUE.md` wave 8 row says "W8a-W8h and EGM rounds 1 and 2 committed". The commit table also ends at
round 2 and gives the R2 fix only as "the commit after `1cf4c92`". HEAD has `1003f69` (R3 report), `22ebdb2` (R3 fixes),
`ef9a362` (R4 report), `5133946` (R4 fixes) and `f7f3da3` (the R2 fixes). The task asks that records claim only commit lists the log shows.
`STATE.md` also lists the EGM review as wholly pending.
Fix: name `f7f3da3`, and add rows for R3 (`1003f69`, `22ebdb2`) and R4 (`ef9a362`, `5133946`). Change the row to "EGM rounds 1-4
committed; round 5 and the final gate, sweep and re-record pending".

### 3. Nit - the M8 UI-close figures predate the R4 re-record
`docs/v4/2026-12-09_M8-EVIDENCE.md:19-20` quotes "observed 2.0 s, data cutoff 2026-12-11T01:12:20Z". The committed
`restore-drill-ui.json` (re-recorded in `5133946`) has `observed_ms: 2344` and `data_cutoff: 2026-12-11T02:48:36Z`.
The paragraph says "bound to the input digest above", but no digest is printed above it.
Fix: update the figures, or say "see the file". Drop "above" or print `6df913d8...`. Also, `restore-drill-ui.json` has
`code.commit: ef9a362` with `dirty: true`; the record already says these fields are informational.

### 4. Nit - `STATE.md` lists the UI-close re-record as pending
`STATE.md` ("Pending ... re-record the digest-bound UI close") reads as not yet done. It was re-recorded in `5133946`
(`test_drills.py` passes against the tree). It must be redone only if inputs change again.
Fix: "re-recorded at `5133946`; redo after any later change to server, web or lockfile".

### 5. Nit - the M5 R3 paragraph still says clauses split on "line breaks"
`docs/v4/2026-12-09_M5-EVIDENCE.md:282` says negation splits on ". ! ? ; and line breaks". `scrutiny.py:78`
(`_CLAUSE_BREAK`) now splits only on sentence punctuation and blank lines. The next paragraph (:287) corrects it.
R5-1 (a negator on an unpunctuated line reaches the next line) is in the bug report and not yet in the records.
Fix: edit the R3 sentence in place and add one limit sentence for R5-1, or fix the code if R5-1 is taken.

### 6. Nit - the release table does not carry the W8 limits on M3.2/M3.3
`docs/v4/2026-12-09_RELEASE.md` rows M3.2/M3.3 say "delivered". Observed routing is engine-only; the limit is stated in
`M3-EVIDENCE.md:218` and the work queue but not here. It is an accepted limit, so this is a wording gap only.
Fix: add "observed list is engine-only" to the M3.2 row.

### 7. Nit - the release "Review history" omits the W8 verification pass and EGM rounds
It has no entry for the three verify-{a,b,c} audits or the EGM loop. A reader of the release page cannot see that rounds 1-5 exist.
Fix: one bullet pointing at `reviews/egm-loop-w8-r{1..5}-*.md` and the verification pass.

## Verdict

No Blocker. No W8 gap I checked fails its handbook acceptance. Finding 1 is the one materially wrong record. Fix it and
finding 2 before the final gate; findings 3-7 are wording.
