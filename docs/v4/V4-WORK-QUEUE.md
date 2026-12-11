# AXIOM v4 — completion work queue (from the 2026-12-09 full-handbook drift audit)

Source of findings: [`2026-12-09_DRIFT_REPORT.md`](2026-12-09_DRIFT_REPORT.md), section
"Full-handbook drift audit". Branch: `v4-completion` (from `v3` @ `8c9b607`).

**Rules.** The orchestrator (Opus) plans each ticket, writes the brief, and reviews the diff.
It also runs the full gate and commits. Workers are Sonnet 5.5 at high effort. At most three
subagents run at once, and two writers never touch the same files. Every ticket needs
regressions through its normal entry point and an independent expected value. It needs a
mutant where the rule is safety-critical. At the end of each wave: run the full gate
(`bash infra/ci/verify.sh`), then the mutation sweep, then the EGM review loop over the wave's
evidence page and code. Confirmed findings are fixed before the next wave begins. Human-gated
tickets stay open, and only their scaffolding is built.

Order follows the handbook's own priority: correctness and money first, then the M1 seams,
then the evidence model, then the visual redesign, then mechanisms/AI, then release.

## Wave 1 — correctness defects (engine, import, storage)

| Ticket | Drift IDs | Scope |
|---|---|---|
| W1a routed engine and comparison | D-21 D-27 D-28 D-29 D-35 D-19 | `web/src/engine/routed.mjs`, `domain/routedProjection.ts`, `domain/routedComparison.ts`, the engine and domain tests. An unknown rate makes cost unknown. Unknown capacity gets its own state. A missing classification takes the declared hold path. Add a `rejected` count. Make money exact. Run the old route through the solver at the same capacity (6/18 at 19). Compare at the same number of completions. Derive the reversal from enumeration. Add a slow reference evaluator with 0–6 enumeration, the capacity edges and layout permutation. Add mutants for held intake and null rate. |
| W1b import and migration integrity | D-49 D-50 D-52 D-48(atomic) | `api/axiom/imports/*`, `routes.py` mapping model, `migrations/014–024`, `db.py`, `store.commit_staged`. Accept finite, bounded decimals only. Add `role` to the HTTP mapping. Link stage to receipt in the import transaction and compare the mapping digest. Make every migration atomic, with an interruption test. |
| W1c run, trial and provider integrity | D-10 D-11 D-12 D-43 D-58(race) D-41(gate) | `replay.py`, `store._canonical_graph`, `routes.py` engine allowlist, `store.update_trial`, `actions.py`/`llm.py` per-call usage, `web/src/domain/loop.ts`. Reject unsupported engines. Make runner failure a distinct error. Make the digest independent of node and edge order. Freeze preregistration fields once a trial starts. Give each call its own usage envelope. An undecided gate means "blocked pending evidence". |
| W1d record repair | D-07 D-17 D-78 D-16 | Docs and receipt. Correct the schema to 24. Move the live-smoke omission to a dated record. Add toolchain versions to the receipt. Fix the stale M1 evidence lines. |

## Wave 2 — decision record and the M1 seams

| Ticket | Drift IDs | Scope |
|---|---|---|
| W2a routed freeze and replay | D-01 D-08 D-09 D-31(compare) | Version dispatch in `replay/entry.ts` and `ComparePanel`. Put ledgers, eligibility and diagnostics in the semantic digest. Resolve the contract and case set on the server, and recheck policy identity at commit. |
| W2b single authorization envelope and print | D-05 | One server endpoint returns the destination-specific facts envelope. Prepare the print artifact with an expiry and a generation ID. Assert a three-link chain through print. |
| W2c historical run, sweep text and F04 oracle | D-23 D-22 D-04 D-02 D-03 | Rebuild a historical comparison view. Carry the sweep limits into Markdown. Apply eligibility in the sweep. Add the 72/36 oracle and the incomplete-load bound. Make the fingerprint required for new clients. Add the fork→freeze leg to the cost journey. |

## Wave 3 — evidence, proof and value records

| Ticket | Drift IDs | Scope |
|---|---|---|
| W3a PROOF-1 tables and state machines | D-54 D-14 D-44 D-46 D-68 | Measurement definitions, trial measurements, review events (including inconclusive), commercial and career artifacts, and append-only assessments and protocol records with their links. |
| W3b value ledger and offers | D-73 D-39 D-36 | A cash/settlement/refund/external-cost ledger with the 1,650 / 650 worked example. Distinct metric IDs. A changed payer opens an experiment record. |
| W3c review drawer, withdrawal and outcome search | D-55 D-56 D-45 | Review drawer actions. A withdrawal record. Provider packets go through `outward_blockers`, keyed on policy. Cross-notebook outcome search with a "no matching field outcomes" state and a create UI. |
| W3d field scaffolding | D-24 D-47 D-70 | M2.1/M2.4 decision interview and two-account records. Enrolment, cohort and denominator records for M7/M8/UX-12. A usability-session instrument. |

