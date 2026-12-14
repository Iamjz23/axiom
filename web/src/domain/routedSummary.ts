import { formatMoney } from "./format";
import type { RoutedResult, RoutedSpec } from "../engine/routed.mjs";
import { routedSpecCounts } from "./routedProjection";

/**
 * The routed result as the status strip states it (handbook M3.4).
 *
 * Throughput is the headline: released cases, held cases, deferred cases and the
 * pools that bind. Money is shown only when price and every cost input are
 * known; an unknown capacity or gate says "unknown" rather than zero.
 */
export type RoutedSummary = {
  standard: number;
  exception: number;
  /** Cases with no usable classification; they follow the split's missing-data rule. */
  unclassified?: number;
  requestedStatus: "pass" | "blocked" | "unknown";
  completed: number;
  held: number;
  /** Refused by a failed gate: distinct from held (evidence missing). */
  rejected: number;
  deferred: number;
  /** Cases that reached a pool with no recorded capacity: unresolved, not zero. */
  capacityUnknown: number;
  /** False when capacityUnknown > 0: `completed` is then a lower bound. */
  completedKnown: boolean;
  contributionText: string;
  note: string;
  bottleneck: string;
  driver: string;
  pools: Array<{
    id: string;
    usedMinutes: number;
    availableMinutes: number | null;
    demandMinutes: number;
    state: "pass" | "blocked" | "unknown";
  }>;
  trace?: RoutedResult["trace"];
};

const STATUS_WORD: Record<string, string> = {
  pass: "Fits",
  blocked: "Blocked",
  unknown: "Unknown",
};

function minutes(seconds: number): number {
  return Math.round((seconds / 60) * 10) / 10;
}

function poolLine(pools: RoutedSummary["pools"]): string {
  return pools
    .filter((pool) => pool.usedMinutes > 0 || pool.demandMinutes > 0)
    .map(
      (pool) =>
        pool.id +
        " " +
        pool.usedMinutes +
        "/" +
        (pool.availableMinutes === null ? "?" : pool.availableMinutes) +
        " min",
    )
    .join(" · ");
}

export function summariseRouted(result: RoutedResult, spec: RoutedSpec): RoutedSummary {
  const pools = result.ledger.pools.map((pool) => ({
    id: pool.id,
    usedMinutes: minutes(pool.usedSeconds),
    availableMinutes: pool.availableSeconds === null ? null : minutes(pool.availableSeconds),
    demandMinutes: minutes(pool.demandSeconds),
    state: pool.state,
  }));
  const heldReasons = Object.entries(result.ledger.heldByReason)
    .map(([gate, count]) => gate + " " + count)
    .join(", ");
  const deferred = Object.entries(result.ledger.deferredByStep)
    .map(([step, count]) => count + " at " + step)
    .join(", ");
  const binding =
    pools.find((pool) => pool.state === "blocked") ??
    pools.filter((pool) => pool.state === "unknown").at(0) ??
    [...pools].sort(
      (left, right) =>
        right.demandMinutes / Math.max(right.availableMinutes ?? Infinity, 1) -
        left.demandMinutes / Math.max(left.availableMinutes ?? Infinity, 1),
    )[0];

  // Cases with no usable classification are named, never folded into "standard".
  const counts = routedSpecCounts(spec.cases);
  const unclassified = counts.missing;
  const mix =
    counts.standard +
    " standard + " +
    counts.exception +
    " exception" +
    (unclassified > 0 ? " + " + unclassified + " unclassified" : "");
  const refusedReasons = Object.entries(result.ledger.rejectedByReason)
    .map(([gate, count]) => gate + " " + count)
    .join(", ");
  const unknownPools = Object.entries(result.ledger.capacityUnknownByPool)
    .map(([pool, count]) => count + " at " + pool)
    .join(", ");
  const outcome =
    (result.ledger.completedKnown ? "" : "at least ") +
    result.ledger.completed +
    " released, " +
    result.ledger.held +
    " held" +
    (heldReasons ? " (" + heldReasons + ")" : "") +
    (result.ledger.rejected > 0
      ? ", " + result.ledger.rejected + " rejected" + (refusedReasons ? " (" + refusedReasons + ")" : "")
      : "") +
    ", " +
    result.ledger.deferred +
    " deferred" +
    (deferred ? " (" + deferred + ")" : "") +
    (result.ledger.capacityUnknown > 0
      ? ", " + result.ledger.capacityUnknown + " capacity unknown (" + unknownPools + ")"
      : "");
  const note =
    result.requested.status === "blocked"
      ? "At " +
        mix +
        ", " +
        binding.id +
        " asks " +
        binding.demandMinutes +
        " of " +
        (binding.availableMinutes ?? "?") +
        " minutes; " +
        outcome +
        "."
      : result.requested.status === "unknown"
        ? "A capacity or gate input is unknown; no release is guessed. " + outcome + "."
        : outcome + ". Pools: " + poolLine(pools) + ".";

  return {
    standard: counts.standard,
    exception: counts.exception,
    unclassified,
    requestedStatus: result.requested.status,
    completed: result.ledger.completed,
    held: result.ledger.held,
    rejected: result.ledger.rejected,
    deferred: result.ledger.deferred,
    capacityUnknown: result.ledger.capacityUnknown,
    completedKnown: result.ledger.completedKnown,
    contributionText: result.ledger.contributionKnown
      ? formatMoney(result.ledger.contributionCents, result.currency)
      : "unknown",
    note,
    bottleneck:
      binding.id +
      (binding.state === "pass" ? "" : " (" + STATUS_WORD[binding.state].toLowerCase() + ")"),
    driver:
      mix +
      ", " +
      (result.requested.status === "pass" ? "fits" : STATUS_WORD[result.requested.status].toLowerCase()),
    pools,
    trace: result.trace,
  };
}
