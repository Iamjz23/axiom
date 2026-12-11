import { describe, expect, it } from "vitest";
import { compareEligibility, sideOf } from "../../src/domain/compare";
import {
  comparisonSweep,
  crossingsIn,
  minutesAtSameCompletionsSentence,
  sweepCoverage,
  sweepCoverageLine,
  sweepOf,
  sweepRecord,
  sweepSummary,
  type Preference,
  type SweepResult,
} from "../../src/domain/sweep";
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
    expect(sweepSummary(result)).toMatch(
      /preferred option changes|preferred wherever|tie at every|No comparable values/,
    );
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
      // "served" is higher-is-better, so the larger number is the preferred side.
      const expected = point.left === point.right ? "equal" : point.left > point.right ? "left" : "right";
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
    expect(result.points.every((point) => point.preference === "unknown")).toBe(true);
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
      { value: 1, left: 10, right: 12, preference: "left" as const, reason: null },
      { value: 2, left: 10, right: 10, preference: "equal" as const, reason: null },
      { value: 3, left: 12, right: 10, preference: "right" as const, reason: null },
    ];
    expect(crossingsIn(points)).toEqual([3]);

    // A tie with no reversal behind it is not a crossing.
    expect(
      crossingsIn([
        { value: 1, left: 10, right: 12, preference: "left", reason: null },
        { value: 2, left: 10, right: 10, preference: "equal", reason: null },
        { value: 3, left: 10, right: 12, preference: "left", reason: null },
      ]),
    ).toEqual([]);

    // A straight reversal with no tie is still recorded.
    expect(
      crossingsIn([
        { value: 1, left: 10, right: 12, preference: "left", reason: null },
        { value: 2, left: 12, right: 10, preference: "right", reason: null },
      ]),
    ).toEqual([2]);
  });
});

/**
 * Handbook M1.2 acceptance, run as numbers rather than prose. The old writer
 * matched a pool by resourceId alone while validation accepted resourceId ??
 * node.id, so this card reported six served at both 11 and 12 available minutes.
 */
