import { compareEligibility, sideOf, type CompareSide } from "./compare";
import type { ComparisonPolicy } from "./comparisonBoundary";
import type { BoardEdge, BoardNode } from "./types";

/**
 * Handbook M1.2: one integer sweep for one uncertain input, with explicit
 * states. The earlier version overloaded `0` for "tie" and "unknown", so three
 * unknown comparisons produced the headline "the preferred option does not
 * change"; and validation resolved a pool as `resourceId ?? node.id` while the
 * mutation matched `resourceId` alone, so an id-only capacity card reported the
 * same served count at 11 and 12 available minutes (the fixture below).
 *
 * A sweep answers one question the three sampled volumes cannot: *where* does
 * the preferred option change, and where does the engine's output jump because a
 * batch boundary was crossed. Unknown values are never silently folded into a
 * tie, and every limit is returned as text the screen reader and the printed
 * panel can read.
 */

export type SweepInput =
  | { kind: "availableMinutes"; poolId: string }
  | { kind: "activeMinutes"; nodeId: string }
  | { kind: "requestedUnits" };

/**
 * Which branch (or branches) the swept value moves. A sensitivity question is
 * only meaningful when it says whose input changed: the candidate's own step,
 * the baseline's, or the same input on both. The default keeps the original
 * behaviour (both), so the frozen comparison sweep and the replay agree.
 */
export type SweepScope = "both" | "left" | "right";

/** The three objectives the sensitivity picker offers. */
export type SweepMetric = "served" | "contribution" | "minutes";

/**
 * Named preference states. `equal` is a tie with both numbers present;
 * `unknown` means one side has no number; `ineligible` means a side has no
 * computed result at all (a broken or incomplete route).
 */
export type Preference = "left" | "right" | "equal" | "unknown" | "ineligible";

export type SweepPoint = {
  value: number;
  /**
   * The metric as each side reports it; null means the side cannot answer.
   * These are display conveniences: above 2^53 a Number cannot tell one cent
   * from the next, so ranking and exact display read `leftExact`/`rightExact`.
   */
  left: number | null;
  right: number | null;
  /** The exact integer, as a decimal string (cents, ticks or a count). */
  leftExact?: string | null;
  rightExact?: string | null;
  /**
   * The completions each side reported. Present on a minutes sweep, where
   * occupied time is only comparable at the same number of completions.
   */
  leftServed?: number | null;
  rightServed?: number | null;
  preference: Preference;
  /** Why this point is not `left`/`right`, when it is not. */
  reason: string | null;
};

export type SweepResult = {
  input: SweepInput;
  /** First and last values actually tested (after clamping and capping). */
  from: number;
  to: number;
  /** The bounds the caller asked for, before clamping and capping. */
  requestedFrom: number;
  requestedTo: number;
  /** What the swept number means, for the summary and the column heading. */
  unit: string;
  points: SweepPoint[];
  /**
   * Values where the preferred side changed. These are the answer: "the decision
   * flips at 16", not the 40 rows behind it.
   */
  crossings: number[];
  /**
   * Values where a side's own number jumped by more than one step, which is what
   * a batch boundary looks like from outside.
   */
  jumps: Array<{
    value: number;
    side: "left" | "right";
    from: number;
    to: number;
    /** Exact decimal strings for the same two numbers. */
    fromExact?: string;
    toExact?: string;
  }>;
  /** Points where both sides reported a number (left, right or equal). */
  usable: number;
  /** Points where one side's metric is unknown. */
  unknown: number;
  /** Points where a side has no computed result at all. */
  ineligible: number;
  /** What the sweep could not do, said rather than implied. */
  limits: string[];
};

/**
 * One resolver for a pool's identity, used by validation, mutation and the
 * operator's heading. The engine derives it as `resourceId ?? node.id`; matching
 * only `resourceId` in the writer was the M1.2 defect.
 */
export function poolNodeId(node: BoardNode): string {
  return node.data.resourceId ?? node.id;
}

function unitOf(input: SweepInput): string {
  if (input.kind === "availableMinutes") return "minutes available";
  if (input.kind === "activeMinutes") return "minutes per case";
  return "requested units";
}

