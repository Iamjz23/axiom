import { formatMinutes, formatMoney } from "./format";
import type { Metric } from "./packs/manifest";
import type { Projection } from "./project";
import type { RoutedSummary } from "./routedSummary";

/**
 * The result strip as a model (UX-02 / W4a.3): which metric leads, what the
 * headline calls it, the value as text, and whether the number belongs to a
 * saved revision. The strip follows the case's main metric instead of always
 * saying "Modeled contribution", and an unknown value reads "unknown", never 0.
 */

export type MetricId = "contribution" | "throughput" | "occupied_time";
export type SaveStateLike = "idle" | "saving" | "saved" | "unsaved" | "conflict" | "error";

export type RunStatus = {
  kind: "draft" | "saved" | "stale";
  /** The saved revision the value belongs to, when it is a saved one. */
  rev: number | null;
  text: string;
};

export type StripModel = {
  /** The id for the `data-metric` attribute. */
  metric: MetricId;
  headline: string;
  /** The value as it is shown: a number, a money amount, or "unknown". */
  valueText: string;
  /** False when the value is "unknown" or only a lower bound. */
  known: boolean;
  bound: "exact" | "lower_bound" | "unknown";
  /** What the value counts: a currency code, a unit noun or "minutes". */
  unit: string | null;
  /** `valueText` followed by the unit, for one announcement. */
  valueWithUnit: string;
  cadence: "week";
  /** The observation period the case names, or null when it names none. */
  period: string | null;
  runStatus: RunStatus;
  /** Why there is no value, when there is none. */
  reason: string | null;
};

export type StripInput = {
  /** Hand-built boards default to throughput for splits and contribution for serial paths. */
  mainMetric?: Metric | null;
  projection: Projection | null;
  /** The routed week's summary, when the board has a split. */
  routed?: RoutedSummary | null;
  saveState: SaveStateLike;
  rev: number;
  /**
   * The observation period the case itself records: the demand card's `period`,
   * not the pack's cadence. The pack's metric only ever says "week" (a pack that
   * names another cadence is refused at admission), so it cannot tell two cases
   * apart; the demand card is what the compare panel and the outward envelope
   * already read as the case's period. Null reads "not recorded", never a guess.
   */
  period?: string | null;
  /** True when the economics card charges fixed weekly costs: contribution becomes operating profit. */
  fixedCosts?: boolean;
};

function titleCase(text: string): string {
  const spaced = text.replace(/[-_]+/g, " ").trim();
  return spaced ? spaced.charAt(0).toUpperCase() + spaced.slice(1) : spaced;
}

export function runStatusOf(saveState: SaveStateLike, rev: number): RunStatus {
  switch (saveState) {
    case "saved":
      return { kind: "saved", rev, text: `Saved, revision ${rev}` };
    case "saving":
      return { kind: "draft", rev: null, text: "Draft, saving now" };
    case "unsaved":
      return { kind: "draft", rev: null, text: "Draft, unsaved changes" };
    case "conflict":
      return { kind: "stale", rev: null, text: "Stale, another copy was saved first" };
    case "error":
      return { kind: "stale", rev: null, text: "Stale, the last save did not complete" };
    default:
      return { kind: "draft", rev: null, text: "Draft, not saved yet" };
  }
}

function headlineOf(
  metric: Metric | null | undefined,
  fixedCosts = false,
): { id: MetricId; headline: string } {
  if (metric?.kind === "throughput") return { id: "throughput", headline: "Cases released / week" };
  if (metric?.kind === "occupied_time") {
    return { id: "occupied_time", headline: `${titleCase(metric.pool)} minutes occupied / week` };
  }
  return {
    id: "contribution",
    headline: fixedCosts ? "Modeled operating profit / week" : "Modeled contribution / week",
  };
}

type Value = { text: string; bound: StripModel["bound"]; unit: string | null; reason: string | null };

