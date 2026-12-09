/** Types for the routed-week reference engine (M3.2). */

export type RoutedStep = {
  id: string;
  title?: string;
  poolId: string;
  seconds: number;
};

export type RoutedPool = {
  id: string;
  availableSeconds: number | null;
  /** Absent or null is an unknown rate (cost unknown); only an explicit 0 is a known zero. */
  rateCentsPerHour?: number | null;
};

export type RoutedMissingRule = {
  /** hold: a named hold terminal; exception: the declared exception arm. */
  disposition: "hold" | "exception";
  reason?: string;
};

export type RoutedSpec = {
  engineVersion?: string;
  currency: "CAD" | "USD";
  requestedUnits: number;
  unitPriceCents?: number | null;
  fixedWeeklyCents?: number | null;
  variableCentsPerUnit?: number | null;
  pools: RoutedPool[];
  intake?: { poolId: string; seconds: number } | null;
  arms: { standard: RoutedStep[]; exception: RoutedStep[] };
  /** Integer class counts. `missing` counts cases whose triage attribute is absent. */
  cases: { standard: number; exception: number; missing?: number };
  /** Required whenever `cases.missing` is above zero. */
  missing?: RoutedMissingRule | null;
  order?: "standard_first" | "exception_first" | "interleaved";
  gates?: Array<{ id: string; state: "pass" | "fail" | "unknown" }>;
  hold?: {
    gateId: string;
    placement?: "before_exception" | "after_exception";
    reason?: string;
  } | null;
  requiredGates?: string[];
};

export type RoutedPoolResult = {
  id: string;
  usedSeconds: number;
  availableSeconds: number | null;
  rateCentsPerHour: number | null;
  demandSeconds: number;
  state: "pass" | "blocked" | "unknown";
};

export type RoutedDisposition =
  | "completed"
  | "held"
  | "rejected"
  | "deferred"
  | "capacity_unknown";

export type RoutedCaseTrace = {
  id: string;
  /** The arm taken; "hold" for a missing-classification case sent to the hold terminal. */
  route: "standard" | "exception" | "hold";
  /** What the evidence said: a missing case may still be routed to the exception arm. */
  classification: "standard" | "exception" | "missing";
  disposition: RoutedDisposition;
  reason: string | null;
  charged: Record<string, number>;
  heldAt: string | null;
  rejectedAt: string | null;
  deferredAt: string | null;
  capacityUnknownAt: string | null;
};

export type RoutedResult = {
  engineVersion: string;
  currency: "CAD" | "USD";
  requested: {
    units: number;
    cases: { standard: number; exception: number; missing: number };
    order: string;
    pools: RoutedPoolResult[];
    status: "pass" | "blocked" | "unknown";
  };
  feasible: { units: number; status: "pass" | "blocked" | "unknown" };
  ledger: {
    arrived: number;
    completed: number;
    held: number;
    /** Refused: a gate recorded as failed. Distinct from held (evidence missing). */
    rejected: number;
    /** A pool with a known capacity could not supply the step. */
    deferred: number;
    /** A pool with no recorded capacity was asked for the step: unresolved, not zero. */
    capacityUnknown: number;
    released: { standard: number; exception: number };
    routeVisits: { standard: number; exception: number; hold: number };
    heldByReason: Record<string, number>;
    rejectedByReason: Record<string, number>;
    deferredByStep: Record<string, number>;
    capacityUnknownByPool: Record<string, number>;
    /** False when capacityUnknown > 0: `completed` is then a lower bound. */
    completedKnown: boolean;
    completedBounds: { min: number; max: number };
    emptyCohort: boolean;
    billedUnits: number;
    /** Exact decimal cents; money is never a JavaScript number. */
    revenueCents: string | null;
    revenueKnown: boolean;
    contributionCents: string | null;
    contributionKnown: boolean;
    costKnown: boolean;
    labourKnown: boolean;
    labourCents: string;
    variableCents: string;
    fixedCents: string | null;
    pools: RoutedPoolResult[];
  };
  trace: RoutedCaseTrace[];
};

export const ROUTED_ENGINE_VERSION: string;
export const MISSING_CLASSIFICATION: string;
export function compileRouted(spec: RoutedSpec): unknown;
export function simulateRouted(spec: RoutedSpec): RoutedResult;
