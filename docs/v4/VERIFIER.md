# Independent verifier record — v4 round

**Method:** a fresh-context subagent (`loop-verifier`) that did not write the code. It ran the
gate itself, checked scope and cheating, and read the six handbook-section-2 corrections.

## Round 1 — REJECT

### Evidence
- Gate: first run 45 passed / 16 failed, because a stray listener on port 8011 killed the
  run's own server; after confirming the port free, a clean rerun printed **CI OK**
  (17 engine, 90 Python + 21 subtests, 98 web unit, 61 journeys, p95 19.00 ms).
- Scope: pass. Cheating check: pass (no skips, retries 0, all new specs drive the UI).

### Findings and fixes

1. **Restricted facts still reached provider packets.** `_private_lineage` dropped only fields
   whose recorded claim was private; a blueprint with one private *source* still sent
   requested units, price, time, rate and fixed cost.
   **Fixed:** `actions.RESTRICTED_QUANTITIES` + `_restriction()`; every modeled quantity is
   withheld when any private source or observation exists, with a warning that names the
   withheld set. Regression: `test_a_private_source_withholds_every_modeled_quantity`
   (capturing provider) plus the release path after `share_scope=shareable`.
2. **The v1 preservation test built a v4 database and dropped tables.** It could not have
   caught a migration defect.
   **Fixed:** `api/tests/fixtures/schema_v1.sql` is the released schema from `0d902bb`;
   `test_a_released_version_one_database_migrates_and_keeps_its_rows` builds that database,
   inserts a blueprint, branch, source and observation, upgrades, and asserts byte-identical
   `graph_json`, the source `sha256`, the observation, the new tables, and immediate
   fork/run/trial writes.
3. **Stale release numbers.** 81/97/18.60 ms were reported; the truth was 90/98/19.00.
   **Fixed:** the record now carries the measured figures (91 Python, 98 unit, 61 journeys,
   p95 18.30 ms on the final run) and this document distinguishes the two measurements.

## Round 2 — REJECT (two residuals)

### Evidence
- Gate: **CI OK** — 17 engine, 91 Python + 21 subtests, 98 web unit, 61/61 journeys, p95 18.10 ms.
- Scope: pass; `schema_v1.sql` is byte-identical to `0d902bb:api/axiom/schema.sql`.
- Findings 2 and 3 from round 1 were confirmed genuinely fixed.

### Findings and fixes

1. **`promisedDays` and `buyerMaxDays` still left in the packet.** They were classed as contract
   terms; in fact a buyer deadline can come from the private contract itself.
   **Fixed:** both are in `RESTRICTED_QUANTITIES`.
2. **The printed artifact still said "Promise 2 days against a buyer deadline of 5 days"** under
   the withheld heading. **Fixed:** `documents.ts` renders the promise as withheld with the other
   modeled terms; `documents.test.ts` asserts the numbers are gone.
3. **The regression could not catch an omission** because it checked membership in the same set the
   filter consumes. **Fixed:** `test_actions.py` now writes the expected quantitative list out
   literally, puts both day fields on the branch, and asserts the intersection is empty; it also
   asserts the release path returns them after `share_scope=shareable`.

## Round 3 — final state

The gate after these fixes prints **CI OK** (17 engine, 91 Python + 21 subtests, 98 web unit,
61 journeys, p95 18.30 ms). Transcript: `docs/v4/gate-final.log`.

## Round 3 verdict — **APPROVE**

### Evidence the verifier reported
- Gate: `infra/ci/verify.sh` → **CI OK**: 17 engine, 91 Python + 21 subtests, 98 web unit,
  61/61 journeys, p95 21.70 ms on its run (18.30 ms on this machine's logged run).
- Targeted: `pytest api/tests/test_actions.py api/tests/test_imports.py` → 33 passed;
  `vitest tests/unit/documents.test.ts` → 13 passed.
- Scope: pass — only the round's files plus this record; no unrelated source edits.
- Cheating: pass — no skips; the packet regression hardcodes the 17-field list, carries the day
  fields, asserts an empty intersection and asserts re-release after `share_scope=shareable`.

### What it verified independently
- A synthetic private-source packet carrying every numeric card field returned **no numeric node
  data**; candidates were reduced to `{id, mechanism}` and evidence to `{family, review}`.
- Interview, pilot and Markdown contained **none of twenty injected decision numbers** under one
  private source, and the page rendered "The service promise and the buyer deadline are withheld…".
- `api/tests/fixtures/schema_v1.sql` is byte-identical to `0d902bb:api/axiom/schema.sql`
  (newline-normalised), and the upgrade preserves graph bytes, source hash and the observation.

### Non-blocking residual (accepted)
- The page still printed evidence-card counts under restriction. That is metadata rather than a
  decision value, but this round removed the count anyway: under restriction it now says
  "no shareable claim is supported by a reviewer" without a number.

## Final state

**Verdict: APPROVE.** The gate transcript is `docs/v4/gate-final.log`; the measured figures are in
`STATE.md` and `docs/v4/PROGRESS.md`.

## Round 4 — the 2026-12-07 pass

**Method:** the lead ran the gate itself twice, then two independent fresh-context reviews:
a Goldfish loop round (`implementation_readiness` and `codebase_details` against the
implementation-readiness standard) and a two-axis code review (Standards and Spec, in separate
children that never saw this conversation). The full finding list and disposition is
`docs/v4/goldfish_review_report.md`; the open divergence is
`docs/v4/2026-12-07_DRIFT_REPORT.md`.

### Evidence

- Gate: `infra/ci/verify.sh` → **CI OK**, 17 engine, 94 Python (+21 subtests), 112 web unit,
  66 journeys, production build 690.9 kB, elapsed 125 s. The receipt
  (`docs/v4/gate-receipt.json`) records the commit, the working-input digest, the dirty flag,
  the counts, the browser and build identity and the latency percentiles. The 2026-12-06
  transcript is preserved as `docs/v4/gate-final.log`.
- Mutation checks on two of the new regressions: reversing the throughput orientation fails
  `evaluateCandidate.test.ts`; deleting the quality-floor term from `compareEligibility` fails
  `compare.test.ts`. Both were restored and the suite is green.
- The frozen-run migration is exercised from the released schema-1 fixture
  (`api/tests/fixtures/schema_v1.sql`), which now upgrades through 005 and asserts the run's
  snapshots and fingerprint after the upgrade.

### What the reviewers found and what happened to it

Every Blocker and Major is fixed and regression-tested; the rest is recorded open rather than
claimed. The most consequential ones:

1. The currency fix was half-done: demand and fixed-cost cards still printed a literal "CAD".
   Fixed; the assumptions text now uses the same helper, and the USD journey asserts the
   canvas.
2. The shortlist returned a cached verdict before checking whether the branch had moved, so
   "Ready" survived an edit until the drawer remounted. Fixed; staleness is checked first.
3. The AP pack's own declared countercase ("prefill evidence") wins when applied alone. The
   countercase text is now accurate and a test pins both directions: the added review alone
   loses at 42 minutes (14), the faster match alone wins (20), and the pair loses (14).
4. The cross-industry journey could have passed a switch that re-instantiates the pack instead
   of restoring the saved branch. Fixed: AP's clerk capacity is edited to 96 minutes before
   leaving and must return as 96.

### Non-blocking residual (accepted)

- Two unnamed contract terms count as a common contract, so comparisons between two graphs
  that both omit a unit of work still print a delta. Requiring every term would make every
  shelf and accounting comparison ineligible.
- An unknown *optional* gate suppresses Ready exactly like an unknown required one, because the
  engine cannot certify feasibility either way.
