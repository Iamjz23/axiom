import type { Intent, IntentFields } from "../domain/intent";
import type { GraphPayload } from "../domain/snapshot";
import type { StudioMeta } from "../domain/studio";
import type { GhostInput } from "../domain/synthesis";
import type { OutcomeSearchResult } from "../domain/outcomeSearch";
import type { DrawerRival, DrawerWithdrawal, ReviewDrawerView } from "../domain/reviewDrawer";
import type {
  DestinationProofInput,
  FieldCohort,
  FieldDenominators,
  FirstDayInput,
  TransferInput,
  UseDecisionInput,
  FieldEnrolment,
  FieldInterview,
  FieldOverview,
  InterviewAccount,
  UsabilitySession,
} from "../domain/fieldRecords";

export type BlueprintSummary = { id: string; title: string; mode: string };
export type SourceSummary = {
  id: string;
  title: string;
  source_key: string;
  author: string | null;
  source_type: string;
  captured_at: string;
  as_of: string | null;
  url: string | null;
  sha256: string;
  share_scope: string;
  version: number;
  /** DATA-3 collection context; null means the author did not state it. */
  purpose?: string | null;
  region?: string | null;
  applicable_period?: string | null;
  owner_role?: string | null;
  refresh_policy?: string | null;
};
export type SourceDetail = SourceSummary & { text: string };
/**
 * One reference in a decision run's evidence manifest (M1.3). The server resolves
 * every entry against its own records, stores ITS list, and refuses an unknown id
 * (404 `evidence_not_found`), a wrong version (409 `evidence_version_mismatch`) or
 * a record that moved since it was displayed (409 `evidence_stale`).
 */
export type EvidenceEntryIn =
  | { kind: "source"; id: string; version: number; sha256?: string }
  | { kind: "field_log"; id: string; sha256?: string }
  | { kind: "evidence_card"; id: string };
export type Branch = {
  id: string;
  blueprint_id: string;
  name: string;
  parent_id: string | null;
  parent_rev: number | null;
  rev: number;
  graph: GraphPayload;
};
export type BranchMeta = { id: string; name: string; parent_id: string | null; rev: number };
export type SynthesisInfo = {
  branch_id: string; base_rev: number;
  parent_id: string | null; parent_rev: number | null;
  synthesis: GhostInput | null; stale: boolean;
};
export type BlueprintListItem = BlueprintSummary & { branches: BranchMeta[] };
export type BlueprintDetail = {
  blueprint: BlueprintSummary;
  branches: BranchMeta[];
  sources: SourceSummary[];
  private_logs: number;
};
export type StatePayload = {
  blueprint: BlueprintSummary | null;
  branch: Branch | null;
  sources: SourceSummary[];
  private_logs: number;
};
export type FieldLog = {
  id: string;
  branch_id: string;
  branch_rev: number;
  node_id: string;
  input_key: string | null;
  source_id: string | null;
  observed_at: string;
  contact_role: string | null;
  question_id: string | null;
  source_type: string;
  sample_scope: string;
  observation: string;
  value_text: string | null;
  unit: string | null;
  numerator: number | null;
  denominator: number | null;
  verdict: "supported" | "contradicted" | "unresolved";
  share_scope: string;
};
export type LocateResult = {
  status: "matched" | "missing" | "ambiguous";
  source_id: string;
  source_sha256: string;
  span?: { start: number; end: number };
  context: { prefix: string; match: string; suffix: string } | null;
};
export type DrillAttempt = {
  id: string;
  branch_id: string;
  branch_rev: number;
  node_id: string;
  source_id: string | null;
  phase: "mechanism" | "transfer";
  family: string;
  variant_id: string;
  input_fingerprint: string;
  answers: Array<string | number>;
  score: number;
  assisted: boolean;
  /** Handbook 8: confidence and reason, captured before the answer was shown. */
  confidence: "guess" | "unsure" | "fairly" | "certain" | null;
  practice_case_id: string | null;
  explanation: string | null;
  created_at: string;
};

export type ImportMapping = {
  case_key: string;
  currency: string;
  quantity?: string | null;
  unit_price?: string | null;
  activity?: string | null;
  /** Handbook 4 line 191: the parent object a case belongs to. */
  parent_key?: string | null;
  /** Handbook 4: the actor a row names; an empty cell stays empty. */
  role?: string | null;
  timestamp?: string | null;
  time_format?: string | null;
  time_zone?: string | null;
  locale?: string;
  delimiter?: string;
  /**
   * DATA-1/DATA-3 (W7a): the stable item a cancellation reverses, the object
   * columns one row names (column -> object type), and the shared-event grain.
   * These three travel only to the depth routes; the ordinary preview/commit
   * routes refuse them as unknown keys.
   */
  item_key?: string | null;
  object_keys?: Record<string, string>;
  grain?: string | null;
};

/** One parsed record: the same representation the preview, reader and trace use. */
export type ImportRowFact = {
  ordinal: number;
  line_start: number;
  line_end: number;
  locator: string;
  case_key: string | null;
  raw: Record<string, string>;
  normalized: {
    quantity: number | null;
    unit_price_minor: number | null;
    recorded_at: string | null;
    activity: string | null;
    role: string | null;
    parent_key: string | null;
    item_key: string | null;
    grain_key: string | null;
    objects: Array<{ object_type: string; object_key: string }>;
  };
  disposition: string;
  stored_disposition: string;
  purpose: "trace" | "trace_only";
  reasons: string[];
  uses: { finances: boolean; chronology: boolean; role: boolean };
  bases: { zone: string; role: string };
  duplicate_of: number | null;
  cancellation: {
    status: string | null;
    of_ordinal: number | null;
    of_case: string | null;
    units: number;
  } | null;
  reversed_units: number;
  second_sale: boolean;
  source: {
    version: number;
    digest: string | null;
    mapping_version: string | null;
    currency: string | null;
    locale: string;
    time_zone: string | null;
  };
  event?: { id: string; stored_disposition: string; purpose: string } | null;
};

/** Exactly one disposition per record; the counts always add up to records. */
export type ImportDispositions = {
  eligible: number;
  late: number;
  duplicate: number;
  ambiguous: number;
  cancellation: number;
  unknown: number;
  quarantined: number;
  excluded: number;
};

export type ImportTotals = {
  records: number;
  rows: number;
  imported: number;
  excluded: number;
  cancellations: number;
  quarantined: number;
  late: number;
  duplicate: number;
  ambiguous: number;
  unknown: number;
  reversals: number;
  unresolved_cancellations: number;
  second_sales: number;
  netted_units: number;
  netted_minor: number;
};

/** Whether money in this currency may be compared, and the named reason. */
export type ImportMonetary = {
  currency: string;
  source_currency_visible: boolean;
  comparison_allowed: boolean;
  policy: string;
  tested: boolean;
  reason: string;
};

/** The immutable source a preview would freeze and a receipt did freeze. */
export type ImportSourceFacts = {
  version: number;
  digest: string;
  mapping_version: string;
  currency: string;
  locale: string;
  delimiter: string;
  time_zone: string | null;
  time_format: string | null;
  /** The effective grain column, and whether the file declared it. */
  grain: { column: string; declared: boolean };
  item_key: string | null;
  object_columns: Record<string, string>;
};

export type ImportQuestion = {
  code: string;
  message: string;
  case_key: string | null;
  line: number | null;
};

export type ImportCancellation = {
  ordinal: number;
  line: number;
  case_key: string;
  status: string | null;
  of_ordinal: number | null;
  of_case: string | null;
  units: number;
  amount_minor: number;
};

export type ImportCancellations = {
  records: number;
  reversals: number;
  second_sale: number;
  unresolved: number;
  netted_units: number;
  netted_minor: number;
  currency: string;
  items: ImportCancellation[];
};

