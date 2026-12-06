# 2026-12-05 - AXIOM v3 drift report

Method: six fresh-context Goldfish lanes audited the handbook against the tree at `v3`/`32ca716`
(code read, tests opened, claims checked), then three fresh Goldfish reviewers certified the
report (round 1), one verified the revision (round 2), and two further reviewers confirmed the
final text (rounds 3-4): see `2026-12-05_GOLDFISH_REVIEW.md`. Only divergences are listed.
Severity is the EGM scale. "Handbook 879" means line 879 of
`C:\Users\jerem\Downloads\AXIOM-v3-Handbook.md`. The
reference kit is byte-identical to the handbook's twelve listings apart from import paths
(`ref-extract` diff), so the one-engine foundation holds; the gaps below are contract width and
unfinished ticket behaviour.

**Release contract (handbook 33) as a unit: FAIL.** "Create and save a blueprint, edit and
connect small nodes, clone a branch, simulate a feasible weekly result, challenge a claim,
practice a new case and print either deliverable. They can see which inputs they invented."
Create/save, edit/connect, clone, simulate, practice and print pass. Three clauses fail: the
user cannot see which inputs were invented (D04/D06), challenging a claim leaves no durable
question (D03/D45), and the printed deliverable lacks the book's required contents (D25).

## AXIOM-v3-Handbook.md

> **Post-audit resolution (commit `c50217e` on `v3`):** D01 was corrected at `c50217e` - the mutation guard now
> allows only the request's own origin plus the two documented development origins (handbook 205),
> with route tests for each case. The D61 false closure was corrected in `docs/v3/BACKLOG.md`,
> `docs/v3/STATUS.md` and `docs/v3/RELEASE.md`. All other findings above still stand.

**Contract and boundaries**

- **[D01 | Major] Origin guard is broader than the book allows.** Handbook 205: "Refuse browser
  mutation requests with an unexpected Origin or Host; allow the two documented loopback
  origins in dev, the release origin in packaged mode." `api/axiom/main.py:33-44` accepts any
  loopback host on any port and scheme after the 2026-12-05 fix, so a page served on another
  local port can POST into the operator's database.
- **[D02 | Major] No undo stack.** Handbook 239: "Limit Undo to e.g. 20 reversible graph edits;
  a slider drag creates one undo entry"; handbook 910: "Capture the previous snapshot once for
  undo." `api/axiom/store.py:226` overwrites `graph_json` in place, `api/axiom/routes.py` has no
  history route, and `web/src` has no stack.
- **[D03 | Major] No persisted evidence/question card family.** Handbook 215: "Where a saved
  question is needed, persist an evidence/question card with its own ID." `Family` has no
  question kind (`web/src/domain/types.ts:3`); the seed's question is prose on an action chip
  and "Keep question" overwrites that text (`web/src/panels/ActionPanel.tsx:146`).
- **[D04 | Major] Editable fields carry no units or claim reference.** Handbook 215; numeric
  fields are bare integers (`web/src/domain/types.ts:37-84`), units live in inspector label text
  (`web/src/screens/Blueprint.tsx:892-935`), and evidence attaches to a whole card by edge.
- **[D05 | Major] Gate provenance is destroyed at the boundary.** Handbook 286: "At a gate, carry
  the reviewer, pass condition and measured value or source." `Gate` is `{id, state}` only
  (`web/src/domain/types.ts:8`; `api/axiom/schemas.py:23-25`); `web/src/domain/project.ts:125-135`
  flattens every node gate to that pair.
- **[D06 | Major] Branch contract lacks the book's model context.** Handbook 264: unit of work,
  payer, observation period, committed workload, quality floor, service promise, and an
  observed/assumed/unknown/disputed tag per input. `CardData` has none of the first five and no
  provenance tag (`web/src/domain/types.ts:37-84`).
- **[D07 | Nit] Projection and break-even scan run inside render.** Handbook 336 asks the scan be
  scheduled and kept off the pointer path, with a worker for wide horizons; handbook 911 permits
  "recompile every eligible edit if it meets the measured budget". `web/src/screens/Blueprint.tsx:729-736`
  recomputes projection, two 10,000-unit simulations and `firstBreakEven` on every store change.
  The measured 40-node p95 is 17.6 ms against a 50 ms gate, so the scan is allowed today - but the
  latency journey never selects a card, so the Inspector path (which owns the scan) is outside
  what was measured. The worker and the wide-horizon path are absent.
