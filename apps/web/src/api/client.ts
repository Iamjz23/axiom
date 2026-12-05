/**
 * AXIOM wire client.
 *
 * Every mutation carries the session cookie (browser-managed) and the
 * session-bound CSRF token. Commands are idempotent by `command_id`, so a
 * dropped response is retried with the same key and never duplicates work.
 */
import type {
  CommandReceipt,
  Event as NotebookEvent,
  ImportReport,
  NotebookList,
  NotebookReceipt,
  Run,
  Snapshot,
} from "./generated";

export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly payload: Record<string, unknown> = {},
  ) {
    super(message);
    this.name = "ApiError";
  }

  get currentRevision(): number | undefined {
    const value = this.payload.current_revision;
    return typeof value === "number" ? value : undefined;
  }

  get recoveryAction(): string | undefined {
    const value = this.payload.recovery_action;
    return typeof value === "string" ? value : undefined;
  }
}

export type Session = {
  user: { user_id: string; handle: string; display_name: string };
  csrf_token: string;
};

/**
 * The debate record, as `revision-proposal.schema.json` describes it.
 *
 * Declared here rather than generated from `openapi.json` because the debate
 * routes are deliberately outside that contract — the same reason the frontier and
 * source artifacts are hand-written: their shapes are richer than the OpenAPI
 * generator's model, and the schema file is the artifact both sides are proven
 * against.
 */
export type DebateTarget = {
  kind: "evidence" | "assumption" | "metric" | "objection";
  ref: string;
  statement: string;
};

export type DebateBound = {
  max_attempts: number;
  max_hours: number;
  max_cost_microusd: number;
  stop_condition: string;
};

export type DebateCheck = {
  check_id: string;
  kind: "verify_evidence" | "test_assumption" | "redefine_metric" | "answer_objection";
  statement: string;
  alters: Array<"retain" | "revise">;
  bound: DebateBound;
  cost_microusd: number;
};

export type DebateObjection = {
  objection_id: string;
  persona_id: string;
  statement: string;
  target: DebateTarget;
  basis: "evidence" | "assertion" | "none";
  backed: boolean;
  admitted_refs: string[];
};

export type DebateTurn = {
  index: number;
  rebuttal_id: string;
  persona_id: string;
  objection_id: string;
  target_kind: string | null;
  target_ref: string | null;
  check_id: string | null;
  status: "resolved" | "awaiting" | "stopped";
  because: string;
  disposition?: string;
  stop_reason?: string;
  check?: DebateCheck;
};

export type DebateDissent = {
  retained: Array<{
    objection_id: string;
    persona_id: string;
    statement: string;
    target_kind: string;
    target_ref: string;
    basis: string;
    backed: boolean;
    disposition: string;
    reason: string;
    unresolved: boolean;
  }>;
  unresolved: string[];
  dropped: 0;
  retained_count: number;
};

export type DebateRevision = {
  proposal_id: string;
  node_id: string;
  expected_revision: number;
  patch: { title: string; body: string; epistemic_status: string };
  condition: string;
  next_observation: string;
  because_objection: string;
  supporting_refs: string[];
  epistemic: Record<string, unknown>;
};

export type DebateRecord = {
  schema_version: number;
  debate_id: string;
  case_id: string;
  claim: {
    node_id: string;
    revision: number;
    title: string;
    body: string;
    premise: string;
    epistemic_status: string;
  };
  objections: DebateObjection[];
  evidence: Array<{
    ref: string; stance: string; status: string;
    observation_kind: string; quote?: string; reason?: string;
  }>;
  rebuttals: Array<Record<string, unknown>>;
  turns: DebateTurn[];
  unconsidered: string[];
  outcome: "retain" | "revise";
  state: "awaiting_check" | "concluded";
  stop_reason: string;
  budget: {
    max_checks: number; max_cost_microusd: number;
    checks_run: number; spent_microusd: number;
  };
  dissent: DebateDissent;
  epistemic: Record<string, unknown>;
  measure: Record<string, unknown>;
  revision?: DebateRevision;
  metric?: Record<string, unknown>;
  history: {
    revisions: Array<{
      revision: number; reason: string | null; epistemic_status: string | null;
      actor_kind: string; origin: string; seq: number;
    }>;
    proposals: Array<{
      proposal_id: string; state: string; condition: string; objection: string;
    }>;
    dissent: DebateDissent;
  };
};

export type DebateDecision = {
  schema_version: number;
  debate_id: string;
  decision: "accepted" | "declined";
  receipt: {
    schema_version: number;
    notebook_id: string;
    branch_id: string;
    command_id: string;
    seq: number;
  };
  record: DebateRecord;
};

// -- experiments ------------------------------------------------------------
/** One rival's claim about the comparison. `implies` is what makes a pair discriminate. */
export type ExperimentPrediction = {
  prediction_id: string;
  statement: string;
  implies: "raise" | "hold" | "fall";
  ref: string;
};

