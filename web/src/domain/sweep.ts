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
  return { nodes: next, requestedUnits: value };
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
    const known = [...input.left.nodes, ...input.right.nodes].some(
      (node) => node.data.family === "constraint" && node.data.resourceId === poolId,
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
  if (highest - lowest > 400) {
    limits.push(
      `The range spans ${highest - lowest} integers; only the first 400 are swept so the page stays responsive.`,
    );
  }
  const stop = Math.min(highest, lowest + 400);
  const points: SweepPoint[] = [];
  const jumps: SweepResult["jumps"] = [];
  let previous: { left: number | null; right: number | null } | null = null;

  for (let value = lowest; value <= stop; value += 1) {
    const leftApplied = applyValue(input.left.nodes, input.sweep, value);
    const rightApplied = applyValue(input.right.nodes, input.sweep, value);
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
      for (const side of ["left", "right"] as const) {
        const before = previous[side];
        const now = side === "left" ? left : right;
        if (before !== null && now !== null && Math.abs(now - before) > 1) {
          jumps.push({ value, side, from: before, to: now });
        }
      }
    }
    previous = { left, right };
    points.push({ value, left, right, preference });
  }

  const crossings: number[] = [];
  for (let index = 1; index < points.length; index += 1) {
    const before = points[index - 1].preference;
    const now = points[index].preference;
    if (before !== 0 && now !== 0 && before !== now) crossings.push(points[index].value);
  }
  if (points.some((point) => point.preference === 0)) {
    limits.push(
      "Some values have no preference: the metric is unknown on one side, so the sweep cannot rank them.",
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

/** The decision-relevant summary: where it flips, not the table. */
export function sweepSummary(result: SweepResult): string {
  if (result.crossings.length === 0) {
    return `The preferred option does not change between ${result.from} and ${result.to}.`;
  }
  return `The preferred option changes at ${result.crossings.join(", ")}.`;
}
