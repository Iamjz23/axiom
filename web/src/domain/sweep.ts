import { sideOf, type CompareSide } from "./compare";
import type { BoardEdge, BoardNode } from "./types";

/**
 * Handbook 6.5, scenario cases (line 372): "Add an integer sweep for one
 * uncertain input to locate crossings and batch jumps. With multiple inputs show
 * the observed combinations; avoid implying all cross-products are possible."
 *
 * A sweep answers one question the three sampled volumes cannot: *where* does the
 * preferred option change, and where does the engine's output jump because a
 * batch boundary was crossed? Crossing points are the decision-relevant output;
 * every integer value in between is not.
 */

export type SweepInput =
  | { kind: "availableMinutes"; poolId: string }
  | { kind: "activeMinutes"; nodeId: string }
  | { kind: "requestedUnits" };

export type SweepPoint = {
  value: number;
  /** The metric the comparison is ranked on, per side. */
  left: number | null;
  right: number | null;
  /** -1 left better, 1 right better, 0 tie or undecidable. */
  preference: -1 | 0 | 1;
};

export type SweepResult = {
  input: SweepInput;
  from: number;
  to: number;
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
  jumps: Array<{ value: number; side: "left" | "right"; from: number; to: number }>;
  /** What the sweep could not do, said rather than implied. */
  limits: string[];
};

function applyValue(
  nodes: BoardNode[],
  input: SweepInput,
  value: number,
  requestedUnits: number,
): { nodes: BoardNode[]; requestedUnits: number } {
  if (input.kind === "requestedUnits") {
    return { nodes, requestedUnits: value };
  }
  const next = nodes.map((node) => {
    if (input.kind === "availableMinutes") {
      return node.data.family === "constraint" && node.data.resourceId === input.poolId
        ? { ...node, data: { ...node.data, availableSeconds: value * 60 } }
        : node;
    }
    return node.id === input.nodeId
      ? { ...node, data: { ...node.data, activeSeconds: value * 60 } }
      : node;
  });
  // Only the requested-volume sweep moves the volume. Returning `value` here for
  // a minutes form rewrote the volume as a side effect, so a sweep of 100..102
  // minutes actually ran at 100..102 units.
  return { nodes: next, requestedUnits: requestedUnits };
}

function metricOf(side: CompareSide, metric: "served" | "contribution" | "minutes"): number | null {
  if (metric === "served") return side.served;
  if (metric === "contribution") {
    return side.contributionCents === null ? null : Number(side.contributionCents);
  }
  return side.minutesTicks === null ? null : Number(side.minutesTicks);
}