describe("M1.2 sensitivity contract", () => {
  function idOnlySide(name: string) {
    const nodes = seedNodes.map((node) => {
      if (node.id === "operator-pool") {
        return { ...node, data: { ...node.data, resourceId: undefined } };
      }
      if (node.id === "print") {
        return {
          ...node,
          data: { ...node.data, resourceId: "operator-pool", activeSeconds: 720 },
        };
      }
      return node;
    }) as BoardNode[];
    return { name, nodes, edges: seedEdges, requestedUnits: 6 };
  }

  it("writes an id-only pool: 11 minutes serves none, 12 serves one", () => {
    const side = idOnlySide("Case");
    const result = sweepOf({
      left: side,
      right: side,
      sweep: { kind: "availableMinutes", poolId: "operator-pool" },
      from: 11,
      to: 12,
      metric: "served",
    });
    expect(result.points.map((point) => point.value)).toEqual([11, 12]);
    expect(result.points.map((point) => point.left)).toEqual([0, 1]);
    expect(result.points.map((point) => point.preference)).toEqual(["equal", "equal"]);
    expect(result.limits.join(" ")).not.toContain("nothing to sweep");
  });

  it("reports a tie band as ties, not as missing values", () => {
    const side = { name: "Case", nodes: seedNodes, edges: seedEdges, requestedUnits: 6 };
    const result = sweepOf({
      left: side,
      right: side,
      sweep: { kind: "requestedUnits" },
      from: 4,
      to: 6,
      metric: "served",
    });
    expect(result.points.every((point) => point.preference === "equal")).toBe(true);
    expect(result.unknown).toBe(0);
    expect(sweepSummary(result)).toBe(
      "The two sides tie at every comparable value between 4 and 6.",
    );
  });

  it("brackets a reversal across unknowns and says the flip is unknown", () => {
    const result: SweepResult = {
      input: { kind: "requestedUnits" },
      from: 4,
      to: 7,
      requestedFrom: 4,
      requestedTo: 7,
      unit: "requested units",
      points: [
        { value: 4, left: 10, right: 8, preference: "left", reason: null },
        { value: 5, left: null, right: 8, preference: "unknown", reason: "served is unknown on Baseline" },
        { value: 6, left: null, right: 8, preference: "unknown", reason: "served is unknown on Baseline" },
        { value: 7, left: 8, right: 10, preference: "right", reason: null },
      ],
      crossings: [7],
      jumps: [],
      usable: 2,
      unknown: 2,
      ineligible: 0,
      limits: [],
    };
    const summary = sweepSummary(result);
    expect(summary).toContain("between 4 and 7");
    expect(summary).toContain("values 5\u20136 are unknown");
    expect(summary).toContain("precise flip is unknown");
  });

  it("states the ineligible values beside the unknown ones in a one-sided preference (R2-8)", () => {
    const point = (value: number, preference: "right" | "unknown" | "ineligible") => ({
      value,
      left: preference === "ineligible" ? null : 1,
      right: preference === "ineligible" ? null : 2,
      preference,
      reason: preference === "right" ? null : "x",
    });
    const result: SweepResult = {
      input: { kind: "requestedUnits" },
      from: 4,
      to: 8,
      requestedFrom: 4,
      requestedTo: 8,
      unit: "requested units",
      points: [point(4, "right"), point(5, "right"), point(6, "unknown"), point(7, "ineligible"), point(8, "ineligible")],
      crossings: [],
      jumps: [],
      usable: 2,
      unknown: 1,
      ineligible: 2,
      limits: [],
    } as SweepResult;
    const summary = sweepSummary(result);
    expect(summary).toContain("The candidate is preferred wherever");
    expect(summary).toContain("1 value(s) are unknown and 2 value(s) are ineligible");
    const onlyIneligible = sweepSummary({ ...result, unknown: 0, ineligible: 2 });
    expect(onlyIneligible).toContain("2 value(s) are ineligible");
    expect(onlyIneligible).not.toContain("unknown");
    const clean = sweepSummary({ ...result, unknown: 0, ineligible: 0 });
    expect(clean).not.toContain("so this holds only where both sides report a number");
  });

  it("says no comparable values when every point is unknown", () => {
    const unpriced = seedNodes.map((node) =>
      node.id === "demand" ? { ...node, data: { ...node.data, unitPriceCents: null } } : node,
    ) as BoardNode[];
    const side = { name: "Unpriced", nodes: unpriced, edges: seedEdges, requestedUnits: 6 };
    const result = sweepOf({
      left: side,
      right: { ...side, name: "Unpriced copy" },
      sweep: { kind: "requestedUnits" },
      from: 4,
      to: 6,
      metric: "contribution",
    });
    expect(result.usable).toBe(0);
    expect(sweepSummary(result)).toMatch(/No comparable values between 4 and 6/);
  });

  it("refuses to call one known point stable", () => {
    const result: SweepResult = {
      input: { kind: "requestedUnits" },
      from: 4,
      to: 5,
      requestedFrom: 4,
      requestedTo: 5,
      unit: "requested units",
      points: [
        { value: 4, left: 10, right: 10, preference: "equal", reason: null },
        { value: 5, left: null, right: 10, preference: "unknown", reason: "served is unknown on Baseline" },
      ],
      crossings: [],
      jumps: [],
      usable: 1,
      unknown: 1,
      ineligible: 0,
      limits: ["Only one comparable value was tested; that cannot establish stability."],
    };
    expect(sweepSummary(result)).toContain("Only one comparable value was tested (4");
    expect(sweepSummary(result)).toContain("cannot establish stability");
  });

  it("names the side a single-branch target moves", () => {
    const result = sweepOf({
      left: { name: "Baseline", nodes: seedNodes, edges: seedEdges, requestedUnits: 6 },
      right: {
        name: "Candidate",
        nodes: seedNodes.filter((node) => node.id !== "operator-pool") as BoardNode[],
        edges: seedEdges,
        requestedUnits: 6,
      },
      sweep: { kind: "availableMinutes", poolId: "operator" },
      from: 60,
      to: 62,
      metric: "served",
    });
    expect(result.limits.join(" ")).toContain("exists only on Baseline");
  });

  it("refuses fractional or negative bounds instead of sweeping them", () => {
    const fractional = sweepOf({
      ...pair(),
      sweep: { kind: "requestedUnits" },
      from: 4.5,
      to: 6,
      metric: "served",
    });
    expect(fractional.points).toEqual([]);
    expect(fractional.limits.join(" ")).toContain("whole, non-negative");

    const negative = sweepOf({
      ...pair(),
      sweep: { kind: "requestedUnits" },
      from: -2,
      to: 4,
      metric: "served",
    });
    expect(negative.points).toEqual([]);
  });

  it("refuses a time sweep aimed at a capacity card", () => {
    const wrong = sweepOf({
      ...pair(),
      sweep: { kind: "activeMinutes", nodeId: "operator-pool" },
      from: 8,
      to: 10,
      metric: "served",
    });
    expect(wrong.points).toEqual([]);
    expect(wrong.limits.join(" ")).toContain("process card");
  });
});

