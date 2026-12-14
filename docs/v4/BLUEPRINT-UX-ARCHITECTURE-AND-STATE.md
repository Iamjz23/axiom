# AXIOM v4 — Complete System State, Code Architecture & Option B Blueprint UX Redesign Specification

**Generated:** `2026-12-12` (local EST)  
**Target Vision:** Interactive, ComfyUI / Unreal Engine Blueprint–style visual system to deconstruct, adversarially test, reconstruct into AI-native workflows/careers, and verify operational leverage—without reading walls of text.  
**Execution Sequencing Agreed:** **Option A first** (resolve remaining Round 2 verification items & lock clean v4 gate receipt on `v4-completion`), **then Option B** (evaluate this spec and execute the Blueprint UI/UX overhaul on top of the locked v4 baseline).

---

## 1. Project Locations & Workspace Map

| Asset / Purpose | Absolute Path | Contents |
|---|---|---|
| **Main Repository** | `C:\Users\jerem\Projects\axiom` | Active git checkout (branch `v4-completion`, HEAD `34e991a` + uncommitted Round 1 fixes & CI receipts) |
| **Backend API Package** | `C:\Users\jerem\Projects\axiom\api\axiom\` | FastAPI app (`48` Python files + `schema.sql`), SQLite migrations, LLM adapter, domain rules, CI drills |
| **Frontend Application** | `C:\Users\jerem\Projects\axiom\web\src\` | React + React Flow UI (`43` panels, `68` domain modules, `2` deterministic JS engines, Zustand stores) |
| **Test Suites** | `C:\Users\jerem\Projects\axiom\api\tests\`<br>`C:\Users\jerem\Projects\axiom\web\tests\`<br>`C:\Users\jerem\Projects\axiom\tests\e2e\` | Pytest suite (`868` tests + `21` subtests), Vitest + engine suite (`950` web unit + `42` engine), Playwright E2E (`232` journeys) |
| **CI & Mutation Tooling** | `C:\Users\jerem\Projects\axiom\infra\ci\` | `verify.sh`, `mutants.mjs` (`278` mutations + `3` controls), `mutants.test.mjs`, replay verifier |
| **v4 Receipts & Reviews** | `C:\Users\jerem\Projects\axiom\docs\v4\` | `STATE.md`, `QUALIFICATION.md`, `2026-12-09_RELEASE.md`, `2026-12-11_DRIFT_REPORT.md`, `reviews\egm-loop-2026-12-11-r1.md`, `reviews\egm-loop-2026-12-11-r2.md`, `reviews\egm-loop-2026-12-12-r3.md`, `gate-receipt.json`, `mutation-receipt.json`, `restore-drill-ui.json`, `paired-evaluation.json` |
| **Implementation Handbook** | `C:\Users\jerem\Downloads\AXIOM-v4-Implementation-Handbook.md` | Authoritative v4 build & verification specification |
| **Solo Human-Study Artifacts** | `C:\Users\jerem\Documents\AXIOM-solo\` | Sealed Day 0 inputs (`SEAL-LOG.txt`), `RANDOM-LOG.txt`, and Day 1–2 `SOLO PROXY` outputs (`M2.4`, `UX-11`, `M8.2`) |
| **Isolated Solo Database & Backups** | `C:\Users\jerem\AXIOM-solo-data\axiom.db`<br>`C:\Users\jerem\AXIOM-solo-backups\axiom-20261212T000855Z.db` | Local SQLite state kept separate from production/real study records |

---

## 2. Current Project State & How Close AXIOM Is to Your End Goal

### 2.1 Verification & Review Status (Exact Observed State on `2026-12-12`)

1. **Automated Test & Verification Infrastructure (`CI OK`):**
   - **Full CI Gate (`bash infra/ci/verify.sh` → `docs/v4/gate-receipt.json`):** **`CI OK`** (`generated_at: 2026-12-12T08:59:17.445Z`, `exit_code: 0`, `555` inputs, `digest_sha256: 90c8a2ec9429f0d3e4eed957cb1545d95504a8ff92edc6939eae2c8c86970d60`):
     - Receipt self-test `28/28`, pack fixture `7/7` (`9` manifests), mutation self-test `26/26`, engine (`serial-week/1` & `routed-week/1`): **`42` passed**
     - Python API & ledger suite: **`868` passed + `21` subtests passed**, `restore_drill.py` `passed: true`
     - Web `typecheck` OK, Vitest unit suite: **`950` passed**, `web build` (`1356.21 kB`) & replay contract `12/12` OK
     - Browser journeys (Playwright): **`232` passed, `0` failed** (`marked_edits p95: 17.5 ms`, `dom_commit p95: 11.7 ms`, `first_painted_frame p95: 15.3 ms` with `0` overruns, `continuous_drag p95: 8.1 ms`)
   - **Restore UI Drill (`docs/v4/restore-drill-ui.json`):** Passed (`2026-12-12T08:48:23.456Z`, `observed_ms: 2686`, `input_digest_sha256: 95d26286bd3ec75c19ff663c7f92fceae8bcf3b24578da4804dff0a006bfeb8c`, all 6 restore/replay steps `true`, `1 passed`).
   - **Mutation Harness (`docs/v4/mutation-receipt.json`):** Refreshed across `4` shards after all Round 3 code/CI fixes (`2026-12-12T10:47:30.382Z`): **`278/278` real mutations caught**, **`3/3` no-op controls (`CONTROL-no-op`, `CONTROL-no-op-receipt`, `CONTROL-no-op-web`) `NOT CAUGHT`**.
2. **EGM Goldfish Audit Status (Post-Round 3 Remediation):**
   - **Closed cleanly through Round 3 remediation:** All Round 1/2 Blockers & Majors (`goldfish-a-2-1` clean `CI OK` gate receipt, `a-2-2` M5 evidence doc, `b-2-1`–`b-2-4` & `b-3-1`–`b-3-3` observed-split UI/typing/atomic-undo/counterfactual/comparison/diff fixes, `c-2-1` & `c-3-1` currency trigger test, `a-3-2`, `c-3-2`, `verify.sh:87`, `mutants.mjs` `stripAnsi`, and `routedProjection.ts` duplicate trailing note suppression).
   - **Contested/Accepted (`1`):** `goldfish-b-2-5` (preset count `4` on serial AP & packless `resultStrip.ts` contribution headline).
   - **Minor Deferrals / Nits:** Legacy `presets.ts`, `NodeInspector` `baselineSeconds` input, `InterviewRecord` 0-case option, `2026-12-09_RELEASE.md:1` historical filename/title, `field.py:538-581` `assessment_standing` `as_of`, and UX-11 `Blueprint.tsx` 23-button shell refactor (intentionally scoped into **Option B**).
3. **Human-Gated Qualification Tickets (`docs/v4/QUALIFICATION.md` & `C:\Users\jerem\Documents\AXIOM-solo\`):**
   - Day 0 seals done for all 7 tickets (`2026-12-11T17:35`); Day 1–2 `SOLO PROXY` runs done for **M2.4**, **M8.2**, and **UX-11 (Expert Review)**; Day 8+ solo tasks wait until **`>= 2026-12-18`**.
   - **0 of 7 external tickets are closed** (real outside operators, learners, buyers, screen-reader users, hosted live keys, and external UCI/BPI/O\*NET files remain open).

### 2.2 End-Goal Scorecard: How Close Is AXIOM Today?

| Pillar of Your Vision | Backend & Engine Readiness | Interactive UI / Human Experience Readiness | Honest Assessment vs. End Goal |
|---|---|---|---|
| **1. Drop target business / workflow / career → Deconstruct into modular nodes** | **High** (`actions.py:deconstruct`, `graph.py`, `skills.py`, `hydrate.ts`, `prepareCandidate.ts`) | **Low–Medium** (Hidden inside `AI actions -> Deconstruct` modal or form-heavy `ScenarioLibrary`) | The deconstruction schema works, but feels like submitting a form modal—not dropping a prompt onto a ComfyUI canvas and watching nodes fan out dynamically. |
| **2. Deterministic math, capacity bottlenecks & zero-hallucination money/counts** | **Very High** (`simulate.mjs`, `routed.mjs`, `project.ts`, `routedProjection.ts`) | **Medium** (Math runs on every graph state, but `Weekly result` clips below the fold at `1280×799` and overloaded pool nodes look visually identical to healthy nodes) | **Strongest asset in the entire project.** Needs visual exposure on cards and wires (animated congestion, overload badges, pinned HUD). |
| **3. Adversarial self-questioning / challenging weak assumptions** | **High** (`actions.py:challenge/audit/stress`, `stress.ts`, `designs.ts`, `friction.py`) | **Low** (Split across `AI actions` tabs, `StressPanel`, and `FrictionPanel`; results print as dense text bullets) | Engine knows *how* to attack weak assumptions, reversal thresholds, and absent reviewers, but the UI makes it feel like reading audit reports instead of fault-probing nodes on the graph. |
| **4. Reconstruct & discover AI-native adaptations / new opportunities (FDE style)** | **High** (`operators.ts` 6 operators, `mechanisms.ts`, `loop_api.py`, `outcomes.py`, `OpportunityPanel.tsx`) | **Low–Medium** (`LoopPanel` lives buried inside Inspector when a Decision/Process node is scrolled; `ActionPanel` `rewire` requires manual bookmark/revision gymnastics) | All the mechanics for FDE workflow transformation already exist in code, yet a user rarely discovers them without hunting through drawers. |
| **5. Real-world grounding, share boundaries & actionable exports** | **Very High** (`envelope.py`, `sources` span anchoring, `engagements.py`, `ExportPanel.tsx`) | **Medium** (`Export` defaults to `Interview card` instead of declared deliverable; withheld blocks don't link inline to the blocking private source) | World-class provenance & privacy architecture, held back by multi-tab modal friction and research jargon in everyday view. |
| **6. ComfyUI / Unreal Blueprint hands-on playability & rapid learning** | N/A (UI layer) | **Very Low** (`Blueprint.tsx` has 23 flat buttons, stacked 9-section left sidebar, read-only cards, research form leaks) | **Main gap keeping AXIOM from your end goal.** Code is ~85–90% built as an engine/ledger, ~25–30% there as a playful visual Blueprint environment. |

---

## 3. How the Current System Actually Works (Code-Cited Architecture Walkthrough)

This section documents how AXIOM currently operates end-to-end across its database, Python backend, deterministic JS engines, and React workspace.

### 3.1 Application Shell, Storage & Security Boundary
- **Local Single-Origin FastAPI Server (`api/axiom/main.py` & `api/axiom/cli.py`):**
  - `python -m axiom serve` (`cli.py:18-35`) sets `AXIOM_DATA_DIR` and launches Uvicorn against the factory `create_app()` (`main.py:66-140`).
  - `loopback_guard` middleware (`main.py:91-106`) restricts all `POST`/`PUT`/`PATCH`/`DELETE` requests strictly to loopback hosts (`ALLOWED_HOSTS` `main.py:37`) and same/Vite dev origins (`_allowed_origin` `main.py:46-63`).
  - Mounts **11 FastAPI routers** (`main.py:115-125`): `routes.py`, `actions.py`, `envelope.py`, `proof_routes.py`, `drawer.py`, `field.py`, `loop_api.py`, `friction_api.py`, `artifacts_api.py`, `import_depth_api.py`, and `skills_api.py`, plus the built Vite SPA (`web/dist`) at `/` (`main.py:127-130`).
- **SQLite Persistence (`api/axiom/schema.sql`, `schema 39`):**
  - `schema.sql` defines **54 tables** spanning:
    - Blueprint graphs & branching: `blueprints` (`L6`), `branches` (`L12`), `sources` (`L41`), `investigation_intents` (`L2458`).
    - AI & loop runs: `ai_runs` (`L149`), `loop_runs` (`L2510`), `loop_proposals` (`L2563`), `friction_records` (`L2666`).
    - Event/case imports & deterministic replay runs: `imports` (`L165`), `import_staging` (`L193`), `case_events` (`L212`), `event_objects` (`L252`), `decision_runs` (`L268`), `outcome_patterns` (`L493`), `outcome_hypotheses` (`L530`), `claim_dependencies` (`L544`), `state_transitions` (`L581`).
    - Trials, measurements & commercial/learning proof ledgers: `trials` (`L326`), `commercial_artifacts` (`L812`), `engagements` queries via `ledger_entries` (`L1309`), `buyer_experiments` (`L1412`), `offer_records` (`L1440`), `withdrawals` (`L1502`), `protocol_sessions` (`L410`), `assessments` (`L456`), and field study tables (`field_cohorts` `L1653` through `field_usability_reviews` `L2413`).
- **Graph Validation Boundary (`api/axiom/graph.py`):**
  - `GRAPH_SCHEMA_VERSION = 2` (`L21`, supporting legacy `1` via `LEGACY_GRAPH_SCHEMA_VERSIONS` `L22`).
  - Defines 7 node `Family` types (`L24`: `demand`, `process`, `constraint`, `decision`, `economics`, `evidence`, `action`), 5 edge `Relation` types (`L25-31`: `flows_to`, `uses_resource`, `attaches_evidence`, `targets`, `context`), explicit handle tuples (`RELATION_HANDLES` `L34-40`), and allowed source→target pairs (`_ALLOWED` `L42-52`). Incomplete graphs save cleanly; structurally illegal wires or self-links are rejected before hitting SQLite.

### 3.2 Deterministic Modeling & Simulation Engines (`web/src/engine/` & `web/src/domain/`)
AXIOM separates **drawing/prose** from **arithmetic**: LLMs never compute throughput or money.

1. **Serial Model (`web/src/engine/simulate.mjs` + `web/src/domain/project.ts`):**
   - `projectGraph(nodes, edges, requestedUnits)` (`project.ts:37`) strips titles, positions, and prose, compiling the board into integer-only steps/pools/gates (returning diagnostics rather than guessing when fields are missing).
   - `compileSerialPath` (`simulate.mjs:29-59`) enforces a single connected serial path `demand -> process+ -> economics` via `flows_to` handles `volume_out -> volume_in` with cycle/disconnect checks.
   - `simulate` (`simulate.mjs:164`) & `firstBreakEven` (`simulate.mjs:186`) compute capacity load, bottleneck pool, unit completion, and BigInt money arithmetic (`COST_SCALE = 3600n * 10000n` at `L4`, integer rounding `roundRatio` at `L87-90`).
2. **Routed Split Model (`web/src/engine/routed.mjs` + `web/src/domain/routedProjection.ts` + `web/src/domain/connections.ts`):**
   - Triggered whenever a `decision` (Split) card exists (`hasDecisionCard`, `routedProjection.ts:32-34`).
   - `connections.ts:47-73` (`allowsOutcomeMerge`) governs branching & post-split reunion (`standard_out` / `exception_out` arms merging at `economics` or shared trailing `process` nodes).
   - `projectRouted(nodes, edges)` (`routedProjection.ts:91+`) builds `RoutedSpec` / `RoutedObservedSpec` with `ROUTED_MAX_STEP_SECONDS = 86_400` (`L15`), reading `observedCases` when present (`routedCaseCounts` `L65-89`) or aggregate `standardCases`/`exceptionCases`/`missingCases` counts (`routedSpecCounts` `L44-63`).
   - `simulateRouted` (`routed.mjs:369`, version `routed-week/1` `L19`) simulates exact discrete cases (either aggregate counts or up to `MAX_OBSERVED_CASES = 10_000` ordered observed case objects validated by `observedList` `L81-95+`), outputting per-case dispositions (`RoutedCaseTrace`), pool utilization, held cases (including `MISSING_CLASSIFICATION` `L27`), and BigInt money results (emitting `"unknown"` whenever prices or costs are missing).
3. **Result Presentation, Diffing, Sweeps & Counterfactuals (`web/src/domain/`):**
   - `resultStrip.ts` (`StripModel` `L23-42`) drives the main headline metric (throughput, occupied time, or contribution) with explicit `"unknown"` / `"lower_bound"` honesty rather than showing `0`.
   - `routedComparison.ts:145` (`compareRouted`) + `sweep.ts` run baseline vs. branch sensitivity sweeps across volume/exception mixes (capped at `MAX_SWEEP_POINTS = 400`, `routedComparison.ts:71`).
   - `diff.ts:210` (`graphDiff`) computes node, field, edge, and assumption deltas between base and trial branches (`DiffMark` badges rendered on `Board.tsx`).
   - `counterfactual.ts:4, 198` (`flipSplitCases`, `verdictState`) evaluates reversal sensitivity and disputed assumptions across counterfactual cases.

### 3.3 AI Execution, Privacy Envelope, Skills & Adversarial Redesign (`api/axiom/` & `web/src/`)
1. **Skill Registry (`api/axiom/skills.py`):**
   - Declarative skill contracts (`REGISTRY_VERSION = "v1-2026-12-10"` `L29`) defining strict `OUTCOMES` (`draft`, `abstention`, `template_fallback`, `envelope_refusal`, `unavailable` `L34-42`), `SENDABLE` (`L45-52`), and `WITHHOLDABLE` (`L54-60`) vocabularies, verified against real test names (`L11-15`).
2. **One-Transaction Privacy / Authorization Envelope (`api/axiom/envelope.py`):**
   - `read_envelope` computes allowed/withheld scope across `sources`, `field_logs`, transitive dependency blockers, and `withdrawals` for 4 destinations (`markdown`, `print`, `provider`, `clipboard` `L50`) in one read transaction with a 5-minute TTL (`ENVELOPE_TTL` `L55`). Any read error fails closed (nothing leaves).
3. **AI Action Orchestrator (`api/axiom/actions.py`):**
   - Routes (`L1709-1773`): `deconstruct`, `challenge`, `rewire`, `drill`, `battle_card`, `run_skill` (`audit`, `stress`, `teach-defend`), and `usage`.
   - `_run` pipeline (`L1308-1706`):
     1. Verifies branch & optimistic `base_rev` match (`L1314-1322`), validates target node (`L1338-1347`).
     2. Reads `"provider"` envelope (`L1354`) and strips `_blocked_cards` / private lineage before building the LLM packet (`L1355-1372`)—private prose/notes never leave the machine.
     3. Reserves micro-USD budget (`_reserve` `L796`), invokes configured provider (`llm.py`: `FixtureProvider`, `OpenAICompatibleProvider` OpenCode/DeepSeek, or `GeminiProvider`), settles actual/reported spend (`_settle` `L851`, `L1621-1635`).
     4. Binds citations strictly to issued spans (`_bind_citations` `L872`, dropping unbound quotes with explicit warnings `L1615-1620`), checks reason binding (`_bind_reason` `L1049`), handles abstentions as valid non-failure outcomes (`measures = score_response(...)` `L1644-1673`), and caches response by `(request_id, request_hash, policy)` (`L1705`).
   - Frontend accept path (`web/src/domain/prepareCandidate.ts` + `web/src/panels/ActionPanel.tsx:22-97`): freezes a graph snapshot at preview time and verifies `branch_id` + `base_rev` + serialized payload haven't gone stale before committing an atomic transactional fork.
4. **Adversarial Stress, Failure-Seeking Loop & FDE Mechanism Operators (`web/src/domain/` & `web/src/panels/`):**
   - **6 Portable Operators (`operators.ts:13-75`):** `collect_earlier`, `standardize_artifact`, `batch_compatible`, `assist_and_review`, `change_ownership`, `change_offer` — each pairing an operational edit with an adversarial `countercase`.
   - **Mechanism Previews (`mechanisms.ts:55-70`) & Competing Designs (`designs.ts:18-53`):** Compute `MechanismPreview` patches/bindings purely from local branch metrics/ratios + explicit labelled assumptions (refusing unpermitted authority changes or demo constants).
   - **Failure-Seeking Loop (`LoopPanel.tsx:34, 126-132`, `loop_api.py`):** Evaluates presets (`collect_earlier`, `standardize_artifact`, `batch_compatible`, `assist_and_review`, `change_ownership`) within `RUN_BUDGET` (`maxReplays: 3, maxMinutes: 20`), surfacing counterexamples, added burdens, and unresolved evidence blockers across reloads.
   - **Stress Suite (`StressPanel.tsx:21-100`, `stress.ts`):** Runs adversarial stress patches (bad inputs, heavier exception mix, absent reviewer, delayed gate, fee refusal, rival offer + 2 controls) against the compiled routed baseline.
   - **Cross-Notebook Pattern Search & Friction (`api/axiom/outcomes.py`, `api/axiom/friction.py`, `OutcomeSearchPanel.tsx`, `OpportunityPanel.tsx`):** Searches `outcome_patterns` across notebooks with provenance/redaction protection (`_private_tokens` `outcomes.py:171`), evaluates `Candidate` tests (`ready` vs `check_first` vs `parked` in `OpportunityPanel.tsx:15-44`), and scores `InformationPurchase` alternatives (`friction.py`).

### 3.4 Current UI Shell & Why Humans Struggle (`web/src/screens/Blueprint.tsx`, `canvas/`, `inspector/`, `panels/`)
- **Workspace State (`web/src/state/blueprint.ts` `L733`, `web/src/state/workspace.ts` `L13-136`):** Zustand stores manage 20+ panel types (`PanelType` `workspace.ts:13`), `nodes`, `edges`, `branches`, `rev`, `sources`, and pending edge insertions.
- **Confirmed UX Failure Points from Live Audit (`C:\Users\jerem\Documents\AXIOM-solo\UX-11\defects.txt`):**
  1. **23-button flat chrome (`D-01`, `Blueprint.tsx:1012-1153`):** `Export`, `Sources`, `Field log`, `Trace`, `Return visit`, `Intent`, `Register`, `Drill`, `Opportunities`, `Templates`, `AI actions`, `Skills`, `Friction`, `Projects`, `Trials`, `Field protocol`, `Field outcomes`, `Review`, `Field records`, `Import`, `Cases`, `New seed`, `Print document` all compete equally across two rows.
  2. **Passive cards & occluded canvas (`D-02`, `D-05`, `Card.tsx:21-120`):** Canvas cards show static formatted strings; editing parameters requires digging through `NodeInspector.tsx` (`1,567` lines). Floating `div.board-toolbar` overlaps top-row cards, while `Weekly result` clips below the viewport at `1280×799` and overloaded pools don't visually signal failure on the graph.
  3. **Shattered experimentation loop (`D-07`):** Testing changes splits across `BRANCH -> Fork`, `Inspector -> Try on a branch`, `LoopPanel`, `ActionPanel`, `ComparePanel` (`1,468` lines), and `Trials`. No delete-branch button exists.
  4. **Hidden sharing & hold diagnostics (`D-03`, `D-04`, `D-06`, `D-08`):** `ExportPanel.tsx` defaults to `Interview card` rather than the case's declared deliverable, redacts fields silently without linking inline to the blocking private source, and leaks raw SHA hashes / research jargon (`D-11`: `M2.1`, `UX-11`, `bp_...`). *(Note: Round 1 Part A already fixed Evidence `Card.tsx` share chips, `NodeInspector` claim source info, and `apException.ts` `EXC-2061` alignment, but the underlying shell complexity remains.)*

### 3.5 How to Work With the Project Today (Developer & User Workflow)

**Running AXIOM Locally:**
1. **Build the frontend bundle** (required after any `web/` edits when serving from the unified FastAPI origin): `corepack pnpm build` in `C:\Users\jerem\Projects\axiom`.
2. **Start the server:** `uv run --project api python -m axiom serve --data-dir C:\Users\jerem\AXIOM-solo-data` (launches Uvicorn at `http://127.0.0.1:8000` with `FixtureProvider` by default—no API keys or cloud spend needed; pass `--port 8001` if running alongside another instance).
3. **Run full verification (`verify.sh`):** `bash infra/ci/verify.sh` runs schema/receipt checks, mutation harness self-tests, engine tests (`serial-week/1`, `routed-week/1`), Python `pytest`, DB restore drill, `pnpm --dir web typecheck` + Vitest + build + replay check, and Playwright E2E tests.
4. **Live AI mode (optional):** Set `OPENCODE_API_KEY` (or `GEMINI_API_KEY`) and `AXIOM_LIVE_MODEL=1`, verified via `uv run --project api python -m axiom smoke --check` (`docs/v4/LIVE-PROVIDER.md`).

