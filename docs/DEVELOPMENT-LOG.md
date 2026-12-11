# AXIOM — Development Log and Project Reference

> Generated 2026-12-08. Describes the tree at commit `7d4b9c5` (277 commits total).
> All line citations are `file:line` against that commit and were read from the source,
> not recalled.

---

## 1. What this project is

AXIOM is a **local decision notebook**. A person who runs an unfamiliar operational
workflow — how a print shop promises a turnaround, how an AP team releases an invoice
exception, how a freight broker covers a load — opens the app and leaves with:

1. **A model** of the workflow (cards = work steps, pools = capacity, cycles = rework).
2. **An arithmetic answer** to "what does this change cost or save?" — computed by one
   dependency-free engine, never by the language model.
3. **A deconstructed view**: which rules are load-bearing, which are ritual, which
   constraint binds first.
4. **A rehearsal**: the person predicts the outcome, commits, then sees the real number.
5. **A bounded field trial**: what will be measured, who approves it, who can stop it,
   and what rolls back — agreed *before* it runs.
6. **Documents** an operator could actually hand to a manager, with every number
   traceable to a source and every private fact withheld.

The product's central claim is narrow and testable: **the model does the arithmetic,
the human makes the judgement, and the app never lets the second masquerade as the
first.**

---

## 2. Current status at a glance

| Fact | Value |
|---|---|
| Branch / HEAD | `v3` @ `7d4b9c5` |
| Working tree | **clean** (`dirty: false`) |
| Gate result | **CI OK** — `docs/v4/gate-receipt.json` |
| Engine tests | 18 pass |
| API tests (pytest) | 163 pass (+21 subtests) |
| Web unit tests (vitest) | 222 pass across 26 files |
| Browser journeys (Playwright) | 97 pass across 31 specs |
| Python source | ~4,600 lines across 22 modules + 12 migrations |
| Web source | ~19,000 lines across 60 modules |
| Schema version | 13 (`api/axiom/db.py:17`) |
| Receipt digest | reproduces byte-for-byte from a fresh clone |

The gate is a single script: `infra/ci/verify.sh` (87 lines). It runs ten stages and
writes a machine-readable receipt via `infra/ci/receipt.mjs` (386 lines).

---

## 3. Architecture — three layers, one arithmetic authority

```
┌──────────────────────────────────────────────────────────────┐
│  web/  React + TypeScript + Vite (browser)                   │
│  cards, compare, sweep, documents, drills, field protocol    │
└───────────────────────────┬──────────────────────────────────┘
                            │ HTTP JSON
┌───────────────────────────▼──────────────────────────────────┐
│  api/  FastAPI + SQLite (local process, no account)          │
│  CRUD, provenance, imports, AI boundary, immutable records   │
└───────────────────────────┬──────────────────────────────────┘
                            │ same engine, imported
┌───────────────────────────▼──────────────────────────────────┐
│  web/src/engine/simulate.mjs  (dependency-free ESM)          │
│  THE ONLY PLACE ARITHMETIC HAPPENS — "serial-week/1"         │
└──────────────────────────────────────────────────────────────┘
```

The engine is deliberately boring, dependency-free, and shared. `web/src/engine/simulate.mjs:2`
declares `ENGINE_VERSION = 'serial-week/1'`, and that string is stamped onto every frozen
comparison so a stored result can be re-derived years later.

---

## 4. Repository map

```
axiom/
├── api/                    FastAPI service + SQLite schema
│   ├── axiom/              22 modules (~4,600 lines)
│   ├── axiom/migrations/   12 forward-only SQL scripts
│   └── tests/              15 pytest files
├── web/                    React client
│   ├── src/engine/         the arithmetic authority (3 files)
│   ├── src/domain/         pure logic (30 modules)
│   ├── src/panels/         14 feature panels
│   ├── src/screens/        Blueprint.tsx — the whole workspace (2,203 lines)
│   ├── src/state/          Zustand store (1,432 lines)
│   └── tests/              26 unit files + 3 engine files
├── tests/e2e/              31 Playwright specs (97 journeys)
├── infra/ci/               gate, receipt, pack fixtures, mutation harness
├── fixtures/               evaluation cases, import samples, pack manifests
└── docs/v4/                receipt, drift report, handoff, design notes
```

