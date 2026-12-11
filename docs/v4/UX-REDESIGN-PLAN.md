# UX-01…UX-08 implementation plan (Waves 4–5)

Prepared 2026-12-09 from a read-only study of the tree at `v4-completion`, for the drift items
D-15, D-30, D-31, D-33, D-60…D-67 in [`2026-12-09_DRIFT_REPORT.md`](2026-12-09_DRIFT_REPORT.md).
Handbook: chapter 6 (UX-01…UX-08), the performance rule in chapter 2, and the module seams
table.

## Facts the plan depends on

- `state/blueprint.ts` `connect()` drops `sourceHandle`, and `connectFromConnection` never
  forwards it. Dragging from a split's `exception_out` therefore takes the first free arm.
  W5a fixes this.
- `comparisonInputsFingerprint` (`compare.ts`) hashes the whole payload: a moved card or a
  context edge changes it. Add `domain/semantic.ts` for the semantic digest, and leave the
  old fingerprint unchanged, because freeze uses it.
- `Blueprint.tsx` re-runs `projectGraph` on every drag frame (its memo is keyed on the
  identity of `nodes`). The Inspector calls the projection without a memo. Key both on the
  semantic digest.
- `onNodesChange` never calls `record()` for a position move, so a drag cannot be undone.
- React Flow 12 already has `connectOnClick`. W5a is mostly announcements, the keyboard path
  and tests.
- `graph.py` `EdgeIn` is strict. Edge annotation fields need an API change.
- Cards use `role=article` with `aria-pressed`. More than 19 journeys call
  `getByRole("article",{name:/Process: …/})`. Keep the role and the name prefix; replace
  `aria-pressed` with `aria-current`.
- `#start-gate` appears only when there are no blueprints. A new blank-database spec deletes
  every blueprint with `page.request.delete` first.
- Every new spec changes the receipt's journey count.

## Frozen selector contract (every ticket keeps these)

- **Top bar and branch bar:**
  - The open buttons: `#open-export`, `#open-sources`, `#open-fieldlog`, `#open-trace`,
    `#open-return`, `#open-register`, `#open-drill`, `#open-opportunities`, `#open-actions`,
    `#open-ai`, `#open-projects`, `#open-trials`, `#open-protocol`, `#open-import`,
    `#open-library`.
  - Status and creation: `#save-state`, `#health-version`, `#new-seed(-kind)`, `#new-word`,
    `#print-card`.
  - Branches and history: `#branch-select`, `#fork-name`, `#fork-button`,
    `#compare-button`, `#undo-edit`, `#redo-edit`.
  - Case: `[data-hydrated]`, `#case-brief`, `#case-*`.
- **Rail and canvas:**
  - Inputs and route: `#orders-slider`, `#orders-input`, `#route-individual`,
    `#route-pooled`, `#lens-*`.
  - Connect form: `#connect-source`, `#connect-relation`, `#connect-context-label`,
    `#connect-target`, `#connect-button`, `#connect-error`.
  - Wires and adding: `.wire-list`, `#delete-<edgeId>`, `#add-process`, `#add-decision`.
  - Cards: `.react-flow__node[data-id]`, `getByRole("article",{name:/Family: title/})`.
- **Inspector:**
  - Containers and controls: `getByTestId("inspector-body")`, `#focus-toggle`,
    `#trace-selected`, `#tab-*`.
  - Fields and actions: all `#field-*`, `#delete-node`.
  - Links out: `#open-claim-source`, `#evidence-open-sources`, `#practice-open-drill`.
- **Result strip:**
  - Load and output: `#requested-load`, `#requested-state`, `#feasible-units`,
    `#contribution`, `#result-note`.
  - Constraint: `#bottleneck`, `#decision-driver`.
  - Pools: `[data-pool]`, `#pool-table`, `#pool-contributors`.
  - Feedback: `#score-error`, `#result-announcement`.
- **Drawers:**
  - Selectors: `.drawer`, `.drawer-backdrop`, `.drawer__head`, a button named "Close".
  - Behaviour: Esc closes the drawer, and focus returns to the control that opened it.