**Current Day-to-Day User Flow (Why It Feels Like Maze Navigation):**

```mermaid
flowchart TD
    A["Open AXIOM (Start Gate)"] --> B["Pick Scenario + Fill Intent / Owner Metadata"]
    B --> C["Land on Canvas Behind 23 Topbar Buttons"]
    C --> D["Guess Which Door to Open"]
    D -->|Read numbers| E["Scroll Down to Clipped Weekly Result"]
    D -->|Edit step/pool| F["Click Node -> Scroll 20 Fields in NodeInspector"]
    D -->|Challenge / AI Idea| G["Open AI Actions Modal -> Pick 1 of 6 Tabs -> Bind Span Bookmark -> Run -> Fork"]
    D -->|Compare / Mechanisms| H["Open LoopPanel / ComparePanel / StressPanel Across Separate Drawers"]
    D -->|Handoff| I["Open Export -> Switch Away from Interview Card -> Hunt Redacted Source"]
```

---

## 4. Your Intention, End Goal & Multi-Interactive Visual Learning Philosophy

### 4.1 What You Are Trying to Build (Core Product Identity)
AXIOM is **not** a form-filling compliance database or a text-heavy Q&A chatbot. Your core intention is an **interactive, spatial engineering playground**—inspired directly by **ComfyUI** and **Unreal Engine Blueprints**—for people who think in **systems, nodes, wires, and live cause-and-effect**:
- **Drop any real-world target** (a traditional business, an operational workflow, or a human career/role) onto a Blueprint canvas.
- **See the machine visually:** Watch how demand enters, where work branches (`standard` vs `exception`), which human/machine resource pool chokes (`160/120 min`), where negative friction/waste happens, and which assumptions lack real evidence.
- **Learn through hands-on experimentation (not prose):** Drag parameters on cards, pull new wires, inject adversarial stresses (`Probe`), rewire nodes into AI-native patterns (`Synthesize` / `Reforge`), and watch the downstream economics, bottlenecks, and failure points react **instantly**.
- **Continuous evolution (FDE mindset):** Discover *negative* failure dynamics in legacy operations and convert them into *positive* AI-native adaptations—then stress-test those adaptations again before exporting a tight battle card or bounded pilot proposal.