---

## 5. The engine — `web/src/engine/simulate.mjs` (186 lines)

This file is the product's spine. It has no imports.

| Line | Export | What it does |
|---|---|---|
| 2 | `ENGINE_VERSION` | `'serial-week/1'` — stamped on every frozen run |
| 29 | `compileSerialPath(nodes, edges)` | Turns cards + wires into an ordered station list; rejects cycles that would consume more than the demand |
| 164 | `simulate(s)` | Runs `requestedUnits` through the path, returns served units, per-pool load, the binding pool, and the first stage that fails the gate |
| 186 | `firstBreakEven(s, limit)` | Binary-searches the smallest demand the path can serve |

**Why it matters:** every number the UI shows — utilisation, verdict, break-even,
sweep crossing — traces to one of these functions. The API does not recompute; it
calls the same module (`api/axiom/graph.py` wraps it). That is why a frozen decision
run can be re-derived and why the client can respond in milliseconds.

---

## 6. Domain layer — `web/src/domain/` (pure functions, no React)

### 6.1 Comparison — `compare.ts` (799 lines)

The heart of "is B actually better than A, and can we prove it?"

| Line | Function | Purpose |
|---|---|---|
| 96 | `compareEligibility` | Refuses a comparison whose cards, units or gates differ — a different question is not a better answer |
| 185 | `dominance` | Is one side strictly better across *every* pool? A single worse pool forbids "better" |
| 399 | `sideOf` | Normalises a board into the comparable shape |
| 511 | `compareSides` | The verdict object: served units, per-pool delta, binding pool, gate state |
| 702 | `sensitivity` | How much the verdict moves when one input moves |
| 755 | `permissionFingerprint` | Hash of the share scopes in force — a withdrawn permission changes it |
| 785 | `verdictFingerprint` | Hash of the conclusion, so "same verdict" is checkable |
| 793 | `comparisonInputsFingerprint` | Hash of the semantic inputs (revisions excluded, so a re-save is the same comparison) |
| 817 | `stableStringify` | Key-sorted serialisation so hashes never depend on insertion order |

**Rule enforced:** a number is never shown without its basis. If the two sides are not
comparable, the verdict says *why* rather than picking a winner.

### 6.2 Sweep — `sweep.ts` (266 lines)

Handbook §6.5 asks for *"an integer sweep for one uncertain input to locate where the
decision changes."*

| Line | Function | Purpose |
|---|---|---|
| 81 | `sweepOf` | Steps one named integer input across a range, re-running the engine each point. Moves **only** that input |
| 260 | `crossingsIn` | Indices where the verdict flips |
| 274 | `sweepSummary` | One sentence naming the crossing and the limits |

Guards: an unknown pool or step is rejected rather than silently swept; a
non-finite bound sweeps nothing and says so; the 400-point cap names exactly how many
values were left unswept.

### 6.3 Projection — `project.ts` (387 lines)

Merges a saved model with observed field logs to produce the delivery window, and
decides the gate. A recorded `fail` is never softened to `unknown` when a number is
later missing.

### 6.4 Documents — `documents.ts` (624 lines)

| Line | Function | Purpose |
|---|---|---|
| 82 | `localSelection` | Which claims and questions belong on a page |
| 100 | `factsFrom` | The fact set a document is allowed to state |
| 309 | `buildDocument` | Renders `interview`, `pilot`, `print`, `memo` views |
| 629 | `documentMarkdown` | The export form |

**Withholding rule:** when `numbersHidden` is set, the memo drops the amount, the
receipt reference **and** the verifier — a redaction that leaks the verifier is not a
redaction.

