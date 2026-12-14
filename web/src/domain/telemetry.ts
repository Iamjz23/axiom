import { formatCentsExact } from "./format";
import type { AtomicView, SequentialView } from "./sequentialView";
import type { Projection } from "./project";
import type { RoutedCompilation } from "./routedProjection";
import type { DomainKpi, StudioMeta } from "./studio";
import type { RoutedResult } from "../engine/routed.mjs";

/** Read the current engine results. A broken split must never fall back to a serial projection. */
type Input = {
  sequential?: SequentialView;
  atomic?: AtomicView;
  routed: Pick<RoutedCompilation, "spec"> | null;
  routedRun: { result: RoutedResult } | null;
  projection: Pick<Projection, "scenario" | "result">;
  poolTitles?: ReadonlyMap<string, string>;
};

type Load = {
  id: string;
  ticks: bigint;
  availableSeconds: number | null;
  incomplete: boolean;
  charged?: number;
};

const UNKNOWN = "Unknown";
const TICKS = 10_000n;
const integer = new Intl.NumberFormat("en-CA");
const count = (value: number) => integer.format(value);

function decimal(n: bigint, scale: bigint) {
  const fraction = (n % scale).toString().padStart(scale.toString().length - 1, "0").replace(/0+$/, "");
  return integer.format(n / scale) + (fraction ? "." + fraction : "");
}

function seconds(ticks: bigint) {
  return decimal(ticks, TICKS) + " s";
}

/** Rank confirmed jams before uncertainty, then working pools. Compare ratios by cross
 * multiplication, not rounded percentages. A zero-capacity pool with demand always wins. */
function rank(pool: Load) {
  if (pool.ticks > 0n && pool.availableSeconds !== null && pool.ticks >= BigInt(pool.availableSeconds) * TICKS) {
    return 3;
  }
  if (pool.incomplete || (pool.availableSeconds === null && pool.ticks > 0n)) return 2;
  return pool.availableSeconds ? 1 : 0;
}

function higher(a: Load, b: Load) {
  const difference = rank(a) - rank(b);
  if (difference !== 0) return difference > 0;
  if (a.availableSeconds === null || b.availableSeconds === null) return false;
  return a.ticks * BigInt(b.availableSeconds) > b.ticks * BigInt(a.availableSeconds);
}

export { routeVolumes } from "./tracePath";
export { seconds as formatWorkSeconds };

export type PoolTelemetry = {
  id: string;
  name: string;
  detail: string;
  state: "Clear" | "Warning" | "At capacity" | "Blocked" | "Unknown" | "No demand";
  load: string;
  fillPercent: number | null;
};

function describeLoad({ ticks, availableSeconds, incomplete }: Load): Pick<PoolTelemetry, "load" | "state"> {
  if (availableSeconds === null || (incomplete && ticks === 0n)) {
    return { load: UNKNOWN, state: UNKNOWN };
  }
  if (availableSeconds === 0) return ticks > 0n
    ? { load: "No capacity", state: "Blocked" }
    : { load: "Idle", state: "No demand" };

  const capacity = BigInt(availableSeconds) * TICKS;
  const warning = ticks * 100n >= capacity * 85n;
  const state = ticks > capacity ? "Blocked" : ticks === capacity ? "At capacity"
    : incomplete ? UNKNOWN : warning ? "Warning" : "Clear";

  // Only the displayed percent is rounded. A bound rounds down, never up.
  const scaled = (ticks * 10_000n + (incomplete ? 0n : capacity / 2n)) / capacity;
  if (incomplete) return { load: scaled ? "≥" + decimal(scaled, 100n) + "%" : UNKNOWN, state };
  if (scaled === 0n && ticks > 0n) return { load: "<0.01%", state };
  if (scaled === 8500n && !warning) return { load: "<85%", state };
  if (scaled === 10_000n && ticks !== capacity) return { load: ticks < capacity ? "<100%" : ">100%", state };
  return { load: decimal(scaled, 100n) + "%", state };
}