### 4.2 Designing for Visual, Hands-On, Multi-Interactive Learners
People who learn best spatially and visually disengage immediately when confronted with long paragraphs, multi-column text rubrics, or chat transcripts. To serve visual/kinesthetic mastery, every core mechanic should follow **4 multi-interactive principles**:
1. **Direct Manipulation Over Form Filling:** Moving a slider or dragging a node into a wire is a primary learning act. Seeing a downstream pool gauge flip from crimson (`133% Blocked`) to green (`82% Clear`) teaches constraint theory in 2 seconds without reading a paragraph.
2. **Simultaneous Multi-Signal Feedback:** When you touch one card, **three visual layers update together**: the card’s mini-gauge, the wire thickness/pulse color, and the bottom Telemetry HUD (`Served / Bottleneck / Contribution Delta`).
3. **Visual Discovery Over Recall:** Instead of remembering what `collect_earlier` or `batch_compatible` means from a handbook, users browse a **visual node palette** showing shape/wire effect and drag patterns directly onto wires to test what breaks or improves.
4. **Compressed 1-Line Telemetry Cards Instead of Essays:** AI reasoning (`Probe` / `Synthesize`) never dumps a 300-word explanation modal—it spawns crisp **visual micro-cards wired directly to the node under inspection**, each showing `[Mechanic] · [Numeric Delta] · [1-Phrase Caveat]`.

