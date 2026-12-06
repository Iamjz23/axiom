# AXIOM v3 — working backlog

Source of truth: `docs/v3/AXIOM-v3-Handbook.md` §9 (lines 820–899), §11 (lines 986–1025) and
the release contract in §1 (line 33). A ticket is closed only when its **Done when** is
observed, not when the screen renders. Every closure records the command that proved it.

**Definition of v3 complete (machine-verifiable part):** M1–M8 closed, `infra/ci/verify.sh`
green from a clean checkout, the two exports one page each at Letter and A4, a fresh SQLite
backup restored into a new data directory, and the 40-node interaction measured. M9 is
human-gated and is recorded, never simulated.

**Explicit non-goals:** hosted-model claims, multi-user access, crawling/large-scale scanning,
PDF ingestion, mobile sync, collaboration, product mixes, annual retention, probability models,
and any launch recommendation.

## Status board

| ID | M | h | Ticket | Done when (short) | Status |
|---|---|---:|---|---|---|
| T01 | M1 | 1.0 | Thin shell | hard refresh serves app + version from one origin; README works from a new shell | **done** |
| T02 | M1 | 1.5 | Wire reference economics | 6- and 10-order rows match worked example in browser and Node | **done** |
| T03 | M1 | 2.5 | First practice loop | try 6→10, explain block, print page with assumption + question | **done** |
| T04 | M2 | 2.5 | Interactive board | wire intake between trigger and print; mismatched connection explained | **done** (2026-12-06: labelled money/information/material/decision context wires, what-breaks field) |
| T05 | M2 | 2.5 | Compile operating slice | actor-only swap changes 0 dollars; review consumes capacity; disconnected process cannot sell | **done** |
| T06 | M3 | 2.5 | SQLite CRUD + save ordering | refresh restores settings/positions; stale tab 409; failed save keeps draft | **done** |
| T07 | M3 | 2.5 | Evidence + Field Log | retrieve source sentence; reject near-identical quote; status change keeps number | **done** |
| T08 | M4 | 2.0 | Fork and compare | baseline reloads unchanged; 3-day deadline invalidates 5-day option | **done** (2026-12-06: node/field diff, cohort gate, perspective editor, loss condition) |
| T09 | M4 | 1.5 | Practice and memory | two distinct unaided 2/2 across both phases; repeats/hints never grant mastery | **done** |
| T10 | M4 | 1.5 | Interview card + pilot | both render without API key, same contribution as board, one page each | **done** |
| T11 | M5 | 2.5 | Unfamiliar domain + opportunities | trace accounting packet, two redesigns, park one, export card without invented margin | **done** (2026-12-06: candidate contract, readiness, sibling forks, dominance, analogy and scenario cards) |
| T12 | M5 | 2.5 | Qualify manual edition | full offline flow survives restart + backup/restore to fresh data folder | **done** |
| T13 | M6 | 3.0 | Five-action boundary | fixture works for new topic; over-budget cannot dispatch; malformed JSON → fallback, no writes | **done** |
| T14 | M6 | 2.0 | Paste-to-graph Deconstruct | two dissimilar postings differ; one word yields unknowns; fabricated quote never supported | **done** (2026-12-06: hydrateDraft creates cards, edges, null inputs and sourced excerpts) |
| T15 | M7 | 2.0 | Challenge + Re-Wire | reject leaves baseline; new review joins shared pool; old-revision reply cannot rewrite | **done** (2026-12-06: typed edits, option presets, question card, selected target) |
| T16 | M7 | 1.5 | Drill framing | scoring identical live/offline; changed transfer variant needs new decision | **done** (2026-12-06: three families, leak filter, rubric) |
| T17 | M7 | 1.5 | Battle Card selection | one-click print makes no network call; AI cannot override numbers | **done** |
| T18 | M8 | 2.5 | Interaction + print targets | 40 nodes, p95 < 50 ms recorded with hardware; Letter/A4 one page each | **done** (2026-12-06: page count repeated with a private observation) |
| T19 | M8 | 2.5 | Package, restore, failure fixtures | fresh start reaches board; restored branch reproduces contribution with same engine version | **done** |
| T20 | M9 | 6.0 | First real rehearsal | evidence, rubric outcome and one unanswered question recorded | human-gated |
| T21 | M9 | 4.0 | Reserve | earliest failing gate fixed and re-run; release record written | human-gated |

