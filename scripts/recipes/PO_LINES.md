# Purchase-line evidence & field protocol

## 1. Inspect a real posting sequence without an account or model

Use a **new, empty project**. A committed import is an immutable source; it can lock that project's observed baseline. Never mix an example into customer work.

1. In **Import a file**, open **Inspect purchase order lines → Load 12 public PO lines**. This fills the local editor and mapping, not the saved project. Alternatively paste the contents of `fixtures/recipes/bpi2019_lines.public.csv` and choose **Map purchase order lines**.
2. Preview. Expect **170 events across 12 purchase order lines**. There are no monetary values; the generic importer's currency setting is unused. Only accept if this is the intended project. The preview is not evidence.
3. In the saved receipt, **Inspect purchase order lines**. Confirm the unit and local permission. Select **Inspect postings**. No provider, export, payment, posting or qualification follows.
4. Pick **line 3**. In source order the initial goods receipt (CSV row 37) was followed by a reversal (row 40), another receipt (row 41), and an invoice entry (row 43). Which posting was reversed? Does the surviving receipt cover that invoice? Obtain the item-level references and quantities before pairing. A timestamp alone cannot answer. A source ordinal locates an event; it is not a tie-breaker.
5. Pick **line 12**. The two-way rule does not require a separate goods receipt. A missing receipt is not necessarily a defect. Line 11 is consignment: matching an invoice at PO level is not the relevant question there.
6. Close and reopen Import. Choose the saved receipt and re-confirm. A replaced branch, stale receipt, edited event, superseded source or withdrawal blocks a recheck. The local view clears on source/branch change, after one minute or on hiding the document. A withdrawal in another client is enforced at the next read, not by pushing updates into an already open page. Do not print, forward or reuse revoked evidence.

For the **synthetic** controls, use a separate project and paste `fixtures/recipes/bpi2019_lines.synthetic.csv` instead. Map, preview and accept. Lines 3–9 cover a tie, absent event, right-censored capture, multiple receipts, a possible duplicate, a reversal and missing time. Line 12 has inconsistent policy flags. No synthetic row is attributed to a real organization. This is distinct from the invoice-only cutoff check in `fixtures/studio/ap-cutoff.synthetic.csv`.

### What is and is not being checked

