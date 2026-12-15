/**
 * Field records (W3d, D-24 / D-47 / D-70), client side.
 *
 * The app RECORDS the human-gated sessions (a decision interview, a first-day study,
 * a return and transfer, a field-use decision, a destination proof, a usability
 * session). It never decides an outcome: a pass is read from an assessment a person
 * marked, a payment from a buyer receipt. This module holds the types the server
 * returns and the pure rules the panels mirror so a button is disabled for the same
 * reason the server would refuse (the server stays the authority).
 */

export type Consent = "granted" | "declined" | "not_recorded";
export type CohortKind = "interview" | "learning" | "field_use" | "destination" | "usability";
export type EnrolmentRole =
  | "operator"
  | "lead"
  | "learner"
  | "practitioner"
  | "buyer"
  | "hiring_reviewer"
  | "usability_participant"
  | "other";

export const COHORT_KINDS: Array<{ value: CohortKind; label: string }> = [
  { value: "interview", label: "Decision interview (M2.1, M2.4)" },
  { value: "learning", label: "First-day study and return (M7.2, M7.3)" },
  { value: "field_use", label: "Field-use decision (M8.1)" },
  { value: "destination", label: "Destination proof (M8.2)" },
  { value: "usability", label: "Usability sessions (UX-11)" },
];

export const ROLES: Array<{ value: EnrolmentRole; label: string }> = [
  { value: "operator", label: "Operator" },
  { value: "lead", label: "Lead (accepts the output)" },
  { value: "learner", label: "Learner" },
  { value: "practitioner", label: "Practitioner" },
  { value: "buyer", label: "Buyer" },
  { value: "hiring_reviewer", label: "Hiring reviewer" },
  { value: "usability_participant", label: "Usability participant" },
  { value: "other", label: "Other" },
];

export type FieldCohort = {
  id: string;
  kind: CohortKind;
  name: string;
  eligibility_rule: string;
  definition: string;
  observation_window: string;
  declared_delay_days: number | null;
  grader: string;
  criteria: string;
  counterbalanced: boolean;
  declared_by: string;
  created_at: string;
};

export type EnrolmentEvent = { id: string; kind: string; note: string; recorded_at: string };

export type FieldEnrolment = {
  id: string;
  cohort_id: string;
  role: EnrolmentRole;
  participant_label: string;
  consent: Consent;
  consent_scope: string | null;
  eligibility: "eligible" | "ineligible" | "unknown";
  eligibility_reason: string | null;
  assignment_arm: string | null;
  synthetic: boolean;
  learning_id: string | null;
  events: EnrolmentEvent[];
  enrolled_at: string;
};

export type InterviewCase = {
  id: string;
  kind: "last_ordinary_release" | "last_hold" | "contrary_example";
  basis: "observed_case" | "reported_practice";
  case_ref: string;
  practice_statement: string | null;
  artifact_source_id: string | null;
  artifact_source_version: number | null;
  artifact_label: string | null;
  artifact_date: string | null;
  artifact_location: string | null;
  artifact_shareable: boolean | null;
  decision_owner: string | null;
  override_owner: string | null;
  terminal_disposition: string | null;
  walkable: boolean;
  status: string;
  case_in_imported_events: boolean;
};

export type InterviewAccount = {
  id: string;
  interview_id: string;
  enrolment_id: string;
  exception_ref: string;
  account_role: "worker" | "acceptor";
  account: string;
  evidence_source_id: string | null;
  evidence_source_version: number | null;
  evidence_date: string;
};

export type FieldInterview = {
  id: string;
  enrolment_id: string;
  interviewed_at: string;
  period_start: string;
  period_end: string;
  started_clock?: string | null;
  ended_clock?: string | null;
  costly_time: string;
  stop_errors: string;
  friction_statement: string | null;
  friction_permitted_by: string | null;
  current: boolean;
  supersedes_id: string | null;
  cases: InterviewCase[];
  accounts: InterviewAccount[];
};

export type AccountException = {
  exception_ref: string;
  worker_accounts: InterviewAccount[];
  acceptor_accounts: InterviewAccount[];
  disagreements: Array<{
    id: string;
    fields: string[];
    evidence_date: string;
    next_observation: string;
    scoped_unknown: string;
  }>;
  status: string;
};