function targets(input: SweepInput, node: BoardNode): boolean {
  if (input.kind === "availableMinutes") {
    return node.data.family === "constraint" && poolNodeId(node) === input.poolId;
  }
  if (input.kind === "activeMinutes") {
    return node.data.family === "process" && node.id === input.nodeId;
  }
  return false;
}

function applyValue(
  nodes: BoardNode[],
  input: SweepInput,
  value: number,
  requestedUnits: number,
  apply: boolean,
): { nodes: BoardNode[]; requestedUnits: number } {
  if (input.kind === "requestedUnits") {
    return { nodes, requestedUnits: apply ? value : requestedUnits };
  }
  if (!apply) return { nodes, requestedUnits };
  const next = nodes.map((node) => {
    if (!targets(input, node)) return node;
    if (input.kind === "availableMinutes") {
      return { ...node, data: { ...node.data, availableSeconds: value * 60 } };
    }
    return { ...node, data: { ...node.data, activeSeconds: value * 60 } };
  });
  // Only the requested-volume sweep moves the volume. Returning `value` here for
  // a minutes form rewrote the volume as a side effect.
  return { nodes: next, requestedUnits };
}

/**
 * The metric as an exact integer. Cents and ticks arrive as decimal strings and
 * are compared as BigInt: `Number()` on a string above 2^53 rounds, so two
 * amounts one cent apart could read as a tie (or as the wrong winner).
 */
function exactOf(
  side: CompareSide,
  metric: "served" | "contribution" | "minutes",
  poolId?: string,
): bigint | null {
  const asBig = (value: string | number | null | undefined): bigint | null => {
    if (value === null || value === undefined) return null;
    try {
      return BigInt(value);
    } catch {
      return null;
    }
  };
  if (metric === "served") return side.served === null ? null : asBig(side.served);
  if (metric === "contribution") return asBig(side.contributionCents);
  // Occupied time is read from the binding pool's EXACT load. `minutesTicks`
  // falls back to the floor of an incomplete load, which is not a measurement.
  const result = side.projection.result;
  const pools = (result?.feasible?.pools ?? result?.requested.pools ?? []) as Array<{
    id: string;
    usedTicks?: string | null;
  }>;
  // The picker may name the pool whose minutes it means. Without a name, the
  // binding pool is used; a named pool that a side does not have is unknown,
  // never silently replaced by a different pool.
  const binding = pools.find((pool) => pool.id === (poolId ?? side.bindingPool));
  return asBig(binding?.usedTicks ?? null);
}

const domainMax = (input: SweepInput): number =>
  input.kind === "requestedUnits" ? 10_000 : 1_000_000;

