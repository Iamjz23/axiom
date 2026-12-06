# AXIOM — project status

## 1. Where the project is

Folder:  C:\Users\jerem\Projects\axiom
  yes     services/api/axiom
  yes     apps/web/src
  yes     packages/contracts
  yes     tests/e2e
  yes     evals
  yes     infra/ci

HEAD:    7dff888  2026-12-05  docs: a standalone status script that reads the project instead of remembering it
Commits: 93
Uncommitted: 1  (M tools/axiom_status.py)

## 2. Progress

Source: the 60-task handbook (backlog.json)

| milestone | covers | state | hours |
| --- | --- | --- | --- |
| M0 | workspace | **CLOSED** | 84/84 |
| M1 | notebook | **CLOSED** | 92/92 |
| M2 | evidence | **CLOSED** | 96/96 |
| M3 | durability | **CLOSED** | 92/92 |
| M4 | grounding + retrieval | **CLOSED** | 110/110 |
| M5 | reasoning protocol | **CLOSED** | 96/96 |
| M6 | business engineering | **CLOSED** | 94/94 |
| M7 | teaching | **not started** | 0/98 |
| M8 | hardening + launch | **not started** | 0/112 |
| M9 | optional / post-beta | **not started** | 0/258 |

**41/60 tasks — 664/1132 planned hours. 468 hours remain.**

## 3. What the project does

AXIOM is a private, notebook-first "intelligence notebook": one word becomes an
editable, evidence-backed map. Every claim can be challenged against the exact
passage that supports or contradicts it, and the work survives across desktop and
phone (offline edits, conflict resolution, cursor replay).

It refuses to invent numbers. Arithmetic is a typed registry that returns a reason
instead of a value when a metric is undefined; a library precedent can only lower a
claim, never raise it; interest is not payment; a precedent is not demand. A decision
gate at the end signs the release as a refusal when a field benefit has no
adjudicated sample.

Size: 79 Python files, 32739 lines in `services/api/axiom/`.

## 4. Every working function

Public classes and function signatures, read from the source. Names starting with `_` are internal and omitted.

### api/ — HTTP routes

**app.py** (120 lines)
  · create_app(settings, db)
  · apply_migrations(settings)

**auth.py** (92 lines)
  classes: AppContext
  · get_context(request)
  · current_principal(request, ctx)
  · require_csrf(ctx, principal, x_csrf_token)
  · require_owner_of_worker(ctx, supplied)
  · dev_sign_in(ctx, handle, display_name)
  · issue_session_for(conn, user_id, ttl_seconds)
  · reject_unauthenticated()

**events.py** (447 lines)
  classes: ReplayPage, ClientGraph
  · event_json(row)
  · retained_from_seq(conn, notebook_id, head)
  · require_resumable(conn, notebook_id, after)
  · read_page(conn, notebook_id, after, limit)
  · prune_events(conn, notebook_id, keep_from_seq)
  · progress_snapshot(conn, notebook_id)
  · durable_frame(event)
  · progress_frame(payload)
  · heartbeat_frame(cursor)

**routes_branches.py** (125 lines)
  · get_branches(notebook_id, principal, ctx)
  · post_branch(notebook_id, payload, principal, ctx)
  · compare(notebook_id, principal, ctx, left, right)
  · history(notebook_id, principal, ctx, branch, node, limit)
  · proposals(notebook_id, principal, ctx, status)

**routes_debate.py** (392 lines)
  · resolve_debate(notebook_id, payload, principal, ctx)
  · accept_revision(notebook_id, debate_id, payload, principal, ctx)
  · decline_revision(notebook_id, debate_id, payload, principal, ctx)

**routes_decisions.py** (202 lines)
  · list_decisions(principal, ctx)
  · read_decision(case_id, principal, ctx)
  · decide(notebook_id, case_id, payload, principal, ctx)

**routes_experiments.py** (86 lines)
  · list_experiments(principal, ctx)
  · read_experiment(case_id, principal, ctx)
  · read_lifecycle(case_id, principal, ctx)

**routes_export.py** (68 lines)
  · export_notebook_route(notebook_id, principal, ctx)
  · import_notebook_route(payload, principal, ctx)