/**
 * Drift D-22: the sweep ranked two sides without asking whether they could be
 * ranked, and compared cents through `Number()`, which cannot tell two amounts
 * apart once they pass 2^53.
 */
describe("sweep eligibility and exact comparison", () => {
  function withEconomics(patch: Record<string, unknown>): BoardNode[] {
    return seedNodes.map((node) =>
      node.id === "score" ? { ...node, data: { ...node.data, ...patch } } : node,
    ) as BoardNode[];
  }

  it("gives an ineligible pair no preference at all", () => {
    const result = sweepOf({
      left: { name: "CAD", nodes: seedNodes, edges: seedEdges, requestedUnits: 6 },
      right: { name: "USD", nodes: withEconomics({ currency: "USD" }), edges: seedEdges, requestedUnits: 6 },
      sweep: { kind: "requestedUnits" },
      from: 4,
      to: 8,
      metric: "contribution",
    });
    expect(result.points.map((point) => point.preference)).toEqual(Array(5).fill("ineligible"));
    expect(result.points[0].reason).toContain("The currencies differ.");
    expect(result.usable).toBe(0);
    expect(result.ineligible).toBe(5);
    expect(result.crossings).toEqual([]);
    expect(result.limits.join(" ")).toContain("not comparable");
    expect(sweepSummary(result)).toMatch(/not comparable between 4 and 8, so no preference is reported/);
    expect(sweepSummary(result)).toContain("The currencies differ.");
  });

  it("does not rank two routes that count different things", () => {
    const named = (unit: string) =>
      seedNodes.map((node) =>
        node.id === "demand" ? { ...node, data: { ...node.data, unitOfWork: unit } } : node,
      ) as BoardNode[];
    const result = sweepOf({
      left: { name: "Per order", nodes: named("order"), edges: seedEdges, requestedUnits: 6 },
      right: { name: "Per pallet", nodes: named("pallet"), edges: seedEdges, requestedUnits: 6 },
      sweep: { kind: "requestedUnits" },
      from: 4,
      to: 6,
      metric: "served",
    });
    expect(result.points.every((point) => point.preference === "ineligible")).toBe(true);
    expect(result.points[0].reason).toContain("units of work differ");
  });

  it("separates two amounts above 2^53 that differ by one cent", () => {
    // Revenue 3 x 9,000,000,000,000,000 is above 2^54, where a double steps by 4.
    // One more cent of weekly cost on the right is therefore invisible to
    // Number() and decisive to the exact comparison.
    const priced = (fixedWeeklyCents: number) =>
      seedNodes.map((node) =>
        node.id === "demand"
          ? { ...node, data: { ...node.data, unitPriceCents: 9_000_000_000_000_000 } }
          : node.id === "score"
            ? { ...node, data: { ...node.data, fixedWeeklyCents } }
            : node,
      ) as BoardNode[];
    const left = { name: "Cheaper", nodes: priced(0), edges: seedEdges, requestedUnits: 3 };
    const right = { name: "One cent dearer", nodes: priced(1), edges: seedEdges, requestedUnits: 3 };
    const leftProfit = sideOf(left).contributionCents as string;
    const rightProfit = sideOf(right).contributionCents as string;
    // The premise: the two exact amounts differ by exactly one cent, and the
    // doubles that Number() would have compared are the same number.
    expect(BigInt(leftProfit) - BigInt(rightProfit)).toBe(1n);
    expect(BigInt(leftProfit)).toBeGreaterThan(2n ** 53n);
    expect(Number(leftProfit)).toBe(Number(rightProfit));

    const result = sweepOf({
      left,
      right,
      sweep: { kind: "requestedUnits" },
      from: 3,
      to: 3,
      metric: "contribution",
    });
    expect(result.points).toHaveLength(1);
    expect(result.points[0].preference).toBe("left");
    expect(result.points[0].leftExact).toBe(leftProfit);
    expect(result.points[0].rightExact).toBe(rightProfit);
    expect(result.points[0].leftExact).not.toBe(result.points[0].rightExact);
  });

  it("reads occupied time from the exact load, not the floor of an incomplete one", () => {
    const incomplete = seedNodes.map((node) =>
      node.id === "print"
        ? { ...node, data: { ...node.data, activeSeconds: null, setupSeconds: 600 } }
        : node,
    ) as BoardNode[];
    const result = sweepOf({
      left: { name: "Known", nodes: seedNodes, edges: seedEdges, requestedUnits: 6 },
      right: { name: "Incomplete", nodes: incomplete, edges: seedEdges, requestedUnits: 6 },
      sweep: { kind: "requestedUnits" },
      from: 4,
      to: 5,
      metric: "minutes",
    });
    expect(result.points.every((point) => point.right === null)).toBe(true);
    expect(result.points.every((point) => point.preference === "unknown")).toBe(true);
  });
});

