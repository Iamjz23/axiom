# AXIOM drift report — handbook 2026-12-06 vs the working tree

**Date:** 2026-12-07 · **Design document:** `AXIOM-Product-and-Implementation-Handbook.md` (698 lines, 6 December 2026)
**Baseline reviewed:** branch `v3` @ `0d902bb` plus the uncommitted v4 tree.
**Method:** every concrete requirement, acceptance check, named file, named field and named endpoint in the handbook was read, then located in the source and in a test that drives it through its normal entry point. Only differences are reported. Items marked **fixed 2026-12-07** were repaired and carry a regression in this tree; items marked **open** are recorded, not claimed.

## §2 Corrections worth making first

- **P1 units — fixed 2026-12-07:** `domain/units.ts` refused "days" everywhere and pointed at an elapsed record that did not exist. The demand card now has `elapsedDays` (inspector `#field-elapsed-days`, accepted by `graph.py`), units has an `elapsed` dimension that accepts days and only days, the Field Log offers "Elapsed time" as its own input, and applying it lands on the demand card. "2 days" applied to a step's occupied time is still refused with the same reason. Regressions: `fieldlog.test.ts` (9) and `boundary.spec.ts` #8.
- **P1 restricted facts — the veto rule is fixed 2026-12-07; span-level masking is open:** one import was one source, so marking the file shareable authorized every column. The mapping now carries `column_scopes`: a file is stored `shareable` only when **every** named column is cleared, an empty map stays private, and one held-back column keeps the whole file private while the receipt reports which columns were named (`api/axiom/imports/mapping.py`, `batches.py`). Regressions: `test_routes.py::test_an_import_ships_only_when_every_named_column_is_cleared` (empty → private, partial → private with the scopes recorded, all → shareable, and the stored source agrees). Open: masking a single private cell while the rest of the row ships, which needs a span-to-cell map.
- **P2 currency labels — fixed 2026-12-07:** `web/src/canvas/Card.tsx` printed a literal `CAD` for materials and batch setup on every card, so a USD branch showed "CAD … materials" on the canvas while the Inspector showed USD. The card now reads the branch contract (`branchCurrency`), and `tests/e2e/library.spec.ts` asserts the card text.
- **P2 shortlist evidence — fixed 2026-12-07:** `candidate.requiredClaimIds` was read by `OpportunityPanel` but written by no code path, and `evaluateCandidate` said "the decisive claims are reviewed" when none existed. The candidate form now has a decisive-claim picker, and the Ready sentence only claims a review when a claim is at stake.
- **P2 shortlist staleness — fixed 2026-12-07:** a stored verdict was returned unconditionally, so editing the compared fork left "Ready" in place. The verdict now records a digest of the compared inputs (`comparisonInputsFingerprint`, which ignores the derived candidate list and pilot offer and sorts keys, because the API round trip reorders them). A verdict therefore cannot invalidate itself by being written, while a real edit still demotes it to check-first. `flushSave` also waits for a queued write (`pendingSave`), so a comparison can no longer read a branch one revision behind the canvas. Regression: `compareFingerprint.test.ts`, plus a server round-trip test — the client writes these fields, and a server model that rejected them answered 422 and silently froze the branch.
- **P2 predict and transfer — fixed 2026-12-07:** `domain/mastery.ts` keyed the handoff approver to `owner || actor`, so a pack with no owner scored the person who does the work as the person who can release it. The approver is now the owner, else the reviewer named on the step's own gate, else "unassigned" (which asks for a justified hold in both phases). Scoring accepts any justified hold, not one memorized phrase.
- **P2 long source as evidence — fixed 2026-12-07:** a bound span was stored and dispatched, but nothing reopened a v1-anchored claim after a second version existed. The evidence inspector now has **Open this claim's source** (`#open-claim-source`), which opens the *anchored version* at the recorded span and says so ("this is the version the claim was anchored to, not the latest"). The stored offsets are code points and a textarea selects UTF-16 units, so the drawer converts; without that, an emoji before the quote shifted the selection by one. Regression: `tests/e2e/evidence-versions.spec.ts` — repeated wording, an emoji, a second version, and the reopened characters compared exactly.
- **Qualification — latency evidence — fixed 2026-12-07:** `tests/e2e/latency.spec.ts` measured only "changed DOM text in an animation callback with the economics inspector open". The handbook asks for first-painted-frame timing separately, Compare open, a continuous drag and a saved final value. `latency.spec.ts:161` now does all four and prints hardware, p50/p95/max and overruns.
- **Release record repair — fixed 2026-12-07:** there was no machine-readable receipt. `infra/ci/receipt.mjs` now writes `docs/v4/gate-receipt.json` (commit, working-input digest, dirty flag, counts, browser and build identity, elapsed time, p50/p95/max, known omissions) as the last step of the gate, and it is linked from `STATE.md` and `docs/v3/STATUS.md`.

