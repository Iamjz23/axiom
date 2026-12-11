import type { FieldProof } from "../domain/fieldRecords";

/**
 * W7b / D-69: the commercial and career artifact records, and the reads the
 * post-artifact log needs. These are the existing W3a/W3b routes; the log adds no
 * table and no writable total. An outcome is a row a person recorded, a silence
 * is its own row, and an unobserved slot stays empty.
 */

export type ArtifactKind =
  | "customer_problem"
  | "budget_owner_interview"
  | "sample_shared"
  | "scoped_offer"
  | "signed_order"
  | "declined"
  | "no_response"
  | "invoice"
  | "cash_receipt"
  | "refund"
  | "submission"
  | "sample_reviewed"
  | "interview_feedback"
  | "invitation"
  | "offer"
  | "acceptance";

export type ArtifactRecord = {
  id: string;
  engagement_id: string;
  seq: number;
  track: "buyer" | "career";
  kind: ArtifactKind;
  scope: string;
  trial_id: string | null;
  evidence_source: { id: string; title: string; version: number; sha256: string; share_scope: string } | null;
  evidence_label: string | null;
  permitted_excerpt: string | null;
  excerpt_permitted_by: string | null;
  amount_minor: string | null;
  currency: string | null;
  synthetic: boolean;
  /** False for a rehearsal record, whatever amount it names (W9). */
  states_real_money?: boolean;
  /** Decimal places of the currency's major unit (ISO 4217), so amount_minor is read in its own units. */
  currency_exponent?: number | null;
  occurred_on?: string | null;
  created_by: string | null;
  created_at: string;
};

export type EngagementMoney = {
  currency: string | null;
  invoiced_minor: string;
  settled_minor: string;
  refunded_minor: string;
  net_minor: string;
  lines: Array<{
    artifact_id: string;
    kind: "cash_receipt" | "refund";
    amount_minor: string | null;
    evidence_source_id: string | null;
  }>;
};

export type Engagement = {
  id: string;
  blueprint_id: string;
  track: "buyer" | "career";
  state: ArtifactKind;
  supports: string;
  allowed_next: string[];
  synthetic: boolean;
  history: ArtifactRecord[];
  money: EngagementMoney;
  reviews: Array<{ id: string; decision: string; reviewer_role: string; subject_id: string }>;
};

export type OfferRecord = {
  id: string;
  experiment_id: string;
  shape: "diagnostic" | "workflow_fix" | "recurring";
  payer: string;
  paid_unit: string;
  buyer_alternative: string;
  switching_cost: string;
  purchase_authority: string;
  quoted_scope: string;
  kill_question: string;
  fee_minor: string | null;
  currency: string | null;
  engagement_id: string | null;
  current: boolean;
  created_at: string;
};

export type OfferExperiment = {
  id: string;
  payer: string;
  paid_unit: string;
  offers: OfferRecord[];
  engagement_ids: string[];
};

export type Measurement = {
  id: string;
  trial_id: string;
  definition: { kind: string; unit: string; aggregation: string | null };
  role: "baseline" | "intervention";
  period_start: string;
  period_end: string;
  status: "observed" | "unknown";
  quantity: string | null;
  numerator?: string | null;
  denominator?: string | null;
  recorded_by?: string | null;
  current?: boolean;
  sources?: Array<{ source_id: string; row_locator: string }>;
  value: string | null;
  unknown_reason: string | null;
  attribution_limits: string;
};

