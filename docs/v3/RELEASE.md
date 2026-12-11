# AXIOM v3 - release record

**Post-release audit (2026-12-05):** an independent handbook audit of the branch found open requirements that this record predates. Read it with `2026-12-05_DRIFT_REPORT.md`; the closed scope below describes commit `dd429f6`, not the current tip.

**Version:** 3.0.0 · **Branch:** `v3` · **Release date:** 2026-12-05
**Release commit:** `dd429f6` (verified code tree; this record and review notes follow it)
**Shape:** one local service, one operator, loopback only; client served by FastAPI at
`http://127.0.0.1:8000`; SQLite at `data/axiom.db`.

This is the personal/manual edition plus five optional fixture previews. It is **not** a
hosted product and makes no launch recommendation.

## What was verified

| Gate | Result |
|---|---|
| Engine + quote desk | 17/17 |
| Python (storage, grounding, routes, persistence, actions, privacy, backup, restore) | 44 passed, 21 subtests |
| Web unit | 46 passed |
| Browser journeys | 22 passed |
| 40-node visible input-to-result | p50 16.70 ms, p95 17.30 ms (31.20 ms under concurrent load) |
| Both documents, Letter and A4 | one page each; 120-character title also one page |
| Backup/restore | branch, source text and Field Log survive a copy; the restored file serves the same branch through `create_app` |
| Failure fixtures | malformed and timed-out provider output -> labeled template; stale revision -> 409; stale preview -> refused; failed save keeps draft; invalid graph rejected; over-budget and private-source/private-observation requests refused before dispatch |

The authority is `infra/ci/verify.sh`. It clears ambient database/origin overrides, builds the
client, and Playwright starts its own server on port 8011 with a throwaway data directory. It
prints `CI OK`.

## What works with no API key

- Create the shelf-label, accounting or one-word seed; edit typed cards; connect only
  allowlisted ports; see requested versus feasible, capacity, gates and three result states.
- Open the project list, switch between saved blueprints, and restore the last opened project
  and branch after reload.
- Switch business / role / workflow lenses without changing the graph.
- Open the four-tab card drawer: How it works, Inputs, Evidence, Practice.
- Save with compare-and-swap revision; reload; restore the selected branch; open a stale tab,
  get 409 and keep the draft; a failed save keeps an editable draft.
- Paste immutable sources, create a new version, grant or withdraw share permission without
  changing the text, select an exact sentence, and check a quote.
- Record a Field Log observation (with a role, question, counts and a unit), preview old -> new
  in canonical seconds/cents, make it shareable, and apply it as a new branch revision.
- Fork, compare two saved branches with a deadline gate and low/base/high sampled scenarios;
  the score bar and comparison list every resource pool.
- Practice capacity, accountable-handoff and missing-input families; mastery needs two
  distinct unaided 2/2 attempts across mechanism and transfer.
- Record an opportunity shortlist with payer, owner, burden, discriminating test and cases;
  forking is manual.
- Print or download the interview card and pilot proposal with gaps labeled; private evidence
  withholds derived figures from the external page; printing makes no API call.
- Run all five preview routes in fixture mode: `origin=fixture`; malformed/timeout output
  becomes `origin=template`. A preview never mutates a branch; it records one ledger
  reservation. Accept/Apply forks; Challenge "Keep question" also forks. A stale preview is
  refused, and Cancel discards the client response while the bounded server request may settle.
- A private source or private observation is refused before provider dispatch; the document
  withholds derived figures blueprint-wide until the evidence is shareable.

## What is not verified

- **Hosted generation:** `AXIOM_LIVE_MODEL` plus `GEMINI_API_KEY` is the only live path; it
  has never been exercised here. No hosted-model claim is made.
- **Field usefulness:** M9 has not been run. It needs a real posting and a human answer
  (`REHEARSAL.md`); T20-T21 are human-gated and deliberately open.
- **Demand, adoption and price:** the app models a scenario. It does not establish that a
  buyer pays, that a shop's volume is real, or that a learner's explanation convinces anyone.
- One active blueprint at a time; the project list can switch between saved blueprints, but
  there is no concurrent workspace, PDF import, multi-product route, mobile sync or
  collaboration; Cancel discards the client preview while the bounded server request may finish.

## Backup and restore

```sh
uv run --project api python -m axiom backup --to data/backups
```

Stop the app, copy the chosen file over `data/axiom.db` (or point `AXIOM_DB` at it), then
reopen the same branch, source span and drill attempt before replacing a working database.

## Release rehearsal

```sh
uv sync --project api
corepack pnpm install
corepack pnpm exec playwright install chromium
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