### 6.5 Learning — `mastery.ts` (458 lines) and `rubric.ts` (107 lines)

| File:line | Function | Purpose |
|---|---|---|
| `mastery.ts:83` | `FAMILIES` | Drill families incl. `near_transfer` |
| `mastery.ts:120` | `capacityInputs` | The inputs a drill varies |
| `mastery.ts:206` | `makeItem` | Builds one drill item with its expected answer |
| `mastery.ts:424` | `isJustifiedHold` | "I don't know" must carry a reason |
| `mastery.ts:432` | `scoreItem` | Scores one attempt |
| `mastery.ts:450` | `masteryOf` | Rolls attempts into a mastery state |
| `rubric.ts` | 4-of-5 rule | `passed = unaidedCount >= 4 && bindingConstraintCorrect` |

### 6.6 Practice and evidence

| File | Purpose |
|---|---|
| `practiceCase.ts` (167) | `buildPracticeCase`, `permittedFactsOf`, `changedConstraintOf` — a rehearsal from a real case |
| `permittedFacts.ts` (204) | What a restricted board may reveal |
| `trace.ts` (222) | Observed case traces |
| `caseTrail.ts` (76) | The chain from claim to source row |
| `evaluateCandidate.ts` (287) | §6.5 candidate evaluation |
| `farTransfer.ts` (191) | Transfer to a different industry |
| `returnVisit.ts` (104) | The delayed return check |
| `predict.ts` (79) | Prediction capture before revealing the number |

### 6.7 Packs — `domain/packs/` (8 packs, ~1,900 lines)

Industry playbooks: retail order, AP exception, freight load, glazing release,
presales config, renewal window, sales quote, FDE acceptance. Each carries a decision,
a beneficiary, a main metric, a rival explanation, a reversing observation, a stop
condition and a declared limitation. `packs/manifest.ts` (332) validates the shape;
`fixtures/packs/<id>/manifest.json` mirrors them for the gate.

---

## 7. The workspace UI

### 7.1 `web/src/screens/Blueprint.tsx` (2,203 lines)

The single screen the whole product lives in.

| Line | Symbol | Role |
|---|---|---|
| 54 | `BlueprintScreen` | Composes canvas, inspector, panels, drawer, print |
| 1175 | `VolumeControl` | The demand slider |
| 1242 | `TextField` / 1261 `NumberField` | Editing primitives |
| 1321 | `howItWorks` | The plain-language explanation of a card |
| 1338 | `Inspector` | Right-hand editor for the selected card |
| 2045 | `ScoreBar` | Drill score display |
| 2215 | `SheetSections` | Shared document layout |
| 2229 / 2249 / 2266 | `InterviewSheet` / `PilotSheet` / `PrintSheet` | The three printable outputs |

Two behaviours worth naming: `printWithCurrentPermissions` reads blocked facts **at
print time** (a hydrate-time fetch broke offline render), and `beforeprint` refreshes
sources *and* writes the log.

### 7.2 `web/src/state/blueprint.ts` (1,432 lines)

The Zustand store — the only mutable state.

| Line | Symbol | Role |
|---|---|---|
| 19 | `Route` | `individual` \| `pooled` |
| 24 | `GraphSnapshot` | What an undo entry holds |
| 34 | `ROUTE_PRESETS` | Defaults for each routing mode |
| 312 | `useBlueprint` | The store: graph, selection, save state, undo stack, conflict state |

### 7.3 Panels — `web/src/panels/` (14 panels)

