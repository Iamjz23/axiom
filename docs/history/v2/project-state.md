# AXIOM — project state

Project folder: `C:\Users\jerem\Projects\axiom`

## 1. Repository

- HEAD: `f931276 feat: M6.6 the end-to-end decision gate, which refuses to sign`
- Commits: **89**
- First commit: 2026-12-02 · latest: 2026-12-05
- Uncommitted (excluding build noise): **2** → docs/PROJECT_STATE.md, tools/project_report.py

## 2. Progress against the 60-task handbook

**41/60 tasks closed — 664/1132 planned hours.**

| milestone | state | tasks | hours |
| --- | --- | --- | --- |
| M0 workspace | **CLOSED** | 5/5 | 84/84 |
| M1 notebook | **CLOSED** | 6/6 | 92/92 |
| M2 evidence | **CLOSED** | 6/6 | 96/96 |
| M3 durability | **CLOSED** | 5/5 | 92/92 |
| M4 grounding/retrieval | **CLOSED** | 7/7 | 110/110 |
| M5 reasoning protocol | **CLOSED** | 6/6 | 96/96 |
| M6 business engineering | **CLOSED** | 6/6 | 94/94 |
| M7 teaching | **not started** | 0/6 | 0/98 |
| M8 hardening | **not started** | 0/6 | 0/112 |
| M9 optional | **not started** | 0/7 | 0/258 |

Remaining: **468 planned hours** across 19 tasks.

## 3. What is implemented (services/api/axiom)

### `api` — HTTP routes and app wiring

- **app.py** (120 lines) — functions `create_app`, `apply_migrations`
- **auth.py** (92 lines) — classes `AppContext`; functions `get_context`, `current_principal`, `require_csrf`, `require_owner_of_worker`, `dev_sign_in`, `issue_session_for`, `reject_unauthenticated`
- **events.py** (447 lines) — classes `ReplayPage`, `ClientGraph`; functions `event_json`, `retained_from_seq`, `require_resumable`, `read_page`, `prune_events`, `progress_snapshot`, `durable_frame`, `progress_frame`
- **routes_branches.py** (125 lines) — functions `get_branches`, `post_branch`, `compare`, `history`, `proposals`
- **routes_debate.py** (392 lines) — functions `resolve_debate`, `accept_revision`, `decline_revision`
- **routes_decisions.py** (202 lines) — functions `list_decisions`, `read_decision`, `decide`
- **routes_experiments.py** (86 lines) — functions `list_experiments`, `read_experiment`, `read_lifecycle`
- **routes_export.py** (68 lines) — functions `export_notebook_route`, `import_notebook_route`
- **routes_frontier.py** (263 lines) — functions `read_frontier`, `propose_question`, `run_pass`, `cancel_question`, `settle_question`, `record_evidence`
- **routes_notebooks.py** (220 lines) — functions `dev_session`, `me`, `provider_status`, `list_notebooks`, `create_notebook`, `get_snapshot`, `get_events`, `post_command`
- **routes_runs.py** (115 lines) — functions `create_run`, `cancel`, `resume`
- **routes_scenarios.py** (348 lines) — functions `list_scenarios`, `create_scenario`, `fork_scenario`, `override_input`, `correct_observation`, `compare_scenarios`, `content_hash`, `read_scenario`
- **routes_sessions.py** (50 lines) — functions `sign_out`, `capabilities`
- **routes_sources.py** (356 lines) — functions `list_sources`, `search`, `retrieval`, `get_passage`, `node_evidence`, `attach_claim_evidence`, `protect_note`, `get_discovery`

### `debate` — M5.4/M5.5 stakeholder challenges and bounded debate