- **[D08 | Major] Pool diagnostics are not the specified view.** Handbook 332: contributors in
  descending load, nearest-constraint utilisation and remaining minutes, "No capacity" and "Idle".
  `web/src/screens/Blueprint.tsx:1082-1086` reads only `pools[0]` and blocked ids; no contributor
  list, utilisation, or either string exists in `web/src`.
- **[D10 | Major] The resource wire is ignored by the projection.** Handbook 285: "A resource wire
  associates a process with one pool." `web/src/domain/project.ts:75-104` builds resources from
  every constraint card and matches by `resourceId` only; a disconnected capacity card still feeds
  the step.
- **[D11 | Nit] Metric label and cost-scope label.** T03 (847) asks "Modeled shop
  contribution/week"; handbook 326 asks "modeled operating profit" once operating costs are
  entered. The UI reads "Modeled contribution/week" (`web/src/screens/Blueprint.tsx:1113`) and
  never changes with cost scope.
- **[D12 | Nit] Slider range.** Handbook 266 allows integers 0-10,000; the only slider caps at 11
  (`web/src/screens/Blueprint.tsx:302`).
- **[D13 | Nit] Route toggle hardcodes seed ids.** `setRoute` writes to `demand` and `print` by id
  (`web/src/state/blueprint.ts:657-671`); after a rewire the toggle relabels the score without
  changing a step.
- **[D69 | Major] Card models are flat, not discriminated variants.** Handbook 215: "Define
  Pydantic models with `extra="forbid"`, discriminated on `kind`. Use variants for demand,
  process, constraint, economics and evidence." `api/axiom/graph.py:78-119` defines one
  `CardDataIn` with all variant fields optional, so a demand card can carry `activeSeconds` or
  `resourceId` and still validate (and `web/src/domain/types.ts:37-84` mirrors it).

**T06-T10 (save, evidence, compare, practice, export)**

- **[D14 | Nit] Recents use creation order.** Handbook 225: "sort recents using last-opened
  timestamps stored locally." `api/axiom/store.py:161-163` orders by `rowid DESC`; the client
  keeps one key (`web/src/state/blueprint.ts:216-224`).
- **[D15 | Major] A queued save can be abandoned, and a failed save is not surfaced at the call
  site.** Handbook 1005 treats "lost saved work" as a release blocker; T06 (857) requires one
  in-flight save per branch plus a pending draft. `flushSave` stops after 2 s
  (`web/src/state/blueprint.ts:524-531`), a save outliving it clears `pendingSave` when
  `saveEpoch` moves (`:493-497`), and `saveNow` swallows failure into state (`:501-515`). Compare
  and Action previews pair the saved baseline with unsaved memory without marking a local draft.
- **[D16 | Major] An exact quote cannot be re-verified after reload.** Handbook 209: "The linked
  claim records subject, unit, field and reviewer decision." `field_logs.source_id`
  (`api/axiom/schema.sql:75`) does link a source version, but evidence cards keep only
  `quote`/`sourceTitle`/`review` (`web/src/domain/types.ts:73-76`) and neither the anchored span
  nor the source hash is stored, so the locate result (`api/axiom/routes.py:213-223`) cannot be
  re-anchored.
- **[D17 | Nit] A contradiction does not change the claim's badge.** T07 (859): "mark the
  questioned claim." A Field Log row can name any card (`web/src/panels/FieldLogDrawer.tsx:120-128`),
  but `verdict` is never linked back to the evidence review state (`:220-236`), so the badge does
  not move.
- **[D18 | Major] Compare has no node/field diff.** T08 (863): "Diff by node ID and field rather
  than x/y position." `web/src/domain/compare.ts:99-175` compares seven aggregate rows and never
  reads node ids.