function requestedLoads(input: Input): Load[] {
  const plan = input.atomic ?? input.sequential;
  if (plan) {
    return (plan.result?.requested.pools ?? []).map((p) => ({
      id: p.id, ticks: BigInt(p.demandSeconds) * TICKS, availableSeconds: p.availableSeconds,
      incomplete: false, charged: p.usedSeconds,
    }));
  }
  return input.routed
    ? (input.routedRun?.result.requested.pools ?? []).map((p) => ({
        id: p.id, ticks: BigInt(p.demandSeconds) * TICKS, availableSeconds: p.availableSeconds, incomplete: false,
      }))
    : (input.projection.result?.requested.pools ?? []).map((p) => ({
        id: p.id, ticks: BigInt(p.usedTicks ?? p.minimumTicks), availableSeconds: p.availableSeconds,
        incomplete: p.usedTicks === null,
      }));
}

function readout(input: Input, peak: Load): PoolTelemetry {
  // The sole floating-point conversion is for drawing a capped gauge.
  // Ranking and semantic thresholds above always use integer ratios.
  const fillPercent = peak.incomplete || peak.availableSeconds === null ? null
    : peak.availableSeconds === 0 ? (peak.ticks > 0n ? 100 : null)
    : Math.min(100, Number(peak.ticks) / (peak.availableSeconds * 100));
  const demand = peak.incomplete && peak.ticks === 0n ? UNKNOWN : (peak.incomplete ? "≥" : "") + seconds(peak.ticks);
  const available = peak.availableSeconds === null ? UNKNOWN : count(peak.availableSeconds) + " s";
  return {
    id: peak.id, name: input.poolTitles?.get(peak.id) || peak.id, ...describeLoad(peak), fillPercent,
    detail: peak.charged === undefined ? demand + " requested · " + available + " available"
      : demand + " planned · " + available + " available · " +
        count(peak.charged) + ((input.atomic ?? input.sequential)?.result?.ledger.completedKnown ? " s charged" : " s confirmed"),
  };
}

export function poolLoads(input: Input): ReadonlyMap<string, PoolTelemetry> {
  return new Map(requestedLoads(input).map((pool) => [pool.id, readout(input, pool)]));
}

export function primaryPool(input: Input) {
  const loads = requestedLoads(input);
  return loads.length ? readout(input, loads.reduce((best, next) => higher(next, best) ? next : best)) : null;
}

const defaults: StudioMeta["domain_kpis"] = [
  { label: "Modeled revenue", unit: "currency", binding: "revenue_cents",
    why_it_matters: "Price multiplied by the work the model can serve. Not cash collected." },
  { label: "Modeled contribution", unit: "currency", binding: "contribution_cents",
    why_it_matters: "Revenue less modeled costs for feasible work. Not a savings claim." },
];