export type TaskKey =
  | "find_bottleneck"
  | "identify_private_claim"
  | "fork_and_stress"
  | "explain_hold"
  | "produce_artifact";
export type TaskResult = "completed" | "assisted" | "abandoned" | "not_attempted";
export type UsabilityOutcome = "completed" | "assisted" | "abandoned";

/** The five tasks of the session. Labels name the goal, never a button. */
export const USABILITY_TASKS: Array<{ key: TaskKey; label: string }> = [
  { key: "find_bottleneck", label: "Find what limits the work" },
  { key: "identify_private_claim", label: "Say which claim is private" },
  { key: "fork_and_stress", label: "Try a change and stress it" },
  { key: "explain_hold", label: "Explain why a case is held" },
  { key: "produce_artifact", label: "Produce the right artifact for the reader" },
];

export type UsabilitySession = {
  id: string;
  enrolment_id: string;
  participant_role: string;
  facilitator: string;
  prior_familiarity: string;
  device: string;
  accommodations: string;
  app_version: string;
  data_basis: "seeded" | "field";
  started_at: string;
  ended_at: string | null;
  started_clock?: string | null;
  ended_clock?: string | null;
  /** The export id or file reference of the artifact the participant produced. */
  artifact_ref?: string | null;
  active_minutes: number | null;
  started_unaided: boolean;
  outcome: UsabilityOutcome;
  tasks: Array<{
    task_key: TaskKey;
    result: TaskResult | "not recorded";
    /** mm:ss into the session, or a timestamp. */
    started_at?: string | null;
    ended_at?: string | null;
    interventions: number;
    participant_words: string | null;
  }>;
  reviews: Array<{ id: string; enrolment_id: string; blind_to_method: boolean }>;
  current: boolean;
};

export type Rate = { numerator: number; denominator: number; text: string; rate: number | null };

export type TransferAttestation = {
  first_day_id: string;
  assessment_id: string;
  assessor_ref: string;
  unseen: boolean | null;
  blind_to_method: boolean | null;
  independent: boolean | null;
  real_evidence: boolean | null;
};

export type TransferQualification = {
  version: "transfer/2";
  status: "passed" | "failed" | "unqualified";
  reasons: string[];
  attested: boolean;
  first_day_id?: string | null;
  assessment_id: string | null;
  assessed: boolean;
  passed: boolean;
};

export type QualifiedRetention = {
  version: "transfer/2";
  due: number;
  returned: number;
  non_returns: number;
  due_open: number;
  returned_unqualified: number;
  assessed: number;
  passes: number;
  failures: number;
  passes_over_due: Rate;
  passes_over_assessed: Rate;
  excluded_reasons: Record<string, number>;
};

export type CohortReport = {
  cohort: FieldCohort;
  approached: number;
  consented: number;
  refused: number;
  consent_not_recorded: number;
  ineligible: number;
  eligibility_unknown: number;
  enrolled: number;
  withdrew: number;
  no_show: number;
  rehearsal_excluded: number;
  as_of: string;
  first_day?: {
    recorded: number;
    assessed: number;
    unaided_passes: number;
    independent_passes: number;
    help_used: number;
    passes_over_enrolled: Rate;
    passes_over_assessed: Rate;
    enrolled_not_assessed: number;
  };
  qualified_retention?: QualifiedRetention;
  retention?: {
    due: number;
    not_yet_due: number;
    returned: number;
    non_returns: number;
    due_open: number;
    assessed: number;
    passes: number;
    returned_not_independent: number;
    returned_not_graded: number;
    passes_over_due: Rate;
    passes_over_assessed: Rate;
  };
  usability?: {
    sessions: number;
    completed: number;
    assisted: number;
    abandoned: number;
    enrolled_without_session: number;
    completed_over_enrolled: Rate;
  };
  interview?: { interviews: number; enrolled_without_interview: number };
  field_use?: {
    decisions: number;
    bounded_trial?: number;
    declined?: number;
    no_access?: number;
    enrolled_without_decision: number;
  };
  destination?: { proofs: number; outcomes: Record<string, number>; enrolled_without_proof: number };
};

