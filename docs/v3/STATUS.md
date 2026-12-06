# AXIOM v3 — status

**Updated:** 2026-12-05 (phase 5)
**Branch:** `v3` (v2 preserved at tag `v2-final`, commit `740c744`)
**Spec:** `docs/v3/AXIOM-v3-Handbook.md` · **Map:** `MIGRATION_MAP.md` · **Work:** `BACKLOG.md`

## Now

Phases 1–5 closed — M1 first usable case, M2 editable simulator, M3 durable evidence,
M4 practice/proposal, and **M5 · Manual edition (T11–T12)**. Next: T13, the five-action
boundary and the fixture provider.

## Environment (measured, not assumed)

| Thing | Value | Handbook requirement |
|---|---|---|
| Node | 24.15.0 | Node 24 |
| pnpm | 12.15.0 (via corepack; not on PATH) | — |
| Python (api/.venv) | 3.12.14 | 3.11+ |
| SQLite | 3.53.1 | 3.38+ |
| FastAPI / Pydantic / uvicorn / httpx | 0.121.2 / 2.12.4 / 0.42.0 / 0.28.1 | FastAPI, Pydantic 2 |
| Playwright / Chromium | 1.57 / installed | one desktop browser |

## Gate results (measured)

`bash infra/ci/verify.sh` prints **CI OK** from a clean run:

| Stage | Result |
|---|---|
| Node reference engine (`simulate` + quote desk) | **17 passed, 0 failed** |
| Python (`storage` 7 + `grounding` 9 + routes 3 + persistence 8) | **27 passed**, 21 subtests passed |
| Web typecheck | clean |
| Web unit (projection, connections, focus, state, format, compare, mastery, documents) | **38 passed** |
| Web build | 82 modules, `web/dist` produced |
| Browser journeys + print proof | **10 passed** (M1–M5, both seeds, fork, drill, exports, save/reload/conflict) |

Reference benchmark on this laptop: Node 24.15.0, p50 **0.057 ms**, p95 **0.117 ms**,
p99 **0.199 ms** for two branches × 30 steps × 1,000 edits.

## Tickets

| Milestone | Tickets | State |
|---|---|---|
| M1 First usable case | T01–T03 | **closed** |
| M2 Editable simulator | T04–T05 | **closed** |
| M3 Durable evidence | T06–T07 | **closed** |
| M4 Practice and proposal | T08–T10 | **closed** |
| M5 Manual edition | T11–T12 | **closed** |
| M6 First live draft | T13–T14 | next |
| M3 Durable evidence | T06–T07 | not started |
| M4 Practice and proposal | T08–T10 | not started |
| M5 Manual edition | T11–T12 | not started |
| M6 First live draft | T13–T14 | not started |
| M7 Five actions | T15–T17 | not started |
| M8 Personal release | T18–T19 | not started |
| M9 First real day | T20–T21 | **human-gated** |

## What exists

- `web/` — React 19 + Vite 7 + React Flow 12 + Zustand; the six-card seed, typed handles,
  inspector editing (actor, minutes, batch, money, gate, pool), typed connection validator,
  add/remove card, add/remove wire, one-hop focus, route toggle, slider, masked prediction,
  score bar, print sheet, save state/conflict banner, Source and Field Log drawers.
- `web/src/api/client.ts` — the wire client; `domain/snapshot.ts` is the only graph serializer.
- `web/src/domain/compare.ts` — one comparison contract; currency, cohort, perspective and
  buyer deadline must match before a headline delta appears.
- `web/src/domain/mastery.ts` — local keyed items; two distinct current unaided 2/2 attempts
  across mechanism and transfer.
- `web/src/domain/documents.ts` — both one-page selectors and their Markdown.
- `api/axiom/` — FastAPI factory, config, SQLite connection/backup, the handbook schema,
  strict graph validation, blueprint/branch/source/log/drill store, quote anchoring, loopback
  and mutation-origin guard.
- `web/src/domain/seeds.ts` — shelf, accounting and one-word starts; the accounting route
  leaves the selling price unknown.
- `web/src/domain/opportunities` (in `panels/OpportunityPanel.tsx`) — eligibility-first
  ordering, a failed condition parks, a missing sample stays in check-first, one-click fork.
- `web/src/panels/TemplatePanel.tsx` — the five local actions labelled `Template`; Re-Wire
  applies only as a child.
- `api/tests/` — storage, grounding, routes, persistence and a SQLite backup/restore proof.
- `tests/e2e/` — ten journeys covering T01–T12.
- `infra/ci/verify.sh` — self-starts its own server on 8011 with a throwaway data directory.

## Known limitations at this point

- One blueprint at a time; opportunities are stored on the economics card and order by
  condition/sample access, not by a modeled probability.
- The low/base/high sensitivity control is not yet a UI surface.
- No hosted model has ever run here; `mode` is `fixture`. T13 introduces the provider seam.
- M9 (T20–T21) needs a real posting and a human answer. It cannot be closed by the agent.

## Next action

T13: strict Pydantic request/response types for the five actions, versioned fixture responses,
a previewed excerpt filter, timeouts, budget preflight and a reservation transaction, with a
labeled fallback and no graph write on a preview.