/**
 * The bounded test, with `owner` and `authorization` nullable on purpose.
 *
 * A draft is the normal state of a test somebody wrote down and nobody has committed
 * to, so a type that required them could not express it. `draft_reasons` says which
 * precondition is missing rather than leaving a reader to infer it from two nulls.
 */
export type ExperimentDeclaration = {
  experiment_id: string;
  label: string;
  question: string;
  rival_predictions: ExperimentPrediction[];
  cutoff: { at: string; basis: string; ref: string };
  comparison: {
    dimension: string;
    unit: string;
    arm_a: string;
    arm_b: string;
    statement: string;
  };
  owner: { person: string; ref: string } | null;
  authorization: {
    granted_by: string;
    scopes: string[];
    ref: string;
    granted_at: string;
  } | null;
  budget: {
    max_cost: string;
    currency: string;
    max_attempts: number;
    max_hours: string;
  };
  success_boundary: {
    dimension: string;
    unit: string;
    threshold: string;
    comparator: "at_least" | "at_most";
    statement: string;
  };
  stop_rules: Array<{
    kind: "cost_ceiling" | "time_limit" | "error_count" | "attempt_ceiling";
    limit: string;
    unit: string;
    currency: string | null;
    reason: string;
  }>;
  rollback: {
    plan: string;
    restores: string;
    cost: string;
    currency: string;
    ref: string;
  };
  declared_sources: string[];
  draft_reasons: Array<"missing_owner" | "missing_authorization">;
};

export type ExperimentReading = {
  reading_id: string;
  source: string;
  statement: string;
  spend: string;
  currency: string;
  elapsed_hours: string;
  error_count: number;
  attempt: number;
};

export type ExperimentClosure = {
  state: "stopped" | "closed_for_review";
  reason:
    | "cost_ceiling_breached"
    | "time_limit_breached"
    | "error_count_breached"
    | "attempt_ceiling_breached"
    | "owner_stopped";
  reading_ref: string;
  because: string;
};

/** The tracked record. `state` is computed by the server, never written by a caller. */
export type ExperimentRecord = {
  schema_version: number;
  experiment_id: string;
  state: "draft" | "authorized" | "running" | "stopped" | "closed_for_review";
  terminal: boolean;
  draft_reasons: Array<"missing_owner" | "missing_authorization">;
  started: boolean;
  attached: ExperimentReading[];
  closure: ExperimentClosure | null;
  spend: string;
  currency: string;
  budget: ExperimentDeclaration["budget"];
  breach: {
    rule_kind: string;
    reason: string;
    limit: string;
    observed: string;
    unit: string;
    currency: string | null;
    reading_ref: string;
  } | null;
};

/**
 * The paid-commitment gate's verdict, and the three record kinds it was shown.
 *
 * `accepted` can only ever hold payments: `interest_contribution` and
 * `outcome_contribution` are both `none`, and `refused` carries what was considered
 * and not counted, so a reader can see the invitations the gate refused.
 */
export type ExperimentCommitment = {
  decision: "satisfied" | "interest_only" | "refused";
  satisfied: boolean;
  accepted: Array<{
    kind: "payment";
    payment_id: string;
    payer: string;
    state: "committed" | "collected" | "refunded";
    amount: string;
    currency: string;
    ref: string;
    commitment: boolean;
    ceiling: string;
  }>;
  refused: Array<{
    code: string;
    kind: "invitation" | "payment" | "outcome" | "none";
    ref: string;
    state: string;
    message: string;
  }>;
  ceiling: string;
  claimed_status: string;
  effective_status: string;
  committed: string | null;
  collected: string | null;
  interest_contribution: "none";
  outcome_contribution: "none";
  questions: Array<{ question: string }>;
  notes: string[];
};

export type ExperimentStep = {
  step: string;
  state: ExperimentRecord["state"];
  refused: string | null;
  because: string;
};

export type ExperimentCard = {
  schema_version: number;
  case_id: string;
  transport: "none";
  declaration: ExperimentDeclaration;
  record: ExperimentRecord;
  commitment: ExperimentCommitment;
  trace: ExperimentStep[];
  commitment_proof: {
    with_participants: ExperimentCommitment;
    payments_only: ExperimentCommitment;
    agrees: true;
    interest_contribution: "none";
    outcome_contribution: "none";
  };
};

export type ExperimentList = {
  schema_version: number;
  items: ExperimentCard[];
  counts: {
    cases: number;
    satisfied: number;
    interest_only: number;
    draft: number;
    closed_for_review: number;
  };
  transport: "none";
};

export type ExperimentLifecycle = {
  schema_version: number;
  case_id: string;
  transport: "none";
  state: ExperimentRecord["state"];
  draft_reasons: Array<"missing_owner" | "missing_authorization">;
  closure: ExperimentClosure | null;
  trace: ExperimentStep[];
  steps: string[];
};

// -- decisions ---------------------------------------------------------------
//
// The release gate's payload. Typed here rather than generated, for the same reason
// the experiment and scenario payloads are: these routes serve committed eval cases
// and sit outside the frozen `openapi.json` contract, which covers the notebook and
// run API. A field added to the gate therefore has to be added here too — and the
// browser spec reads the same names, so a rename that skipped the screen fails the
// journey rather than silently rendering `undefined`.

