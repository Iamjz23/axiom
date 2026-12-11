# Reproducers — F01–F11 and the M0.3 cases (drift D-20)

This catalogue answers one question for every review finding: **what is the
smallest input that shows the defect, where do I enter it, what did I expect, what
did I see, and which test now pins it?** It is the M0.3 deliverable ("convert review
findings into regression cases") turned into an index so a new worker does not have
to reconstruct it from the drift reports.

The findings are the handbook's ch.1 list (AXIOM-v4-Implementation-Handbook.md,
"Findings in order of consequence"). "Expected" is the handbook's requirement;
"before the fix" is what the finding observed. Every entry names a test that runs in
the gate, so the reproducer is a command, not a story.

Runners: `PY` = `api/.venv/Scripts/python.exe -m pytest api/tests/<file> -q`;
`WEB` = `node web/node_modules/vitest/vitest.mjs run web/tests/unit/<file>`;
`E2E` = `pnpm exec playwright test tests/e2e/<file>`; `NODE` = `node --test <file>`.

## F01 · a stale comparison froze successfully

| | |
|---|---|
| Minimal fixture | one blueprint, one baseline branch, two browser tabs; tab A saves the baseline (rev 1) while tab B still holds rev 0 and its rendered comparison |
| Entry point | Compare panel → Freeze (tab B); server route `POST /api/blueprints/{id}/runs` |
| Precondition | tab B's comparison was computed before tab A's save; the screen's input fingerprint is not the stored one |
| Expected | the freeze is refused (409) or recomputed and reconfirmed; the recorded run carries the revisions and snapshots it compared, and a re-read after a later save still shows those inputs |
| Before the fix | the stale comparison froze; the server wrote caller-supplied output and version, so a replay could not be tied to what was on screen |
| Test ids | `tests/e2e/freeze-conflict.spec.ts :: a baseline saved in another tab forces a recompute before the freeze`; `test_decision_runs.py :: test_a_stale_revision_cannot_be_frozen`, `::test_a_preview_before_a_save_cannot_be_frozen_after_it`, `::test_a_freeze_rejects_a_fingerprint_the_screen_did_not_show`, `::test_a_frozen_run_keeps_the_inputs_a_later_save_overwrites`; `compareFingerprint.test.ts :: changes when a compared input changes` |
| Mutants | `R1-5-fingerprint-required`, `M1.3-retry-after-save` |

## F02 · an explicitly unknown per-unit cost read as no charge

| | |
|---|---|
| Minimal fixture | seed graph, economics card with `variableCentsPerUnit: null` and no basis; six orders. The release fixtures add a saved schema-13 project (`fixtures/release/schema13-ambiguous`) and three new-format variants (`fixtures/release/fee-variants/graphs.json`) |
| Entry point | inspector → economics card → per-unit cost; `web/src/domain/variableCost.ts` → projection → document |
| Precondition | the record states neither an amount nor a basis (a pre-M1.1 save), or it states unknown / excluded / known zero |
| Expected | four distinct readings: `legacy_unspecified` and `unknown` withhold contribution and break-even, `excluded` is no charge, a known zero is a real zero; the intent survives save, reload, fork, compare and export |
| Before the fix | the projection collapsed an absent charge into "no charge" and reported `profitCents="7200"` for six orders |
| Test ids | `variableCost.test.ts :: reads a legacy null as never stated, not as excluded or unknown`, `::keeps zero as a known amount`, `::withholds contribution and break-even when the cost is unknown`, `::round-trips the basis through the graph payload`; `tests/e2e/variable-cost.spec.ts :: a per-unit cost keeps its intent through save, reload and the export`; `test_release_fixtures.py :: test_a_new_format_fee_round_trips_through_the_api`, `::test_a_migration_cannot_resolve_the_legacy_fee` |
| Mutants | `M1.1-unknown-cost`, `M3.2-null-rate` |

## F03 · an id-only pool and an unknown interval collapsed in the sweep

