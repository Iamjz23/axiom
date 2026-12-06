# AXIOM v3 — status

**Updated:** 2026-12-05 (phase 3)
**Branch:** `v3` (v2 preserved at tag `v2-final`, commit `740c744`)
**Spec:** `docs/v3/AXIOM-v3-Handbook.md` · **Map:** `MIGRATION_MAP.md` · **Work:** `BACKLOG.md`

## Now

Phases 1–3 closed — **M1 · First usable case (T01–T03)**, **M2 · Editable simulator
(T04–T05)** and **M3 · Durable evidence (T06–T07)**. Next: T08, fork and compare.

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
| Python (`storage` 7 + `grounding` 9 + routes 3 + persistence 6) | **25 passed**, 21 subtests passed |
| Web typecheck | clean |
| Web unit (projection, connections, focus, state, format) | **26 passed** |
| Web build | 72 modules, `web/dist` produced |
| Browser journeys + print proof | **5 passed** (practice loop, typed rewire, evidence/log, save/reload, failed save) |

Reference benchmark on this laptop: Node 24.15.0, p50 **0.057 ms**, p95 **0.117 ms**,
p99 **0.199 ms** for two branches × 30 steps × 1,000 edits.

## Tickets

| Milestone | Tickets | State |
|---|---|---|
| M1 First usable case | T01–T03 | **closed** |
| M2 Editable simulator | T04–T05 | **closed** |
| M3 Durable evidence | T06–T07 | **closed** |
| M4 Practice and proposal | T08–T10 | next |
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
- `web/src/api/client.ts` — the twelve-route wire client; `domain/snapshot.ts` is the only
  graph serializer.
- `api/axiom/` — FastAPI factory, config, SQLite connection/backup, the handbook schema,
  strict graph validation, blueprint/branch/source/log store, quote anchoring, loopback and
  mutation-origin guard.
- `api/tests/` — the handbook's storage and grounding suites in their final paths, plus
  route and persistence tests (revision CAS, fork independence, source hashes, log anchors).
- `tests/e2e/` — five journeys: practice loop, typed rewire, evidence/log, save/reload and
  stale tab, failed save and retry.
- `infra/ci/verify.sh` — self-starts its own server on 8011 with a throwaway data directory.

## Known limitations at this point

- One blueprint at a time; the fork/compare UI and drill attempts are T08–T09.
- The Field Log can write a value into the graph, but the preview is local and synchronous;
  a log entry's own source is optional and not yet rendered beside its quote.
- No hosted model has ever run here; `mode` is `fixture`.
- M9 (T20–T21) needs a real posting and a human answer. It cannot be closed by the agent.

## Next action

T08: fork a saved branch in one transaction, apply typed changes to the child, and compare
served units, capacity, money, service time and open assumptions with a disabled headline
delta when the scopes differ.
