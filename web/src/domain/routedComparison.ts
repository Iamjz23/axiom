import { MISSING_CLASSIFICATION, routedSweepCohort, simulateRouted } from "../engine/routed.mjs";
import type { RoutedResult, RoutedSpec } from "../engine/routed.mjs";
import { routedSpecCounts } from "./routedProjection";
import { sameCompletionMinutesSentence } from "./sweep";

/**
 * Old route versus the routed week (handbook M3.4, sensitivity contract).
 *
 * The old route is run through the SAME solver as the routed week: one serial
 * arm at the recorded baseline time per case, the same intake, the same pools
 * and capacities, the same arrival order. Nothing about it is a closed form, so a
 * capacity limit hits both sides the same way.
 *
 * Minutes require identical, eligible completions. A strict superset can win on
 * throughput alone; displacing a different case cannot. "What would reverse the decision" comes from running
 * the solver at every exception count 0..N at the current capacity and reading
 * the verdict off each run; it is enumeration, not an algebraic threshold.
 */
export type RoutedVerdict = "ahead" | "tie" | "behind" | "unknown";

export type RoutedSweepRow = {
  exceptions: number;
  newCompleted: number;
  newSeconds: number;
  oldCompleted: number;
  oldSeconds: number;
  verdict: RoutedVerdict;
  /** Old minus new occupied minutes, only for the same eligible completions. */
  releasedMinutes: number | null;
};

export type RoutedComparison = {
  /** The pool whose occupied time is compared (the pool both arms draw on). */
  pool: string;
  oldUnits: number;
  oldMinutes: number;
  newUnits: number;
  newMinutes: number;
  basis: "minutes_at_same_completions" | "throughput" | "unknown";
  /** Old minus new occupied minutes; null unless the completions are equal and known. */
  releasedMinutes: number | null;
  /** New minus old completions; null when either side has unresolved cases. */
  throughputDelta: number | null;
  basisText: string;
  overloaded: { pool: string; demandMinutes: number; availableMinutes: number } | null;
  stopper: { gate: string; count: number; kind: "held" | "rejected" } | null;
  reversal: string;
  sweep: RoutedSweepRow[];
  /** Exception counts actually evaluated, and how many were left out by the cap. */
  coverage: { from: number; to: number; omitted: number };
  changes: Array<{ id: string; text: string; target: string }>;
  /** The old route's own ledger from the same solver, so a frozen run can record both sides. */
  oldLedger: RoutedResult["ledger"];
  /**
   * R5-9: the per-case time the old route was PINNED at, recorded on the split. The
   * old route is run at exactly this time; it is not read from the baseline board.
   */
  oldRouteSeconds: number;
};

/** The sentence that states the pin (R5-9), shown on screen and kept in the run record. */
export function pinnedRouteText(seconds: number, pool: string): string {
  return (
    "The old route is pinned at " + seconds + " seconds per case on " + pool +
    ", the time recorded on the split; it is not re-read from the baseline board."
  );
}

/** The handbook's sweep budget: never evaluate more than this many mixes. */
export const MAX_SWEEP_POINTS = 400;

function minutes(seconds: number): number {
  // Keep a one-second difference visible, including its sign.
  return Math.round((seconds / 60) * 100) / 100;
}

/** The pool both arms draw on; otherwise the busiest non-intake pool. */
function comparedPool(spec: RoutedSpec, result: RoutedResult): string | null {
  const used = (steps: Array<{ poolId: string }>) => new Set(steps.map((step) => step.poolId));
  const standard = used(spec.arms.standard);
  const shared = [...used(spec.arms.exception)].filter((id) => standard.has(id));
  if (shared.length > 0) return shared[0];
  const candidates = result.ledger.pools.filter(
    (pool) => pool.id !== spec.intake?.poolId && pool.demandSeconds > 0,
  );
  return (candidates[0] ?? result.ledger.pools[0])?.id ?? null;
}

function poolSeconds(result: RoutedResult, poolId: string): number {
  return result.ledger.pools.find((pool) => pool.id === poolId)?.usedSeconds ?? 0;
}

function verdictOf(
  now: { completed: number; seconds: number; known: boolean },
  old: { completed: number; seconds: number; known: boolean },
): RoutedVerdict {
  if (!now.known || !old.known) return "unknown";
  if (now.completed !== old.completed) return now.completed > old.completed ? "ahead" : "behind";
  if (now.seconds === old.seconds) return "tie";
  return now.seconds < old.seconds ? "ahead" : "behind";
}