export type DecisionField = {
  state: "unverified" | "verified";
  verified: boolean;
  reason: string;
  adjudicated_sample: string | null;
  /** Null unless the state is `verified`; the type has no other numeric field. */
  value: string | null;
  unit: string | null;
  blocker: boolean;
};

export type DecisionControl = {
  right: string;
  holder: string;
  preserved: boolean;
  veto: boolean;
  ref: string;
  removable: boolean;
};

export type DecisionAlternative = {
  alternative_id: string;
  label: string;
  kind: string;
  transformation: string;
  payer: string;
  actor: string;
  net_benefit: string;
  currency: string;
  eligible: boolean;
  ineligible_because: string[];
  rank: number;
  controls: DecisionControl[];
  quality_floor: { basis: string; statement: string; ref: string };
  flipping_assumption: string;
};

export type DecisionMovedFigure = {
  node_id: string;
  label: string;
  formula_id: string;
  currency: string | null;
  before: string | null;
  after: string | null;
  before_revision: number;
  after_revision: number;
};

export type DecisionReopening = {
  observation: {
    observation_id: string;
    observed_on: string;
    input_id: string;
    unit: string;
    declared: string;
    observed: string;
    multiple: string;
    ref: string;
    statement: string;
    changed: boolean;
  };
  version_before: number;
  version_after: number;
  recomputed: string[];
  unchanged: string[];
  moved: string[];
  moved_figures: DecisionMovedFigure[];
  reopened: boolean;
  executed: number;
  baseline_preserved: boolean;
  baseline_digest: string;
  counter: { visited: number; recomputed: number; presentation: number };
  claims: Array<{
    claim_id: string;
    label: string;
    statement: string;
    status: "awaiting_review" | "unaffected";
    reason: string | null;
  }>;
  message: string;
};

export type DecisionRecord = {
  decision_id: string;
  statement: string;
  effective_statement: string;
  state: "proposed" | "accepted" | "rejected";
  head_revision: number;
  proposed_statement: string | null;
  proposed_revision: number | null;
  accepted_by: string;
  awaiting_acceptance: boolean;
  because: string;
};

export type DecisionCase = {
  case_id: string;
  kind:
    | "viable"
    | "hard_constraint"
    | "unverified_demand"
    | "changed_unit_economics"
    | "unchanged_control";
  label: string;
  aim: string;
  note: string;
  baseline: {
    scenario: string;
    currency: string;
    net: string;
    cash_net: string;
    conclusion: string;
    accrual: { totals: { revenue: string; costs: string; net: string };
               charges: Array<{ label: string; amount: string; currency: string }> };
    cash: { totals: { revenue: string; costs: string; net: string } };
  };
  observed_period: {
    net: string;
    conclusion: string;
    delta: string;
    accrual: { totals: { net: string } };
  } | null;
  alternatives: DecisionAlternative[];
  demand: {
    decision: string;
    established: boolean;
    ceiling: string;
    effective_status: string;
    precedent_contribution: string;
    refused: Array<{ code: string; ref: string; message: string }>;
  };
  challenge: {
    naive_net: string;
    disciplined_net: string;
    difference: string;
    overturned: boolean;
    sign_off_labour: string;
    exception_labour: string;
    flipping_assumption: string;
    scope: string;
  };
  experiment: {
    case_id: string;
    label: string;
    state: string;
    decision: string;
    satisfied: boolean;
    committed: string | null;
    interest_contribution: string;
    transport: string;
  };
  capacity: {
    conclusion: string;
    blocker: string;
    message: string;
    requested_net: string;
    achievable_net: string;
    per_unit: string;
    unit: string;
    capped: boolean;
  } | null;
  constraint: {
    right: string;
    holder: string;
    removable: boolean;
    removal_refused: boolean;
    refusal_code: string;
    refusal: string;
    no_price_lifts_it: string;
  } | null;
  decision: DecisionRecord;
  field_benefit: DecisionField;
  launch: {
    launch_recommendations: number;
    recommended: string | null;
    recommended_label: string | null;
    recommended_net: string | null;
    considered: number;
    passing: string[];
    refused: Record<string, string[]>;
    current_rank: number;
    current_eligible: boolean;
  };
  reopening: DecisionReopening | null;
  launch_blockers: string[];
  benefit_blockers: string[];
  blockers: string[];
  launch_verdict: "approved" | "refused";
  benefit_verdict: "verified" | "unverified";
  formulas: string[];
};

export type DecisionRelease = {
  schema_version: number;
  verdict: "blocked" | "signed";
  launch_recommendations: number;
  recommended: Array<{ case_id: string; alternative_id: string }>;
  launch_blockers: string[];
  benefit_blockers: string[];
  blockers: string[];
  field_benefit: DecisionField;
  case_kinds: string[];
  launch_gates: string[];
  cases: DecisionCase[];
  counts?: {
    cases: number;
    launch_recommendations: number;
    launch_blockers: number;
    reopened: number;
    awaiting_acceptance: number;
  };
};