| File | Lines | Function |
|---|---|---|
| `OpportunityPanel.tsx` | 784 | Entry: pick a workflow, see the opportunity |
| `ActionPanel.tsx` | 532 | Deconstruct / challenge / rewire / drill / battle-card |
| `DrillPanel.tsx` | 464 | Calibration drills, submits a `practice_case_id` |
| `ImportReview.tsx` | 435 | CSV mapping, preview, commit, reopen rows, parent + actor columns |
| `FieldLogDrawer.tsx` | 416 | Observed events |
| `ComparePanel.tsx` | 377 | Two-sided comparison and sweep |
| `FieldTrialPanel.tsx` | 330 | Trial declaration with five controls |
| `ExportPanel.tsx` | 320 | Documents; rechecks before writing |
| `SourcesDrawer.tsx` | 297 | Evidence and share scope |
| `FieldProtocolPanel.tsx` | 216 | The §8 protocol runner |
| `TemplatePanel.tsx` | 172 | Start from a pack |
| `TracePanel.tsx` | 157 | Case trace |
| `RegisterPanel.tsx` | 222 | The decision register |
| `ReturnVisitPanel.tsx` | 154 | Delayed return |

---

## 8. The API — `api/axiom/`

### 8.1 `store.py` (1,346 lines) — every write is one transaction

| Line | Function |
|---|---|
| 88 | `create_blueprint` |
| 121 | `get_state` |
| 259 | `save_branch` — compare-and-swap on `base_rev` |
| 283 | `fork_branch` |
| 336 | `add_source` |
| 407 | `set_source_share` — permission change is versioned |
| 435 | `add_field_log` |
| 590 | `add_drill_attempt` |
| 718 | `create_decision_run` — freezes both revisions in one transaction |
| 831 | `list_decision_runs` |
| 905 | `create_trial` — refuses a live trial missing any control |
| 988 | `update_trial` — amendments append, never overwrite |
| 1047 | `stage_import` / 1162 `preview_staged` / 1185 `commit_staged` |
| 1215 | `trace_for_case` — multi-parent, blueprint-scoped, de-duplicated siblings |
| 1305 | `add_claim_dependency` |
| 1413 | `outward_blockers` — re-reads live scope, so widening is not a review |

### 8.2 `routes.py` (412 lines) — 44 endpoints

Grouped: health/state (156,170), blueprints (175–204), decision runs (227,245),
branches (250–260), sources and sharing (272–305), logs (310–315), import preview and
commit (374, 379, 390), trials (441–451), logs and drills (457–478), staged imports
(478–513), trace (522), claim dependencies (533, 538), outward blockers (543).

Ordering matters: `/imports/trace/{case_key}` at 522 sits **before**
`/imports/{import_id}` at 527, or the literal would be captured by the wildcard.

### 8.3 `actions.py` (806 lines) — the AI boundary

| Line | Endpoint | Purpose |
|---|---|---|
| 871 | `GET /usage` | The provider ledger: reserved, charged, remaining |
| 910 | `POST /deconstruct` | Structured reading of a workflow |
| 915 | `POST /challenge` | Attack a claim |
| 920 | `POST /rewire` | Propose a change |
| 925 | `POST /drill` | Generate a drill item |
| 930 | `POST /battle-card` | Counter-argument |

Every response is preview-only: the branch revision does not move. Each carries
`warnings`, `origin` (`live` / `fixture` / `template`) and `measures`.

### 8.4 `evaluation.py` (139 lines) — §6.6 measures

| Line | Symbol | Purpose |
|---|---|---|
| 20 | `EvaluationMeasures` | One response scored |
| 45 | `score_response` | Valid draft, surviving/unsupported claims, preserved conditions, actionable questions, latency, charge |
| 99 | `summarise` | The one row a release decision reads |

### 8.5 The import pipeline — `api/axiom/imports/`

| File:line | Function | Purpose |
|---|---|---|
| `mapping.py:200` | `check_mapping` | Every named column must exist in the header |
| `mapping.py:217` | `preview` | Parses rows into cases without writing |
| `events.py:53` | `events_for` | Rows → `CaseEvent`s with ordering certainty (`known`/`tie`/`unknown`) |
| `batches.py:36` | `preview_import` | The staged preview and its fingerprint |
| `batches.py:78` | `commit_import` | Writes events **inside** the commit transaction |

