# AXIOM drift report — December 8 handbook vs the tree at M1

**Date:** 2026-12-09 · **Baseline:** `59a63cc` · **Tip:** M1 tip (see `git log`)
**Method:** read each M0/M1 requirement in
`AXIOM-v4-Implementation-Handbook.md`, locate the implementing files, read
them, and run the named oracle where one exists. Only differences are reported.

## M0 · Establish a trustworthy baseline

### M0.1 · Pin release identity

No drift. Release 4.0.0 is one constant mirrored by three manifests; schema
(14), engine (`serial-week/1`) and graph (1) are separate; `/api/health` names
each and the receipt records and checks them (`test_version_identity.py`,
receipt contract tests).

### M0.2 · Preserve existing behavior

- Implemented: the canonical gate, a machine receipt that fails closed, the
  added `api/uv.lock` and `web/index.html` inputs, F11's per-case clean control,
  named failing assertion, restore pass, setup-error rejection and three runner
  controls.
- **Drift (minor):** the receipt's `omissions` still carries the 2026-12-07 live
  smoke sentence. It is dated and says "measured separately", so it is a
  historical claim rather than a current one, but it lives in the live release
  record. The handbook asks historical claims to move to dated records.

### M0.3 · Convert review findings into regression cases

- Present: F01 (`freeze-conflict.spec.ts`), F02 (`variableCost.test.ts`),
  F03 (`sweep.test.ts` 11/12 fixture), F04 (`evaluateCandidate.test.ts` named
  pool and absent gate), F05/F06 (`print-authorization.spec.ts`,
  `pasteScope.test.ts`, `paste-scope.spec.ts`), F08
  (`test_evaluation_repair.py`), F11 (mutation harness).
- **Drift:** F07's reproducer now lands with DATA-1
  (`test_import_dispositions.py`: fractional quantity quarantined, bad amount
  still `trace_only`); F09 (protocol session persistence) still has no named
  regression and remains scheduled with M7. M0.3 is therefore partial until then.

## M1 · Repair the boundaries

### M1.1 · Cost and metric identity

- Cost intent is carried through editor, serialization, projection, API
  validation, card and document, with `excluded / known / unknown /
  legacy_unspecified` and the six-order oracle (7200 / 7050 / zero / withheld /
  legacy withheld).
- **Closed drift:** the metric half was initially missed. The named-pool fallback
  in `evaluateCandidate.metricValue` and the absent-gate escape (intersecting
  failed ids) are now fixed: an absent named pool is unknown and never
  substituted, and an unrecorded mandatory condition returns `check_first`
  naming it. Regressions and mutants added.
- **Drift (minor):** the candidate's pool integrity is checked on
  `requested.pools`; an incomplete load (`usedTicks === null`) still returns an
  unknown value without exposing the lower bound in the reason. The handbook
  asks to preserve incomplete-load bounds separately from exact minutes.

### M1.2 · Sensitivity

- Implemented: one pool resolver, named states, tie bands, reversals across
  unknowns, coverage and limits, domain bounds, single-branch disclosure,
  aria-live summary and a readable limits list.
- **Drift (interpretation, resolved):** the exported document text does not
  carry the sweep. The frozen comparison now records the sweep summary and
  limits beside its rows, and the runs list shows them, so screen and recorded
  evidence agree. The plain Markdown document still describes the decision, not
  the sweep; a document-level sentence needs the compared pair, which the
  document builder does not receive.
- **Drift (minor):** the panel still sweeps only requested volume over a fixed
  ±10 range; the input and range picker is UX-05 work.

### M1.3 · Verified run

- Implemented: preview handshake, displayed fingerprint, stale rejection,
  request key, local replay bundle and runner, server-computed
  `verified / mismatch / historical_unverified`, schema 14, after-restart replay,
  and the two-tab journey that recomputes before recording revision 1.
- **Drift:** an unavailable historical version is shown as the run's revision
  pair, status, served counts, recorded rows and sweep limits in the runs list.
  It is not reopened as the full signed-off comparison screen the handbook
  describes; the data is stored and viewable in summary, the panel view is not
  rebuilt from a historical run.

### M1.4 · Protect inputs and outputs

- Implemented: private-by-default paste with the scope stated before save, the
  200,000-character disclosure, recoverable partial save, one returned-read
  composition for export and print, transitive dependency blocking, prepared
  print artifact and a neutral native print page.