| | |
|---|---|
| Minimal fixture | one capacity card identified only by `resourceId`, six orders of 12 minutes each; available minutes swept 11 → 12 |
| Entry point | Sensitivity panel → sweep one input (`web/src/domain/sweep.ts`) |
| Precondition | the pool has no name mapping beyond its id; the range crosses the point where the sixth order stops fitting |
| Expected | 11 minutes serves 0, 12 minutes serves 1; unknown points are reported as unknown (a gap, not a tie); ties are ties; every omitted value is counted |
| Before the fix | the sweep reported 6 served at both 11 and 12 minutes, and an all-unknown interval was summarized as "unchanged" |
| Test ids | `sweep.test.ts :: writes an id-only pool: 11 minutes serves none, 12 serves one`, `::accepts a pool the engine names by its node id`, `::reports a tie band as ties, not as missing values`, `::does not turn a gap of unknowns into a crossing of its own`, `::counts the values a cap left out` |
| Mutants | `W2c-sweep-minutes-floor`, `W2c-sweep-eligibility` |

## F04 · Ready and released minutes from an absent named pool and gate

| | |
|---|---|
| Minimal fixture | an attractive candidate whose required pool is "specialist" (absent on the board) and whose mandatory gate "approval" is absent; one valid positive control reading 72 against 36 minutes |
| Entry point | Opportunity panel → Evaluate (`web/src/domain/evaluateCandidate.ts`) |
| Precondition | the candidate names a pool and a condition the board does not carry |
| Expected | Ready is refused and the exact missing identifier is named; minutes are unknown, never another pool's; a valid candidate reads 72 against 36; a failed gate parks; an incomplete load keeps its floor apart from exact minutes |
| Before the fix | the candidate reported Ready with 36 minutes released, substituting another pool |
| Test ids | `evaluateCandidate.test.ts :: reads a named pool on both sides and never substitutes another`, `::refuses Ready when a mandatory condition is absent rather than failed`, `::a missing specialist pool gives unknown minutes, never the operator's 36`, `::a valid operator pool and a passing gate read 72 against 36 minutes`, `::loses at 42, ties at 45 and wins at 48 reviewer minutes` |
| Mutants | `M1.1-named-pool-integrity`, `M1.1-absent-gate`, `W2c-named-pool-unknown-minutes` |

## F05 · an outward artifact built from the previous render's permissions

| | |
|---|---|
| Minimal fixture | one private source behind a three-link dependency chain; a print or download started after the permission read |
| Entry point | Print / Export (`web/src/screens/Blueprint.tsx`, `web/src/api/envelope.ts`) → `api/axiom/envelope.py` |
| Precondition | a permission read is slow, fails, expires, or the sharing state changed after the page rendered |
| Expected | one fresh envelope per destination; a stale, expired or failed read closes the channel and says so; a claim three links below a withdrawn source never prints |
| Before the fix | the download read the earlier render's blocker list and native print started asynchronous refreshes; only direct links were checked |
| Test ids | `tests/e2e/print-authorization.spec.ts :: a permission read failure closes print and download instead of reusing a page`, `::a prepared print is refused at the printer when expired or from an older generation`, `::a claim three links below a withdrawn source never prints or previews`, `::the workspace never prints itself, and a private source withholds the numbers`; `api/tests/test_envelope.py` (W2b cases) |
| Mutants | `W2b-print-expiry`, `W2b-print-generation-current`, `W2b-claim-chain-blocks` |

## F06 · pasted company notes created shareable; a failed source write looked saved

| | |
|---|---|
| Minimal fixture | one pasted note ("project notes") with no scope choice; one forced source-write failure; a CSV whose column scopes are only partly reviewed |
| Entry point | Library → New project → paste source; `web/src/state/blueprint.ts :: createProject`; `api/axiom/imports/mapping.py` |
| Precondition | the author makes no explicit shareable choice, or the write fails, or only some columns were classified |
| Expected | company material defaults private and the choice is explicit; a failed write keeps an editable draft and a visible unsaved state; a file is shareable only when every named column was cleared |
| Before the fix | pasted notes were created shareable and a failed source write left a project that looked saved; a partial column map cleared the raw source |
| Test ids | `pasteScope.test.ts :: stores company material as private unless the author chooses otherwise`, `::keeps the project and the text when the source write fails, then retries`; `tests/e2e/paste-scope.spec.ts :: a pasted company note starts private through the library`; `test_routes.py :: test_an_import_ships_only_when_every_named_column_is_cleared` |
| Mutant | `R51-role-column` (adjacent: an empty actor stays empty) |

