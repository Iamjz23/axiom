import type { RoutedResult, RoutedSpec } from "../engine/routed.mjs";

/**
 * Old route versus the routed week (handbook M3.4).
 *
 * The old route is one path for every case at the split's recorded baseline
 * time. The routed week is the engine's result on the same demand and pools.
 * The comparison names which pool is overloaded, which gate stops release and
 * what would reverse the decision — from the same numbers the strip shows.
 */
export type RoutedComparison = {
  oldUnits: number;
  oldMinutes: number;
  newUnits: number;
  newMinutes: number;
  overloaded: { pool: string; demandMinutes: number; availableMinutes: number } | null;
  stopper: { gate: string; count: number } | null;
  reversal: string;
  changes: Array<{ id: string; text: string; target: string }>;
};

function minutes(seconds: number): number {
  return Math.round((seconds / 60) * 10) / 10;
}

function stepSeconds(steps: Array<{ seconds: number }>): number {
  return steps.reduce((total, step) => total + step.seconds, 0);
}

export function compareRouted(
  spec: RoutedSpec,
  result: RoutedResult,
  baselineSeconds: number | null,
): RoutedComparison | null {
  if (!baselineSeconds || baselineSeconds <= 0) return null;
  const units = spec.requestedUnits;
  const reviewPool =
    result.ledger.pools.find(
      (pool) => pool.id !== spec.intake?.poolId && pool.demandSeconds > 0,
    ) ?? result.ledger.pools[0];
  if (!reviewPool) return null;

  // The old route is compared on the same cohort: what the ten cases cost at the
  // recorded baseline. Flooring it by the routed pool would conflate a smaller
  // capacity with the redesign's effect.
  const oldUnits = units;
  const oldMinutes = minutes(units * baselineSeconds);
  const newMinutes = minutes(reviewPool.usedSeconds);
  const standardSeconds = stepSeconds(spec.arms.standard);
  const exceptionSeconds = stepSeconds(spec.arms.exception);
  const oldTotal = baselineSeconds * units;
  const exceptions = spec.cases.exception;
  const candidateAt = (exceptionsNow: number) =>
    standardSeconds * (units - exceptionsNow) + exceptionSeconds * exceptionsNow;

  let reversal: string;
  if (candidateAt(exceptions) <= oldTotal) {
    let maxExceptions = exceptions;
    while (maxExceptions < units && candidateAt(maxExceptions + 1) <= oldTotal) {
      maxExceptions += 1;
    }
    const saved = minutes(oldTotal - candidateAt(exceptions));
    reversal =
      "The routed week uses " +
      saved +
      " minutes less at this mix; it stops winning above " +
      maxExceptions +
      " exceptions of " +
      units +
      ".";
  } else {
    let tie = 0;
    while (tie < units && candidateAt(tie) > oldTotal) tie += 1;
    if (tie < units) {
      const standardTie = (oldTotal - exceptionSeconds * exceptions) / Math.max(units - exceptions, 1);
      reversal =
        "The routed week costs " +
        minutes(candidateAt(exceptions) - oldTotal) +
        " minutes more at this mix; at " +
        exceptions +
        " exceptions the standard arm must fall below " +
        minutes(standardTie) +
        " minutes to beat the old route, and it wins above " +
        tie +
        " exceptions.";
      if (candidateAt(units) <= oldTotal) {
        reversal += " Routing every case to the exception arm would win.";
      }
    } else {
      reversal =
        "Even at zero exceptions the routed week uses more minutes than the old " +
        minutes(oldTotal) +
        "-minute week; shorten the standard arm or raise the reviewer pool.";
    }
  }

  const overloadedPool = result.ledger.pools.find((pool) => pool.state === "blocked") ?? null;
  const heldGate = Object.entries(result.ledger.heldByReason).at(0) ?? null;
  const overloaded = overloadedPool
    ? {
        pool: overloadedPool.id,
        demandMinutes: minutes(overloadedPool.demandSeconds),
        availableMinutes: minutes(overloadedPool.availableSeconds ?? 0),
      }
    : null;
  const stopper = heldGate ? { gate: heldGate[0], count: heldGate[1] } : null;

  const changes: RoutedComparison["changes"] = [];
  if (overloaded) {
    changes.push({
      id: "overloaded",
      target: "map-new-pool-" + overloaded.pool,
      text:
        overloaded.pool +
        " demands " +
        overloaded.demandMinutes +
        " of " +
        overloaded.availableMinutes +
        " minutes; " +
        result.ledger.deferred +
        " case(s) defer.",
    });
  }
  if (stopper) {
    changes.push({
      id: "hold",
      target: "map-new-split",
      text: stopper.gate + " holds " + stopper.count + " case(s) before exception review.",
    });
  }
  changes.push({ id: "reversal", target: "map-old-step", text: reversal });

  return {
    oldUnits,
    oldMinutes,
    newUnits: result.ledger.completed,
    newMinutes,
    overloaded,
    stopper,
    reversal,
    changes,
  };
}
