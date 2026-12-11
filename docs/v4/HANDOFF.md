# AXIOM handoff — handbook 2026-12-06 → implementation sequence

Source: `AXIOM-Product-and-Implementation-Handbook.md` (6 December 2026), sections 2–9.
Baseline: branch `v3` at `0d902bb` plus the uncommitted fix-pass tree.

The handbook is an engineering handoff: section 2 lists corrections, section 9 lists the
build order. This file is the task list. One item at a time, each with a regression through
its normal entry point. `docs/v4/PROGRESS.md` carries the measured state; `STATE.md` carries
the loop state and the release receipt; `docs/v4/2026-12-07_DRIFT_REPORT.md` lists what is
still divergent.

## 1 · Stabilize the decision boundary — done

| Finding | Fix | Regression |
|---|---|---|
| P1 units | `domain/units.ts` is the only conversion; days stay elapsed; cents stay cents; currency must match the branch | `fieldlog.test.ts` (7), `boundary.spec.ts` #1–2 |
| P1 restricted facts | `domain/permittedFacts.ts`; one permission decision before any artifact; provider packets drop lineage fields server-side | `documents.test.ts`, `boundary.spec.ts` #3, `test_actions.py` |
| P1 stale accept | preview freezes graph + revision; `prepareCandidate` builds one complete candidate; `forkPrepared` sends it in one CAS transaction | `preview.spec.ts`, `boundary.spec.ts` #4 |
| P1 incomparable dominance | `compareEligibility` + `dominance` returns left/right/tie/tradeoff/undetermined; contract terms (unit of work, period, committed load, quality floor) are part of eligibility and the delta column is suppressed when the pair is not comparable | `compare.test.ts` (11), `boundary.spec.ts` #5 |
| P1 duplicate gate ids | order-independent conservative merge + diagnostic | `project.test.ts` |
| P1 positional hydrate | explicit retained-entity mapping; new operations start from nulls | `web/tests/unit/hydrate.test.ts`, `tests/e2e/boundary.spec.ts` #7 |
| P2 currency on the canvas | `canvas/Card.tsx` reads `branchCurrency`, not a literal `CAD` | `library.spec.ts` USD journey |
| P2 shortlist evidence | decisive-claim picker writes `requiredClaimIds`; Ready only claims a reviewed claim when one is named | `opportunity.spec.ts` claim journey |
| P2 shortlist staleness | a stored verdict is bound to the revisions it used; a later edit demotes it | `opportunity.spec.ts` throughput journey |
| P2 handoff authority | approver = owner, else the step's gate reviewer, else "unassigned"; any justified hold scores | `mastery.test.ts` (14), `drill.spec.ts` transfer |
| Qualification latency | traced run: Compare open, DOM commit vs first painted frame, continuous drag, saved value | `latency.spec.ts` (2) |
| Release record repair | `infra/ci/receipt.mjs` writes `docs/v4/gate-receipt.json` as the last gate step | the gate itself |

