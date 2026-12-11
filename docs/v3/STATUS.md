# AXIOM v3 - status

> **Current release receipt:** `docs/v4/gate-receipt.json`, written by the gate itself
> (`infra/ci/receipt.mjs`). It records the code commit, the working-input digest, the dirty
> flag, every test count, the browser and build identity, the elapsed time and the latency
> percentiles for the current run, plus the known omissions.
>
> **This table is the historical v3 record** and is preserved as written. The numbers below
> belong to the 2026-12-05 v3 release and are not the current gate; `STATE.md` and
> `docs/v4/PROGRESS.md` carry the current round.

**Updated:** 2026-12-05 (phase 8 + EGM gap-closure pass)
**Branch:** `v3` (v2 preserved at tag `v2-final`, commit `740c744`)
**Spec:** `docs/v3/AXIOM-v3-Handbook.md` Ã‚Â· **Map:** `MIGRATION_MAP.md` Ã‚Â· **Work:** `BACKLOG.md`
**EGM record:** `docs/v3/DRIFT_REPORT.md`, `docs/v3/egm/`, `egm_lite_checklist.md`

## Now

**M1-M8 are closed. M9 (T20-T21) is human-gated and deliberately open.** The machine-verifiable
gate is green: 65 Python tests, 65 web unit tests, 31 browser journeys, 17 engine tests,
a 40-node visible p95 of 17.50 ms with the economics Inspector mounted (31.20 ms under
concurrent load) and one printed page per document in both paper sizes.
The 2026-12-05 handbook audit's machine-verifiable findings are closed in the v3 tranches:
Deconstruct hydrates the accepted draft into cards and edges, the five-action boundary enforces
its packet, schema, privacy and budget, evidence keeps its source anchor and a contradiction
reopens it, the documents carry the branch, the offer, the claim decisions and the money split,
the shortlist carries its contract and dominance, the graph has undo, pool diagnostics, gate
provenance, a resource wire that wins over the field, labelled context wires, discriminated
card variants and per-field units/claim references, compare carries a node/field diff with a
cohort gate, owners and open assumptions, the decision driver names the unresolved input, the
assist-with-review preset is a child branch, and the display nits are closed (separate print
layouts, route-toggle by family, recents order, precision rejection, committed-result
announcement, Battle Card fallback priority, start scripts).
Only the genuinely human or key-gated items remain open: M9/T20-T21, the hosted provider and
other-hardware measurement. The next step is a real six-hour rehearsal by a person; see
`REHEARSAL.md`.

## Environment (measured, not assumed)

| Thing | Value | Handbook requirement |
|---|---|---|
| Node | 24.15.0 | Node 24 |
| pnpm | 12.15.0 (via corepack; not on PATH) | - |
| Python (api/.venv) | 3.12.14 | 3.11+ |
| SQLite | 3.53.1 | 3.38+ |
| FastAPI / Pydantic / uvicorn / httpx | 0.121.2 / 2.12.4 / 0.42.0 / 0.28.1 | FastAPI, Pydantic 2 |
| Playwright / Chromium | 1.65.1 / installed | one desktop browser |

## Gate results (measured)

`bash infra/ci/verify.sh` prints **CI OK** from a clean run:

| Stage | Result |
|---|---|
| Node reference engine (`simulate` + quote desk) | **17 passed, 0 failed** |
| Python (storage, grounding, routes, persistence, actions, privacy, backup, restore) | **65 passed**, 21 subtests passed |
| Web typecheck | clean |
| Web unit (projection, connections, focus, state, format, compare, mastery, field log, documents, hydrate, presets) | **65 passed** |
| Web build | 86 modules, `web/dist` produced |
| Browser journeys + print proof | **31 passed** |
| 40-node visible input-to-result | p50 **16.60 ms**, p95 **17.50 ms**, n=100 (31.20 ms under concurrent load) |
| Print counts | interview and pilot: **1 page** Letter and A4 |

Reference benchmark on this laptop: Node 24.15.0, p50 **0.059 ms**, p95 **0.123 ms**,
p99 **0.208 ms** for two branches x 30 steps x 1,000 edits.

## Tickets

| Milestone | Tickets | State |
|---|---|---|
| M1 First usable case | T01-T03 | **closed** |
| M2 Editable simulator | T04-T05 | **closed** |
| M3 Durable evidence | T06-T07 | **closed** |
| M4 Practice and proposal | T08-T10 | **closed** |
| M5 Manual edition | T11-T12 | **closed** |
| M6 First live draft | T13-T14 | **closed** (fixture mode) |
| M7 Five actions | T15-T17 | **closed** (fixture mode) |
| M8 Personal release | T18-T19 | **closed** |
| M9 First real day | T20-T21 | **human-gated, not run** |

## What exists

- `web/` - React 19 + Vite 7 + React Flow 12 + Zustand; the six-card seed, typed handles,
  inspector editing, four-tab drawer (How it works / Inputs / Evidence / Practice), typed
  connection validator, add/remove card and wire, one-hop focus, business/role/workflow lens,
  route toggle, slider, masked prediction, score bar with binding pool, print sheet, save
  state/conflict banner, Source and Field Log drawers.
- `web/src/domain/mastery.ts` - capacity, accountable handoff and missing-input items; two
  distinct current unaided 2/2 attempts across mechanism and transfer.
- `web/src/domain/compare.ts` - comparison plus low/base/high sampled sensitivity; headline
  delta only when currency, cohort, perspective and buyer deadline match.
- `web/src/domain/documents.ts` - both one-page selectors, revision and LOCAL DRAFT labels,
  private-evidence redaction, and the selected evidence/questions section.
- `web/src/api/client.ts` - the wire client; `domain/snapshot.ts` is the only graph serializer.
- `api/axiom/` - FastAPI factory, config, SQLite connection/backup, handbook schema, strict
  graph validation, blueprint/branch/source/log/drill store, quote anchoring, loopback and
  mutation-origin guard, five action routes with fixture/template origin and budget ledger.
- `api/axiom/actions.py` - private sources and private observations are refused before any
  provider call; malformed/timeout output falls back to a labeled template with zero writes.
- `web/src/domain/seeds.ts` - shelf, accounting and one-word starts; the accounting route
  leaves the selling price unknown.
- `api/tests/` - storage, grounding, routes, persistence, action contracts, privacy, timeout,
  backup and restore through the app.
- `tests/e2e/` - twenty-two journeys covering T01-T19, keyboard, lens/drawer/source version,
  sensitivity, print integrity, project switching, cancel and stale preview refusal.
- `infra/ci/verify.sh` - self-starts its own server on 8011 with a throwaway data directory.

## Known limitations at this point

- No hosted model has ever run here; `mode` is `fixture`, and the live adapter is unexercised.
- M9 needs a real posting and a human answer. It cannot be closed by the agent.
- One active blueprint at a time; the project list can switch, but there is no concurrent
  workspace, PDF import, multi-product route, mobile sync or collaboration.
- Cancel discards the client preview; the bounded server request may still finish and settle.
- A repeated action request id replays the in-memory preview; after a process restart it is a
  409 because the preview is not persisted.

## Next action

Run `REHEARSAL.md` on a posting you would actually apply to. Fill the record from the real
session, score the five-point rubric, and name the one question the app could not answer.
Only then choose the next change; do not turn a missed question into a new feature first.