export type DecisionOutcome = {
  schema_version: number;
  case_id: string;
  notebook_id: string;
  branch_id: string;
  node_id: string;
  proposal_id: string;
  decision: "accept" | "reject";
  head_revision: number | null;
  proposal_state: string | null;
  record: DecisionRecord;
  receipt: { seq: number; command_id: string };
};

// -- scenarios --------------------------------------------------------------
/** One input as a branch sees it: the value, and which of the two it is. */
export type ScenarioInput = {
  input_id: string;
  label: string;
  kind: string;
  value: string;
  unit: string | null;
  /** `inherited` means the notebook's observation; `overridden` means this branch. */
  origin: "inherited" | "overridden";
  revision: number;
  provenance: { source: string; locator: string; kind: string };
  override: ScenarioOverride | null;
};

/** A hypothesis about one branch, with the observation it was written against. */
export type ScenarioOverride = {
  branch_id: string;
  input_id: string;
  value: string;
  unit: string | null;
  based_on_revision: number;
  rationale: string;
  revision: number;
  provenance: { source: string; locator: string; kind: string };
};

export type ScenarioView = {
  schema_version: number;
  notebook_id: string;
  branch_id: string;
  scenario_id: string;
  overrides: number;
  inputs: ScenarioInput[];
};

export type ScenarioFigure = {
  node_id: string;
  label: string;
  formula_id: string;
  unit: string;
  places: number;
  currency: string | null;
  value: string | null;
  reason: string | null;
  message: string;
  revision: number;
};

/** A claim whose wording a moved figure put in question. Carries its text unchanged. */
export type ScenarioClaim = {
  claim_id: string;
  label: string;
  statement: string;
  status: "awaiting_review" | "unaffected";
  reason: "linked_figure_changed" | "linked_figure_became_undefined" | null;
  claim_revision: number;
  changed: Array<{ node_id: string; before: string | null; after: string | null }>;
};

export type ScenarioComparison = {
  schema_version: number;
  scenario: {
    case_id: string;
    scenario_id: string;
    quantity: string;
    unit: string;
    price: string;
    variable_cost: string;
    setup: string;
    currency: string;
    note: string;
  };
  parent: { branch: { node_id: string; branch_id: string; revision: number };
            view: ScenarioView; version: number; figures: ScenarioFigure[] };
  fork: { branch: { node_id: string; branch_id: string; revision: number };
          view: ScenarioView; version: number; figures: ScenarioFigure[] };
  figures: Array<{
    node_id: string;
    label: string;
    formula_id: string;
    unit: string;
    currency: string | null;
    before: string | null;
    after: string | null;
    before_revision: number;
    after_revision: number;
    changed: boolean;
  }>;
  inputs: ScenarioInput[];
  moves: Array<{
    kind: string;
    input_id: string;
    label: string;
    unit: string | null;
    before: string;
    after: string;
    origin_before: string;
    origin_after: string;
  }>;
  claims: ScenarioClaim[];
  counter: { visited: number; recomputed: number; presentation: number };
  identical: boolean;
  message: string;
  branches: Array<{
    branch_id: string;
    name: string;
    parent_branch_id: string | null;
    fork_seq: number | null;
    created_at: string;
    last_seq: number;
  }>;
};

export class AxiomClient {
  private csrf: string | null = null;

  constructor(private readonly base: string = "") {}

  get csrfToken(): string | null {
    return this.csrf;
  }

  setCsrf(token: string | null): void {
    this.csrf = token;
  }

  private async request<T>(
    path: string,
    init: RequestInit = {},
    { mutation = false }: { mutation?: boolean } = {},
  ): Promise<T> {
    const headers = new Headers(init.headers);
    if (init.body) headers.set("Content-Type", "application/json");
    if (mutation) {
      if (!this.csrf) throw new ApiError(403, "forbidden", "No session token on this client.");
      headers.set("X-CSRF-Token", this.csrf);
    }
    const response = await fetch(`${this.base}${path}`, {
      ...init,
      headers,
      credentials: "same-origin",
    });
    const text = await response.text();
    const body = text ? JSON.parse(text) : {};
    if (!response.ok) {
      throw new ApiError(
        response.status,
        (body.code as string) ?? "unavailable",
        (body.message as string) ?? response.statusText,
        body,
      );
    }
    return body as T;
  }

  // -- session ------------------------------------------------------------
  async signIn(handle: string, displayName?: string): Promise<Session> {
    const session = await this.request<Session>("/v1/dev/session", {
      method: "POST",
      body: JSON.stringify({ handle, ...(displayName ? { display_name: displayName } : {}) }),
    });
    this.csrf = session.csrf_token;
    return session;
  }

  async me(): Promise<Session["user"]> {
    // The session response also carries the CSRF token, so a reload can mutate
    // without signing in again.
    const body = await this.request<{ user: Session["user"]; csrf_token: string }>("/v1/me");
    this.csrf = body.csrf_token;
    return body.user;
  }

  async providerStatus(): Promise<{
    mode: string;
    hosted: boolean;
    hosted_model: string | null;
    replay: boolean;
  }> {
    return this.request("/v1/provider-status");
  }