export function sweepOf(input: {
  left: SweepSide;
  right: SweepSide;
  sweep: SweepInput;
  from: number;
  to: number;
  metric?: SweepMetric;
  /** Which branch moves; default both, which is what the frozen sweep uses. */
  scope?: SweepScope;
  /** The pool whose exact occupied minutes the minutes objective means. */
  poolId?: string;
}, policy: ComparisonPolicy = "current"): SweepResult {
  const metric = input.metric ?? "served";
  const higherIsBetter = metric !== "minutes";
  const scope = input.scope ?? "both";
  const limits: string[] = [];
  const empty = (reason: string, bounds?: { from: number; to: number }): SweepResult => ({
    input: input.sweep,
    from: bounds?.from ?? input.from,
    to: bounds?.to ?? input.from,
    requestedFrom: input.from,
    requestedTo: input.to,
    unit: unitOf(input.sweep),
    points: [],
    crossings: [],
    jumps: [],
    usable: 0,
    unknown: 0,
    ineligible: 0,
    limits: [reason],
  });

  // --- target resolution (one rule for validation and mutation) -------------
  if (input.sweep.kind === "availableMinutes" || input.sweep.kind === "activeMinutes") {
    const named = input.sweep.kind === "availableMinutes" ? input.sweep.poolId : input.sweep.nodeId;
    if (input.sweep.kind === "activeMinutes") {
      // A time sweep must land on a process; naming a capacity card is a
      // different question and is refused by name.
      const other = [...input.left.nodes, ...input.right.nodes].find(
        (node) => node.id === named && node.data.family !== "process",
      );
      if (other) {
        return empty(
          `Active time belongs to a process card; “${named}” is a ${other.data.family} card.`,
        );
      }
    }
    const onLeft = input.left.nodes.some((node) => targets(input.sweep, node));
    const onRight = input.right.nodes.some((node) => targets(input.sweep, node));
    if (!onLeft && !onRight) {
      const what = input.sweep.kind === "availableMinutes" ? "pool" : "process card";
      return empty(`No ${what} on either side answers to “${named}”, so there was nothing to sweep.`);
    }
    // Scope is part of the question: naming the baseline and then moving only the
    // candidate would answer a different one. Refuse by name rather than sweep a
    // side that does not hold the input.
    if (scope === "right" && !onRight) {
      return empty(
        `The sweep is scoped to ${input.right.name}, which has no ${input.sweep.kind === "availableMinutes" ? "pool" : "process card"} “${named}”.`,
      );
    }
    if (scope === "left" && !onLeft) {
      return empty(
        `The sweep is scoped to ${input.left.name}, which has no ${input.sweep.kind === "availableMinutes" ? "pool" : "process card"} “${named}”.`,
      );
    }
    const only = onLeft && !onRight ? input.left.name : onRight && !onLeft ? input.right.name : null;
    if (only) {
      limits.push(
        `“${named}” exists only on ${only}; the sweep moves that side and leaves the other branch's own value in place.`,
      );
    }
  }

  // --- bounds against the field's domain -----------------------------------
  if (!Number.isFinite(input.from) || !Number.isFinite(input.to)) {
    return empty("The sweep needs two finite integer bounds; one was not a number.");
  }
  const lowest = Math.min(input.from, input.to);
  const highest = Math.max(input.from, input.to);
  if (!Number.isInteger(lowest) || !Number.isInteger(highest) || lowest < 0) {
    return empty(
      `The sweep needs whole, non-negative values in ${unitOf(input.sweep)}; ${input.from}–${input.to} is not a valid range.`,
    );
  }
  const max = domainMax(input.sweep);
  if (highest > max) limits.push(`Values above ${max} ${unitOf(input.sweep)} are outside what this model accepts; the sweep stops at ${max}.`);
  const cappedHighest = Math.min(highest, max);

  // `stop` is inclusive, so a 400-point sweep covers lowest..lowest+399.
  const stop = Math.min(cappedHighest, lowest + 399);
  if (stop < cappedHighest) {
    limits.push(
      `The range spans ${cappedHighest - lowest + 1} integers; this sweep covered ${lowest} to ${stop} and left ${cappedHighest - stop} unswept so the page stays responsive.`,
    );
  }

  const points: SweepPoint[] = [];
  const jumps: SweepResult["jumps"] = [];
  // A jump is a change in the STEP SIZE, not any change of value: linear growth
  // changes the value at every point, and reporting that as a "batch jump" made
  // the field useless.
  let previous: { left: bigint | null; right: bigint | null } | null = null;
  let previousStep: { left: bigint | null; right: bigint | null } | null = null;

  for (let value = lowest; value <= stop; value += 1) {
    const leftApplied = applyValue(
      input.left.nodes,
      input.sweep,
      value,
      input.left.requestedUnits,
      scope !== "right",
    );
    const rightApplied = applyValue(
      input.right.nodes,
      input.sweep,
      value,
      input.right.requestedUnits,
      scope !== "left",
    );
    const leftSide = sideOf({
      name: input.left.name,
      schema_version: input.left.schema_version,
      nodes: leftApplied.nodes,
      edges: input.left.edges,
      requestedUnits: leftApplied.requestedUnits,
    }, policy);
    const rightSide = sideOf({
      name: input.right.name,
      schema_version: input.right.schema_version,
      nodes: rightApplied.nodes,
      edges: input.right.edges,
      requestedUnits: rightApplied.requestedUnits,
    }, policy);
    const left = exactOf(leftSide, metric, input.poolId);
    const right = exactOf(rightSide, metric, input.poolId);
    // Minutes are only a measure of the same thing when both sides complete the
    // same number of cases (D-29). At different completions the point is
    // unknown, not "the redesign costs twelve minutes" against a side that
    // served two more orders.
    const leftServed = metric === "minutes" ? leftSide.served : null;
    const rightServed = metric === "minutes" ? rightSide.served : null;
    let preference: Preference;
    let reason: string | null = null;
    // The same eligibility test the comparison itself uses (handbook 6.5): an
    // ineligible pair has no preference at all, not a ranking with a footnote.
    const eligibility = compareEligibility(leftSide, rightSide, policy);
    if (!eligibility.comparable) {
      preference = "ineligible";
      reason = eligibility.reasons.join(" ");
    } else if (left === null || right === null) {
      preference = "unknown";
      reason =
        left === null && right === null
          ? `${metric} is unknown on both sides`
          : `${metric} is unknown on ${left === null ? input.left.name : input.right.name}`;
    } else if (
      metric === "minutes" &&
      leftServed !== null &&
      rightServed !== null &&
      leftServed !== rightServed
    ) {
      preference = "unknown";
      reason = `the completions differ (${leftServed} vs ${rightServed}), so minutes are not compared`;
    } else if (left === right) {
      preference = "equal";
    } else {
      preference = (left > right) === higherIsBetter ? "left" : "right";
    }

    if (previous) {
      const step = {
        left: left !== null && previous.left !== null ? left - previous.left : null,
        right: right !== null && previous.right !== null ? right - previous.right : null,
      };
      if (previousStep) {
        for (const side of ["left", "right"] as const) {
          const beforeStep = previousStep[side];
          const nowStep = step[side];
          if (beforeStep !== null && nowStep !== null && beforeStep !== nowStep) {
            const was = previous[side] as bigint;
            const now = (side === "left" ? left : right) as bigint;
            jumps.push({
              value,
              side,
              from: Number(was),
              to: Number(now),
              fromExact: was.toString(),
              toExact: now.toString(),
            });
          }
        }
      }
      previousStep = step;
    }
    previous = { left, right };
    points.push({
      value,
      left: left === null ? null : Number(left),
      right: right === null ? null : Number(right),
      leftExact: left === null ? null : left.toString(),
      rightExact: right === null ? null : right.toString(),
      ...(metric === "minutes" ? { leftServed, rightServed } : {}),
      preference,
      reason,
    });
  }

  const usable = points.filter((point) => point.preference === "left" || point.preference === "right" || point.preference === "equal").length;
  const unknown = points.filter((point) => point.preference === "unknown").length;
  const ineligible = points.filter((point) => point.preference === "ineligible").length;
  if (unknown > 0) {
    limits.push(
      `${unknown} of ${points.length} tested values are unknown on at least one side; only comparable values support the summary.`,
    );
  }
  const completionMismatch = points.filter(
    (point) =>
      point.preference === "unknown" &&
      point.reason !== null &&
      point.reason.startsWith("the completions differ"),
  ).length;
  if (completionMismatch > 0) {
    limits.push(
      `${completionMismatch} tested value(s) complete a different number of cases on each side; occupied minutes are compared only at the same completions.`,
    );
  }
  if (ineligible > 0) {
    const why = [...new Set(points.filter((point) => point.reason && point.preference === "ineligible").map((point) => point.reason as string))];
    limits.push(
      `${ineligible} tested value(s) are not comparable, so no preference is reported for them: ${why.join(" ")}`,
    );
  }
  if (usable === 1) {
    limits.push("Only one comparable value was tested; that cannot establish stability.");
  }
  if (usable > 1 && points.every((point) => point.preference === "equal" || point.preference === "unknown")) {
    limits.push("Every comparable value is a tie; the sweep cannot rank the two sides at those values.");
  }

  const crossings = crossingsIn(points);
  return {
    input: input.sweep,
    from: lowest,
    to: stop,
    requestedFrom: input.from,
    requestedTo: input.to,
    unit: unitOf(input.sweep),
    points,
    crossings,
    jumps,
    usable,
    unknown,
    ineligible,
    limits,
  };
}