- **[D19 | Major] Two headline-delta gates cannot fire.** T08 (863): disable the delta when
  cohort or perspective differ. `web/src/domain/compare.ts:103-110` checks currency, volume,
  perspective and `buyerMaxDays`, but no cohort field exists (`web/src/domain/types.ts:37-84`) and
  perspective has no editor (`web/src/screens/Blueprint.tsx:988-998`).
- **[D20 | Nit] Compare omits owner burden and open assumptions.** T08 (863);
  `web/src/domain/compare.ts:113-172` stops at pools, promise and deadline.
- **[D21 | Major] The capacity item's second key names a declared pool, not the binding one.** T09
  (865): "compute two keyed checks." `web/src/domain/mastery.ts:174` keys Check B to
  `inputs.resourceId`; on a two-pool route that is not necessarily the engine's binding pool. The
  capacity number itself matches the engine.
- **[D22 | Nit] Drill fingerprint omits evidence state and cohort.** Handbook 252: "inputs plus
  source-version IDs, claim decisions and cohort." `web/src/domain/mastery.ts:121-143` includes
  text fields and ids but no source version, claim decision or cohort, so a contradicted claim
  leaves capacity mastery green.
- **[D23 | Major] The pilot fee is not part of the branch.** Handbook 496: "A stored pilot record
  supplies fee, deliverable, buyer responsibility, success/stop criteria and rollback"; T10 (867):
  "Include an editable pilot offer record." The fee is React state
  (`web/src/screens/Blueprint.tsx:91`), so reload prints "Fee to agree" again
  (`web/src/domain/documents.ts:179`).
- **[D24 | Major] The report stamp omits three required fields.** Handbook 212: branch, revision,
  currency, time basis, evidence cutoff and engine version. `web/src/domain/documents.ts:167,210`
  carry date, revision and engine only.
- **[D25 | Major] Both documents lack the book's contents.** Handbook 957 fixes the interview
  card (employer, role, decision; payer and purchased outcome; handoffs; two bottlenecks; one
  improvement and trade-off; questions; work sample; evidence gaps) and the pilot (buyer and
  problem; deliverable, duration, owner inputs; baseline and candidate; fee, currency, payment
  trigger; measurement and minimum success rule; stop, handback, next decision).
  `web/src/domain/documents.ts:207-253` emits generic sections and a fixed work-sample sentence.
- **[D26 | Nit] One renderer for both documents.** T10 (867) asks "separate fixed HTML layouts";
  `web/src/screens/Blueprint.tsx:1166-1184` serves both kinds from one section list.
- **[D27 | Nit] The assumption line is fixture prose on every branch.**
  `web/src/domain/documents.ts:245-249` prints "materials per the training fixture" even on the
  accounting seed.
- **[D70 | Major] A private Field Log blocks all five actions instead of being excluded.**
  Handbook 528: "Build this packet from allowlisted public/shareable fields. Exclude raw Field
  Logs, private drill answers...". `api/axiom/actions.py:344-354` refuses every request while any
  private log exists, and the drawer defaults to private
  (`web/src/panels/FieldLogDrawer.tsx:44`), so one observation disables all five actions.
- **[D71 | Nit] The Battle Card fixture returns the same IDs for both audiences.** Handbook 887
  requires one route taking the audience and returning ordered IDs. `api/axiom/fixtures.py:135-147`
  echoes the format (`:142`) but returns identical claim/question ids for interview and pilot, and
  no test proves the audience changes the selection.
- **[D72 | Major] The printed claim list carries no reviewer decision.** Handbook 496/887: the
  renderer supplies source badges. `web/src/domain/documents.ts:151-161` prints claim titles only,
  so a contradicted claim prints like a supported one.
- **[D73 | Major] Both documents hardcode CAD for price and rate.** Handbook 270: "One currency
  per branch. The release supports CAD and USD." `web/src/domain/documents.ts:72,94` pass `"CAD"`
  while the contribution and fee use `facts.currency` (`:75,145,179`), so a USD branch prints
  mixed currency.

**T11-T14 (opportunity, manual edition, five actions, Deconstruct)**

- **[D28 | Major] No dominance rule or frontier.** Handbook 715: "call a route dominated only when
  a feasible competitor is at least as good on every chosen measure and strictly better on at
  least one. Mark which competitor established it." No `dominat`/`frontier`/`pareto` symbol
  exists under `web/src` or `api/axiom`.