## §3 The learner's workflow and screen design

- **Three entry points — fixed 2026-12-07:** the catalog was one searchable list plus "use my source" and "one word". `domain/entryRoutes.ts` now carries the three routes, each with its own first prompt and hint, and `packsForRoute` splits the catalogue into internal service (completed units) and priced work (contribution) so "profit" is never the default purpose. The role route puts the source form above the cards. Regressions: `web/tests/unit/entryRoutes.test.ts` (3) and `tests/e2e/entry-routes.spec.ts`.
- **"Trace one case" view — fixed 2026-12-07:** the inspector offered how-it-works, inputs, evidence and practice, with no ordered work trail. `domain/trace.ts` now reads the volume route in work order and `panels/TracePanel.tsx` renders it: request, each step with its owner, artifacts, pool, release gate and reviewer, attached evidence with its review state, the outcome, who can release it, and a list of everything the route cannot answer. It is reachable from the selected card (`#trace-selected`) and from the branch bar (`#open-trace`). Regressions: `web/tests/unit/trace.test.ts` (5) and `tests/e2e/trace.spec.ts` (3).
- **Return visit — fixed 2026-12-07:** "What changed since your last test?" had no implementation. `domain/returnVisit.ts` reads the field trial (frozen prediction, observation, operator verdict) and the decision run it was declared against, recomputes the same two branches as they are now, and reports whether the recommendation moved. `panels/ReturnVisitPanel.tsx` renders it from `#open-return`; the old prediction is never rewritten. Regressions: `web/tests/unit/returnVisit.test.ts` (6) and the second journey in `tests/e2e/trial.spec.ts`.
- **Case brief — fixed 2026-12-07:** the brief carried only industry, decision, unit, beneficiary, owner and metric. Artifact, exception, rival, reversing observation and limitations existed in the pack and were dropped at instantiation. `PackRef` now carries them, the brief shows them under "Case contract", and `packs.test.ts` asserts they survive.
- **Accessibility and recovery — the required journey now exists 2026-12-07:** `hold.spec.ts` reaches the AP case **by keyboard only** at 1366×768 (tabbing from the document, through the Cases button, into the catalog), moves the volume under capacity with the arrow keys, holds the release gate, and asserts that nothing pretends to be known: `Unknown` status, `unknown` feasible count, a trace gate marked `data-state="unknown"` reading "Undecided", a held step, and an unverified list naming the missing price, the undecided gate and the absent releaser. At 900 px the same hold survives and the export prints `unknown` rather than `CAD 0`. Open: a single journey that completes a whole session keyboard-only at both widths.
- **Status announcements — fixed 2026-12-07:** the range slider announced its result but the precise volume field and the save chip were silent. The field announces through the same `#result-announcement` live region (produced after the state settles, not from the render still on screen), and `#save-state` is now a `role="status"` `aria-live="polite"` region. Regression: `hold.spec.ts`.

## §4 Application architecture and data contracts

