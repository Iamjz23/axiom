# AXIOM v3 — keep / reuse / discard map

**Basis:** `docs/v3/AXIOM-v3-Handbook.md` (2,204 lines, 21 tickets, 40 focused hours plus a
6-hour rehearsal and 4-hour reserve), read in full on 2026-12-05. Current v2 tree:
`740c744`, 94 commits, 331 tracked files, 41/60 tasks and 664/1,132 planned hours closed.

**Decision in one paragraph.** v2 and v3 are different products. v2 is a multi-user,
event-sourced, PostgreSQL-backed evidence notebook with debate, frontier orchestration and a
release gate that refuses to sign. v3 is a single-operator, loopback-only decision notebook
whose entire working surface is one weekly economic route, exact quote anchors, forks,
practice and two one-page exports. v3's own contract says: one JS engine, six SQLite tables,
five AI actions, no background worker, no accounts. Converting v2 module by module would cost
more than rebuilding it and would preserve exactly the constraints v3 forbids. So the new app
is built at the repository root in the handbook's layout on branch `v3`; v2 is tagged
`v2-final` and remains in git history. A small set of assets is lifted. Everything else is
recorded below as discarded, with its cost.

---

## 1. One-screen answer

| Layer | v2 today | v3 decision | Code carried |
|---|---|---|---|
| Backend | 79 modules, 32,739 lines, FastAPI + psycopg + 9 migrations | Rebuild as ~8 modules on FastAPI + stdlib `sqlite3` | None |
| HTTP surface | 47 endpoints, auth, CSRF, SSE, worker | ~28 route operations (5 actions + 23 storage/read), no auth, no worker, one origin | None |
| Storage | PostgreSQL, event log, snapshots, leases | One SQLite file, 6 tables from the handbook schema | Handbook schema verbatim |
| Economics | Python `simulation/` (5,308 lines) + formula registry | One dependency-free ES module shared by slider, compare, drill and export | Handbook `simulate.mjs` verbatim |
| Evidence | 4,575-line research package, lineage, retrieval, scopes | 30-line exact-quote helper + reviewer decision | Handbook `grounding.py` verbatim |
| Web | 41 files, 12,728 lines, 10 routes, event-sync store | ~25 files: board, inspector, 5 panels, 2 screens | Visual tokens + React Flow discipline |
| Contracts | 10 JSON schemas + AST enum guard | Pydantic strict models + TypeScript types | None |
| Tests | 693 pytest functions, 12 unit files, 25 Playwright specs | 33 reference tests + targeted app tests + 1 journey | Handbook 33 verbatim |
| Gate | `infra/ci/verify.sh` for Postgres + worker + 72 journeys | New `infra/ci/verify.sh`: engine, Python, types, unit, build, journey, print | Posture only |
| Backlog | 60-task handbook; M7–M9 (468 h) untouched | 21 tickets T01–T21 over M1–M9 | Handbook backlog verbatim |
| Evals | 32 files, 11,541 lines | None. Field claims are explicitly out of scope | Historical docs only |

Roughly **0.25% of v2 source lines survive as code** (the 6.5 KB visual token sheet). The
handbook's 12 reference files are new code, not v2 code. What survives beyond lines is
judgment: the failure notes in `docs/history/v2/` and the architectural rules in §3.

---

## 2. Kept as code, and why

1. **`web/src/styles/tokens.css`** — the paper/ink/graphite/sage palette, contrast-checked at
   actual size. v3 adds card-family accents; it does not need a new visual language.
2. **Toolchain versions already proven on this laptop** — Node 24.15.0, pnpm 12.15.0,
   React 19.2, Vite 7.2, `@xyflow/react` 12.9, Vitest 3.2, Playwright 1.57; Python 3.12.14 venv
   with FastAPI 0.121.2, Pydantic 2.12.4, uvicorn 0.42.0, httpx 0.28.1, SQLite 3.53.1.
   The handbook asks for Node 24, Python 3.11+, SQLite 3.38+; this environment is above all
   three. Reinstalling would add risk for no benefit.
3. **The handbook's 12 reference files**, extracted from the appendix and verified here:
   17/17 Node tests, 9/9 grounding tests, 7/7 storage tests; benchmark p50 0.057 ms,
   p95 0.117 ms, p99 0.199 ms (Node 24.15.0). These become `web/src/engine/`,
   `api/axiom/grounding.py`, `api/axiom/schema.sql` and their tests.
4. **Single-origin serving and print posture** — build the client, mount it from FastAPI after
   `/api`, use same-origin relative URLs, freeze scope before print. v2 already proved the
   deployment shape and the Letter/A4 page-count check.
5. **Historical records** in `docs/history/v2/`: the v2 state report, the signed release-gate
   refusal, the 128-vs-40 ticket note and the PostgreSQL startup diagnosis. They are evidence
   of what was learned and why v3 does not make the same claims. They are not gates.

## 3. Reused as pattern, rewritten

