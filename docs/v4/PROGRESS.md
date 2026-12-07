# AXIOM v4 — progress against the handbook handoff

**Round:** 7 December 2026 · **Baseline:** `v3` @ `0d902bb` + fix-pass tree.
**Method:** one sequence item at a time, each with a regression through its normal entry point,
then the full gate. The authoritative numbers live in `docs/v4/gate-receipt.json`.

| Item | State | Evidence |
|---|---|---|
| 1 · Decision boundary | **done** | P1 units, restricted facts, stale accept, dominance, gate merge, hydrate retention; plus the 2026-12-07 P2 items: canvas currency, decisive claims, stale verdicts, handoff authority; `boundary.spec.ts` (7), unit suites |
| 2 · Pack contract | **done** | `domain/packs/{manifest,instantiate,index}.ts`, `data/build.ts`, `packs.test.ts` (12); admission requires an ordinary case, a hold, a losing redesign and declared limits |
| 3 · Trace one case | **done** | `domain/trace.ts`, `panels/TracePanel.tsx`, entry from the selected card and the branch bar; `trace.test.ts` (5), `trace.spec.ts` (3) |
| 3f · AP register + memo | **done** | `domain/register.ts`, `exceptionRegister` on the economics card, the Register panel (`#open-register`), a third document kind; `register.test.ts` (6), `documents.test.ts` (16), `disposition.spec.ts`, `register.spec.ts` |
| 3e · Three entry points | **done** | `domain/entryRoutes.ts` + the library's route selector; `entryRoutes.test.ts` (3), `entry-routes.spec.ts` |
| 3d · Far transfer | **done** | `domain/farTransfer.ts`, the fourth practice family; `farTransfer.test.ts` (5), `far-transfer.spec.ts` |
| 3c · Return visit | **done** | `domain/returnVisit.ts`, `panels/ReturnVisitPanel.tsx`, frozen prediction vs observation vs the recomputed answer; `returnVisit.test.ts` (6), `trial.spec.ts` (2) |
| 3b · Scenario library | **done** | `panels/ScenarioLibrary.tsx`, case brief with the whole case contract, `domain/predict.ts`, `branchCurrency`; `library.spec.ts` (2), `cross-industry.spec.ts` (1) |
| 4 · Import + evidence spans | **done** (CSV) | `api/axiom/imports/`, schema 2, `panels/ImportReview.tsx`, bookmarked spans in AI actions; `test_imports.py` (8), `import.spec.ts` (2), `boundary.spec.ts` #6 |
| 5 · Evaluate + frozen runs | **done** | `domain/evaluateCandidate.ts` (contribution, minutes, throughput), schema 3 + schema 5 run inputs, Compare "Freeze"; `evaluateCandidate.test.ts` (10), `test_decision_runs.py` (5), `opportunity.spec.ts` (3), `fork.spec.ts` |
| 6 · Field trial loop | **done** (basic) | schema 4 `trials`, `panels/FieldTrialPanel.tsx`, case-specific transfer key; `test_trials.py` (3), `trial.spec.ts` (1) |
| 7 · Eight playbooks | **done** | eight packs through the same manifest; per-pack engine test, pool loads, case contract and declared limits |
| 8 · Assisted intelligence | **partial** | deterministic packet retrieval (`api/axiom/retrieval.py`), held-out evaluation (`fixtures/evaluation/held_out.json`), `/api/usage` ledger with real-cost settlement, and an OpenCode Go adapter (`api/axiom/llm.py`, `api/tests/test_llm.py`). Live smoke on 2026-12-07 validated all five actions on `deepseek-v4.1-flash` at `reasoning_effort: max` (`docs/v4/LIVE-PROVIDER.md`). A hosted release default is still not enabled. |

## Numbers (measured, 2026-12-07)

- Gate: **CI OK** — 17 engine, **102 Python** (+21 subtests, 8 of them the provider seam),
  **112 web unit**, **66 browser journeys**, production build 690.9 kB (206.6 kB gzip),
  elapsed 122 s. The digest, counts and latency figures are in `docs/v4/gate-receipt.json`,
  which the gate rewrites every run.
- 40-node marked edits: p95 **17.6 ms** (limit 50).
- Traced run, Compare open: first painted frame p95 18.1 ms, **0 overruns**; continuous drag
  painted p95 7.3 ms; the final drag value survives reload.
- Added 2026-12-07: 1 browser journey family (cross-industry), 1 traced latency journey,
  2 shortlist journeys, 3 shortlist/selection unit suites, 3 decision-run unit tests,
  1 pack fixture suite, the schema-5 migration and the gate receipt.

## Deliberate limits (recorded, not hidden)

- The real UCI workbook is not in this workspace; the fixture reproduces its basket shape
  (7 lines, 40 units, GBP 139.12) and says so. The real-file check stays external.
- A hosted provider has never run here. Item 8 measures fixture behaviour and the ledger;
  it does not claim a live spend guarantee.
- M9/T20–T21 (real posting, human answer) remain human-gated, as do the usability and
  field-usefulness records.
- Field trials store one observation; repeated amendments keep one current text plus a verdict.
- `docs/v4/2026-12-07_DRIFT_REPORT.md` carries the open divergence by handbook section.