---

## 5. Why the Current UI Is So Complicated & What We Are Lacking

Beyond missing widgets, five architectural mismatches explain why AXIOM currently feels exhausting to operate:

1. **Equal-Weight Complexity Leak (23 Topbar Doors):** `Blueprint.tsx:1012-1153` places creative modeling (`AI actions`, `Sources`, `Export`, `Compare`) side-by-side with empirical study bookkeeping (`Field records`, `Field protocol`, `Field log`, `Return visit`, `Drill`, `Skills`, `Trials`). A builder exploring workflows gets hit with academic/compliance terminology before changing a single node.
2. **Spatial Split Between Inspection & Simulation:** Cards on `Board.tsx` (`Card.tsx`) do not respond inline—you click a card, turn your eyes to the far-right `NodeInspector.tsx` (`1,567` lines), change a number, then look down to a clipped `Weekly result` footer (`UX-11 D-02`) to see if anything happened.
3. **Disconnected Experimentation Loop (`D-07`):** Finding what breaks (`StressPanel`), generating adaptations (`LoopPanel`, `ActionPanel`), and comparing branches (`ComparePanel`) live in three unrelated modals that don’t visually overlay their diffs onto the graph in a unified flow.
4. **Static Display Nodes Instead of Live Parametric Widgets:** ComfyUI nodes feel addictive because every node exposes interactive knobs/sliders/toggles right on the card, and changing a parameter immediately ripples downstream. AXIOM’s `Card.tsx` is a passive text rectangle.
5. **Opaque Wires Instead of Telemetry Flow Visualization:** `Board.tsx:42-48, 110` draws thin static lines (`1.6px`, fixed colors/dashes). Users cannot visually spot congestion, queue buildup, stall risk, cost drag, or blocked privacy boundaries flowing across the graph at a glance.
6. **Weak Entry Experience & Hidden Opportunity Deck:** `ScenarioLibrary.tsx` asks users to fill out `Intent` metadata before reaching the canvas, and precedent/opportunity engines (`outcomes.py`, `friction.py`, `OpportunityPanel.tsx`) hide behind separate topbar buttons instead of inspiring edits directly alongside the node library.