- **[D29 | Major] Candidate records do not match the shortlist model.** Handbook 690-699 fixes
  `nodeId`, `baselineBranchId`, `requiredConditions`, cases with units/scope, and results derived
  from the simulator. `api/axiom/graph.py:56-75` and `web/src/domain/types.ts:12-30` have no
  `nodeId`/`baselineBranchId`, one `conditionId`, and free-text cases.
- **[D30 | Major] Readiness and ordering are incomplete.** Handbook 706-710: Ready needs required
  checks supported and "all three outcomes positive"; a candidate with a non-positive upside is
  not Ready. `web/src/panels/OpportunityPanel.tsx:60-75` gates condition, sample, owner, stop rule,
  discriminating flag and `base > 0`, but never reads `low`/`high`, so a non-positive upside is
  promoted. The estimated-minutes tiebreak is the book's own ordering.
- **[D31 | Major] Candidate forks are not siblings of one baseline.** Handbook 690-699 gives each
  candidate a `baselineBranchId` and 709 names a manual fork button. `OpportunityPanel.tsx:136`
  forks the current branch and `forkCurrent` switches to the child
  (`web/src/state/blueprint.ts:447-454`), so candidate two inherits candidate one's edits.
- **[D32 | Major] The local Battle Card button selects nothing.** T11 (871): "Battle Card selects
  the printable sections." `web/src/panels/TemplatePanel.tsx:121-131` only opens the export panel;
  selection arrives from `api.runAction` (`web/src/panels/ExportPanel.tsx:141`).
- **[D33 | Nit] The one-word seed is pre-answered.** T11 (871) asks a neutral "one word" template
  and handbook 723 three synthetic source texts; `web/src/domain/seeds.ts:198-205` pre-fills
  "Accounting" and `startSeed` creates no sources.
- **[D34 | Major] The provider is not given a response schema and finish reason is ignored.**
  Handbook 527: "`schema` set to the provider-supported subset of the action's JSON Schema";
  "Reject a missing candidate, non-STOP finish or invalid payload." `api/axiom/actions.py:388`
  never passes `response_schema`; `api/axiom/llm.py:64-83` ignores `finishReason`.
- **[D35 | Major] The provider packet filter is not implemented.** Handbook 528: target plus up
  to six neighbours, three selected excerpts, up to 12,000 characters. `api/axiom/actions.py:361`
  sends every node; `:68` allows six spans but `:216-228` bounds neither text nor total;
  `web/src/panels/ActionPanel.tsx:38-42` offers one 200-code-point excerpt.
- **[D36 | Major] Failure settlement refunds budget and never reconciles an ambiguous timeout.**
  Handbook 529-530: "Reconcile using recorded usage even when output validation fails. Hold the
  reserved maximum on an ambiguous timeout." `api/axiom/actions.py:391-399` settles `charged=0`
  for every exception (the `uncertain` status at `api/axiom/schema.sql:146` is never written);
  `:380` reserves one flat constant and `api/axiom/config.py:30-31` has no rates.
- **[D37 | Major] Target and hash binding are weaker than specified.** Handbook 397: branch
  ownership, revision, target kind and exact source-version membership; "Bind their IDs, ranges
  and hashes into the request fingerprint." `api/axiom/actions.py:232-239` lets an unknown
  `target_id` through; `:367` hashes the body, not the resolved `sha256` (`:219-227`).
- **[D38 | Major] The drill boundary only accepts one family.** Handbook 384/482 name concept,
  allowed item families, mechanism/transfer mode. `api/axiom/actions.py:84-86` sends only phase
  and `:168` permits only `capacity_and_bottleneck`.
- **[D39 | Nit] No prompt seam and no versioned fixtures.** Handbook 423 (`prompts.py`) and T13
  (877) (versioned fixture files). The prompt is inline at `api/axiom/llm.py:49-53` and
  `api/axiom/fixtures.py:30-160` are builders.