- **challenge.py** (1205 lines) — classes `ChallengeRefused`, `EvidenceRef`, `Testimony`, `TestimonySet`, `Brief`, `ObjectionDraft`; functions `normalise`, `digest_of`, `rank`, `weakest`, `is_evidence`, `assertion_refusal`, `testimony_from_evidence_view`, `convene`
- **personas.py** (547 lines) — classes `Stake`, `Party`, `ClaimRef`, `Intake`, `Persona`, `Exclusion`; functions `digest_of`, `derive`, `from_payload`
- **resolve.py** (1670 lines) — classes `Bound`, `Target`, `Check`, `ProposedRevision`, `BasisRef`, `MetricRedefinition`; functions `normalise`, `digest_of`, `rank`, `facts_from_view`, `continuation`, `resolve`, `derive_debate_id`, `run`

### `domain` — commands, errors, the epistemic order

- **commands.py** (218 lines) — classes `Strict`, `Citation`, `NodePatch`, `CreateNode`, `EditNode`, `ConnectNodes`; functions `parse_operation`, `parse_envelope`, `canonical_payload_hash`, `operation_kinds`
- **errors.py** (117 lines) — classes `AxiomError`; functions `invalid_request`, `unauthenticated`, `forbidden`, `not_found`, `revision_conflict`, `idempotency_mismatch`, `undo_conflict`, `history_unavailable`

### `export` — M3.4 lossless notebook archive and restore

- **notebook_export.py** (396 lines) — functions `jsonable`, `canonical_json`, `content_hash`, `export_notebook`, `archive_bytes`, `archive_filename`
- **notebook_import.py** (566 lines) — functions `validate_archive`, `import_archive`

### `notebooks` — notebook and branch operations

- **branches.py** (96 lines) — functions `fork_branch`, `list_branches`, `compare_branches`

### `orchestration` — M5.2/M5.3 frontier, budget, runs, worker

- **budget.py** (616 lines) — classes `Mode`, `Declaration`, `QuestionView`, `Component`, `Ranked`, `FrontierBudget`; functions `score`, `rank`, `explain`, `decide`
- **frontier_runner.py** (1024 lines) — classes `Trace`; functions `essential_inputs`, `essential_fingerprint`, `differs`, `register`, `observe_evidence`, `reopen`, `to_inbox`, `inbox`
- **leases.py** (249 lines) — classes `ClaimedRun`, `FencingError`; functions `claim_run`, `assert_lease`, `assert_writable`, `renew_lease`, `release_lease`
- **ledger.py** (475 lines) — classes `Reservation`, `Exposure`; functions `allowance_for`, `exposure`, `reserve`, `ledger_state`, `settle`, `reconcile_uncertain`, `account_charge`, `read_checkpoint`
- **runs.py** (290 lines) — classes `RunLimits`; functions `admit_run`, `run_json`, `cancel_run`, `resume_run`, `settle`, `new_secret`, `require_provider`
- **worker.py** (316 lines) — classes `WorkerOutcome`; functions `run_worker_loop`, `execute_once`

### `providers` — replay and hosted model adapters

- **base.py** (95 lines) — classes `ProviderContext`, `ProviderDraft`, `Provider`, `RateCard`
- **hosted.py** (113 lines) — classes `HostedProvider`
- **registry.py** (27 lines) — functions `provider_for`
- **replay.py** (199 lines) — classes `ReplayProvider`; functions `fixture_node_id`, `fixture_edge_id`, `fixture_proposal_id`
- **search.py** (356 lines) — classes `SearchResult`, `Capture`, `SearchProvider`, `ReplaySearchProvider`; functions `configured_route`, `provider_for`

### `reasoning` — M4.5 transfer, M5.6 ablation, M6.4-M6.6 business reasoning

