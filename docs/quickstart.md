# Local development environment (AXIOM M0)

Everything runs on this machine: real PostgreSQL, the FastAPI service, the Vite
client and one worker. No cloud credential is required; the deterministic replay
provider backs CI and local runs, and the hosted adapter stays off until a key
is supplied on purpose.

## Prerequisites (already installed on this host)

| Component | Pinned version | Location |
| --- | --- | --- |
| PostgreSQL | 17.6 | `%LOCALAPPDATA%\axiom\tools\pgsql\bin`, data in `%LOCALAPPDATA%\axiom\pgdata`, port 55432 |
| Python | 3.12 (uv) | `services/api/.venv` |
| Node | 24 + pnpm 12 | system install |

On a fresh machine, `bash infra/scripts/pg.sh init` creates the cluster after the
PostgreSQL binaries are unpacked to `%LOCALAPPDATA%\axiom\tools\pgsql`.

## Start the database

```bash
bash infra/scripts/pg.sh start     # idempotent, windowless
bash infra/scripts/pg.sh status
bash infra/scripts/pg.sh psql -c 'select 1'
```

**Never start PostgreSQL by hand on Windows.** `pg_ctl start` and a bare
`postgres.exe` both allocate a console; Windows 11 routes every new console to
Windows Terminal, so the server appears as a real window or tab and stays there
for its whole lifetime. A single `DETACHED_PROCESS` launch is *also* wrong — a
detached process is given a **new** console, which Windows Terminal renders. The
launcher uses `CREATE_NO_WINDOW` alone (no console exists, so nothing can be
rendered) and verifies zero console-class windows afterwards.

## API: install, migrate, run

```bash
cd services/api
uv venv --python 3.12 .venv
uv pip install --python .venv/Scripts/python.exe -e ".[dev]"
cp .env.example .env               # optional overrides; defaults work
.venv/Scripts/python.exe -m axiom.cli migrate
.venv/Scripts/python.exe -m axiom.cli serve --port 8000      # same-origin API
.venv/Scripts/python.exe -m axiom.cli worker                 # separate process
```

`serve` binds routes at import and never reloads, so restart it after any source
change or a request will be answered by the old code. Windowless launchers exist
for both processes: `python infra/scripts/api.py` and
`python infra/scripts/worker.py` (each uses `CREATE_NO_WINDOW`; a console process
pops a Windows Terminal window on this host).

`curl http://127.0.0.1:8000/healthz` reports database reachability, the applied
schema version and whether a hosted provider is configured.

### Run the acceptance suite

```bash
uv run --project services/api pytest services/api/tests/acceptance -q
```

**If you are running inside an agent harness (Hermes, CI wrapper, any tool that
exports `PYTHONPATH`), clear it first:**

```bash
env -u PYTHONPATH uv run --project services/api pytest services/api/tests/acceptance -q
```

`pyvenv.cfg` sets `include-system-site-packages = false`, so the project venv
cannot normally see another environment's packages. But `PYTHONPATH` is prepended
to `sys.path` regardless of that setting, and a harness that exports its own
`site-packages` lets a foreign `pydantic`/`fastapi` shadow the pinned versions —
the symptom is an `ImportError: cannot import name 'ArgsKwargs' from
'pydantic_core._pydantic_core'` traceback pointing at a path outside this repo.
The tests are not the problem; the inherited variable is. This is the same
`env -u PYTHONPATH` rule the other projects on this host need.

## Web

```bash
pnpm install
pnpm --filter web dev          # Vite on 5173, proxies /v1 to 8000
pnpm --filter web test         # unit tests
pnpm exec playwright test      # browser journeys (needs the stack running)
```

## Seed the Accounting packet and run the smoke fixture

```bash
.venv/Scripts/python.exe -m axiom.cli seed-accounting --owner dev-alice
.venv/Scripts/python.exe -m axiom.cli smoke-accounting
```

## Tests

```bash
cd services/api && .venv/Scripts/python.exe -m pytest -q           # all suites
cd services/api && .venv/Scripts/python.exe -m pytest tests/acceptance -q
```

Each suite creates and drops its own database (`axiom_test_*`); tests never share
state with `axiom_dev`. A missing model key is a supported configuration.

## Environment variables

| Variable | Meaning | Default |
| --- | --- | --- |
| `AXIOM_DATABASE_URL` | PostgreSQL DSN | `postgresql://postgres@127.0.0.1:55432/axiom_dev` |
| `AXIOM_BLOB_ROOT` | private blob directory | `.local/blobs` |
| `AXIOM_PROVIDER_MODE` | `replay` or `hosted` | `replay` |
| `AXIOM_HOSTED_API_KEY` | provider credential; never committed | unset |
| `AXIOM_ENV` | `development`, `test`, `staging`, `production` | `development` |
| `AXIOM_DEV_AUTH` | development identity fixture | `1` (disabled outside development) |
| `AXIOM_WORKER_TOKEN` | shared credential for worker API calls | unset |