function span(values: number[]): string {
  return values.length === 1 ? String(values[0]) : values[0] + "–" + values[values.length - 1];
}

/**
 * The minutes-at-same-completions sentence (D-33): "This redesign saves five
 * reviewer minutes at three exceptions, ties at four, and costs five at five."
 * Rows without equal completions are omitted rather than turned into a saving.
 */
export function routedMinutesAtSameCompletionsSentence(
  rows: Array<{ exceptions: number; releasedMinutes: number | null }>,
  poolLabel: string,
): string | null {
  return sameCompletionMinutesSentence(
    rows
      .filter(
        (row): row is { exceptions: number; releasedMinutes: number } =>
          row.releasedMinutes !== null && Number.isFinite(row.releasedMinutes),
      )
      .map((row) => ({ value: row.exceptions, minutes: row.releasedMinutes })),
    poolLabel,
    "exceptions",
  );
}

/** Consecutive exception counts with one verdict, as "ahead at 0–3, ties at 4, behind at 5–10". */
function describeSweep(rows: RoutedSweepRow[]): string {
  const groups: Array<{ verdict: RoutedVerdict; values: number[] }> = [];
  for (const row of rows) {
    const last = groups[groups.length - 1];
    if (last && last.verdict === row.verdict) last.values.push(row.exceptions);
    else groups.push({ verdict: row.verdict, values: [row.exceptions] });
  }
  const word: Record<RoutedVerdict, string> = {
    ahead: "ahead",
    tie: "ties",
    behind: "behind",
    unknown: "unknown",
  };
  return groups.map((group) => word[group.verdict] + " at " + span(group.values)).join(", ");
}

/** A crossing of *counts*, never a verdict. The caller must check capacities. */
export function countCrossing(rows: Array<{ exceptions: number; completed: number }>, old: number) {
  const index = rows.findIndex((row, i) => i > 0 && row.completed < old && rows[i - 1].completed >= old);
  return index < 1 ? null : { left: rows[index - 1], right: rows[index] };
}

