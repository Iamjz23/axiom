# EGM loop over W9 - round 2, bug axis (Goldfish, adversarial)

Scope: `git diff 424e80c..HEAD` (W9 and W9-R1). Round-1 fixes B1-B8 were each re-checked; all hold at their stated seams. The findings below are regressions or gaps the R1 fixes opened. 0 Blocker, 3 Major, 2 Nit. Repro scripts were throwaway files under `%TEMP%\r2` (nothing in the repo was edited).

## 1. Major - `synthetic_mismatch` breaks the artifact-tracking decline / no-response flow on every rehearsal chain

- Where: `api/axiom/engagements.py` (new check in `record_artifact`, ~line 314) against `api/axiom/artifacts_api.py:675` (`record_answer`, which omits `synthetic`) and `web/src/panels/ArtifactTracking.tsx:117` (body has no `synthetic`).
- The check demands `bool(payload.get("synthetic")) == bool(history[0]["synthetic"])`. Both pre-existing callers continue an engagement without sending the flag, so for a rehearsal chain they now always send False and are refused. `ArtifactTracking` lists a rehearsal chain as eligible (its `allowed_next` has declined/no_response), so the user picks it, then gets a 422 they cannot fix from that panel.
- Repro (pytest under `%TEMP%\r2\test_probe.py`, rehearsal chain customer_problem -> sample_shared):
  `ANSWER-ON-REHEARSAL: 422 synthetic_mismatch` (via `artifacts_api.record_answer`)
  `TRACKING-PANEL BODY: 422 synthetic_mismatch` (via `record_artifact` with the panel's exact body)
- Handbook: M8.2 (line 252) wants declined and no-response outcomes logged; rehearsal chains are the only way to rehearse them.
- Fix: when `engagement_id` is given and `synthetic` is absent (None), inherit the chain's flag; refuse only an explicit contradiction. `record_answer` and `ArtifactTracking` should also pass the chain's flag explicitly. Add a test for `record_answer` on a rehearsal chain.

## 2. Major - the currency-exponent change shows imported non-2-decimal currencies 100x too large

- Where: `web/src/domain/format.ts` (`formatMoney` now divides by `10 ** currencyExponent`) against `api/axiom/imports/rows.py:112,273` (`PRICE_SCALE = 100`, applied to every currency) and `web/src/panels/ImportReview.tsx:558,578`, which format the import preview with `preview.cohort.currency`.
- Imports accept any three-letter currency (`mapping.py:313`, only a warning is raised for non-CAD/USD, "preserved in the source layer"). A JPY file with a price of 1000 is stored as 100000 minor (x100). Before W9-R1 the display (always /100) read `JPY 1,000`; now it reads `JPY 100,000`. Same for KRW, VND, CLP, ISK and similar, and 3-decimal codes are mis-scaled the other way.
- Repro (vitest, throwaway): `formatMoney(100000,"JPY")` prints `JPY 100,000`; the importer produces exactly 100000 for a price of 1000 JPY. CAD and USD output is unchanged (`CAD 1,000`).
- Fix: either make the importer scale by the currency exponent (`rows.py`; and the "10^13 minor units" bound), or have `ImportReview` format with the importer's own x100 scale (a `formatMoney(..., { exponent: 2 })` override). The first is right; the second is the minimum that stops the wrong number.

## 3. Major - two currency-exponent tables now disagree; the ledger prints wrong amounts for codes the field forms accept

- Where: `api/axiom/ledger.py:91` (`_EXPONENT`: JPY KRW VND CLP ISK are 0; BHD KWD OMR JOD TND are 3) against the new `engagements._ZERO_DECIMAL/_THREE_DECIMAL` (adds BIF, DJF, GNF, KMF, PYG, RWF, UGX, UYI, VUV, XAF, XOF, XPF, IQD, LYD) and the web table. `ledger.format_minor` reads the same `commercial_artifacts` rows.
- A receipt recorded in UGX/XOF/IQD through the new form is stored in that currency's own units (R1/B7) but the ledger's cash bridge string renders it with 2 decimals.
- Repro: `format_minor(2400,"UGX")` -> `UGX 24.00` (the engagement record says `currency_exponent: 0`, i.e. 2400); same for XOF; `IQD` -> `IQD 24.00` against exponent 3. `JPY` -> `JPY 2,400` (agrees).
- Fix: one table. Have `ledger.py` import `engagements.currency_exponent` (default 2) and delete `_EXPONENT`.

## 4. Nit - pretest-before-first-day rule uses the app's entry time as the time the pretest was taken

- Where: `api/axiom/field.py` `_link_pretest` (`created_at[:10] > started_at[:10]`).
- An assessment's `created_at` is when it was typed into AXIOM. A pretest done on paper before the session and entered afterwards (the usual order for a field day) is refused as `pretest_after_first_day`, and the record cannot be edited to a true date. The check also passes a pretest that was entered early and genuinely taken late. The test comment states the proxy openly, so this is a limitation to document in the guide, not an R1 failure.
- Also dead logic: the `taken` query's `OR protocol_assessment_id=?` compares a `protocol_assessments` id against an `assessments` id (different tables), so the "not the graded assessment of any record" half of B3 can never fire; it is harmless, but the stated guarantee is vacuous. Repro is by reading: `_link_protocol_assessment` selects from `protocol_assessments`, `_link_pretest` from `assessments`.
- Fix: say so in the guide; drop the dead clause or make the guard real.

## 5. Nit - the form accepts any three capital letters; the server refuses non-ISO codes with an unhelpful message

- Where: `web/src/domain/fieldForms.ts:211` (`/^[A-Z]{3}$/`) against `engagements.py` `invalid_currency`. A user typing `XYZ` passes `artifactProblem`, enables the button, and meets a server 422. Not wrong data. Fix: share the code list or surface the `invalid_currency` message beside the field.

## Checked and cleared

- B1 zero amounts: refused for invoice / cash_receipt; `states_real_money` compares the integer; scoped-offer zero is stored but states no money. Holds.
- B2: chain flag compared with `history[0]` on write only; reads are untouched, so legacy mixed chains stay readable (they only refuse a new contradicting record). The new defect is Finding 1, not the check itself.
- B3: other-learner, no-learner, post-day and already-used pretests are refused (own-learner kept). Holds, apart from Findings 4's wording.
- B4: baseline measurement and unreproduced measurement refused; `measurement_verified` excludes superseded acceptances and superseded measurements. Holds.
- B5: `artifact_required` is only on write; legacy completed sessions still read. A correction of a legacy completed session now needs an artifact (intended).
- B6: reuse across participants is refused, the owner may correct; the same receipt on a second destination for one participant is refused by the existing destination/outcome matrix (repro: `A product transfer outcome is one of measured, declined, no_response, missing`), so no double count that way.
- B7: server and web agree for CAD, USD, JPY, KWD (form -> minor -> display round trip for 2400 JPY / 2.500 KWD); no CAD/USD total changed; `RegisterPanel`, `ExportPanel` and the canvas cards x100 only for CAD/USD (`branchCurrency`), so they are unaffected. Records with unknown legacy currencies still read (exponent null on the API, 2 on the web); only a new write is refused.
- B8: offsets are bounded by clock length when the session has clocks; ISO task times unaffected.
- Migration 038: all columns nullable with CHECKs; date-only records read unchanged; schema version 38 consistent.
- Handbook rules at 245 (first-day pretest), 252 (substitution), 253 (cash bridge: unaffected, `format_minor` JPY/CAD output unchanged) and 500/517/575 were checked against the behaviour above; the only gaps are Findings 1-3.