- **decision_gate.py** (1480 lines) — classes `InputSpec`, `Observation`, `FieldBenefit`, `ProposedDecision`, `Reopening`, `Case`; functions `field_benefit`, `graph_values`, `graph_nodes`, `build_graph`, `digest`, `reopen`, `capacity_gate`, `recommend`
- **experiments.py** (1629 lines) — classes `Prediction`, `Cutoff`, `Comparison`, `Owner`, `Authorization`, `Budget`; functions `rank_status`, `weakest`, `save`, `assign_owner`, `authorize`, `start`, `stop`, `close_for_review`
- **frontier.py** (1269 lines) — classes `FrontierRefused`, `FrontierState`, `Similarity`, `Target`, `DecisionOption`, `Decision`; functions `normalise`, `content_tokens`, `stem`, `stemmed_tokens`, `concepts_in`, `shingles`, `containment`, `jaccard`
- **operators.py** (476 lines) — classes `OperatorId`, `EvidenceKind`, `OutputShape`, `Activation`, `EvaluationFixture`, `Operator`; functions `rank`, `explain`, `get`, `registered_ids`, `registry_json`, `activation_report`, `applicable`
- **reconstruct.py** (1506 lines) — classes `ControlRight`, `QualityFloor`, `CostTransfer`, `DemandRecord`, `RequiredDemand`, `Economics`; functions `rank_status`, `weakest`, `money_sum`, `labour_charge`, `total_charge`, `eligible`, `rank`, `automation_proposal`
- **transfer.py** (646 lines) — classes `Evidence`, `Target`, `TransferAssessment`; functions `rank`, `weakest`, `evidence_status`, `claim_status`, `is_target_evidence`, `control_rights_requirement`, `assess`, `credit`

### `research` — M4.1-M4.3 sources, import, grounding, protection

- **citation_index.py** (73 lines) — functions `passage_index`, `resolve_citations`
- **discover.py** (1090 lines) — classes `RetrievalRefused`, `DestinationRefused`, `EgressLedger`, `Retrieved`, `Transport`, `RecordingTransport`; functions `check_destination`, `plan_questions`, `render_coverage_log`, `run_discovery`, `latest_coverage_log`
- **evidence.py** (445 lines) — functions `validate_citations`, `link_evidence`, `claim_evidence_view`, `explain_absence`
- **fetch.py** (61 lines) — functions `fetch_url`
- **grounding.py** (626 lines) — functions `lineage_report`, `epistemic_report`, `scope_report`, `proposed_edits`, `protection_of`, `protect_local_note`, `require_local_check`, `dumps`
- **importer.py** (1353 lines) — classes `ImportRefusal`, `ImportedDocument`, `ImportResult`; functions `default_max_bytes`, `is_http_url`, `reachability_for`, `origin_report`, `record_origin_unreachable`, `detect_format`, `decode_text`, `extract_html`
- **passage_search.py** (103 lines) — classes `SearchHit`; functions `search_passages`, `passage_for_citation`
- **seed_packet.py** (297 lines) — functions `seed_notebook_id`, `attach_accounting_packet`, `seeding_packet_count`, `attach_grounding_packet`, `packet_source_count`, `seed_accounting_packet`, `accounting_branch`
- **sources.py** (526 lines) — classes `IngestedSource`; functions `stable_id`, `passage_uuid`, `passage_id_for`, `source_uuid`, `digest_of`, `story_fingerprint`, `origin_key`, `normalize_search_text`

### `retrieval` — M4.4 scoped search, M4.5 library import

- **import_library.py** (954 lines) — classes `Family`; functions `canonical_json`, `digest_of_bytes`, `digest_of_text`, `document_digest`, `ref_for`, `record_uuid`, `validate_seed`, `build_corpus`
- **search.py** (1037 lines) — functions `retrieve`

### `runs` — run records

- **control.py** (375 lines) — functions `allowance_for`, `dispatch`, `cancel`, `resume`, `deliver`, `settle_run`, `reconcile`
- **scale.py** (205 lines) — functions `seed_notebook_id`, `build_plan`, `seed_scale_notebook`

### `simulation` — M6.1-M6.3 formulas, operating model, scenarios

