# AXIOM drift report — handbook 2026-12-06 vs the working tree

**Date:** 2026-12-07 · **Design document:** `AXIOM-Product-and-Implementation-Handbook.md` (698 lines, 6 December 2026)
**Baseline reviewed:** branch `v3` @ `0d902bb` plus the uncommitted v4 tree.
**Method:** every concrete requirement, acceptance check, named file, named field and named endpoint in the handbook was read, then located in the source and in a test that drives it through its normal entry point. Only differences are reported. Items marked **fixed 2026-12-07** were repaired and carry a regression in this tree; items marked **open** are recorded, not claimed.

## §2 Corrections worth making first

- **P1 units — open (minor):** `domain/units.ts` refuses "days" for every duration, including `availableSeconds`, and tells the operator to keep an elapsed interval "as a separate dated observation". No such field exists. The acceptance matrix asks that "elapsed time and occupied work require distinct fields"; today the elapsed value can only live in free text.
- **P1 restricted facts — fixed 2026-12-07:** the claim that a source quote's share scope does not authorize its spreadsheet row is not implemented per field: one import is one source, so marking the file shareable authorizes every column (`api/axiom/imports/batches.py:100`). Open.
- **P2 currency labels — fixed 2026-12-07:** `web/src/canvas/Card.tsx` printed a literal `CAD` for materials and batch setup on every card, so a USD branch showed "CAD … materials" on the canvas while the Inspector showed USD. The card now reads the branch contract (`branchCurrency`), and `tests/e2e/library.spec.ts` asserts the card text.
- **P2 shortlist evidence — fixed 2026-12-07:** `candidate.requiredClaimIds` was read by `OpportunityPanel` but written by no code path, and `evaluateCandidate` said "the decisive claims are reviewed" when none existed. The candidate form now has a decisive-claim picker, and the Ready sentence only claims a review when a claim is at stake.
- **P2 shortlist staleness — fixed 2026-12-07:** a stored verdict was returned unconditionally, so editing the compared fork left "Ready" in place. `OpportunityPanel` now compares the recorded revisions with the branches' current revisions and demotes the verdict to check-first with a stale reason.
- **P2 predict and transfer — fixed 2026-12-07:** `domain/mastery.ts` keyed the handoff approver to `owner || actor`, so a pack with no owner scored the person who does the work as the person who can release it. The approver is now the owner, else the reviewer named on the step's own gate, else "unassigned" (which asks for a justified hold in both phases). Scoring accepts any justified hold, not one memorized phrase.
- **P2 long source as evidence — open (minor):** a bound span is stored and dispatched, but no test reopens a v1-anchored claim after a second source version exists. Evidence trace acceptance is therefore partially covered.
- **Qualification — latency evidence — fixed 2026-12-07:** `tests/e2e/latency.spec.ts` measured only "changed DOM text in an animation callback with the economics inspector open". The handbook asks for first-painted-frame timing separately, Compare open, a continuous drag and a saved final value. `latency.spec.ts:161` now does all four and prints hardware, p50/p95/max and overruns.
- **Release record repair — fixed 2026-12-07:** there was no machine-readable receipt. `infra/ci/receipt.mjs` now writes `docs/v4/gate-receipt.json` (commit, working-input digest, dirty flag, counts, browser and build identity, elapsed time, p50/p95/max, known omissions) as the last step of the gate, and it is linked from `STATE.md` and `docs/v3/STATUS.md`.

## §3 The learner's workflow and screen design

- **Three entry points — fixed 2026-12-07:** the catalog was one searchable list plus "use my source" and "one word". `domain/entryRoutes.ts` now carries the three routes, each with its own first prompt and hint, and `packsForRoute` splits the catalogue into internal service (completed units) and priced work (contribution) so "profit" is never the default purpose. The role route puts the source form above the cards. Regressions: `web/tests/unit/entryRoutes.test.ts` (3) and `tests/e2e/entry-routes.spec.ts`.
- **"Trace one case" view — fixed 2026-12-07:** the inspector offered how-it-works, inputs, evidence and practice, with no ordered work trail. `domain/trace.ts` now reads the volume route in work order and `panels/TracePanel.tsx` renders it: request, each step with its owner, artifacts, pool, release gate and reviewer, attached evidence with its review state, the outcome, who can release it, and a list of everything the route cannot answer. It is reachable from the selected card (`#trace-selected`) and from the branch bar (`#open-trace`). Regressions: `web/tests/unit/trace.test.ts` (5) and `tests/e2e/trace.spec.ts` (3).
- **Return visit — fixed 2026-12-07:** "What changed since your last test?" had no implementation. `domain/returnVisit.ts` reads the field trial (frozen prediction, observation, operator verdict) and the decision run it was declared against, recomputes the same two branches as they are now, and reports whether the recommendation moved. `panels/ReturnVisitPanel.tsx` renders it from `#open-return`; the old prediction is never rewritten. Regressions: `web/tests/unit/returnVisit.test.ts` (6) and the second journey in `tests/e2e/trial.spec.ts`.
- **Case brief — fixed 2026-12-07:** the brief carried only industry, decision, unit, beneficiary, owner and metric. Artifact, exception, rival, reversing observation and limitations existed in the pack and were dropped at instantiation. `PackRef` now carries them, the brief shows them under "Case contract", and `packs.test.ts` asserts they survive.
- **Accessibility and recovery — open (partial):** 1366×768 is a visibility check and 900 px an overflow check; no journey runs the whole flow keyboard-only at both widths. The required new journey for a noncommercial case with unknown price and a required hold is still absent (the AP journey has an unknown price but no hold state).
- **Status announcements — open (minor):** `announceResult` is wired to the range slider only; the precise volume control's commit and the save chip are not in a live region.