export type FieldDenominators = {
  as_of: string;
  cohorts: CohortReport[];
  pilots: {
    offered: number;
    started: number;
    declined: number;
    no_response: number;
    offered_open: number;
    synthetic_excluded: number;
    started_over_offered: Rate;
    cash_event_date_unknown?: number;
  };
  /** What the cash periods are counted on, and how many money records state no event date. */
  cash_period_basis?: string;
  cash_event_date_unknown?: number;
  cash: Array<{
    currency: string;
    /** A month (YYYY-MM) of the event, or "unknown" for a record that states no event date. */
    period: string;
    period_basis?: string;
    event_date_known?: boolean;
    invoiced_minor: string;
    collected_minor: string;
    refunded_minor: string;
    net_collected_minor: string;
  }>;
  trials: {
    eligible_live_trials: number;
    states: Record<string, number>;
    independently_reviewed_positive: number;
    independently_reviewed_negative: number;
    independently_reviewed_verdict_pending: number;
    independently_reviewed_inconclusive: number;
    reviewed_over_eligible: Rate;
  };
  claim_limits: string[];
};

export type FieldFirstDay = {
  id: string;
  enrolment_id: string;
  case_key: string;
  started_at: string;
  started_clock?: string | null;
  ended_clock?: string | null;
  /** The learner's own confidence before the example was opened, 0-100; null when none was taken. */
  learner_confidence?: number | null;
  protocol_assessment_id?: string | null;
  return_due_on: string;
  result: string;
  pretest_status: string;
  pretest?: { assessment_id: string; score: number | null; help_used: string[] } | null;
  current: boolean;
};

export type TransferChangeKind = "hint" | "retry" | "teaching" | "model_change" | "none";

export const TRANSFER_CHANGE_KINDS: Array<{ value: TransferChangeKind; label: string }> = [
  { value: "hint", label: "A hint was given" },
  { value: "retry", label: "The learner tried again" },
  { value: "teaching", label: "The learner was taught" },
  { value: "model_change", label: "The model or its prompt changed" },
  { value: "none", label: "Nothing changed" },
];

export type FieldTransferChange = {
  id: string;
  change_kind: TransferChangeKind;
  what_changed: string;
  recorded_by: string | null;
  recorded_at: string;
};

export type FieldTransfer = {
  id: string;
  enrolment_id: string;
  transfer_case_key: string;
  attempted_at: string;
  started_clock?: string | null;
  ended_clock?: string | null;
  result: string;
  counts_as_transfer: boolean;
  qualification?: TransferQualification;
  standing?: { assessment_id: string; passed: boolean } | null;
  /** What changed after this attempt did not pass; only a failed transfer takes one. */
  changes?: FieldTransferChange[];
  current: boolean;
};

export type FieldUseDecision = {
  id: string;
  enrolment_id: string;
  decided_on: string;
  started_clock?: string | null;
  ended_clock?: string | null;
  decision: string;
  closes_ticket: boolean;
  closes_ticket_because: string;
  current: boolean;
};

export type FieldProof = {
  id: string;
  enrolment_id: string;
  destination: string;
  outcome: string;
  support_kind: string | null;
  /** The receipt or reviewer record this outcome is read from, never typed. */
  commercial_artifact_id: string | null;
  trial_measurement_id: string | null;
  amount_minor: string | null;
  currency: string | null;
  observed_on: string;
  started_clock?: string | null;
  ended_clock?: string | null;
  note: string | null;
  approved_scope: string | null;
  retention_basis: string | null;
  archive_location: string | null;
  current: boolean;
  recorded_by: string | null;
};

export type FieldOverview = {
  cohorts: FieldCohort[];
  enrolments: FieldEnrolment[];
  interviews: FieldInterview[];
  exceptions: AccountException[];
  first_day: FieldFirstDay[];
  transfers: FieldTransfer[];
  use_decisions: FieldUseDecision[];
  destination_proofs: FieldProof[];
  usability: UsabilitySession[];
  denominators: FieldDenominators;
};

/** The destinations and the outcomes each may state; mirrors the server's table. */
export type ProofDestination = "pilot" | "product_transfer" | "interview";
export type ProofOutcome =
  | "paid"
  | "declined"
  | "refunded"
  | "no_response"
  | "missing"
  | "measured"
  | "assessed";