- **Library:**
  - Screens: `#start-gate`, `#scenario-library`, `#library-panel`.
  - Routes: `#route-role`, `#route-operation`, `#route-business`, `#route-prompt` (the text
    is free).
  - Starts: `#pack-*`, `#start-seed`, `#start-accounting`, `#start-blank`, `#start-custom`,
    `#custom-*`.
  - Search and cards: `#source-route`, `#library-search`, `#library-cards [data-pack]` (nine
    cards).
- **Compare:** `#sweep-block`, `#sweep-summary`, `#sweep-table`, `#sweep-jumps`,
  `#sweep-coverage`, `#sweep-limits`.
- **Latency:** `latency.spec.ts` needs a 40-node board, and `#requested-load` must repaint in
  under 50 ms at p95.
- **Tab order:** `keyboard-session` tabs by id with a limit of 200 presses. The outline must
  be one roving tab stop.

## Order of extraction from Blueprint.tsx

1. Create `state/workspace.ts` (a separate store for UI state that is not saved) and
   `shell/PanelHost.tsx`. Together they replace the 15 booleans and the focus-trap effect.
2. Move code without changing it, one commit per move, checked with
   `git diff --color-moved`. These commits are exempt from the 600-line cap:
   - `ScoreBar` → `panels/ResultStrip.tsx`
   - `Inspector` → `inspector/NodeInspector.tsx`
   - the routed and projection memos → `state/derived.ts`
   - the rail → `shell/LeftRail.tsx`
   - the top bar → `shell/TopBar.tsx`
3. Leave print, export, the outward recheck and the assessments where they are.

## Domain modules (new files with unit tests; they can run in parallel)

| Module | Exports and behaviour |
|---|---|
| P1 `domain/outline.ts` | `buildOutline(nodes, edges, projection)` returns rows: title, unit, incoming and outgoing route, issue, and neighbours by relation. |
| P2 `domain/survivor.ts` | `nearestSurvivor(prev, removedIds)` |
| P3 `domain/routeEdit.ts` | `planInsert`, `planConnect`, `legalTargets(pin)`, `describeRejection`. Every plan goes through `validateConnection`. An insertion removes the old wire first, then validates the two new wires. |
| P4 `domain/semantic.ts` | `semanticDigest`, `isEngineEdge`. Ignores positions and annotation edges. |
| P5 `domain/resultStrip.ts` | `stripModel(mainMetric, projection, routed, saveState, rev, period)` |
| P6 `domain/diff.ts`, `domain/counterfactual.ts` | `graphDiff`, `verdictState`. States: paused or parked, tie, disputed evidence, incomplete graph, unknown buyer threshold. Each state names the smallest missing measurement and its owner. |

## W4a — Shell

- **W4a.1 Active-panel descriptor.**
  - The descriptor is `{type, targetId?, invokerId}`, set with `openPanel` and cleared with
    `closePanel`. Opening a second panel replaces the first.
  - `PanelHost` takes the focus-trap and return-focus logic unchanged.
  - Tests: `workspace.test.ts` and `panel-descriptor.spec.ts`.
- **W4a.2 Move-only extraction.** Move ResultStrip, NodeInspector and `state/derived.ts`.
  `derived.ts` memoises on `semanticDigest` (needs P4). Behaviour does not change.
- **W4a.3 Result strip follows the main metric.** The label is contribution, throughput, or
  occupied minutes in a pool. Add the period, the run status and the revision. Keep the ids
  and add `data-metric`. Acceptance:
  - The AP pack does not say "Modeled contribution".
  - The retail pack keeps "Modeled contribution".
  - The accounting pack's `#contribution` still reads "unknown".
- **W4a.4 Left rail.**
  - Search and add: filter the nodes, and add a process or a split.
  - An outline in which a click selects the card.
  - Inputs, Route, Connect and Wires stay as `<details open>`.