async function read<T>(path: string, init: RequestInit = {}): Promise<T> {
  const headers = new Headers(init.headers);
  if (init.body && !headers.has("Content-Type")) headers.set("Content-Type", "application/json");
  const response = await fetch(path, {
    cache: "no-store",
    credentials: "same-origin",
    ...init,
    headers,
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
    const message = typeof body.message === "string" ? body.message : response.statusText;
    throw new Error(message || `The record could not be read (${response.status}).`);
  }
  return body as T;
}

export function listEngagements(
  blueprintId: string,
  track: "buyer" | "career",
): Promise<{ items: Engagement[] }> {
  const query = new URLSearchParams({ track });
  return read(`/api/blueprints/${encodeURIComponent(blueprintId)}/artifacts?${query.toString()}`);
}

export function listOffers(blueprintId: string): Promise<{
  experiments: OfferExperiment[];
  comparable_across_experiments: boolean;
}> {
  return read(`/api/blueprints/${encodeURIComponent(blueprintId)}/offers`);
}

export function listMeasurements(trialId: string): Promise<{ items: Measurement[] }> {
  return read(`/api/trials/${encodeURIComponent(trialId)}/measurements`);
}

export type RecordArtifactInput = {
  track?: "buyer" | "career";
  engagement_id?: string | null;
  kind: ArtifactKind;
  scope: string;
  evidence_label?: string | null;
  evidence_source_id?: string | null;
  amount_minor?: string | null;
  currency?: string | null;
  /** A rehearsal record: it states no real money and counts toward no real total. */
  synthetic?: boolean;
  /** The day the event happened (YYYY-MM-DD); required for an invoice, a payment and a refund. */
  occurred_on?: string | null;
  created_by?: string | null;
};

/** Append the next record to an engagement. The state machine is the server's. */
export function recordArtifact(
  blueprintId: string,
  input: RecordArtifactInput,
): Promise<{ id: string; state: string; allowed_next: string[] }> {
  return read(`/api/blueprints/${encodeURIComponent(blueprintId)}/artifacts`, {
    method: "POST",
    body: JSON.stringify(input),
  });
}

export type MeasurementDefinition = {
  id: string;
  definition_key: string;
  version: number;
  kind: string;
  unit: string;
  direction: string;
};

export type DefinitionInput = {
  definition_key: string;
  kind: "conversion" | "throughput";
  unit?: string | null;
  direction: "higher_is_better" | "lower_is_better" | "neutral";
  eligible_population: string;
  inclusion: string;
  exclusion?: string;
  time_window: string;
  missing_data: "exclude_and_report" | "report_unknown" | "carry_forward" | "fail_measurement";
  created_by?: string | null;
};

export type MeasurementInput = {
  definition_id: string;
  role: "baseline" | "intervention";
  period_start: string;
  period_end: string;
  status: "observed";
  numerator: string;
  denominator: string;
  attribution_limits: string;
  sources: Array<{ source_id: string; row_locator: string }>;
  recorded_by?: string | null;
};

export function listDefinitions(blueprintId: string): Promise<{ items: MeasurementDefinition[] }> {
  return read(`/api/blueprints/${encodeURIComponent(blueprintId)}/measurement-definitions`);
}

export function createDefinition(blueprintId: string, input: DefinitionInput): Promise<MeasurementDefinition> {
  return read(`/api/blueprints/${encodeURIComponent(blueprintId)}/measurement-definitions`, {
    method: "POST",
    body: JSON.stringify(input),
  });
}

export function recordMeasurement(trialId: string, input: MeasurementInput): Promise<Measurement> {
  return read(`/api/trials/${encodeURIComponent(trialId)}/measurements`, {
    method: "POST",
    body: JSON.stringify(input),
  });
}

export type ReviewRow = {
  id: string;
  subject_id: string;
  reviewer: string;
  reviewer_role: "operator" | "independent";
  independent: boolean;
  decision: "accepted" | "rejected" | "inconclusive";
  value_match: boolean | null;
  current: boolean;
};

export function listReviews(blueprintId: string, subjectType: string, subjectId: string): Promise<{ items: ReviewRow[] }> {
  const query = new URLSearchParams({ subject_type: subjectType, subject_id: subjectId });
  return read(`/api/blueprints/${encodeURIComponent(blueprintId)}/reviews?${query.toString()}`);
}

export type { FieldProof };
