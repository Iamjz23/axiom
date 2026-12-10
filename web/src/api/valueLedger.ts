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

/** A buyer engagement of one notebook, as the Field outcomes panel lists it. */
export type EngagementOption = {
  id: string;
  track: "buyer" | "career";
  state: string;
  synthetic: boolean;
};

/**
 * F-08: the panel has to find the engagement before it can read its ledger. The
 * list is the notebook's own artefacts; a career engagement has no value ledger.
 */
export async function listBuyerEngagements(blueprintId: string): Promise<EngagementOption[]> {
  const response = await fetch(
    `/api/blueprints/${encodeURIComponent(blueprintId)}/artifacts?track=buyer`,
    { cache: "no-store", credentials: "same-origin" },
  );
  if (!response.ok) throw new Error(`The buyer engagements could not be read (${response.status}).`);
  const body = (await response.json()) as { items: EngagementOption[] };
  return body.items;
}

/** One line of the read-only cash bridge. */
export type LedgerRow = {
  metric_id: MetricId;
  label: string;
  value: string;
  status: string;
  note: string | null;
};

export type LedgerModel = {
  currency: string | null;
  rows: LedgerRow[];
  metric_ids: MetricId[];
  synthetic: { engagement: boolean; line: string };
};

/**
 * The order the bridge reads: an agreement that is not cash, what was collected,
 * refunded and paid out, the net before owner labour, the imputed labour
 * assumption, and the estimate after it. Each figure is the server's `display`
 * for its own metric id; nothing is added up or converted here.
 */
const BRIDGE_ROWS: Array<{ metric_id: MetricId; note: string | null }> = [
  { metric_id: "accepted_offer", note: "agreement, not cash" },
  { metric_id: "actual_cash", note: null },
  { metric_id: "refunded_cash", note: "subtracted" },
  { metric_id: "external_cost_paid", note: "subtracted" },
  { metric_id: "net_retained_cash", note: "before owner labour" },
  { metric_id: "imputed_labor_value", note: "assumption" },
  { metric_id: "economic_estimate_after_labor", note: "after the assumption" },
];

function statusText(status: string): string {
  return status.replaceAll("_", " ");
}

/** What the Field outcomes panel renders for the ledger, and nothing it computes. */
export function ledgerModel(ledger: ValueLedger): LedgerModel {
  const rows = BRIDGE_ROWS.map(({ metric_id, note }) => {
    const metric = ledger.metrics[metric_id];
    const status = metric?.status ?? "not recorded";
    return {
      metric_id,
      label: metric?.label ?? statusText(metric_id),
      value: metric?.display ?? statusText(status),
      status,
      note,
    };
  });
  const metric_ids: MetricId[] = [];
  const remember = (metric_id: MetricId) => {
    if (!metric_ids.includes(metric_id)) metric_ids.push(metric_id);
  };
  for (const metric_id of Object.keys(ledger.metrics) as MetricId[]) remember(metric_id);
  for (const entry of ledger.measured ?? []) remember(entry.metric_id);
  return {
    currency: ledger.currency,
    rows,
    metric_ids,
    synthetic: {
      engagement: ledger.synthetic,
      line: ledger.synthetic
        ? "Synthetic excluded: this engagement is a rehearsal, so its cash is not a real total."
        : "Synthetic excluded: rehearsal records are left out of the notebook's real totals.",
    },
  };
}