**routes_frontier.py** (263 lines)
  · read_frontier(notebook_id, principal, ctx)
  · propose_question(notebook_id, payload, principal, ctx)
  · run_pass(notebook_id, payload, principal, ctx)
  · cancel_question(notebook_id, frontier_id, payload, principal, ctx)
  · settle_question(notebook_id, frontier_id, payload, principal, ctx)
  · record_evidence(notebook_id, payload, principal, ctx)

**routes_notebooks.py** (220 lines)
  · dev_session(payload, ctx, response)
  · me(principal)
  · provider_status(ctx)
  · list_notebooks(principal, ctx, cursor, limit)
  · create_notebook(payload, principal, ctx)
  · get_snapshot(notebook_id, principal, ctx)
  · get_events(notebook_id, principal, ctx, after)
  · post_command(notebook_id, payload, principal, ctx)

**routes_runs.py** (115 lines)
  · create_run(notebook_id, payload, principal, ctx)
  · cancel(notebook_id, run_id, payload, principal, ctx)
  · resume(notebook_id, run_id, payload, principal, ctx)

**routes_scenarios.py** (348 lines)
  · list_scenarios(notebook_id, principal, ctx, branch)
  · create_scenario(notebook_id, payload, principal, ctx)
  · fork_scenario(notebook_id, node_id, payload, principal, ctx)
  · override_input(notebook_id, node_id, payload, principal, ctx)
  · correct_observation(notebook_id, node_id, payload, principal, ctx)
  · compare_scenarios(notebook_id, principal, ctx, left, right, node)
  · content_hash(body)
  · read_scenario(notebook_id, node_id, principal, ctx, branch)

**routes_sessions.py** (50 lines)
  · sign_out(principal, ctx, response, request)
  · capabilities(principal, ctx)

**routes_sources.py** (356 lines)
  · list_sources(notebook_id, principal, ctx)
  · search(notebook_id, principal, ctx, q, limit)
  · retrieval(notebook_id, principal, ctx, q, branch, seed, as_of, as_of_seq, limit, budget_chars, max_depth, max_nodes, max_item_chars)
  · get_passage(notebook_id, passage_id, principal, ctx)
  · node_evidence(notebook_id, node_id, principal, ctx, branch, revision)
  · attach_claim_evidence(notebook_id, node_id, payload, principal, ctx)
  · protect_note(notebook_id, node_id, payload, principal, ctx)
  · get_discovery(notebook_id, principal, ctx)
  · start_discovery(notebook_id, payload, principal, ctx)
  · attach_packet(notebook_id, payload, principal, ctx)

### storage/ — database, schema, writer, snapshots

**access.py** (144 lines)
  classes: Principal
  · ensure_user(conn, handle, display_name, user_id)
  · create_session(conn, user_id, ttl_seconds)
  · resolve_session(conn, session_id)
  · verify_csrf(principal, supplied)
  · notebook_role(conn, notebook_id, user_id)
  · notebook_summary(conn, notebook_id)
  · require_notebook(conn, notebook_id, principal, minimum)
  · browser_device_id(user_id)
  · grant_access(conn, notebook_id, user_id, role)
  · revoke_access(conn, notebook_id, user_id)

**db.py** (167 lines)
  classes: Database
  · migration_files()
  · migration_checksum(path)
  · run_migrations(conn)
  · create_database(admin_url, name)
  · ensure_database(dsn)
  · drop_database(admin_url, name)
  · as_uuid(value)

**projection.py** (184 lines)
  · node_row(row)
  · edge_row(row)
  · proposal_row(row)
  · layout_row(row)
  · live_objects(conn, notebook_id, branch_id, at_seq)
  · branch_state(conn, notebook_id, branch_id, at_seq)
  · run_row(row)

**snapshots.py** (189 lines)
  · head_seq(conn, notebook_id)
  · build_snapshot(conn, notebook_id, at_seq)
  · layout_key(row)
  · normalize_snapshot(snapshot)

**writer.py** (866 lines)
  classes: WriteContext, BranchState
  · apply_operation(state, ctx, op)
  · commit_command(conn, *, notebook_id, principal_id, actor_kind, envelope, run_id)
  · create_notebook(conn, *, notebook_id, owner_id, title)

### research/ — sources, import, grounding, protection

**citation_index.py** (73 lines)
  · passage_index(conn, notebook_id)
  · resolve_citations(index, cites)