export type ImportReconciliation = {
  ok: boolean;
  checks: Array<{ name: string; expected: unknown; actual: unknown; ok: boolean }>;
  differences: string[];
  trace_events: number;
  events_by_disposition: { eligible: number; quarantined: number; cancellation: number };
  basis: string;
};

export type ImportCase = {
  key: string;
  lines: number;
  units: number;
  value_minor: number;
  first_row: number;
  last_row: number;
  has_cancellation: boolean;
  activities: string[];
};

export type ImportPreview = {
  fingerprint: string;
  preview_fingerprint: string;
  mapping: ImportMapping;
  detected: Record<string, string>;
  totals: ImportTotals;
  cohort: {
    cases: number;
    cancellation_cases: number;
    units: number;
    value_minor: number;
    currency: string;
    /** Decimal places the minor units are scaled by (W9-R2). */
    price_exponent?: number;
    case_keys: string[];
  };
  cases: ImportCase[];
  problems: Array<{ row: number; reason: string; code: string; ordinal?: number | null; end_line?: number | null; case_key?: string | null }>;
  warnings: string[];
  /** DATA-1/DATA-2/DATA-3 depth, all read from the same parse. */
  rows?: ImportRowFact[];
  dispositions?: ImportDispositions;
  source?: ImportSourceFacts;
  monetary?: ImportMonetary;
  capacity?: Record<string, unknown>;
  cancellations?: ImportCancellations;
  questions?: ImportQuestion[];
  objects?: Record<string, { links: number; distinct: number }>;
};

export type ObservedSequences = {
  import_id: string | null;
  cases: number;
  known_order_cases: number;
  missing_order_cases: number;
  missing_order_case_keys: string[];
  single_event_cases: number;
  single_event_case_keys: string[];
  edges: Array<{ from: string; to: string; count: number; cases: string[] }>;
  statement: string;
  basis: string;
};

/** The observed trace for one imported case, as the server stored it. */
export type ImportTrace = {
  case_key: string;
  events: Array<{
    id: string;
    import_id: string;
    case_key: string;
    event_identity: string;
    activity: string;
    recorded_at: string | null;
    lifecycle: string;
    role: string | null;
    row_locator: string;
    /** R5-1: the physical line range and record ordinal; null on older events. */
    line_start?: number | null;
    line_end?: number | null;
    record_ordinal?: number | null;
    /**
     * R6-1: "physical" when a line range is known (stored, or recovered from the stored
     * source); "record_count" when it could not be, so the locator counts records.
     */
    line_basis?: "physical" | "record_count";
    ordering: string;
    parent_key: string | null;
    object_type: string;
  }>;
  ordering: string;
  complete: boolean;
  /** Handbook 4 line 191: the parent object and its other children. */
  parent_key: string | null;
  parent_keys: string[];
  /** One entry per sibling CASE, whatever object types it was recorded as. */
  siblings: Array<{ case_key: string; object_types: string[] }>;
};

/** A stored receipt's file, for reopening the rows a claim came from. */
export type ImportReceiptDetail = ImportReceipt & {
  source: {
    id: string;
    title: string;
    share_scope: string;
    text: string;
    captured_at: string;
    version: number;
  } | null;
};

export type ImportReceipt = {
  id: string;
  blueprint_id: string;
  fingerprint: string;
  mapping: ImportMapping;
  source_id: string;
  status: string;
  created_at: string;
  totals: { rows: number; imported: number; excluded: number; quarantined: number };
  cohort: { cases: number; units: number; value_minor: number; currency: string; price_exponent?: number };
  /** DATA-1: the source currency stays visible; a comparison may be refused. */
  source_currency?: string;
  monetary?: ImportMonetary;
  /**
   * The parsed-row depth the commit stored (present on a commit response, null
   * in the list): dispositions, cancellation links, source identity and the
   * reconciliation that proves the trace agrees with the receipt.
   */
  depth?: (ImportPreview & {
    reconciliation: ImportReconciliation;
    source: ImportSourceFacts & { id?: string; title?: string; captured_at?: string };
  }) | null;
  replayed: boolean;
  warnings?: string[];
};

/** What a second export would change against the last committed export. */
export type ImportChanges = {
  committed: false;
  writes: 0;
  baseline: {
    import_id: string;
    fingerprint: string;
    source_id: string;
    source_version: number;
    digest: string;
    mapping_version: string;
    currency: string;
  };
  candidate: { digest: string; mapping_version: string; currency: string };
  mapping_matches_stored: boolean;
  same_file: boolean;
  summary: {
    rows_before: number;
    rows_after: number;
    added: number;
    removed: number;
    corrected: number;
    unchanged: number;
    unkeyed_before: number;
    unkeyed_after: number;
  };
  added: Array<{ identity: unknown[]; row: ImportChangeRow }>;
  removed: Array<{ identity: unknown[]; row: ImportChangeRow }>;
  corrected: Array<{ identity: unknown[]; before: ImportChangeRow; after: ImportChangeRow; fields: string[] }>;
  truncated: boolean;
  money: {
    currency: string;
    price_exponent?: number;
    added_minor: number;
    removed_minor: number;
    corrected_before_minor: number;
    corrected_after_minor: number;
    corrected_change_minor: number;
    source_value_before_minor: number;
    source_value_after_minor: number;
    delta_minor: number | null;
    comparison_allowed: boolean;
    reason: string | null;
    policy: string;
  };
  warnings: string[];
  basis: string;
};

export type ImportChangeRow = {
  case_key: string;
  activity: string | null;
  locator: string;
  ordinal: number;
  disposition: string;
  quantity: number | null;
  unit_price_minor: number | null;
  role: string | null;
  objects: Array<{ object_type: string; object_key: string }>;
  changed: string[];
};

/** The parsed rows behind a committed receipt, each naming its stored event. */
export type ImportRowsPage = {
  import_id: string;
  blueprint_id: string;
  source: { id: string; version: number; digest: string | null; title: string; captured_at: string };
  mapping_version: string;
  currency: string;
  monetary: ImportMonetary;
  grain: { column: string; declared: boolean };
  dispositions: ImportDispositions;
  totals: ImportTotals;
  cohort: Record<string, unknown>;
  cancellations: ImportCancellations;
  capacity: Record<string, unknown>;
  reconciliation: ImportReconciliation;
  rows: ImportRowFact[];
  row_count: number;
  offset: number;
  limit: number;
  case_key: string | null;
};

/** A frozen comparison, including the inputs it was evaluated on (schema 5). */
export type DecisionRun = {
  id: string;
  blueprint_id: string;
  baseline_branch_id: string;
  baseline_rev: number;
  candidate_branch_id: string;
  candidate_rev: number;
  metric: string;
  engine_version: string;
  output: Record<string, unknown>;
  baseline_snapshot: Record<string, unknown> | null;
  candidate_snapshot: Record<string, unknown> | null;
  contract: Record<string, unknown> | null;
  evidence_manifest: Array<Record<string, unknown>> | null;
  case_set: number[] | null;
  input_fingerprint: string | null;
  policy_version: string | null;
  /** M1.3: computed by the server, never supplied by the caller. */
  verification_status?: "verified" | "historical_unverified" | "mismatch";
  verification?: {
    status: string;
    reason?: string;
    output_digest?: string;
    replay_digest?: string;
    runner?: string;
    engine_version?: string;
    /** "server" when the contract and case set were resolved from the saved board. */
    contract_resolution?: "server" | "caller_supplied";
    /** R1-5: "unchecked" when the freeze skipped the stale-fingerprint check. */
    stale_check?: "checked" | "unchecked";
  } | null;
  /**
   * R6-5: present only on the answer to a recheck whose differences are all in keys a
   * later runner version changed. The run's recorded status is unchanged.
   */
  recheck?: {
    outcome: "frozen_under_earlier_runner";
    recorded_runner: string | null;
    current_runner: string | null;
    differing_keys: string[];
    reason: string;
  };
  created_at: string;
};

