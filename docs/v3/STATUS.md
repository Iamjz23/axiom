# AXIOM v3 — status

**Updated:** 2026-12-05 (phase 0)
**Branch:** `v3` (v2 preserved at tag `v2-final`, commit `740c744`)
**Spec:** `docs/v3/AXIOM-v3-Handbook.md` · **Map:** `MIGRATION_MAP.md` · **Work:** `BACKLOG.md`

## Now

Phase 0 — map and environment proof. No product code written yet.

## Environment (measured, not assumed)

| Thing | Value | Handbook requirement |
|---|---|---|
| Node | 24.15.0 | Node 24 |
| pnpm | 12.15.0 (via corepack; not on PATH) | — |
| Python (project venv) | 3.12.14 | 3.11+ |
| SQLite | 3.53.1 | 3.38+ |
| FastAPI / Pydantic / uvicorn / httpx | 0.121.2 / 2.12.4 / 0.42.0 / 0.28.1 | FastAPI, Pydantic 2 |
| Playwright | 1.57 | — |

## Reference kit proof (extracted from the handbook appendix)

| Suite | Result |
|---|---|
| `node --test simulator/simulate.test.mjs simulator/quote-desk.test.mjs` | **17 passed, 0 failed** |
| `python -m unittest discover -s evidence` | **9 passed** |
| `python -m unittest discover -s storage` | **7 passed** |
| `node simulator/bench.mjs` | p50 **0.057 ms**, p95 **0.117 ms**, p99 **0.199 ms**, 1,000 edits |

Those 33 tests are the seed of the v3 gate. They ran from the extracted listings, not from a
retyped copy.

## Tickets

| Milestone | Tickets | State |
|---|---|---|
| M1 First usable case | T01–T03 | not started |
| M2 Editable simulator | T04–T05 | not started |
| M3 Durable evidence | T06–T07 | not started |
| M4 Practice and proposal | T08–T10 | not started |
| M5 Manual edition | T11–T12 | not started |
| M6 First live draft | T13–T14 | not started |
| M7 Five actions | T15–T17 | not started |
| M8 Personal release | T18–T19 | not started |
| M9 First real day | T20–T21 | **human-gated** |

## Known limitations at this point

- v2 backend, web, contracts, tests and evals are present in the working tree but marked for
  removal in phase 1; they are not part of the v3 gate.
- No hosted model has ever run here. `FixtureProvider` will be the default; live mode stays
  unexercised unless a key is supplied.
- M9 (T20–T21) needs a real posting and a human answer. It cannot be closed by the agent.

## Next action

Phase 1, T01: scaffold `web/` + `api/` at the root, move the reference engine into place, and
prove the 33 tests from their final paths before deleting the v2 tree.