export const PROOF_OUTCOMES: Record<ProofDestination, ProofOutcome[]> = {
  pilot: ["paid", "declined", "refunded", "no_response", "missing"],
  product_transfer: ["measured", "declined", "no_response", "missing"],
  interview: ["assessed", "declined", "no_response", "missing"],
};

/** The role that may speak for a destination; no record substitutes for another's. */
export const PROOF_SPEAKER: Record<ProofDestination, EnrolmentRole> = {
  pilot: "buyer",
  product_transfer: "operator",
  interview: "hiring_reviewer",
};

/**
 * Which supporting record an outcome needs. A decline, a silence and a missing
 * answer carry none: they are valid results, never padded into a receipt.
 */
export function proofSupport(outcome: ProofOutcome): "receipt" | "measurement" | "none" {
  if (outcome === "paid" || outcome === "refunded" || outcome === "assessed") return "receipt";
  if (outcome === "measured") return "measurement";
  return "none";
}

export type FirstDayInput = {
  enrolment_id: string;
  case_key: string;
  started_at: string;
  started_clock?: string | null;
  ended_clock?: string | null;
  /** 0-100, taken before the example was opened. */
  learner_confidence?: number | null;
  whole_session_minutes?: number | null;
  explanation_minutes?: number | null;
  pretest_assessment_id?: string | null;
  protocol_assessment_id?: string | null;
  frozen_run_id?: string | null;
  practitioner_exception: boolean;
  help_used?: string[];
  omissions: string;
  supersedes_id?: string | null;
  correction_reason?: string | null;
  recorded_by: string;
};

export type TransferInput = {
  enrolment_id: string;
  first_day_id: string;
  transfer_case_key: string;
  attempted_at: string;
  started_clock?: string | null;
  ended_clock?: string | null;
  key_shown: boolean;
  hints_used?: string | null;
  changed_surface: string;
  changed_resource: string;
  changed_authority: string;
  latency_minutes: number;
  reasoning: string;
  justified_hold: "yes" | "no" | "not_applicable";
  protocol_assessment_id?: string | null;
  supersedes_id?: string | null;
  correction_reason?: string | null;
  recorded_by: string;
};

export type UseDecisionInput = {
  enrolment_id: string;
  decided_on: string;
  started_clock?: string | null;
  ended_clock?: string | null;
  decision: "bounded_trial" | "declined" | "no_access";
  decision_ref: string;
  model_corrections: string;
  trial_id?: string | null;
  refusal_reason?: string | null;
  missing_observation: string;
  missing_observation_reason: string;
  evidence_held_at: string;
  supersedes_id?: string | null;
  correction_reason?: string | null;
  recorded_by: string;
};

export type DestinationProofInput = {
  enrolment_id: string;
  destination: ProofDestination;
  outcome: ProofOutcome;
  commercial_artifact_id?: string | null;
  trial_measurement_id?: string | null;
  observed_on: string;
  started_clock?: string | null;
  ended_clock?: string | null;
  note?: string | null;
  approved_scope?: string | null;
  retention_basis?: string | null;
  archive_location?: string | null;
  supersedes_id?: string | null;
  correction_reason?: string | null;
  recorded_by: string;
};

/** Whether a session may be recorded for this person, and the reason when it may not. */
export function canRecordSession(person: FieldEnrolment | undefined | null): {
  ok: boolean;
  reason: string | null;
} {
  if (!person) return { ok: false, reason: "Choose a participant." };
  if (person.consent !== "granted") {
    return {
      ok: false,
      reason: `Consent is ${person.consent.replace("_", " ")}: no session is recorded for this person. Their refusal stays counted.`,
    };
  }
  if (person.events.some((event) => event.kind === "withdrew")) {
    return { ok: false, reason: "This participant withdrew; nothing further is recorded." };
  }
  return { ok: true, reason: null };
}

/** A rate is always shown beside its counts, and is absent over an empty denominator. */
export function rateLine(rate: Rate): string {
  if (rate.denominator === 0 || rate.rate === null) return `${rate.text} (no denominator yet)`;
  return `${rate.text} (${Math.round(rate.rate * 100)}%)`;
}

/**
 * The same overclaim rule the server enforces: a session is "completed" only when it
 * started unaided and all five tasks are logged completed.
 */