/**
 * Every value where the preferred side changed. A change may pass through a
 * tied or unknown point: left, unknown, right is still a reversal, and requiring
 * both neighbours to be decided lost exactly the crossing the sweep exists to
 * report. Exported so the rule itself has a unit test.
 */
export function crossingsIn(points: SweepPoint[]): number[] {
  const crossings: number[] = [];
  let lastDecided: Preference | null = null;
  for (const point of points) {
    if (point.preference !== "left" && point.preference !== "right") continue;
    if (lastDecided && point.preference !== lastDecided) crossings.push(point.value);
    lastDecided = point.preference;
  }
  return crossings;
}

/** The point where a reversal is observed, with the unknown gap it crossed. */
type Reversal = { from: number | null; to: number; unknowns: number[] };

function reversalsIn(result: SweepResult): Reversal[] {
  const reversals: Reversal[] = [];
  let previousDecided: SweepPoint | null = null;
  let between: SweepPoint[] = [];
  for (const point of result.points) {
    if (point.preference !== "left" && point.preference !== "right") {
      between.push(point);
      continue;
    }
    if (previousDecided && point.preference !== previousDecided.preference) {
      reversals.push({
        from: previousDecided.value,
        to: point.value,
        unknowns: between
          .filter((gap) => gap.preference === "unknown")
          .map((gap) => gap.value),
      });
    }
    previousDecided = point;
    between = [];
  }
  return reversals;
}