- **Frozen run inputs — fixed 2026-12-07:** `decision_runs` stored branch ids and revisions but not the graphs, so one later save destroyed what the run was evaluated on. Schema 5 adds both canonical snapshots, the contract, the case set, the evidence manifest, an input fingerprint and a policy version; `test_decision_runs.py` saves over the branch and re-reads the run.
- **Comparison eligibility — fixed 2026-12-07:** `compareEligibility` checked currency, requested volume, perspective, deadline and cohort only. Unit of work, observation period, committed load and quality floor were editable and unread, and the table printed a headline delta for pairs whose contract terms differed. All four are now part of eligibility, and the delta column is suppressed when the pair is not comparable.
- **Decision-run request — fixed 2026-12-07:** the endpoint now accepts and stores the contract, case set and evidence manifest; the Compare panel sends them. The fingerprint is semantic: card positions and revision numbers are excluded, so a dragged card or a re-save is the same comparison, and the regression asserts both directions.
- **Outcome definition — fixed 2026-12-07:** the handbook's eligibility list names "outcome definition" and no card carried one, so two branches could disagree about what "the result" meant while still printing a delta. The demand card now has an `outcomeDefinition` field (inspector control `#field-outcome-definition`, accepted by `graph.py`), eligibility compares it, the comparison table shows it, and `compare.test.ts` asserts that a differing definition suppresses the delta.
- **Unnamed contract terms — accepted:** two graphs that both omit a unit of work count as having a common contract, so their delta is still printed. Requiring every term to be named would make every shelf and accounting comparison ineligible, including the existing regression floor. The delta is suppressed as soon as one side names a term the other does not.
- **Fork idempotency — fixed 2026-12-07:** a retried fork with the same child id answered 409 `exists`. It now returns the child the first attempt created (marked `replayed`) when the parent and base revision match, and still answers 409 when the same id belongs to a different parent. Regression: `test_persistence.py::test_a_retried_fork_returns_the_child_it_created`. Handbook 9 asks that "a successful retry can return the original outcome".
- **Claim reviewer — fixed 2026-12-07:** an evidence card carried subject, period, units, eligibility, direction, source version and locator but no reviewer. `reviewer` is now a stored field with an inspector control.
- **Large import — streaming and cancellation fixed 2026-12-07; the rest open:** the whole file travelled as one JSON string capped at 5 MB with no staging, id or cancel. Schema 6 adds `import_staging` (id, blueprint, path, bytes, digest, state) and three routes: `POST /api/blueprints/{id}/imports/stage` streams the body into a bounded staging file and answers with the id, size and digest; `GET /api/imports/staged/{id}` reads the receipt; `DELETE /api/imports/staged/{id}` removes the file and marks the row cancelled, leaving the branch at revision 0. Regressions: `test_routes.py` (a 2,000-row stream, a cancel that deletes the file, an empty and an unknown id). Preview and commit now read the staged file, schema 7 adds `case_events`, and a preview reports the counts the handbook asks for. The panel's **Or stream a file** control now uses that path: choosing a file stages it (the receipt names bytes and digest, and says nothing is parsed yet), the header is read from the file's first bytes so the mapping stays a choice, preview and accept call the staged routes, and a committed import clears its staging. Regressions: `staged-import.spec.ts` plus the existing JSON-path `import.spec.ts`. Still open: role-aware events.
- **Case events — fixed 2026-12-07; claim dependencies remain open:** schema 7 adds `case_events` (batch, case key, event identity, activity, recorded timestamp, lifecycle, role, row locator, ordering certainty), written once at commit; the preview reports imported / excluded / unresolved / quarantined / distinct / open / exception counts; and one case's trace can be read back with its ties and unknown ordering stated. `role` is not mapped yet, and there is no claim-dependency record.

## §5 Real records, provenance and worked import

- **Import algorithm — open (partial):** the frozen source, case-key approval, deliberate normalisation, per-row quarantine and idempotent receipt exist. The coverage counts (unresolved, open, exception), the observed trace, the repeated-activity annotation and the claim preview do not.
- **Real UCI workbook — open (external):** the fixture reproduces the 536365 basket shape (1 invoice, 7 lines, 40 units, GBP 139.12) and says so; the original file is not in this workspace.

## §6 Deconstruction, diagnosis and reconstruction

- **Deconstruct artifacts — open:** a proposed step carries a title, actor and tag. `artifactIn`/`artifactOut` are not produced or hydrated, so the artifact trail the handbook asks for is absent, as are the context-edge meanings and the per-step "what remains unverified".
- **Change operators — the six are named and enforced 2026-12-07; before/after and rollback are still open:** the packs carried a typed `ProposedChange` with no operator and no test enumerated the set. `web/src/domain/operators.ts` now names the handbook's six — collect information earlier, standardize an artifact, batch compatible work, assist and review, change ownership, change the offer — each with its candidate edit and its mandatory countercase. `ProposedChange.operator` is required rather than optional, every pack proposal names one, and `validatePack` refuses a proposal whose operator is missing or invented. Regression: `web/tests/unit/operators.test.ts` (the six, the lookup, every pack proposal, and a pack that renames an operator failing validation). The re-wire action now carries the operator too (`RewireOut.operator`, a six-value literal; the fixture names the one its edits perform), and the preview shows **Operator** and **Countercase it must answer** (`#rewire-operator`, `#rewire-countercase`, asserted in `preview.spec.ts`). The action now carries the rest of the named parts — `before`, `after`, `burden`, `guard`, `evidence_requirement`, `rollback` — and the preview renders them as a definition list (`#rewire-change`, asserted in `preview.spec.ts`), so an operation shows before/after, its implementation burden, the guard it touches, the evidence it needs and how to undo it. Still free text: the catalogue's own `ProposedChange` records only owner, conditions and anticipated failure, and "responsible person" is the owner field rather than a distinct approver.
- **Diagnostics — open (partial):** pool overload and gate veto are computed. Long observed wait versus touch time and reopening counts cannot be computed because no event times are stored.
- **Ranking — fixed 2026-12-07:** `evaluateCandidate` supported only weekly contribution and review minutes, so an internal-service case whose contract is throughput could not be ranked at all — the acceptance row "the AP example loses at 42, ties at 45, wins at 48" was unreachable. `throughput` is now a metric end to end (selector, schema, panel), the panel defaults to the pack's own metric, and `evaluateCandidate.test.ts` plus a browser journey assert the 15/14/15/16 sequence and the unknown-approval suppression.
- **Per-pool exchange — fixed 2026-12-07:** Compare reported one "operator minutes" figure from `pools[0]`, so the AP case's added reviewer minutes never appeared. The table now has one row per pool with its own delta.
- **Scenario cases — open:** the sensitivity row is still ±2 around the request; the stored candidate cases are three volume strings, so availability, accuracy or returns cannot be varied.