  // -- notebooks ----------------------------------------------------------
  async listNotebooks(cursor?: string): Promise<NotebookList> {
    const query = cursor ? `?cursor=${encodeURIComponent(cursor)}` : "";
    return this.request<NotebookList>(`/v1/notebooks${query}`);
  }

  async createNotebook(input: {
    notebook_id: string;
    title: string;
  }): Promise<NotebookReceipt> {
    return this.request<NotebookReceipt>(
      "/v1/notebooks",
      { method: "POST", body: JSON.stringify({ schema_version: 1, ...input }) },
      { mutation: true },
    );
  }

  async snapshot(notebookId: string): Promise<Snapshot> {
    return this.request<Snapshot>(`/v1/notebooks/${notebookId}/snapshot`);
  }

  /**
   * Attach the reference source packet. A notebook started from a word has no
   * passages until this runs, so claims cannot cite anything before it.
   */
  async attachPacket(
    notebookId: string,
    packet = "accounting-reference-v1",
  ): Promise<{
    imported: boolean;
    source_count: number;
    passage_count: number;
  }> {
    return this.request(
      `/v1/notebooks/${notebookId}/sources/packet`,
      { method: "POST", body: JSON.stringify({ schema_version: 1, packet }) },
      { mutation: true },
    );
  }

  async events(notebookId: string, after: number): Promise<{
    head_seq: number;
    events: NotebookEvent[];
  }> {
    return this.request(`/v1/notebooks/${notebookId}/events?after=${after}`);
  }

  async command(
    notebookId: string,
    body: {
      schema_version: 1;
      command_id: string;
      branch_id: string;
      operations: unknown[];
    },
  ): Promise<CommandReceipt> {
    return this.request<CommandReceipt>(
      `/v1/notebooks/${notebookId}/commands`,
      { method: "POST", body: JSON.stringify(body) },
      { mutation: true },
    );
  }

  /** Authenticated same-origin SSE; durable events only, never token previews. */
  stream(notebookId: string, after: number): EventSource {
    return new EventSource(
      `${this.base}/v1/notebooks/${notebookId}/stream?after=${after}`,
      { withCredentials: true },
    );
  }

  // -- runs ---------------------------------------------------------------
  async startRun(
    notebookId: string,
    body: {
      schema_version: 1;
      command_id: string;
      branch_id: string;
      selected_node_ids: string[];
      scope_kind: "node" | "set" | "edge" | "system" | "empty";
      action: string;
      user_text?: string;
      objective?: string;
      budget?: {
        max_elapsed_seconds: number;
        max_provider_calls: number;
        max_cost_microusd: number;
      };
    },
  ): Promise<{ run: Run; seq: number }> {
    const payload = {
      schema_version: 1,
      run_id: body.command_id,
      branch_id: body.branch_id,
      objective: body.objective ?? `${body.action} ${
        body.selected_node_ids.length} target(s)`,
      selected_node_ids: body.selected_node_ids,
      scope_kind: body.scope_kind,
      action: body.action,
      ...(body.user_text ? { user_text: body.user_text } : {}),
      budget: body.budget ?? {
        max_elapsed_seconds: 90,
        max_provider_calls: 3,
        max_cost_microusd: 50_000,
      },
    };
    return this.request<{ run: Run; seq: number }>(
      `/v1/notebooks/${notebookId}/runs`,
      { method: "POST", body: JSON.stringify(payload) },
      { mutation: true },
    );
  }

  async cancelRun(notebookId: string, runId: string): Promise<{ run: Run }> {
    return this.request(
      `/v1/notebooks/${notebookId}/runs/${runId}/cancel`,
      {
        method: "POST",
        body: JSON.stringify({
          schema_version: 1,
          command_id: crypto.randomUUID(),
        }),
      },
      { mutation: true },
    );
  }

  async resumeRun(
    notebookId: string,
    runId: string,
    budget?: { max_elapsed_seconds: number; max_provider_calls: number; max_cost_microusd: number },
  ): Promise<{ run: Run }> {
    return this.request(
      `/v1/notebooks/${notebookId}/runs/${runId}/resume`,
      {
        method: "POST",
        body: JSON.stringify({
          schema_version: 1,
          new_run_id: crypto.randomUUID(),
          budget: budget ?? {
            max_elapsed_seconds: 90,
            max_provider_calls: 3,
            max_cost_microusd: 50_000,
          },
        }),
      },
      { mutation: true },
    );
  }
  // -- evidence -----------------------------------------------------------
  /**
   * The evidence inspector for one claim revision. The server composes the span,
   * scope, lineage and epistemic kind; this client deliberately types only what it
   * displays so a missing field surfaces as a type error rather than `undefined`
   * rendered as a fact.
   */
  async evidence(
    notebookId: string,
    nodeId: string,
    branchId: string,
    revision?: number,
  ): Promise<import("../sources/EvidenceInspector").EvidenceView> {
    const suffix = revision === undefined ? "" : `&revision=${revision}`;
    return this.request(
      `/v1/notebooks/${notebookId}/nodes/${nodeId}/evidence?branch=${branchId}${suffix}`,
    );
  }