/** One appended, reasoned correction to a preregistered field (D-43). */
export type TrialAmendment = {
  id: string;
  field: string;
  previous_value: string | null;
  new_value: string;
  reason: string;
  amended_by: string | null;
  amended_at: string;
  /**
   * R3-2: decided by the server at the moment of the amendment. True when this
   * is an authority or threshold field and an observation, measurement or
   * verdict already existed.
   */
  after_data?: boolean;
};

export type Trial = {
  id: string;
  blueprint_id: string;
  decision_run_id: string | null;
  basis: "synthetic_example" | "operator_replay" | "live_trial";
  owner_role: string;
  question: string;
  eligible: string;
  excluded: string;
  sample_rule: string;
  prediction: string;
  rival: string;
  measures: string[];
  stop_if: string;
  observed: string | null;
  operator_verdict: "pending" | "retain" | "revise" | "retire";
  next_review: string | null;
  /** Handbook 8: the controls a live trial agrees before it starts. */
  approver: string | null;
  stopper: string | null;
  period: string | null;
  exception_handling: string | null;
  rollback: string | null;
  /** M6.1 preregistration; null on a rehearsal that has not frozen them. */
  threshold?: string | null;
  baseline?: string | null;
  comparison_method?: string | null;
  schedule?: string | null;
  data_custodian?: string | null;
  shifted_burden?: string | null;
  controls_complete: boolean;
  preregistered?: boolean;
  /** R5-10: the verification status of the frozen run this trial compares against. */
  decision_run_status?: "verified" | "historical_unverified" | "mismatch" | null;
  /** True when the trial names a run that is not replay-verified. */
  preregistered_on_unverified_run?: boolean;
  /**
   * R2-2: the preregistered fields above (`approver`, `next_review`, `threshold`
   * and the rest) are the values IN FORCE: the latest amendment, else the
   * original. The values the trial was declared with stay here.
   */
  original_values?: Record<string, string | null>;
  /** The fields that have at least one amendment. */
  amended_fields?: string[];
  /** R3-2: authority and threshold fields amended after data or a verdict existed. */
  amended_after_data?: string[];
  /** Dated corrections, oldest first; the original and every earlier value stay. */
  amendments?: TrialAmendment[];
  effective_preregistration?: Record<string, string>;
  preregistration_frozen?: boolean;
  created_at: string;
  updated_at: string;
  /** Every observation, oldest first: a correction never erases its predecessor. */
  observations?: Array<{
    id: string;
    observed: string | null;
    operator_verdict: "pending" | "retain" | "revise" | "retire";
    /** M6.2: failure, inconclusive, stopped, corrected, verified or disputed. */
    status?:
      | "pending"
      | "failure"
      | "inconclusive"
      | "stopped"
      | "corrected"
      | "verified"
      | "disputed";
    measurements?: Array<{
      name: string;
      value: number | string | null;
      unit: string | null;
      denominator: string | null;
    }>;
    provenance?: Array<{
      source_id?: string;
      title?: string;
      version?: number;
      share_scope?: string;
      stale?: boolean;
      newer_version?: number;
      source_available?: boolean;
      kind?: string;
      label?: string;
    }>;
    recorded_by?: string | null;
    reviewer?: string | null;
    reviewed_at?: string | null;
    review_note?: string | null;
    supersedes?: string | null;
    version?: number;
    recorded_at: string;
    /** PROOF-2: an untyped, unattributed text kept verbatim; its amount is unresolved. */
    historical_report?: boolean;
    amount_state?: "unresolved" | null;
  }>;
};

export type ProtocolSession = {
  id: string;
  blueprint_id: string;
  branch_id: string | null;
  session_id: string;
  version: number;
  answers: Record<string, string>;
  marks: Record<string, boolean>;
  notes: Record<string, string>;
  unanswered: string;
  next_evidence: string;
  outcome: string;
  record: Record<string, unknown> | null;
  record_stale: boolean;
  record_digest: string | null;
  rubric_version: string;
  /** Schema 36: one draft per case; the typed practice context. */
  case_key?: string;
  decision_run_id?: string | null;
  practice?: ProtocolPracticeRecord;
  /** UX-09: the draft's practice context, its state and its autosave stamp. */
  draft_state?: "open" | "cancelled";
  context?: ProtocolContext;
  autosaved_at?: string | null;
  autosave?: "saved" | "not_autosaved" | "cancelled";
  created_at: string;
  updated_at: string;
};

/**
 * The practice context as the server returns it. `typed` is false for a row written
 * before schema 36, whose values were read from its legacy `__practice` answers key.
 */
export type ProtocolPracticeRecord = {
  typed: boolean;
  observer: string;
  started_at: string | null;
  active_ms: number;
  assistance: string[];
  evidence: Array<{ source_id: string; version: number | null; title: string }>;
};

export type ProtocolReviewerRole = "self" | "operator" | "independent" | "practitioner";
export type ProtocolConsent = "granted" | "not_granted" | "not_recorded";
export type ProtocolVisibility = "private" | "shareable" | "unknown";

/** The keys the API accepts on a draft's context (api/axiom/protocol.py CONTEXT_KEYS). */
export type ProtocolContext = {
  reviewer_role?: ProtocolReviewerRole;
  observed_at?: string;
  consent?: ProtocolConsent;
  evidence_visibility?: ProtocolVisibility;
  case_key?: string;
  decision_run_id?: string | null;
};

/** One finalized, dated, append-only protocol assessment (UX-09). */
export type ProtocolAssessment = {
  id: string;
  blueprint_id: string;
  protocol_session_id: string;
  session_id: string;
  branch_id: string | null;
  branch_revision: number | null;
  decision_run_id: string | null;
  case_key: string;
  reviewer_role: ProtocolReviewerRole;
  observed_at: string;
  prompts: string[];
  rubric_version: string;
  consent: ProtocolConsent;
  evidence_visibility: ProtocolVisibility;
  answers: Record<string, string>;
  marks: Record<string, boolean>;
  notes: Record<string, string>;
  unanswered: string;
  next_evidence: string;
  outcome: string;
  record: Record<string, unknown>;
  record_digest: string | null;
  practice?: ProtocolPracticeRecord;
  supersedes_id: string | null;
  superseded_by: string | null;
  current: boolean;
  request_key: string | null;
  recorded_by: string | null;
  recorded_at: string;
  trial_ids: string[];
};

export type ProtocolTrialLink = {
  id: string;
  protocol_assessment_id: string;
  trial_id: string;
  practice_context: Record<string, unknown>;
  joined_by: string | null;
  joined_at: string;
};

export type AssessorDecisionRecord = {
  id: string;
  assessment_version: number;
  assessor: string;
  assessor_ref: string | null;
  decision: "accepted" | "revised" | "rejected" | "inconclusive";
  note: string | null;
  independence: "checked" | "learner_unrecorded";
  supersedes_decision_id: string | null;
  recorded_at: string;
};

export type Assessment = {
  id: string;
  blueprint_id: string;
  branch_id: string | null;
  session_id: string;
  case_key: string;
  question: string;
  answer: string;
  /** The first answer and score, unchanged by a later amendment. */
  first_answer?: string | null;
  first_score?: number | null;
  answer_label: string | null;
  outcome_selected: string | null;
  score: number | null;
  binding_correct: boolean;
  rubric_version: string;
  rubric_criteria: string[];
  revision: number;
  help_used: string[];
  follow_up: "pending" | "returned" | "expired" | "absent";
  assessor: string | null;
  assessor_decision: "accepted" | "revised" | "rejected" | "inconclusive" | null;
  assessor_note: string | null;
  assessor_at: string | null;
  /** D-46: who answered; null when the learner was not recorded. */
  learner?: string | null;
  /** When the answer was given, if that was before it was typed in; the server prefers it to created_at. */
  observed_at?: string | null;
  /** Every independent decision, oldest first; the last one stands. */
  decisions?: AssessorDecisionRecord[];
  created_at: string;
  updated_at: string;
};