## F07 · a fractional unit truncated and a quarantined row still emitted an event

| | |
|---|---|
| Minimal fixture | three rows: quantity 1.9 (fractional), a row whose price is `abc`, and one clean control |
| Entry point | Import panel → preview → commit; `api/axiom/imports/mapping.py :: preview`, `imports/events.py` |
| Precondition | the declared unit is whole and a value cannot be parsed |
| Expected | 1.9 is quarantined, never truncated; the bad-amount row is quarantined but its event, where admissible, is `trace_only` and excluded from money; preview facts, committed facts and the trace agree |
| Before the fix | 1.9 became 1; event extraction emitted events for both keyed rows without conveying the distinction |
| Test ids | `test_import_dispositions.py :: test_a_fractional_quantity_is_quarantined_not_truncated`, `::test_a_quarantined_row_still_has_a_trace_only_event`, `::test_preview_facts_and_the_committed_trace_agree`, `::test_the_dispositions_add_up_to_the_records_read` |
| Mutant | `R5-5-negative-price` (adjacent) |

## F08 · the scorer read a key the product never sends

| | |
|---|---|
| Minimal fixture | a fixture-adapter response whose packet uses `unitOfWork`; a response with one wrong condition and one missing condition |
| Entry point | `POST /api/actions/{name}` (fixture mode) → `api/axiom/evaluation.py` |
| Precondition | the packet uses the product's camelCase fields; a citation is invalid; the answer is a fallback |
| Expected | attempted and delivered references are separate denominators; each action is judged by its own rubric; fallback and model origin are separate; a wrong or missing condition is named; a citation the packet did not send does not survive |
| Before the fix | the scorer keyed `unit_of_work`, filtered citations before scoring, and rewarded deconstruction shape for every action |
| Test ids | `test_evaluation_repair.py :: test_the_real_camel_case_condition_is_measured`, `::test_attempted_and_delivered_references_are_separate_denominators`, `::test_each_action_is_judged_by_its_own_criteria`; `test_evaluation_measures.py` (R53 cases) |
| Mutants | `R53-measures-in-response`, `R53-unsupported-claims`, `M1.5-parse-stage` |

## F09 · closing the protocol panel discarded the scored session

| | |
|---|---|
| Minimal fixture | one scored protocol session with outcome "declined", reopened after a reload; a second save that names the version it read |
| Entry point | Protocol panel → close and reopen; `api/axiom/protocol.py`, schema 23 table `protocol_sessions` |
| Precondition | answers, assistance and the observer were entered, a score was recorded, and the panel was closed |
| Expected | the session id, original answers, assistance, observer, timestamps and evidence links are restored (the observer, evidence links, start time, active time, reviewer role and evidence visibility are typed columns and link tables since schema 36, migration `036_protocol_practice.sql`; rows written before it keep them under the reserved answers key `__practice` and are read from there); a stale save is a 409 naming the version; a scored record is bound to the digest of the answers it scored and is cleared by an edit; the draft autosaves with a visible state and can be cancelled; finalizing appends a read-only dated assessment; an amendment names the superseded one, which stays visible; another project shares nothing; a lost response leaves one record |
| Before the fix | the scored session, the decision and the commercial outcome were lost on close/reopen (component-local state) |
| Test ids | `test_protocol.py :: test_a_protocol_session_round_trips_and_updates_in_place`, `::test_a_save_must_name_the_version_it_read`, `::test_the_record_is_bound_to_the_answers_it_scored`; `tests/e2e/protocol-persist.spec.ts :: a protocol session is saved and restored after a close and a reload`; 2026-12-10 web surface: `web/tests/unit/protocolPractice.test.ts` (14), `web/tests/unit/protocolPanel.test.tsx` (16), `tests/e2e/protocol-durable.spec.ts :: a draft autosaves, survives a close and a reload, and can be cancelled`, `:: score, finalize, reopen read-only, isolate by project, then amend`, `:: a lost response to finalize leaves exactly one durable record after the retry`, `:: a failed draft save says so, retries, and never writes twice`, `:: a first save whose response was lost is adopted, not duplicated or refused`, `:: an independent assessor's decision is recorded apart from the self-report and survives a reload`, `:: every protocol control has an accessible name and the panel is keyboard reachable`, `:: forced colours keep the protocol panel's boundaries and the independent review box visible` |
| Mutants | `F09-update`, `F09-restore`, and the three W8c2 web-surface mutants `W8c2-amend-drops-supersedes`, `W8c2-request-key-per-attempt`, `W8c2-restore-drops-practice` (`infra/ci/mutants.mjs`, caught by `protocolPanel.test.tsx`) |