- **dependencies.py** (1018 lines) — classes `DependencyRefused`, `ComputationalCycle`, `UnknownNode`, `UnregisteredFormula`, `UnboundInput`, `UnknownChange`; functions `build`, `recalculate`
- **formulas.py** (1498 lines) — classes `FormulaRefused`, `TypedInputRefused`, `UnknownFormula`, `CurrencyMismatch`, `FormulaResultRefused`, `ResultStatus`; functions `decimal_of`, `quantize`, `decimal_string`, `run`, `supported`, `registry`, `decode_input`, `decode_provenance`
- **operating_model.py** (1580 lines) — classes `OperatingModelRefused`, `UnattributedCost`, `MixedPeriod`, `Conclusion`, `AccountingBasis`, `ActorRole`; functions `build_charges`, `invoices_for`, `build_statement`, `both_statements`, `batch_report`, `capacity_allows`, `decode_actor`, `decode_period`
- **scenarios.py** (1211 lines) — classes `ScenarioRefused`, `UnknownBranch`, `UnknownObservation`, `UnknownScenario`, `NotABatch`, `NotAScenarioNode`; functions `unit_of`, `kind_of`, `resolve`, `diff`, `load_batch`, `initial_body`, `decode_body`, `decode_value`

### `storage` — schema, writer, projections, snapshots, migrations

- **access.py** (144 lines) — classes `Principal`; functions `ensure_user`, `create_session`, `resolve_session`, `verify_csrf`, `notebook_role`, `notebook_summary`, `require_notebook`, `browser_device_id`
- **db.py** (167 lines) — classes `Database`; functions `migration_files`, `migration_checksum`, `run_migrations`, `create_database`, `ensure_database`, `drop_database`, `as_uuid`
- **projection.py** (184 lines) — functions `node_row`, `edge_row`, `proposal_row`, `layout_row`, `live_objects`, `branch_state`, `run_row`
- **snapshots.py** (189 lines) — functions `head_seq`, `build_snapshot`, `layout_key`, `normalize_snapshot`
- **writer.py** (866 lines) — classes `WriteContext`, `BranchState`; functions `apply_operation`, `commit_command`, `create_notebook`

Python in `axiom/`: **32467 lines** across 79 files.

## 4. HTTP API (FastAPI, :8000)

- `routes_branches.py` — 5 endpoints: GET /branches, POST /branches, GET /compare, GET /history, GET /proposals
- `routes_debate.py` — 2 endpoints: POST /{debate_id}/accept, POST /{debate_id}/decline
- `routes_decisions.py` — 3 endpoints: GET /decisions, GET /decisions/{case_id}, POST /notebooks/{notebook_id}/decisions/{case_id}
- `routes_experiments.py` — 2 endpoints: GET /{case_id}, GET /{case_id}/lifecycle
- `routes_export.py` — 2 endpoints: GET /{notebook_id}/export, POST /import
- `routes_frontier.py` — 5 endpoints: POST /questions, POST /run, POST /{frontier_id}/cancel, POST /{frontier_id}/settle, POST /evidence
- `routes_notebooks.py` — 9 endpoints: POST /dev/session, GET /me, GET /provider-status, GET /notebooks, POST /notebooks, GET /notebooks/{notebook_id}/snapshot, GET /notebooks/{notebook_id}/events, GET /notebooks/{notebook_id}/stream … +1
- `routes_runs.py` — 2 endpoints: POST /{run_id}/cancel, POST /{run_id}/resume
- `routes_scenarios.py` — 5 endpoints: POST /{node_id}/fork, POST /{node_id}/override, POST /{node_id}/observe, GET /compare, GET /{node_id}
- `routes_sessions.py` — 2 endpoints: POST /session/sign-out, GET /capabilities
- `routes_sources.py` — 10 endpoints: GET /sources, GET /search, GET /retrieval, GET /passages/{passage_id}, GET /nodes/{node_id}/evidence, POST /nodes/{node_id}/evidence, POST /nodes/{node_id}/protection, GET /discovery … +2

**47 endpoints.** Health: `GET /healthz` (schema id in the payload).

## 5. Screens (React PWA, apps/web)

- `routes/app.tsx`
- `routes/debate.tsx`
- `routes/decisions.tsx`
- `routes/experiments.tsx`
- `routes/export.tsx`
- `routes/frontier.tsx`
- `routes/home.tsx`
- `routes/library.tsx`
- `routes/scenario.tsx`
- `routes/settings.tsx`