## Wave 4 — visual redesign, shell and navigation

| Ticket | Drift IDs | Scope |
|---|---|---|
| W4a workspace shell and active panel | D-61 D-15(part) | Extract the shell and inspector from `Blueprint.tsx`. One active-panel descriptor. Left search/add and outline. Edge selection. The result strip follows the main metric. Nearest-survivor focus. |
| W4b launch, intent and return | D-60 | Three paths: "Understand a role", "Fix a workflow", "Test an offer". Decision, owner, evidence and artifact prompts. Stored intent. A return screen. |
| W4c assistive navigation | D-66 D-65 | Graph outline with upstream, downstream, source and return. Named handles. Forced colors. Narrow-width and 200% tests. Offline and cancel tests. Persistent source retry. |

## Wave 5 — visual redesign, building and comparing on the canvas

| Ticket | Drift IDs | Scope |
|---|---|---|
| W5a route gestures | D-62 D-30 | Insertion menu on a wire. Click-click connect. Keyboard connect. A pin-filtered menu. Split and join preview. Three-mode equivalence with one undo. |
| W5b layers and annotations | D-63 D-31(edges) | Work, Decision and Money layers. Annotation edges. Line patterns. Route counts on edges with a click-through to the cases. Model-boundary statement. |
| W5c canvas counterfactual and sensitivity | D-64 D-33 D-15(perf) D-67 | "Try on a branch". Canvas diff. Clickable flip points. Sensitivity input, range and objective picker. Worker, generation IDs and cancel. The 100/200 probe and budgets. |

## Wave 6 — mechanisms, stress, loop and AI skills

| Ticket | Drift IDs | Scope |
|---|---|---|
| W6a presets and designs | D-37 D-38 D-32 | The four remaining operators, including `batch_compatible`. Real forks. Labelled assumptions. Failure and handoff costs. The issuer-forbids rule. A low-tech winning test. The manual fallback. |
| W6b stress and loop | D-40 D-41 D-34 | Failure patches that can fail. A stored frozen baseline. A persisted loop with rounds, parents, policy version and semantic fingerprints. Patch units and reversal observations. |
| W6c AI skills and evaluation | D-57 D-58 D-42 D-59 D-72 | A skill registry. Audit, Stress and Teach/defend. Challenge and Rewire fields. Held-out cases that actually contain their conditions. Paired evaluation on those cases. Latency and cost metrics. Friction records. |

## Wave 7 — data recipes, artifacts and release

| Ticket | Drift IDs | Scope |
|---|---|---|
| W7a import depth | D-51 D-53 D-25 D-26 D-71 | Per-use dispositions, line ranges and timezone policy. Cancellation links. Duplicate, late and ambiguous rows. A second-export preview. `event_objects` wired into import. Pinned UCI, BPI and O*NET recipe scripts. GBP suppression. |
| W7b destination artifacts | D-69 | Vertical-product artifact. Full interview and pilot artifacts. Post-artifact tracking. |
| W7c release fixtures, drill and note | D-74 D-48 D-75 D-76 D-77 D-18 D-20 | The three release fixtures plus the duplicate-title fixture. The six-step restore drill. Permutation and interruption tests. A ticket-receipt template. A release note with a failed case. A mutation receipt with expected and actual values. A reproducer catalog. |

## Status

| Wave | State |
|---|---|
| 1 | committed; Goldfish rounds 1–7 clean (`reviews/waves-1-2-review.md`), nit batch open |
| 2 | committed; same review rounds clean |
| 3 | committed (W3a–W3d, schema 26–30); Goldfish round 1 (3 P1 + 4 P2 + 2 P3) fixed with regressions; API suite green |
| 4 | W4a/W4b/W4c committed; Goldfish and accessibility findings fixed |
| 5 | W5a route gestures, W5b layers/annotations, W5c.2 sensitivity worker and W5c.1/.3/.4 canvas diff/counterfactual/perf committed |
| 6 | W6a six typed operators/five executable, real fork; W6b stress depth + persisted loop (schema 34, `loop_api`); W6c skill registry, evaluation corpora and stage repair — all committed |
| 7 | W7a import depth, second-export preview and pinned UCI/BPI/O*NET recipes; W7b destination artifacts + post-artifact log; W7c release fixtures, interruption/permutation tests, reproducer catalog, ticket template and the updated dossier — all committed |
| 8 | W8a-W8h committed (verification-pass fixes, schema 36-37); EGM rounds 1-5 committed (cap reached); W8 gate and sweep were green at `6cabf1e`, superseded by the W9 final run - see the paragraph below |
| 9 | committed; EGM rounds 1-5 (cap reached); gate and sweep green at `05d12c7` - see the W9 table below |