- **[D40 | Major] Accepting Deconstruct cannot produce the proposed graph.** T14 (879):
  "Translate the compact draft into allowed node families, deterministic IDs/edges, initial
  three-lane coordinates and null inputs"; "An accepted preview can start a new branch."
  `web/src/panels/ActionPanel.tsx:114-138` renames existing process cards by index (title/tag
  only): no node or edge creation, no coordinates. On the accounting seed the third step is
  dropped and role ownership is discarded, so T14's Done-when ("two dissimilar postings produce
  different role-owned artifacts") cannot be observed. This is the only ticket-level Done-when
  failure the audit found.
- **[D41 | Major] The Deconstruct preview does not separate synthetic from sourced facts.** T14
  (879); `web/src/panels/ActionPanel.tsx:232-248` renders payer/outcome/steps/question only,
  citations are never read in `web/src`, and `CitationOut` has no `excerpt_id`
  (`api/axiom/actions.py:119-121`).
- **[D42 | Major] Lens and scope never reach Deconstruct.** T14 (879): "Send scope, approved
  excerpts and lens." `web/src/panels/ActionPanel.tsx:229` hardcodes `mode: "business"`; the UI
  lens (`web/src/state/blueprint.ts:88,196`) is not sent and `api/axiom/fixtures.py:31-32` ignores
  mode.

**T15-T19 (Challenge, Re-Wire, framing, Battle Card, measurement, packaging)**

- **[D43 | Major] The Re-Wire vocabulary is incomplete.** Handbook 471: "seconds, fees, batch size,
  changing an actor, and inserting a reviewed assist step." `api/axiom/actions.py:141-154` has
  only `set_active_seconds` and `insert_step`.
- **[D44 | Major] An inserted step cannot name its own resource.** T15 (883); `InsertStep` has no
  resource field (`api/axiom/actions.py:147-151`) and the client copies the target's `resourceId`,
  actor and rate (`web/src/state/blueprint.ts:753-762`).
- **[D45 | Major] "Keep question" creates no card and no edge.** T15 (883) and handbook 456;
  `web/src/panels/ActionPanel.tsx:140-148` forks and overwrites the first action node's `detail`.
- **[D46 | Nit] Challenge ignores the selected card.** The panel promises "Challenge the selected
  or first process" but always posts `target_id: null` (`web/src/panels/ActionPanel.tsx:93`); the
  server picks the first process (`api/axiom/actions.py:236-239`).
- **[D47 | Major] The generated drill framing is unchecked and has no rubric.** T16 (885):
  "Discard leaked answers or misleading narrative"; "show its rubric after the structured
  attempt." `lead_in` renders verbatim (`web/src/panels/DrillPanel.tsx:97-98,192-196`) and no
  rubric or free rehearsal exists (`:198-233`).
- **[D48 | Major] Battle Card IDs are partly unvalidated and dropped.** T17 (887): "Resolve all
  IDs locally against the same scoped fact set." `api/axiom/actions.py:320-326` validates only
  `claim_ids`/`question_ids`; `risk_ids` and `experiment_id` are unchecked and discarded
  (`web/src/panels/ExportPanel.tsx:45-66`). No deterministic fallback priority exists (`:67-73`),
  and `documentSelection` survives a branch switch (`web/src/screens/Blueprint.tsx:92-95`).
- **[D49 | Nit] The Battle Card button reads "Print / PDF".** T17 (887) names it "Print".
- **[D50 | Major] The print proof never repeats with a private observation.** T18 (891);
  `tests/e2e/print.spec.ts:29-51` repeats only the 120-character title.
- **[D51 | Nit] No local start script.** T19 (893) asks for one; the documented
  `python -m axiom serve` / `backup` CLI (`README.md:28-46`) is the run path.
- **[D52 | Nit] No paired evidence of contribution plus engine version after restore.** T19 (893);
  `tests/e2e/persistence.spec.ts:31-40` and `tests/e2e/print.spec.ts:49` assert them separately.

**Field guide additions the book assigns to tickets (812-815) and recipes (903-987)**

- **[D53 | Major] T04 addition absent: "what breaks?", decision owner, context-edge labels.**
  Handbook 812. Artifact/owner render read-only (`web/src/screens/Blueprint.tsx:952-958`); no
  failure-consequence field exists and `Relation` (`web/src/domain/types.ts:6`) has none of the
  money/information/material/decision-right classes.