- **W4a.5 Edge selection.**
  - Board: add `onEdgeClick` and widen `interactionWidth`.
  - Store `selectedEdgeId`. Selecting a node, undo, redo, deleting the edge and applying a
    graph all clear it.
  - `inspector/EdgeInspector.tsx` shows the relation, the endpoints, the contract and the
    evidence, with a remove action.
- **W4a.6 Nearest-survivor focus.** When the selected object is removed, focus moves to the
  nearest survivor (P2) and a live message says "X was removed; focus moved to Y". Undo
  restores a sensible selection.

## W4b — Launch, intent and return

- **W4b.1 API, next free schema (W3a took 26; the migration is 027 or later).**
  - Table `investigation_intents`, one row per blueprint, inherited by forks:
    - `blueprint_id` (primary key, cascading foreign key)
    - `path`: role, workflow or offer
    - `decision` (at most 500 characters), `decision_owner`
    - `evidence_json`, `day_end_artifact`
    - `start_mode`: sample, private source or blank
    - `pack_id`, `source_id`
    - `rev`, `created_at`, `updated_at`
    - the return-screen marker: `seen_branch_id`, `seen_rev`, `seen_run_id`, `seen_at`
  - Routes: `PUT` and `GET /api/blueprints/{id}/intent`, with `base_rev` for optimistic
    concurrency. `POST /blueprints` accepts an optional intent in the same transaction.
    A legacy board returns `null` and never gets an invented intent.
- **W4b.2 Launch UI.**
  - The labels become "Understand a role", "Fix a workflow" and "Test an offer". The ids stay
    role, operation and business.
  - `panels/IntentForm.tsx` asks for the decision, its owner, the evidence available and the
    artifact needed by day's end. A sample and a private source sit side by side.
- **W4b.3 Return screen.**
  - `panels/ReturnScreen.tsx` shows the last frozen finding, what changed since the last
    visit, and the next unanswered question.
  - `intent.spec.ts` covers: a blank database on each of the three paths, a legacy board with
    no intent, a cold reload, a fork keeping its intent, and the model disabled.

## W4c — Assistive navigation

- Every Handle has an `aria-label` ("Volume out, Print labels"), and `aria-current` replaces
  `aria-pressed`.
- Outline actions: go upstream, go downstream, go to the attached source, return to the step.
- A position nudge in the inspector is a pointer alternative to dragging and goes through
  `record()`.
- One summary is announced after each committed edit.
- CSS: `@media (forced-colors:active)`, and at 900 px or narrower a single-column inspector
  that keeps the selection.
- `a11y.spec.ts` runs at 1366×768, 900 px, 360 px and 200% zoom, with forced colors and
  reduced motion. It checks accessible names with `ariaSnapshot`.

## W5a — Route gestures

- `applyRoutePlan` makes one `record()` and one `touch()`, so a gesture undoes in one step.
  `sourceHandle` is forwarded.
- `canvas/InsertableEdge.tsx` and `InsertMenu.tsx` put a "+" on each volume wire. The menu is
  filtered by the selected pin, and a before/after preview opens as a panel. Split only: the
  compiler has no join.
- Click-click and keyboard connection: Handles take `tabIndex`, a role and Enter. A
  `pendingConnection` in the workspace store holds the source, and Esc cancels. Each attempt
  announces the source, the target, any incompatibility and the legal next move.
- `route-gestures.spec.ts` builds the same graph by drag, by click-click and with the form,
  and compares the stored branch content. It also checks one undo, redo and reload.

## W5b — Layers and annotations

- API: an optional, bounded `annotation` object on `EdgeIn` holding the authority source,
  observed time, missing approval, unit, cohort, window and artifact.
- `workspace.layer` is work, decision or money.
- Board edge styles: each context label has its own dash pattern and always a text label.
  Context edges are marked "annotation". The Work layer shows route counts from the routed
  run.
- Tests:
  - `semantic.test.ts`: editing an annotation leaves the digest unchanged, a route edit
    changes it, and a move leaves it unchanged.
  - `layers.spec.ts`: two arrows connect the same role and process, one for approval and one
    for material. A person can tell them apart without colour.