export function sweepOf(input: {
  left: { name: string; nodes: BoardNode[]; edges: BoardEdge[]; requestedUnits: number };
  right: { name: string; nodes: BoardNode[]; edges: BoardEdge[]; requestedUnits: number };
  sweep: SweepInput;
  from: number;
  to: number;
  metric?: "served" | "contribution" | "minutes";
  /** Higher is better for served and contribution; lower for minutes. */
}): SweepResult {
  const metric = input.metric ?? "served";
  const higherIsBetter = metric !== "minutes";
  const limits: string[] = [];

  // A sweep that changes nothing is not a result. Naming a pool or a step that
  // the branch does not have made every point identical while the summary still
  // read as a finding, so the input is checked before the run.
  if (input.sweep.kind === "availableMinutes") {
    const poolId = input.sweep.poolId;
    // The engine derives a pool's identity as resourceId ?? node.id, so a capacity
    // card that carries only its node id is a real pool. Matching resourceId alone
    // rejected it and reported "nothing to sweep".
    const known = [...input.left.nodes, ...input.right.nodes].some(
      (node) =>
        node.data.family === "constraint" &&
        (node.data.resourceId ?? node.id) === poolId,
    );
    if (!known) {
      return {
        input: input.sweep,
        from: Math.min(input.from, input.to),
        to: Math.min(input.from, input.to),
        points: [],
        crossings: [],
        jumps: [],
        limits: [
          `No pool on either side uses “${poolId}”, so there was nothing to sweep.`,
        ],
      };
    }
  }
  if (input.sweep.kind === "activeMinutes") {
    const nodeId = input.sweep.nodeId;
    const known = [...input.left.nodes, ...input.right.nodes].some((node) => node.id === nodeId);
    if (!known) {
      return {
        input: input.sweep,
        from: Math.min(input.from, input.to),
        to: Math.min(input.from, input.to),
        points: [],
        crossings: [],
        jumps: [],
        limits: [`No card with id “${nodeId}” is on either side, so there was nothing to sweep.`],
      };
    }
  }
  const lowest = Math.min(input.from, input.to);
  const highest = Math.max(input.from, input.to);
  // A bound that is not a number cannot sweep anything, and letting it through
  // printed a confident sentence about "between NaN and NaN".
  if (!Number.isFinite(lowest) || !Number.isFinite(highest)) {
    return {
      input: input.sweep,
      from: Number.isFinite(lowest) ? lowest : 0,
      to: Number.isFinite(highest) ? highest : 0,
      points: [],
      crossings: [],
      jumps: [],
      limits: ["The sweep needs two finite integer bounds; one was not a number."],
    };
  }
  // `stop` is inclusive, so a 400-point sweep covers lowest..lowest+399.
  const stop = Math.min(highest, lowest + 399);
  if (stop < highest) {
    limits.push(
      `The range spans ${highest - lowest + 1} integers; this sweep covered ${lowest} to ${stop} and left ${highest - stop} unswept so the page stays responsive.`,
    );
  }
  const points: SweepPoint[] = [];
  const jumps: SweepResult["jumps"] = [];
  // A jump is a change in the STEP SIZE, not any change of value: linear growth
  // changes the value at every point, and reporting that as a "batch jump" made
  // the field useless - 14 "jumps" on a straight line. A batch boundary is where
  // the step itself changes, which is the second difference.
  let previous: { left: number | null; right: number | null } | null = null;
  let previousStep: { left: number | null; right: number | null } | null = null;

  for (let value = lowest; value <= stop; value += 1) {
    const leftApplied = applyValue(
      input.left.nodes,
      input.sweep,
      value,
      input.left.requestedUnits,
    );
    const rightApplied = applyValue(
      input.right.nodes,
      input.sweep,
      value,
      input.right.requestedUnits,
    );
    const leftSide = sideOf({
      name: input.left.name,
      nodes: leftApplied.nodes,
      edges: input.left.edges,
      requestedUnits: leftApplied.requestedUnits,
    });
    const rightSide = sideOf({
      name: input.right.name,
      nodes: rightApplied.nodes,
      edges: input.right.edges,
      requestedUnits: rightApplied.requestedUnits,
    });
    const left = metricOf(leftSide, metric);
    const right = metricOf(rightSide, metric);
    const preference: SweepPoint["preference"] =
      left === null || right === null || left === right
        ? 0
        : (left > right) === higherIsBetter
          ? -1
          : 1;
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
            jumps.push({
              value,
              side,
              from: previous[side] as number,
              to: side === "left" ? (left as number) : (right as number),
            });
          }
        }
      }
      previousStep = step;
    }
    previous = { left, right };
    points.push({ value, left, right, preference });
  }

  // A crossing is a change of the preferred side between two decided points, and
  // it may pass THROUGH an undecided one: -1 then 0 then +1 is still a reversal.
  const crossings = crossingsIn(points);
  if (points.some((point) => point.preference === 0)) {
    // A tie and an unknown metric are different facts: a tie means the two sides
    // agree, an unknown means one side has no number. Saying "unknown" for a tie
    // replaced the crossing with a misleading sentence.
    const tied = points.some(
      (point) => point.preference === 0 && point.left !== null && point.right !== null,
    );
    limits.push(
      tied
        ? "Some values tie: the two sides produce the same number there, so the sweep cannot rank them."
        : "Some values have no preference: the metric is unknown on one side, so the sweep cannot rank them.",
    );
  }

  return {
    input: input.sweep,
    from: lowest,
    to: stop,
    points,
    crossings,
    jumps,
    limits,
  };
}

/**
 * Every value where the preferred side changed. A change may pass through a
 * tied or unknown point: -1 then 0 then +1 is still a reversal, and requiring
 * both neighbours to be decided lost exactly the crossing the sweep exists to
 * report. Exported so the rule itself has a unit test rather than depending on
 * an engine shape that happens to produce a tie.
 */
export function crossingsIn(points: SweepPoint[]): number[] {
  const crossings: number[] = [];
  let lastDecided: { preference: -1 | 1 } | null = null;
  for (const point of points) {
    if (point.preference === 0) continue;
    if (lastDecided && point.preference !== lastDecided.preference) {
      crossings.push(point.value);
    }
    lastDecided = { preference: point.preference };
  }
  return crossings;
}

/** The decision-relevant summary: where it flips, not the table. */
export function sweepSummary(result: SweepResult): string {
  if (result.crossings.length === 0) {
    return `The preferred option does not change between ${result.from} and ${result.to}.`;
  }
  return `The preferred option changes at ${result.crossings.join(", ")}.`;
}