const UNKNOWN = (reason: string | null, unit: string | null): Value => ({
  text: "unknown",
  bound: "unknown",
  unit,
  reason,
});

function firstError(projection: Projection | null): string | null {
  const diagnostic = projection?.diagnostics.find((item) => item.severity === "error");
  return diagnostic?.message ?? null;
}

function fromRouted(metric: Metric | null | undefined, routed: RoutedSummary, projection: Projection | null): Value {
  if (metric?.kind === "throughput") {
    // A lower bound of zero says nothing, so it reads unknown rather than 0.
    if (!routed.completedKnown && routed.completed === 0) {
      return UNKNOWN("Some cases depend on missing capacity, directly or through earlier work.", metric.unit);
    }
    return {
      text: `${routed.completedKnown ? "" : "at least "}${routed.completed}`,
      bound: routed.completedKnown ? "exact" : "lower_bound",
      unit: metric.unit,
      reason: null,
    };
  }
  if (metric?.kind === "occupied_time") {
    const pool = routed.pools.find((item) => item.id === metric.pool);
    if (!pool || pool.state === "unknown") {
      return UNKNOWN(`The ${metric.pool} pool's load is not fully known.`, "minutes");
    }
    return { text: formatMinutes(pool.usedMinutes * 600_000), bound: "exact", unit: "minutes", reason: null };
  }
  const currency = metric?.kind === "contribution" ? metric.currency : (projection?.result?.currency ?? null);
  if (routed.contributionText === "unknown") {
    return UNKNOWN("A price, a capacity or a cost is unknown.", currency);
  }
  return { text: routed.contributionText, bound: "exact", unit: currency, reason: null };
}

function fromProjection(metric: Metric | null | undefined, projection: Projection | null): Value {
  const result = projection?.result ?? null;
  if (!result) {
    const unit =
      metric?.kind === "throughput" ? metric.unit : metric?.kind === "occupied_time" ? "minutes" : metric?.kind === "contribution" ? metric.currency : null;
    return UNKNOWN(firstError(projection), unit);
  }
  const feasible = result.feasible;
  if (metric?.kind === "throughput") {
    if (!feasible) return UNKNOWN("A capacity or gate input is unknown.", metric.unit);
    return { text: String(feasible.units), bound: "exact", unit: metric.unit, reason: null };
  }
  if (metric?.kind === "occupied_time") {
    const pool = result.requested.pools.find((item) => item.id === metric.pool);
    if (!pool || pool.usedTicks === null || pool.usedTicks === undefined) {
      return UNKNOWN(`The ${metric.pool} pool's load is not fully known.`, "minutes");
    }
    return { text: formatMinutes(pool.usedTicks), bound: "exact", unit: "minutes", reason: null };
  }
  const currency = metric?.kind === "contribution" ? metric.currency : result.currency;
  const profit = feasible?.profitCents ?? null;
  if (profit === null) return UNKNOWN("A price, a capacity or a cost is unknown.", currency);
  return { text: formatMoney(profit, result.currency), bound: "exact", unit: result.currency, reason: null };
}

export function stripModel(input: StripInput): StripModel {
  const metric: Metric | null | undefined = input.mainMetric ??
    (input.routed ? { kind: "throughput", unit: "cases", period: "week" } : null);
  const { id, headline } = headlineOf(metric, input.fixedCosts === true);
  const value = input.routed
    ? fromRouted(metric, input.routed, input.projection)
    : fromProjection(metric, input.projection);
  const known = value.bound !== "unknown";
  const period = input.period?.trim() ? input.period.trim() : null;
  return {
    metric: id,
    headline,
    valueText: value.text,
    known,
    bound: value.bound,
    unit: value.unit,
    valueWithUnit:
      known && value.unit && id !== "contribution" ? `${value.text} ${value.unit}` : value.text,
    cadence: "week",
    period,
    runStatus: runStatusOf(input.saveState, input.rev),
    reason: value.reason,
  };
}