describe("the one comparison sweep and its coverage line", () => {
  it("covers ten units either side and omits nothing inside the domain", () => {
    const side = { name: "Case", nodes: seedNodes, edges: seedEdges, requestedUnits: 6 };
    const result = comparisonSweep(side, { ...side, name: "Copy" }, 6);
    expect([result.requestedFrom, result.requestedTo]).toEqual([0, 16]);
    expect(sweepCoverage(result)).toEqual({ tested: 17, requested: 17, omitted: 0 });
    expect(sweepCoverageLine(result)).toBe(
      "Tested 0\u201316 of 0\u201316 requested units; 17 comparable, 0 unknown; 0 requested value(s) omitted.",
    );
  });

  it("counts the values a cap left out", () => {
    const side = { name: "Case", nodes: seedNodes, edges: seedEdges, requestedUnits: 9995 };
    const result = comparisonSweep(side, { ...side, name: "Copy" }, 9995);
    expect(sweepCoverage(result).omitted).toBe(5);
    expect(sweepCoverageLine(result)).toContain("5 requested value(s) omitted");
    expect(sweepRecord(result)).toMatchObject({ omitted: 5, from: 9985, to: 10000, requestedTo: 10005 });
  });
});

/**
 * The exhaustive-oracle differential (D-33): enumerate every value on a small
 * range independently of the sweep, read each side with `sideOf`, derive the
 * preference from exact BigInt amounts, and check that the sweep's points,
 * preferences and crossings equal that enumeration. This is not a restatement of
 * the implementation: the oracle never calls `sweepOf` or `crossingsIn`.
 */
function oraclePreference(
  left: { name: string; nodes: BoardNode[]; edges: typeof seedEdges; requestedUnits: number },
  right: { name: string; nodes: BoardNode[]; edges: typeof seedEdges; requestedUnits: number },
  value: number,
): Preference {
  const at = sideOf({ ...left, requestedUnits: value });
  const other = sideOf({ ...right, requestedUnits: value });
  const eligibility = compareEligibility(at, other);
  if (!eligibility.comparable) return "ineligible";
  if (at.contributionCents === null || other.contributionCents === null) return "unknown";
  const a = BigInt(at.contributionCents);
  const b = BigInt(other.contributionCents);
  if (a === b) return "equal";
  return a > b ? "left" : "right";
}

function oracleCrossings(preferences: Preference[]): number[] {
  const crossings: number[] = [];
  let last: Preference | null = null;
  preferences.forEach((preference, index) => {
    if (preference !== "left" && preference !== "right") return;
    if (last !== null && preference !== last) crossings.push(index);
    last = preference;
  });
  return crossings;
}