export type ActionResult = {
  outcome?: string;
  request_id: string;
  branch_id: string;
  base_rev: number;
  origin: "fixture" | "template" | "live";
  payload: Record<string, unknown>;
  warnings: string[];
};

/** AI-1: one inspectable contract, exactly as GET /api/skills serves it. */
export type SkillContract = {
  skill_id: string;
  title: string;
  summary: string;
  version: string;
  owner: string;
  input_schema: Record<string, unknown>;
  permission_scope: {
    envelope: string;
    sends: string[];
    withholds: string[];
    mutates_branch: boolean;
    max_excerpts: number;
    max_excerpt_chars: number;
    budget: string;
  };
  allowed_outcomes: string[];
  rubric: string[];
  reason: { node: string; evidence: string; ids: string[] };
  test_cases: Array<{ id: string; module: string; test: string }>;
};

export type SkillRegistry = {
  registry_version: string;
  registry_digest: string;
  skills: SkillContract[];
};

/** D-72: one candidate answer, its stated prior and what it would swing. */
export type FrictionCandidateOutcome = {
  outcome: string;
  /** Optional: deferred until evidence supports an estimate. All outcomes state one, or none. */
  probability_bps?: number | null;
  decision_swing_cents?: number | null;
  /** How this answer changes the next action. */
  changes_next_action?: string | null;
};

export type FrictionCostCategory =
  | "avoidable_rework"
  | "waiting"
  | "unserved_demand"
  | "compliance_hold"
  | "discretionary_preference";

/** D-72: the ranked purchase. `rank` and the cents are computed by the server. */
export type FrictionPurchase = {
  rank: number;
  question: string;
  answerer: string;
  evidence_cost_minutes: number;
  evidence_cost_cents: number;
  loaded_rate_cents_per_hour: number;
  candidate_outcomes: FrictionCandidateOutcome[];
  next_action: string;
  probability_status?: "stated" | "deferred";
  probability_note?: string;
  /** Null when the probabilities are deferred: nothing is guessed. */
  expected_value_cents: number | null;
};

/** D-72: one of the three ways to remove the friction, with its operating facts. */
export type FrictionAlternative = {
  kind: "upstream_artifact" | "human_routing" | "ai_assisted";
  title: string;
  summary: string;
  trigger: string;
  owner: string;
  handoff: string;
  resource: string;
  /** Always "assumption": the generator cannot know a team's staff, budget or tooling. */
  resource_status?: string;
  unknowns?: string[];
};

/** D-72: the stored packet - the record, its ranked purchases and the three alternatives. */
export type FrictionPacket = {
  id: string;
  blueprint_id: string;
  permitted_by: string;
  created_at: string;
  friction: {
    actor: string;
    case: string;
    task: string;
    consequence: string;
    who_paid: string;
    source_version: string;
    event_time: string;
    observation_type: "observed" | "reported" | "assumed" | "measured";
    possible_rival: string;
    cost_category?: FrictionCostCategory | null;
    observed_numerator?: number | null;
    observed_denominator?: number | null;
    observed_period?: string | null;
    incident_ref?: string | null;
    incident_kind?: "buyer" | "incident" | null;
  };
  /** References legacy sensitivity ranks; the server does not infer release rights. */
  decision_order?: {
    version: "decision-order/1";
    authority_first: boolean;
    entries: Array<{
      legacy_rank: number;
      reason: "different_actions" | "same_action" | "incomplete_actions" | "not_enough_outcomes";
    }>;
  };
  information_purchases: FrictionPurchase[];
  alternatives: FrictionAlternative[];
  human_steps: string[];
  /** What the record does not yet say, listed rather than guessed. */
  gaps?: string[];
};

/** Mentions counted apart from independent incidents: repeats of one buyer or incident count once. */
export type FrictionDemand = {
  mentions: number;
  independent_incidents: number;
  unlinked_mentions: number;
  linked_incidents: Array<{ kind: string; ref: string; mentions: number }>;
  linked_incidents_by_cost_category: Record<string, number>;
  note: string;
};

export type FrictionRecordInput = {
  actor: string;
  case_ref: string;
  task: string;
  consequence: string;
  paid_by: string;
  source_version: string;
  observed_on: string;
  observation_type: "observed" | "reported" | "assumed" | "measured";
  rival: string;
  permitted_by: string;
  cost_category?: FrictionCostCategory;
  observed_numerator?: number;
  observed_denominator?: number;
  observed_period?: string;
  incident_ref?: string;
  incident_kind?: "buyer" | "incident";
  purchases: Array<{
    question?: string;
    answerer: string;
    evidence_cost_minutes: number;
    loaded_rate_cents_per_hour?: number;
    candidate_outcomes: FrictionCandidateOutcome[];
    next_action: string;
  }>;
};

export class ApiError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly body: Record<string, unknown> = {},
  ) {
    super(message);
    this.name = "ApiError";
  }
}

/**
 * The DATA-1/DATA-3 additions (item identity, object columns, grain) are served
 * by the depth routes; the ordinary preview/commit routes refuse them as unknown
 * keys. The request follows the mapping's own content.
 */
function objectGrainMapping(mapping: ImportMapping): boolean {
  return Boolean(
    mapping.item_key ||
      mapping.grain ||
      (mapping.object_keys && Object.keys(mapping.object_keys).length > 0),
  );
}

export async function request<T>(path: string, init: RequestInit = {}): Promise<T> {
  const headers = new Headers(init.headers);
  // A Blob body (a staged file) carries its own content type; everything else
  // in this client speaks JSON.
  if (init.body && !(init.body instanceof Blob) && !headers.has("Content-Type")) {
    headers.set("Content-Type", "application/json");
  }
  // One local operator: a stale cached list after a delete is a lie, so never
  // let the browser answer an API read from its cache.
  const response = await fetch(path, {
    cache: "no-store",
    ...init,
    headers,
    credentials: "same-origin",
  });
  const text = await response.text();
  let body: Record<string, unknown> = {};
  if (text) {
    try {
      body = JSON.parse(text) as Record<string, unknown>;
    } catch {
      body = { message: text.slice(0, 200) };
    }
  }
  if (!response.ok) {
    // Even a null error payload remains a refusal, not a lost acknowledgement.
    if (!body || typeof body !== "object" || Array.isArray(body)) body = {};
    const detail = Array.isArray(body.detail) ? body.detail : [];
    const detailText = detail
      .map((item) => {
        if (!item || typeof item !== "object") return "";
        const entry = item as { loc?: unknown; msg?: unknown };
        const field = Array.isArray(entry.loc) ? entry.loc.slice(1).join(".") : "";
        const message = typeof entry.msg === "string" ? entry.msg : "";
        return [field, message].filter(Boolean).join(": ");
      })
      .filter(Boolean)
      .join("; ");
    throw new ApiError(
      response.status,
      (body.code as string) ?? (detail.length ? "validation_error" : "unavailable"),
      (body.message as string) ?? (detailText || response.statusText),
      body,
    );
  }
  return body as T;
}

