# AXIOM

A personal, local decision notebook. One decision, one week, one clearly defined unit:
draw the route, calculate the requested and feasible result, attach the exact evidence,
fork the alternative, practice the decision, and print a one-page card or pilot proposal.
The numbers are computed by one dependency-free ES module shared by the slider, the
comparison, the practice item and the export. The app works with fixtures and no API key.

## V10 status

A V10 production candidate has been built and smoke-tested from a clean extraction. This is not a certified release: the required browser restore, performance, and evaluation checks are still open. The application code and build instructions on `master` are for the previously published baseline, not the V10 candidate.

**Spec:** `docs/v3/AXIOM-v3-Handbook.md` · **Map:** `docs/v3/MIGRATION_MAP.md` ·
**Backlog:** `docs/v3/BACKLOG.md` · **State:** `docs/v3/STATUS.md`
**Current round:** `docs/v4/HANDOFF.md` (the 2026-12-06 handbook sequence) ·
`docs/v4/PROGRESS.md` · `STATE.md`

## Requirements

- Node 24 and pnpm (this repo pins `pnpm@12.15.0`; if `pnpm` is not on PATH use
  `corepack pnpm`).
- Python 3.12 and [uv](https://docs.astral.sh/uv/). SQLite 3.38+ ships with Python.
- One desktop browser. The app serves one operator on loopback only.

## Install

```sh
uv sync --project api          # creates api/.venv from api/pyproject.toml
corepack pnpm install          # installs web/ from the pinned lockfile
```

## Develop (two terminals)

```sh
# terminal A — API on :8000
uv run --project api python -m axiom serve --port 8000

# terminal B — client on :5173, proxying /api to :8000
corepack pnpm dev
```

Open `http://127.0.0.1:5173`. The data file is `data/axiom.db` unless `AXIOM_DATA_DIR`
or `AXIOM_DB` says otherwise.

## Build and run as one local service

```sh
corepack pnpm build
uv run --project api python -m axiom serve --port 8000
```

Open `http://127.0.0.1:8000`. FastAPI mounts `web/dist` after `/api`.

## Verify

```sh
node --test web/tests/engine/simulate.test.mjs web/tests/engine/quote-desk.test.mjs
uv run --project api python -m pytest api/tests
corepack pnpm typecheck
corepack pnpm test
corepack pnpm build
bash infra/ci/verify.sh          # the authority: all of the above plus the journey + print
                                 # and the release receipt below
```

The gate writes `docs/v4/gate-receipt.json` (`infra/ci/receipt.mjs`): commit, working-input
digest, dirty flag, every test count, browser and build identity, elapsed time, latency
percentiles and the known omissions. A run without a complete receipt is not a release.

The engine benchmark:

```sh
node web/tests/engine/bench.mjs
```

## Model access

`FixtureProvider` is the default and the release contract: every action works with no key
and no network. Behind the same seam sit two hosted adapters — **OpenCode Go**
(`OPENCODE_API_KEY`, OpenAI-compatible, default model `deepseek-v4.1-flash`) and Gemini
(`GEMINI_API_KEY`). Either is selected only when `AXIOM_LIVE_MODEL=1` *and* its key is
present, so a key alone never spends anything.

```powershell
$env:OPENCODE_API_KEY="<key>"; $env:AXIOM_LIVE_MODEL="1"
uv run --project api python -m axiom smoke --check        # what would be used, sends nothing
uv run --project api python -m axiom smoke                # one real call, measured
```

Default model `deepseek-v4.1-flash` at `reasoning_effort: max` (the deepest effort the model
advertises), with a 64k output budget and a 900 s timeout because reasoning tokens count
against both. Measured here: 12–59 s for the five smoke packets, several minutes for a full
workbench packet, $0.0013–$0.0060 per action. The ledger settles the gateway's own `list_cost`
when it reports one.

`GET /api/health` reports `"provider": "opencode:deepseek-v4.1-flash"` when live; the UI
labels the origin of every preview (`template`, `fixture`, `live`), and no preview mutates a
branch without an explicit accept. Setup, privacy and the limits of the spend ledger:
[docs/v4/LIVE-PROVIDER.md](docs/v4/LIVE-PROVIDER.md). This repository has not run a hosted
call: no key is present, and the gate unsets every provider variable.

## Backup and restore

```sh
uv run --project api python -m axiom backup --to data/backups
```

Restore by stopping the app and copying the chosen file over `data/axiom.db` (or pointing
`AXIOM_DB` at it). Reopen the same branch, source span and drill result before replacing a
working database.

## The library, imports, runs and trials

- **Cases** (`#open-library`) lists eight scenario packs by business problem. A pack is data
  (`web/src/domain/packs/`), instantiates the ordinary editable graph, and carries its industry,
  unit, release owner, metric, artifact, exception, rival, reversing observation and its
  declared `limitations` into the workbench brief ("Case contract"). New packs are admitted
  only through `validatePack` (which requires an ordinary case, a hold or exception, a losing
  redesign and a stated limit) and the per-pack engine test.
- **Import** (`#open-import`) previews a CSV: detected column types, per-case rollup, excluded and
  quarantined rows with their line numbers. Accepting stores the file as one immutable source
  version and one idempotent receipt; the branch is not touched.
- **Compare** tests eligibility on unit of work, cohort, observation period, committed load,
  quality floor, perspective, currency and deadline; when a term differs it shows both sides
  and prints no delta. `Freeze` stores both revisions, the metric, the engine version, the
  output **and both canonical graph snapshots, the contract, the case set, the evidence
  manifest and an input fingerprint** (schema 5), so a later save cannot rewrite what was
  compared.
- **Shortlist** (`#open-opportunities`) ranks a candidate on the case's own metric —
  contribution, review minutes or completed units. A verdict is bound to the revisions it was
  computed from and goes stale when either moves; naming a decisive claim makes its review
  state part of Ready.
- **Trials** (`#open-trials`) declares a bounded field trial against a frozen run before the
  outcome is known, then records an observation and a verdict.
- **Usage** (`GET /api/usage`) reports the provider ledger for today: reserved, charged, remaining.

## Layout

```
web/                     React + TypeScript + Vite + React Flow + Zustand
  src/engine/            the one economic engine (ES module, Node-testable)
  src/domain/            projection, compare, mastery, documents, units, permissions,
                         predict, evaluateCandidate, prepareCandidate, packs/
  src/canvas/            board and the six card families
  src/panels/            inspector, compare, drill, field log, export, opportunities,
                         scenario library, import review, field trials
api/                     FastAPI + Pydantic + stdlib sqlite3
  axiom/schema.sql       the current schema (the gate receipt names the version):
                         STRICT tables, JSON and revision guards
  axiom/migrations/      forward-only migrations 000–034 with preservation tests
  axiom/imports/         CSV reader, deliberate mapping, idempotent batch receipt
  axiom/retrieval.py     deterministic ranking over the approved packet
  axiom/grounding.py     exact quote anchors (Python code points)
  tests/                 storage, grounding, routes, actions, imports, runs, trials, evaluation
tests/e2e/               the browser journeys (the gate receipt names the count):
                         boundary, library, cross-industry, import, trials, print
fixtures/imports/        the 536365 basket shape (sythetic line items)
fixtures/evaluation/     held-out cases for the assisted path
docs/v3/                 v3 handbook, map, backlog, status
docs/v4/                 this round's handoff, progress and verifier record
```