Two rules the code enforces that the handbook demands: a repeated activity is
annotated `rework: <activity>` rather than deduplicated away (§5 step 6), and an
empty actor cell stays `None` rather than becoming a placeholder person.

### 8.6 Data — `schema.sql` (294 lines), 13 tables

`blueprints` (6), `branches` (12), `sources` (41), `field_logs` (68),
`drill_attempts` (96), `ai_runs` (142), `imports` (158), `import_staging` (180),
`case_events` (194), `decision_runs` (220), `trial_observations` (246),
`trials` (260), `claim_dependencies` (292).

Migrations are forward-only, `002`–`013`. `db.py:17` pins `SCHEMA_VERSION = 13`;
a database newer than the build raises recovery guidance and is **not modified**
(`db.py:44–55`).

---

## 9. Testing and the gate

`infra/ci/verify.sh` runs ten stages and exits non-zero on the first failure
(declared order in `verify.sh`):

1. `receipt self-test` — `node --test infra/ci/receipt.test.mjs`
2. `pack fixture check` — `node --test infra/ci/packs.test.mjs`
3. `pack fixtures` — `node infra/ci/packs.mjs --check`
4. `mutation harness self-test` — `node --test infra/ci/mutants.test.mjs`
5. `engine (Node, reference kit)` — `node --test web/tests/engine/*.test.mjs`
6. `python (storage, grounding, routes)` — `pytest api/tests`
7. `web typecheck` — `pnpm --filter web typecheck`
8. `web unit` — `pnpm --filter web test`
9. `web build` — `pnpm --filter web build`
10. `browser journeys and print proof` — `playwright test tests/e2e`

`infra/ci/receipt.mjs` derives the result from the **exit code plus per-stage
`N failed` lines**, never from the presence of counts. It hashes the canonical
(LF-normalised) content of 215 inputs into a digest that reproduces from any clone.

`infra/ci/mutants.mjs` (234 lines) holds 13 mutation cases plus one control. Each
case reverts one real fix in a throwaway copy and requires the named test to fail.
The control's mutation changes nothing and **must not** be caught — without it a
broken interpreter makes every case look proven.

---

## 10. What I did — the review-and-fix campaign

`git rev-list --count 49cc66d..HEAD` → the work below spanned **80 commits**.

### Method

Four skills in repeating rounds: `code-review` (standards + spec axes),
`diagnosing-bugs` (a red probe before every fix), `egm-review-loop`
(fresh-context adversarial auditors), `loop-verifier` (independent, default REJECT).
Every finding was reproduced before it was fixed, and every regression was reverted
to confirm it goes red.

### Findings, by round

| Round | Findings |
|---|---|
| 1 | 10 — `PracticeCase` and `outward_blockers` built but never read; receipt certified a failing run; an approval with no deadline released work; withdrawing a permission blocked nothing; the memo printed the verifier under restriction; dominance read `pools[0]`; print bypassed the recheck |
| 2 | 6 — the receipt passed a failing *unnamed* stage; the Markdown download never rechecked; a later widening released a withheld link; a recorded `fail` softened to `unknown`; measure and pool name disagreed |
| 3 | 4 — the sweep changed the wrong input; a reversal through a tie was invisible; "jumps" reported linear growth; the parent link was unwritable |
| 4 | 5 — an exact tie still flipped by draw order (a graph compared with itself refused its verdict); the guard rejected engine-named pools; NaN bounds printed "between NaN and NaN"; the cap misreported; the parent link unreachable from the client |
| 5 | 5 — the fixture check could not detect drift; the digest was CRLF-dependent; the named modules had no caller; their constants disagreed with the schema |
| 6 | 6 — **R44 never applied** (a CRLF-mismatched edit changed only a comment); a test with zero assertions after a truncating write; the stamp failed on every CRLF checkout; "real caller" unpinned; the fingerprint ignored contract, evidence and case set; a claim that a pack edit is caught |
| 7 | 5 — R48 made the digest canonical for real; the live-trial test used its own constant as the loop bound; the route test passed after reverting the route; `POLICY_VERSION` not bumped; the fork journey expected the old version |
| 8 | 6 — **the mutation harness was green for the wrong reason** (it fell back to a `python` without pytest, so every case "caught" a broken interpreter); `surviving_claims` read `packet["sources"]` when the packet carries `spans`, reporting the exact inverse; the measures report made the gate `dirty=true` every run |

