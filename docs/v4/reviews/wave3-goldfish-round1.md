# Wave 3 Goldfish review (round 1)

Wave 3 is substantial and mostly real: the PROOF-1 records are append-only with schema triggers as a backstop, the buyer/career and learning state machines are enforced in SQL as well as Python, the value ledger's 1,650 / 650 bridge and distinct metric IDs hold, the review drawer's source/field/claim withdrawal is enforced through the envelope and the provider packet, the outcome search has its literal "no matching field outcomes" state, and the UX-12 counts keep refusals, non-returns and declines in their denominators. The full Wave 3 backend suite (97 tests) passes, and the fresh-install-versus-v1-upgrade test compares every table, index and trigger at schema 30. I cannot call it clean. The strongest evidence state, `independently_reviewed`, is reachable without a source on the figure or any recorded comparison, so the review that PROOF-2 says a live trial needs can be a click; the UX-12 trial totals label any inconclusive review "independent" while dropping independent rejections; and synthetic money can reach two "real" cash totals. The UI also cannot record an independent review, and the value ledger has no UI caller. Findings follow.

## F-01 P1 — "independently reviewed" is reachable with no source and no recorded comparison

**Files:** `api/axiom/proof.py:368`, `api/axiom/proof.py:411-420`, `api/axiom/proof.py:747-769`, `api/axiom/proof.py:553-558`; `web/src/panels/ReviewDrawer.tsx:401-410`.

**Defect.** `record_measurement` accepts an observed measurement with zero cited sources (`source_refs = payload.get("sources") or []`; the loop simply does nothing), and `insert_review` only compares a reproduced value when one is supplied. An independent reviewer can therefore accept a figure with no source version, no row locator, no reproduction and no contrary evidence, and `trial_gate` then reports `independently_reviewed`. The drawer's accept form supplies no reproduction or contrary-evidence field at all. This contradicts PROOF-2 ("a live trial supports 'observed change' only after a person reviews source/definitions and records the comparison"). `api/tests/test_proof.py:322-349` asserts the state after an acceptance carrying neither; it would still pass with the comparison requirement removed.

**Fix.** Require at least one source+row_locator for an observed measurement (app and schema), require `reproduced_quantity` (or numerator/denominator) when accepting a `trial_measurement`, and gate `independently_reviewed` on `value_match = 1` for a measurement subject (observations keep their own path); keep reproduction optional only for rejected/inconclusive decisions. Add the reproduction and contrary-evidence fields to the drawer and make that test fail without a reproduction.

## F-02 P1 — UX-12 counts an operator's inconclusive review as independent and drops independent rejections

**Files:** `api/axiom/field.py:2162`, `api/axiom/field.py:2170`, `api/axiom/field.py:2175-2178`.

**Defect.** `trial_gate` sets the state to `inconclusive` for *any* standing inconclusive review, including one recorded with `reviewer_role = "operator"`. `_trial_counts` then reports `states.get("inconclusive")` as `independently_reviewed_inconclusive` and includes it in `reviewed_over_eligible`. Conversely, a trial whose evidence was rejected by an independent reviewer becomes `disputed` and contributes to no positive, negative or inconclusive count. The report thus mislabels non-independent review and omits the clearest negative result. No test creates either case; `api/tests/test_field.py:1032-1034` only sees `preregistered`.

**Fix.** Count independence from standing `review_events` (join measurements/observations, `independence = 'checked'`), not from the collapsed `state`. Map an independent rejection to negative, and count inconclusive only when the standing review is independent. Add a test with an operator-only inconclusive review and one with an independent rejection.

## F-03 P1 — Outcome patterns strip identities only when a trial is linked, and the UI never links one

**Files:** `api/axiom/outcomes.py:116-136`, `api/axiom/outcomes.py:210`, `api/axiom/outcomes.py:227`; `web/src/domain/outcomeSearch.ts:195-216`.

**Defect.** `_private_tokens` returns `[]` when `trial_id` is absent, and `create_pattern` can only redact names it learns from that trial's controls and amendments. The web draft body has no `trial_id` field, so patterns created from the app are checked only for currency, amounts, percentages and savings language. A buyer name (for example from `offer_records.payer`), a participant label, an interview case reference or a source title can be typed into the title/pattern and is accepted, after which the draft is visible to every notebook's search. The redaction test (`api/tests/test_outcome_search.py:218-227`) only exercises amounts and percentages, so it passes with the identity rule absent.