- **[D54 | Major] T08 addition absent: payer perspective and a plain-language loss condition per
  fork.** Handbook 813; `web/src/domain/types.ts:71` has one free-string perspective and no loss
  condition.
- **[D55 | Major] T11 addition absent: analogy template and two dated scenario cards.** Handbook
  814 (signal, comparator, threshold, action, revisit date, evidence references); no such fields
  exist (`web/src/domain/types.ts`; `web/src/panels/OpportunityPanel.tsx:165-255`).
- **[D56 | Major] T15 addition absent: "incumbent responds" / "borrow a mechanism".** Handbook
  815: the same schema returns rival, changed inputs, new burden and falsifier. `RewireArgs` has
  only `desired_outcome` (`api/axiom/actions.py:80-82`), the panel has no form
  (`web/src/panels/ActionPanel.tsx:272-277`), and `ChallengeOut` lacks the new burden/inputs
  (`api/axiom/actions.py:133-138`).
- **[D57 | Major] No unresolved-input driver.** Handbook 796: show which unresolved input changes
  the chosen decision and why. `sensitivity()` varies volume only
  (`web/src/domain/compare.ts:181-213`).
- **[D58 | Major] No "assist with review" preset.** Handbook 939 (machine time, price per attempt,
  failed attempts, escalation, human review time). `web/src/screens/Blueprint.tsx:870-960` has no
  preset and no `reworkBps`/`repeatCents` controls.
- **[D59 | Major] No deletion and no "Keep as context".** Handbook 947-949: "Permit deletion of a
  personal practice attempt or Field Log"; "Select a quote to read the original version and two
  surrounding sentences"; "Keep as context". `api/axiom/routes.py:102-247` has no DELETE route,
  `web/src/panels/FieldLogDrawer.tsx:260-269` offers "Use this input" but no context action, and
  locate context is 90 characters (`api/axiom/routes.py:219-223`).
- **[D60 | Major] The print boundary ignores the book's size limits.** Handbook 959: titles <= 60
  characters, external page ~250-325 words, a specific edit prompt before printing. No limit or
  prompt exists; `tests/e2e/print.spec.ts:31` asserts a 120-character title prints.
- **[D74 | Nit] Numeric fields round instead of rejecting out-of-scale input.** Handbook 277 asks
  for rejection with the expected precision; `web/src/screens/Blueprint.tsx:677` silently rounds a
  third decimal.
- **[D75 | Nit] The committed result is not announced to assistive technology.**
  `web/src/screens/Blueprint.tsx:1101-1127` has no `role="status"`/`aria-live` for the score.

**Milestones, gates and the project's own records**

- **[D61 | Blocker] The closure record is false for M6/T14.** Handbook 1005: "Treat a false
  verified claim ... as a release blocker." `docs/v3/STATUS.md:10` and `docs/v3/BACKLOG.md` mark
  M1-M8 closed with T14 "done", but T14's Done-when cannot be observed (D40). `VERIFIER.md:3,36`'s
  "no remaining P0/P1" is scoped to `dd429f6` and superseded by `FIX_PASS.md`; the M9 caveat is
  honest and is not part of this finding.
- **[D62 | Major] G8's separate money fields are absent.** Handbook 1001: "measured results,
  assumed benefits, fee and actual cash in separate fields." No `actualCash`, `assumedBenefit` or
  `measuredResult` field exists; the documents show modeled contribution and a fee only
  (`web/src/domain/documents.ts:137-146,179-180`).
- **[D63 | Major] G7: a contradiction never reopens the recommendation.** Handbook 1000; `verdict`
  is stored and rendered (`web/src/panels/FieldLogDrawer.tsx:193,223`) but nothing recomputes or
  reopens on `contradicted`.
- **[D64 | Major] G9: card selection and edits are not keyboard-reachable.** Handbook 1002. Cards
  are `<article>` with no `tabIndex`/`onKeyDown` (`web/src/canvas/Card.tsx:81-85`); drawers,
  export and drill are native buttons, but selecting a card, editing its fields and the connect
  form cannot be driven by keyboard alone.