export function compareRouted(
  spec: RoutedSpec,
  result: RoutedResult,
  baselineSeconds: number | null,
): RoutedComparison | null {
  if (!baselineSeconds || baselineSeconds <= 0 || !Number.isInteger(baselineSeconds)) return null;
  const pool = comparedPool(spec, result);
  if (!pool) return null;

  const specCounts = routedSpecCounts(spec.cases);
  const classified = specCounts.standard + specCounts.exception;
  const missing = specCounts.missing;

  // Keep observed identity and order even when the control uses a single arm.
  // The control has no exception hold: a non-passing gate cannot be treated as
  // a speedup just because the routed week skipped work.
  const oldSpec: RoutedSpec = {
    ...spec,
    cases: Array.isArray(spec.cases)
      ? spec.cases.map((entry) => ({ ...entry, route: "standard" as const }))
      : { standard: spec.requestedUnits, exception: 0, missing: 0 },
    order: Array.isArray(spec.cases) ? "observed" : spec.order,
    missing: null,
    hold: null,
    arms: {
      standard: [{ id: "old-route", title: "Old route", poolId: pool, seconds: baselineSeconds }],
      exception: [],
    },
  };
  let oldResult: RoutedResult;
  try {
    oldResult = simulateRouted(oldSpec);
  } catch {
    return null;
  }
  const oldSide = {
    completed: oldResult.ledger.completed,
    seconds: poolSeconds(oldResult, pool),
    known: oldResult.ledger.capacityUnknown === 0,
  };
  const newSide = {
    completed: result.ledger.completed,
    seconds: poolSeconds(result, pool),
    known: result.ledger.capacityUnknown === 0,
  };

  const oldUnits = oldSide.completed;
  const oldMinutes = minutes(oldSide.seconds);
  const newMinutes = minutes(newSide.seconds);
  const observed = Array.isArray(spec.cases);
  const aligned = oldResult.trace.length === result.trace.length &&
    oldResult.trace.every((entry, i) => entry.id === result.trace[i].id && entry.basis === result.trace[i].basis);
  // Test exact inclusion in the full ordered traces, not just the totals.
  const displaced = aligned && oldResult.trace.some((entry, i) => {
    const before = entry.disposition === "completed";
    const after = result.trace[i].disposition === "completed";
    return oldUnits <= newSide.completed ? before && !after : after && !before;
  });
  const oldPrefix = oldResult.trace.every((entry, i) => (entry.disposition === "completed") === (i < oldUnits));
  const holdUnresolved = !!spec.hold && !spec.gates?.some((gate) => gate.id === spec.hold?.gateId && gate.state === "pass");
  const blockedEligibility = (exceptions: number, stopped: boolean) =>
    stopped || oldResult.ledger.held > 0 || oldResult.ledger.rejected > 0 ||
    (missing > 0 && spec.missing?.disposition === "hold") ||
    (holdUnresolved && (exceptions > 0 || (missing > 0 && spec.missing?.disposition === "exception")));
  const eligibilityDiffers = blockedEligibility(specCounts.exception, result.ledger.held > 0 || result.ledger.rejected > 0);

  let basis: RoutedComparison["basis"];
  let releasedMinutes: number | null = null;
  let throughputDelta: number | null = null;
  let basisText: string;
  if (!oldSide.known || !newSide.known) {
    basis = "unknown";
    basisText =
      "A pool has no recorded capacity, so how many cases complete is unknown; neither minutes nor throughput are compared.";
  } else if (!aligned || displaced || eligibilityDiffers || (!oldUnits && !newSide.completed)) {
    basis = "unknown";
    const reason = !aligned ? "Arrival identities or order cannot be matched."
      : eligibilityDiffers ? "Release eligibility is not established for the same cases."
      : displaced ? (observed ? "The routes complete different cases." : "The routes complete different modeled positions.")
      : "Neither route completed any cases.";
    basisText = reason + " Counts only (" + oldUnits + " old, " + newSide.completed +
      " routed); minutes are not compared and no winner is established.";
    if (aligned && oldUnits !== newSide.completed) throughputDelta = newSide.completed - oldUnits;
  } else if (oldSide.completed === newSide.completed) {
    basis = "minutes_at_same_completions";
    releasedMinutes = minutes(oldSide.seconds - newSide.seconds);
    basisText =
      "Compared at the same " + newSide.completed + " completions: " + pool + " minutes released = old minus routed.";
  } else {
    basis = "throughput";
    throughputDelta = newSide.completed - oldSide.completed;
    basisText =
      "The completions differ (" + oldSide.completed + " old, " + newSide.completed + " routed), so " + pool +
      " minutes are not compared; the routed week " +
      (throughputDelta > 0 ? "completes " + throughputDelta + " more." : "completes " + -throughputDelta + " fewer.");
  }

  if (!observed && basis !== "unknown") basisText += " Based on modeled arrival positions, not observed cases.";

  // Enumerate the exception counts through the solver at the current capacity.
  let from = 0;
  let to = classified;
  if (observed) {
    // An observed queue says nothing about the order at a different mix.
    // Never splice standard-first scenarios around an observed verdict.
    from = to = specCounts.exception;
  } else if (classified + 1 > MAX_SWEEP_POINTS) {
    from = Math.max(0, Math.min(specCounts.exception - Math.floor(MAX_SWEEP_POINTS / 2), classified - MAX_SWEEP_POINTS + 1));
    to = from + MAX_SWEEP_POINTS - 1;
  }
  const sweep: RoutedSweepRow[] = [];
  for (let exceptions = from; exceptions <= to; exceptions += 1) {
    const point = exceptions === specCounts.exception
      ? null
      : routedSweepCohort({
          ...spec,
          cases: { standard: classified - exceptions, exception: exceptions, missing },
        }, pool);
    const now = point ?? newSide;
    // Only the modeled control's prefix is inferred, and only after checking
    // its full trace. A gap before the smaller count means no proven subset.
    const comparable = point
      ? oldPrefix && !blockedEligibility(exceptions, point.stopped) &&
        (oldUnits > 0 || point.completed > 0) && point.leadingCompletions >= Math.min(oldUnits, point.completed)
      : basis !== "unknown";
    const verdict = comparable ? verdictOf(now, oldSide) : "unknown";
    sweep.push({
      exceptions,
      newCompleted: now.completed,
      newSeconds: now.seconds,
      oldCompleted: oldSide.completed,
      oldSeconds: oldSide.seconds,
      verdict,
      releasedMinutes:
        verdict !== "unknown" && now.completed === oldSide.completed
          ? minutes(oldSide.seconds - now.seconds)
          : null,
    });
  }
  const coverage = { from, to, omitted: classified + 1 - sweep.length };

  const here = sweep.find((row) => row.exceptions === specCounts.exception) ?? null;
  const firstBehind = sweep.find((row) => row.verdict === "behind") ?? null;
  const rawCrossing = eligibilityDiffers && !firstBehind && spec.pools.every((p) => p.availableSeconds != null)
    ? countCrossing(sweep.map((row) => ({ exceptions: row.exceptions, completed: row.newCompleted })), oldUnits)
    : null;
  const headline =
    basis === "minutes_at_same_completions" && here
      ? "At " + specCounts.exception + " exceptions of " + classified + " the routed week " +
        (here.verdict === "tie"
          ? "uses the same " + pool + " minutes as the old route for the same " + here.newCompleted + " completions."
          : "uses " + Math.abs(releasedMinutes ?? 0) + " " + pool + " minutes " +
            ((releasedMinutes ?? 0) > 0 ? "less" : "more") +
            " than the old route for the same " + here.newCompleted + " completions.")
      : basis === "throughput"
        ? "At " + specCounts.exception + " exceptions of " + classified + " the routed week completes " +
          newSide.completed + " against " + oldSide.completed + " for the old route; " + pool +
          " minutes are not compared because the completions differ."
        : "At " + specCounts.exception + " exceptions of " + classified + ": " + basisText;
  const reversal =
    headline +
    (observed
      ? " Only the observed order was evaluated. Use a scenario to vary the mix: "
      : " Running the solver at " + from + "-" + to + " exceptions at this capacity: ") +
    describeSweep(sweep) +
    (firstBehind
      ? " (first behind at " + firstBehind.exceptions + (firstBehind.exceptions === 1 ? " exception)" : " exceptions)")
      : rawCrossing ? " (completion count only: first behind at " + rawCrossing.right.exceptions + " exceptions; not a verdict)"
      : "") +
    "." +
    (coverage.omitted > 0
      ? " " + coverage.omitted + " other exception count(s) were not evaluated."
      : "");

  const overloadedPool = result.ledger.pools.find((entry) => entry.state === "blocked") ?? null;
  const heldGate = Object.entries(result.ledger.heldByReason).at(0) ?? null;
  const refusedGate = Object.entries(result.ledger.rejectedByReason).at(0) ?? null;
  const overloaded = overloadedPool
    ? {
        pool: overloadedPool.id,
        demandMinutes: minutes(overloadedPool.demandSeconds),
        availableMinutes: minutes(overloadedPool.availableSeconds ?? 0),
      }
    : null;
  // A refusal is a definite answer and outranks a wait (contract: among several
  // non-passing release gates a refusal wins), so it names the stopper.
  const stopper: RoutedComparison["stopper"] = refusedGate
    ? { gate: refusedGate[0], count: refusedGate[1], kind: "rejected" }
    : heldGate
      ? { gate: heldGate[0], count: heldGate[1], kind: "held" }
      : null;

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
    const placement =
      stopper.gate === MISSING_CLASSIFICATION
        ? " after intake (no triage attribute)"
        : spec.hold?.placement === "after_exception"
          ? " after exception review"
          : " before exception review";
    changes.push({
      id: "hold",
      target: "map-new-split",
      text:
        stopper.gate +
        (stopper.kind === "rejected" ? " refuses " : " holds ") +
        stopper.count +
        " case(s)" +
        placement +
        ".",
    });
  }
  if (result.ledger.capacityUnknown > 0) {
    changes.push({
      id: "capacity-unknown",
      target: "map-new-split",
      text:
        result.ledger.capacityUnknown +
        " case(s) depend on missing capacity, directly or through earlier work; whether they complete is unknown.",
    });
  }
  changes.push({ id: "reversal", target: "map-old-step", text: reversal });

  return {
    pool,
    oldUnits,
    oldMinutes,
    newUnits: result.ledger.completed,
    newMinutes,
    basis,
    releasedMinutes,
    throughputDelta,
    basisText,
    overloaded,
    stopper,
    reversal,
    sweep,
    coverage,
    changes,
    oldLedger: oldResult.ledger,
    oldRouteSeconds: baselineSeconds,
  };
}