**discover.py** (1090 lines)
  classes: RetrievalRefused, DestinationRefused, EgressLedger, Retrieved, Transport, RecordingTransport, HttpTransport, Gap, SelectedSource, DiscoveryPolicy, DiscoveryRun
  · check_destination(url, *, resolve, resolver)
  · plan_questions(topic, *, limit)
  · render_coverage_log(run)
  · run_discovery(conn, *, notebook_id, topic, policy, mode, provider, provider_route, transport, clock, run_id)
  · latest_coverage_log(conn, *, notebook_id)

**evidence.py** (445 lines)
  · validate_citations(conn, *, notebook_id, citations)
  · link_evidence(conn, *, notebook_id, branch_id, node_id, claim_revision, links, actor_kind)
  · claim_evidence_view(conn, *, notebook_id, branch_id, node_id, revision)
  · explain_absence(conn, *, notebook_id, passage_id)

**fetch.py** (61 lines)
  · fetch_url(url, *, max_bytes, timeout)

**grounding.py** (626 lines)
  · lineage_report(conn, *, notebook_id, citations)
  · epistemic_report(*, claim_status, citations)
  · scope_report(citations)
  · proposed_edits(conn, *, notebook_id, citations, target_revision)
  · protection_of(conn, *, notebook_id, node_id)
  · protect_local_note(conn, *, notebook_id, branch_id, node_id, reason)
  · require_local_check(*, observation_kind, local_check, stance, actor_kind)
  · dumps(value)

**importer.py** (1353 lines)
  classes: ImportRefusal, ImportedDocument, ImportResult
  · default_max_bytes()
  · is_http_url(value)
  · reachability_for(*, url, fetched)
  · origin_report(scope)
  · record_origin_unreachable(conn, *, notebook_id, source_id, revision, reason)
  · detect_format(data, *, filename, declared)
  · decode_text(data)
  · extract_html(html)
  · line_chunks(body, *, start, end, target_tokens, kind, extra)
  · build_document(data, *, filename, declared, url)
  · import_document(conn, *, notebook_id, source_key, data, filename, declared, url, fetched, title, author, published_at, rights, jurisdiction, synthetic, max_bytes, supersede_reason)
  · import_url(conn, *, notebook_id, source_key, url, fetch, max_bytes, **kwargs)
  · import_file(conn, *, notebook_id, source_key, path, **kwargs)
  · source_passages(conn, *, notebook_id, source_id, revision)
  · fingerprint(data)

**passage_search.py** (103 lines)
  classes: SearchHit
  · search_passages(conn, *, notebook_id, query, limit, source_ids, as_of_revision)
  · passage_for_citation(conn, *, notebook_id, passage_key_index, key)

**seed_packet.py** (297 lines)
  · seed_notebook_id(handle)
  · attach_accounting_packet(conn, notebook_id)
  · seeding_packet_count(conn, notebook_id)
  · attach_grounding_packet(conn, notebook_id)
  · packet_source_count(conn, notebook_id)
  · seed_accounting_packet(settings, handle)
  · accounting_branch(settings, notebook_id)

**sources.py** (526 lines)
  classes: IngestedSource
  · stable_id(kind, key)
  · passage_uuid(passage_key)
  · passage_id_for(source_key, revision, char_start, char_end)
  · source_uuid(source_key)
  · digest_of(text)
  · story_fingerprint(text)
  · origin_key(origin)
  · normalize_search_text(text)
  · ingest_text(conn, *, notebook_id, source_key, title, origin, body, rights, synthetic, jurisdiction, author, published_at, chunks, supersede_reason, scope_extra, mirror_of)
  · section_chunks(body, *, target_tokens)
  · resolve_passage(conn, *, notebook_id, passage_id, require_rights)
  · passage_refusal(conn, *, notebook_id, passage_id, for_citation)
  · mark_superseded(conn, *, notebook_id, source_id, revision, superseded_by, reason)
  · mark_unavailable(conn, *, notebook_id, source_id, revision, reason)
  · revoke_rights(conn, *, notebook_id, source_id)
  · verify_citation(conn, *, notebook_id, source_version_id, passage_id)
  · delete_source(conn, *, notebook_id, source_id, reason)
  · load_accounting_pack()
  · load_blueprint_fixture()

### retrieval/ — search, library import