export function usabilityOutcomeCheck(
  outcome: UsabilityOutcome,
  startedUnaided: boolean,
  results: Partial<Record<TaskKey, TaskResult>>,
  artifactRef = "unchecked",
): { ok: boolean; reason: string | null } {
  if (outcome !== "completed") return { ok: true, reason: null };
  if (!startedUnaided) {
    return { ok: false, reason: "Completed means the participant started unaided from the landing screen." };
  }
  const open = USABILITY_TASKS.filter((task) => results[task.key] !== "completed");
  if (open.length) {
    return {
      ok: false,
      reason: `Completed needs all five tasks logged completed; not yet: ${open.map((task) => task.label.toLowerCase()).join("; ")}.`,
    };
  }
  if (!artifactRef.trim()) {
    return { ok: false, reason: "Completed needs the artifact the participant produced (an export id or a file reference)." };
  }
  return { ok: true, reason: null };
}

/** What an interview lets a reviewer walk: which cases reach an artifact, owner and disposition. */
export function walkSummary(interview: FieldInterview): {
  ordinary: boolean;
  hold: boolean;
  contrary: boolean;
  reportedOnly: number;
} {
  const walkable = (kind: InterviewCase["kind"]) =>
    interview.cases.some((entry) => entry.kind === kind && entry.walkable);
  return {
    ordinary: walkable("last_ordinary_release"),
    hold: walkable("last_hold"),
    contrary: walkable("contrary_example"),
    reportedOnly: interview.cases.filter((entry) => entry.basis === "reported_practice").length,
  };
}

/** Only a current, internally consistent server assessment can qualify a return.
 * A raw pass, a rehearsal or the presence of an attestation alone never suffices. */
export function transferStatus(
  entry: FieldTransfer, person: FieldEnrolment | undefined, day: FieldFirstDay | undefined,
): TransferQualification["status"] | "unavailable" {
  const q = entry.qualification;
  if (q?.version !== "transfer/2" || !Array.isArray(q.reasons)) return "unavailable";
  if (q.status === "unqualified") return "unqualified";
  if (entry.current !== true || person?.synthetic !== false || person.eligibility !== "eligible" ||
      person.id !== entry.enrolment_id || !day?.current || day.enrolment_id !== person.id ||
      !q.first_day_id || q.first_day_id !== day.id ||
      !canRecordSession(person).ok || entry.counts_as_transfer !== true ||
      q.attested !== true || q.assessed !== true || q.reasons.length ||
      typeof q.assessment_id !== "string" || !q.assessment_id.trim() ||
      entry.standing?.assessment_id !== q.assessment_id || entry.standing.passed !== q.passed) return "unavailable";
  if (q.status === "passed" && q.passed === true && entry.result === "passed") return "passed";
  if (q.status === "failed" && q.passed === false && entry.result === "not passed") return "failed";
  return "unavailable";
}

/** Validate the partition supplied by the server, not a new score over visible rows.
 * Multiple reasons may apply to the same return. Their counts must not be added. */
function qualifiedLines(q: QualifiedRetention | undefined, raw: NonNullable<CohortReport["retention"]>) {
  const missing = [{ key: "qualification_unavailable", text: "Qualified transfer unavailable. Raw results are history only." }];
  if (q?.version !== "transfer/2") return missing;
  const counts = [q.due, q.returned, q.non_returns, q.due_open, q.returned_unqualified, q.assessed, q.passes, q.failures];
  const matches = (rate: Rate, denominator: number) => rate?.numerator === q.passes &&
    rate.denominator === denominator && rate.text === q.passes + " of " + denominator &&
    (denominator === 0 ? rate.rate === null : rate.rate != null && Number.isFinite(rate.rate) &&
      Math.abs(rate.rate - q.passes / denominator) <= 0.000501);
  if (!counts.every(n => Number.isSafeInteger(n) && n >= 0) ||
      q.due !== raw.due || q.returned !== raw.returned || q.non_returns !== raw.non_returns || q.due_open !== raw.due_open ||
      q.due !== q.returned + q.due_open + q.non_returns || q.returned !== q.assessed + q.returned_unqualified ||
      q.assessed !== q.passes + q.failures || !matches(q.passes_over_due, q.due) ||
      !matches(q.passes_over_assessed, q.assessed)) return missing;
  const lines = [
    { key: "qualification_basis", text: "Only the first return task counts. A later retest cannot replace it." },
    { key: "qualification_due", text: "Qualified passes: " + rateLine(q.passes_over_due) + " of everyone due" },
    { key: "qualification_assessed", text: "Qualified passes: " + rateLine(q.passes_over_assessed) + " of those assessed" },
    { key: "qualification_flow", text: q.returned + " returned: " + q.returned_unqualified + " unqualified, " +
      q.passes + " passed, " + q.failures + " failed" },
  ];
  const reasons = Object.entries(q.excluded_reasons ?? {}).filter(([, n]) =>
    Number.isSafeInteger(n) && n > 0 && n <= q.returned_unqualified)
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([reason, n]) => reason + ": " + n);
  if (reasons.length) lines.push({ key: "qualification_exclusions", text: "Exclusions (may overlap): " + reasons.join("; ") });
  return lines;
}