## F10 and F11 (M0.2/M0.3 companions)

| ID | Minimal fixture | Expected | Before the fix | Test ids |
|---|---|---|---|---|
| F10 · a split upgraded a schema-1 board in place | one schema-1 baseline branch; add a split and save | the save is refused with `graph_upgrade_requires_fork` (409); a fork may upgrade; a 2 → 1 downgrade is refused | the baseline was upgraded in place, so the old projection was rewritten silently | `test_release_dimensions.py :: test_a_split_cannot_upgrade_the_baseline_in_place`, `::test_the_same_upgrade_is_allowed_on_a_fork`; `tests/e2e/split.spec.ts :: adding a split to the baseline is refused with the fork instruction` |
| F11 · the mutation harness credited a failure it did not cause | a Git-free copy of the tree; a different test failing; an unknown mutation id | a clean run of the exact target first; setup errors, a different failing test, a timeout and an unknown id are never "caught"; the receipt names the intended and the observed test | 14 of 15 receipt tests failed in the copy while the mutation was credited, and a no-op control exercised one suite | `infra/ci/mutants.test.mjs`: `a git-free copy is a setup error, never a caught mutation`, `a different failing test is not a caught mutation`, `every real case names the assertion it must break`, `the CLI writes the extended entry, not a bare status`; `infra/ci/receipt.test.mjs` |

## The W7c release fixtures (D-74) as named reproducers

| Fixture | What it reproduces | Entry point | Test ids |
|---|---|---|---|
| `fixtures/release/schema13-ambiguous` | a saved schema-13 project with an ambiguous legacy null fee and a restricted evidence chain; the upgrade must resolve neither | `Database.initialize` → `store.get_branch` / `envelope.read_envelope` | `test_release_fixtures.py :: test_every_ordered_migration_runs_once_and_leaves_the_project_byte_identical`, `::test_the_restricted_chain_still_withholds_money_after_the_upgrade`; `releaseFixtures.test.ts :: keeps a null fee with no basis as an ambiguous legacy record` |
| `fixtures/release/fee-variants` | unknown, excluded and known-zero fees round-trip | `store.save_branch` / `resolveVariableCost` | `test_release_fixtures.py :: test_a_new_format_fee_round_trips_through_the_api` (3 cases); `releaseFixtures.test.ts :: round-trips each declared intent with the reading the fixture versions` |
| `fixtures/release/ap-series` | an AP case series with both lanes, a tie, one missing approval, a buyer objection and a losing candidate | `projectRouted` / `simulateRouted` (routed-week/1) | `releaseApSeries.test.ts` (6 cases) |
| `fixtures/release/career-role` | a real dated public posting with licence and geography, plus a synthetic CI fallback | fixture read in the Python suite | `test_release_fixtures.py :: test_the_career_role_fixture_records_a_real_source_licence_and_geography` |
| `fixtures/release/duplicate-title` | two cards with one title and distinct ids, so a title lookup is ambiguous | `hydrateDraft`, `permissionsFor`, the API | `releaseFixtures.test.ts :: continues the card a step names by id`, `::names the open title-keyed paths instead of pretending they are safe` |
| `fixtures/release/import-interruption` | an import killed inside its transaction, and a migration chain killed between steps | `batches.commit_import`, `db.apply_migration` | `test_interruption_recovery.py` (3 cases) |

## How to add a reproducer

1. Shrink the input until one assertion can fail for the named reason.
2. State the expected fact in the test's docstring before the code runs.
3. Enter through the product's own path (route, panel, store function), not a
   private helper, unless the finding is in the helper.
4. Name the test after the behaviour, then add the case to this table and, where a
   guard exists, a mutant that reverts the fix.