## W5c — Counterfactual, sensitivity and performance

- **W5c.1 Diff overlay.** A read-only baseline board whose viewport stays in step with the
  branch, and added, removed and changed labels on the cards. If keeping the viewports in
  step proves fragile, fall back to ghosted removed nodes and a baseline toggle.
- **W5c.2 Sensitivity picker and worker.**
  - `workers/sweep.worker.ts` and `state/jobs.ts` give each sweep a generation ID, a digest
    guard and cancellation.
  - The last confirmed result is labelled with its revision.
  - The picker covers requested units, pool minutes and process minutes, with bounds.
  - Freeze stays disabled until the confirmed result matches the current digest.
- **W5c.3 Try on a branch.**
  - The action sits on the binding node.
  - A `CounterfactualCard` shows the decisive pool, the displaced work, the denominator and
    the first reversal.
  - Flip points are buttons that highlight the two neighbouring values.
  - The verdict uses the six states from P6.
- **W5c.4 Performance probe and narrower subscriptions.**
  - Probe: `perf-probe.spec.ts` with 100 cards and 200 edges. It saves raw samples to
    `docs/v4/perf-baseline.json` and watches for long tasks.
  - Narrowing: branch currency moves to a context provider, node object identity stays
    stable, and viewport state stays out of the graph store.

## Scheduling and conflicts

- Can start at once in parallel: P1–P6, W4b.1 (after the API changes in flight land) and
  W5c.2.
- The `Blueprint.tsx` spine:
  1. W4a.1, then W4a.2.
  2. W4a.3 and W4a.5 in parallel.
  3. W4a.4.
  4. W4a.6.
- W4b.2 and W4b.3 follow W4a.2.
- `Card.tsx` chain: W4c → W5a → W5b → W5c.1 → W5c.4.
- `Board.tsx` chain: W4a.5 → W4a.6 → W5a → W5b → W5c.1 → W5c.4.
- `ComparePanel.tsx` chain: W5c.2 → W5c.3.
- To avoid conflicts in `app.css`, give each feature its own CSS file (`styles/rail.css`,
  `styles/layers.css`).
- Risks:
  - Churn in the journeys: mitigated by the selector contract.
  - Undo: one `record()` per gesture.
  - Drag-frame re-projection: memoise on the semantic digest.
  - The async sweep: guard Freeze on the digest.

## 2026-12-10 — W8f2: UX-04 source and cohort from a selected wire

A selected wire now states its cohort: a route arm shows its case count and "Isolate this cohort"
(the same case set the canvas count opens; its state moved to the workspace store), a whole-route
volume wire says it carries every case reaching its source, and an annotation, pool, claim or action
wire says it carries no cohort. Each attached claim with an anchored source offers "Open source",
which opens the drawer at the claim's span; "Return to this connection" in the drawer restores the
same wire selection and announces it, or says the wire is gone. Two annotations between the same
role and process (approval, material) differ by text label and line pattern as well as colour.
Tests: `tests/e2e/edge-source-return.spec.ts` (2), `web/tests/unit/edgeDetail.test.ts` (cohort and
source cases).

## 2026-12-10 — R1-B: UX-04 acceptance on one edge

The handbook acceptance (isolate the affected cohort, open its source, return to the same
selection) is now exercised on one wire, but not on an annotation. Annotation edges carry no cohort by
design, so the two arrows between the same role and process cannot isolate one; the one-wire
isolate + source + return journey uses a route (work) arm, a different wire from the annotation pair: `edge-source-return.spec.ts` attaches an
anchored claim to the exception step of the AP pack, selects the split's exception arm, isolates
its cohort (EXC-2061 in the case list), opens the claim's source at its span, and returns to the
same wire with the cohort still isolated. No code change was needed: `describeEdge` already lists
claims attached to either end of any wire, so a route arm whose far card has a claim offers
"Open source" beside "Isolate this cohort". The annotation test still covers
label/line-pattern/source/return for the two arrows between the same role and process.