/** The decision-relevant summary: where it flips, not the table. */
export function sweepSummary(result: SweepResult): string {
  if (result.points.length === 0) {
    return result.limits[0] ?? "No values were tested.";
  }
  const decided = result.points.filter(
    (point) => point.preference === "left" || point.preference === "right",
  );
  if (result.usable === 0 && result.ineligible === result.points.length) {
    const why = result.points.find((point) => point.preference === "ineligible")?.reason;
    return `The two sides are not comparable between ${result.from} and ${result.to}, so no preference is reported${why ? `: ${why}` : "."}`;
  }
  if (result.usable === 0) {
    return `No comparable values between ${result.from} and ${result.to}: every tested value is ${
      result.ineligible > 0 ? "ineligible or unknown" : "unknown"
    } on at least one side.`;
  }
  if (result.usable === 1) {
    const point = result.points.find((candidate) => candidate.preference === "equal" || candidate.preference === "left" || candidate.preference === "right");
    return `Only one comparable value was tested (${point?.value} ${result.unit}); that cannot establish stability.`;
  }
  if (decided.length === 0) {
    return `The two sides tie at every comparable value between ${result.from} and ${result.to}.`;
  }
  const sides = new Set(decided.map((point) => point.preference));
  if (sides.size === 1) {
    const winner = decided[0].preference === "left" ? "The baseline" : "The candidate";
    const ties = result.points.filter((point) => point.preference === "equal").length;
    const tieText =
      ties > 0 ? ` They tie at ${ties} comparable value(s).` : "";
    // R2-8: an ineligible value is as absent from the preference as an unknown
    // one, so the sentence counts both instead of only the unknowns.
    const absent = [
      result.unknown > 0 ? `${result.unknown} value(s) are unknown` : null,
      result.ineligible > 0 ? `${result.ineligible} value(s) are ineligible` : null,
    ].filter((part): part is string => part !== null);
    const gap =
      absent.length === 0
        ? ""
        : ` (${absent.join(" and ")}, so this holds only where both sides report a number)`;
    return `${winner} is preferred wherever the two sides differ between ${result.from} and ${result.to}.${tieText}${gap}`;
  }
  const reversals = reversalsIn(result);
  const parts = reversals.map((reversal) => {
    const missing =
      reversal.unknowns.length === 0
        ? ""
        : ` (values ${reversal.unknowns[0]}–${reversal.unknowns[reversal.unknowns.length - 1]} are unknown, so the precise flip is unknown)`;
    const bracket =
      reversal.from === null
        ? `at ${reversal.to}`
        : `between ${reversal.from} and ${reversal.to}`;
    return bracket + missing;
  });
  return `The preferred option changes ${parts.join("; ")}.`;
}