**2026-12-05 handbook audit, closed 2026-12-06.** The independent EGM audit re-checked every
Done-when and every addition the handbook assigns to an existing ticket. The v3 tranches then
closed the machine-verifiable findings: Deconstruct hydration, the five-action boundary,
evidence anchors and reopen, the document contract and pilot offer, the opportunity contract
and dominance, undo, pool diagnostics, gate provenance, the resource wire, save/fork
robustness, the print proof with private evidence, and the board/compare contract (labelled
context wires, node/field diff, cohort, perspective, branch fields and per-input provenance).
All eight machine-verifiable milestones are closed; **M9 is human-gated**. Remaining depth
items are recorded in `2026-12-05_DRIFT_REPORT.md` (per-field units/claim references,
discriminated card variants, the unresolved-input driver, the assist preset, G8 cash fields,
and display nits) and are not ticket Done-whens.

## Per-ticket acceptance

### M1 · First usable case (5 h)

**T01 · Thin shell · 1 h · handbook 843.** Vite React-TS client, FastAPI app, `/api/health`
with `schema_version`, same-origin dev proxy and production static mount, `.gitignore`, README
with two terminals, pinned lockfiles.
*Done when:* a hard refresh opens the page and returns the version; the README command works
from a new shell.

**T02 · Wire the reference economics · 1.5 h · handbook 845.** Copy `simulate.mjs`,
`fixtures.mjs`, declarations and tests into `web/src/engine/` + `web/tests/engine/`. Call
`simulate(printShop("individual", 6))` before graph state. Render requested and feasible
separately; format minor units only at display.
*Done when:* the six- and ten-order rows match the worked example in the browser and in Node;
deliberately changing 100→99 minutes changes the cap.

**T03 · First practice loop · 2.5 h · handbook 847.** One controlled board: demand card, print
step, capacity card, score, question. Inspector carries seed context. One volume slider, route
toggle, hidden-answer Predict, print stylesheet for the seed card. Metric reads "Modeled shop
contribution/week".
*Done when:* try six → ten, explain why one route blocks, and print a page with an assumption
and a question.

### M2 · Editable simulator (5 h)

**T04 · Interactive board · 2.5 h · handbook 851.** Stable custom node components, typed
handles, memoized card frame, single selection, inspector with actor/artifact/owner/leverage,
drag/pan/select/focus-neighbors, keyboard connect form, add/delete node or wire, unfinished
route marked editable.
*Done when:* wire an intake step between trigger and print, select its evidence port, and get
an explanation for a mismatched connection.

**T05 · Compile the operating slice · 2.5 h · handbook 853.** Map graph to the exact `Scenario`
contract; adopt `compileSerialPath`; every process maps to a resource, every cap to a pool,
every approval/deadline to a gate. Distinct diagnostics for unsupported topology, unknown
values and exceeded cap. Slider evaluates locally; break-even stays off the pointer path.
*Done when:* actor-label-only swap changes zero dollars, human review consumes real capacity,
and a disconnected process cannot silently contribute.

### M3 · Durable evidence (5 h)

**T06 · SQLite CRUD + save ordering · 2.5 h · handbook 857.** Handbook schema; connection
factory with `foreign_keys=ON` and busy timeout; create/list/open blueprint, get/save branch,
source metadata. Client: one in-flight save per branch plus pending draft; pending/saved/failed
states; 409 keeps draft. Adapt storage tests into route tests.
*Done when:* refresh restores slider and positions; a stale second tab gets 409; a simulated
failed save leaves the editable draft visible.