[Organizer's policy and event definitions](https://icpmconference.org/2019/icpm-2019/contests-challenges/bpi-challenge-2019/) describe a 2018 purchase-to-pay log, excluding approval workflows. One case joins the purchase document and item, **not** an invoice, payment, person, order or settlement. Codes represent postings only. The width between two dates does not establish working time, queueing, SLA, eligibility, authority, clearance of a particular invoice, paid status or causal impact. All retained public lines have unknown observation horizon. A log ending without an event does not prove the event never happened.

| Goods receipt | GR-based IV | Consignment | Rule used before interpreting observations |
|---|---|---|---|
| Yes | Yes | No | Three-way, receipt first |
| Yes | No | No | Three-way, earlier invoice entry allowed; blocking and matching require separate evidence |
| No | No | No | Two-way, no separate receipt required |
| Yes | No | Yes | Consignment, separate process |
| Other, unknown or inconsistent | | | No known policy |

An **earlier/later** result requires exactly one coded receipt and one invoice posting with explicit UTC instants, no coded reversal, and an applicable rule. It describes posting order, not a match. Equal instants stay tied. Multiple postings (including possible duplicates) stay unresolved, never paired by position or amount. The full source sequence preserves every event, including those outside the comparison. Other activities are coded, not interpreted as work. The public result is only available for the exact verified derivative (LF/CRLF normalized); the original saved bytes, mapping, recorded event columns and locators also have to reconcile. Only explicitly synthetic alternatives may use different rows.

Hand key for the retained **public sample**, not a prevalence estimate:

| Local lines | Publisher trace ordinals | Events per line | Reading |
|---|---|---|---|
| 1 | 1 | 12 | Earlier receipt, despite a rule permitting invoice entry first |
| 2, 5, 6, 7, 9, 10 | 2, 10, 12, 13, 15, 17 | 15, 15, 13, 13, 15, 13 | One coded goods receipt earlier than one invoice posting |
| 3, 8 | 3, 14 | 18, 38 | Reversal; repeated postings. No unique pair asserted |
| 4 | 9 | 8 | Missing pair; coverage unknown |
| 11, 12 | 482, 250691 | 3, 7 | Consignment; two-way. Neither requires this ordering test |

The independent test key is a hand tally of the normalized event rows, **not** a blind auditor's validation of matching or policy compliance.

## 2. Provenance and reproduction

**Attribution**: Boudewijn van Dongen (2019), [BPI Challenge 2019, v1](https://doi.org/10.4121/uuid:d06aff4b-79f0-45e6-8ec8-e19730c248f1), 4TU.ResearchData, [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/). [Publisher file record](https://data.4tu.nl/v2/articles/12715853) · [Organizer's compressed XES](https://icpmconference.org/2019/wp-content/uploads/sites/6/2019/01/log_IEEE.xes_.gz). The source is not an endorsement. Retain attribution, license link, and notice of modifications with any redistributed extract.

- Verified 2026-12-14. The publisher supplied and computed MD5 `4eb909242351193a61e1c15b9c3cc814` for **728,558,522** decompressed bytes. The **16,901,365**-byte organizer gzip was checked in memory. SHA-256 pins for the gzip and XES are local calculations, not claimed as publisher signatures. See `fixtures/recipes/bpi2019_lines.public.json` for all hashes, counts, version and changes.
- **Selection, before examining outcomes:** first nine receipt-first lines and first one from each of the other policies in source order. All events from each selected trace; no exclusion based on presence of a posting, date or outcome. From **251,734 lines / 1,595,923 events**, retained **12 / 170**, excluded by quota **251,722 / 1,595,753**. This is intentionally small and not random.
- **Changes:** replaced line identifiers with ordinal labels, removed actors, vendor, company, amounts and free text. Retained trace/event ordinals, event counts, policy flags, UTC times and bounded activity codes. Transformed CSV SHA-256 (UTF-8, LF): `718fa5662ad2067bdfcd7fcc86c7bb02dc9661f2566be2ee261a4f90bcceb230`.
- **Offline by default.** The repository contains the twelve-line derivative and a separate synthetic fixture, not the archive. Neither the app nor the recipe downloads the source. Optional reproduction requires an independently obtained permitted copy of only the organizer gzip. Do not substitute a repacked, partial or differently sized archive or use a large fallback download. The CLI rejects an oversized file, verifies the outer hash and the decompressed size/MD5/SHA-256 before parsing XML, checks distinct line identities and total counts, and writes a new CSV/JSON pair. Use a new output name each time. Do not commit the original archive or identifiable attributes.

```powershell
# From the repo root. Tests consume synthetic XML and the small pinned CSV; no network needed.
uv run --offline --project api python -m pytest -q api/tests/test_bpi2019_xes.py api/tests/test_po_traces.py api/tests/test_source_recipes.py
corepack pnpm --dir web exec vitest run tests/unit/poTraces.test.tsx
# After building the normal local client:
corepack pnpm exec playwright test tests/e2e/po-traces.spec.ts
# OPTIONAL only if an authorized organizer gzip is already local. Supply its actual retrieval date.
uv run --offline --project api python scripts/recipes/bpi2019_xes.py --archive PATH_TO_GZIP --retrieval-date YYYY-MM-DD --out .review-data-bpi/reproduction.csv
```

## 3. Field protocol: test before recommending a change

This is a **plan**, not a completed pilot. No public or synthetic example qualifies as a customer observation, paid result or human assessment.

1. **Before enrollment:** Start a separate authorized notebook. Record the decision owner, approver, person allowed to stop, data custodian, consent scope, retention limit, source version, withdrawal route and who is allowed to see each record. Use minimal pseudonyms. No real records without permission. Record refusals or no access separately.
2. **Understand the work:** In Field records, capture one ordinary handoff, one actual hold and one contrary case. Ask the worker and recipient independently about that same handoff. Which rule applied? Which artifact was available then? Who could release or override? Which work occurred outside the log? Preserve disagreements as unknowns. Three examples do not estimate frequency.
3. **Before a trial:** Freeze the compared decision run. In the field trial form record the baseline, the smallest existing-process alternative, the proposed change, owner, policy, exact unit/eligible and excluded sets, next consecutive cases or predeclared assignment, window, time zone, cutoff, coverage, comparator, threshold, shifted burden, review date and exceptions. State a rival explanation and a falsifier. No comparisons across different people served, displaced cases or changed release rights. Record exclusions and missing rows.
4. **Shadow only:** Keep ordinary human authorization and production controls intact. For a distinct, properly authorized **invoice** cohort, measure open eligible invoices at cutoff over all eligible invoices and missing-proof advances over all advances. Require explicit eligibility, proof and advance records; missing is unknown. Record any extra checks shifted to another person. Do not convert posting spans into labor. Never derive these denominators from PO lines.
5. **Stop / rollback:** Any confirmed bypass or advance without required proof stops the exercise immediately, even among unknowns. Pause on lost permission, invalid scope, unverified controls, unreconciled data or a missing comparator. The named stopper disables the candidate, returns pending work to the approved manual queue and records exceptions. The owner reconciles all affected cases before restart. Append changes as amendments, never rewrite baseline. A dated refusal is a valid outcome, not pilot success.
6. **Independent learning check:** Before enrollment define the learner cohort, assessment criteria, grader and delay (e.g. seven calendar days). Counterbalance matched unseen tasks across AXIOM, chat and note/spreadsheet; capture first-day unaided time, errors, help and authority mistakes. At return use a new surface, resource and decision owner, without board, answers or coaching. Record actual attempt and later independent grading times; use a reviewer blind to method where feasible and document any unblinding. An early, assisted, self-graded or pre-graded result does not establish independently assessed transfer. Report all due, returned, nonreturns, still pending, ungraded and eligible independently graded cases separately. Show passes over all due and over independently graded. Existing general return totals alone do not verify independent grading or method blindness.
7. **Decision:** Record the independent operator verdict, limitations and whether to stop, repeat or proceed under separate permission. A measured improvement is not payment; a sent invoice is not collected cash. Keep commercial proof separate. No outreach, customer trial or financial action is initiated by this runbook.