const WORDS_UNDER_TWENTY = [
  "zero",
  "one",
  "two",
  "three",
  "four",
  "five",
  "six",
  "seven",
  "eight",
  "nine",
  "ten",
  "eleven",
  "twelve",
  "thirteen",
  "fourteen",
  "fifteen",
  "sixteen",
  "seventeen",
  "eighteen",
  "nineteen",
];
const WORDS_TENS = [
  "",
  "",
  "twenty",
  "thirty",
  "forty",
  "fifty",
  "sixty",
  "seventy",
  "eighty",
  "ninety",
];

/** Small integers as words, so a sentence reads like the handbook's prose. */
export function numberWord(value: number): string {
  if (!Number.isInteger(value) || value < 0 || value > 99) return String(value);
  if (value < 20) return WORDS_UNDER_TWENTY[value];
  const tens = Math.floor(value / 10);
  const ones = value % 10;
  return ones === 0 ? WORDS_TENS[tens] : `${WORDS_TENS[tens]}-${WORDS_UNDER_TWENTY[ones]}`;
}

/** A minute amount as words when whole, as a decimal string otherwise. */
export function amountWord(value: number): string {
  const rounded = Math.round(value * 10) / 10;
  return Number.isInteger(rounded) ? numberWord(rounded) : String(rounded);
}

export type MinuteDeltaPoint = { value: number; minutes: number };

/**
 * The sentence the sensitivity contract asks for (D-33): "This redesign saves
 * five reviewer minutes at three exceptions, ties at four, and costs five at
 * five." A positive delta is old minus new, so the redesign (the right side)
 * uses fewer minutes. Only points where both sides complete the same number of
 * cases reach this function; a minutes comparison at different completions is a
 * different question, not a saving.
 */
export function sameCompletionMinutesSentence(
  points: MinuteDeltaPoint[],
  poolLabel: string,
  unitLabel: string,
): string | null {
  const sorted = [...points]
    .filter((point) => Number.isFinite(point.value) && Number.isFinite(point.minutes))
    .sort((left, right) => left.value - right.value);
  if (sorted.length === 0) return null;
  const described = (amount: number, value: number, verb: string) =>
    `${verb} ${amountWord(amount)} ${poolLabel} minutes at ${numberWord(value)} ${unitLabel}`;
  // The canonical form is the three consecutive values around the tie: the last
  // saving, the tie, and the first extra minute.
  const triple = sorted.findIndex(
    (point, index) =>
      point.minutes === 0 &&
      index > 0 &&
      index < sorted.length - 1 &&
      sorted[index - 1].minutes > 0 &&
      sorted[index + 1].minutes < 0 &&
      sorted[index - 1].value + 1 === point.value &&
      point.value + 1 === sorted[index + 1].value,
  );
  if (triple > 0) {
    const save = sorted[triple - 1];
    const tie = sorted[triple];
    const cost = sorted[triple + 1];
    return (
      `This redesign saves ${amountWord(save.minutes)} ${poolLabel} minutes at ${numberWord(save.value)} ${unitLabel}, ` +
      `ties at ${numberWord(tie.value)}, and costs ${amountWord(-cost.minutes)} at ${numberWord(cost.value)}.`
    );
  }
  const save = sorted.find((point) => point.minutes > 0) ?? null;
  const tie =
    sorted.find((point) => point.minutes === 0 && (!save || point.value > save.value)) ?? null;
  const cost =
    sorted.find(
      (point) =>
        point.minutes < 0 && (!save || point.value > save.value) && (!tie || point.value > tie.value),
    ) ?? null;
  if (save && tie && cost) {
    return (
      `This redesign saves ${amountWord(save.minutes)} ${poolLabel} minutes at ${numberWord(save.value)} ${unitLabel}, ` +
      `ties at ${numberWord(tie.value)}, and costs ${amountWord(-cost.minutes)} at ${numberWord(cost.value)}.`
    );
  }
  if (save && tie) {
    return `This redesign ${described(save.minutes, save.value, "saves")}, and ties at ${numberWord(tie.value)}.`;
  }
  if (tie && cost) {
    return `This redesign ties at ${numberWord(tie.value)}, and ${described(-cost.minutes, cost.value, "costs")}.`;
  }
  if (save && cost) {
    return `This redesign ${described(save.minutes, save.value, "saves")}, and ${described(-cost.minutes, cost.value, "costs")}.`;
  }
  if (save) return `This redesign ${described(save.minutes, save.value, "saves")}.`;
  if (cost) return `This redesign ${described(-cost.minutes, cost.value, "costs")}.`;
  const first = sorted[0];
  const last = sorted[sorted.length - 1];
  return first.value === last.value
    ? `This redesign ties at ${numberWord(first.value)} ${unitLabel}.`
    : `This redesign ties at every compared ${unitLabel} (${first.value}–${last.value}).`;
}