  /** Mark a note local-only: withheld from every export, never worker-editable. */
  async protectNote(notebookId: string, nodeId: string, branchId: string,
                    reason: string): Promise<{ protected: boolean; reason: string }> {
    return this.request(
      `/v1/notebooks/${notebookId}/nodes/${nodeId}/protection`,
      { method: "POST", body: JSON.stringify({ schema_version: 1, branch_id: branchId,
                                               reason }) },
      { mutation: true },
    );
  }

  async sources(notebookId: string): Promise<{
    items: Array<{ source_id: string; revision: number; title: string; origin: string;
                   rights: string; synthetic: boolean; jurisdiction: string | null;
                   digest: string; passage_count: number; captured_at: string }>;
  }> {
    return this.request(`/v1/notebooks/${notebookId}/sources`);
  }

  async search(notebookId: string, query: string): Promise<{
    items: Array<{ passage_id: string; source_id: string; title: string; quote: string;
                   locator: unknown; matched_terms: string[]; synthetic: boolean }>;
  }> {
    return this.request(
      `/v1/notebooks/${notebookId}/search?q=${encodeURIComponent(query)}`,
    );
  }

  // -- discovery -----------------------------------------------------------
  /**
   * The stored coverage log, or `status: "empty"` when no run has happened.
   *
   * A read, deliberately: opening the screen must not retrieve anything, so a
   * reader cannot accidentally cause a fetch by looking.
   */
  async discovery(notebookId: string): Promise<{
    schema_version: number;
    status: "ok" | "empty";
    run_id?: string;
    topic?: string;
    mode?: string;
    provider?: { name: string; live: boolean; note: string };
    counts?: { planned_questions: number; results_seen: number; sources_imported: number;
               gaps: number; egress_attempts: number };
    questions?: Array<{ question: string; why: string;
                        results: Array<{ url: string; title: string; snippet: string;
                                         rank: number }> }>;
    sources?: Array<{ source_id: string; revision: number; url: string; title: string;
                      question: string; rights: string; jurisdiction: string | null;
                      digest: string; reachability: string; reachable: boolean;
                      passage_count: number; limitations: string[];
                      captured_at: string; created: boolean }>;
    gaps?: Array<{ url: string; reason: string; label: string; detail: string;
                   question: string | null; recorded_at: string }>;
    limitations?: string[];
    log: { source_id: string; revision: number; title: string; stored_at: string } | null;
  }> {
    return this.request(`/v1/notebooks/${notebookId}/discovery`);
  }

  /**
   * Run one bounded discovery. `mode` is omitted on purpose: the server's default
   * is `local_only`, the mode that makes no outbound request, and a screen that
   * silently asked for the network would be asking the wrong question.
   */
  async runDiscovery(notebookId: string, input: {
    topic: string;
    denied_origins?: string[];
    max_results?: number;
  }): Promise<{
    schema_version: number;
    run_id: string;
    topic: string;
    mode: string;
    started_at: string;
    finished_at: string;
    provider: { name: string; live: boolean; note: string };
    counts: { planned_questions: number; results_seen: number; sources_imported: number;
              gaps: number; egress_attempts: number };
    questions: Array<{ question: string; why: string;
                       results: Array<{ url: string; title: string; snippet: string;
                                        rank: number }> }>;
    sources: Array<{ source_id: string; revision: number; url: string; title: string;
                     question: string; rights: string; jurisdiction: string | null;
                     digest: string; reachability: string; reachable: boolean;
                     passage_count: number; limitations: string[];
                     captured_at: string; created: boolean }>;
    gaps: Array<{ url: string; reason: string; label: string; detail: string;
                  question: string | null; recorded_at: string }>;
    limitations: string[];
  }> {
    return this.request(
      `/v1/notebooks/${notebookId}/discovery`,
      { method: "POST", body: JSON.stringify({ schema_version: 1, ...input }) },
      { mutation: true },
    );
  }

  // -- frontier ------------------------------------------------------------
  /**
   * The ranked queue, the parked questions and the decision trace, in one read.
   *
   * One call rather than three so a caller cannot be shown a ranking with the
   * parked questions omitted: a frontier that hides what it cannot pursue reads
   * as a frontier with nothing to say.
   */
  async frontier(notebookId: string): Promise<Record<string, unknown>> {
    return this.request(`/v1/notebooks/${notebookId}/frontier`);
  }

  /**
   * Run one frontier pass in the given mode. The server decides whether that is
   * a hold, a proposal or a dispatch, and records the stop reason either way.
   */
  async runFrontier(notebookId: string, body: {
    branch_id: string;
    mode: "manual" | "collaborative" | "bounded_autonomous";
    budget?: { max_dispatches: number; max_cost_microusd: number };
    approver?: string | null;
  }): Promise<Record<string, unknown>> {
    return this.request(
      `/v1/notebooks/${notebookId}/frontier/run`,
      { method: "POST", body: JSON.stringify({ schema_version: 1, ...body }) },
      { mutation: true },
    );
  }

