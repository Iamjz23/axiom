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
  rateCentsPerHour?: number | null;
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
  cases: { standard: number; exception: number };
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

export type RoutedCaseTrace = {
  id: string;
  route: "standard" | "exception";
  disposition: "completed" | "held" | "deferred";
  charged: Record<string, number>;
  heldAt: string | null;
  deferredAt: string | null;
};

export type RoutedResult = {
  engineVersion: string;
  currency: "CAD" | "USD";
  requested: {
    units: number;
    cases: { standard: number; exception: number };
    order: string;
    pools: RoutedPoolResult[];
    status: "pass" | "blocked" | "unknown";
  };
  feasible: { units: number; status: "pass" | "blocked" | "unknown" };
  ledger: {
    arrived: number;
    completed: number;
    held: number;
    deferred: number;
    released: { standard: number; exception: number };
    routeVisits: { standard: number; exception: number };
    heldByReason: Record<string, number>;
    deferredByStep: Record<string, number>;
    billedUnits: number;
    revenueCents: number | null;
    revenueKnown: boolean;
    contributionCents: number | null;
    contributionKnown: boolean;
    costKnown: boolean;
    labourCents: number;
    variableCents: number;
    fixedCents: number | null;
    pools: RoutedPoolResult[];
  };
  trace: RoutedCaseTrace[];
};

export const ROUTED_ENGINE_VERSION: string;
export function compileRouted(spec: RoutedSpec): unknown;
export function simulateRouted(spec: RoutedSpec): RoutedResult;