## §7 Industry playbooks

- **Pack admission — fixed 2026-12-07:** `validatePack` accepted an empty examples or alternatives list. It now requires an ordinary case, an exception or hold case, a losing redesign and an explicit `limitations` sentence, which every pack now declares ("Not modeled: …").
- **Retail economics — fixed 2026-12-07:** the retail contribution used only the selling price, coordinator labour and one fixed weekly cost, while its own limitation named four missing charges. The economics card now has `variableCentsPerUnit` (inspector `#field-variable-cents`, charged in the engine per served unit, with an explicit null meaning unknown rather than zero), and the retail pack charges **CAD 29.00 per paid order** for the supplier charge, carrier fee, refund allowance and acquisition spend — as one line, and the limitation says so. The honest number is uncomfortable and was kept: at 12 orders the modeled week is **−CAD 66**, not +CAD 282. The old figure was arithmetically right and economically wrong; the pack now prints the deficit, and its limitation names what would move it. Regressions: `simulate.test.mjs` (the charge, a charge above the price, and an explicit null), `packs.test.ts` and `library.spec.ts` (both updated with the arithmetic shown).
- **BPI 2019 event-log exercise — open (deferred):** there is no XES reader, composite document+item case key, tie marker, seeded split or trace presenter. Handbook 204 itself allows CSV first and XES "after obtaining real examples", so this is recorded rather than claimed.
- **Playbook artifacts — AP memo fixed 2026-12-07; the rest open:** the AP case named "a dated disposition memo" and produced none. The economics card now carries a structured `exceptionRegister` (case key, duplicate candidate, receipt reference, amount and currency, path, verifier, decision date, outcome), `domain/register.ts` summarizes it (counts, money by currency, unresolved age, the ambiguous pair, and a released duplicate as a stop condition), and the export panel has a third document, **Disposition memo**, that prints the decision, the register, an ordinary case, the ambiguous pair, the stop conditions and what remains unverified. Regressions: `register.test.ts` (6), `documents.test.ts` (3 new), `disposition.spec.ts`. The register is branch data, so a case is added in the **Register** panel (`#open-register`): it saves, forks, survives a reload and reaches the memo without a second entry path.

The presales matrix revision is now named rather than implied: the gate condition reads
"matrix v4.2 (effective 2026-10-17) is the revision in force on the decision date" and the claim's
period carries the same revision instead of "current policy", so a later reader can compare it with
the matrix actually in force. Regression: `packs.test.ts` (a pack release that drops the revision
fails).

## §8 Learning, field experience and evaluation

