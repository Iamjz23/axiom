# AXIOM v3 — release record

**Version:** 3.0.0 · **Branch:** `v3` · **Release date:** 2026-12-05
**Release commit:** `3aec868` (the M1–M8 implementation; this document commit follows it)
**Shape:** one local service, one operator, loopback only; client served by FastAPI at
`http://127.0.0.1:8000`; SQLite at `data/axiom.db`.

This is the personal/manual edition plus five optional fixture previews. It is **not** a
hosted product and makes no launch recommendation.

## What was verified

| Gate | Result |
|---|---|
| Engine + quote desk | 17/17 |
| Python (storage, grounding, routes, persistence, actions, backup) | 37 passed, 21 subtests |
| Web unit | 38 passed |
| Browser journeys | 13 passed |
| 40-node input-to-frame | p50 33.30 ms, p95 34.30 ms (100 edits) |
| Both documents, Letter and A4 | one page each |
| Backup/restore | branch, source text and Field Log survive a copy into a fresh file |
| Failure fixtures | malformed provider output → labeled template; stale revision → 409; failed save keeps draft; invalid graph rejected before storage; over-budget refused before dispatch |

The authority is `infra/ci/verify.sh`, which builds the client, starts its own server on
port 8011 with a throwaway data directory, and runs the journeys. It prints `CI OK`.

## What works with no API key

- Create the shelf-label, accounting or one-word seed; edit typed cards; connect only
  allowlisted ports; see requested versus feasible, capacity, gates and three result states.
- Save with a compare-and-swap revision; reload; open a stale tab, get 409 and keep the draft.
- Paste immutable sources, select an exact sentence, and check a quote against it.
- Record a Field Log observation, preview old → new, apply it as a new branch revision.
- Fork, compare two saved branches with a deadline gate, and keep the baseline.
- Drill mechanism and transfer, with mastery only for two distinct unaided 2/2 attempts.
- Record an opportunity shortlist; fork a candidate; keep a nonpositive or unavailable one
  in check-first/parked.
- Print or download the interview card and the pilot proposal with gaps labeled.
- Run all five preview routes in fixture mode: `origin=fixture`; malformed output becomes
  `origin=template`. A preview never writes; Accept/Apply always forks.

## What is not verified

- **Hosted generation:** `AXIOM_LIVE_MODEL` plus `GEMINI_API_KEY` is the only live path; it
  has never been exercised here. No hosted-model claim is made.
- **Field usefulness:** M9 has not been run. It needs a real posting and a human answer
  (`REHEARSAL.md`); T20–T21 are human-gated and deliberately open.
- **Demand, adoption and price:** the app models a scenario. It does not establish that a
  buyer pays, that a shop's volume is real, or that a learner's explanation convinces anyone.
- One blueprint at a time; low/base/high sensitivity is not yet a UI control; the opportunity
  ordering is eligibility-first, not a probability model; no PDF import, multi-product,
  mobile sync or collaboration.

## Backup and restore

```sh
uv run --project api python -m axiom backup --to data/backups
```

Stop the app, copy the chosen file over `data/axiom.db` (or point `AXIOM_DB` at it), then
reopen the same branch, source span and drill attempt before replacing a working database.

## Release rehearsal

```sh
corepack pnpm build
uv run --project api python -m axiom serve --port 8000
# open http://127.0.0.1:8000
bash infra/ci/verify.sh
```

## Next decision that requires real evidence

Run the six-hour field guide on one real posting with a human answer, score the five-point
rubric, and record the one question that could not be answered. Only then decide whether the
next change is a model adapter, a new decision family, or no change. A launch, a paid pilot or
a hiring claim is outside what this repository can establish.