---

## 6. Option B Target Experience: User Flow & Blueprint Architecture

### 6.1 Target Hands-On User Flow (`Blueprint Studio`)

```mermaid
flowchart LR
    S["1. Drop Target\n(Business / Workflow / Career)"] --> D["2. Auto-Deconstruct\nModular Node Graph on Canvas"]
    D --> M["3. Play & Tweak Inline\nSliders + Drag Wires -> Live Bottleneck Glow"]
    M --> P["4. Probe ⚡ on Weak Node\nSpawn Fault Chips & Inject Stress Live"]
    P --> R["5. Synthesize ✨ / Reforge\nFan Out 2-4 Ghost AI-Native Nodes + Deltas"]
    R --> A["6. Snap Best Variant to Branch\nVisual A/B Delta Overlay Across Nodes"]
    A --> P
    A --> E["7. 1-Click Actionable Export\nBattle Card / Pilot Proposal (Auto-Selected)"]
```

- **Time to First Insight:** Under **30 seconds** (drop target → glowing bottleneck + live fault probe), zero multi-modal hunting.
- **How Iteration Feels:** `Tweak Slider -> Probe Weak Spot -> Reforge with AI Node -> Watch Bottleneck Shift -> Re-Probe`. You literally *play* with the workflow until a resilient AI-native topology emerges.

### 6.2 Naming System (Replacing Corny "Doubt" & "Burst Idea" Names)

To fit an Unreal Engine Blueprint / ComfyUI / Systems Engineering feel—crisp, technical, advanced, never generic chatbot phrasing—here is the recommended naming pair plus 3 alternatives for your review:

| Concept (What It Does Engine-Wise) | **Recommended Primary Name** | Alternative Option 1 (Unreal / Systems) | Alternative Option 2 (Adversarial Eng.) | Alternative Option 3 (FDE / Strategy) |
|---|---|---|---|---|
| Challenges assumptions on a node/edge, triggers `stress` / `challenge` / `audit` / reversal checks | **`Probe`** *(panel/overlay: **Fault Probe**)* | **`Breakpoint`** | **`Red-Team`** | **`Pressure Test`** |
| Deconstructs/rewires a node/wire using `rewire`, `LoopPanel` mechanisms & `outcomes` to spawn structural AI-native variants | **`Synthesize`** *(short node CTA: **Reforge** / **Fork AI**)* | **`Derive Branch`** | **`Topology Mutate`** | **`Adapt / Reforge`** |

> **Why `Probe` + `Synthesize` (or `Reforge`):**
> - In Unreal / engineering tools, you **Probe** a node/signal to expose fragility, invalid assumptions, and failure modes under load (`stress` + `challenge` + `friction`).
> - Once you see what breaks, you **Synthesize** (or **Reforge**) that node or bottleneck sub-graph into 2–4 concrete structural **Mechanism Forks** directly on the canvas—each backed by deterministic `routed-week/1` / `serial-week/1` math and explicit assumptions.

---

### 6.3 Core Architectural Pillars of the Redesign

