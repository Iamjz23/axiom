# AXIOM v3 â€” status

**Updated:** 2026-12-05 (phase 8)
**Branch:** `v3` (v2 preserved at tag `v2-final`, commit `740c744`)
**Spec:** `docs/v3/AXIOM-v3-Handbook.md` Â· **Map:** `MIGRATION_MAP.md` Â· **Work:** `BACKLOG.md`

## Now

**M1â€“M8 closed. M9 (T20â€“T21) is human-gated and deliberately open.** The machine-verifiable
release is green: 37 Python tests, 38 web unit tests, 13 browser journeys, 17 engine tests,
a 40-node p95 of 34.40 ms and one printed page per document in both paper sizes. The next
step is a real six-hour rehearsal by a person; see `REHEARSAL.md`.

## Environment (measured, not assumed)

| Thing | Value | Handbook requirement |
|---|---|---|
| Node | 24.15.0 | Node 24 |
| pnpm | 12.15.0 (via corepack; not on PATH) | â€” |
| Python (api/.venv) | 3.12.14 | 3.11+ |
| SQLite | 3.53.1 | 3.38+ |
| FastAPI / Pydantic / uvicorn / httpx | 0.121.2 / 2.12.4 / 0.42.0 / 0.28.1 | FastAPI, Pydantic 2 |
| Playwright / Chromium | 1.57 / installed | one desktop browser |

## Gate results (measured)

`bash infra/ci/verify.sh` prints **CI OK** from a clean run:

| Stage | Result |
|---|---|
| Node reference engine (`simulate` + quote desk) | **17 passed, 0 failed** |
| Python (storage, grounding, routes, persistence, actions, backup) | **37 passed**, 21 subtests passed |
| Web typecheck | clean |
| Web unit (projection, connections, focus, state, format, compare, mastery, documents) | **38 passed** |
| Web build | 84 modules, `web/dist` produced |
| Browser journeys + print proof | **13 passed** |
| 40-node input-to-frame | p50 **33.30 ms**, p95 **34.40 ms**, n=100 |
| Print counts | interview and pilot: **1 page** Letter and A4 |

Reference benchmark on this laptop: Node 24.15.0, p50 **0.057 ms**, p95 **0.117 ms**,
p99 **0.199 ms** for two branches Ã— 30 steps Ã— 1,000 edits.

## Tickets

| Milestone | Tickets | State |
|---|---|---|
| M1 First usable case | T01â€“T03 | **closed** |
| M2 Editable simulator | T04â€“T05 | **closed** |
| M3 Durable evidence | T06â€“T07 | **closed** |
| M4 Practice and proposal | T08â€“T10 | **closed** |
| M5 Manual edition | T11â€“T12 | **closed** |
| M6 First live draft | T13â€“T14 | **closed** (fixture mode) |
| M7 Five actions | T15â€“T17 | **closed** (fixture mode) |
| M8 Personal release | T18â€“T19 | **closed** |
| M9 First real day | T20â€“T21 | **human-gated, not run** |
| M3 Durable evidence | T06â€“T07 | not started |
| M4 Practice and proposal | T08â€“T10 | not started |
| M5 Manual edition | T11â€“T12 | not started |
| M6 First live draft | T13â€“T14 | not started |
| M7 Five actions | T15â€“T17 | not started |
| M8 Personal release | T18â€“T19 | not started |
| M9 First real day | T20â€“T21 | **human-gated** |

## What exists

- `web/` â€” React 19 + Vite 7 + React Flow 12 + Zustand; the six-card seed, typed handles,
  inspector editing (actor, minutes, batch, money, gate, pool), typed connection validator,
  add/remove card, add/remove wire, one-hop focus, route toggle, slider, masked prediction,
  score bar, print sheet, save state/conflict banner, Source and Field Log drawers.
- `web/src/api/client.ts` â€” the wire client; `domain/snapshot.ts` is the only graph serializer.
- `web/src/domain/compare.ts` â€” one comparison contract; currency, cohort, perspective and
  buyer deadline must match before a headline delta appears.
- `web/src/domain/mastery.ts` â€” local keyed items; two distinct current unaided 2/2 attempts
  across mechanism and transfer.
- `web/src/domain/documents.ts` â€” both one-page selectors and their Markdown.
- `api/axiom/` â€” FastAPI factory, config, SQLite connection/backup, the handbook schema,
  strict graph validation, blueprint/branch/source/log/drill store, quote anchoring, loopback
  and mutation-origin guard.
- `web/src/domain/seeds.ts` â€” shelf, accounting and one-word starts; the accounting route
  leaves the selling price unknown.
- `web/src/domain/opportunities` (in `panels/OpportunityPanel.tsx`) â€” eligibility-first
  ordering, a failed condition parks, a missing sample stays in check-first, one-click fork.
- `web/src/panels/TemplatePanel.tsx` â€” the five local actions labelled `Template`; Re-Wire
  applies only as a child.
- `web/src/panels/ActionPanel.tsx` â€” Deconstruct, Challenge and Re-Wire previews with an
  origin chip, warnings, and Accept/Apply as a child branch only.
- `api/axiom/actions.py` â€” five strict routes; `ai_runs` reservation/settlement; a stale
  revision is refused before dispatch; malformed output falls back and costs zero graph writes.
- `api/axiom/fixtures.py` â€” labeled local payloads, including a typed `insert_step` rewrite.
- `docs/v3/MEASUREMENTS.md`, `RELEASE.md`, `REHEARSAL.md` â€” measured results, release record
  and the unfilled human rehearsal form.
- `tests/e2e/` â€” thirteen journeys covering T01â€“T19.
- `infra/ci/verify.sh` â€” self-starts its own server on 8011 with a throwaway data directory.

## Known limitations at this point

- No hosted model has ever run here; `mode` is `fixture`, and the live adapter is unexercised.
- The low/base/high sensitivity control is not yet a UI surface; compare is a two-branch snapshot.
- One blueprint at a time; no PDF import, multi-product route, mobile sync or collaboration.
- M9 needs a real posting and a human answer. It cannot be closed by the agent.

## Next action

Run `REHEARSAL.md` on a posting you would actually apply to. Fill the record from the real
session, score the five-point rubric, and name the one question the app could not answer.
Only then choose the next change; do not turn a missed question into a new feature first.