**State after the 2026-12-10 verification pass.** Waves 1-7 delivered the engineering scope. A
full-handbook verification pass then re-audited the tree
(`2026-12-10_DRIFT_REPORT.md`; `reviews/drift-2026-12-10-verify-{a,b,c}.md`) and found gaps the
earlier "closed" claim had missed, so **W8 (W8a-W8h) is the verification-pass wave**. It is not
a continuation of the old closure statement. Its commits (`git log --oneline e661f3f..HEAD`):

| Ticket | Commit(s) |
|---|---|
| W8a server-resolved, version-checked evidence manifest | `08c713c`, follow-up `0048d24` |
| W8b routed release gates, missing-classification journey, observed routing mode (engine only: `routed.mjs` accepts an observed list, but no board or panel produces one, and it has no contradictory-annotation case) | `c9bdc58` |
| W8c durable protocol UI (autosave, practice fields, finalize/amend, trial join, assessor decision) | `e213235`; W8c2 schema 36 typed practice columns and per-case drafts `284e7c6`; test-literal fix `48ffa7a` |
| W8d buyer stress patches that can fail, structured counterexamples, loop retirement from the UI | `3d1c435`; W8d2 inspector gates editor and journeys `7f02f9d` |
| W8e legacy amounts as historical reports, synthetic labels, DATA-2 projection, AI-1 Audit and Stress | `3cc39df` |
| W8f cash by event date (schema 37), friction records, structured gate sources | `85ebb31`; W8f2 start mode, edge/source/return, pending source, field-session forms `372233f` |
| W8g six-step restore drill, `axiom backup`, 100/200-edge and 30-step perf probe | `729e534` |
| W8h records: generated evaluation measures with real denominators, paired evaluation over all eight served skills, transfer-change form, deterministic wire-removal focus, stale-record corrections, `DATA1-*` mutant ids | `722e39f` |
| EGM round 1: reports and resolution | `357f2d5`; fixes R1-A `a28cc52` (absent manifest unverified, as_of, audit cues, paired default, Audit/Stress/Teach UI, stale-card re-anchor, run picker tests) and R1-B `ec444f5` (typed drill manifest, digest-bound UI close, derived perf budgets, one-wire UX-04 journey) |
| EGM round 2: reports and resolution | `1cf4c92`; fixes R2 (curly-apostrophe negation, trials and entries by as_of, skeptical buyer needs a demand excerpt, ambiguous re-anchor, UI-record digest over the server, `no_row` vs absent table, mutants, record corrections) are `f7f3da3` |
| EGM round 3: reports and resolution | `1003f69`; fixes R3 `22ebdb2` (as_of trial reports read subjects as they stood, clause-scoped negation, code-point quote length, past as_of tests) |
| EGM round 4: reports and resolution | `ef9a362`; fixes R4 `5133946` (single line break is not a clause break, finalize replay ignores branch revision, re-anchor keeps buttons for other cards on the same stale source) |
| EGM round 5 (cap): bug and spec reports and resolution | `fa6c62f`; record fixes R5 `6cabf1e` (budget cause, this table, UI-close figures, STATE, M5 limit, release rows and history) |

### Wave 9 - field-recording forms (schema 38)

Forms that close the gaps the human-gated guide exposed. Status of every row: committed; EGM rounds 1-5 (cap reached); gate and sweep green at `05d12c7`.

| Item | Commit |
|---|---|
| W9: first-day assessment and pretest links, clock times, learner confidence, commercial artifact form, typed trial measurements, usability artifact link (schema 38) | `9c7e66e` |
| EGM round 1: bug report and resolution | `fbefa17`; fixes W9-R1 `fb0b6cc` (positive money, chain-consistent rehearsal flag, learner-bound pretest, verified measured proofs, usability names its artifact, one receipt per paid proof, ISO exponents, task times inside the session) |
| EGM round 2: bug report and resolution | `b9f84e3`; fixes W9-R2 `781e6c9` (absent rehearsal flag inherits the chain, import prices scaled by exponent, one shared exponent table, pretest judged by when taken, ISO check in the form) |
| EGM round 3: bug report and resolution | `dffa089`; fixes W9-R3 `3a380df` (currency normalised once with ISO check, pretest observed_at normalised, validated, not in the future, exposed) |
| EGM round 4: bug report and resolution | `f0776b7`; fixes W9-R4 `02de6e5` (committed imports re-read at stored scale, missing ISO codes, five-minute clock skew) |
| EGM round 5 (cap): bug report and resolution | `10a3848`; fixes W9-R5 `abb61dd` (four-place exponents committable, pickers submit only a choice still on offer, pretest picker uses when taken) |
| Beginner-friendly solo guide (`HUMAN-GATED-TASKS-GUIDE.md`) | `05d12c7` |