Section 2's elapsed-time item is closed: `elapsedDays` is its own field, with its own unit
dimension and a Field Log input (`fieldlog.test.ts` 9, `boundary.spec.ts` #8).

A v1-anchored claim now reopens after a second version exists (`#open-claim-source`,
`evidence-versions.spec.ts`), so section 2's evidence-trace check is closed too.

Section 2's per-field import permission now has its veto rule: `Mapping.column_scopes`, where a
file ships only when every named column is cleared. Span-level masking is still open.

## 2 · Publish a pack contract — done

`web/src/domain/packs/manifest.ts` (typed, validated), `instantiate.ts` (pack-local ids →
editable graph, remapped), `index.ts` (searchable registry), and the `seedFor` compatibility
adapter in `web/src/domain/seeds.ts`.
`validatePack` now also requires an ordinary case, an exception or hold case, a losing
redesign and an explicit `limitations` sentence. `PackRef` carries artifact, exception,
rival, reversing observation and limits, so the workbench brief shows the whole contract.

## 3 · Trace one case — done (2026-12-07)

`domain/trace.ts` is a pure selector over the same nodes and wires the engine
projects, so the trace cannot disagree with the score about which steps exist. It
returns the request, the ordered steps with owner, artifact in/out, pool, gates and
reviewer, the attached evidence with its review state, the outcome, the accountable
release and the list of what remains unverified. `panels/TracePanel.tsx` renders it
and the workbench reaches it from the selected card and from the branch bar.
Regressions: `web/tests/unit/trace.test.ts` (5), `tests/e2e/trace.spec.ts` (3).

## 3f · AP exception register and disposition memo — done (2026-12-07)

The economics card carries a structured `exceptionRegister`; `domain/register.ts` summarizes it
(counts, money by currency, unresolved age, the ambiguous pair, and a released duplicate as a
stop condition); the export panel has a third document that prints the decision, the register,
an ordinary case, the ambiguous pair, the stop conditions and what remains unverified.
Regressions: `web/tests/unit/register.test.ts` (6), `web/tests/unit/documents.test.ts` (3 new),
`tests/e2e/disposition.spec.ts`, `tests/e2e/register.spec.ts`. The register is branch data: the
**Register** panel adds and removes cases, and the same rows save, fork, reload and print.

## 3e · Three entry points — done (2026-12-07)

`domain/entryRoutes.ts` carries "Study a role", "Improve an operation" and "Examine an
opportunity", each with its own first prompt and hint. `packsForRoute` splits the catalogue
into internal service (completed units) and priced work (contribution), so a commercial case is
never the default; the role route puts the source form above the cards. Regressions:
`web/tests/unit/entryRoutes.test.ts` (3), `tests/e2e/entry-routes.spec.ts`.

## 3d · Far transfer — done (2026-12-07)

`domain/farTransfer.ts` is the fourth practice family: four catalogue cases (invoice exceptions,
freight loads, measured openings, reseller configurations) restate the same shared-release-pool
structure in another sector's vocabulary, name what carries over and the input that must be
remeasured locally, and key both answers from the engine. `DrillArgs`/`DrillOut` accept the
family, and the fixture lead-in has one. Regressions: `web/tests/unit/farTransfer.test.ts` (5),
`tests/e2e/far-transfer.spec.ts`.

## 3c · Return visit — done (2026-12-07)

`domain/returnVisit.ts` answers "what changed since your last test?" from two records that
already exist: the field trial (prediction, observation, verdict) and the frozen run it was
declared against. It recomputes the same two branches as they are now and compares that verdict
with the frozen one, so a corrected belief is visible and the old prediction is never rewritten.
`panels/ReturnVisitPanel.tsx` renders it from `#open-return`. Regressions:
`web/tests/unit/returnVisit.test.ts` (6), `tests/e2e/trial.spec.ts` (2).

## 3b · Scenario library — done

`panels/ScenarioLibrary.tsx`, searchable by business problem, the chosen sector carried
through predictions and examples, active-case predictions (`domain/predict.ts`), branch
currency resolved from the contract on every input surface. Regressions: `packs.test.ts`
(11, including the handbook's AP fixture with both pool loads), `library.spec.ts` (2).

## 4a · Streaming import staging — done (2026-12-07)

Schema 6 adds `import_staging`; `POST /api/blueprints/{id}/imports/stage` streams the body into
a bounded staging file (64 MB cap enforced while writing), `GET /api/blueprints/{blueprint_id}/imports/staged/{id}` returns
the receipt, and `DELETE /api/blueprints/{blueprint_id}/imports/staged/{id}` removes the file and marks it cancelled without
touching the branch. Regressions: `api/tests/test_routes.py` (2,000-row stream, cancel, empty,
unknown). Preview and commit read the staged file; schema 7 adds `case_events` written once per imported
row (activity, recorded time, lifecycle, row locator and ordering certainty, with ties stated rather
than resolved by row order); a preview reports imported / excluded / unresolved / quarantined /
distinct / open / exception counts; and `GET /api/blueprints/{id}/imports/trace/{case_key}` returns
the observed trace. Still open: the UI upload path and a mapped `role` column.

## 4 · Import preview and evidence review — done (CSV)

`api/axiom/imports/` (mapping, CSV reader, idempotent batches), `panels/ImportReview.tsx`,
one bound span per action (the server accepts up to three, `actions.MAX_EXCERPTS`). UCI golden
counts reconcile on the fixture.

Open: the reader buffers the whole file in memory (`imports/csv_reader.py`) with a 5 MB cap and
no staging id or cancel endpoint (`routes.py` import routes); the preview reports totals and
case rollups, not the resolved/open/exception cohorts (`imports/mapping.py`); there is no
`case_events` table, so no observed trace and no row-level claim preview; there is no XES
reader. Files to add: `api/axiom/imports/case_events.py`, migration `006_case_events.sql`, a
`tests/e2e/import-trace.spec.ts`.

## 5 · Freeze and compare runs — done

`web/src/domain/evaluateCandidate.ts` (§6.5 selector) with contribution, review minutes
**and throughput**; `decision_runs` persistence that now stores both canonical snapshots, the
contract, the case set, the evidence manifest, an input fingerprint and a policy version
(schema 5, `api/axiom/migrations/005_run_inputs.sql`); shortlist status from evidence and
recomputation rather than typed signs; a stale verdict demoted. Regression:
`web/tests/unit/evaluateCandidate.test.ts` (10), `api/tests/test_decision_runs.py` (5),
`tests/e2e/opportunity.spec.ts` (3), `tests/e2e/fork.spec.ts`.

## 6 · Close the experience loop — done (basic)

`panels/FieldTrialPanel.tsx`, trial records (schema 4), deterministic case-based transfer
keys.

Closed since: the return visit (`domain/returnVisit.ts`), observation history (schema 8
`trial_observations`, appended per amendment), the predicted-versus-observed line, and far
transfer (`domain/farTransfer.ts`, the fourth practice family).

Open: the approver, stopper, period, exception handling and rollback fields on `TrialIn`
(`api/axiom/routes.py`).

## 7 · Expand across industries — done for the graphs and contracts

The other six playbooks through the same manifest and per-pack tests, each with an ordinary
case, a hold or exception, a rival, a losing redesign and a declared limitation. Regression:
`web/tests/unit/packs.test.ts` (12, including the handbook hand calculation), and
`tests/e2e/cross-industry.spec.ts` as the only browser proof of a four-industry session.

Closed since: the AP exception register and the one-page disposition memo (schema 5 register on
the economics card, the **Register** panel, and a third document kind), and the presales matrix
revision (the gate and the claim both name "v4.2, effective 2026-10-17" instead of "current
policy").

Open: the retail pack's supplier, carrier, refund and acquisition costs. Its limitation is
printed in the case brief instead of living in a comment.

## 8 · Qualify assisted intelligence — partial

Reviewed retrieval (`api/axiom/retrieval.py`), held-out evaluation fixtures
(`fixtures/evaluation/held_out.json`, `api/tests/test_evaluation.py`) and a usage ledger
(`GET /api/usage`). Done-when for a hosted release: a key is present, the ledger reports
model-specific rates and settled charges rather than reservations
(`api/axiom/actions.py`), and a public-data smoke runs under explicit authorization. None of
that is measurable here, so the release contract stays the fixture provider.

## Non-negotiable rules

- The engine stays the arithmetic authority; the model never writes a number.
- An unknown stays unknown; a restricted fact never leaves the machine.
- Every comparison is eligibility-tested before a verdict.
- No new durable entity without a migration and a preservation test.
