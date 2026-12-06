# AXIOM v3

A personal, local decision notebook. One decision, one week, one clearly defined unit:
draw the route, calculate the requested and feasible result, attach the exact evidence,
fork the alternative, practice the decision, and print a one-page card or pilot proposal.
The numbers are computed by one dependency-free ES module shared by the slider, the
comparison, the practice item and the export. The app works with fixtures and no API key.

**Spec:** `docs/v3/AXIOM-v3-Handbook.md` · **Map:** `docs/v3/MIGRATION_MAP.md` ·
**Backlog:** `docs/v3/BACKLOG.md` · **State:** `docs/v3/STATUS.md`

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
```

The engine benchmark:

```sh
node web/tests/engine/bench.mjs
```

## Model access

`FixtureProvider` is the default and the release contract: every action works with no key
and no network. A hosted `GeminiProvider` is wired but only selected when
`AXIOM_LIVE_MODEL=1` and `GEMINI_API_KEY` are set on the server; this repository has never
exercised a hosted call. The UI labels the origin of every preview (`template`, `fixture`,
`live`), and no preview mutates a branch without an explicit accept.

## Backup and restore

```sh
uv run --project api python -m axiom backup --to data/backups
```

Restore by stopping the app and copying the chosen file over `data/axiom.db` (or pointing
`AXIOM_DB` at it). Reopen the same branch, source span and drill result before replacing a
working database.

## Layout

```
web/                     React + TypeScript + Vite + React Flow + Zustand
  src/engine/            the one economic engine (ES module, Node-testable)
  src/domain/            graph projection, compare, mastery, opportunities, documents
  src/canvas/            board and the six card families
  src/panels/            inspector, compare, drill, field log, export, opportunities
api/                     FastAPI + Pydantic + stdlib sqlite3
  axiom/schema.sql       six tables, STRICT, JSON and revision guards
  axiom/grounding.py     exact quote anchors (Python code points)
  tests/                 storage, grounding, routes, actions
tests/e2e/               one full journey and the print page-count checks
fixtures/                print shop, accounting intake, unfamiliar role
docs/v3/                 handbook, map, backlog, status
```