#### Pillar 1: Split Chrome into Two Workspaces — `Blueprint Studio` vs. `Field & Proof Mode`
- **Top Header in `Blueprint Studio` (Max 5 Controls + Telemetry):**
  1. **Target / Case Switcher** (open existing blueprint, import log/CSV, or drop a new Business / Workflow / Career seed)
  2. **Branch Pill Bar** (`Baseline` | `+ Variant` | `Compare Overlay` | delete branch)
  3. **Live Run Status** (`recomputing...` / `saved rev N` / `14 cases served · blocked at Clerk`)
  4. **Handoff / Export** (defaults automatically to the case's declared artifact—e.g., Disposition Memo or Pilot Proposal—with 1-click Print / Markdown)
  5. **Mode Switch `[Studio ▾ | Field & Proof]`** (top-right): Clicking `Field & Proof` reveals all research/compliance drawers (`Field records`, `Field protocol`, `Trials`, `Drill`, `Skills`, `Sources`, `Register`) in an organized audit workspace. Zero study features are lost; CI/replay contracts remain intact, while everyday modeling is 10x cleaner.
- **Pinned Single-Row Telemetry HUD (Bottom of Canvas):** Always visible inside `1280×799`—shows `[Served Cases]`, `[Primary Bottleneck & Load %]`, `[Held / Unverified Count]`, `[Weekly Economics / Delta vs Baseline]`, and a clickable `[N Blockers / Redactions]` pill.

#### Pillar 2: ComfyUI-Style Left Palette + Drop-to-Deconstruct Start
- **Zero-Friction Start Overlay on Blank Canvas:** Instead of an Intent form blocking entry (`Blueprint.tsx:2076-2088`), drop users onto an active grid with a compact floating **"Blueprint Injector"** bar:
  - Choose type pill: **`Business` | `Workflow` | `Career / Role`**
  - Type or pick a target (or attach a source doc / event log) → click **`Deconstruct`**.
  - AXIOM calls `/api/actions/deconstruct` + auto-lays out connected nodes (`Demand -> Process -> Split -> Arms -> Pools -> Economics`) and immediately pulses the **#1 capacity bottleneck** and **#1 weak assumption**.
- **Collapsible Left Node & Pattern Library (ComfyUI Drawer):**
  - **Primitives:** `Demand`, `Process Step`, `Split / Triage`, `Resource Pool`, `Economics`, `Evidence Pin`
  - **Negative Friction / Pathologies** *(auto-tagged from `friction.py` & workflow failure modes)*: `Manual Re-keying`, `Missing-Field Hold`, `Single-Approver Gate`, `Context-Switch Penalty`
  - **FDE AI-Native Adapters** *(bound to `operators.ts` & `mechanisms.ts`)*: `AI Intake Pre-Check`, `Rule-Split Classifier`, `Exception Batching`, `Copilot Draft + Human Verify`, `Authority Shift`
  - **Interaction:** Drag any card directly onto empty canvas or onto any glowing wire (`InsertableEdge.tsx`) → it inserts in-place, asks at most 1–2 missing local numbers inline, and updates the live simulation immediately.

#### Pillar 3: Direct-Manipulation Node Cards & Visual Flow Wires
Upgrade `Card.tsx` and `Board.tsx` so users understand the entire system just by looking and dragging:
- **Inline Mini-Widgets on Cards (`Card.tsx`):**
  - **Process Card:** Inline slider/stepper for **Active Time (min)** and quick toggle for **Batch Size** or **Role Pool**, plus a compact **Cost / Gate pill**. Hovering reveals **`[Probe ⚡]`** and **`[Synthesize ✨]`**.
  - **Constraint (Pool) Card:** Live radial/bar utilization gauge right on the card face (`160 / 120 min · 133% BLOCKED` in amber/crimson when constrained, green when Slack > 0).
  - **Split (Decision) Card:** Interactive ratio slider (`Standard 60% / Exception 40%`) + quick switch to `Observed Case List` badge (`N observed · M held`).
  - **Evidence Card:** Clear compact pill (`Shareable` vs `Private — Redacts Export`) + verified/disputed state + 1-click source quote preview popover.
- **Visual Wire Semantics (`Board.tsx` + `InsertableEdge.tsx`):**
  - Encode **flow intensity & health** in stroke width, dash style, and subtle directional animation:
    - Thick solid green/slate = healthy flowing volume
    - Pulsing amber/crimson = queue congestion / hitting bottleneck pool (`uses_resource` or downstream `flows_to`)
    - Dotted gold = `attaches_evidence` (`private` links visibly flagged with a small lock icon on the midpoint pill)
  - Clicking an edge's midpoint pill toggles live inspection (`32 cases routed here · 14 blocked at Review`), or inserts an FDE adapter card right on that wire.

#### Pillar 4: On-Node **`Probe`** & **`Synthesize`** Interactive Canvas Loops (No Walls of Text)
This is where AXIOM becomes an interactive discovery & evolution engine instead of a form viewer:

1. **Click `Probe` on Any Node or Edge:**
   - **Under the hood:** Queries `challenge` / `audit` (`actions.py`), local `stress.ts` perturbations, and `counterfactual.ts` reversal points scoped to *just that node and its neighborhood*.
   - **Visual output on canvas (1-line Fault Chips, not essay modals):** Spawns **2–3 compact attached Fault Chips** docked right beneath/beside the node:
     - `[Load +40%: Clerk hits 224/120m (-11 cases)]`
     - `[Gate Fails: 30% malformed invoices stall at Intake]`
     - `[Unverified Assumption: "Hold expires 30d" is private / untested]`
   - **Hands-on interaction:** Toggle any Fault Chip **`[Inject Fault]`** ON/OFF → the deterministic engine (`routed.mjs` / `simulate.mjs`) temporarily applies that stress condition live on the canvas so you watch downstream nodes break in real time!

2. **Click `Synthesize` (or `Reforge`) on a Bottleneck / Faulted Node:**
   - **Under the hood:** Combines `mechanisms.ts` (`OPERATORS` `collect_earlier`, `standardize_artifact`, `batch_compatible`, `assist_and_review`, `change_ownership`), `actions.py:rewire`, `LoopPanel` simulation scoring, and `outcomes.py` cross-notebook precedent matches (`OutcomeSearchPanel`).
   - **Visual output on canvas (Ghost Adaptation Nodes):** Fans out **2–4 translucent dashed Ghost Nodes** connected off that target node via preview wires, each fitting in a **3-line telemetry card**:
     - Header: Operator icon + Title (e.g., `AI Intake Pre-Check · collect_earlier`)
     - Delta bar: **`+8 served/wk` · `-52m Clerk` · `$+$340/wk`** *(or **`0 gain — Reviewer still blocks`** if the math proves the change only shifts the bottleneck!)*
     - Adversarial Caveat: **`Needs: 15s AI latency + Intake retry guard`** *(1 short phrase, tied to `countercase`)*
   - **Hands-on Evolution Loop:**
     - **Hover a Ghost Node:** Highlights affected downstream nodes & previews delta in the bottom HUD.
     - **Click `Apply on Branch`:** Converts the ghost node into real editable nodes on a child branch (`forkPrepared` atomic revision safety kept intact!), updates canvas diffs (`edge-diff--added`, `changed` badges), and lets you run **`Probe`** again on the *newly reconstructed AI-native node* (`Deconstruct → Probe → Synthesize → Re-Probe → Evolve`)!

#### Pillar 5: Unified Visual Branch Diff & Industry Discovery Deck
- **In-Place Variant Comparison:** Replace separate `Fork`, `Try on a branch`, `Loop`, and `Compare` flows with an **A/B Overlay Toggle** in the top branch bar:
  - Every modified/added node shows clean `Before -> After` delta tags directly on the node card (`16m -> 4m`, `15 -> 23 served`), while incompatible comparison guards (different cohort, currency, or deadline) surface as crisp inline yellow warnings with exact reasons.
  - Adding **`Delete Branch`** fixes UX-11 `D-07` directly.
- **Visual "Industry / Negative-to-Positive" Inspiration Strip (Optional Dock Tab inside Left Drawer):**
  - Instead of burying `outcomes.py`, `friction.py`, and `OpportunityPanel` in 3 separate topbar modals, expose a visual **"Signals & Precedents" deck**: small filterable cards (`Precedent from similar workflows`, `Verified Failure / Tradeoff`, `Ready Test Candidate`) showing numeric lift + failure conditions that you can **drag onto a node to apply or probe**.

---

## 7. Phased Implementation Plan for Change (`Option B` Roadmap)

Execute strictly **after Option A locks `v4-completion` cleanly**, on a new branch (e.g., `v4.1-blueprint-ux`):

| Phase | Goal | Concrete Changes & Files | Expected Impact |
|---|---|---|---|
| **Phase 1: Mode Split & Canvas Unblock** | Eliminate visual clutter (`D-01`, `D-02`, `D-05`) without touching backend/math | Split `Blueprint.tsx` header into **5 primary controls + Mode Switch (`Studio` vs `Field & Proof`)**; dock `.board-toolbar`; pin 1-row bottom **Telemetry HUD** above fold; auto-select declared artifact in `ExportPanel.tsx` with inline private-source links; add **Delete Branch** | Immediate cognitive relief; keeps all v4 proof drawers 1 click away inside `Field & Proof` |
| **Phase 2: Live Card Widgets & Telemetry Wires** | Turn static nodes/edges into direct-manipulation simulation controls | Add compact inline steppers/sliders on `Card.tsx` (step minutes, pool capacity, standard/exception mix) wired to optimistic store edits; render overload heat gauges directly on `constraint` cards; upgrade `Board.tsx` / `InsertableEdge.tsx` strokes to show flow congestion + private lock badges | Instant kinesthetic feedback (`drag parameter -> see jam move`); replaces 80% of sidebar scrolling |
| **Phase 3: On-Node `Probe` & `Synthesize` Loops** | Bring AI challenge, stress testing & mechanism generation onto the canvas | Replace modal-only flows in `ActionPanel.tsx`, `StressPanel.tsx`, and `LoopPanel.tsx` with node-hover CTAs: **`Probe`** spawns toggleable 1-line Fault Chips that inject `stress.ts` perturbations live; **`Synthesize`** fans out 2–4 preview Ghost Nodes from `mechanisms.ts` + `rewire` with computed `routed.mjs` deltas & 1-click branch apply (`prepareCandidate.ts`) | Delivers the core `Deconstruct -> Probe -> Synthesize -> Evolve` loop visually with zero walls of text |
| **Phase 4: Left Node Palette, Precedents & Drop-to-Deconstruct Start** | Frictionless onboarding & visual industry learning | Add collapsible ComfyUI left drawer (**Primitives**, **Negative Friction**, **FDE AI Patterns**, plus visual **Signals & Precedents** deck from `outcomes.py`/`friction.py`) supporting drag-onto-wire insertion (`InsertableEdge.tsx`); replace form-heavy `start-gate` with floating **Drop Target -> Deconstruct** injector | Enables exploratory industry learning & rapid FDE prototyping from cold start |
| **Phase 5: Unified Visual Diff & Test Preservation** | Lock quality & keep v4 verification guarantees intact | Merge `ComparePanel` branch overlay onto live canvas badges (`edge-diff`, node delta pills); preserve stable `data-testid` hooks inside `Field & Proof Mode`; update Playwright UX journeys (`tests/e2e/`) and verify `verify.sh` + perf probes stay `< 100ms` p95 | Zero silent regressions; interactive canvas stays responsive under continuous drag |

---

## 8. Guardrails That Must NOT Break During Redesign

Option B is purely an **interaction, visual-hierarchy, and frontend workflow overhaul**. Every backend safety guarantee from v4 stays untouched:
1. **No LLM Arithmetic:** All counts, bottlenecks, minutes, and money stay 100% computed by `simulate.mjs` (`serial-week/1`) and `routed.mjs` (`routed-week/1`) over BigInt cents.
2. **Fail-Closed Privacy Envelopes (`envelope.py` + `actions.py`):** Private sources, private field logs, and withdrawn claims still block outward exports and LLM provider packets before leaving the machine; redactions stay visible and gain inline links to the blocking source.
3. **Span-Anchored Citations & Valid Abstentions (`actions.py` + `skills.py`):** Probe/Synthesize claims still require bound source spans or explicit assumption tags, and honest abstentions/unknowns never render as fake `0`s.
4. **Transactional Revision Forks (`prepareCandidate.ts` + `store`):** Accepting a `Synthesize` ghost node commits atomically against exact `(branch_id, base_rev)`—zero half-written graphs.
5. **E2E Selector Compatibility Strategy:** Keep stable `data-testid` / route IDs in `Field & Proof Mode` (and preserve keyboard navigation, `200%` zoom, forced-colors, and reduced-motion compliance audited in `QUALIFICATION.md`).

---

## 9. Next Steps & Evaluation Checklist for You

1. **Immediate (Option A — Clean v4 Baseline Locked):**
   - `docs/v4/gate-receipt.json` (`CI OK`, `232/232` Playwright), `docs/v4/restore-drill-ui.json`, and `docs/v4/mutation-receipt.json` (`278/278` real caught, `3/3` controls `NOT CAUGHT`) are all green on the final tree; only the external/human-gated Day 8+ (`>= 2026-12-18`) items stay open.
2. **Your Evaluation of Option B (This Document):**
   - Confirm your preferred naming pair from **Section 6.2** (`Probe` + `Synthesize` / `Reforge` vs alternatives).
   - Confirm whether **Phase 1–5** order in **Section 7** matches how you want to experience the app, and note any changes to card controls or palette patterns.

---

## 10. Complete File & Line Reference Index (Verified Against Tree)

### 10.1 Backend (`C:\Users\jerem\Projects\axiom\api\axiom\`)

| File | Verified Symbols & Lines | Role & Logic |
|---|---|---|
| `main.py` | `ALLOWED_HOSTS` (`L37`), `_allowed_origin` (`L46-63`), `create_app` (`L66-140`), `loopback_guard` (`L91-106`), router mounts (`L115-125`), static SPA (`L127-130`) | FastAPI factory, single-origin security boundary restricting mutations to loopback/dev origins, mounts 11 API routers and `web/dist`. |
| `cli.py` | `_serve` (`L18-35`), `_backup` (`L38-53`), `_smoke` (`L56-66`), `build_parser` (`L69-90`) | `python -m axiom` CLI (`serve`, `backup`, `smoke`) managing `AXIOM_DATA_DIR`, Uvicorn boot, timestamped DB backups, and optional live smoke. |
| `schema.sql` | 54 tables (`L6` `blueprints` through `L2729` `protocol_assessment_evidence`) | Schema 39 SQLite relational model: graphs/branches/sources, `ai_runs`/`loop_*`/`friction_records`, imports/case events, trials/commercial ledgers, and field study tables. |
| `graph.py` | `GRAPH_SCHEMA_VERSION = 2` (`L21`), `LEGACY_GRAPH_SCHEMA_VERSIONS` (`L22`), `Family` (`L24`), `Relation` (`L25-31`), `RELATION_HANDLES` (`L34-40`), `_ALLOWED` (`L42-52`) | Graph contract validator allowing partial drafts while rejecting illegal relations, ports, duplicate IDs, or self-wires before persistence. |
| `envelope.py` | `Destination` (`L50`), `ENVELOPE_TTL` (`L55`), module contract (`L1-29`) | Single-transaction authorization reader computing active scopes, transitive blockers, and withdrawals for `markdown`, `print`, `provider`, and `clipboard`. Fails closed. |
| `skills.py` | `REGISTRY_VERSION` (`L29`), `OUTCOMES` (`L34-42`), `SENDABLE` (`L45-52`), `WITHHOLDABLE` (`L54-60`), `validate_registry`/`validate_test_cases` (`L11-15`) | Declarative AI skill registry publishing allowed inputs, privacy send/withhold lists, and response outcomes (`draft`, `abstention`, `template_fallback`, `envelope_refusal`, `unavailable`). |
| `actions.py` | `_reserve` (`L796`), `_settle` (`L851`), `_bind_citations` (`L872`), `_bind_reason` (`L1049`), `_validate_refs` (`L1174`), `_run` (`L1308-1706`), endpoints (`L1709-1773`) | Orchestrates `deconstruct`, `challenge`, `rewire`, `drill`, `battle-card`, `audit`, `stress`, `teach-defend`: optimistic branch lock, privacy strip, spend reservation, span-anchored citation enforcement, abstention scoring, and caching. |
| `paired.py` | `_blank` (`L22`), `summarise` (`L54`), `compare` (`L107`), `require_complete` (`L175`) | Paired fixture vs. live/offline evaluation metrics comparing action outcomes, abstentions, citation rejections, and spend. |
| `outcomes.py` | `_withdrawn_ids` (`L44`), `_private_tokens` (`L171`), `_redaction_problem` (`L274`), `create_pattern` (`L293`), `review_pattern` (`L391`), `list_patterns` (`L417`), `transfer_view` (`L461`), `create_hypothesis` (`L501`), `pool` (`L627`), `search_patterns` (`L677`) | Cross-notebook pattern repository with private token leakage checks, explicit sample-pooling rules, and transfer hypothesis tracking. |
| `friction.py` | `FrictionRecord` (`L58`), `CandidateOutcome` (`L188`), `InformationPurchase` (`L217`), `prioritise` (`L303`), `independent_demand` (`L329`), `generate_alternatives` (`L404`), `friction_packet` (`L492`) | Structures observed workflow friction, ranks discriminating information purchases, and builds alternative operational candidates. |
| `engagements.py` | `observed_on` (`L111`), `record_artifact` (`L235`), `get_engagement` (`L442`), `list_engagements` (`L451`), `create_learning_record` (`L508`), `advance_learning` (`L541`) | Commercial money chain & learning state-machine enforcement (`customer_problem` -> `signed_order` -> `invoice` -> `cash_receipt` -> `refund`) with currency and chronology triggers. |
| `field.py` | `_current_ids` (`L525`), `assessment_standing` (`L538`), `create_cohort` (`L604`), `create_enrolment` (`L687`), `record_enrolment_event` (`L799`), `record_interview` (`L1009`), `record_disagreement` (`L1136`) | Field cohorts, consent, rehearsal exclusion from denominators, interviews, perspective disagreements, usability sessions, destination proofs, and historical `as_of` immutability. |
| `drills.py` | `build_v1_database` (`L113`), `build_v13_database` (`L132`), `upgrade_and_verify` (`L267`), `backup_and_restore` (`L294`), `rollback_to_version` (`L319`), `interrupted_migration_is_atomic` (`L333`), `newer_than_supported_is_refused` (`L369`), `record_shadow` (`L653`), `shadow_projection` (`L706`), `ui_input_files` (`L1100`), `release_drill` (`L1185`), `run_all` (`L1291`) | Migration upgrade/rollback/backup verification harness and UI restore digest verifier. |

### 10.2 Frontend (`C:\Users\jerem\Projects\axiom\web\src\`)

| File | Verified Symbols & Lines | Role & Logic |
|---|---|---|
| `engine/simulate.mjs` | `ENGINE_VERSION` (`L2`), `compileSerialPath` (`L29-59`), `validate` (`L61-84`), `roundRatio` (`L87-90`), `simulate` (`L164`), `firstBreakEven` (`L186`) | Zero-dependency deterministic `serial-week/1` simulator with BigInt cent/second math (`COST_SCALE`) and single rounding at the end. |
| `engine/routed.mjs` | `ROUTED_ENGINE_VERSION` (`L19`), `MISSING_CLASSIFICATION` (`L27`), `MAX_OBSERVED_CASES` (`L33`), `observedList` (`L81-95`), `compileRouted` (`L137`), `simulateRouted` (`L369`) | Deterministic `routed-week/1` split-branch simulator handling both class counts and ordered discrete observed case lists (up to `10,000`), outputting per-case trace dispositions & BigInt money. |
| `domain/project.ts` | `projectGraph` (`L37-60`) | Compiles visual serial nodes/edges into integer engine inputs (`simulate.mjs`) or structured error diagnostics. |
| `domain/routedProjection.ts` | `ROUTED_MAX_STEP_SECONDS` (`L15`), `hasDecisionCard` (`L32-34`), `routedSpecCounts` (`L44-63`), `routedCaseCounts` (`L65-89`), `projectRouted` (`L91`) | Compiles schema-2 split graphs into `RoutedSpec` / `RoutedObservedSpec` while enforcing step duration bounds (`86,400s`) and pool attribution. |
| `domain/connections.ts` | `relationForHandles` (`L25-30`), `allowsOutcomeMerge` (`L47-73`), `validateConnection` (`L80`) | Connection grammar validator controlling legal handle pairs, resource/evidence/action links, and post-split reunion rules at `process` / `economics` nodes. |
| `domain/operators.ts` & `mechanisms.ts` & `designs.ts` | `OPERATORS` (`operators.ts:30-75`), `MechanismPreview` (`mechanisms.ts:55-70`), `DesignKind` (`designs.ts:18`) | The 6 portable transformation operators, ratio-bound local patch generators, and 3-way competing design comparison (`current_practice`, `low_tech`, `ai_assisted`). |
| `domain/prepareCandidate.ts` | `GraphSnapshot` (`L16`), `PreparedCandidate` (`L31-40`) | Pure candidate graph compiler ensuring accepted AI previews match the frozen revision cleanly before transactional fork. |
| `domain/resultStrip.ts`, `routedComparison.ts`, `counterfactual.ts`, `diff.ts` | `StripModel` (`resultStrip.ts:23`), `MAX_SWEEP_POINTS` (`routedComparison.ts:71`), `compareRouted` (`L145`), `flipSplitCases` (`counterfactual.ts:4`), `verdictState` (`L198`), `graphDiff` (`diff.ts:212`) | Result headline honesty rules, sweep comparisons (`<= 400` points), counterfactual reversals, and structural branch diffs. |
| `state/blueprint.ts` & `workspace.ts` | `useBlueprint` (`blueprint.ts:733`), `PanelType` (`workspace.ts:13`), `useWorkspace` (`L136`) | Zustand stores holding graph state, optimistic revisions, branch tree, sources, and active modal drawer state. |
| `screens/Blueprint.tsx` | `showReturnBanner` (`L582`), `topbar__actions` (`L1012-1153`), `start-gate` (`L2076-2088`), `PanelHost` (`L2091-2175`) | Top-level application shell hosting the 23 header actions, return banner, start gate, React Flow board, and 43 panel routes. |
| `canvas/Board.tsx`, `Card.tsx`, `InsertableEdge.tsx` | `styledEdges` (`Board.tsx:50-110`), `FAMILY_LABEL`/`metrics`/`lensLine` (`Card.tsx:11-120`), `InsertableEdge` (`InsertableEdge.tsx:35-60`) | React Flow canvas rendering nodes, lens readouts, layer dashes, `+` insertable edges, and routed case-arm pills. |
| `inspector/NodeInspector.tsx` & `panels/` | `NodeInspector.tsx` (`L1-60`), `ActionPanel.tsx` (`L29-120`), `LoopPanel.tsx` (`L34, L126-132`), `StressPanel.tsx` (`L21-100`), `ComparePanel.tsx` (`L69-90`), `ExportPanel.tsx` (`L65-90`), `OpportunityPanel.tsx` (`L45-60`), `OutcomeSearchPanel.tsx` (`L55-60`) | Form inspectors and drawer views exposing AI actions, mechanism loops, adversarial stress runs, branch comparisons, redaction-aware exports, candidates, and precedent search. |
