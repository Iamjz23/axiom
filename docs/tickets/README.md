# Ticket closures

One file per closed ticket. A ticket is closed only when its acceptance command
ran on the final tree and its artifact exists. Numbers below are from real runs
on this host, not estimates.

| Ticket | State | Evidence |
| --- | --- | --- |
| M0.1 | done | `pytest tests/acceptance/test_m0_1.py` — 5 passed |
| M0.2 | done | `pytest tests/acceptance/test_m0_2.py` — 6 passed; contract drift check |
| M0.3 | done | `pytest tests/acceptance/test_m0_3.py` — 7 passed (real concurrency) |
| M0.4 | done | `pytest tests/acceptance/test_m0_4.py` — 7 passed |
| M0.5 | done | `pytest tests/acceptance/test_m0_5.py` — 5 passed |
| M1.1 | done | `playwright test tests/e2e/notebook_lifecycle.spec.ts` — 3 passed (desktop) |
| M1.3 | done | `playwright test tests/e2e/mobile_reader.spec.ts` — 3 passed (phone) |
| M1.2 | done | `playwright test tests/e2e/manual_outline.spec.ts` — 2 passed (desktop) |
| M1.5 | done | wave-a: `autosave.spec.ts` 3 + `outbox.spec.ts` 2 + 5 unit suites + `test_m1_5_sync.py` 5 |
| M1.4 | done | `playwright test tests/e2e/canvas_projection.spec.ts` — 4 passed (desktop) |
| M1.6 | done | `playwright test tests/e2e/workspace_accessibility.spec.ts` — 6 passed, 0 skipped; `workspace_profile.spec.ts` — 2 passed. The earlier `test.fixme` was removed once the real cause (a `?node=` re-select loop, not React timing) was fixed. |
| M2.1 | done | `pytest tests/acceptance/test_m2_1.py` — 8 passed |
| M2.2 | done | `pytest tests/acceptance/test_m2_2.py` — 5 passed |
| M2.3 | done | `pytest tests/acceptance/test_m2_3.py` — 7 passed |
| M2.4 | done | `pytest tests/acceptance/test_m2_4.py` — 6 passed |
| M2.5 | done | `pytest tests/acceptance/test_m2_5.py` — 6 passed |
| M2.6 | done (replay) / **blocked** (hosted) | `accounting_journey.spec.ts` 4 passed; `blueprint_profile.spec.ts` 1; `fork_branch.spec.ts` 1; `run_cancel.spec.ts` 1. Hosted smoke exits 2 BLOCKED: no credential, nothing attempted. |
| M3.1 | done, after a review falsified it | `pytest tests/acceptance/test_m3_1.py` — **15 passed**; `pnpm --filter web test` — 43 passed (10 cursor cases). Committed first as proven at 10 tests; an adversarial review measured the ticket's own VERIFY clause and got `NORMALIZED EQUAL: False` on the ordinary drag-reorder path, because displaced siblings were renumbered with a bare UPDATE that emitted no event. Fixed with migration 005 (`object_placements`) and a proof-by-reversion each; three of the original ten tests could not fail on the defect they named. Full record: `docs/waves/wave-d-m3_1-review.md`. |
| M3.2 | done | `pytest tests/acceptance/test_m3_2.py` — 10 passed; `pnpm --filter web test` — 82 passed (39 new: merge, resolution, cache purge, refusal taxonomy); `offline_conflict.spec.ts` 6 + `offline_conflict_phone.spec.ts` 1 (both projects). The conflict sheet did not exist before this ticket: a 409 surfaced as a dead-end error string. |
| M3.3 | done | `pytest tests/acceptance/test_m3_3.py` — 18 passed over five consecutive runs; `test_m2_5.py + test_m3_3.py` 26 passed. Durable leases with a monotonic fence, reservation/settlement with a per-account advisory lock, compare-and-set settle-once, and continuation under a new run id. Six fences were each disabled in turn and the matching test failed with a real message — the settlement one charged 24000 for a 12000 call. |
| M3.4 | done | `pytest tests/acceptance/test_m3_4.py` — 12 passed over three consecutive runs; `export_import.spec.ts` 3 journeys. Lossless means the notebook's whole HISTORY, not its projection: 16 tables from one repeatable-read transaction, text byte-for-byte because quote offsets must survive, and a second import reports a no-op with counts instead of duplicating. Export refuses to emit if any passage anchor disagrees with its source bytes. |
| M3.5 | **machine half done / human half pending** | `alpha_recovery.spec.ts` — 1 passed (two contexts: laptop + Pixel 7, own storage each; offline edit → conflict → merge → graph agreement → isolation → cancellation). `infra/ci/verify.sh` — CI OK, 53 journeys; 138 Python acceptance. Requires a human session before the ticket closes; see `docs/releases/alpha.md` and `evals/usability/alpha_script.md`. **Nothing in the register's PASS state covers the usability clause.** |
| M4.1 | done | `pytest tests/acceptance/test_m4_1.py` — 11 passed (3 consecutive runs); acceptance suite 149 passed; `generate.py --check` clean; `verify.sh` prints CI OK, 53 journeys. Migration is `006_source_lifecycle.sql`, not the handbook's `004_sources.sql` (004 and 005 were already applied). |
| M4.2 | done | `pytest tests/acceptance/test_m4_2.py` — 16 passed; markdown/text/HTML/CSV/JSON/PDF import with `html.parser` stripping (never a tag regex), CSV rows carrying their headers, offsets resolving mechanically, executable content refused by sniffing rather than extension, and reachability as a stored four-state fact so a file with no URL can never be reported reachable. 920,502 bytes imported in 312/386/380 ms against a 2.0 s bound. |
| M4.3 | done | `pytest tests/acceptance/test_m4_3.py` — 13 passed; acceptance suite 178 passed; `generate.py --check` clean; `evidence_grounding.spec.ts` 1 passed desktop + phone; `verify.sh` prints CI OK. Migration is `007_evidence_grounding.sql`. Protection had no representation before this ticket; `protected_notes` is the minimum that makes "a protected note remains intact" testable. Mirror lineage is a stored fingerprint, not display-time similarity; reported-assertion vs verified-local is enforced by Python AND two Postgres CHECKs. |
| M4.4 | done | `pytest tests/acceptance/test_m4_4.py` — 16 passed; acceptance suite 194 passed; `verify.sh` CI OK. Migration `008_retrieval_scope.sql` adds access paths only. Scope (workspace, branch, as-of, lifecycle) is in the WHERE of the SAME statement that ranks, so a revoked row cannot be ranked, counted or quoted by `ts_headline`. Four distinct empty states. Ranking uses `ts_rank_cd` normalisation 32 because the raw score grows with passage length. |
| M4.5 | done | `pytest tests/acceptance/test_m4_5.py` — 42 passed; acceptance suite 236 passed; `import_library --check` reproduces 109 records / 48 precedents / 57 sources byte-for-byte. Boundary audited independently: 230 prose strings ≥40 chars in the withheld store, ZERO in the runtime corpus. `claim_status` is `min(claimed, ceiling)` with the precedent not an operand, so a library fact cannot elevate a target claim. |
| M4.6 | done | `pytest tests/acceptance/test_m4_6.py` — 31 passed; acceptance suite 314 passed; `verify.sh` CI OK, 56 journeys. Frozen 27-case benchmark (digest `0dae52da…`) over the six required case types. **Decision: `retain_incumbent`** — no challenger cleared the predeclared thresholds. The graph lane's +5/26 is reachability on the seeded multihop slice; identical to lexical on every unseeded slice. The vector arm is declined with both runtime-checked reasons (no pgvector, no embedding provider). |
| M4.7 | done | `pytest tests/acceptance/test_m4_7.py` — 47 passed; acceptance suite 314 passed; `discovery.spec.ts` 2 journeys; `verify.sh` CI OK, 56 journeys. Gaps are first-class results, not footnotes. Zero egress measured at the single point a request would leave, not read from a flag; 20 hostile URLs refused including decimal/hex/octal/IPv4-mapped loopback and the cloud metadata endpoint. Limit recorded in the module: the address is validated but not pinned, so DNS rebinding could pass — fix belongs in `fetch.py`. |
| Host guard | done | `pytest tests/acceptance/test_host_windowless.py` — 3 passed |
| Web reducer | done | `pnpm --filter web test` — 8 passed |
| M5.1 | done | `pytest tests/acceptance/test_m5_1.py` — 38 passed (3 consecutive runs); whole suite 355 passed; `generate.py --check` clean; `build_snapshot.py --check` clean; `verify.sh` prints CI OK, 56 journeys. Eight proof-by-reversion runs recorded in `evals/reasoning/protocol.md` §6.1. **Field-performance state is `blocked_no_sealed_cases`: no claim is available and the code refuses to produce one.** |
| M5.2 | done | `pytest tests/acceptance/test_m5_2.py` — 46 passed (3 consecutive runs); whole suite 401 passed; `generate.py --check` clean. Three operators (decompose/challenge/compare), each declaring activation with a refusal reason, inputs, evidence kinds, output and a resolvable on-disk fixture. Admission is ordered value → pins → dedupe → blocked, and `ACTIVE_STATES` has exactly one member so a rejected or blocked question is **not in the queue** rather than last in it. M5.1's case-scale dedupe measure was reused first and **measurably failed** on questions (a question carries no figures, so the shared-number channel is empty), so a question-scale measure was registered with its thresholds set from measurements: 9/9 paraphrases caught, 0/250 negatives fire. |
| M5.3 | done | `pytest tests/acceptance/test_m5_3.py` — 24 passed (4 consecutive runs); whole suite 425 passed; two Playwright specs; `verify.sh` CI OK, 58 journeys; migration `009_frontier_execution.sql`, fresh DB 25/25 tables. Ranking is a sum of five signed terms asserted to add to the score at 1e-12, and `explain()` names the fork, the margin against the runner-up **with the terms that produced it**, and the cheapest first step. Two independent races tested with a real `threading.Barrier` on separate connections: the money fence (two questions, one budget slot) and the question fence (two workers, same question), each failing separately when removed. The trace clause is enforced by a DB CHECK — `decision <> 'stop' OR stop_reason IS NOT NULL` — so a stop without a reason cannot be written at all. **Found and fixed a real accounting bug:** `admit_run` reserved before inserting the run, so `ledger.reserve`'s `UPDATE runs SET reserved_microusd` matched no row and every run recorded 0. Confirmed in live data: 4,649 historical runs at 0, the five most recent now at 50000. |
| M5.4 | done | `pytest tests/acceptance/test_m5_4.py` — 35 passed (4 consecutive runs); whole suite 460 passed; `generate.py --check` clean; `verify.sh` CI OK, 58 journeys. Blind first pass is **structural, not conventional**: `Brief` is frozen with no field an assessment could travel in, single-use seals refuse hand-built briefs, `assess(brief, draft)` takes exactly two parameters, `assessments()` raises while the phase is open, `seal()` refuses a panel missing a persona, and `Reply` cannot exist on an unsealed room — six guards, each proven by removing it. Personas are derived from a committed intake (`derive(intake)`, one parameter, no role list) and a test edits the case five ways requiring the panel to follow. A simulated stakeholder's assertion is refused as evidence (`stakeholder_assertion_is_not_evidence`); duplicate and reordered critics add no weight (weight counts distinct positions, consolidation sorts before clustering); conflicting testimony keeps both sources ordered by reference so neither reads as primary. |
| M5.5 | done | `pytest tests/acceptance/test_m5_5.py` — 29 passed (4 consecutive runs); whole suite 489 passed (460 baseline + 29); `generate.py --check` clean; `verify.sh` CI OK. The termination clause is **computed, not policed**: `continuation()` applies six conjuncts in a fixed order — a resolvable target, novel content by the registered M5.2 measure, a check exists, that check has not run, it can alter the outcome (`alters - {outcome}`), and budget remains in two dimensions — and every stop is one of ten typed reasons, each produced by a real run in `test_every_stop_reason_is_reachable`. Four rebuttal targets with distinct resolution semantics: evidence verifies (reading `claim_evidence_view`, carrying `passage_refusal`'s typed reason), an assumption is tested, the metric is **redefined as a decision** (`rebuttal_win` is a constant false), and an earlier objection is answered or caught as a restatement. `Check` cannot be constructed without a four-field `Bound`, so an open-ended search is unrepresentable; an outstanding finding ends the run `awaiting_check` with that bound published as the next observation. Dissent is retained by construction (`DissentSet.dropped` is a declared zero, no preferred-side field), and declining writes `propose_revision` + `reject_proposal` through `commit_command` so the claim's head is byte-identical and the rejection is a row in its history. Five mechanisms proven by reversion with the real failure messages recorded in the test docstring; a sixth defect found and fixed on the way — the accept route recomputed the debate from a body without facts and reported `retain` for a claim its own evidence refutes. **Closure note:** the browser journey `debate_panel.spec.ts:244` failed on the final tree (deterministically in-suite, passing only in isolation), exposing a second real defect — `routes/debate.tsx` depended on `state`'s identity, and `announce()` re-renders the tree, so a *successful* accept restarted discovery, found no contradiction at the claim's new revision, and unmounted the panel: the success erased its own acknowledgement. Fixed in `ac29690`; 6 passed on three consecutive runs. |
| M5.6 | done — nothing enabled | `pytest tests/acceptance/test_m5_6.py` — 39 passed (4 consecutive runs); whole suite 528 passed (489 baseline + 39); `generate.py --check` clean; artifacts ok; M5.1's audit still 38 passed. **16 arms / 336 blinded cells, 0 executed** — `provider_status()` is `mode='replay'`, so a draft would be the blueprint's words scored against another case's key, the same confound the ticket refuses one level up; the rules are exercised by a declared executor in the tests, as M4.6 did. **Verdicts: frontier and budget `defer`, challenge and debate `revise`; no stage enabled.** challenge costs 6 calls (1 + `MAX_PERSONAS`=5) and debate 5 (1 + `max_checks`=4) against `max_provider_calls`=3, so they are *unpayable* rather than unmet — deferring would wrongly imply more evidence could rescue them. The confound refusal is structural: `attribute()` compares `model_id` then `scaffolding_id`, `Attribution.claim()` is the only path to a `ProtocolClaim` (the class has no `claim()` method, asserted by source inspection), and the two registered baselines genuinely cannot be reported as a protocol result. `field_claim()` calls `field_performance(...).require()` and records `blocked_no_sealed_cases` with 0 sealed; `FieldClaim` has no numeric field. A non-enable verdict cannot be built without a `follow_up` naming `resolvable_pairs()`=6 at alpha 0.05. Limits stated: only 6 of 21 cases carry an adjudicated key, and all 6 name gold ids in a different id space from their runtime documents (counted, not hidden). |
| M6.1 | done | `pytest tests/acceptance/test_m6_1.py` — 45 passed (3 consecutive runs); whole acceptance suite 573 passed (528 baseline + 45); `generate.py --check` clean. **Allowlisted registry, four formulas** (`batch.contribution`, `unit.cost`, `batch.break_even`, `labor.cost`), each versioned and declaring its typed inputs, output unit and coverage. Gate arithmetic exactly as briefed: 33/-5.00, 34/+10.00, 50/+250.00, unit cost at 50 = 20.00, break-even 33.3333 with first whole unit 34. **Four typed refusals, each proven by reversion:** zero quantity is `zero_quantity` (not 0.00, not Infinity); nonpositive contribution is `no_finite_break_even_zero_contribution` vs `..._negative_contribution` (kept apart because the remedies differ); a withdrawn cost is `missing_input` (the reversion that defaults it to 0 reports **750.00**); CAD beside `unspecified dollars` is `mixed_currency` (**250.00** under the reversion). `run()` has no default rounding mode and no optional input; `Duration` has no untagged constructor, and the A-WEEK minutes->hours conversion is derived from the tags and written into the conditions (the reversion that ignores the basis reports **10,800.00** instead of 180.00). Money is `Decimal` throughout and a binary float is refused at the boundary. Currency is a label, not an ISO code: B-BATCH's `unspecified dollars` is carried verbatim with `iso_shaped: false`, and two labels combine only when identical. |
| M6.2 | done — the ticket's 128 is not reproducible | `pytest tests/acceptance/test_m6_2.py` — 34 passed (3 consecutive runs); whole acceptance suite **607 passed** (573 baseline + 34); `generate.py --check` clean; `verify.sh` CI OK. **One new registry formula, `period.total`** (M6.2, v1), because a revenue or cost line is `per-unit amount x quantity` and the alternative was inlining the multiplication in the operating model; the model owns no multiplication, no rate conversion and no rounding. Five attributed lines per period (`fee_revenue`, `nonlabor_cost`, `desk_labor`, `rework_labor`, `fixed_cost`), each carrying its actor, unit, period and the formula that priced it — an unattributed charge raises `UnattributedCost` rather than being totalled. **Accrual and cash are separate calls, not a flag:** `Invoice.received()` returns `0.00` for a signed-uncollected invoice while `recognised()` returns its amount, and `cash_net + receivable = accrual_net` is enforced on both statements. A-WEEK reproduces AC-04's own figures exactly (648/90/108/72/300 -> **78.00**; **0.00** at the 50 min/rescue exhaustion, whose 104 is the *increment* across four rescues — 26 each on top of 24; **-30.00** at 60). **`infeasible_capacity` is its own conclusion**, distinct from `shortfall` and `no_finite_break_even`: 34 units capped at 33 report `-5.00` achievable and `+10.00` requested with `15.00` per unit unchanged, and the same 33-unit cap at material cost reports `no_finite_break_even` because no volume helps. `Capacity` declares `per_driver_unit`, so a cap of 5 *visits* is never compared with a break-even in *completions*. **The five-visit day returns 40.00, not 128.00:** the ticket's figure appears nowhere in the repository except its own VERIFY line, so the day is declared in `evals/economics/operating_cases.jsonl` with A-WEEK's documented per-unit economics and A-WEEK's weekly fixed cost over five operating days, and **58.00** is the fee that would reach 128 while every other figure stayed as declared. Fitting it to 128 was run as a reversion: it produces exactly 128.00 and the suite still fails. |
| M6.3 | done | `pytest tests/acceptance/test_m6_3.py` — 33 passed (3 consecutive runs); whole acceptance suite **640 passed** (607 baseline + 33); `generate.py --check` clean; `verify.sh` **CI OK, 65 journeys** on the final tree. Two intermediate gate runs failed on `canvas_projection.spec.ts:86` (the documented flake); measured before blaming it — **1/8 standalone with this change against 4/8 with my nav link removed**, so the change was not the cause, and after killing the duplicate workers I had started it ran **10/10 clean** and the gate went green. **The first M6 ticket that writes, and it writes through `writer.commit_command` only** — a scenario is an ordinary notebook node (`node_type: "simulation"`), so it forks, conflicts and replays like every other object; no migration, no second store (`fresh_migration` still 25/25 over 9 migrations). **Observed inputs and branch overrides are different types in different places:** `ObservedInput` (provenance, revision, notebook-wide) lives in the scenario body's `observed` block and is read from the **root** branch; `BranchOverride` (branch id, `based_on_revision`, rationale) lives in that branch's `overrides` block, and `resolve()` is the only place they meet — it refuses an override offered to the wrong branch rather than ignoring it. A fork's write goes to the fork's row, so the parent's stored body is asserted byte-identical (`data::text` before/after) and its revision unmoved. **Versioned graph:** `DependencyGraph` owns the figures it produced, `recalculate` executes only `descendants(moved)` and stamps just those at v+1, so `+250.00 at v1` and `-5.00 at v2` are distinguishable and the break-even keeps revision 1 — "not recomputed" rather than "recomputed to the same number". **The review signal is the clause a naive build drops:** a claim whose watched figure moved is `awaiting_review` with `linked_figure_changed` and `250.00 → -5.00`, its sentence carried **unchanged** (writing the replacement is a person's act — `debate`'s split, one level up); a figure that became `undefined` is a separate reason. **Layout is not an input:** `PresentationChange` cannot re-price, so a canvas move reports `recomputed == 0` **and** `visited == 9` — the zero is an observation, proven real by watching the same counter object reach 2 on a genuine input change. **Cycles are typed and named** (`ComputationalCycle: a -> b -> a`) by a topological sort, so the shipped diamond (`setup` and `variable_cost` each feeding three formulas, `break_even` with three parents) still evaluates — a two-parent heuristic rejects it. **Stale concurrent edits reuse `expected_revision`:** A reads revision 1, B writes 2, A's write is refused 409 `revision_conflict` with `current_revision` and `recovery_action: refresh_and_reapply`, then a re-read retry succeeds — and correcting an observation bumps its revision, which makes a fork's older override refuse to resolve instead of silently adopting the new figure. Reachable as `/scenario` in the primary nav and as a panel in a notebook; `tests/e2e/scenario_fork.spec.ts` drives declare → fork → `-5.00` → `awaiting_review` → layout no-op through the browser. |
| M6.5 | done | `pytest tests/acceptance/test_m6_5.py` — 36 passed over four consecutive runs; whole acceptance suite **699 passed, 0 failed** (663 baseline + 36); `generate.py --check` clean ("contract ok: 10 examples"); `pnpm --filter web typecheck` clean; `pnpm --filter web test` **92 passed** (84 baseline + 8); `pnpm --filter web build` clean; `experiment_lifecycle.spec.ts` 1 passed; `verify.sh` **CI OK**. **A bounded field test with nine typed fields** (rival predictions, cutoff, comparison, owner, budget, success boundary, stop rules, rollback, declared sources) and **three record kinds that are three types in three lifecycles**, not one `interest` field: `invitation` (drafted/sent/accepted/declined/withdrawn), `payment` (committed/collected/refunded), `outcome` (completed/abandoned). Only `Payment` carries an `amount`. **The paid-commitment gate reads payments and nothing else:** three accepted invitations give `interest_only`, `satisfied: False`, an `invitation_is_not_payment` refusal each, and `interest_contribution: "none"`; adding one committed payment satisfies it and `commitment_proof()["agrees"]` is True with the invitations present and stripped, so the guard is proven both ways. A refund gets its own code — a gate that only asked "is this a payment?" would accept it. **A breached stop rule closes for review, not silently and not by deletion:** `closed_for_review` is terminal, the `Closure` names `cost_ceiling_breached` and the reading that crossed it (`r.3`), and all four dimensions (`cost_ceiling`, `time_limit`, `error_count`, `attempt_ceiling`) have a committed case each. The cost ceiling is read **cumulatively** — 40 + 45 + 50 against a 120.00 bound — so no single reading breaches it and the total does; the reversion that reads it per reading leaves the test `stopped`. **A draft is a state, not a failure:** `state` is a computed property, so `authorized` cannot be written into a record with no owner, and the three cases (no owner, no authorization, neither) each report their own `draft_reasons`. A fourth state is distinct: owned and authorized but without `spend_budget` reports `scope_not_granted`, not "missing". **No external communication, proved structurally and at runtime:** an AST allowlist refuses any import outside pure stdlib (`import socket` fails the test by name), a docstring-stripped scan finds no transport reference, and a tripwire transport is installed and the whole lifecycle run through it. Analysis only — no table, no migration, no `commit_command`; eight mechanisms proven by reversion with the real messages in the test's §Reversions table and the module's digest identical afterwards. |

## M0.1 — development workspace

Artifact: `pnpm-workspace.yaml`, `services/api/pyproject.toml` (pinned FastAPI,
psycopg, pydantic, Python 3.12), `infra/scripts/pg.py` + `pg.sh`,
`docs/quickstart.md`, `.env.example`.
Proved: migrations apply to an empty database and are idempotent; `/healthz`
reports readiness with no model credential; manual/replay mode works with no key;
no secret appears in any client source file.

## M0.2 — frozen contract

Artifact: `packages/contracts/openapi.json`, `generate.py`, `examples/`,
`apps/web/src/api/generated.ts`.
Proved: every contract example validates against its schema (5 schema examples,
4 request bodies); the Python models parse the contract's own `Command` example;
an unknown operation kind, a bad UUID and a stale revision each fail with the
documented code; CI fails on generated-client drift.

## M0.3 — transactional writer

Artifact: `storage/writer.py`, `storage/migrations/001_core.sql`.
Proved with six concurrent submitters on one command id: one receipt, one
sequence, one event. A changed payload for the same key is `idempotency_mismatch`.
A half-valid batch leaves zero version rows. Provenance (`actor_id`,
`actor_kind`, `origin`, `reason`, `command_id`, `committed_seq`) is recorded on
every write, and the outbox row is created in the same transaction.

## M0.4 — identity and isolation

Artifact: `api/auth.py`, `storage/access.py`, `.env.example`.
Proved: a second account with known ids gets `not_found` with no title, source,
event or stream; unknown and foreign ids are byte-identical responses; an expired
session cannot read or subscribe; a mutation without the session-bound token is
refused even with a valid cookie; the development fixture is code-disabled
outside development; the worker credential is a separate secret.

## M0.5 — CI and release harness

Artifact: `infra/ci/verify.sh`, `evals/harness/manifest.json`, `docs/adr/0001-hosted.md`.
Proved: the gate script names every stage; editing a generated file makes
`--check` fail; the candidate corpus contains no evaluator key file; two runs of
the same operations normalize to identical state with UUIDs and timestamps
masked.

## M2.1 — Accounting case file

Artifact: `evals/cases/accounting/{case,source_pack,expected}.json`,
`packages/contracts/fixtures/accounting_blueprint.json`.
Proved: all 14 passages land exactly on their declared character offsets and
line locators; mutating one quote breaks the integrity check; the blueprint
fixture carries the expected type counts and keeps both rival explanations as
hypotheses; replay emits the same operations twice.

## M2.2 — blueprint through two adapters

Artifact: `runs/blueprint` path, `providers/{replay,hosted,registry}.py`.
Proved: replay commits 9 nodes and 5 typed edges in one ordered batch; a second
pass over a terminal run writes nothing; an invalid edge from a provider commits
nothing and pauses the run with `validation_failed`; a hosted run with no
credential fails as `failed/unavailable` with no replay substitution; provider,
call count and charge are recorded on the run.

## M2.3 — source → passage → claim

Artifact: `research/{sources,evidence,passage_search}.py`, `api/routes_sources.py`.
Proved: a citation resolves to the exact quote, line locator, version, rights and
digest; a wrong source version or an unknown passage is rejected at the write
boundary; restricting rights turns existing citations into visible `unavailable`
rather than wrong ones; a tampered passage fails mechanically; a second notebook
cannot read the passage or find it by search.

## M4.1 — versioned sources and passage anchors

Artifact: `storage/migrations/006_source_lifecycle.sql`,
`packages/contracts/source.schema.json`, `research/{sources,evidence}.py`,
`tests/acceptance/test_m4_1.py`.

The handbook named `004_sources.sql`; 004 (`runs_created_seq`) and 005
(`object_placements`) were already applied, so the migration is 006 and no
existing number was touched.

Proved: re-importing identical bytes returns the same revision, leaves one row and
keeps its `captured_at`; changed bytes create revision 2 with its **own** passage
ids (before this, revision 2 inherited revision 1's ids, `ON CONFLICT DO NOTHING`
discarded every anchor, and the new revision was stored with no citable passage at
all). A claim pinned at revision 1 still resolves its exact original quote after
revision 2 supersedes it, with `lifecycle=superseded` and `superseded_by=2`
reported on the source. Revoked rights and deletion produce typed refusals
(`rights_revoked`, `source_deleted`) with no quote and no provenance leak; an
`unavailable` origin still displays the capture for an existing claim but refuses
to admit a **new** citation to it. A second workspace cannot enumerate sources,
search, or open a passage id (and regains exactly that much when `notebook_access`
is granted, and loses it when access is revoked). Export carries the lifecycle, and
an archive written before 006 still imports with supersession re-derived. The JSON
Schema artifact validates a real database document and its lifecycle enum is
compared with the enum PostgreSQL enforces.

## M2.4 — expand and challenge

Artifact: `reasoning` path via replay provider, `notebook/command_bar.tsx`,
`notebook/node_inspector.tsx`.
Proved: a challenge targets the submitted id and revision while another node is
selected; the proposal keeps both mechanisms, cites the portal extract and names
the file-to-packet check; the human's original wording is untouched at revision
1; a worker may never `edit_node` directly.

## M2.5 — fork, cancel, resume

Artifact: `notebooks/branches.py`, `orchestration/runs.py`, `api/routes_runs.py`.
Proved: a fork pins the projection with the same logical ids and the baseline
keeps its own revisions; accept moves 2→3 and undo is refused once a later edit
moved the target (`undo_conflict`, both versions readable); a cancelled run's
stale worker is refused by fence and generation, and its reservation is released
rather than charged; resume creates a linked run with its own budget.

## M3.1 — cursor replay

Artifact: `api/events.py` (replay service + `ClientGraph` reference reducer),
`storage/snapshots.py` (snapshot cut at a sequence + normalization oracle),
`apps/web/src/sync/event_cursor.ts`, `migrations/004_runs_created_seq.sql`.
Proved: a captured window replayed after a snapshot normalizes to a fresh
snapshot even when frames are duplicated, dropped or reordered — duplicates are
no-ops, a gap stops application at the last contiguous sequence, and the refetch
from that cursor converges. A subscriber reading before COMMIT sees the previous
state, and after COMMIT sees the whole commit; paging while a writer publishes
never yields a page that starts past `cursor + 1` or a head below its last event.
Heartbeats and run-progress frames carry no `id` and never consume a sequence;
the real SSE route resumes from `Last-Event-ID` (which wins over `?after`); a
cursor below the retention floor answers `410 cursor_expired` with a
`recovery_action` naming the snapshot, and a cursor exactly at `floor - 1` still
resumes. Snapshots cut before a delete still contain the object, and one cut
before a run excludes the run.

## M3.2 — offline persistence and conflict resolution

Artifact: `apps/web/src/sync/conflict_sheet.tsx` (the sheet + a real line-level
three-way merge), `sync/conflict_resolution.ts` (what each choice sends),
`sync/cache.ts` (the sign-out purge, and the single description of a storage
failure), and the extended `sync/outbox.ts` / `sync/draft_cache.ts`.

Proved, server side (`test_m3_2.py`): a queued edit replayed with its original
`command_id` applies exactly once even when delivered twice; an edit whose
precondition moved is a 409 naming the target and `current_revision`, and leaves
no revision, event, receipt or sequence behind; a refused command id can be
reused once corrected; merging against the freshly read revision is accepted and
both texts remain in history; forking at the sequence the reader held keeps the
parent's accepted revision and writes the phone's text on the new branch with the
same object id; a payload refusal is a different code from a conflict and a 401
is distinct from both; a second account cannot replay a queued command into the
notebook. Signing out revokes the session, so a stale cookie can neither read the
notebook nor replay a queue.

Proved, browser side (`offline_conflict.spec.ts`, `offline_conflict_phone.spec.ts`):
an offline edit on a phone and an online edit from another device both survive
reconnection — if the preconditions still hold it applies, and if they do not the
person gets a sheet, not an error string, with their own words on screen and all
three choices wired to real writes. Deferring keeps the blocked entry on disk;
storage denial and quota exhaustion are reported while typing, with different
advice for each; signing out leaves no `axiom:draft:*` or `axiom:outbox:*` key
but keeps `axiom.device_id` because layout rows are keyed by it.

The phone sheet gained the editor it never had. Before this ticket the sheet was
a reader, so "a phone offline edit" was not merely unproven but impossible.

## M1.2 — manual outline and relationships

Artifact: `apps/web/src/notebook/node_editor.tsx`, the `addNode`/`editNode`/
`connect` writers in `workspace.tsx`, `tests/e2e/manual_outline.spec.ts`,
`services/api/tests/acceptance/test_m1_2_manual_outline.py`.
Proved: a human adds a note (recorded with `actor_kind=owner` and status
`unknown`), renames it so the revision advances, and connects two objects with a
typed relation whose direction is preserved. Nesting a node uses `move_outline`
and never becomes a `contains` edge, so the tree has one source of truth; the
API refuses `connect_nodes(contains)` and names the supported path. Reparenting a
node into its own subtree is refused with "cannot place a node inside its own
subtree" and nothing moves. An edit against a stale revision is `409
revision_conflict`, and a batch with one bad operation writes nothing.

## Host guard — no console windows

Artifact: `infra/scripts/pg.py`, `pg.sh`, `tests/acceptance/test_host_windowless.py`.
Proved: `pg_ctl start` and a bare `postgres.exe` each allocate a console that
Windows 11 renders as a window; `DETACHED_PROCESS` allocates a *new* console and
reproduces it; `CREATE_NO_WINDOW` alone allocates none. The test enumerates
top-level windows by console class before and after a start and asserts nothing
appeared, then asserts the flag constants by parsing the source.
| M6.6 | done | `pytest tests/acceptance/test_m6_6.py` — 25 passed; whole acceptance suite **724 passed, 0 failed** (699 baseline + 25); `generate.py --check` clean ("contract ok: 10 examples"); `pnpm run typecheck` clean; `pnpm run test` **105 passed** (92 baseline + 13); `pnpm run build` clean; `business_revision.spec.ts` **6 passed** (3 desktop + 3 phone) on three consecutive runs; `verify.sh` CI OK. **The M6 capstone chains what M6.1–M6.5 built and adds no sixth capability:** the baseline is `operating_model.build_statement`'s own `Statement`, the alternatives are `reconstruct.Design`'s, the challenge is `automation_proposal`'s two nets, the experiment is `experiments.card`'s commitment, and the recompute is `dependencies.recalculate`. The gate does no arithmetic of its own, so a defect in any module surfaces here as a wrong number rather than as a second implementation that agrees with itself. **Five cases, one of each kind:** viable (78.00 accrual and cash, matching the committed operating case; `alt.current` +51.00 ranks first; 1 launch recommendation), hard constraint (`regulated_sign_off` at `preserved=False` raises at construction, so the removal is unrepresentable — **0** recommendations, `recommended: null`), unverified demand (a precedent refused by M6.4 and three acceptances refused by M6.5 — **0**), changed unit economics (a **dated** `2026-12-05` reading doubles `18 -> 36` reviewer minutes; `rework_labor` `27.00 -> 54.00` at v2, `desk_labor` `0.00` and `revenue` `144.00` still at v1, the baseline digest byte-identical, the observation-period net `9.00 -> -18.00`), and unchanged control (`visited 16`, `recomputed 0`, `moved ()`, versions `1 -> 1`). **Clause 2 reuses M5.5's shape**, not `research/grounding.protection_of`: `propose_revision` + `accept_proposal`/`reject_proposal` through `writer.commit_command`, so an accept moves the head to revision 2 and a decline leaves it at 1 — both driven in the browser and asserted against real `object_versions`. **Field benefit reads `unverified` with `value: null` and reason `no_adjudicated_field_sample`** on all five cases, and the release is **blocked** with that blocker named; `decision.viable` carries the one adjudicated sample so `verified` is reachable and `unverified` is a decision rather than a constant. Eight mechanisms proven by reversion via `tools/m66_reversions.py`, with two tests added *because* the reversion showed they could not fail. Release document: `evals/economics/release_gate.md`. |

## Open work

Corrected at M5.1. The previous text here claimed M1.2, M1.4–M1.7 and M2.6/M2.7 had no
acceptance specs and that source import was still to come. Every one of those statements had
become false, and M1.7 and M2.7 do not exist in the backlog at all (M1 has six tasks, M2 has
six). Left in place, it would have sent a reader to redo finished work — so it is replaced
rather than appended to.

What is genuinely open, as of `f17558b` plus M5.1:

- **M3.5's human half.** The two-device journey is machine-proven (`alpha_recovery.spec.ts`,
  two independent browser contexts agreeing on the accepted graph), but "a participant can
  find the strongest caveat" and timed completion without coaching require a person. Nobody
  has been observed, no timing measured, no quote recorded. `docs/releases/alpha.md` says so
  in its own header and `evals/usability/alpha_script.md` is ready with an empty timing
  sheet in which `BLOCKED` is the only permitted substitute for a number.
- **Field performance is blocked by design.** M5.1's state is `blocked_no_sealed_cases`: all
  21 cases are development by definition, so no field-performance claim exists and the code
  refuses to produce one rather than reporting a number.
- **Real-device behaviour is unproven.** Playwright supplies form factors, not hardware. iOS
  Safari, real Android Chrome, virtual-keyboard layout and a real Wi-Fi-to-LTE handover have
  never been exercised, so the alpha record contains no device-specific defects rather than a
  claim that there are none.
- **The hosted half of the M2.6 gate is blocked** without `AXIOM_HOSTED_API_KEY` and proves
  nothing about live model behaviour until it runs. Replay results are kept separate.
- **No live search provider exists** for discovery. Nothing demonstrates how a real search
  API ranks, rate-limits or returns results, and no byte has been fetched over the network.
- **The SSRF defence is not address-pinned.** `check_destination` validates the address, but
  `fetch.fetch_url` resolves the name again at connect time, so DNS rebinding could pass the
  check. The fix belongs in `fetch.py` as an address/Host override; the limit is stated in
  `discover.py`'s header rather than left to be discovered.
- **Mirror detection is narrow.** `story_fingerprint` matches only prose identical after
  whitespace/case folding, so a syndicated story with an edited lede is missed. Declared
  `mirror_of` is the escape hatch; a similarity threshold was rejected because a confident
  false negative is worse than an honest miss.
- **`evals/performance/*.json` churn.** They are tracked baselines rewritten by the profile
  specs on every browser run, so any gate-touching commit carries ~29 lines of timing noise.
  A decision on whether to keep tracking them is outstanding.