## §4 Application architecture and data contracts

- **Frozen run inputs — fixed 2026-12-07:** `decision_runs` stored branch ids and revisions but not the graphs, so one later save destroyed what the run was evaluated on. Schema 5 adds both canonical snapshots, the contract, the case set, the evidence manifest, an input fingerprint and a policy version; `test_decision_runs.py` saves over the branch and re-reads the run.
- **Comparison eligibility — fixed 2026-12-07:** `compareEligibility` checked currency, requested volume, perspective, deadline and cohort only. Unit of work, observation period, committed load and quality floor were editable and unread, and the table printed a headline delta for pairs whose contract terms differed. All four are now part of eligibility, and the delta column is suppressed when the pair is not comparable.
- **Decision-run request — fixed 2026-12-07:** the endpoint now accepts and stores the contract, case set and evidence manifest; the Compare panel sends them. The fingerprint is semantic: card positions and revision numbers are excluded, so a dragged card or a re-save is the same comparison, and the regression asserts both directions.
- **Outcome definition — fixed 2026-12-07:** the handbook's eligibility list names "outcome definition" and no card carried one, so two branches could disagree about what "the result" meant while still printing a delta. The demand card now has an `outcomeDefinition` field (inspector control `#field-outcome-definition`, accepted by `graph.py`), eligibility compares it, the comparison table shows it, and `compare.test.ts` asserts that a differing definition suppresses the delta.
- **Unnamed contract terms — accepted:** two graphs that both omit a unit of work count as having a common contract, so their delta is still printed. Requiring every term to be named would make every shelf and accounting comparison ineligible, including the existing regression floor. The delta is suppressed as soon as one side names a term the other does not.
- **Fork idempotency — open:** a retried fork with the same child id returns 409 `exists` rather than the child the first attempt created. Handbook 9 asks that "a successful retry can return the original outcome".
- **Claim reviewer — fixed 2026-12-07:** an evidence card carried subject, period, units, eligibility, direction, source version and locator but no reviewer. `reviewer` is now a stored field with an inspector control.
- **Large import — open:** the whole file travels as one JSON string capped at 5 MB and is parsed in memory; there is no staging file, no import id before commit and no cancel endpoint.
- **Case events and claim dependencies — open:** there is no `case_events` table and no claim-dependency record. Import reports totals and rollups, not resolved/exception/open cohorts, an observed trace, or a row-level claim preview.

## §5 Real records, provenance and worked import

- **Import algorithm — open (partial):** the frozen source, case-key approval, deliberate normalisation, per-row quarantine and idempotent receipt exist. The coverage counts (unresolved, open, exception), the observed trace, the repeated-activity annotation and the claim preview do not.
- **Real UCI workbook — open (external):** the fixture reproduces the 536365 basket shape (1 invoice, 7 lines, 40 units, GBP 139.12) and says so; the original file is not in this workspace.

## §6 Deconstruction, diagnosis and reconstruction