describe("the exhaustive oracle differential on a small range", () => {
  // A real crossing: the candidate has a lower unit cost but a fixed weekly
  // charge, so the baseline wins at low volume and the candidate at high volume.
  function crossover() {
    const right = seedNodes.map((node) =>
      node.id === "print"
        ? { ...node, data: { ...node.data, activeSeconds: 360 } }
        : node.id === "score"
          ? { ...node, data: { ...node.data, fixedWeeklyCents: 10_000 } }
          : node,
    ) as BoardNode[];
    return {
      left: { name: "Baseline", nodes: seedNodes, edges: seedEdges, requestedUnits: 6 },
      right: { name: "Cheaper at volume", nodes: right, edges: seedEdges, requestedUnits: 6 },
    };
  }

  it("matches a full independent enumeration of points, preferences and crossings", () => {
    const left = { name: "Baseline", nodes: seedNodes, edges: seedEdges, requestedUnits: 6 };
    const right = { name: "Cheaper at volume", nodes: crossover().right.nodes, edges: seedEdges, requestedUnits: 6 };
    const from = 0;
    const to = 40;
    const result = sweepOf({ left, right, sweep: { kind: "requestedUnits" }, from, to, metric: "contribution" });

    const values = Array.from({ length: to - from + 1 }, (_, index) => from + index);
    expect(result.points.map((point) => point.value)).toEqual(values);
    const expected = values.map((value) => oraclePreference(left, right, value));
    expect(result.points.map((point) => point.preference)).toEqual(expected);
    // The oracle's crossings are the values where the last decided preference
    // changed; they must be the sweep's crossings, not a re-derived subset.
    const expectedCrossings = oracleCrossings(expected).map((index) => values[index]);
    expect(result.crossings).toEqual(expectedCrossings);
    expect(result.crossings.length).toBeGreaterThan(0);
    // Every ranking input is the exact decimal string the engine wrote.
    for (const point of result.points) {
      const at = sideOf({ ...left, requestedUnits: point.value });
      expect(point.leftExact).toBe(at.contributionCents);
      expect(typeof point.leftExact).toBe("string");
    }
  });

  it("enumerates more than one crossing instead of truncating at the first", () => {
    // Candidate: lower unit time but a fixed weekly charge and a small pool. It
    // loses at very low volume, wins in the middle, then loses again when its
    // pool caps while the baseline keeps serving; the oracle must name both.
    const right = seedNodes.map((node) => {
      if (node.id === "print") {
        return { ...node, data: { ...node.data, activeSeconds: 60 } } as BoardNode;
      }
      if (node.id === "operator-pool") {
        return { ...node, data: { ...node.data, availableSeconds: 300 } } as BoardNode;
      }
      if (node.id === "score") {
        return { ...node, data: { ...node.data, fixedWeeklyCents: 3_000 } } as BoardNode;
      }
      return node;
    });
    const left = { name: "Baseline", nodes: seedNodes, edges: seedEdges, requestedUnits: 6 };
    const candidate = { name: "Capped candidate", nodes: right, edges: seedEdges, requestedUnits: 6 };
    const values = Array.from({ length: 13 }, (_, index) => index);
    const result = sweepOf({
      left,
      right: candidate,
      sweep: { kind: "requestedUnits" },
      from: 0,
      to: 12,
      metric: "contribution",
    });
    const expected = values.map((value) => oraclePreference(left, candidate, value));
    expect(oracleCrossings(expected).length).toBeGreaterThanOrEqual(2);
    expect(result.crossings).toEqual(oracleCrossings(expected).map((index) => values[index]));
    expect(result.crossings.length).toBeGreaterThanOrEqual(2);
  });

  it("reports a tie span as ties and no crossing", () => {
    const side = { name: "Case", nodes: seedNodes, edges: seedEdges, requestedUnits: 6 };
    const result = sweepOf({
      left: side,
      right: { ...side, name: "Copy" },
      sweep: { kind: "requestedUnits" },
      from: 3,
      to: 7,
      metric: "served",
    });
    expect(result.points.map((point) => point.preference)).toEqual(Array(5).fill("equal"));
    expect(result.crossings).toEqual([]);
    expect(result.usable).toBe(5);
    expect(result.unknown).toBe(0);
    expect(sweepSummary(result)).toBe("The two sides tie at every comparable value between 3 and 7.");
  });

  it("does not turn a gap of unknowns into a crossing of its own", () => {
    const points = [
      { value: 1, left: 10, right: 8, preference: "left" as const, reason: null },
      { value: 2, left: null, right: 8, preference: "unknown" as const, reason: "served is unknown on Baseline" },
      { value: 3, left: null, right: 8, preference: "unknown" as const, reason: "served is unknown on Baseline" },
      { value: 4, left: 8, right: 10, preference: "right" as const, reason: null },
    ];
    // The unknown values are not crossings; the crossing is the first decided
    // value after the gap, and it stays bracketed by the values around it.
    expect(crossingsIn(points)).toEqual([4]);
    const result = {
      input: { kind: "requestedUnits" as const },
      from: 1,
      to: 4,
      requestedFrom: 1,
      requestedTo: 4,
      unit: "requested units",
      points: points.map((point) => ({ ...point, leftExact: null, rightExact: null })),
      crossings: [4],
      jumps: [],
      usable: 2,
      unknown: 2,
      ineligible: 0,
      limits: [],
    } satisfies SweepResult;
    expect(sweepSummary(result)).toContain("between 1 and 4");
    expect(sweepSummary(result)).toContain("values 2–3 are unknown");
  });

  it("clips a range to the model's domain and states the omitted values", () => {
    const side = { name: "Case", nodes: seedNodes, edges: seedEdges, requestedUnits: 6 };
    const result = sweepOf({
      left: side,
      right: side,
      sweep: { kind: "requestedUnits" },
      from: 9990,
      to: 10020,
      metric: "served",
    });
    expect(result.from).toBe(9990);
    expect(result.to).toBe(10_000);
    expect(result.points.map((point) => point.value)).toEqual(
      Array.from({ length: 11 }, (_, index) => 9990 + index),
    );
    expect(sweepCoverage(result)).toEqual({ tested: 11, requested: 31, omitted: 20 });
    expect(sweepCoverageLine(result)).toContain("20 requested value(s) omitted");
    expect(result.limits.join(" ")).toContain("stops at 10000");
  });

  it("normalises reverse bounds but keeps the requested interval", () => {
    const side = { name: "Case", nodes: seedNodes, edges: seedEdges, requestedUnits: 6 };
    const result = sweepOf({
      left: side,
      right: { ...side, name: "Copy" },
      sweep: { kind: "requestedUnits" },
      from: 12,
      to: 4,
      metric: "served",
    });
    expect(result.points.map((point) => point.value)).toEqual([4, 5, 6, 7, 8, 9, 10, 11, 12]);
    expect([result.requestedFrom, result.requestedTo]).toEqual([12, 4]);
    expect(sweepCoverage(result)).toEqual({ tested: 9, requested: 9, omitted: 0 });
  });

  it("sweeps zero as one tested value", () => {
    const side = { name: "Case", nodes: seedNodes, edges: seedEdges, requestedUnits: 0 };
    const result = sweepOf({
      left: side,
      right: { ...side, name: "Copy" },
      sweep: { kind: "requestedUnits" },
      from: 0,
      to: 0,
      metric: "served",
    });
    expect(result.points).toHaveLength(1);
    expect(result.points[0].value).toBe(0);
    expect(result.from).toBe(0);
    expect(result.to).toBe(0);
    expect(sweepCoverage(result)).toEqual({ tested: 1, requested: 1, omitted: 0 });
  });

  it("keeps exact decimal strings and exact ranking above 2^53 over a multi-point range", () => {
    const priced = (fixedWeeklyCents: number) =>
      seedNodes.map((node) =>
        node.id === "demand"
          ? { ...node, data: { ...node.data, unitPriceCents: 9_000_000_000_000_000 } }
          : node.id === "score"
            ? { ...node, data: { ...node.data, fixedWeeklyCents } }
            : node,
      ) as BoardNode[];
    const left = { name: "Cheaper", nodes: priced(0), edges: seedEdges, requestedUnits: 3 };
    const right = { name: "One cent dearer", nodes: priced(1), edges: seedEdges, requestedUnits: 3 };
    const result = sweepOf({
      left,
      right,
      sweep: { kind: "requestedUnits" },
      from: 3,
      to: 6,
      metric: "contribution",
    });
    expect(result.points).toHaveLength(4);
    for (const point of result.points) {
      expect(point.leftExact).not.toBeNull();
      expect(point.rightExact).not.toBeNull();
      expect(Number(point.leftExact)).toBe(Number(point.rightExact));
      expect(BigInt(point.leftExact as string) - BigInt(point.rightExact as string)).toBe(1n);
      expect(point.preference).toBe("left");
    }
    expect(new Set(result.points.map((point) => point.leftExact)).size).toBe(4);
  });

  it("applies a scoped sweep to the named branch only", () => {
    const left = { name: "Baseline", nodes: seedNodes, edges: seedEdges, requestedUnits: 6 };
    const right = { name: "Candidate", nodes: seedNodes, edges: seedEdges, requestedUnits: 6 };
    const result = sweepOf({
      left,
      right,
      sweep: { kind: "requestedUnits" },
      from: 4,
      to: 5,
      metric: "served",
      scope: "right",
    });
    const unchangedLeft = sideOf(left);
    for (const point of result.points) {
      // The baseline's own request stays at six; only the candidate moves.
      expect(point.leftExact).toBe(String(unchangedLeft.served));
      expect(point.rightExact).toBe(String(point.value));
      expect(point.value).toBeGreaterThanOrEqual(4);
    }
    // A scope naming a branch without the input is refused, not silently moved.
    const missing = sweepOf({
      left,
      right: {
        name: "No pool",
        nodes: seedNodes.filter((node) => node.id !== "operator-pool") as BoardNode[],
        edges: seedEdges,
        requestedUnits: 6,
      },
      sweep: { kind: "availableMinutes", poolId: "operator" },
      from: 60,
      to: 62,
      metric: "served",
      scope: "right",
    });
    expect(missing.points).toEqual([]);
    expect(missing.limits.join(" ")).toContain("scoped to No pool");
  });

  it("compares reviewer minutes only at the same completions", () => {
    const faster = seedNodes.map((node) =>
      node.id === "print" ? { ...node, data: { ...node.data, activeSeconds: 360 } } : node,
    ) as BoardNode[];
    const left = { name: "Baseline", nodes: seedNodes, edges: seedEdges, requestedUnits: 8 };
    const right = { name: "Faster", nodes: faster, edges: seedEdges, requestedUnits: 8 };
    const result = sweepOf({
      left,
      right,
      sweep: { kind: "requestedUnits" },
      from: 8,
      to: 10,
      metric: "minutes",
      poolId: "operator",
    });
    // At 8 both complete 8 and the candidate uses half the minutes.
    expect(result.points[0].leftServed).toBe(8);
    expect(result.points[0].rightServed).toBe(8);
    expect(result.points[0].preference).toBe("right");
    // At 9 and 10 the baseline is capped at 8 while the candidate completes
    // more; occupied minutes are then not the same measure.
    expect(result.points[1].preference).toBe("unknown");
    expect(result.points[1].reason).toContain("completions differ");
    expect(result.points[2].preference).toBe("unknown");
    expect(result.limits.join(" ")).toContain("same completions");
  });

  it("states a minutes sentence for same-completion points", () => {
    const result: SweepResult = {
      input: { kind: "requestedUnits" },
      from: 3,
      to: 5,
      requestedFrom: 3,
      requestedTo: 5,
      unit: "requested units",
      points: [
        { value: 3, left: 3600000, right: 600000, leftExact: "3600000", rightExact: "600000", leftServed: 3, rightServed: 3, preference: "right", reason: null },
        { value: 4, left: 2400000, right: 2400000, leftExact: "2400000", rightExact: "2400000", leftServed: 4, rightServed: 4, preference: "equal", reason: null },
        { value: 5, left: 600000, right: 3600000, leftExact: "600000", rightExact: "3600000", leftServed: 5, rightServed: 5, preference: "left", reason: null },
      ],
      crossings: [5],
      jumps: [],
      usable: 3,
      unknown: 0,
      ineligible: 0,
      limits: [],
    };
    expect(minutesAtSameCompletionsSentence(result, "reviewer", "exceptions")).toBe(
      "This redesign saves five reviewer minutes at three exceptions, ties at four, and costs five at five.",
    );
  });
});
