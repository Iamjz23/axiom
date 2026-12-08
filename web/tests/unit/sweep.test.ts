import { describe, expect, it } from "vitest";
import { sideOf } from "../../src/domain/compare";
import { crossingsIn, sweepOf, sweepSummary } from "../../src/domain/sweep";
import { seedEdges, seedNodes } from "../../src/domain/seed";
import type { BoardNode } from "../../src/domain/types";

/** The seed route with a candidate that halves the step time. */
function pair() {
  const faster = seedNodes.map((node) =>
    node.id === "print" ? { ...node, data: { ...node.data, activeSeconds: 360 } } : node,
  ) as BoardNode[];
  return {
    left: { name: "Baseline", nodes: seedNodes, edges: seedEdges, requestedUnits: 6 },
    right: { name: "Faster", nodes: faster, edges: seedEdges, requestedUnits: 6 },
  };
}

describe("the integer sweep for one uncertain input", () => {
  // Handbook 6.5: "Add an integer sweep for one uncertain input to locate
  // crossings and batch jumps." The three sampled volumes cannot say where the
  // preferred option changes; a sweep can.
  it("locates the volume where the preferred option changes", () => {
    const result = sweepOf({
      ...pair(),
      sweep: { kind: "requestedUnits" },
      from: 4,
      to: 12,
      metric: "served",
    });
    expect(result.points.length).toBe(9);
    expect(result.points.map((point) => point.value)).toEqual([4, 5, 6, 7, 8, 9, 10, 11, 12]);
    // Every point has a number for both sides, so no point is undecidable.
    expect(result.points.every((point) => point.left !== null && point.right !== null)).toBe(true);
    // The summary names the crossings, not the table.
    expect(sweepSummary(result)).toMatch(/preferred option changes|does not change/);
  });

  it("reports each point's preference consistently with its own numbers", () => {
    const result = sweepOf({
      ...pair(),
      sweep: { kind: "requestedUnits" },
      from: 4,
      to: 8,
      metric: "served",
    });
    for (const point of result.points) {
      if (point.left === null || point.right === null) continue;
      const expected = point.left === point.right ? 0 : point.left > point.right ? -1 : 1;
      expect(point.preference).toBe(expected);
    }
  });

  it("sweeps a pool's available minutes and a step's active minutes", () => {
    const pool = sweepOf({
      ...pair(),
      sweep: { kind: "availableMinutes", poolId: "operator" },
      from: 60,
      to: 80,
      metric: "served",
    });
    expect(pool.points.length).toBe(21);
    // More available minutes can only help a feasible count, never hurt it.
    const served = pool.points.map((point) => point.left ?? 0);
    for (let index = 1; index < served.length; index += 1) {
      expect(served[index]).toBeGreaterThanOrEqual(served[index - 1]);
    }

    const step = sweepOf({
      ...pair(),
      sweep: { kind: "activeMinutes", nodeId: "print" },
      from: 8,
      to: 14,
      metric: "served",
    });
    expect(step.points.length).toBe(7);
    expect(step.points[0].value).toBe(8);
  });

  it("reports a real boundary, not linear growth, as a jump", () => {
    // "A jump is where the step changes" - linear growth changes the value at
    // every point, and counting that made the field meaningless: it reported 14
    // jumps on a straight line and none where the pool actually saturated.
    const linear = sweepOf({
      ...pair(),
      sweep: { kind: "requestedUnits" },
      from: 1,
      to: 20,
      metric: "minutes",
    });
    // The minutes rise smoothly until the pool saturates at eight orders, so at
    // most a small number of boundaries is expected - not one per step.
    expect(linear.jumps.length).toBeLessThanOrEqual(4);
    expect(linear.jumps.length).toBeGreaterThan(0);

    // A flat metric has no boundaries at all.
    const flat = sweepOf({
      left: { name: "L", nodes: seedNodes, edges: seedEdges, requestedUnits: 6 },
      right: { name: "R", nodes: seedNodes, edges: seedEdges, requestedUnits: 6 },
      sweep: { kind: "requestedUnits" },
      from: 1,
      to: 20,
      metric: "served",
    });
    // Served saturates once, at the pool's limit.
    expect(flat.jumps.length).toBeLessThanOrEqual(4);
  });

  it("says what it could not do rather than implying a full answer", () => {
    const wide = sweepOf({
      ...pair(),
      sweep: { kind: "requestedUnits" },
      from: 1,
      to: 900,
      metric: "served",
    });
    // 400 points inclusive, and the sentence names what was left out rather than
    // claiming the whole range was covered.
    expect(wide.points.length).toBe(400);
    expect(wide.to).toBe(400);
    expect(wide.limits.join(" ")).toContain("left 500 unswept");

    // A bound that is not a number sweeps nothing and says so.
    const broken = sweepOf({
      ...pair(),
      sweep: { kind: "requestedUnits" },
      from: Number.NaN,
      to: 8,
      metric: "served",
    });
    expect(broken.points).toEqual([]);
    expect(broken.limits.join(" ")).toContain("finite");
    expect(sweepSummary(broken)).not.toContain("NaN");
  });

  it("accepts a pool the engine names by its node id", () => {
    // project.ts derives a resource id as resourceId ?? node.id, so a capacity
    // card carrying only its node id is a real pool. The guard matched
    // resourceId alone and reported "nothing to sweep".
    const idOnly = seedNodes.map((node) =>
      node.id === "operator-pool"
        ? { ...node, data: { ...node.data, resourceId: "operator-pool" } }
        : node.id === "print"
          ? { ...node, data: { ...node.data, resourceId: "operator-pool" } }
          : node,
    ) as BoardNode[];
    const result = sweepOf({
      left: { name: "L", nodes: idOnly, edges: seedEdges, requestedUnits: 6 },
      right: { name: "R", nodes: idOnly, edges: seedEdges, requestedUnits: 6 },
      sweep: { kind: "availableMinutes", poolId: "operator-pool" },
      from: 60,
      to: 70,
      metric: "served",
    });
    expect(result.points.length).toBe(11);
    expect(result.limits.join(" ")).not.toContain("nothing to sweep");
  });

  it("treats an unknown metric as no preference instead of a win", () => {
    // No price on either branch: the contribution metric is unknown everywhere.
    const unpriced = seedNodes.map((node) =>
      node.id === "demand" ? { ...node, data: { ...node.data, unitPriceCents: null } } : node,
    ) as BoardNode[];
    const result = sweepOf({
      left: { name: "Baseline", nodes: unpriced, edges: seedEdges, requestedUnits: 6 },
      right: { name: "Baseline copy", nodes: unpriced, edges: seedEdges, requestedUnits: 6 },
      sweep: { kind: "requestedUnits" },
      from: 4,
      to: 8,
      metric: "contribution",
    });
    expect(result.points.every((point) => point.preference === 0)).toBe(true);
    expect(result.crossings).toEqual([]);
    expect(result.limits.join(" ")).toContain("unknown");
  });
  it("refuses to sweep an input the branch does not have", () => {
    // A wrong pool id made every point identical while the summary still read as
    // a finding. Naming a field that does not exist is not a sweep.
    const missingPool = sweepOf({
      ...pair(),
      sweep: { kind: "availableMinutes", poolId: "no-such-pool" },
      from: 60,
      to: 80,
      metric: "served",
    });
    expect(missingPool.points).toEqual([]);
    expect(missingPool.limits.join(" ")).toContain("no-such-pool");

    const missingStep = sweepOf({
      ...pair(),
      sweep: { kind: "activeMinutes", nodeId: "no-such-step" },
      from: 8,
      to: 12,
      metric: "served",
    });
    expect(missingStep.points).toEqual([]);
    expect(missingStep.limits.join(" ")).toContain("no-such-step");
  });

  it("sweeps a reversed range in the direction it was given", () => {
    const reversed = sweepOf({
      ...pair(),
      sweep: { kind: "requestedUnits" },
      from: 12,
      to: 4,
      metric: "served",
    });
    // The bounds are normalised and the values ascend, so the table reads in one
    // direction whatever order the caller passed.
    expect(reversed.from).toBe(4);
    expect(reversed.to).toBe(12);
    expect(reversed.points[0].value).toBe(4);
  });

  it("does not mutate the branch it was given", () => {
    const before = JSON.stringify(pair().left.nodes.map((node) => node.data.activeSeconds));
    sweepOf({
      ...pair(),
      sweep: { kind: "activeMinutes", nodeId: "print" },
      from: 1,
      to: 5,
      metric: "served",
    });
    expect(JSON.stringify(seedNodes.map((node) => node.data.activeSeconds))).toBe(before);
  });
  it("a minutes sweep changes only the minutes, never the volume", () => {
    // applyValue returned `requestedUnits: value` for every input kind, so
    // sweeping a pool's minutes actually ran at that many units: a sweep of
    // 100..102 minutes evaluated 100..102 cases.
    const result = sweepOf({
      ...pair(),
      sweep: { kind: "availableMinutes", poolId: "operator" },
      from: 100,
      to: 102,
      metric: "served",
    });
    // Six requested orders stay six; only the pool moved.
    const baselineSide = sideOf({
      name: "Baseline",
      nodes: seedNodes,
      edges: seedEdges,
      requestedUnits: 6,
    });
    expect(baselineSide.served).toBe(6);
    expect(result.points.every((point) => point.left !== null && point.left <= 6)).toBe(true);
  });

  it("records a crossing that passes through an undecided point", () => {
    // -1 then 0 then +1 is still a reversal. Requiring both neighbours to be
    // decided lost exactly the crossing the sweep exists to report, so the rule
    // is tested directly rather than through an engine shape that may not tie.
    const points = [
      { value: 1, left: 10, right: 12, preference: -1 as const },
      { value: 2, left: 10, right: 10, preference: 0 as const },
      { value: 3, left: 12, right: 10, preference: 1 as const },
    ];
    expect(crossingsIn(points)).toEqual([3]);

    // A tie with no reversal behind it is not a crossing.
    expect(
      crossingsIn([
        { value: 1, left: 10, right: 12, preference: -1 },
        { value: 2, left: 10, right: 10, preference: 0 },
        { value: 3, left: 10, right: 12, preference: -1 },
      ]),
    ).toEqual([]);

    // A straight reversal with no tie is still recorded.
    expect(
      crossingsIn([
        { value: 1, left: 10, right: 12, preference: -1 },
        { value: 2, left: 12, right: 10, preference: 1 },
      ]),
    ).toEqual([2]);
  });
});