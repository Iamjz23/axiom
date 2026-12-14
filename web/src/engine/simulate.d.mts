export type Status = 'pass' | 'blocked' | 'unknown';
export type Currency = 'CAD' | 'USD';
export interface ProcessStep {
  id: string;
  resourceId: string;
  activeSeconds: number | null;
  setupSeconds: number | null;
  batchSize: number;
  reworkBps: number | null;
  rateCentsPerHour: number | null;
  unitCents: number | null;
  repeatCents: number | null;
  setupCents: number | null;
}
export interface Scenario {
  currency: Currency;
  requestedUnits: number;
  unitPriceCents: number | null;
  fixedWeeklyCents: number | null;
  /** Supplier charge, carrier fee, refund allowance or acquisition, per unit. */
  variableCentsPerUnit?: number | null;
  resources: { id: string; availableSeconds: number | null }[];
  gates: { id: string; state: 'pass' | 'fail' | 'unknown' }[];
  steps: ProcessStep[];
}
export interface PoolLoad {
  id: string;
  state: Status;
  availableSeconds: number | null;
  usedTicks: string | null;
  minimumTicks: string;
}
export interface ResultRow {
  units: number;
  status: Status;
  pools: PoolLoad[];
  failedGates: string[];
  unknownGates: string[];
  revenueCents: string | null;
  costCents: string | null;
  profitCents: string | null;
  unitCostCents: string | null;
  coversCosts: boolean | null;
}
export const ENGINE_VERSION: string;
export function verificationTax(input: {
  auto_pass_bps: number | null; review_seconds: number | null; escape_bps: number | null;
  escaped_error_cents: number | null; review_rate_cents_per_hour: number | null;
  gross_savings_cents: number | null; automation_fee_cents: number | null;
}): {
  status: "positive" | "even" | "negative" | "unknown";
  reviewCents: string | null; errorCents: string | null; netCents: string | null;
  reviewSeconds: number;
};
export function simulate(s: Scenario): {
  engineVersion: string;
  currency: Currency;
  requested: ResultRow;
  feasible: ResultRow | null;
};
export function firstBreakEven(s: Scenario, limit?: number):
  { state: 'found'; units: number } | { state: 'none_in_range' | 'unknown'; units: null };
export function buyerWorkload(
  pool: PoolLoad | { availableSeconds: number | null; demandSeconds: number } | undefined,
  secondsPerPerson: number | undefined,
  serial: Scenario | null,
): { extraCover: bigint | null; reworkTicks: bigint | null };
export function compileSerialPath(
  nodes: { id: string; kind: string }[],
  edges: {
    source: string; target: string; relation: string; sourceHandle?: string; targetHandle?: string;
  }[]
): string[];