- **Deconstruct artifacts — open:** a proposed step carries a title, actor and tag. `artifactIn`/`artifactOut` are not produced or hydrated, so the artifact trail the handbook asks for is absent, as are the context-edge meanings and the per-step "what remains unverified".
- **Change operators — open (partial):** the packs carry a typed `ProposedChange` with owner, required conditions and anticipated failure, and the re-wire actions are typed. Before/after state, implementation burden, affected guard, evidence requirement and rollback are free text or absent, and no test enumerates the six operators with their countercases.
- **Diagnostics — open (partial):** pool overload and gate veto are computed. Long observed wait versus touch time and reopening counts cannot be computed because no event times are stored.
- **Ranking — fixed 2026-12-07:** `evaluateCandidate` supported only weekly contribution and review minutes, so an internal-service case whose contract is throughput could not be ranked at all — the acceptance row "the AP example loses at 42, ties at 45, wins at 48" was unreachable. `throughput` is now a metric end to end (selector, schema, panel), the panel defaults to the pack's own metric, and `evaluateCandidate.test.ts` plus a browser journey assert the 15/14/15/16 sequence and the unknown-approval suppression.
- **Per-pool exchange — fixed 2026-12-07:** Compare reported one "operator minutes" figure from `pools[0]`, so the AP case's added reviewer minutes never appeared. The table now has one row per pool with its own delta.
- **Scenario cases — open:** the sensitivity row is still ±2 around the request; the stored candidate cases are three volume strings, so availability, accuracy or returns cannot be varied.

## §7 Industry playbooks

- **Pack admission — fixed 2026-12-07:** `validatePack` accepted an empty examples or alternatives list. It now requires an ordinary case, an exception or hold case, a losing redesign and an explicit `limitations` sentence, which every pack now declares ("Not modeled: …").
- **Retail economics — open:** the retail pack's contribution uses the selling price, coordinator labour and one fixed weekly cost. Supplier charge, carrier cost, refunds and acquisition spend are not modeled; the limitation is now printed in the case brief instead of living only in a module comment.
- **BPI 2019 event-log exercise — open (deferred):** there is no XES reader, composite document+item case key, tie marker, seeded split or trace presenter. Handbook 204 itself allows CSV first and XES "after obtaining real examples", so this is recorded rather than claimed.
- **Playbook artifacts — open:** the AP disposition memo and exception register, and the presales matrix revision, are named in the pack text but have no structured record or view.

## §8 Learning, field experience and evaluation

- **Transfer families — far transfer fixed 2026-12-07:** mechanism and near transfer existed; far transfer did not. `domain/farTransfer.ts` carries four catalogue cases (invoice exceptions, freight loads, measured openings, reseller configurations) that restate the same shared-release-pool structure in another sector's vocabulary, ask what carries over and which input must be remeasured locally, and key both answers from the engine. It is the fourth practice family, so the drill, the server contract and the attempt record all accept it. Regressions: `web/tests/unit/farTransfer.test.ts` (5) and `tests/e2e/far-transfer.spec.ts`.
- **Hint before submission — open (minor):** the Hint button still prints both expected answers before the attempt is recorded.
- **Alias-tolerant scoring — open:** keys compare lowercased display labels, so a synonym scores zero; handbook 8 asks for canonical IDs with label aliases.
- **Delayed return and confidence — open:** no later-session item, no confidence or explanation capture, no permitted-facts snapshot per attempt. Human-gated in practice, but the record shape is missing.
- **Field-trial controls — open (partial):** the trial stores the YAML's basis, owner, eligibility, exclusion, sample rule, prediction, rival, measures, stop rule, observed text, verdict and next review. It does not store the approver, the stopper, the period, exception handling, rollback, observation history or a predicted-versus-observed comparison.
- **Commercial outcomes — open:** only modeled cash, assumed benefit and measured result exist; invitation, agreement, invoiced and collected are not separate fields, and "no response"/"declined" are not states.

## §9 Implementation sequence and release gates

- **Cross-industry correctness — fixed 2026-12-07 (strengthened):** no journey opened shelf → AP → freight → a custom role in one session. `tests/e2e/cross-industry.spec.ts` now does, and asserts each project's unit, release owner, currency, selection reset, drill key and offer currency, and that reopening AP does not inherit freight's USD. It also edits AP's clerk capacity to 96 minutes *before* leaving it and requires that edited value — not the catalog's 120 — when the project is reopened, so a switch that re-instantiates the pack instead of restoring the saved branch fails.
- **Ranking and falsification — fixed 2026-12-07:** see §6. The AP fixture now also asserts both pool loads at the common 14-case output (112/28 baseline against 56/42 prefill), the 45–47 tie and 48 as the first sixteen-case week.
- **Workbench latency — fixed 2026-12-07:** see §2. The receipt records the marked-edit and traced runs separately.
- **Usability and field usefulness — open (human-gated):** no record of completion time, observed confusion, five rubric marks, work sample or next observation exists in the tree.

## Drift that could not be verified

- Hosted provider behaviour, real spend and a live smoke: no key, never exercised. The ledger reports reservations as charges and says so.
- The real UCI workbook and the BPI archives: not in the workspace.
- Human-gated items M9 and T20–T21, plus the field-usefulness and usability records above.