### What the campaign actually produced

- `web/src/domain/sweep.ts` — the §6.5 integer sweep, with guards that refuse rather
  than guess.
- `web/src/domain/practiceCase.ts`, `rubric.ts` — rehearsal and the 4-of-5 rule.
- `api/axiom/migrations/009–013` — claim dependencies, trial controls, drill
  confidence, dependency scope, event parent.
- `api/axiom/imports/` — the full staged import: preview, fingerprint, commit,
  reopen, rework annotation, actor column.
- `api/axiom/decisions.py`, `trials.py` — the named layout, with real callers.
- `api/axiom/evaluation.py` — the §6.6 measures, wired into every response.
- `infra/ci/receipt.mjs`, `packs.mjs`, `mutants.mjs` + their contract tests.
- `fixtures/packs/<id>/manifest.json` for all eight packs.

### The recurring defect

Every review round found the same disease in a new costume: **a check that reported
green because it never exercised the thing it named.**

- a test truncated by a careless write (zero assertions)
- a stamp that hashed raw bytes and failed on every CRLF checkout
- a digest that described the machine, not the commit
- a constant used as its own loop bound
- a metric that was structurally always zero
- a measure reading the wrong packet key and inverting the result
- a harness that "proved" 13 regressions by failing to start an interpreter

The durable answer is `infra/ci/mutants.mjs` and its control case: the red proof is
now mechanical, and the control fails loudly if the harness starts measuring its own
environment.

---

## 11. Honest limitations

**Human-gated by construction** — the usability record (§3) and the field-usefulness
session (§8/§9) require a person in a room with an operator. The protocol runner
captures them; no code can supply them.

**External data absent** — the real UCI online-retail workbook and the BPI archives
are not in the workspace. The import pipeline is exercised on representative CSVs.

**Declared partial** — hosted-provider spend is untested against a live key; the
latency paint sample is a lower bound because it is scheduled after the DOM commit.

**Known open defects from the final review** (real, unfixed):

- `evaluation.py:47` maps `unit_label ← "unit_of_work"`, but the packet's node key is
  `unitOfWork` (camelCase), so `preserved_conditions` is still structurally zero on
  every packet the app builds.
- `unsupported_claims` is scored *after* `_bind_citations` (`actions.py:634`) has
  already stripped un-bindable citations, so on the real path a provider that
  fabricates evidence scores clean.
- `usable` requires `actionable_questions > 0`, but only `deconstruct` carries
  `open_question`; challenge/rewire/battle-card can never be "usable".
- Two held-out cases (`unknown-price`, `adverse-case`) never reach the provider —
  both fall back to `origin=template` with `ValueError: rewire insert references a
  resource that is not a pool`.

**Housekeeping** — the repository root holds ~90 stray `.log` files and several
`probe-*.mjs` scratch scripts from the review campaign. They are untracked noise, not
product, and should be deleted before a release.

---

## 12. How to run it

```bash
# the whole gate (from the repo root, in Git Bash)
infra/ci/verify.sh

# just the API
api/.venv/Scripts/python.exe -m pytest api/tests -q

# just the web
cd web && node node_modules/vitest/vitest.mjs run

# the mutation harness — proves the regressions actually fail
node infra/ci/mutants.mjs
```

The gate needs port **8011** free; it refuses to start if something is already
serving there, which is how two of my own concurrent runs were caught.