export const api = {
  state: () => request<StatePayload>("/api/state"),

  // Do not parse/stringify first: duplicate keys must reach the strict validator.
  importStudio: (raw: string) =>
    request<{ blueprint: BlueprintSummary; branch_id: string; rev: number }>("/api/studio/import", {
      method: "POST", body: raw, headers: { "Content-Type": "application/json" },
    }),

  readStudio: (blueprintId: string, branchId: string, baseRev: number) =>
    request<{ meta: StudioMeta | null; ground_truth_branch_id: string | null; practice_branch_id?: string | null }>(
      `/api/blueprints/${encodeURIComponent(blueprintId)}/studio?branch_id=${encodeURIComponent(branchId)}&base_rev=${baseRev}`,
    ),

  deleteBranch: (branchId: string, baseRev: number) =>
    request<{ deleted: boolean; parent_id: string }>(
      `/api/branches/${encodeURIComponent(branchId)}?base_rev=${baseRev}`, { method: "DELETE" },
    ),

  /** AI-1: every registered skill contract, with the registry digest. */
  listSkills: () => request<SkillRegistry>("/api/skills"),

  createBlueprint: (input: {
    title: string;
    mode?: string;
    graph: GraphPayload;
    blueprint_id?: string;
    branch_id?: string;
    /** UX-01: declared with the creation, in the same transaction. */
    intent?: IntentFields;
  }) =>
    request<{ blueprint: BlueprintSummary; branch_id: string; rev: number }>("/api/blueprints", {
      method: "POST",
      body: JSON.stringify({ mode: "business", ...input }),
    }),

  /** UX-01: the stored intent, or two nulls for a board saved before it existed. */
  readIntent: (blueprintId: string) =>
    request<{ intent: Intent | null; rev: number | null }>(
      `/api/blueprints/${blueprintId}/intent`,
    ),

  saveIntent: (
    blueprintId: string,
    input: IntentFields & { base_rev: number | null },
  ) =>
    request<{ intent: Intent; rev: number }>(`/api/blueprints/${blueprintId}/intent`, {
      method: "PUT",
      body: JSON.stringify(input),
    }),

  markIntentSeen: (
    blueprintId: string,
    input: { branch_id: string; rev: number; run_id?: string | null },
  ) =>
    request<{ intent: Intent; rev: number }>(
      `/api/blueprints/${blueprintId}/intent/seen`,
      { method: "PUT", body: JSON.stringify(input) },
    ),

  readBranch: (branchId: string) => request<Branch>(`/api/branches/${branchId}`),

  readBlueprint: (blueprintId: string) =>
    request<BlueprintDetail>(`/api/blueprints/${blueprintId}`),

  renameBlueprint: (blueprintId: string, title: string) =>
    request<BlueprintSummary>(`/api/blueprints/${blueprintId}`, {
      method: "PATCH",
      body: JSON.stringify({ title }),
    }),

  deleteBlueprint: (blueprintId: string) =>
    request<{ deleted: string }>(`/api/blueprints/${blueprintId}`, {
      method: "DELETE",
    }),

  listBlueprints: () => request<{ items: BlueprintListItem[] }>("/api/blueprints"),

  saveBranch: (branchId: string, baseRev: number, graph: GraphPayload, commandId?: string) =>
    request<{ id: string; rev: number; ground_truth_branch_id?: string; replayed?: true }>(`/api/branches/${branchId}`, {
      method: "PUT",
      body: JSON.stringify({ base_rev: baseRev, graph, command_id: commandId }),
    }),

  readSynthesis: (branchId: string, rev: number) =>
    request<SynthesisInfo>(`/api/branches/${branchId}/synthesis?base_rev=${rev}`),

  forkBranch: (
    branchId: string,
    input: { child_id: string; name: string; base_rev: number; graph?: GraphPayload; synthesis?: GhostInput;
      upgrade?: "routed-week/2" | "routed-week/3" },
  ) =>
    request<Branch>(`/api/branches/${branchId}/fork`, {
      method: "POST",
      body: JSON.stringify(input),
    }),

  listSources: (blueprintId: string) =>
    request<{ items: SourceSummary[] }>(`/api/blueprints/${blueprintId}/sources`),

  addSource: (
    blueprintId: string,
    input: {
      branch_id?: string;
      base_rev?: number;
      title: string;
      text: string;
      author?: string | null;
      source_type?: string;
      captured_at?: string | null;
      as_of?: string | null;
      url?: string | null;
      share_scope?: "private" | "shareable";
      source_key?: string | null;
      source_id?: string | null;
      purpose?: string | null;
      region?: string | null;
      applicable_period?: string | null;
      owner_role?: string | null;
      refresh_policy?: string | null;
    },
  ) =>
    request<SourceSummary>(`/api/blueprints/${blueprintId}/sources`, {
      method: "POST",
      body: JSON.stringify(input),
    }),

  readSource: (sourceId: string) => request<SourceDetail>(`/api/sources/${sourceId}`),

  setSourceShare: (sourceId: string, shareScope: "private" | "shareable") =>
    request<SourceSummary>(`/api/sources/${sourceId}/share`, {
      method: "PATCH",
      body: JSON.stringify({ share_scope: shareScope }),
    }),

  locate: (sourceId: string, input: { start: number; end: number; quote: string }) =>
    request<LocateResult>(`/api/sources/${sourceId}/locate`, {
      method: "POST",
      body: JSON.stringify(input),
    }),

  previewImport: (blueprintId: string, input: { text: string; mapping: ImportMapping }) =>
    request<ImportPreview>(
      `/api/blueprints/${blueprintId}/imports/${
        objectGrainMapping(input.mapping) ? "object-preview" : "preview"
      }`,
      { method: "POST", body: JSON.stringify(input) },
    ),

  commitImport: (
    blueprintId: string,
    input: { text: string; mapping: ImportMapping; preview_fingerprint: string },
  ) =>
    request<ImportReceipt>(
      `/api/blueprints/${blueprintId}/imports${
        objectGrainMapping(input.mapping) ? "/object-commit" : ""
      }`,
      { method: "POST", body: JSON.stringify(input) },
    ),

  /** The parsed rows behind a committed receipt, each naming its stored event. */
  readImportRows: (
    blueprintId: string,
    importId: string,
    params: { case_key?: string; limit?: number; offset?: number } = {},
  ) => {
    const query = new URLSearchParams();
    if (params.case_key) query.set("case_key", params.case_key);
    if (params.limit !== undefined) query.set("limit", String(params.limit));
    if (params.offset !== undefined) query.set("offset", String(params.offset));
    const suffix = query.toString() ? `?${query.toString()}` : "";
    return request<ImportRowsPage>(
      `/api/blueprints/${blueprintId}/imports/${importId}/rows${suffix}`,
    );
  },

  /** What a second export changes against the committed one; writes nothing. */
  previewImportChanges: (blueprintId: string, input: { text: string; mapping?: ImportMapping }) =>
    request<ImportChanges>(`/api/blueprints/${blueprintId}/imports/preview-changes`, {
      method: "POST",
      body: JSON.stringify(input),
    }),

  listImports: (blueprintId: string) =>
    request<{ items: ImportReceipt[] }>(`/api/blueprints/${blueprintId}/imports`),

  /** Reopen the file a receipt came from, with the source as it was stored. */
  readImportReceipt: (blueprintId: string, importId: string) =>
    request<ImportReceiptDetail>(`/api/blueprints/${blueprintId}/imports/${importId}`),

  readSequences: (blueprintId: string, importId?: string) =>
    request<ObservedSequences>(
      `/api/blueprints/${blueprintId}/imports/sequences` +
        (importId ? `?import_id=${encodeURIComponent(importId)}` : ""),
    ),

  readImportTrace: (blueprintId: string, caseKey: string) =>
    request<ImportTrace>(
      `/api/blueprints/${blueprintId}/imports/trace/${encodeURIComponent(caseKey)}`,
    ),

  /** Stream a file to the service's bounded staging area; nothing is parsed yet. */
  stageImport: (blueprintId: string, body: Blob) =>
    request<{ id: string; bytes: number; sha256: string; state: string }>(
      `/api/blueprints/${blueprintId}/imports/stage`,
      { method: "POST", body, headers: { "content-type": "text/csv" } },
    ),

  previewStaged: (blueprintId: string, stagingId: string, mapping: ImportMapping) =>
    request<ImportPreview>(`/api/blueprints/${blueprintId}/imports/staged/${stagingId}/preview`, {
      method: "POST",
      body: JSON.stringify({ mapping }),
    }),

  commitStaged: (
    blueprintId: string,
    stagingId: string,
    input: { mapping: ImportMapping; preview_fingerprint: string },
  ) =>
    request<ImportReceipt>(
      `/api/blueprints/${blueprintId}/imports/staged/${stagingId}/commit`,
      { method: "POST", body: JSON.stringify(input) },
    ),

  cancelStaged: (blueprintId: string, stagingId: string) =>
    request<{ id: string; state: string }>(`/api/blueprints/${blueprintId}/imports/staged/${stagingId}`, {
      method: "DELETE",
    }),

  createDecisionRun: (
    blueprintId: string,
    input: {
      baseline_branch_id: string;
      baseline_rev: number;
      candidate_branch_id: string;
      candidate_rev: number;
      metric: string;
      engine_version: string;
      output: Record<string, unknown>;
      /** Frozen alongside the arithmetic so the run re-reads without the branches. */
      contract?: Record<string, unknown>;
      evidence_manifest?: EvidenceEntryIn[];
      case_set?: number[];
      /** The fingerprint the screen displayed (M1.3). */
      expected_input_fingerprint: string;
      /** The policy the preview ran under; a different one is a 409 `policy_mismatch`. */
      expected_policy_version?: string;
      /** An identical retry returns the recorded run. */
      request_key?: string;
    },
  ) =>
    request<{
      id: string;
      created_at: string;
      baseline_rev: number;
      candidate_rev: number;
      output: Record<string, unknown>;
      input_fingerprint?: string | null;
      baseline_snapshot?: Record<string, unknown> | null;
      candidate_snapshot?: Record<string, unknown> | null;
      verification_status?: "verified" | "historical_unverified" | "mismatch";
      verification?: { stale_check?: "checked" | "unchecked" } | null;
    }>(`/api/blueprints/${blueprintId}/decision-runs`, {
      method: "POST",
      body: JSON.stringify(input),
    }),

  /**
   * The read-only half of a freeze (M1.3): resolve both canonical snapshots and
   * the fingerprint the panel must display the numbers from.
   */
  previewDecisionRun: (
    blueprintId: string,
    input: {
      baseline_branch_id: string;
      baseline_rev: number;
      candidate_branch_id: string;
      candidate_rev: number;
      metric: string;
      engine_version: string;
      contract?: Record<string, unknown>;
      evidence_manifest?: EvidenceEntryIn[];
      case_set?: number[];
    },
  ) =>
    request<{
      input_fingerprint: string;
      policy_version: string;
      policy_identity?: { policy_version: string; engine_version: string; runner: string };
      engine_version: string;
      /** The terms the server resolved from the saved board (D-09). */
      contract?: Record<string, unknown> | null;
      case_set?: number[] | null;
      contract_resolution?: "server" | "caller_supplied";
      baseline: { branch_id: string; rev: number; graph: GraphPayload };
      candidate: { branch_id: string; rev: number; graph: GraphPayload };
    }>(`/api/blueprints/${blueprintId}/decision-runs/preview`, {
      method: "POST",
      body: JSON.stringify(input),
    }),

  listDecisionRuns: (blueprintId: string) =>
    request<{ items: DecisionRun[] }>(`/api/blueprints/${blueprintId}/decision-runs`),

  /** Re-check a recorded run from its snapshots; the output is never rewritten. */
  replayDecisionRun: (runId: string) =>
    request<DecisionRun>(`/api/decision-runs/${runId}/replay`, { method: "POST" }),

  createTrial: (
    blueprintId: string,
    input: {
      decision_run_id: string | null;
      basis: "synthetic_example" | "operator_replay" | "live_trial";
      owner_role: string;
      question: string;
      eligible: string;
      excluded: string;
      sample_rule: string;
      prediction: string;
      rival: string;
      measures: string[];
      stop_if: string;
      next_review: string | null;
      approver?: string | null;
      stopper?: string | null;
      period?: string | null;
      exception_handling?: string | null;
      rollback?: string | null;
      threshold?: string | null;
      baseline?: string | null;
      comparison_method?: string | null;
      schedule?: string | null;
      data_custodian?: string | null;
      shifted_burden?: string | null;
    },
  ) =>
    request<Trial>(`/api/blueprints/${blueprintId}/trials`, {
      method: "POST",
      body: JSON.stringify(input),
    }),

  listTrials: (blueprintId: string) =>
    request<{ items: Trial[] }>(`/api/blueprints/${blueprintId}/trials`),

  createAssessment: (
    blueprintId: string,
    input: {
      branch_id?: string | null;
      session_id: string;
      case_key: string;
      question: string;
      answer: string;
      answer_label?: string | null;
      outcome_selected?: string | null;
      score?: number | null;
      binding_correct?: boolean;
      revision?: number;
      help_used?: string[];
      follow_up?: "pending" | "returned" | "expired" | "absent";
      /** D-46: who answered, so an assessor can be checked against the learner. */
      learner?: string | null;
      learner_ref?: string | null;
    },
  ) =>
    request<Assessment>(`/api/blueprints/${blueprintId}/assessments`, {
      method: "POST",
      body: JSON.stringify(input),
    }),

  listAssessments: (blueprintId: string, params: { session_id?: string; case_key?: string } = {}) => {
    const query = new URLSearchParams();
    if (params.session_id) query.set("session_id", params.session_id);
    if (params.case_key) query.set("case_key", params.case_key);
    const suffix = query.toString() ? "?" + query.toString() : "";
    return request<{
      items: Assessment[];
      rubric_version: string;
      counts: {
        assessed: number;
        score_4_or_more: number;
        binding_correct: number;
        help_used: number;
        follow_up: Record<string, number>;
      };
    }>(`/api/blueprints/${blueprintId}/assessments${suffix}`);
  },

  updateAssessment: (
    assessmentId: string,
    input: {
      score?: number | null;
      answer?: string;
      binding_correct?: boolean;
      help_used?: string[];
      follow_up?: "pending" | "returned" | "expired" | "absent";
    },
  ) =>
    request<Assessment>(`/api/assessments/${assessmentId}`, {
      method: "PATCH",
      body: JSON.stringify(input),
    }),

  assessAssessment: (
    assessmentId: string,
    input: {
      assessor: string;
      assessor_ref?: string | null;
      assessment_version?: number;
      decision: "accepted" | "revised" | "rejected" | "inconclusive";
      note?: string | null;
    },
  ) =>
    request<Assessment>(`/api/assessments/${assessmentId}/assessor`, {
      method: "POST",
      body: JSON.stringify(input),
    }),

  getProtocolSession: (blueprintId: string, sessionId: string, caseKey?: string) =>
    request<{ session: ProtocolSession | null }>(
      `/api/blueprints/${blueprintId}/protocol-session?session_id=${encodeURIComponent(sessionId)}` +
        (caseKey ? `&case_key=${encodeURIComponent(caseKey)}` : ""),
    ),

  saveProtocolSession: (
    blueprintId: string,
    input: {
      session_id: string;
      branch_id?: string | null;
      answers: Record<string, string>;
      marks: Record<string, boolean>;
      notes: Record<string, string>;
      unanswered: string;
      next_evidence: string;
      outcome: string;
      record?: Record<string, unknown> | null;
      expected_version?: number;
      rubric_version?: string;
      context?: ProtocolContext | null;
      autosave?: boolean;
      /** Schema 36: the draft belongs to this case; the practice context is typed. */
      case_key?: string;
      observer?: string | null;
      started_at?: string | null;
      active_ms?: number;
      assistance?: string[];
      evidence_source_ids?: string[];
    },
  ) =>
    request<ProtocolSession>(`/api/blueprints/${blueprintId}/protocol-session`, {
      method: "PUT",
      body: JSON.stringify(input),
    }),

  /** UX-09: discard the private draft. Finalized assessments are untouched. */
  cancelProtocolDraft: (blueprintId: string, sessionId: string, caseKey?: string) =>
    request<ProtocolSession>(`/api/blueprints/${blueprintId}/protocol-session/cancel`, {
      method: "POST",
      body: JSON.stringify({ session_id: sessionId, case_key: caseKey }),
    }),

  /**
   * UX-09: append a dated assessment from the scored draft. The same
   * `request_key` returns the one durable record, so a retry after an
   * interrupted response cannot duplicate it.
   */
  finalizeProtocolAssessment: (
    blueprintId: string,
    input: {
      session_id: string;
      case_key: string;
      branch_id?: string | null;
      decision_run_id?: string | null;
      reviewer_role: ProtocolReviewerRole;
      observed_at: string;
      consent: ProtocolConsent;
      evidence_visibility: ProtocolVisibility;
      prompts?: string[];
      expected_version?: number;
      request_key?: string;
      supersedes_id?: string | null;
      recorded_by?: string | null;
    },
  ) =>
    request<ProtocolAssessment>(`/api/blueprints/${blueprintId}/protocol-assessments`, {
      method: "POST",
      body: JSON.stringify(input),
    }),

  listProtocolAssessments: (
    blueprintId: string,
    params: { session_id?: string; case_key?: string } = {},
  ) => {
    const query = new URLSearchParams();
    if (params.session_id) query.set("session_id", params.session_id);
    if (params.case_key) query.set("case_key", params.case_key);
    const suffix = query.toString() ? "?" + query.toString() : "";
    return request<{ items: ProtocolAssessment[] }>(
      `/api/blueprints/${blueprintId}/protocol-assessments${suffix}`,
    );
  },

  /** Join the latest assessment of a case to a trial, freezing its practice context. */
  joinProtocolAssessmentToTrial: (
    assessmentId: string,
    input: { trial_id: string; joined_by?: string | null },
  ) =>
    request<ProtocolTrialLink>(`/api/protocol-assessments/${assessmentId}/trial-links`, {
      method: "POST",
      body: JSON.stringify(input),
    }),

  listOutcomePatterns: (blueprintId: string) =>
    request<{
      items: Array<{
        id: string;
        title: string;
        mechanism: string;
        sector: string;
        constraint: string;
        unit: string;
        proof_level: string;
        outcome: "failed" | "inconclusive" | "favorable";
        transferable: boolean;
        limitations: string;
        review_status: "draft" | "reviewed";
      }>;
      counts: {
        failed: number;
        inconclusive: number;
        favorable: number;
        transferable: number;
      };
    }>(`/api/blueprints/${blueprintId}/outcomes`),

  /** M6.3 / PROOF-3: an explicit search across every notebook on this machine. */
  searchOutcomes: (query: string) =>
    request<OutcomeSearchResult>(`/api/outcomes/search${query ? `?${query}` : ""}`),

  createOutcomePattern: (blueprintId: string, body: Record<string, unknown>) =>
    request<{ id: string; title: string; review_status: "draft" | "reviewed" }>(
      `/api/blueprints/${blueprintId}/outcomes`,
      { method: "POST", body: JSON.stringify(body) },
    ),

  reviewOutcomePattern: (patternId: string, reviewer: string) =>
    request<{ id: string; review_status: "draft" | "reviewed" }>(`/api/outcomes/${patternId}/review`, {
      method: "POST",
      body: JSON.stringify({ reviewer }),
    }),

  outcomeCard: (patternId: string) =>
    request<{
      title: string;
      mechanism: string;
      cohort: string;
      scale: string;
      constraint: string;
      pattern: string;
      limitations: string;
      applicability_questions: string[];
      redacted: string[];
      note: string;
    }>(`/api/outcomes/${patternId}/transfer`),

  seedHypothesis: (blueprintId: string, patternId: string) =>
    request<{ id: string; title: string; question: string }>(
      `/api/blueprints/${blueprintId}/outcomes/${patternId}/hypotheses`,
      { method: "POST" },
    ),

  /** PROOF-2: everything the review drawer shows about one item, in one read. */
  reviewDrawer: (blueprintId: string, subjectKind: string, subjectId: string) =>
    request<ReviewDrawerView>(
      `/api/blueprints/${blueprintId}/review-drawer?${new URLSearchParams({
        subject_kind: subjectKind,
        subject_id: subjectId,
      }).toString()}`,
    ),

  withdraw: (
    blueprintId: string,
    input: { subject_kind: string; subject_id: string; reason: string; actor: string },
  ) =>
    request<DrawerWithdrawal & { note: string }>(`/api/blueprints/${blueprintId}/withdrawals`, {
      method: "POST",
      body: JSON.stringify(input),
    }),

  reinstate: (blueprintId: string, withdrawalId: string, input: { reason: string; actor: string }) =>
    request<DrawerWithdrawal & { note: string }>(
      `/api/blueprints/${blueprintId}/withdrawals/${withdrawalId}/reinstate`,
      { method: "POST", body: JSON.stringify(input) },
    ),

  recordRival: (
    blueprintId: string,
    input: {
      subject_kind: string;
      subject_id: string;
      rival: string;
      distinguishing_observation: string;
      recorded_by: string;
    },
  ) =>
    request<DrawerRival>(`/api/blueprints/${blueprintId}/rivals`, {
      method: "POST",
      body: JSON.stringify(input),
    }),

  acceptForScope: (
    blueprintId: string,
    input: {
      subject_type: "trial_measurement" | "trial_observation" | "commercial_artifact";
      subject_id: string;
      proposed_verdict: string;
      reviewer_role: "operator" | "independent";
      reviewer: string;
      /** F-06: an optional stable reference, so a name change is not a new person. */
      reviewer_ref?: string;
      signed_off_scope: string;
      rationale: string;
      /** F-01: the figure the reviewer got. The server compares it with the original. */
      reproduced_quantity?: string;
      /** A ratio is reproduced as the two numbers it is made of. */
      reproduced_numerator?: string;
      reproduced_denominator?: string;
      /** F-01: evidence that cuts against the figure. */
      contrary_evidence?: string;
      decision: "accepted" | "rejected" | "inconclusive";
    },
  ) =>
    request<{ id: string; decision: string }>(`/api/blueprints/${blueprintId}/reviews`, {
      method: "POST",
      body: JSON.stringify(input),
    }),

  /** W3d: the field records of one notebook (cohorts, enrolments, sessions, denominators). */
  fieldOverview: (blueprintId: string) => request<FieldOverview>(`/api/blueprints/${blueprintId}/field`),

  fieldDenominators: (blueprintId: string, asOf?: string) =>
    request<FieldDenominators>(
      `/api/blueprints/${blueprintId}/field/denominators${asOf ? `?as_of=${encodeURIComponent(asOf)}` : ""}`,
    ),

  createFieldCohort: (blueprintId: string, body: Record<string, unknown>) =>
    request<FieldCohort>(`/api/blueprints/${blueprintId}/field/cohorts`, {
      method: "POST",
      body: JSON.stringify(body),
    }),

  createFieldEnrolment: (blueprintId: string, body: Record<string, unknown>) =>
    request<FieldEnrolment>(`/api/blueprints/${blueprintId}/field/enrolments`, {
      method: "POST",
      body: JSON.stringify(body),
    }),

  recordEnrolmentEvent: (
    enrolmentId: string,
    body: { kind: string; note: string; recorded_by: string },
  ) =>
    request<FieldEnrolment>(`/api/field/enrolments/${enrolmentId}/events`, {
      method: "POST",
      body: JSON.stringify(body),
    }),

  recordInterview: (blueprintId: string, body: Record<string, unknown>) =>
    request<FieldInterview>(`/api/blueprints/${blueprintId}/field/interviews`, {
      method: "POST",
      body: JSON.stringify(body),
    }),

  recordInterviewAccount: (interviewId: string, body: Record<string, unknown>) =>
    request<InterviewAccount>(`/api/field/interviews/${interviewId}/accounts`, {
      method: "POST",
      body: JSON.stringify(body),
    }),

  recordAccountDisagreement: (blueprintId: string, body: Record<string, unknown>) =>
    request<{ id: string }>(`/api/blueprints/${blueprintId}/field/account-disagreements`, {
      method: "POST",
      body: JSON.stringify(body),
    }),

  /** M7.2: a first-day session. The pass is read from an assessment, never typed here. */
  recordFirstDay: (blueprintId: string, body: FirstDayInput) =>
    request<{ id: string }>(`/api/blueprints/${blueprintId}/field/first-day`, {
      method: "POST",
      body: JSON.stringify(body),
    }),

  /** M7.3: a return attempt on a different case, graded separately. */
  recordTransfer: (blueprintId: string, body: TransferInput) =>
    request<{ id: string }>(`/api/blueprints/${blueprintId}/field/transfers`, {
      method: "POST",
      body: JSON.stringify(body),
    }),

  /** What changed after one failed transfer: a hint, a retry, teaching, a model change or nothing. */
  recordTransferChange: (
    transferId: string,
    body: {
      change_kind: "hint" | "retry" | "teaching" | "model_change" | "none";
      what_changed: string;
      recorded_by: string;
    },
  ) =>
    request<{ id: string }>(`/api/field/transfers/${transferId}/changes`, {
      method: "POST",
      body: JSON.stringify(body),
    }),

  /** M8.1: a field-use decision; a refusal or no access with its reason is a valid result. */
  recordUseDecision: (blueprintId: string, body: UseDecisionInput) =>
    request<{ id: string }>(`/api/blueprints/${blueprintId}/field/use-decisions`, {
      method: "POST",
      body: JSON.stringify(body),
    }),

  /** M8.2: a destination proof. Declined, no response and missing are outcomes, not gaps. */
  recordDestinationProof: (blueprintId: string, body: DestinationProofInput) =>
    request<{ id: string }>(`/api/blueprints/${blueprintId}/field/destination-proofs`, {
      method: "POST",
      body: JSON.stringify(body),
    }),

  recordUsabilitySession: (blueprintId: string, body: Record<string, unknown>) =>
    request<UsabilitySession>(`/api/blueprints/${blueprintId}/field/usability`, {
      method: "POST",
      body: JSON.stringify(body),
    }),

  recordUsabilityReview: (sessionId: string, body: Record<string, unknown>) =>
    request<UsabilitySession>(`/api/field/usability/${sessionId}/reviews`, {
      method: "POST",
      body: JSON.stringify(body),
    }),

  updateTrial: (
    trialId: string,
    input: {
      observed?: string | null;
      operator_verdict?: Trial["operator_verdict"];
      next_review?: string | null;
      status?:
        | "pending"
        | "failure"
        | "inconclusive"
        | "stopped"
        | "corrected"
        | "verified"
        | "disputed";
      measurements?: Array<{
        name: string;
        value: number | string | null;
        unit?: string | null;
        denominator?: string | null;
      }>;
      provenance?: Array<{
        source_id?: string | null;
        sha256?: string | null;
        label?: string | null;
        kind?: "source" | "log" | "import" | "manual";
      }>;
      recorded_by?: string | null;
      supersedes?: string | null;
      amendments?: Array<{ field: string; value: string; reason: string; amended_by: string }>;
    },
  ) =>
    request<Trial>(`/api/trials/${trialId}`, {
      method: "PATCH",
      body: JSON.stringify(input),
    }),

  /**
   * R2-2: a dated correction to a preregistered field. The server appends it with
   * its reason and keeps the original; there is no in-place edit of a live trial.
   */
  amendTrial: (
    trialId: string,
    amendment: { field: string; value: string; reason: string; amended_by: string },
  ) =>
    request<Trial>(`/api/trials/${trialId}`, {
      method: "PATCH",
      body: JSON.stringify({ amendments: [amendment] }),
    }),

  reviewTrialObservation: (
    trialId: string,
    observationId: string,
    input: {
      reviewer: string;
      decision: "verified" | "disputed";
      reproduced?: number | null;
      unit?: string | null;
      denominator?: string | null;
      note?: string | null;
    },
  ) =>
    request<Trial>(`/api/trials/${trialId}/observations/${observationId}/review`, {
      method: "POST",
      body: JSON.stringify(input),
    }),

  listLogs: (branchId: string) =>
    request<{ items: FieldLog[] }>(`/api/branches/${branchId}/logs`),

  addLog: (
    branchId: string,
    input: {
      base_rev: number;
      node_id: string;
      input_key?: string | null;
      source_id?: string | null;
      observed_at: string;
      contact_role?: string | null;
      question_id?: string | null;
      source_type: string;
      sample_scope: string;
      observation: string;
      value_text?: string | null;
      unit?: string | null;
      numerator?: number | null;
      denominator?: number | null;
      verdict: "supported" | "contradicted" | "unresolved";
      share_scope?: "private" | "shareable";
    },
  ) =>
    request<FieldLog>(`/api/branches/${branchId}/logs`, {
      method: "POST",
      body: JSON.stringify(input),
    }),

  setLogShare: (logId: string, shareScope: "private" | "shareable") =>
    request<FieldLog>(`/api/logs/${logId}/share`, {
      method: "PATCH",
      body: JSON.stringify({ share_scope: shareScope }),
    }),

  setLogVerdict: (logId: string, verdict: "supported" | "contradicted" | "unresolved") =>
    request<FieldLog>(`/api/logs/${logId}`, {
      method: "PATCH",
      body: JSON.stringify({ verdict }),
    }),

  deleteLog: (logId: string) =>
    request<{ deleted: string }>(`/api/logs/${logId}`, { method: "DELETE" }),

  deleteDrill: (branchId: string, attemptId: string) =>
    request<{ deleted: string }>(`/api/branches/${branchId}/drill-attempts/${attemptId}`, {
      method: "DELETE",
    }),

  listDrills: (branchId: string) =>
    request<{ items: DrillAttempt[] }>(`/api/branches/${branchId}/drill-attempts`),

  addDrill: (
    branchId: string,
    input: {
      base_rev: number;
      node_id: string;
      source_id?: string | null;
      phase: "mechanism" | "transfer";
      family: string;
      variant_id: string;
      input_fingerprint: string;
      answers: Array<string | number>;
      score: number;
      assisted: boolean;
      confidence?: "guess" | "unsure" | "fairly" | "certain" | null;
      practice_case_id?: string | null;
      explanation?: string | null;
    },
  ) =>
    request<DrillAttempt>(`/api/branches/${branchId}/drill-attempts`, {
      method: "POST",
      body: JSON.stringify(input),
    }),

  /** D-72: record one friction observation and the information it buys. */
  createFrictionRecord: (blueprintId: string, input: FrictionRecordInput) =>
    request<FrictionPacket>(`/api/blueprints/${blueprintId}/friction-records`, {
      method: "POST",
      body: JSON.stringify(input),
    }),

  /** D-72: every stored packet for this notebook, newest first. */
  listFrictionRecords: (blueprintId: string) =>
    request<{ items: FrictionPacket[]; count: number; demand?: FrictionDemand }>(
      `/api/blueprints/${blueprintId}/friction-records`,
    ),

  readFrictionRecord: (blueprintId: string, recordId: string) =>
    request<FrictionPacket>(
      `/api/blueprints/${blueprintId}/friction-records/${recordId}`,
    ),

  actionUsage: () => request<{
    provider: "fixture" | "live";
    provider_label: string;
    provider_host: string;
    provider_guard: string;
  }>("/api/usage"),

  runAction: (
    action:
      | "deconstruct"
      | "challenge"
      | "rewire"
      | "drill"
      | "battle-card"
      | "audit"
      | "stress"
      | "teach-defend",
    input: {
      request_id: string;
      blueprint_id: string;
      branch_id: string;
      base_rev: number;
      target_id?: string | null;
      source_spans?: Array<{ source_id: string; start: number; end: number }>;
      args: Record<string, unknown>;
    },
    signal?: AbortSignal,
    providerGuard?: string,
  ) =>
    request<ActionResult>(`/api/${action}`, {
      method: "POST",
      ...(providerGuard ? { headers: { "X-AXIOM-Expected-Provider": providerGuard } } : {}),
      body: JSON.stringify(input),
      signal,
    }),
};