**import_library.py** (954 lines)
  classes: Family
  · canonical_json(value)
  · digest_of_bytes(raw)
  · digest_of_text(text)
  · document_digest(value)
  · ref_for(namespace, key)
  · record_uuid(ref)
  · validate_seed(seed, declared)
  · build_corpus(seed, *, seed_digests, declared)
  · build_withheld(seed)
  · load_development_inputs()
  · build_dev_records(fixtures)
  · build_dev_manifest(*, fixtures, library_seed_digest, withheld_digest)
  · read_seed()
  · read_declared()
  · load_library()
  · load_corpus()
  · precedents(corpus)
  · find_precedent(ref, corpus)
  · build_manifest(*, corpus, corpus_text, withheld, withheld_text, seed, declared, digests, fixtures)
  · verify_artifacts()
  · write_artifacts()
  · main(argv)

**search.py** (1037 lines)
  · retrieve(conn, *, notebook_id, principal_id, branch_id, query, seed_node_id, as_of, as_of_seq, limit, context_budget_chars, max_depth, max_nodes, max_item_chars)

### orchestration/ — frontier, budget, runs, worker

**budget.py** (616 lines)
  classes: Mode, Declaration, QuestionView, Component, Ranked, FrontierBudget, Plan, Choice
  · score(view, declaration)
  · rank(pairs)
  · explain(chosen, runner_up)
  · decide(plan, ranked, *, dispatches, spent_microusd, cost_microusd, approved_by)

**frontier_runner.py** (1024 lines)
  classes: Trace
  · essential_inputs(inputs)
  · essential_fingerprint(inputs)
  · differs(left, right)
  · register(conn, *, notebook_id, branch_id, item, declaration, inputs, action)
  · observe_evidence(conn, *, notebook_id, evidence_id, inputs, frontier_id)
  · reopen(conn, *, notebook_id, frontier_id, cause, merge)
  · to_inbox(target, *, notebook_id, frontier_id, reason, detail)
  · inbox(conn, notebook_id)
  · rank_open(conn, notebook_id)
  · dispatch_counts(conn, notebook_id)
  · dispatch_one(db, settings, *, notebook_id, branch_id, owner_id, frontier_id, plan, approver, run_id, action, ranked, because)
  · tick(db, settings, *, notebook_id, branch_id, owner_id, plan, approver)
  · checkpoint(db, *, notebook_id, frontier_id)
  · cancel(db, *, notebook_id, frontier_id, owner_id, command_id)
  · settle_question(db, *, notebook_id, frontier_id, observed_microusd, note)
  · traces(conn, notebook_id, limit)
  · frontier_report(conn, notebook_id)

**leases.py** (249 lines)
  classes: ClaimedRun, FencingError
  · claim_run(conn, *, worker_id, run_id, lease_seconds)
  · assert_lease(conn, claimed, fence)
  · assert_writable(conn, claimed)
  · renew_lease(conn, claimed, lease_seconds)
  · release_lease(conn, claimed)

**ledger.py** (475 lines)
  classes: Reservation, Exposure
  · allowance_for(policy_cost_microusd)
  · exposure(conn, account_id)
  · reserve(conn, *, account_id, notebook_id, run_id, step_id, provider, amount_microusd, allowance_microusd)
  · ledger_state(conn, notebook_id, run_id)
  · settle(conn, *, notebook_id, run_id, charged_microusd, provider_request_id)
  · reconcile_uncertain(conn, *, notebook_id, run_id, observed_microusd, provider_request_id, note)
  · account_charge(conn, notebook_id, run_id, amount_microusd)
  · read_checkpoint(conn, *, notebook_id, run_id, step_id)
  · write_checkpoint(conn, claimed, *, phase, payload, expected_version)
  · carry_checkpoint(conn, *, notebook_id, parent_run_id, child_run_id)

**runs.py** (290 lines)
  classes: RunLimits
  · admit_run(conn, *, notebook_id, branch_id, owner_id, run_id, objective, selected_node_ids, budget, scope_kind, action, user_text, provider, model, policy_calls, policy_cost, policy_seconds, allowance_microusd, parent_run_id)
  · run_json(row)
  · cancel_run(conn, *, notebook_id, run_id, owner_id, command_id)
  · resume_run(conn, *, notebook_id, parent_run_id, owner_id, new_run_id, budget, policy_calls, policy_cost, policy_seconds)
  · settle(conn, claimed, *, state, stop_reason, charged_microusd, provider_request_id)
  · new_secret()
  · require_provider(settings_provider)