| Pattern | v2 source of the lesson | v3 implementation |
|---|---|---|
| Stable React Flow node types; `nodrag` on controls; explicit parent height; keyboard connect | `apps/web/src/canvas/notebook_canvas.tsx` | New six-card board; same failure modes are pre-empted, ~400 lines |
| One writer per branch; draft/saved/retry states; flush before fork/export; 409 never overwrites | `apps/web/src/sync/*`, storage CAS | Small Zustand store + `{base_rev}` save; 409 surfaces the draft |
| Branch fork is independent; parent is selected and revision checked in one transaction | `storage/migrations/001_core.sql`, `notebooks/branches.py` | Handbook SQL `INSERT … SELECT` fork; child ID caller-generated |
| Immutable source versions, content hash, private/shareable scope; review status independent of arithmetic | `research/sources.py`, `research/grounding.py` | Handbook schema + `locate_quote`; reviewer decision stored separately |
| Unknown ≠ zero ≠ blocked; requested ≠ feasible; formula returns a reason instead of a number | `simulation/formulas.py`, v2 status copy | Native in the handbook engine; UI must render three states distinctly |
| Fixture provider first, hosted adapter behind one explicit mode | `providers/replay.py`, `providers/hosted.py` | `FixtureProvider` + `GeminiProvider`, same seam, five actions only |
| A gate refuses when its preconditions are absent and states which process to wait for | `infra/ci/verify.sh` | New gate self-starts its SQLite server and refuses on a dirty/occupied port |
| Reversion proof: a test that passes before and after the fix is not a test | v2 wave notes | Each release-gate fix records the failing state it was proven against |

## 4. Thrown away — item by item, with cost

### 4.1 Backend modules (79 files, 32,739 lines) — 100% discarded

| Package | Lines | What it did | Why v3 does not carry it |
|---|---:|---|---|
| `api/` (15 files) | 2,885 | 47 routes, auth, CSRF, SSE event stream, app wiring | v3 has ~28 route operations, no accounts, no stream (the original ~12 estimate was superseded by the gap-closure pass) |
| `debate/` | 3,423 | Stakeholder personas, objections, bounded debate, revisions | Outside the five actions; no debate surface in v3 |
| `domain/` | 336 | Command envelopes, canonical hashes, error taxonomy | Replaced by strict Pydantic models and plain HTTP errors |
| `export/` | 963 | Lossless notebook archive/import | v3 exports are deterministic one-page documents, not archives |
| `notebooks/` | 97 | Branch list/fork/compare wrappers | Replaced by SQL + one compare selector |
| `orchestration/` | 2,971 | Frontier ranking, budgets, leases, runs, worker | v3 is synchronous; no queue, no worker, no lease |
| `providers/` | 791 | Replay/hosted model adapters, search | Pattern kept; code replaced by one `llm.py` |
| `reasoning/` | 7,007 | Decision gate, experiments, frontier, operators, transfer, reconstruct | v3's reasoning is the local engine + five previews |
| `research/` | 4,575 | Import, retrieval grounding, lineage, discovery, seed packets | v3 keeps exact quote matching only; no crawl/import |
| `retrieval/` | 1,992 | Scoped search, library import | Out of scope (handbook explicitly defers scanning) |
| `runs/` | 581 | Run control, scale seeding | No background runs in v3 |
| `simulation/` | 5,308 | Python formulas, operating model, scenarios | v3 has one JS engine; a second implementation is forbidden drift |
| `storage/` | 1,551 | Postgres pool, projections, snapshots, writer | Replaced by `db.py` + the handbook schema |
| `config.py`, `cli.py`, `__init__.py` | 257 | Settings, serve/worker CLI | Rewritten as a ~60-line settings + serve command |

**Cost.** 32,739 lines and the capability set that made v2 a multi-user durability product:
event-sourced replay, leases, snapshots, tenant isolation, debate and frontier. Those are not
in v3's release contract, but they were real work. The v2 branch remains runnable; this is a
product choice, not a claim that the code was bad.

### 4.2 HTTP surface and storage — discarded

- **47 endpoints → ~12.** Discarded: `/v1/dev/session`, `/v1/me`, CSRF, 10 notebook routes,
  5 source routes, 5 scenario routes, 5 frontier routes, 3 debate routes, 3 decision routes,
  2 experiment routes, 2 run routes, 2 export routes, 2 session routes.
- **9 PostgreSQL migrations → 1 SQLite schema.** Discarded: users, sessions, devices,
  notebook access, object heads, commits, events, runs, leases, ledger, retrieval scopes.
- **Concurrency controls that no longer have a job:** advisory locks, fencing tokens, lease
  renewal, ambiguous-timeout reconciliation, idempotent command IDs, SSE replay pages.

**Cost.** Multi-device sync, crash-safe event replay, role isolation and undo history are
gone. v3 replaces them with branch snapshots and a one-writer rule; a stale tab gets 409 and
keeps its draft. Undo is limited to graph edits (handbook §3, "Write ordering").

### 4.3 Contracts, tests, evals, docs — discarded

