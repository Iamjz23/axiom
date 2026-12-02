# Role contracts and the engineering loop

Spec §1. Scope: greenfield product. Every ticket in `specs/backlog.json` is implemented in this repository, one milestone at a time, each closed only by its acceptance check.

## Roles

A solo builder wears several roles. Each ticket names one accountable owner; the evidence rule is what makes the role real rather than a label.

| Role | Owns | Evidence that closes a ticket |
| --- | --- | --- |
| Product/field lead | target user, problem, acceptance story, pilot terms | the user-visible behaviour is exercised and written down with the observed result |
| Frontend lead | notebook, responsive canvas, device cache, accessibility | a Playwright journey plus a recorded timing/accessibility result |
| Backend lead | transactions, event order, auth, migrations, durable jobs, budget accounting, deletion | pytest against real PostgreSQL proving the invariant and its failure path |
| Intelligence/data lead | operator contracts, source lineage, benchmarks, quality/cost trade-off | deterministic fixtures plus an ablation scorecard with denominators |
| QA/release lead | frozen cases, independent scoring, rollback, release flags | a gate record naming pass/fail, owner and remaining unknowns |

## The loop (per ticket)

1. **Read the ticket** in `specs/backlog.json` (id, dependencies, files, build, verify, acceptance command).
2. **Write the failing check first** at the path the ticket names. For API tickets that is `services/api/tests/acceptance/test_mX_Y.py`; for UI tickets a Playwright spec under `tests/e2e/`.
3. **Implement the smallest code that passes**, along the seams the ticket names (`services/api/axiom/...`, `apps/web/src/...`).
4. **Run the acceptance command.** Capture the command, the exit status and the real output.
5. **Exercise one failure path** the ticket names (stale revision, revoked access, duplicate submit, budget race, ...).
6. **Record the closure** in `docs/tickets/<ticket>.md`: artifact, command, result, open risks. A ticket is `done` only when that file exists and its command passed on the final tree.
7. **Update `specs/state.json`** and commit.

## Rules that no ticket can waive

- Real PostgreSQL for transactional, locking, permission and replay properties. Never certify those on a substitute store.
- A model may propose; only the API commits. Every worker write carries actor, run, target revision and fence token, rechecked inside the transaction.
- Deterministic replay is the CI path. Live provider calls are opt-in, cost-capped and separately labelled; replay output is never silently substituted for a failed live call.
- Never mark a data-dependent gate passed without data. Missing field evidence, unreachable customers and absent human reviewers are recorded as `blocked` with the reason.
- No private notebook content in logs, metrics, fixtures or error reports.
- A feature flag closes, not an apology: incomplete capabilities ship disabled and the failed gate is documented.

## Environment facts on this host

- Windows 11, bash (MSYS). No Docker. PostgreSQL 17.6 runs from a pinned local binary directory.
- `psql` is at `%LOCALAPPDATA%\axiom\tools\pgsql\bin`; the development cluster listens on `127.0.0.1:55432`, role `postgres`, trust auth, data at `%LOCALAPPDATA%\axiom\pgdata`.
- Python 3.12 (uv-managed) in `services/api/.venv`; Node 24 + pnpm 12 for the web app.
- Native tools need `C:/...` paths, not `/c/...`.

## Host rules earned by getting them wrong

- **Start every long-lived server windowless, with `CREATE_NO_WINDOW` and nothing
  else.** On Windows 11 a new console is handed to Windows Terminal, so the
  process shows up as a window the operator has to close. `DETACHED_PROCESS`
  gives the child a *new* console and therefore pops a window; `pg_ctl start`
  does the same. Use `infra/scripts/pg.sh` (which wraps `pg.py`) for PostgreSQL
  and pass `creationflags=0x08000000` for anything else launched from Python.
  Verify with `EnumWindows` + `IsWindowVisible` filtered to console classes;
  process counts are not evidence, because a console can exist with no visible
  window and a hidden console can still be rendered by a terminal host.
- **Clean up before re-launching.** A crashed run leaves `postmaster.pid`; the
  launcher removes the stale file rather than failing on it.
- **Never `pg_ctl stop` a database other work is using** without saying so: the
  suite's acceptance tests create and drop their own `axiom_test_*` databases and
  assume the server stays up.