**worker.py** (316 lines)
  classes: WorkerOutcome
  · run_worker_loop(settings, *, once, poll_seconds, run_id)
  · execute_once(settings, db, *, worker_id, run_id)

### reasoning/ — transfer, ablation, alternatives, experiments, decision gate

**decision_gate.py** (1480 lines)
  classes: InputSpec, Observation, FieldBenefit, ProposedDecision, Reopening, Case, Release
  · field_benefit(sample, *, observed, unit)
  · graph_values(scenario)
  · graph_nodes()
  · build_graph(scenario, *, counter)
  · digest(graph)
  · reopen(graph, observation, *, counter, provenance)
  · capacity_gate(case)
  · recommend(design, *, experiment_satisfied, capacity, constraint, economics_blocker)
  · a_week(**overrides)
  · challenge()
  · experiment(case_id)
  · hard_constraint(case)
  · gate(case)
  · release(cases)
  · load_cases(path)
  · replay(path)
  · main(argv)

**experiments.py** (1629 lines)
  classes: Prediction, Cutoff, Comparison, Owner, Authorization, Budget, SuccessBoundary, StopRule, Rollback, Invitation, Payment, Outcome, Reading, Breach, Closure, Declaration, Record, CommitmentAssessment, Simulation
  · rank_status(status)
  · weakest(statuses)
  · save(declaration)
  · assign_owner(record, owner)
  · authorize(record, *, granted_by, scopes, ref, granted_at)
  · start(record)
  · stop(record, *, because)
  · close_for_review(record, breach)
  · observe(record, reading)
  · assess_commitment(*, invitations, payments, outcomes, claimed_status)
  · commitment_proof(*, invitations, payments, outcomes, claimed_status)
  · simulate(declaration, readings, *, invitations, payments, outcomes, stop_because, claimed_status)
  · card(case)
  · load_cases(path)
  · case_by_id(case_id, path)
  · main(argv)

**frontier.py** (1269 lines)
  classes: FrontierRefused, FrontierState, Similarity, Target, DecisionOption, Decision, RivalOutcome, Prerequisite, EvidenceNeed, Effort, Pin, Proposal, FrontierItem, Frontier
  · normalise(text)
  · content_tokens(text)
  · stem(word)
  · stemmed_tokens(text)
  · concepts_in(text)
  · shingles(text, size)
  · containment(left, right)
  · jaccard(left, right)
  · similarity(left, right)
  · digest_of(value)
  · derive_id(proposal)
  · decision_value(proposal)
  · learning_value(proposal)
  · rival(outcome_id, if_learned, then_option, observation)
  · option(option_id, action)
  · need(need_id, kind, statement, source, *, obtainable, authority, authority_ref, note)
  · effort(hours, basis, first_step)
  · prerequisite(statement, satisfied, ref)
  · pin_frontier(frontier_id, pinned_by, reason)
  · pin_node(node_id, pinned_by, reason)

**operators.py** (476 lines)
  classes: OperatorId, EvidenceKind, OutputShape, Activation, EvaluationFixture, Operator, Subject
  · rank(status)
  · explain(status)
  · get(operator_id)
  · registered_ids()
  · registry_json()
  · activation_report(subject)
  · applicable(subject)

**reconstruct.py** (1506 lines)
  classes: ControlRight, QualityFloor, CostTransfer, DemandRecord, RequiredDemand, Economics, Alternative, AutomationCase, AutomationComparison, DemandAssessment, Design
  · rank_status(status)
  · weakest(statuses)
  · money_sum(amounts, *, what)
  · labour_charge(*, label, actor, minutes, rate, quantity, period, provenance, basis)
  · total_charge(*, label, actor, kind, quantity, per_unit, period, provenance)
  · eligible(alternative, *, capacity, demand_established)
  · rank(alternatives)
  · automation_proposal(*, completions, desk_minutes, sign_off_minutes, exception_minutes, licence, fixed_cost)
  · demand_ceiling(records)
  · assess_demand(records, *, claimed_status)
  · precedent_refusal(records, *, claimed_status)
  · generate(*, case_id, refusal, capacity, demand, alternatives)
  · accounting_intake_demand()
  · accounting_intake_alternatives()
  · accounting_design(case)
  · load_cases(path)
  · main(argv)