**Fix.** Build the private-token set from the notebook, not just a linked trial: enrolment labels/refs, `offer_records.payer`, interview case refs, commercial-artifact labels/scope and source titles; check every travelling field (casefold) and recheck when marking a pattern reviewed. Add a test with a buyer name and no `trial_id`.

## F-04 P2 — A synthetic receipt appended to a real engagement is counted as real cash

**Files:** `api/axiom/field.py:2118`, `api/axiom/field.py:2132-2136`.

**Defect.** `_pilots_and_cash` skips an engagement only when its **first** artifact is synthetic. `record_artifact` lets a later `cash_receipt`/refund on that engagement carry `synthetic = 1`, and the cash loop never checks the row flag. A rehearsal receipt on an otherwise real chain therefore appears in `report["cash"]` and `synthetic_excluded` stays unchanged. The test (`api/tests/test_field.py:984-1019`) only covers a wholly synthetic chain, so the mixed case passes with the exclusion rule removed.

**Fix.** Skip any row with `synthetic = 1` (and count it), or exclude an engagement if any of its rows is synthetic; add a mixed-chain test asserting its cash is absent from `report["cash"]` and counted in `synthetic_excluded`.

## F-05 P2 — Offer experiments count synthetic cash and refunds as recorded collections

**Files:** `api/axiom/offers.py:113-123`.

**Defect.** `_experiment` sums every `cash_receipt`/`refund` of a linked engagement without a synthetic filter, while `record_offer` accepts a synthetic engagement. A rehearsal pilot's receipt is presented as "recorded collections" beside real offers. Nothing in the test file covers a synthetic link, so the rule is absent where the field denominator deliberately excludes it.

**Fix.** Filter `synthetic = 0` in the collections query (or exclude synthetic engagement ids and report them separately), and add a test that a synthetic receipt adds nothing to `recorded_collections`.

## F-06 P2 — The review drawer cannot record an independent review

**Files:** `web/src/panels/ReviewDrawer.tsx:405`; `api/axiom/proof.py:694-709`.

**Defect.** The drawer's "accept for this scope" action always sends `reviewer_role: "operator"`. There is no role selector and no `reviewer_ref`, so the only way to create the `independence = "checked"` review that `trial_gate` and F-02's report require is a raw API call. The review drawer is the stated entry point for accept-for-scope, and through it every trial stays at `observed`.

**Fix.** Offer operator/independent and an optional reference, send them, and rely on the existing `same_person` refusal. Add a drawer test where the recorder's name is refused as an independent reviewer and a second person is accepted.

## F-07 P2 — "Counted as of" reports include records entered after that date

**Files:** `api/axiom/field.py:1945-1955`, `api/axiom/field.py:2007-2010`; `api/tests/test_field.py:362-364`.

**Defect.** `as_of` is applied to the due date and to event recording, but first-day records, transfer attempts and enrolment events are read without any `recorded_at`/`attempted_at`/`enrolled_at` cutoff. A report labelled "Counted as of 2026-12-03" counts the return attempt recorded on 2026-12-10 as a return, inflating `due`/`returned`. The test explicitly asserts that result.

**Fix.** Apply the cutoff to every record that contributes to an `as_of` total, or rename the parameter and UI to a due-status clock; update that test to the chosen semantics and add one future-dated attempt.

## F-08 P3 — The value ledger and offer API have no client caller

**Files:** `web/src/api/valueLedger.ts:113`, `web/src/api/valueLedger.ts:122`; `web/src/api/client.ts:947`.

**Defect.** `fetchValueLedger` and `postLedgerEntry` are imported nowhere, and `fieldDenominators` has no caller either. The 1,650 / 650 ledger and the buyer-experiment comparison exist only through the raw API; the web app presents no entry point, so the headline W3b behaviour is not exercised by the app. This is a dead client module, not just an untested one.

**Fix.** Add the ledger panel (or an explicit API-only note and delete the unused client module); wire `fieldDenominators` or remove it.

## F-09 P3 — Search counts and pooling are computed after the 200-result cut

**Files:** `api/axiom/outcomes.py:595-603`.

**Defect.** `items` is `visible[:MAX_RESULTS]`, then `counts` and `pool()` are computed from that truncated list, while `total` is `len(visible)`. With more than 200 matches the displayed failed/inconclusive/favorable counts do not sum to `total`, and a compatible sample beyond the cut is silently not pooled. No test crosses the cap.

**Fix.** Compute `counts` and `pooled` over `visible` before slicing, and return a `truncated` flag for the rendered list; add a test with 201 patterns.
