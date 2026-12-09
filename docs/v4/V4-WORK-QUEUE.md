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
| 1 | in progress |
| 2–7 | queued |

## Follow-ups recorded during Wave 1

- W5a: `validateConnection` must refuse an explicit `standard_out`/`exception_out` handle that is already taken; `connect` must forward `sourceHandle` and use `planConnect`/`planInsert` (P3).
- W5/W2: no UI field yet sets `missingCases` on a split (engine, projection and API accept it).
- W7c (D-18): the mutation harness credits a case when the intended test *name* appears in the output; require the named test to be reported failing. Web mutants need `NO_COLOR=1 FORCE_COLOR=0` in this shell.
- `formatMoney` converts exact money strings through `Number`; display above 2^53 is inexact.
- W4a.3: decide where the strip's period comes from (demand card period vs pack).

## Session stop (2026-12-09, usage limit)

- **Committed on `v4-completion`:**
  - Wave 1: W1a, W1b, W1c and W1d.
  - The UX domain modules P1–P6.
  - W2c.
  - Gate fixes: line-ending-aware mutant anchors and the toolchain probe.
- **Gate (clean worktree `../axiom-gate` at `c11faf0`):** every stage passed except the
  browser journeys, where 2 of 118 failed. Both are in `tests/e2e/opportunity.spec.ts`:
  - Line 80 expected `ready` and got `check_first`, shown as "saved comparison is stale".
  - Line 166 expected `parked` and got `check_first`.
  - Probable cause is W2c's stricter `evaluateCandidate` or sweep (it now uses exact
    `usedTicks`, or treats the candidate as stale). This is not yet diagnosed. Fix it before
    the Wave 1–2 review loop.
- **Stopped mid-work, with unreviewed and uncommitted edits in the working tree:**
  - W6a: presets (mechanisms, presets, operators, designs, authority and mechanismBindings,
    plus packs).
  - W3a: PROOF-1. It had barely started.
  - W2b: authorization envelope.
  - Review each diff against its brief, or discard it (`git status`), before continuing.
- **Next:** fix the two opportunity journeys, then gate, mutation sweep and EGM review loop
  for Waves 1–2. Then W2a, W2b and Waves 3–7.