**transfer.py** (646 lines)
  classes: Evidence, Target, TransferAssessment
  · rank(status)
  · weakest(statuses)
  · evidence_status(dimension_status)
  · claim_status(claimed, ceiling, precedent)
  · is_target_evidence(item)
  · control_rights_requirement(precedent)
  · assess(precedent, target, *, evidence, baseline)
  · credit(precedent, target, *, evidence)
  · claim_status_with_library(claim_status_value, evidence, *, precedent)

### simulation/ — formulas, operating model, scenarios

**dependencies.py** (1018 lines)
  classes: DependencyRefused, ComputationalCycle, UnknownNode, UnregisteredFormula, UnboundInput, UnknownChange, NodeKind, ChangeKind, ReviewStatus, ReviewReason, Binding, GraphNode, NodeFigure, DependencyGraph, InputChange, PresentationChange, RecomputeCounter, ClaimReview, Recalculation
  · build(scenario_id, nodes, values, *, counter, rounding, provenance)
  · recalculate(graph, changes, *, counter, rounding, provenance)

**formulas.py** (1498 lines)
  classes: FormulaRefused, TypedInputRefused, UnknownFormula, CurrencyMismatch, FormulaResultRefused, ResultStatus, UndefinedReason, RoundingMode, TimeBasis, InputKind, ProvenanceKind, Currency, Money, Quantity, Duration, Rate, Provenance, InputSpec, InputEcho, Term, FormulaResult, Formula
  · decimal_of(value, *, field)
  · quantize(value, places, mode)
  · decimal_string(value)
  · run(formula_id, inputs, *, rounding, provenance)
  · supported()
  · registry()
  · decode_input(payload, *, name)
  · decode_provenance(payload, *, name)
  · run_case(case)
  · load_cases(path)
  · main(argv)

**operating_model.py** (1580 lines)
  classes: OperatingModelRefused, UnattributedCost, MixedPeriod, Conclusion, AccountingBasis, ActorRole, InvoiceStatus, LineKind, Period, Actor, Invoice, Charge, Statement, Capacity, Scenario, BatchReport
  · build_charges(scenario)
  · invoices_for(scenario, provenance)
  · build_statement(scenario, basis)
  · both_statements(scenario)
  · batch_report(*, quantity, price, variable_cost, setup, provenance, capacity)
  · capacity_allows(quantity, capacity)
  · decode_actor(payload, *, name)
  · decode_period(payload, *, name)
  · decode_capacity(payload, *, name)
  · decode_scenario(case)
  · decode_batch(case)
  · load_cases(path)
  · main(argv)

**scenarios.py** (1211 lines)
  classes: ScenarioRefused, UnknownBranch, UnknownObservation, UnknownScenario, NotABatch, NotAScenarioNode, StaleOverride, InputOrigin, TransferKind, ObservedInput, BranchOverride, ResolvedInput, BranchView, BatchFixture, ScenarioBody, ScenarioRow, PricedBranch, Comparison
  · unit_of(value)
  · kind_of(value)
  · resolve(observed, overrides, *, branch_id, notebook_id, scenario_id)
  · diff(before, after)
  · load_batch(case_id, path)
  · initial_body(fixture)
  · decode_body(body, *, branch_id)
  · decode_value(item, *, name)
  · decode_like(base, raw)
  · with_override(body, *, branch_id, input_id, payload, node_revision)
  · with_observation(body, *, input_id, payload)
  · root_branch_id(conn, notebook_id)
  · live_scenarios(conn, notebook_id, branch_id)
  · load_scenario(conn, notebook_id, branch_id, node_id)
  · observations(conn, notebook_id, node_id)
  · view(conn, notebook_id, branch_id, node_id)
  · priced(conn, notebook_id, branch_id, node_id)
  · compare(conn, notebook_id, parent, fork, *, node_id)
  · new_branch_id()
  · new_node_id()
  · parse_branch(value)

### debate/ — stakeholder challenges, bounded debate

**challenge.py** (1205 lines)
  classes: ChallengeRefused, EvidenceRef, Testimony, TestimonySet, Brief, ObjectionDraft, Draft, FirstAssessment, Objection, Reply, BlindRoom, Cluster, Consolidation, ChallengeRun
  · normalise(text)
  · digest_of(value)
  · rank(status)
  · weakest(statuses)
  · is_evidence(ref)
  · assertion_refusal(ref)
  · testimony_from_evidence_view(view, *, party_of)
  · convene(intake, testimony, drafts)
  · consolidate(objections)
  · evidence_ceiling(refs)
  · status_with_challenges(claimed_status, refs)