/** The counts of one cohort, in the order a reader should check them. Nobody is dropped. */
export function cohortLines(report: CohortReport): Array<{ key: string; text: string }> {
  const lines = [
    { key: "approached", text: `${report.approached} approached` },
    { key: "refused", text: `${report.refused} refused` },
    { key: "consent_not_recorded", text: `${report.consent_not_recorded} consent not recorded` },
    { key: "ineligible", text: `${report.ineligible} ineligible` },
    { key: "enrolled", text: `${report.enrolled} enrolled` },
    { key: "withdrew", text: `${report.withdrew} withdrew` },
    { key: "no_show", text: `${report.no_show} did not show` },
  ];
  if (report.first_day) {
    const first = report.first_day;
    lines.push(
      { key: "first_day_recorded", text: `${first.recorded} first-day session(s) recorded` },
      { key: "assessed", text: `${first.assessed} assessed on the first day` },
      { key: "first_day_passes", text: `unaided passes: ${rateLine(first.passes_over_enrolled)} of enrolled` },
      { key: "first_day_passes_assessed", text: `unaided passes: ${rateLine(first.passes_over_assessed)} of assessed` },
    );
  }
  if (report.retention) {
    const back = report.retention;
    lines.push(...qualifiedLines(report.qualified_retention, back));
    lines.push(
      { key: "returned", text: `${back.returned} returned` },
      { key: "due", text: `${back.due} due for return (${back.not_yet_due} not yet due)` },
      { key: "non_returns", text: `${back.non_returns} did not return; ${back.due_open} overdue and unrecorded` },
      { key: "retention_passes", text: `return passes: ${rateLine(back.passes_over_due)} of due` },
      { key: "retention_passes_assessed", text: `return passes: ${rateLine(back.passes_over_assessed)} of assessed` },
    );
  }
  if (report.interview) {
    lines.push({
      key: "interviews",
      text: `${report.interview.interviews} interviews; ${report.interview.enrolled_without_interview} enrolled without an interview`,
    });
  }
  if (report.field_use) {
    const use = report.field_use;
    lines.push({
      key: "field_use",
      text: `${use.decisions} field-use decision(s): ${use.bounded_trial ?? 0} bounded trial, ${use.declined ?? 0} declined, ${use.no_access ?? 0} no access; ${use.enrolled_without_decision} enrolled without a decision`,
    });
  }
  if (report.destination) {
    const proof = report.destination;
    const outcomes = Object.entries(proof.outcomes)
      .sort(([left], [right]) => left.localeCompare(right))
      .map(([key, count]) => `${key.replace(/[_:]/g, " ")} ${count}`)
      .join(", ");
    lines.push({
      key: "destination",
      text: `${proof.proofs} destination proof(s)${outcomes ? ` (${outcomes})` : ""}; ${proof.enrolled_without_proof} enrolled without a proof`,
    });
  }
  if (report.usability) {
    lines.push({
      key: "usability",
      text: `${report.usability.sessions} sessions: ${report.usability.completed} completed, ${report.usability.assisted} assisted, ${report.usability.abandoned} abandoned; ${report.usability.enrolled_without_session} enrolled without a session`,
    });
  }
  if (report.rehearsal_excluded) {
    lines.push({ key: "rehearsal", text: `${report.rehearsal_excluded} rehearsal participant(s) listed apart, counted nowhere` });
  }
  return lines;
}