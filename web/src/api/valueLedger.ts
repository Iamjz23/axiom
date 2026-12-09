/**
 * Client types and reads for the value ledger and buyer offers (W3b).
 *
 * Money is a decimal string of whole minor units (never a number), so a figure
 * above the safe integer limit is not rounded in transit. The ledger is read from
 * the server; no field of it can be written from here. A cost or an assumption is
 * posted as an entry and the ledger is re-read.
 */
export type MetricId =
  | "review_hours_saved"
  | "completed_work"
  | "modelled_incremental_contribution"
  | "commercial_offer"
  | "accepted_offer"
  | "invoiced_amount"
  | "actual_cash"
  | "refunded_cash"
  | "external_cost_paid"
  | "net_retained_cash"
  | "imputed_labor_value"
  | "economic_estimate_after_labor";

export type LedgerMetric = {
  metric_id: MetricId;
  label: string;
  basis: string;
  status: string;
  amount_minor: string | null;
  currency: string | null;
  display: string | null;
  line_ids: string[];
  before_owner_labor?: boolean;
};

export type LedgerLine = {
  id: string;
  source: "commercial_artifact" | "ledger_entry";
  kind: string;
  metric_id: MetricId;
  effect: "adds" | "subtracts" | "none" | "assumption";
  amount_minor: string | null;
  currency: string | null;
  evidence_source_id: string | null;
  current: boolean;
  superseded_by?: string | null;
  supersedes_id: string | null;
  correction_reason: string | null;
  synthetic: boolean;
};

export type ValueLedger = {
  engagement_id: string;
  blueprint_id: string;
  currency: string | null;
  synthetic: boolean;
  label: "synthetic" | null;
  lines: LedgerLine[];
  metrics: Partial<Record<MetricId, LedgerMetric>>;
  bridge: {
    collected_minor: string;
    refunded_minor: string;
    external_costs_minor: string;
    net_retained_cash_minor: string;
    before_owner_labor: true;
    imputed_labor_minor: string | null;
    economic_estimate_after_labor_minor: string | null;
    labor_is_assumption: boolean;
    contract_value_minor: string | null;
    contract_value_is_cash: false;
    display: string;
  };
  measured: Array<{
    metric_id: MetricId;
    measurement_id: string;
    value: string | null;
    counts_toward_cash: false;
  }>;
  warnings: string[];
};

export type LedgerEntryInput =
  | {
      entry_kind: "external_cost";
      category: string;
      amount_minor: string;
      currency: string;
      evidence_source_id: string;
      supersedes_id?: string;
      correction_reason?: string;
    }
  | {
      entry_kind: "imputed_labor";
      category: string;
      labor_minutes: string;
      labor_rate_minor_per_hour: string;
      currency: string;
      assumption_note: string;
      paid_costs_include_labor: false;
      supersedes_id?: string;
      correction_reason?: string;
    };

export type BuyerExperiment = {
  id: string;
  payer: string;
  paid_unit: string;
  opened_reason: "first" | "payer_changed" | "paid_unit_changed" | "payer_and_paid_unit_changed";
  prior_experiment_id: string | null;
  comparable_offer_ids: string[];
  recorded_collections: Array<{ currency: string; settled_minor: string; refunded_minor: string; net_minor: string }>;
};

export async function fetchValueLedger(engagementId: string): Promise<ValueLedger> {
  const response = await fetch(`/api/engagements/${encodeURIComponent(engagementId)}/value-ledger`, {
    cache: "no-store",
    credentials: "same-origin",
  });
  if (!response.ok) throw new Error(`The value ledger could not be read (${response.status}).`);
  return (await response.json()) as ValueLedger;
}

export async function postLedgerEntry(engagementId: string, entry: LedgerEntryInput): Promise<ValueLedger> {
  const response = await fetch(`/api/engagements/${encodeURIComponent(engagementId)}/ledger-entries`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    credentials: "same-origin",
    body: JSON.stringify(entry),
  });
  const body = (await response.json()) as { ledger?: ValueLedger; message?: string };
  if (!response.ok || !body.ledger) throw new Error(body.message ?? `The entry was refused (${response.status}).`);
  return body.ledger;
}