**personas.py** (547 lines)
  classes: Stake, Party, ClaimRef, Intake, Persona, Exclusion, Selection
  · digest_of(value)
  · derive(intake)
  · from_payload(payload)

**resolve.py** (1670 lines)
  classes: Bound, Target, Check, ProposedRevision, BasisRef, MetricRedefinition, Rebuttal, VerifiedRef, DebateObjection, DebateBudget, Progress, Continuation, Resolution, DissentEntry, DissentSet, ClaimView, ConditionalRevision, Turn, DebateRecord
  · normalise(text)
  · digest_of(value)
  · rank(status)
  · facts_from_view(view)
  · continuation(rebuttal, objection, progress, budget)
  · resolve(target, check, *, facts, finding, redefinition)
  · derive_debate_id(claim, objections, budget)
  · run(*, claim, objections, rebuttals, facts, budget, case_id)

### export/ — lossless notebook archive

**notebook_export.py** (396 lines)
  · jsonable(value)
  · canonical_json(document)
  · content_hash(notebook_document)
  · export_notebook(conn, notebook_id)
  · archive_bytes(archive)
  · archive_filename(title, notebook_id)

**notebook_import.py** (566 lines)
  · validate_archive(archive)
  · import_archive(conn, archive, *, owner_id)

### domain/ — commands, errors, epistemic order

**commands.py** (218 lines)
  classes: Strict, Citation, NodePatch, CreateNode, EditNode, ConnectNodes, ProposeRevision, AcceptProposal, RejectProposal, ForkBranch, SetLayout, UndoCommand, RemoveEdge, MoveOutline, CommandEnvelope
  · parse_operation(raw)
  · parse_envelope(payload)
  · canonical_payload_hash(envelope)
  · operation_kinds(envelope)

**errors.py** (117 lines)
  classes: AxiomError
  · invalid_request(message, **kw)
  · unauthenticated(message)
  · forbidden(message)
  · not_found(message)
  · revision_conflict(target_id, current_revision, message)
  · idempotency_mismatch(message)
  · undo_conflict(message)
  · history_unavailable(message)
  · cursor_expired(notebook_id, after, retained_from, head)
  · invalid_operation(message, **kw)
  · budget_limit(message)
  · unavailable(message)
  · archive_incompatible(message, **kw)

### notebooks/ — notebook and branch operations

**branches.py** (96 lines)
  · fork_branch(conn, *, notebook_id, branch_id, new_branch_id, name, base_seq, actor_id, command_id, run_id)
  · list_branches(conn, *, notebook_id)
  · compare_branches(conn, *, notebook_id, left, right)

### runs/ — run records

**control.py** (375 lines)
  · allowance_for(policy_cost_microusd)
  · dispatch(conn, *, notebook_id, branch_id, owner_id, run_id, objective, selected_node_ids, budget, scope_kind, action, user_text, provider, model, policy_calls, policy_cost, policy_seconds, allowance_microusd, parent_run_id)
  · cancel(conn, *, notebook_id, run_id, owner_id, command_id)
  · resume(conn, *, notebook_id, parent_run_id, owner_id, new_run_id, budget, policy_calls, policy_cost, policy_seconds)
  · deliver(db, claimed, draft)
  · settle_run(conn, claimed, *, state, stop_reason, charged_microusd, provider_request_id)
  · reconcile(conn, *, notebook_id, run_id, observed_microusd, provider_request_id, note)

**scale.py** (205 lines)
  · seed_notebook_id(handle, nodes)
  · build_plan(nodes)
  · seed_scale_notebook(settings, *, handle, nodes)

### providers/ — replay and hosted adapters

**base.py** (95 lines)
  classes: ProviderContext, ProviderDraft, Provider, RateCard

**hosted.py** (113 lines)
  classes: HostedProvider

**registry.py** (27 lines)
  · provider_for(settings, requested)

**replay.py** (199 lines)
  classes: ReplayProvider
  · fixture_node_id(key)
  · fixture_edge_id(key)
  · fixture_proposal_id(key)

**search.py** (356 lines)
  classes: SearchResult, Capture, SearchProvider, ReplaySearchProvider
  · configured_route(env)
  · provider_for(route, *, env)