  async branches(notebookId: string): Promise<{
    items: Array<{ branch_id: string; name: string; parent_branch_id: string | null;
                   base_seq: number | null }>;
  }> {
    return this.request(`/v1/notebooks/${notebookId}/branches`);
  }

  // -- experiments ----------------------------------------------------------
  /**
   * The committed field-experiment cases, with each one's lifecycle and gate.
   *
   * One read, because a state without the gate that funded it — or without the trace
   * that produced it — is half a finding. Nothing here has a POST: the tracked record
   * is a value the server simulates locally over synthetic readings, so the screen is
   * a reader rather than an editor, and a route that could mutate one would be the
   * first place the "local only" clause stopped being true.
   */
  async experiments(): Promise<ExperimentList> {
    return this.request(`/v1/experiments`);
  }

  async experiment(caseId: string): Promise<ExperimentCard> {
    return this.request(`/v1/experiments/${encodeURIComponent(caseId)}`);
  }

  async experimentLifecycle(caseId: string): Promise<ExperimentLifecycle> {
    return this.request(`/v1/experiments/${encodeURIComponent(caseId)}/lifecycle`);
  }

  // -- scenarios ------------------------------------------------------------
  /**
   * The scenario objects a branch holds. A scenario is an ordinary notebook node
   * (`node_type: "simulation"`), so this is a filtered read rather than a second
   * store: the same object forks, conflicts and replays like every other node.
   */
  async scenarios(notebookId: string, branch?: string): Promise<{
    branch_id: string;
    items: Array<{
      node_id: string;
      case_id: string;
      revision: number;
      usable: boolean;
      refused?: string;
      view?: ScenarioView;
    }>;
  }> {
    const query = branch ? `?branch=${encodeURIComponent(branch)}` : "";
    return this.request(`/v1/notebooks/${notebookId}/scenarios${query}`);
  }

  /** Declare the scenario from the committed case file. Observations come from it. */
  async createScenario(
    notebookId: string,
    body: { case_id: string; branch_id?: string; node_id?: string },
  ): Promise<{ node_id: string; case_id: string; seq: number }> {
    return this.request(
      `/v1/notebooks/${notebookId}/scenarios`,
      { method: "POST", body: JSON.stringify(body) },
      { mutation: true },
    );
  }

  /**
   * Fork the branch and write the fork's overrides in one transaction.
   * A fork that exists without its overrides would be a branch that disagrees
   * with nothing, so the two are never observable apart.
   */
  async forkScenario(
    notebookId: string,
    nodeId: string,
    body: {
      name: string;
      new_branch_id: string;
      branch_id?: string;
      overrides: Record<
        string,
        { value: string; based_on_revision: number; rationale: string }
      >;
    },
  ): Promise<{ new_branch_id: string; seq: number; overrides: ScenarioOverride[] }> {
    return this.request(
      `/v1/notebooks/${notebookId}/scenarios/${nodeId}/fork`,
      { method: "POST", body: JSON.stringify(body) },
      { mutation: true },
    );
  }

  /**
   * Override one input on one branch. `expected_revision` is the scenario
   * revision this edit was written against; a stale one is refused with 409
   * `revision_conflict` rather than overwriting a newer value.
   */
  async overrideScenarioInput(
    notebookId: string,
    nodeId: string,
    body: {
      branch_id: string;
      input_id: string;
      value: string;
      based_on_revision: number;
      rationale: string;
      expected_revision: number;
    },
  ): Promise<{ seq: number; overrides: ScenarioOverride[] }> {
    return this.request(
      `/v1/notebooks/${notebookId}/scenarios/${nodeId}/override`,
      { method: "POST", body: JSON.stringify(body) },
      { mutation: true },
    );
  }

  /** Price two branches of one scenario and report exactly what differs. */
  async compareScenarios(
    notebookId: string,
    left: string,
    right: string,
    node?: string,
  ): Promise<ScenarioComparison> {
    const query = new URLSearchParams({ left, right });
    if (node) query.set("node", node);
    return this.request(
      `/v1/notebooks/${notebookId}/scenarios/compare?${query.toString()}`,
    );
  }

  // -- debate --------------------------------------------------------------
  /**
   * Resolve a set of objections against one claim revision. Reads only.
   *
   * A debate writes nothing: the decision about it is a separate, deliberate act
   * through `acceptRevision`/`declineRevision`, and keeping them apart is what
   * lets a reader see the proposal before anything moves.
   */
  async debate(notebookId: string, body: Record<string, unknown>):
    Promise<DebateRecord> {
    return this.request(
      `/v1/notebooks/${notebookId}/debate`,
      { method: "POST", body: JSON.stringify(body) },
    );
  }

  /** Accept the conditional revision. One command: propose, then accept. */
  async acceptRevision(notebookId: string, debateId: string,
                       body: Record<string, unknown>): Promise<DebateDecision> {
    return this.request(
      `/v1/notebooks/${notebookId}/debate/${debateId}/accept`,
      { method: "POST", body: JSON.stringify(body) },
      { mutation: true },
    );
  }