export function hudTelemetry(input: Input, kpis: StudioMeta["domain_kpis"] = defaults) {
  const sequential = input.atomic ?? input.sequential;
  const route = input.routed && !sequential ? input.routedRun?.result : null;
  const ledger = sequential ? sequential.result?.ledger : route?.ledger;
  const serial = input.routed || sequential ? null : input.projection.result;
  const feasible = serial?.feasible;
  const price = input.routed ? input.routed.spec?.unitPriceCents : input.projection.scenario?.unitPriceCents;
  const currency = route?.currency ?? serial?.currency;

  const served = ledger
    ? ledger.completedKnown ? count(ledger.completed)
      : count(ledger.completedBounds.min) + "–" + count(ledger.completedBounds.max)
    : feasible ? count(feasible.units) : UNKNOWN;
  // Serial-week computes feasible volume, not an invoice ledger. Only the known
  // capacity shortfall (not a gate failure) is a deferral. Holds are not observed.
  const backlog = serial && feasible && !serial.requested.failedGates.length && !serial.requested.unknownGates.length
    ? serial.requested.units - feasible.units : null;
  const note = ledger
    ? [
        ledger.deferred && count(ledger.deferred) + " deferred",
        ledger.rejected && count(ledger.rejected) + " rejected",
        ledger.capacityUnknown && count(ledger.capacityUnknown) + " unresolved",
      ].filter(Boolean).join(" · ")
    : sequential ? "Check both decisions" : !serial ? "Check connections" : serial.requested.failedGates.length ? "Gate failed"
      : !feasible ? "Missing inputs" : backlog ? count(backlog) + " deferred" : "Holds not tracked";

  if (sequential) {
    // The second category may be assigned even when a first gate stops the
    // case. Do not report that assignment as actual second-stage throughput.
    const second = sequential.spec?.decisions[1].id;
    const reached = second && ledger ? sequential.arrivals.get(second) ?? 0 : null;
    const charged = ledger?.pools.reduce((sum, pool) => sum + BigInt(pool.usedSeconds), 0n);
    const uncertain = second && sequential.uncertainArrivals.has(second);
    const bound = ledger?.completedKnown ? "" : "≥";
    return {
      flow: { served, held: ledger ? count(ledger.held) : UNKNOWN, note, traceable: !!sequential.result?.trace.length },
      bottleneck: primaryPool(input),
      outcomes: [
        { label: "Reached decision 2", value: reached == null || !ledger || (uncertain && !reached) ? UNKNOWN
          : (uncertain ? "≥" : "") + count(reached) + " of " + count(ledger.arrived),
          why: "Cases that actually reached the second decision, including those held there." },
        { label: "Charged work", value: charged == null || (bound && !charged) ? UNKNOWN : bound + seconds(charged * TICKS),
          why: input.atomic ? "Resource-seconds across all charged attempts, including prior work on stopped cases. Simultaneous charges add work, not elapsed time."
            : "Confirmed work across all pools, including earlier work on stopped cases. Not elapsed time." },
      ],
    };
  }

  function time(kpi: DomainKpi) {
    if (kpi.unit !== "seconds" || !kpi.pool_id) return UNKNOWN;
    const demand = kpi.binding === "pool_demand_seconds";
    if (route) {
      const pool = route.ledger.pools.find((item) => item.id === kpi.pool_id);
      if (!pool) return UNKNOWN;
      if (!demand && !route.ledger.completedKnown) return UNKNOWN;
      return count(demand ? pool.demandSeconds : pool.usedSeconds) + " s";
    }
    const pool = (demand ? serial?.requested : feasible)?.pools.find((item) => item.id === kpi.pool_id);
    return pool?.usedTicks == null ? UNKNOWN : seconds(BigInt(pool.usedTicks));
  }

  function value(kpi: DomainKpi) {
    if (!currency) return UNKNOWN;
    if (kpi.binding === "pool_demand_seconds" || kpi.binding === "pool_used_seconds") return time(kpi);
    if (kpi.pool_id !== undefined) return UNKNOWN;
    if (kpi.binding === "revenue_cents" || kpi.binding === "contribution_cents") {
      if (kpi.unit !== "currency") return UNKNOWN;
      if (price == null) return "Needs Price Anchor";
      const cents = kpi.binding === "revenue_cents"
        ? ledger?.revenueCents ?? feasible?.revenueCents
        : ledger?.contributionCents ?? feasible?.profitCents;
      return cents == null ? UNKNOWN : formatCentsExact(BigInt(cents), currency);
    }
    if (kpi.unit !== "cases") return UNKNOWN;
    const cases = (n: number | null | undefined) => n == null ? UNKNOWN : count(n) + (n === 1 ? " case" : " cases");
    switch (kpi.binding) {
      case "released_cases": return served === UNKNOWN ? UNKNOWN : served + (served === "1" ? " case" : " cases");
      case "exception_cases": return cases(route?.requested.cases.exception);
      case "held_cases": return cases(ledger?.held);
      case "deferred_cases": return cases(ledger?.deferred ?? backlog);
      default: return UNKNOWN;
    }
  }

  return {
    flow: { served, held: ledger ? count(ledger.held) : serial ? "—" : UNKNOWN, note,
      traceable: route ? route.trace.length > 0 : Boolean(serial?.requested.units) },
    bottleneck: primaryPool(input),
    outcomes: kpis.map((kpi) => ({ label: kpi.label, why: kpi.why_it_matters, value: value(kpi) })),
  };
}