### top level

**cli.py** (140 lines)
  · cmd_migrate(settings, args)
  · cmd_serve(settings, args)
  · cmd_worker(settings, args)
  · cmd_seed(settings, args)
  · cmd_seed_scale(settings, args)
  · cmd_smoke(settings, args)
  · cmd_dev_session(settings, args)
  · main(argv)

**config.py** (74 lines)
  classes: Settings

## 5. HTTP endpoints

**routes_branches.py**
  GET    /branches
  POST   /branches
  GET    /compare
  GET    /history
  GET    /proposals

**routes_debate.py**
  POST   /
  POST   /{debate_id}/accept
  POST   /{debate_id}/decline

**routes_decisions.py**
  GET    /decisions
  GET    /decisions/{case_id}
  POST   /notebooks/{notebook_id}/decisions/{case_id}

**routes_experiments.py**
  GET    /
  GET    /{case_id}
  GET    /{case_id}/lifecycle

**routes_export.py**
  GET    /{notebook_id}/export
  POST   /import

**routes_frontier.py**
  GET    /
  POST   /questions
  POST   /run
  POST   /{frontier_id}/cancel
  POST   /{frontier_id}/settle
  POST   /evidence

**routes_notebooks.py**
  POST   /dev/session
  GET    /me
  GET    /provider-status
  GET    /notebooks
  POST   /notebooks
  GET    /notebooks/{notebook_id}/snapshot
  GET    /notebooks/{notebook_id}/events
  GET    /notebooks/{notebook_id}/stream
  POST   /notebooks/{notebook_id}/commands

**routes_runs.py**
  POST   /
  POST   /{run_id}/cancel
  POST   /{run_id}/resume

**routes_scenarios.py**
  GET    /
  POST   /
  POST   /{node_id}/fork
  POST   /{node_id}/override
  POST   /{node_id}/observe
  GET    /compare
  GET    /{node_id}

**routes_sessions.py**
  POST   /session/sign-out
  GET    /capabilities

**routes_sources.py**
  GET    /sources
  GET    /search
  GET    /retrieval
  GET    /passages/{passage_id}
  GET    /nodes/{node_id}/evidence
  POST   /nodes/{node_id}/evidence
  POST   /nodes/{node_id}/protection
  GET    /discovery
  POST   /discovery
  POST   /sources/packet

Total: **53 endpoints**. Plus `GET /healthz`.

## 6. Screens and panels

Screens: `app`, `debate`, `decisions`, `experiments`, `export`, `frontier`, `home`, `library`, `scenario`, `settings`

Inside a notebook: `command_bar`, `DebatePanel`, `DecisionGate`, `DiscoveryInbox`, `ExperimentCard`, `history`, `node_editor`, `node_inspector`, `outline`, `ScenarioComparison`, `workspace`

## 7. Tests

- Python acceptance: **693 test functions** in 38 files
    M0: 31
    M1: 10
    M2: 34
    M3: 55
    M4: 157
    M5: 208
    M6: 192
    other: 6
- Browser: **25 spec files / 60 test declarations** (`tests/e2e/`)
- Web unit: **11 files** (`apps/web/tests/unit/`)

Run them:
```
bash infra/ci/verify.sh          # everything, including 72 journeys
env -u PYTHONPATH uv run --project services/api python -m pytest \
    services/api/tests/acceptance
pnpm run test                    # web unit
```

The gate starts a worker if none is running, REFUSES if more than one is (two race for the same run), and REFUSES if another pytest is running.

## 8. Not done

- **M7 teaching (98h)**, **M8 hardening + launch (112h)**, **M9 optional (258h)** — none started.
- **Release is BLOCKED by design**: `evals/economics/release_gate.md` is signed as a refusal. 2 launch recommendations, 0 for the constrained cases, field benefit `unverified` for want of an independently adjudicated sample. Not fixable by editing the repo.
- **No hosted model has ever run**: `provider_status()` is `mode=replay`, `hosted=False`, no credential. Every reasoning claim rests on the deterministic replay provider.
- **Human-gated**: M7.5 needs recruited learners, M8.5 needs unseen field cases and a supervising site, M8.6 needs a named cohort.
- **`hermes verify` cannot run here**: its manifest omits `unset PYTHONPATH`, so pytest imports Hermes' own conftest. `infra/ci/verify.sh` is the authority.