- **Transfer families — far transfer fixed 2026-12-07:** mechanism and near transfer existed; far transfer did not. `domain/farTransfer.ts` carries four catalogue cases (invoice exceptions, freight loads, measured openings, reseller configurations) that restate the same shared-release-pool structure in another sector's vocabulary, ask what carries over and which input must be remeasured locally, and key both answers from the engine. It is the fourth practice family, so the drill, the server contract and the attempt record all accept it. Regressions: `web/tests/unit/farTransfer.test.ts` (5) and `tests/e2e/far-transfer.spec.ts`.
- **Hint before submission — open (minor):** the Hint button still prints both expected answers before the attempt is recorded.
- **Alias-tolerant scoring — fixed 2026-12-07:** keys compared lowercased display labels, so a synonym scored zero. Scoring now normalises punctuation and typographic quotes, accepts a pure-number key with a label around it ("14 cases" earns "14", while "140" and "13 or 14" do not), and honours declared per-item aliases (`aliasesA`/`aliasesB`), with the justified-hold rule unchanged. Undeclared synonyms still fail — a looser test would accept wrong answers. Regressions: `mastery.test.ts` (17).
- **Delayed return and confidence — open:** no later-session item, no confidence or explanation capture, no permitted-facts snapshot per attempt. Human-gated in practice, but the record shape is missing.
- **Field-trial controls — history and comparison fixed 2026-12-07; the rest open:** schema 8 adds `trial_observations`; every amendment is appended with its date and the verdict it carried, the trial keeps one current observation for its receipt, and the panel shows **Predicted / Observed / Verdict** plus the dated history (`#trial-compare-<id>`, `#trial-history-<id>`). The prediction never moves. Regressions: `test_routes.py` (two amendments, both kept in order) and `trial.spec.ts`. Still open: the approver, stopper, period, exception handling and rollback fields.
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

---

## 2026-12-08 — the corrections applied after the independent verification

The review above was the input to a second round. Each item below is now closed
with a regression through its normal entry point; where the review found the
claim already false, the entry is corrected rather than removed.

**§2 corrections**

- **P1 units — now also covers a money rate.** `parseUnit` read "48 CAD/hour" as
  an hour and returned 172800 occupied seconds. A rate is its own dimension and
  every field refuses it. Regression: `fieldlog.test.ts` (five phrasings).
- **P1 gate conflicts — the delivery window is no longer resolved by an approval.**
  A recorded `delivery_window: pass` released work whose buyer deadline was never
  stated; the same graph without the card said "unknown". The gate now stays
  unknown with a `delivery_window_unrecorded` diagnostic. Regression:
  `project.test.ts`.
- **P1 restricted facts — the memo no longer prints the register.** The AP
  disposition memo printed invoice values and verifier names while the same page
  withheld its modeled figures. Register amounts now follow the same permission
  decision. Regression: `documents.test.ts`.
- **P1 hydrate retention — money, deadlines and gates are cleared.** A new
  industry inherited the previous one's price, fixed cost and approvals. The
  relabel now leaves them unresolved and reports which numbers a retained card
  kept. Regression: `hydrate.test.ts`.
- **P2 currency — the entry path no longer re-derives it.** `FieldLogDrawer`
  repeated the economics-card lookup instead of calling `branchCurrency`.
- **P2 shortlist — confidence is reported as its own axis** (see §9 item 5) and
  the missing-input transfer key now names the field that changed.
- **Qualification — latency** still samples the painted frame after the DOM
  commit, so it remains a lower bound; recorded here, not fixed.

**§4/§5 data contracts**

- **`claim_dependencies` exists.** Schema 9, migration 009, store, three routes,
  a v1-notebook preservation test, and outward blockers that name every fact a
  private or unknown parent blocks.
- **A claim's row can be reopened.** The import panel reopens a case: its rows,
  their exact line text, the source title and version, and the ordering
  certainty. This also exposed a real defect: case-event ids were hashed from the
  row alone, so importing the same file into a second project silently dropped
  every event. Ids are now per import.

**§7/§8/§9**

- **Every pack states when it stops.** `ScenarioPack.stopCondition` is required
  and admission refuses a pack without one.
- **The live trial names its controls.** Schema 10 adds approver, stopper, period,
  exception handling and rollback; a live trial without them is refused.
- **A practice case records what the learner saw.** `domain/practiceCase.ts`
  carries the frozen branch, the one changed constraint, the visible and withheld
  facts with reasons, and the key's authority. Schema 11 adds confidence and the
  explanation, captured before the answer is revealed.
- **Near transfer exists** as its own family: same sector, one changed fact, and
  the second mark is earned only by naming that fact.
- **The 4/5 rubric exists** and is kept separate from practice mastery: four of
  five without the binding constraint is not a pass.
- **The field protocol is runnable**: a panel walks the seven steps, refuses to
  score an unfinished session, and keeps the commercial outcome on its own line.
- **Confidence of the inputs is its own axis** beside the verdict, and a
  permission change now invalidates a stored comparison.
- **The whole session runs on the keyboard** at 1366×768 and 900 px.

**Release record.** `receipt.mjs` decides its result from the gate's exit code and
any recorded failure, writes no publishable receipt on a failed run, and records
the dirty basis and credential state it used. Eight contract tests in
`infra/ci/receipt.test.mjs` fail on the previous script.