**The W8 EGM loop reached its 5-round cap (gate and sweep were green at `6cabf1e`); after W9 the final gate and mutation sweep are green at `05d12c7`.**
This file states no counts: see `gate-receipt.json` for the gate (commit, input digest, every test
count, schema) and `mutation-receipt.json` for the mutation sweep, and treat any number in an
older evidence page as that page's own date. The human/external gates in `QUALIFICATION.md`
(operator interview, learner studies, buyer/hiring evidence, screen-reader user, live provider,
real public datasets) remain open. Earlier waves' evidence pages keep the counts that were true
when they were written.

The independent Goldfish round over the committed Waves 4c–7 found five P1 defects and four
P2s. All were fixed with regressions: mutation credit now reads the failing test name (not a
substring); cancellation netting selects a sale with remaining units; a loop resume restates and
verifies the stored budget and replays the stored baseline, with unknown-evidence re-checks
overlaying only current gate states; the measured rubric is exactly the registry rubric; split
insertion and manual gestures share one connection validator; the second-export diff compares
source fields only; the Decision layer cites attached authority claims only; decline/no-response
keep their observed date; the release dossier's failed-case scope matches M3.

**W7d landed ahead of its wave** (the two drift items the first queue missed): `/api/health`
now names release, schema, graph (current 2 + legacy 1), serial and routed engines, the replay
runner and the decision policy as separate dimensions; `save_branch` refuses a schema-1 → 2
upgrade on a parentless baseline with `graph_upgrade_requires_fork` (and a 2 → 1 downgrade with
`graph_downgrade_unsupported`), while a fork may upgrade. Tests:
`api/tests/test_release_dimensions.py` (6) and the mutant `W7d-upgrade-guard`; `split.spec.ts`
forks first and has a baseline-refusal leg.

### Drift items not in the original wave map

- D-06 (a split upgrades a schema-1 board in place, not on a fork) and D-13 (/api/health omits
  graph, projection/comparison, pack, mapping and scenario-suite versions) were missed by the
  first queue. They join W7 as **W7d · release identity and schema-upgrade guard**.

## Follow-ups recorded during Wave 1

- W5a: `validateConnection` must refuse an explicit `standard_out`/`exception_out` handle that is already taken; `connect` must forward `sourceHandle` and use `planConnect`/`planInsert` (P3).
- W7c (D-18): the mutation harness credits a case when the intended test *name* appears in the output; require the named test to be reported failing. Web mutants need `NO_COLOR=1 FORCE_COLOR=0` in this shell.
- `formatMoney` converts exact money strings through `Number`; display above 2^53 is inexact.
- W4a.3: decide where the strip's period comes from (demand card period vs pack).

## Session stop (2026-12-09, usage limit) — resolved

The two opportunity journeys failed because the strict API model refused W2c's new
`lowerBounds` key, so every fork save after a recompute was a 422 (fixed in 34ca865).
The stopped workers' edits were stashed (`stash@{0}`) and re-dispatched: W2b reused its
envelope code (37f887d); W3a reads its part as reference; W6a is still only in the stash.

## Follow-ups recorded in Wave 2

- A failed branch save is silent: the save indicator does not stop a verdict being shown for an unsaved fork (found while diagnosing 34ca865).
- The print registry is in memory: a restart makes every prepared print `print_unknown` (fail-closed, by design for now).
- Worker briefs must require `node --test infra/ci/mutants.test.mjs`, not only `--only <id>` (two W2b mutants failed the self-test).

## Follow-ups recorded during W4

- W4c owns the a11y-review items routed out of W4a: outline rows must render unit, incoming and
  outgoing route, the full description and go-upstream / go-downstream / go-to-source / return
  actions; the empty/filtered outline must be announced; ≤960 px must fix the visual/tab order;
  Enter/Space on a card must announce the selection; `aria-current` replaces `aria-pressed`.
- W4c also owns a forced-colors scan of the older panels (the new `styles/{edge,outline,strip}.css`
  already carry forced-colors rules).
- W5b: the seeded `ap-routed` card coordinates were spread so cards no longer overlap; the route
  schematic in `RoutedStatus` is still a schematic, not two boards side by side.
- R7 nits still open (unpriced failed call labelled settled, Gemini post-response usage, sweep
  range above the domain max, dominance cents via Number, `variableCents` zero text, legacy tie
  order, blank-record backfill tests, unscoped `POST /case-events/{id}/objects`).