- **Drift:** the "one immutable authorization/facts payload" is three parallel
  reads (sources, logs, blockers) rather than one destination-specific envelope
  returned by the server. The client composes from those returned values, so no
  render is used, but a write between the three reads could mix snapshots. A
  single envelope endpoint is the remaining seam.

### M1.5 · Fix AI measurement

- Implemented: `unitOfWork` canonical key with a legacy alias, attempted versus
  rejected versus delivered citations, per-action criteria with
  criteria_met/missing, origin/fallback/charge-state denominators, branch pool
  namespace for rewire references, and validated fallbacks that settle and
  return `fallback_unavailable` instead of an inapplicable patch.
- **Drift:** the handbook asks for permitted diagnostic counts at parse, schema
  validation, reference validation, citation binding, fallback and rendering.
  The measures distinguish fallback and binding only; parse/schema/reference
  failures are not counted as separate stages. Everything stays out of default
  logs and private text never enters the packet, so the privacy half holds.

## Not verifiable from this checkout

- No hosted provider call, no client file, no buyer, no independent reviewer and
  no practitioner session. M7/M8 and the field gates stay open.
- The public UCI/BPI corpora are not present; the import fixtures are synthetic
  and labelled so.

## Review round (independent, 2026-12-09)

Three fresh-context reviewers read the M0/M1 change set. Findings and disposition:

- **Standards (5 hard).** The replay subprocess ran inside the write transaction
  (concurrent saves could hit the 5 s busy timeout); a retry key did not compare
  the branch pair or output; the client minted a new key per attempt; the
  generated replay bundle was tracked while excluded from the digest; dependency
  cycles were not blocked. All five are fixed with regressions; mutants pin the
  retry ordering, the idempotency body and cycle blocking, while the write-lock
  fix is pinned by its concurrency test, the client key by the double-freeze
  journey, and bundle tracking by the build step and an empty `git ls-files`.
- **Spec.** The retry lookup had moved after the revision check, so a retry after
  a later save became a revision conflict; the step now runs first and is pinned
  by a mutant. The evidence manifest now carries source version and span, and
  the fingerprint test shows a re-version changes the identity. The Markdown
  download path is now asserted to withhold the same facts as print. The
  progress page no longer claims full M1 closure.
- **Verifier (REJECT).** The rejection rested on the evidence page implying
  completion while this report lists partials, and on the tree moving during
  verification. The evidence page now opens with a status statement and names
  every partial; the final tree is gated once and the receipt committed.

## What this means for the M1 exit

The engineering claims above are testable and the named oracles pass. Four
material items remain before M1 can be called complete without qualification:
F07/F09 reproducers (M2/M7), the single authorization envelope, the historical
run display, and per-stage diagnostic counts. None of them blocks the M1
acceptance oracles (unsupported profit, withdrawn print, mismatched freeze,
named-pool substitution), which now have regressions and mutants.

## Final state (2026-12-09, after M2–M8)

This section supersedes the M1-exit count above where it disagrees; the release
dossier is the single map.