**T07 · Evidence + Field Log · 2.5 h · handbook 859.** Immutable pasted source versions; exact
quote helper and context view; Field Log drawer (date, role/source, target field, basis,
optional counts, share permission); save observation first, then explicit **Use this input**;
contradictions kept separately.
*Done when:* retrieve the source sentence, reject an almost-identical quote, and change
evidentiary status without changing the number or erasing the old entry.

### M4 · Practice and proposal (5 h)

**T08 · Fork and compare · 2 h · handbook 863.** Transactional clone; typed preview changes on
the child; diff by node ID/field (not x/y); compare served units, capacity, money, service time,
owner burden, open assumptions; disable headline delta when currency/horizon/perspective/cohort/
service floor differ.
*Done when:* changing the fork leaves the baseline reloadable; a hard 3-day deadline invalidates
the 5-day option.

**T09 · Practice and memory · 1.5 h · handbook 865.** Mechanism and transfer templates for
capacity, accountable handoff and missing-input decisions; variants from frozen inputs; two
keyed checks; hide key until submit; store phase/assistance/fingerprint/score; input change
reopens dependent item.
*Done when:* two distinct unaided 2/2 passes across both phases turn mastery green; a repeated
seen answer or moving a card never grants a second pass.

**T10 · Interview card + pilot proposal · 1.5 h · handbook 867.** Deterministic document
selectors and separate HTML layouts; frozen facts, claim permissions, known costs, scoped
tests; gap label for missing price/fee/evidence; editable pilot offer; Print/PDF and Markdown;
source and assumptions travel with numbers.
*Done when:* both outputs render without an API key, show the same contribution as the board,
and fit one page each at maximum valid content.

### M5 · Manual edition (5 h)

**T11 · Unfamiliar domain + opportunity list · 2.5 h · handbook 871.** Accounting rescue case,
neutral "one word" template, business/role/workflow lenses on one graph; opportunity candidates
with payer/decision owner, rival cause, test, upside or time effect, stop condition;
eligibility-first ordering; one-click fork; five local template buttons labeled **Template**.
*Done when:* enter "Accounting", trace one packet, make two redesigns, park one pending evidence
and export a card without a fictional company margin.

**T12 · Qualify the manual edition · 2.5 h · handbook 873.** Disconnect provider; blank project
with posting; build graph; paste source; log counterexample; run drill; print; back up SQLite;
restore into fresh data folder; open the same source; fix lost focus/labels/draft saves.
*Done when:* full manual flow survives restart and provider failure.

### M6 · First live draft (5 h)

**T13 · Five-action boundary · 3 h · handbook 877.** Strict Pydantic request/response types and
reference validators for the five actions; versioned fixture responses; Gemini adapter;
previewed excerpt filter; timeouts; budget preflight; reservation transaction; labeled
fallback; short packets; paid retry is a fresh action.
*Done when:* fixture mode works for a new topic; over-budget request cannot dispatch; malformed
provider JSON returns visible fallback without writing a graph.

**T14 · Paste-to-graph Deconstruct · 2 h · handbook 879.** Send scope, approved excerpts and
lens; translate compact draft into allowed families, deterministic IDs/edges, three-lane
coordinates, null inputs; preview with sources; distinguish synthetic/sourced; accepted preview
can start a new branch if the board has edits.
*Done when:* two dissimilar postings produce different role-owned artifacts; a one-word prompt
gives useful unknowns; a fabricated quote cannot appear as supported.

### M7 · Five actions (5 h)

**T15 · Challenge + Re-Wire · 2 h · handbook 883.** One response type per action. Challenge
creates one rival with a different prediction and one answerable question. Re-Wire changes one
allowlisted input or inserts a supported step with its resource; show exact changes and shifted
burden; apply as a child of the captured revision; reuse T08 comparison.
*Done when:* rejecting leaves baseline alone; a new review step joins its shared operator pool;
a reply for an earlier revision can never rewrite the current selection.