- **[D65 | Major] G5: two of the five routes have no server test.** Handbook 998; `api/tests/test_actions.py`
  has no `/api/challenge` or `/api/drill` route test. Live status is recorded as pending
  (`RELEASE.md:57-62`), which the book allows.
- **[D66 | Nit] Records disagree on counts and pins.** `RELEASE.md:18` says 22 journeys and
  `STATUS.md:12,43` says 23 on the same tree; `TRIAGE.md:28-29` still says "21 journeys, 45 web
  unit" at `9163706`; gate p95 appears as 17.30, 17.40, 17.50 and 17.60 ms across
  `STATUS.md:44`, `RELEASE.md:19`, `VERIFIER.md:12`, `MEASUREMENTS.md:29`, `DRIFT_REPORT.md:97`;
  pins are `0efd141`/`dd429f6` while HEAD is `32ca716`.
- **[D76 | Major] G4's Unicode proof never crosses a route or a journey.** Handbook 997 asks to
  import duplicated wording, Unicode and a near-match; Unicode anchoring lives only in
  `api/tests/test_grounding.py`, never through an API route or the browser.
- **[D77 | Major] An ambiguous fork retry creates a duplicate child.** Handbook 982: "After an
  ambiguous fork response fetch its caller-generated child ID and check the parent/revision
  before trying again." `web/src/state/blueprint.ts:445` mints a fresh child id per attempt and
  `:456-458` discards the failure, with no fetch-by-id or parent/revision check, so a fork that
  succeeded but timed out becomes a second child on retry.
- **[D78 | Major] Review support lacks the book's context.** Handbook 520: "On Review support,
  show the surrounding sentence plus subject, period, units, eligibility and direction."
  `web/src/screens/Blueprint.tsx:1012-1029` shows the quote, title and a three-state toggle only.
- **[D68 | Accepted] T20-T21 / M9 are not run.** Handbook 895-899; every record marks them
  human-gated, and `docs/v3/REHEARSAL.md` carries the protocol and rubric with only its record
  block (`:37-53`) unfilled. Not a software defect, but "every milestone finished" is false for
  M9.

**Gate and milestone status after round 1**

- Gates: G1 PASS, G2 PASS on arithmetic (D73 breaks the currency label on a USD branch), G3 PASS,
  G4 **PARTIAL** (D76), G5 **PARTIAL** (D65), G6 **PARTIAL** (D38, D47), G7 **PARTIAL** (D63),
  G8 **PARTIAL** (D62), G9 **PARTIAL** (D64), G10 UNPROVEN (human, honestly recorded).
- Milestones: M1 and M3 closed (their Done-when criteria are observed); M2, M4, M5, M6, M7 and
  M8 partial (T04, T08, T11, T15 miss their assigned section-8 addition; T14 cannot hydrate its
  graph; T16's provider framing is capacity-only; T18 never repeats the print proof with private
  evidence); M9 not run (accepted).
- Sequencing (handbook 1007-1016, T21): the next change on the product should be earned by the
  six-hour rehearsal, not by a fix sprint. The release blockers above are the exception.

**Post-audit resolution (v3 tranches, 2026-12-06).** Every machine-verifiable finding above was
closed after this snapshot: T14 hydration; the five-action packet/schema/privacy/budget/target
boundary; evidence anchors, review context and contradiction reopen; the document stamp,
contents, currency, pilot offer and money split; the opportunity contract, readiness, sibling
forks and dominance; undo, pool diagnostics, gate provenance, the resource-wire authority and
labelled context wires; discriminated card variants and per-field units/claim references; the
drill fingerprint and the decision driver; the assist-with-review preset; save/fork settlement;
the print proof with private evidence; and the display nits (separate layouts, family-based
route toggle, recents order, precision rejection, aria-live announcement, Battle Card fallback
priority, start scripts). Gates: G1-G9 PASS, G10 unproven (human). Milestones: M1-M8 closed,
M9 not run. Accepted/open by design: D68 (M9), the hosted provider and other-hardware
measurement. D07's render scan is allowed by handbook 911 and the mounted-Inspector path
measures p95 17.50 ms. The final gate is `CI OK` with 65 Python, 65 web unit and 31 journeys.