| Earlier remainder | Disposition |
|---|---|
| F07 reproducer (import row dispositions) | **closed** with M2 DATA-1 (\`test_import_dispositions.py\`, M2.1 mutants) |
| F09 reproducer (protocol session persistence) | **closed**: \`protocol_sessions\` (schema 23), restored after a reload (\`test_protocol.py\`, F09 mutants) |
| M1.5 per-stage diagnostics | **closed**: parse/schema/reference counters in every action response and the summary (\`test_stage_diagnostics.py\`, M1.5 mutant) |
| DATA-3 panel | **closed**: observed order and coverage in the Import panel (\`sequences.spec.ts\`) |
| Single authorization envelope | **open** — export/print still compose from parallel reads (M1.4 seam) |
| Historical-run display | **open** — a saved run lists its status, rows and sweep limits; the full comparison is not rebuilt (M1.3) |
| Markdown sweep text | **open** — the frozen run records the sweep; the document text does not carry it (M1.2) |
| Shareable projection of reviewed columns | **open** — a mixed-scope file is stored privately and whole (M2 DATA-2) |
| Remaining operator presets | **open** — two of six (M4.1 requires the first two) |
| Human gates M7.2/M7.3, M8.1/M8.2, M2.1/M2.4 | **not run** — no claim; qualification page names them |

Two review rounds since this report: the M5–M8 two-axis review
(\`2026-12-09_REVIEW-RESPONSE.md\`) closed the review bypass, the transfer leak and
the missing mutation receipt; the targeted F09/M1.5/DATA-3 review is recorded
there too. The release dossier (\`2026-12-09_RELEASE.md\`) states the final
ticket-by-ticket disposition.

---

# Full-handbook drift audit (2026-12-09, second pass)

**Scope:** every chapter of the 8 December handbook (Ch. 1 findings, Ch. 2 architecture,
Ch. 3 M0–M8, Ch. 4 engine, Ch. 5 DATA/PROOF/AI/EVAL, Ch. 6 UX-01…UX-12, Ch. 7 field manual,
Ch. 8 testing/release) against `v3` @ `8c9b607`. **Method:** three fresh-context auditors read
the handbook sections and the code/tests behind each claim in PROGRESS.md and the release
dossier, ran targeted tests and scratch probes (temp DBs only), and reported only differences.
The orchestrator re-checked the High items in source. IDs (`D-nn`) are referenced by
[`V4-WORK-QUEUE.md`](V4-WORK-QUEUE.md). Human-gated items (real operators, buyers,
participants, paid provider runs) are listed once as not evaluable; missing *scaffolding* for
them is drift.

**Headline.** The handbook's headline decision — "deliver one complete visual redesign" — has
no implementation and no tracking: no UX-xx ticket appears in `docs/v4/`. Several M3–M6
tickets marked "delivered" fail their acceptance oracle (routed comparison, routed freeze,
loop gate handling, trial preregistration immutability). The release dossier misstates the
schema (23 vs 24).

## Ch. 1 findings F01–F11

- D-01 [High] F01/M1.3: replay (`web/src/replay/entry.ts`) and `ComparePanel` freeze run the
  serial engine only; a routed (schema-2) board cannot obtain a `routed-week/1` verified run.
- D-02 [Low] F01: `expected_input_fingerprint` optional (`store.py`), omitting it skips the
  stale-input check.
- D-03 [Med] F02: journey stops at reload/export; fork→freeze leg and explicit-zero via UI
  untested.
- D-04 [Med] F04: handbook oracle 72 vs 36 minutes (720→360 s, six items) never asserted;
  missing named pool returns `check_first` instead of unknown minutes; incomplete-load lower
  bound not surfaced.
- D-05 [Med] F05/M1.4: export/print compose from three parallel reads, not one envelope; no
  prepared-print expiry/generation ID; three-link chain not asserted through print.
- D-06 [Low] F10: adding a split upgrades a schema-1 board in place, not on a fork.
- D-07 [Low] M1 evidence page stale (F07/F09 "not in tree"; M1.5 "Open" vs "closed").

## Ch. 2 architecture

- D-08 [High] Freeze step 2: verified digest (`api/axiom/replay.py SEMANTIC_KEYS`) excludes
  lane/pool ledgers, eligibility and diagnostics.
- D-09 [Med] Freeze steps 1/3: contract, evidence manifest and case set are caller-supplied and
  only hashed; commit rechecks graph revisions but not observation digest or policy identity.
- D-10 [Med] `engine_version` accepts any string; unknown policy/units not rejected.
- D-11 [Med] Runner timeout/crash persisted as `historical_unverified` instead of a distinct
  temporary-runner-failure error.
- D-12 [Med] `_canonical_graph` strips position only; node/edge order changes the digest (probe).
- D-13 [Low] `/api/health` omits routed engine, graph format, projection policy, pack, mapping,
  scenario-suite and prompt versions.
- D-14 [Med] State machines: trial review lacks `inconclusive`; learning lacks
  invited/started/declined/due; buyer evidence has no state history, payment evidence or refund
  path ("cash received" is a bare select); candidate lifecycle implicit.
- D-15 [High] Performance rule: no generation IDs or cancellation; `ComparePanel` sweeps
  synchronously each render; `Card.tsx` scans all nodes for currency per card; `Blueprint.tsx`
  is ~2,950 lines with no shell/inspector extraction.

## Ch. 3 / Ch. 4 — M0–M3 and the engine

- D-16 [Low] M0.1: receipt lacks Node/pnpm/Python versions; branch `v3` vs release 4.0.0 not
  reconciled in a record.
- D-17 [Low] M0.2: input-digest sensitivity to `api/uv.lock`/`web/index.html` not automated;
  receipt omissions still carry the 2026-12-07 live-smoke sentence.
- D-18 [Low] Mutation receipt lacks machine-readable expected/actual/policy/fixture.
- D-19 [Med] Mutants missing: dropped held-case intake, double-counted merged completion,
  null-rate→0.
- D-20 [Med] M0.3: no catalog of named minimal reproducers (precondition, entry, expected,
  actual, trusted/unknown fields).
- D-21 [High] Routed engine `routed.mjs:107` `rateCentsPerHour ?? 0` turns an unknown rate into
  zero (probe: costKnown=true, contribution 1000); `routedProjection.ts` defaults unrecorded
  rates to 0 and its "cost is unknown" note is false.
- D-22 [Med] M1.2: `sweepOf` never calls `compareEligibility`; `Number()` on cents/ticks without
  large-amount test; sweep limits absent from the Markdown export.
- D-23 [Med] M1.3: historical run shown as a summary row, not a rebuilt comparison.
- D-24 [Med] M2.1/M2.4 scaffolding absent: no record for last ordinary release / last hold /
  override owner / artifacts / contrary example / period / costly time; no two-account
  exception model with a scoped unknown.
- D-25 [Med] M2.2: no ambiguous/duplicate/late dispositions or fixture rows; no "preview changes
  for a second export from the same company"; no grain field.
- D-26 [Low] M2.3: UCI fixture synthetic without attribution/checksum/transform; no bounded
  chunks (handbook allows a labelled synthetic fixture; public-data gate stays pending).
- D-27 [Med] M3.1/M3.2: "missing classification → hold" throws in the engine
  (`routed.mjs:80-85`); missing count never supplied by `projectRouted`.
- D-28 [Med] Routed solver: unknown capacity reported as `deferred`; money via `Number` +
  `Math.round` not exact; no `rejected` count (refused vs unknown gate both `held`); deferral
  policy and order unpublished/hard-coded.
- D-29 [High] M3.4: `routedComparison.ts` computes the old route as `units × baseline` without
  a solver or capacity — at reviewer capacity 19 the UI says "Old route: 10 cases · 30 minutes"
  where the handbook oracle is 6 completes / 18 min; compares minutes at different completion
  counts; the reversal string is closed-form, ignoring capacity and holds. The capacity-19
  baseline is asserted nowhere.
- D-30 [Med] M3.3: only the "+ Split" toolbar gesture; no add-from-wire/port, keyboard variant,
  e2e single undo, or "change reviewer capacity by one, find affected cases" journey.
- D-31 [Med] Ch. 4 step 7/8: no route counts on edges or click-through to the case set; no
  model-boundary statement (weekly capacity ≠ elapsed time); no reversible split preview;
  routed boards not wired into compare/freeze/stress overlays; `Blueprint.tsx:389` swallows
  routed errors.
- D-32 [Med] AP pack lacks the optional manual fallback; "about 20%" neighbouring-count display
  absent.
- D-33 [Med] Sensitivity contract (Ch. 4 §1–2): only requested volume ±10 for "served"; no
  input/unit/branch/cohort/objective picker; no minutes-at-same-completions sentence; no
  cached plan, worker, cancel or 400-point benchmark; no exhaustive-oracle differential test.
- D-34 [Med] Stress patches (Ch. 4 §3) lack unit, affected cards, reversal observation; origins
  read "Operator interview…" though no interview occurred.
- D-35 [High] Routing verification target: no slow reference evaluator, no 0–6 enumeration, no
  exact/one-below capacity sweep, no layout-permutation test.
- D-36 [Med] §6 savings vs monetization: no distinct metric IDs for modelled contribution,
  offer, accepted offer, cash, net retained cash.

## Ch. 3 M4–M8

- D-37 [Med] M4.1: only 2 of 6 operator presets (`prefill_inputs`, `assist_review`;
  `batch_compatible` not executable); "fork" is a preview-id string, apply mutates the live
  graph; `assist_review` machine step in the reviewer's pool, `reworkBps: 0`, hard-coded
  constants; no rule rejecting "issuer forbids machine-assisted release and no manual review".
- D-38 [Med] M4.2: AI design pays nothing for failures/handoff; ratios are unlabelled
  assumptions; authority check is a substring heuristic; "comparison can favour low-tech" untested.
- D-39 [Med] M4.3: no recorded-collections ledger, so "fee adds zero" is vacuous; changed payer
  opens no experiment record; required terms pass at 3 characters.
- D-40 [Med] M5.1: four failure patches are observe-only and always "pass"; `malformed_capacity`
  reports failed when the engine correctly refuses; "frozen baseline" is the live graph; library
  routed-only and not stored.
- D-41 [High] M5.2/AI-2: an undecided hard gate retires the candidate (`loop.ts:187-192`)
  instead of "blocked pending evidence"; loop state only in React state (no resume across
  reload); UI passes no hard gates/scenarios/decisive evidence; no revision rounds, parent
  pointer, policy version, staleness, semantic-fingerprint duplicates or order-independent
  domination.
- D-42 [Med] M5.3: paired table N=1 per action, not the held-out cases; abstention = invalid
  draft; "useful reviewed" is automated; receipt lacks settings/retries/fallback policy.
- D-43 [High] M6.1: preregistration fields overwritten in place by `update_trial` after start
  (`store.py:1373`) without history.
- D-44 [Med] M6.2: measurements are free JSON with no definition/version; reviews lack role,
  scope, rationale, contrary evidence; reproduced value never compared; no immutability triggers.
- D-45 [Med] M6.3: no cross-notebook search (patterns scoped to one blueprint); no "no matching
  field outcomes" state; no UI to create patterns/hypotheses; redaction misses buyer and other
  worker names; reviewer not checked against creator.
- D-46 [Med] M7.1: amendment is an in-place UPDATE losing intermediate answers/help; assessor
  decision overwritten; no assessor≠learner check.
- D-47 [Med] M7.2/M7.3/M8.1/M8.2 scaffolding: no enrollment/pretest/cohort denominators,
  counterbalancing, delay/transfer capture; no records separating buyer receipt, operator
  measurement and hiring review.
- D-48 [High] M8.3: restore drill covers ~2 of 6 steps (v3 single empty blueprint; no populated
  v1/v13, per-table counts, graph hash, source/quote, run fingerprint, backup CLI, interruption,
  shadow projection, UI close-out); migrations 014–022 lack BEGIN/COMMIT and 023–024 set
  `user_version` outside the transaction (non-atomic, probe-confirmed). M8 evidence says
  "rehearsed".

## Ch. 5 evidence, AI and evaluation

- D-49 [High] DATA-1: `Infinity`/`-Inf` raise `OverflowError` → HTTP 500; `sNaN` raises;
  `1e400` accepted. No finite-decimal/bounds checks.
- D-50 [High] DATA-3/UI: `ImportMappingIn` lacks `role`; the UI's Actor mapping gets 422
  (probe-confirmed); the test bypasses HTTP.
- D-51 [Med] DATA-1: `ParsedRow` lacks source version, physical line range, per-use
  dispositions, currency/locale/timezone policy, mapping version, `unknown`; record index used
  as line number (multiline skews locators); extra columns silently truncated; repeated
  activities auto-labelled "rework"; naive timestamps ordered as known; no cancellation link,
  unresolved/netted reversal or preview count; fixtures miss multiline, partial refund, ties,
  missing approval.
- D-52 [Med] DATA-2: stage→receipt link written in a second transaction; a retry with a
  different mapping is replayed as the original receipt (`mapping_digest` never compared);
  ownership of `trials.decision_run_id`, `outcome_patterns.trial_id` and dependency parents not
  enforced by blueprint. Shareable projection of reviewed columns open.
- D-53 [Med] DATA-3: `event_objects` not wired to import; no shipment-grain cost; no
  question-on-node for missing IDs/contradictions; mapping screen lacks event type, eligibility,
  decision owner; acceptance fixture (3 ordinary, 2 exception, 1 unresolved) absent.
- D-54 [High] PROOF-1: measurement definition, trial measurement, review event,
  commercial/career artifact and outcome index tables absent.
- D-55 [High] PROOF-2: no review drawer (open source / compare definitions / record rival /
  accept for this scope / withdraw); withdrawal is a bare scope UPDATE; provider packets ignore
  `outward_blockers`; preview cache key lacks policy revision/packet fingerprint; consent not per
  destination; settlement/refund/"saved $2,000" acceptance untested.
- D-56 [Med] PROOF-3: no numerator/denominator pooling rules, context/sample/period/adverse
  display; ranking by creation time.
- D-57 [High] AI-1: no skill registry (schema, scope, outcomes, version, owner); Stress, Audit
  and Teach/defend skills absent; Challenge lacks "who can answer"/"answer that would change the
  decision"; Rewire lacks owner.
- D-58 [High] EVAL-1: held-out cases still topic-only; fixture never echoes `unitOfWork`; no
  through-route test; first node's condition wins (`setdefault`), no contradiction test;
  provider usage read from shared `last_usage` after the lock (race) — no per-call envelope; no
  latency/token/cost-per-usable metrics or blind reviewer protocol.
- D-59 [Med] EVAL-2 / track exit: no frozen validation/sealed corpus, exclusion policy or
  setting receipt; no anonymised file→claim→back case; evaluation reports lack positive/negative
  controls.

## Ch. 6 workspace and UX-01…UX-12

- D-60 [High] UX-01: entry routes are "Study a role / Improve an operation / Examine an
  opportunity"; no bounded-decision/owner/evidence/day-end-artifact prompt; no stored intent; no
  return screen (last frozen finding, what changed, next question); no blank/legacy/cold-resume
  tests.
- D-61 [High] UX-02: no active-panel descriptor (independent booleans, first-open wins); no
  left search/add/outline; 15 header buttons, no next action; inspector cannot select edges or
  claims; result strip always "Modeled contribution" (ignores `mainMetric`), no period/run
  status; no nearest-survivor focus.
- D-62 [High] UX-03: no insertion menu on a wire; no click-source-then-target; no pin-filtered
  add menu or split/join preview; no three-input-mode equivalence test.
- D-63 [High] UX-04: no Work/Decision/Money layers (lenses only change a text line); edges not
  marked "annotation"; no pattern distinction beyond label; no annotation-vs-route fingerprint test.
- D-64 [High] UX-05: no "Try on a branch" from the binding node; no canvas diff; flip points not
  clickable; no paused-branch/buyer-threshold states or smallest-missing-measurement offer.
- D-65 [Med] UX-06: source-retry state lost on reload; no offline or cancelled-action tests.
- D-66 [High] UX-07: no graph outline or upstream/downstream/source/return navigation; handles
  unnamed; `article` with `aria-pressed`; no forced-colors; no narrow/200% graph-editing tests.
- D-67 [Med] UX-08: probe is 40 nodes, not 100/200; no rapid-edit/viewport matrix, long tasks,
  cold start or baseline-derived budget.
- D-68 [High] UX-09: protocol save overwrites in place; no appended dated assessment or
  superseded reference; no frozen-run link, reviewer role, observed-at, consent, evidence
  visibility, trial join, cancellable draft/autosave.
- D-69 [High] UX-10: no vertical-product artifact; interview artifact lacks dated posting,
  unaided explanation, adverse case, employer question; pilot artifact lacks ordinary+held case,
  time-bounded ask, approver; no post-artifact tracking.
- D-70 [Med] UX-11/UX-12 scaffolding: no usability-session instrument; denominators partial (no
  enrolled/eligible, pilots offered/started, cash/invoiced by currency and period, reviewed
  trials/eligible); no elapsed/active/assistance display.

## Ch. 7 field manual

- D-71 [Med] No UCI 352 / BPI 2019 / O*NET recipe scripts or provenance records; GBP only warns
  instead of suppressing money.
- D-72 [Med] No friction record, information-purchase prioritisation or three-alternative
  semantic-diff collapse.
- D-73 [High] Captured-value worked example (2,400 − 300 − 450 = 1,650; imputed labour → 650 as
  an assumption) has no ledger, implementation or test.

## Ch. 8 testing and release

- D-74 [High] Release fixtures: (1) schema-13 legacy-null project with restricted chain absent;
  (2) AP series lacks buyer objection and versioned expected outputs; (3) career role fixture
  dirs hold only `.gitkeep`; duplicate-title fixture absent (`ActionPanel` defaults to title
  matching).
- D-75 [Med] Ladder: no stable-ID permutation property test, interrupted import or migration
  tests.
- D-76 [Low] No worker self-inspection/ticket-receipt template.
- D-77 [High] "What counts as complete": no release note showing one failed case, why, the
  flipping constraint and surviving scope.
- D-78 [Med] RELEASE.md says schema 23 / migrations to 023; code and receipt say 24.

## Not evaluable (human-gated)

M2.1/M2.4 operator sessions, M7.2/M7.3 participants, M8.1/M8.2 operator/buyer/hiring evidence,
UX-11 sessions, screen-reader user, live paid provider runs, real UCI/BPI files where no network
copy is pinned. These stay open with their scaffolding tracked above.
