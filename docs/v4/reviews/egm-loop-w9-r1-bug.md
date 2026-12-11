# EGM loop W9 round 1: adversarial bug axis

Target: HEAD 9c7e66e (W9 field-recording forms, schema 38). Repros: throwaway scripts `%TEMP%\w9\repro.py` and `repro2.py`
(they import the test helpers in `api/tests/test_field.py`; run with `uv run --project api python`). No repo file was edited except this report.

## Findings

### W9-B1 🟡 A zero-amount receipt "states real money"
`api/axiom/engagements.py:165`: `"states_real_money": bool(row["amount_minor"]) and not row["synthetic"]`. `amount_minor` is a TEXT column, so the string `"0"` is truthy.
The API accepts zero (`engagements.py:256` refuses only `.`, `-` and over 15 digits), and `web/src/domain/fieldForms.ts:140` `toMinorUnits("0")` returns `"0"`, so the form posts it.
`artifactMoneyLine` (`fieldForms.ts:207`) has the same truthiness bug in the other direction: `"0"` is truthy, so a real zero shows "CAD 0".
Repro (observed): a real `cash_receipt` with `amount_minor: 0` gives `(a) zero cash receipt: 0 states_real_money= True`.
The same receipt then backs a destination proof: `(d2) zero cash receipt backs 'paid': paid 0`. A "paid" proof exists with no cash.
Handbook 517/575 lets a cash event be backed only by cash received. The new flag says "real money" for nothing.
The W9 test (`test_field_forms.py:276-278`) only uses 240000 and an absent amount, so it never sees this.
Fix: a money record needs `int(amount) > 0` (refuse in `record_artifact` with `invalid_decimal`, and in `artifactProblem`/`toMinorUnits`), and compute `states_real_money = amount is not None and int(amount) > 0 and not synthetic`. Add a zero-amount test.

### W9-B2 🟡 A real record can sit in a rehearsal chain, and the chain flag then disagrees with its records
`engagements.py` takes `synthetic` per record (`:402`) and the chain flag is `any(...)` (`:214`). Nothing makes a chain all-real or all-rehearsal.
Repro (observed): a chain opened `synthetic=True`, then a `cash_receipt` posted with `synthetic=False`, was accepted:
`(b) real receipt in rehearsal chain accepted: synthetic= False states_real_money= True chain synthetic= True`.
That one record then states real money, and the destination-proof guard only compares the single artifact's flag with the enrolment (`field.py` ~1735), so it can back a real buyer.
The chain is listed as a rehearsal while its payment is "real".
The UI makes this easy: `CommercialArtifactForm` keeps its own `synthetic` checkbox, so the user can leave it off while continuing a rehearsal chain.
Handbook 517/575: rehearsal or synthetic is never counted, and a rehearsal states no real money.
Fix: on continuing a chain, require the new record's `synthetic` to equal the chain head's (422 `synthetic_mismatch`). In the form, set the checkbox from the chosen chain and lock it. Add a test.

### W9-B3 🟡 The first-day pretest link is not tied to the learner, and any assessment of the case can be a "pretest"
`field.py:1271` `_link_pretest` checks only same notebook and same `case_key`. `assessments` rows carry `learner` and `learner_ref`, and the enrolment is linked to a learning record, but neither is compared.
`FieldSessions.tsx` offers every assessment of the case for the typed key (`api.listAssessments(..., {case_key})`), including other learners' and post-example assessments. There is no time check against `started_at`.
Repro (observed): a pretest recorded for learner L1 was linked to L2's first day, and to L1's as well:
`(c) L2's first day shows L1's pretest: {'assessment_id': 'asm_22dabe38a96f', 'score': 4, 'help_used': []}`.
Handbook 245: pretest prior knowledge, per learner. The view reports `pretest_status: "recorded"` and a score that belongs to someone else. This is the "link to another learner" substitution the W9 test (`test_a_first_day_refuses_a_link...`) does not cover.
Fix: in `_link_pretest`, load the enrolment's learning record (`learning_records.learner`/`learner_ref`) and require the assessment's `learner`/`learner_ref` to match (refuse an assessment with none). Refuse a pretest created after the first day's `started_at` and one already linked to another enrolment's first day. Filter the picker the same way. Add cross-learner and reuse tests.

### W9-B4 🟡 A destination proof of "measured" can be backed by a baseline or never-verified measurement
`field.py` (`record_destination_proof`) accepts any `trial_measurements` row with `status='observed'`. The new picker (`FieldSessions.tsx`, `measurements` state) lists every observed measurement in the notebook, baseline included, across all trials, labelled by `item.value`.
A process result (handbook 252: "An operator measurement supports a process result") can therefore cite the "before the change" figure, or one that no independent reviewer reproduced (the same W9 work builds the reproduce-and-verify flow in `TrialMeasurementForm`).
Read from code; I did not run it, because the rule is plain (no `role` or review check).
Fix: for `measured`, require `role='intervention'` and a current independent accepted review with `value_match` (same rule as the `data-verified` badge in `TrialMeasurementForm`). Until then, the picker should show only measurements that meet it. Add a test.