**T16 · Drill framing · 1.5 h · handbook 885.** Model chooses from the local family catalog;
reject unknown families; generate keyed item locally on a frozen branch; discard leaked answers
or misleading narrative; open-ended rehearsal stays in the drawer with rubric after the
structured attempt.
*Done when:* scoring is identical live and offline; a changed transfer variant requires a new
decision.

**T17 · Battle Card selection · 1.5 h · handbook 887.** One route taking audience and returning
ordered IDs; resolve all IDs locally against the same scoped fact set; missing/stale/private
selection falls back to local; buttons labeled **Suggest contents** and **Print**.
*Done when:* one click prints each kind without a network call; no AI-returned number or
unverifiable claim can override the economics.

### M8 · Personal release (5 h)

**T18 · Measure interaction and print · 2.5 h · handbook 891.** 40-node board; input-to-visible
under sustained edits; save p50/p95/sample/browser/hardware; investigate p95 ≥ 50 ms; both
outputs Letter and A4 via Chromium page count; long labels and a private observation.
*Done when:* measured p95 below 50 ms or every overrun logged, and both documents are one page
in both formats.

**T19 · Package, restore, failure fixtures · 2.5 h · handbook 893.** Serve built frontend from
the API; start script; backup command; reopen restored data; run scope/unicode/stale-AI/
unknown-vs-zero/export tests; live smoke only if a key exists, otherwise record fixture-only.
*Done when:* a fresh local start reaches the board and a saved branch reproduces its
contribution with the same engine version.

### M9 · Use your own product (human-gated)

**T20 · First real rehearsal · 6 h · handbook 897.** Follow the six-hour field guide on a real
posting; save date and two company artifacts; mark assumptions; produce work sample and battle
card; timed three-minute answer; handle one changed constraint; grade 5-point rubric.
*Done when:* evidence, rubric outcome and one unanswered question are recorded. **Cannot be
completed by the agent without a real posting and a human answer; it is recorded, not faked.**

**T21 · Reserve · 4 h · handbook 899.** Fix the earliest failing gate on the user's path; rerun
it; rerun the full acceptance demo; write the release record (date, versions, tests, open
limitations, work-sample link, next evidence decision).
*Done when:* the release record exists and the next decision requiring real evidence is named.

## Release gates from handbook §11

| # | Gate | Machine-checkable here? |
|---|---|---|
| G1 | Cold start and saved branch survive restart | yes |
| G2 | Exact economics (standard batch, 33/34, cap 30, 6/10, missed deadline, zero/withheld) | yes |
| G3 | Interactive canvas: actor-only swap, typed wiring, 40 nodes, p95 < 50 ms | yes |
| G4 | Source/privacy: duplicate wording, Unicode, near-match, private note, scope change | yes |
| G5 | Five operators: fixture dispatch, malformed JSON, budget cap, stale fork, zero graph writes | yes |
| G6 | Mastery/transfer: two unaided variants, hint, fresh transfer, changed capacity reopens | yes |
| G7 | Field memory: recollection, incompatible receipt, self-made exercise, contradiction reopens | yes |
| G8 | Two artifacts: Letter and A4 one page, revision and quantities visible, re-export after change | yes |
| G9 | Recovery/access: keyboard alone, failed save, restore backup into new directory | yes |
| G10 | Real usefulness: unfamiliar posting, unseen change, ≥4/5 rubric | **human-gated** |

## Verification commands (the only counts we report)

```sh
node --test web/tests/engine/*.test.mjs                    # reference engine, 17
python -m pytest api/tests                                 # storage, grounding, routes, actions
pnpm --filter web typecheck
pnpm --filter web test                                     # selectors/store
pnpm --filter web build
bash infra/ci/verify.sh                                    # authority; self-starts server
```