  /** Decline it. The claim is untouched; the proposal is recorded as rejected. */
  async declineRevision(notebookId: string, debateId: string,
                        body: Record<string, unknown>): Promise<DebateDecision> {
    return this.request(
      `/v1/notebooks/${notebookId}/debate/${debateId}/decline`,
      { method: "POST", body: JSON.stringify(body) },
      { mutation: true },
    );
  }

  /**
   * Fork a branch. A fork is how you keep two versions of an investigation, so the
   * caller supplies the new id: that makes the operation idempotent and lets the
   * optimistic UI know what to look for.
   */
  async forkBranch(notebookId: string, body: {
    branch_id: string;
    new_branch_id: string;
    name: string;
    base_seq: number;
    command_id: string;
  }): Promise<{ new_branch_id: string; seq?: number }> {
    // `mutation: true` is what attaches the CSRF token; without it the server
    // refuses with 403 "Missing mutation token" and the fork silently never happens.
    return this.request(
      `/v1/notebooks/${notebookId}/branches`,
      { method: "POST", body: JSON.stringify(body) },
      { mutation: true },
    );
  }

  async compareBranches(notebookId: string, left: string, right: string): Promise<{
    only_left: string[];
    only_right: string[];
    changed: Array<{
      node_id: string; left_title: string; right_title: string;
      left_body: string; right_body: string;
      left_revision: number; right_revision: number;
    }>;
    identical: boolean;
  }> {
    return this.request(
      `/v1/notebooks/${notebookId}/compare?left=${left}&right=${right}`,
    );
  }

  async history(notebookId: string, params: {
    branch?: string; node?: string; limit?: number;
  } = {}): Promise<{
    items: Array<{ object_id: string; revision: number; title: string;
                   actor_kind: string; reason: string; seq: number;
                   epistemic_status: string | null; recorded_at: string;
                   /** The command that produced the revision; undo takes this id. */
                   command_id: string | null }>;
  }> {
    const query = new URLSearchParams();
    if (params.branch) query.set("branch", params.branch);
    if (params.node) query.set("node", params.node);
    if (params.limit) query.set("limit", String(params.limit));
    const suffix = query.toString();
    return this.request(`/v1/notebooks/${notebookId}/history${suffix ? `?${suffix}` : ""}`);
  }

  async capabilities(): Promise<Record<string, unknown>> {
    return this.request("/v1/capabilities");
  }

  // -- export / import -----------------------------------------------------
  /**
   * Download one notebook whole. Returns an object URL plus the filename the
   * server chose, so the screen can trigger a real browser download instead of
   * opening a JSON document in a tab.
   */
  async downloadArchive(notebookId: string): Promise<{
    blob: Blob;
    filename: string;
    contentSha256: string | null;
    archiveVersion: string | null;
  }> {
    const response = await fetch(
      `${this.base}/v1/notebooks/${notebookId}/export`,
      { credentials: "same-origin" },
    );
    if (!response.ok) {
      const text = await response.text();
      const body = text ? (JSON.parse(text) as Record<string, unknown>) : {};
      throw new ApiError(
        response.status,
        (body.code as string) ?? "unavailable",
        (body.message as string) ?? response.statusText,
        body,
      );
    }
    const disposition = response.headers.get("Content-Disposition") ?? "";
    const match = disposition.match(/filename="([^"]+)"/);
    return {
      blob: await response.blob(),
      filename: match?.[1] ?? `${notebookId.slice(0, 8)}.axiom.json`,
      contentSha256: response.headers.get("X-Axiom-Content-Sha256"),
      archiveVersion: response.headers.get("X-Axiom-Archive-Version"),
    };
  }

  /**
   * Import an archive. 201 means restored, 200 means it was already here — the
   * report is the same shape either way and says which in `imported`.
   */
  async importArchive(archive: unknown): Promise<ImportReport> {
    return this.request<ImportReport>(
      "/v1/notebooks/import",
      { method: "POST", body: JSON.stringify(archive) },
      { mutation: true },
    );
  }

  async decisions(): Promise<DecisionRelease> {
    return this.request("/v1/decisions");
  }

  async decision(caseId: string): Promise<DecisionCase> {
    return this.request(`/v1/decisions/${encodeURIComponent(caseId)}`);
  }

  /**
   * Record the person's decision. The server writes `propose_revision` +
   * `accept_proposal` / `reject_proposal` in one command, so the conclusion moves
   * only for an accept and a decline leaves the head byte-identical.
   */
  async decide(
    notebookId: string,
    caseId: string,
    input: { decision: "accept" | "reject"; by: string; because?: string },
  ): Promise<DecisionOutcome> {
    return this.request(
      `/v1/notebooks/${notebookId}/decisions/${encodeURIComponent(caseId)}`,
      { method: "POST", body: JSON.stringify(input) },
      { mutation: true },
    );
  }

  async signOut(): Promise<void> {
    await this.request("/v1/session/sign-out", { method: "POST" }, { mutation: true });
    this.csrf = null;
  }
}

export const uuid = (): string => crypto.randomUUID();
