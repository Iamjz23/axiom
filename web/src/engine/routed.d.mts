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

/** One observed eligible case. `unknown` follows the declared missing-data disposition. */
export type RoutedObservedCase = {
  id: string;
  route: "standard" | "exception" | "unknown";
  /** Where the observation came from (a document, export row or reviewer note). */
  source?: string | null;
};

/**
 * Observed mode (handbook step 3): a bounded (at most MAX_OBSERVED_CASES), ordered
 * list of eligible cases. The list order is the arrival order; `order` is not
 * accepted. `requestedUnits` must equal the list length.
 */
export type RoutedObservedSpec = Omit<RoutedSpec, "cases" | "order"> & {
  cases: RoutedObservedCase[];
  order?: "observed";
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
  /** Integer class counts or explicit observed case list. */
  cases: { standard: number; exception: number; missing?: number } | RoutedObservedCase[];
  /** Required whenever `cases.missing` is above zero. */
  missing?: RoutedMissingRule | null;
  order?: "standard_first" | "exception_first" | "interleaved" | "observed";
  gates?: Array<{ id: string; state: "pass" | "fail" | "unknown"; sourceId?: string }>;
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
  /** Where the case came from: an observed list entry or a declared (assumed) class count. */
  basis: "observed" | "scenario";
  /** The observed source reference, when one was given. */
  source: string | null;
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
    /** Present only for an observed list; absent means an assumed (scenario) mix. */
    basis?: "observed";
    pools: RoutedPoolResult[];
    status: "pass" | "blocked" | "unknown";
  };
  feasible: { units: number; status: "pass" | "blocked" | "unknown" };
  ledger: {
    /** Present only for an observed list; absent means an assumed (scenario) mix. */
    basis?: "observed";
    observed?: { cases: number; standard: number; exception: number; unknown: number; sourced: number };
    arrived: number;
    completed: number;
    held: number;
    /** Refused: a gate recorded as failed. Distinct from held (evidence missing). */
    rejected: number;
    /** A pool with a known capacity could not supply the step. */
    deferred: number;
    /** Capacity or an earlier claim on it is unresolved, not zero. */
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
export const MAX_OBSERVED_CASES: number;
export function compileRouted(spec: RoutedSpec | RoutedObservedSpec): unknown;
export function simulateRouted(spec: RoutedSpec | RoutedObservedSpec): RoutedResult;
export function routedFullLoadCut(
  spec: RoutedSpec, selected: "intake" | string[],
  policy: { coreSeconds: number; checkSeconds: number; fullCheckSeconds: number },
): { visits: number; fixedSeconds: number; availableSeconds: number;
  maxCoreSeconds: number; minPassBps: number | null } | null;
export function routedTraceToll(
  spec: Pick<RoutedSpec, "pools" | "variableCentsPerUnit">,
  entry: { charged: Record<string, number>; disposition: RoutedDisposition | null },
): { seconds: number; labourCents: string | null; marginalCents: string | null } | null;
export function routedSweepPoint(
  spec: RoutedSpec, poolId: string,
): { completed: number; seconds: number; known: boolean };
export function routedSweepCohort(
  spec: RoutedSpec, poolId: string,
): ReturnType<typeof routedSweepPoint> & { leadingCompletions: number; stopped: boolean };