/** The same sentence, read from a minutes sweep's same-completion points. */
export function minutesAtSameCompletionsSentence(
  result: SweepResult,
  poolLabel: string,
  unitLabel: string = result.unit,
): string | null {
  const points: MinuteDeltaPoint[] = [];
  for (const point of result.points) {
    if (point.leftServed === undefined || point.rightServed === undefined) continue;
    if (
      point.leftServed === null ||
      point.rightServed === null ||
      point.leftServed !== point.rightServed
    ) {
      continue;
    }
    if (
      point.leftExact === null ||
      point.leftExact === undefined ||
      point.rightExact === null ||
      point.rightExact === undefined
    ) {
      continue;
    }
    let ticks: bigint;
    try {
      ticks = BigInt(point.leftExact) - BigInt(point.rightExact);
    } catch {
      continue;
    }
    points.push({ value: point.value, minutes: Number(ticks) / 600_000 });
  }
  return sameCompletionMinutesSentence(points, poolLabel, unitLabel);
}

export type SweepSide = { name: string; schema_version?: number; nodes: BoardNode[]; edges: BoardEdge[]; requestedUnits: number };

/**
 * The one volume sweep the comparison shows, freezes and exports: ten units
 * either side of the request, on completed units. The panel, the frozen run and
 * the Markdown all call this, so none of them can report a different range.
 */
export function comparisonSweep(left: SweepSide, right: SweepSide, requestedUnits: number,
  policy: ComparisonPolicy = "current"): SweepResult {
  return sweepOf({
    left: { ...left, requestedUnits },
    right: { ...right, requestedUnits },
    sweep: { kind: "requestedUnits" },
    from: Math.max(0, requestedUnits - 10),
    to: requestedUnits + 10,
    metric: "served",
  }, policy);
}

/** How much of the requested range was actually tested, in whole values. */
export function sweepCoverage(result: SweepResult): { tested: number; requested: number | null; omitted: number | null } {
  const tested = result.points.length;
  const low = Math.min(result.requestedFrom, result.requestedTo);
  const high = Math.max(result.requestedFrom, result.requestedTo);
  if (!Number.isFinite(low) || !Number.isFinite(high)) return { tested, requested: null, omitted: null };
  const requested = Math.floor(high) - Math.ceil(low) + 1;
  if (requested < 0) return { tested, requested: null, omitted: null };
  return { tested, requested, omitted: Math.max(0, requested - tested) };
}

/** The coverage sentence shown on screen and carried into the export. */
export function sweepCoverageLine(result: SweepResult): string {
  const { omitted } = sweepCoverage(result);
  return (
    `Tested ${result.from}–${result.to} of ${result.requestedFrom}–${result.requestedTo} ${result.unit}; ` +
    `${result.usable} comparable, ${result.unknown} unknown` +
    `${result.ineligible > 0 ? `, ${result.ineligible} ineligible` : ""}` +
    `${omitted === null ? "" : `; ${omitted} requested value(s) omitted`}.`
  );
}

/** What a frozen run records beside its rows. */
export function sweepRecord(result: SweepResult) {
  return {
    summary: sweepSummary(result),
    limits: result.limits,
    from: result.from,
    to: result.to,
    requestedFrom: result.requestedFrom,
    requestedTo: result.requestedTo,
    unit: result.unit,
    usable: result.usable,
    unknown: result.unknown,
    ineligible: result.ineligible,
    omitted: sweepCoverage(result).omitted,
  };
}