| Area | Size | Fate |
|---|---|---|
| `packages/contracts/` | 24 files, 10,057 lines, 10 schemas + AST enum guard | Discarded. Pydantic `extra="forbid"` models and TS types replace it; fewer moving parts, no generated-openapi drift |
| `services/api/tests/` | 42 files, 25,405 lines, 693 test functions (724 executed) | Discarded. v3 starts with 33 reference tests and adds ticket-specific tests |
| `apps/web/tests/unit/` | 12 files, 2,228 lines | Discarded. New selectors/store get focused tests |
| `tests/e2e/` | 26 files, 5,053 lines, 60 declarations / 72 executions | Discarded. One full journey + print page-count spec |
| `evals/` | 32 files, 11,541 lines | Discarded. No evaluation claim is made by v3 |
| `docs/waves/`, `docs/tickets/`, `docs/adr/`, `docs/releases/` | ~15 files | Discarded except four historical notes copied to `docs/history/v2/` |
| `infra/ci/verify.sh` | 326 lines total infra | Rewritten for SQLite and a self-started server |

**Cost.** 3,000+ assertions, a contract-drift guard, 72 browser executions and an eval corpus.
They protected a product that is being retired. Keeping them green would require keeping
Postgres, auth and the worker alive, which contradicts the v3 contract. The v2 tag preserves
them for inspection.

### 4.4 Backlog — discarded

The 60-task v2 handbook and milestones M7 (teaching, 98 h), M8 (hardening, 112 h), M9
(optional, 258 h) are dropped. **468 planned hours** of remaining v2 work are not migrated.
v3 replaces them with 21 tickets, 40 focused hours, plus 6 hours of rehearsal and 4 hours of
reserve (handbook §9). Even at double the estimate, v3 is smaller than the untouched v2 tail.

### 4.5 Claims that do not transfer

- The v2 release gate's refusal (`docs/history/v2/v2-release-gate-refusal.md`) is a finding
  about v2's field-benefit claim. v3 makes no launch recommendation and must not cite that
  refusal as evidence for or against itself.
- `provider_status()` was `mode=replay`, `hosted=False`. v3 keeps that honesty: fixture mode is
  the default and the release contract; a hosted run is recorded as "not exercised" unless a
  key is actually used.
- The M6.2 ticket's 128-vs-40 conflict was never resolved by editing the model. v3 uses the
  handbook's engine and worked rows (6/10, 8/10, 9, 11) as its only arithmetic authority.

---

## 5. Migration order

Each phase ends in a commit that passes the gate it introduces. The ticket's "Done when" in
the handbook is the acceptance test; `docs/v3/BACKLOG.md` carries the checklist.

| Phase | Tickets | What exists at the end | Gate before commit |
|---|---|---|---|
| 0 · Map | — | This document, backlog, status, handbook copy; v2 tagged `v2-final` | 33 reference tests pass in place |
| 1 · M1 First usable case | T01–T03 | Vite+FastAPI shell on one origin; engine wired; board with demand/process/capacity/score; 6→10 slider; predict; seed print | engine 17, health, web typecheck/unit/build, one browser smoke |
| 2 · M2 Editable simulator | T04–T05 | Typed cards/handles; inspector; serial compile; diagnostics; stale-result marking | compile-path unit tests + canvas journey |
| 3 · M3 Durable evidence | T06–T07 | SQLite CRUD; save ordering/409; sources with exact anchors; Field Log + Use this input | storage tests, save-conflict test, anchor tests |
| 4 · M4 Practice and proposal | T08–T10 | Fork/compare with conditions; drill mechanism/transfer/mastery; both one-page exports | fork independence, mastery rules, print page counts |
| 5 · M5 Manual edition | T11–T12 | Opportunity drawer; unfamiliar-domain seeds; five local templates; backup/restore; full offline flow | manual-edition checklist + restore test |
| 6 · M6 First live draft | T13–T14 | Strict five-action boundary; fixture provider; Deconstruct preview → accepted graph | contract fixtures, malformed-output rejection, budget refusal |
| 7 · M7 Five actions | T15–T17 | Challenge, Re-Wire apply-as-fork, drill framing, Battle Card selection | stale-revision test, approval-preservation test, no-write-on-preview |
| 8 · M8 Personal release | T18–T19 | 40-node latency measurement; Letter/A4 print checks; packaged serve; failure fixtures | full gate + release checklist |
| 9 · M9 First real day | T20–T21 | Rehearsal kit and record; reserve fixes | **human-gated** — recorded, never simulated |

**Ordering rules.**
1. No ticket starts before the previous phase's gate is green and committed.
2. A ticket is closed only against its handbook "Done when", not against "it renders".
3. Any reversion proof (fix a gate that failed) is recorded in the commit or `STATUS.md`.
4. The handbook is re-read at the start of every phase; line references are in the backlog.
5. If a v3 requirement is ambiguous, the handbook wins over v2 precedent; if the handbook is
   silent, choose the smaller surface.

## 6. What would change this decision

- If the user wants the v2 product back, `git switch master` (tag `v2-final`) restores it; no
  work is lost. The v3 branch never needs to carry v2 compatibility.
- If a hosted key becomes available, T13's adapter is the only change; the fixture path and all
  arithmetic remain the release contract.
- If the user asks for multi-user or remote access, that is a new product decision, not a v3
  ticket; the handbook explicitly serves one operator on loopback.