Panels inside a notebook: `command_bar.tsx`, `DebatePanel.tsx`, `DecisionGate.tsx`, `DiscoveryInbox.tsx`, `ExperimentCard.tsx`, `history.tsx`, `node_editor.tsx`, `node_inspector.tsx`, `outline.tsx`, `ScenarioComparison.tsx`, `workspace.tsx`

## 6. Contracts and schema

Contracts: **10** — `alternative.schema.json`, `calculation.schema.json`, `evidence-link.schema.json`, `experiment.schema.json`, `frontier-item.schema.json`, `objection.schema.json`, `operating-model.schema.json`, `retrieval-result.schema.json`, `revision-proposal.schema.json`, `source.schema.json`

Migrations: **9** — `001_core.sql`, `002_runs.sql`, `003_sources.sql`, `004_runs_created_seq.sql`, `005_object_placements.sql`, `006_source_lifecycle.sql`, `007_evidence_grounding.sql`, `008_retrieval_scope.sql`, `009_frontier_execution.sql`

Guard: `python packages/contracts/generate.py --check` compares every schema enum against the module tuples by AST.

## 7. Tests

Python acceptance: **693 test functions** in 38 files.

| milestone | test functions |
| --- | --- |
| M0 | 31 |
| M1 | 10 |
| M2 | 34 |
| M3 | 55 |
| M4 | 157 |
| M5 | 208 |
| M6 | 192 |
| OTHER | 6 |

Browser journeys: **25 specs / 60 test declarations** (`tests/e2e/`). The gate runs 72 because the `phone` project re-runs every spec its `testMatch` covers, so declarations and executions differ by design.
Web unit: **11 files** (`apps/web/tests/unit/`).

Counts above are STATIC (functions in the source). pytest reports more passed than there are functions because `parametrize` expands one function into several tests. Run `pytest --collect-only` for the executed count; it was 724 at the last full run against 693 functions. Both numbers are right; they measure different things.

## 8. Evaluation and fixtures

- `evals/cases/` — 12 files
- `evals/economics/` — 6 files
- `evals/harness/` — 1 files
- `evals/library/` — 3 files
- `evals/performance/` — 5 files
- `evals/reasoning/` — 11 files
- `evals/release/` — 0 files
- `evals/retrieval/` — 4 files
- `evals/smoke/` — 1 files
- `evals/usability/` — 1 files

## 9. How to verify it

```bash
bash infra/ci/verify.sh                       # the authority: contract, types,
                                              # python suite, web, 72 journeys
env -u PYTHONPATH uv run --project services/api python -m pytest \
  services/api/tests/acceptance               # 724 tests, real PostgreSQL
pnpm run typecheck && pnpm run test && pnpm run build
python packages/contracts/generate.py --check
```

The gate owns its preconditions: it starts a worker if none is running, REFUSES if more than one is (two workers race for the same run), and REFUSES if another pytest is running against the same database.

## 10. Not done, and what blocks it

- **M7 (98h)** teaching, comprehension, voice, document images — not started.
- **M8 (112h)** privacy/tenant isolation, load, deployment, launch — not started.
- **M9 (258h)** optional post-beta work — not started, and deliberately last.
- **Release gate is BLOCKED by design**: `evals/economics/release_gate.md` is signed as a refusal. 2 launch recommendations; 0 for the constrained cases; field benefit `unverified` for want of a sample adjudicated by an independent party — not fixable by editing this repository.
- **No hosted model has ever run here**: `provider_status()` is `mode=replay`, `hosted=False`, no credential. Every reasoning claim rests on the deterministic replay provider.
- **Human-gated tickets** (when M7/M8 are reached): M7.5 needs recruited learners, M8.5 needs unseen field cases and a supervising site, M8.6 needs a named cohort. These cannot be compressed by more compute.
- **`hermes verify` is unusable on this repo**: its manifest runs pytest without unsetting `PYTHONPATH`, so pytest imports Hermes' own `conftest`. `infra/ci/verify.sh` is the authority and unsets it.