### W9-B5 🟡 A "completed" usability session needs no artifact, though UX-11 requires "the right artifact"
`artifact_ref` is optional (`field.py` `UsabilityIn`, `_optional`), and a `produce_artifact` task can be `completed` without one.
Repro (observed, `repro2.py`): all five tasks `completed`, `outcome="completed"`, `artifact_ref` omitted gives `completed session, no artifact_ref: completed None`.
The record claims the participant produced the artifact and gives the reviewer nothing to inspect (handbook 575: the reviewer inspects the artifact). The UI only says "no artifact attached" afterwards.
Fix: when the `produce_artifact` task is `completed` or `assisted`, require `artifact_ref` (422 `artifact_required`). The server cannot check that the ref exists, so state in the field help that it is free text.

### W9-B6 🟢 Each receipt can back any number of buyers' "paid" proofs, and proofs are never tied to the receipt's own chain
Repro (observed): one real `cash_receipt` backed "paid" proofs for two different buyer enrolments: `(d) paid proof for B1 amount 240000` and `(d) paid proof for B2 amount 240000`.
There is no enrolment-to-engagement link in the schema, so a receipt from another buyer's chain is also accepted.
This predates W9 (the receipt id used to be typed), but the picker now makes it one click and lists every chain's receipts, so the same cash can be counted twice in the denominators.
Fix: refuse a receipt already backing a current proof of another enrolment, and record which engagement an enrolment speaks for.

### W9-B7 🟢 Money is always scaled by 100
`toMinorUnits` (`fieldForms.ts:140`) and `formatMoney` assume two decimals for every currency. The server accepts any three letters (`_CURRENCY`). JPY 2400 is stored as 240000 and read back consistently as "JPY 2,400", but a three-decimal currency (KWD) cannot be entered exactly and the stored value is not ISO minor units. No wrong total appears inside the app. Restrict the form's currency list to two-decimal currencies, or carry the exponent.

### W9-B8 🟢 Task-time and clock checks are loose
`_task_time` accepts mm:ss up to 999:59 with no link to the session length. The session clock pair is not compared with the time part of `started_at` or `ended_at` on the same record. Both are consistent with the schema CHECKs (`[0-2][0-9]` plus `< '24'`) and with legacy rows (NULL, nothing rewritten).

## Checked and cleared
- Migration 038: all columns nullable `ALTER TABLE ... ADD COLUMN` with CHECKs. No rewrite, no drop. A legacy row reads as null clocks. The CHECK matches the Python `_CLOCK` regex for `24:xx` and `xx:60`. `db.py` version is 38 and `schema.sql` matches the migration.
- `_clock_times`: half-pairs refused, end before start refused, `24:00`, `9:30`, and `09:3` refused. Equal start and end allowed. A whitespace-only value becomes none. Legacy and unclocked records stay valid.
- `learner_confidence`: bool, float and out-of-range values are refused in Python, by Pydantic and by the column CHECK. 0 is stored (not treated as blank). The UI sends `null` when blank.
- First-day "passed" is still read only from `assessment_standing(protocol_assessment_id)` (a finalized protocol assessment, re-counted from marks). A pretest lives in a separate table (`assessments`), so it cannot be passed as the graded assessment, and `_link_protocol_assessment` still checks case. A rehearsal learner's first day is stored but excluded from the counts (the W9 test passes).
- Destination proof still enforces the artifact kind (`paid` -> cash_receipt, `refunded` -> refund, `assessed` -> interview_feedback), speaker role, and artifact-vs-enrolment synthetic equality. The UI picker filters the same way.
- Refund cap, currency lock per engagement, receipt evidence separate from the invoice: unchanged and still enforced.
- Self-verification of a trial measurement: `insert_review` (`proof.py:~796`) refuses an independent review by the recorder, by name or `reviewer_ref`. The form's "Verify" posts `reviewer_role: independent`, so the server refusal stands. The reviewer sees the recorded numerator and denominator beside the reproduce inputs, so the reproduction is not blind (design note only).
- Mismatched reproduction is refused (`reproduction_mismatch`). A zero denominator is refused in the form and in `record_review`.
- Form accessibility: every new field has a label and an `id`. Clock fields use `type="time"`. Problem lines are `role="status"` (errors in the measurement form use `role="alert"`). Not exercised in a browser (Playwright is not allowed).
- I did not run the W9 test suites (the diff shows them passing at commit); my repros call the same helpers directly.
