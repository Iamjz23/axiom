# EGM loop over W9 - round 5 (final), bug axis (Goldfish, adversarial)

Scope: `git diff 424e80c..HEAD`. R4 fixes confirmed, then a broad pass over the web forms, the new-field routes and migration 038. Probes were temporary tests and were deleted (no repo file edited except this report). 0 Blocker, 2 Major, 1 Nit.

## (a) R4 fixes: hold, with one gap found in the same area

- A committed import is re-read at its stored `price_exponent` without the ISO check (`parse_rows(..., price_exponent=row[...])` passes `iso=False`); `test_w9_r4.py`, `test_w9_r3.py`, `test_migration_atomicity.py` pass. New previews and commits still refuse non-ISO codes (`check_mapping` iso=True when `price_exponent is None` and `parsed is None`). The observed_at 5-minute skew is in place and tested.
- The gap is finding 1: R4 added CLF to the accepted set (exponent 4) but the migration's CHECK allows only 0..3.

## Findings

### 1. Major - committing an import in CLF (or UYW) fails with a raw CHECK violation (500)
- Where: `api/axiom/migrations/038_field_clock_confidence.sql` last `imports` ALTER (`CHECK (price_exponent BETWEEN 0 AND 3)`) against `api/axiom/currency.py` (`_FOUR_DECIMAL = {"CLF", "UYW"}`), written by `api/axiom/imports/batches.py:298-318` (INSERT of `cohort["price_exponent"]`).
- Effect: preview of a CLF file succeeds (shows exponent 4, as `test_w9_r4.py` asserts) and the preview fingerprint is issued, then commit raises `sqlite3.IntegrityError`, which is not an `ApiProblem`, so the user gets an unhandled 500 after a successful preview. The release claim "four-place currencies are read at their own scale" is false for anything past preview. `schema.sql` carries the same CHECK.
- Repro (temporary test: preview then commit of the R4 `TEXT` file with `mapping("CLF")`):
  `sqlite3.IntegrityError: CHECK constraint failed: price_exponent BETWEEN 0 AND 3` at `api\axiom\imports\batches.py:298`.
- Fix: widen the CHECK to `BETWEEN 0 AND 4` in migration 038 and schema.sql (038 is unreleased on this branch, so editing in place is fine; otherwise add 039), and add a commit-level test for CLF so preview-only coverage cannot hide it again.

### 2. Major - the destination-proof form sends a record that the picker no longer shows (stale `dpArtifact`, `dpMeasurement`)
- Where: `web/src/panels/FieldSessions.tsx` - `dp-outcome` `onChange` (line ~588) and `dp-person` `onChange` change the picker's option list but never clear `dpArtifact`; the button gate (`dpArtifact.trim()`) and the payload (`commercial_artifact_id: ... orNull(dpArtifact)`, line ~645) read the stale state. `dpMeasurement` has the same flaw when the participant changes. The same pattern applies to `fdPretest` when the first-day learner (`fdPerson`) or start date (`fdStart`) changes: the effect that clears it keys only on the case.
- Effect: the control displays the placeholder "Choose the record" while the state holds the old id, and "Record the proof" stays enabled. The submit goes out with an id the user did not choose for this outcome or participant. The server refuses it (support kind / substitution rules), so the user gets a confusing 422 (or, for a still-valid id, silently the wrong one), instead of the button being disabled for the missing choice.
- Repro (temporary RTL test: pilot cohort, buyer participant, one engagement holding cash receipt `CASH1` and refund `REF1`; pick outcome "paid", pick `CASH1`, switch outcome to "refunded"):
  `SHOWN after outcome change: Choose the record | options: ['', 'REF1']`, `BUTTON disabled: false`, `SENT artifact: "CASH1"`.
- Fix: derive the effective value (`pickable.some(i => i.id === dpArtifact) ? dpArtifact : ""`) for the select, the gate and the payload; likewise for `dpMeasurement` and `fdPretest`/`fdAssessment`. Or clear them in the outcome, person, learner and date handlers.

### 3. Nit - the first-day pretest picker judges by `created_at`; the server judges by `observed_at`, and no web form can set `observed_at`
- Where: `web/src/domain/fieldForms.ts` `pretestChoices` (`item.created_at.slice(0,10) <= startedOn`) versus `api/axiom/field.py` `_link_pretest` (`observed_at or created_at`); the web `Assessment` type has no `observed_at` and `Blueprint.tsx` `recordAssessment` never sends it.
- Effect: the R2 purpose (a paper pretest taken before the first day, typed in afterwards) works only through the API. A pretest entered after the first day with `observed_at` before it is valid on the server but is not offered by the picker (it is hidden, not wrongly offered).
- Repro (temporary vitest): learner Ana, `created_at` 2026-01-05, `observed_at` 2026-01-01, first day 2026-01-03: `OFFERED: []` (server accepts this pretest).
- Fix: add `observed_at` to the `Assessment` type, use `observed_at ?? created_at` in `pretestChoices`, and add an "answered on" date to the assessment form (or state in the picker's placeholder that only API-entered observed dates are honoured).

## Checked and cleared
- Server clock fields: `_clock_times` rejects `24:00`, one-sided, backwards and malformed values; all six tables carry the same CHECK as the route regex; `HH:MM` string comparison is valid for zero-padded values. Views return the new fields; old rows read NULL.
- Confidence: bool and non-int refused at the route, 0-100 in the CHECK; the web `confidenceProblem` matches.
- Usability: `artifact_ref` required for `completed`, task times both-or-neither, same kind, not backwards, mm:ss within the session length only when clocks are present (accepted limit); view returns task times.
- Measurement review: `measurement_verified` requires a standing `independent`/`checked`/`value_match` acceptance and no superseding measurement; independence is decided server-side (`same_person` against the recorder), so the web form cannot self-verify. The destination-proof route refuses a baseline role and a non-verified measurement.
- Forms: payload shapes in `CommercialArtifactForm`, `TrialMeasurementForm`, `firstDayInput`, `measurementBody` match the routes; money uses the currency exponent and BigInt; kind picker offers only the chain's `allowed_next`; the synthetic flag is inherited and the box locked; error text uses `role="status"` and labels are bound with `htmlFor`.
- Migration 038: all ALTERs are nullable or defaulted, no rewrite, `imports.price_exponent` legacy rows keep 2; `assessments.observed_at` additive. Only the upper bound of the exponent CHECK is wrong (finding 1).
- Not raised (settled or accepted): pretest timing self-attested; task mm:ss only checked with clocks.
