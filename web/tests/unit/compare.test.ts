import { describe, expect, it } from "vitest";
import {
  compareSides,
  deltaCents,
  dominance,
  normalizeTerm,
  sensitivity,
  sideOf,
} from "../../src/domain/compare";
import { formatCentsExact } from "../../src/domain/format";
import { seedEdges, seedNodes } from "../../src/domain/seed";
import type { BoardEdge, BoardNode } from "../../src/domain/types";
import { ROUTE_PRESETS, useBlueprint } from "../../src/state/blueprint";
import { classifyPair, pinnedRouteBoundary } from "../../src/domain/comparisonBoundary";
import { evaluateRoutedRun } from "../../src/domain/routedRun";
import termTable from "../../../api/tests/fixtures/term_normalization.json";

function pooledNodes(promise = 5) {
  return seedNodes.map((node) => {
    if (node.id === "demand") return { ...node, data: { ...node.data, promisedDays: promise } };
    if (node.id === "print") return { ...node, data: { ...node.data, ...ROUTE_PRESETS.pooled } };
    return node;
  });
}

function withDeadline(nodes: BoardNode[], days: number) {
  return nodes.map((node) =>
    node.id === "demand" ? { ...node, data: { ...node.data, buyerMaxDays: days } } : node,
  );
}

describe("fork comparison", () => {
  it("marks a route dominated only when no comparable measure is worse", () => {
    // Ten orders at twelve minutes is 120 minutes of work, so the pool has to
    // hold it for either route to be a feasible dominator (handbook 6.5).
    const roomy = (nodes: BoardNode[]) =>
      nodes.map((node) =>
        node.id === "operator-pool"
          ? { ...node, data: { ...node.data, availableSeconds: 300 * 60 } }
          : node,
      );
    const worse = roomy(seedNodes).map((node) =>
      node.id === "print" ? { ...node, data: { ...node.data, unitCents: 3700 } } : node,
    );
    const good = sideOf({ name: "Individual", nodes: roomy(seedNodes), edges: seedEdges, requestedUnits: 10 });
    const bad = sideOf({ name: "Costly", nodes: worse, edges: seedEdges, requestedUnits: 10 });
    const verdict = dominance(good, bad);
    expect(verdict.dominates).toBe(true);
    expect(verdict.basis).toContain("weekly contribution");
    expect(verdict.reason).toContain("dominates");
    const reverse = dominance(bad, good);
    expect(reverse.verdict).toBe("right");
    expect(reverse.dominates).toBe(true);
    expect(reverse.reason).toContain("Individual dominates");
  });

  it("refuses a dominance verdict for incomparable money or a missing measure", () => {
    const left = sideOf({ name: "Baseline", nodes: seedNodes, edges: seedEdges, requestedUnits: 6 });
    const usd = seedNodes.map((node) =>
      node.id === "score" ? { ...node, data: { ...node.data, currency: "USD" as const } } : node,
    );
    const right = sideOf({ name: "USD fork", nodes: usd, edges: seedEdges, requestedUnits: 6 });
    const incomparable = dominance(left, right);
    expect(incomparable.verdict).toBe("undetermined");
    expect(incomparable.dominates).toBe(false);
    expect(incomparable.reason).toContain("currencies differ");

    // A missing mandatory measure is undetermined, not a win for the known side.
    const unpriced = seedNodes.map((node) =>
      node.id === "demand" ? { ...node, data: { ...node.data, unitPriceCents: null } } : node,
    );
    const unknownMoney = sideOf({
      name: "Unpriced",
      nodes: unpriced,
      edges: seedEdges,
      requestedUnits: 6,
    });
    const priced = sideOf({
      name: "Priced",
      nodes: seedNodes.map((node) =>
        node.id === "print" ? { ...node, data: { ...node.data, activeSeconds: 900 } } : node,
      ),
      edges: seedEdges,
      requestedUnits: 6,
    });
    const missing = dominance(priced, unknownMoney);
    expect(missing.verdict).toBe("undetermined");
    expect(missing.missing.join(" ")).toContain("weekly contribution");
    expect(missing.dominates).toBe(false);
  });

  it("calls a genuine tie a tie and keeps a trade-off a trade-off", () => {
    const left = sideOf({ name: "Baseline", nodes: seedNodes, edges: seedEdges, requestedUnits: 6 });
    const same = sideOf({ name: "Copy", nodes: seedNodes, edges: seedEdges, requestedUnits: 6 });
    expect(dominance(left, same).verdict).toBe("tie");
    // Faster work but a longer promise: a real trade-off, not a win.
    const faster = sideOf({
      name: "Faster",
      nodes: seedNodes.map((node) =>
        node.id === "print"
          ? { ...node, data: { ...node.data, activeSeconds: 600 } }
          : node.id === "demand"
            ? { ...node, data: { ...node.data, promisedDays: 5 } }
            : node,
      ),
      edges: seedEdges,
      requestedUnits: 6,
    });
    const tradeoff = dominance(left, faster);
    expect(tradeoff.verdict).toBe("tradeoff");
    expect(tradeoff.reason).toContain("promise days");
  });

  it("names both sides of a real trade-off", () => {
    const fast = seedNodes.map((node) =>
      node.id === "print" ? { ...node, data: { ...node.data, activeSeconds: 600 } } : node,
    );
    const left = sideOf({ name: "Twelve", nodes: seedNodes, edges: seedEdges, requestedUnits: 10 });
    const right = sideOf({ name: "Ten", nodes: fast, edges: seedEdges, requestedUnits: 10 });
    const verdict = dominance(left, right);
    expect(verdict.dominates).toBe(false);
    expect(verdict.reason).toContain("Twelve is better on");
    expect(verdict.reason).toContain("Ten is better on");
  });

  it("shows eight individual orders against a blocked five-day pool", () => {
    const left = sideOf({
      name: "Baseline",
      nodes: withDeadline(seedNodes, 3),
      edges: seedEdges,
      requestedUnits: 10,
    });
    const right = sideOf({
      name: "Pooled",
      nodes: withDeadline(pooledNodes(5), 3),
      edges: seedEdges,
      requestedUnits: 10,
    });
    const result = compareSides(left, right);
    expect(result.comparable).toBe(true);
    const served = result.rows.find((row) => row.label === "Served units");
    expect(served?.left).toBe("8");
    expect(served?.right).toBe("0");
    expect(served?.delta).toBe("-8");
    const contribution = result.rows.find((row) => row.label === "Weekly contribution");
    expect(contribution?.delta).toBe("-CAD 96");
  });

  it("refuses a headline delta when the cohort or deadline differs", () => {
    const left = sideOf({
      name: "Baseline",
      nodes: seedNodes,
      edges: seedEdges,
      requestedUnits: 6,
    });
    const right = sideOf({
      name: "Pooled",
      nodes: pooledNodes(5),
      edges: seedEdges,
      requestedUnits: 10,
    });
    const result = compareSides(left, right);
    expect(result.comparable).toBe(false);
    expect(result.reasons.join(" ")).toContain("requested volumes differ");

    const other = sideOf({
      name: "Deadline",
      nodes: seedNodes.map((node) =>
        node.id === "demand" ? { ...node, data: { ...node.data, buyerMaxDays: 4 } } : node,
      ),
      edges: seedEdges,
      requestedUnits: 6,
    });
    expect(compareSides(left, other).reasons.join(" ")).toContain("deadline differs");
  });

  it("lists node-level field changes and refuses a cohort delta", () => {
    const left = sideOf({
      name: "Baseline",
      nodes: seedNodes,
      edges: seedEdges,
      requestedUnits: 6,
    });
    const changed = seedNodes.map((node) =>
      node.id === "print" ? { ...node, data: { ...node.data, unitCents: 2900 } } : node,
    );
    const right = sideOf({
      name: "Fork",
      nodes: changed,
      edges: seedEdges,
      requestedUnits: 6,
    });
    const result = compareSides(left, right);
    expect(
      result.nodeChanges.some(
        (change) =>
          change.nodeId === "print" &&
          change.field === "unitCents" &&
          change.left === "2700" &&
          change.right === "2900",
      ),
    ).toBe(true);

    const cohort = sideOf({
      name: "Cohort",
      nodes: seedNodes.map((node) =>
        node.id === "demand"
          ? { ...node, data: { ...node.data, cohort: "rush only" } }
          : node,
      ),
      edges: seedEdges,
      requestedUnits: 6,
    });
    expect(compareSides(left, cohort).reasons.join(" ")).toContain("cohorts differ");
  });

  it("evaluates low, base and high volumes without inventing a probability", () => {
    const left = sideOf({
      name: "Baseline",
      nodes: withDeadline(seedNodes, 3),
      edges: seedEdges,
      requestedUnits: 10,
    });
    const right = sideOf({
      name: "Pooled",
      nodes: withDeadline(pooledNodes(5), 3),
      edges: seedEdges,
      requestedUnits: 10,
    });
    const rows = sensitivity(left, right, 10);
    expect(rows.map((row) => row.label)).toEqual(["Low", "Base", "High"]);
    expect(rows.map((row) => row.units)).toEqual([8, 10, 12]);
    expect(rows[0].leftServed).toBe("8");
    expect(rows[0].rightServed).toBe("0");
    expect(rows[2].leftServed).toBe("8");
    const pools = compareSides(left, right).rows.find((row) => row.label === "Pools");
    expect(pools?.left).toContain("operator");
    expect(pools?.right).toContain("operator");
  });
});
describe("contract eligibility", () => {
  /**
   * Handbook 6.5: the eligibility test covers unit of work, observation period,
   * committed load and the quality/service floor as well as cohort, currency,
   * perspective and deadline. A fork that renames the unit and then "wins" is
   * not the same comparison, and its delta must not be printed as one headline.
   */
  function sideName(nodes: BoardNode[], name: string) {
    return sideOf({ name, nodes, edges: seedEdges, requestedUnits: 6 });
  }

  it("refuses a headline delta when the unit of work differs", () => {
    const named = seedNodes.map((node) =>
      node.id === "demand"
        ? { ...node, data: { ...node.data, unitOfWork: "accepted job" } }
        : node,
    );
    const left = sideOf({ name: "Baseline", nodes: named, edges: seedEdges, requestedUnits: 6 });
    const right = sideName(seedNodes, "Renamed");
    const compared = compareSides(left, right);
    expect(compared.comparable).toBe(false);
    expect(compared.reasons.join(" ")).toContain("units of work differ");
    expect(compareSides(left, right).rows.find((row) => row.label === "Weekly contribution")?.delta).toBeNull();
    expect(dominance(left, right).verdict).toBe("undetermined");
  });

  it("refuses a headline delta when the quality floor differs", () => {
    const floored = seedNodes.map((node) =>
      node.id === "demand"
        ? { ...node, data: { ...node.data, qualityFloor: "no misprints" } }
        : node,
    );
    const left = sideName(seedNodes, "Baseline");
    const right = sideName(floored, "Stricter floor");
    expect(compareSides(left, right).reasons.join(" ")).toContain("quality or service floors differ");
  });

  it("refuses a headline delta when the observation period or committed load differs", () => {
    const named = (field: "period" | "committedLoad", value: string) =>
      sideName(
        seedNodes.map((node) =>
          node.id === "demand" ? { ...node, data: { ...node.data, [field]: value } } : node,
        ),
        value,
      );
    const weekly = named("period", "one week");
    const monthly = named("period", "one month");
    expect(compareSides(weekly, monthly).reasons.join(" ")).toContain("observation periods differ");

    const sixty = named("committedLoad", "60 orders");
    const forty = named("committedLoad", "40 orders");
    expect(compareSides(sixty, forty).reasons.join(" ")).toContain("committed load differs");
  });

  it("refuses a headline delta when the outcome definition differs", () => {
    const named = (value: string) =>
      sideName(
        seedNodes.map((node) =>
          node.id === "demand" ? { ...node, data: { ...node.data, outcomeDefinition: value } } : node,
        ),
        value,
      );
    const released = named("labels released to the buyer");
    const paid = named("invoice paid");
    expect(compareSides(released, paid).reasons.join(" ")).toContain(
      "outcome definitions differ",
    );
    expect(compareSides(released, paid).comparable).toBe(false);
    // Same definition on both sides stays comparable.
    expect(compareSides(named("labels released"), named("labels released")).comparable).toBe(true);
  });

  it("keeps the two sides equal when the contract terms match", () => {
    const same = seedNodes.map((node) =>
      node.id === "demand"
        ? { ...node, data: { ...node.data, unitOfWork: "accepted job", qualityFloor: "no misprints" } }
        : node,
    );
    const left = sideName(same, "Baseline");
    const right = sideName(same.map((node) => ({ ...node, data: { ...node.data } })), "Copy");
    expect(compareSides(left, right).comparable).toBe(true);
  });
});
describe("dominance and the pool that actually binds", () => {
  // Handbook 6.5 ("Dominance", line 373): "A dominates B only when A is feasible,
  // at least as good in every required direction, and strictly better in at least
  // one." A route whose *reviewer* pool is over its available minutes is not
  // feasible, whatever the first pool happens to say.
  function twoPool(clerkMinutes: number, reviewMinutes: number, reviewerBudget: number) {
    const nodes = [
      {
        id: "demand",
        type: "card",
        position: { x: 0, y: 0 },
        data: {
          family: "demand",
          title: "Eligible exceptions",
          requestedUnits: 20,
          unitPriceCents: null,
          promisedDays: null,
          buyerMaxDays: null,
        },
      },
      {
        id: "match",
        type: "card",
        position: { x: 1, y: 0 },
        data: {
          family: "process",
          title: "Match evidence",
          resourceId: "clerk",
          activeSeconds: clerkMinutes * 60,
          setupSeconds: 0,
          batchSize: 1,
          reworkBps: 0,
          rateCentsPerHour: null,
        },
      },
      {
        id: "release",
        type: "card",
        position: { x: 2, y: 0 },
        data: {
          family: "process",
          title: "Release the exception",
          resourceId: "reviewer",
          activeSeconds: reviewMinutes * 60,
          setupSeconds: 0,
          batchSize: 1,
          reworkBps: 0,
          rateCentsPerHour: null,
        },
      },
      {
        id: "clerk",
        type: "card",
        position: { x: 1, y: 2 },
        data: {
          family: "constraint",
          title: "Clerk minutes",
          resourceId: "clerk",
          availableSeconds: 120 * 60,
        },
      },
      {
        id: "reviewer",
        type: "card",
        position: { x: 2, y: 2 },
        data: {
          family: "constraint",
          title: "Reviewer minutes",
          resourceId: "reviewer",
          availableSeconds: reviewerBudget * 60,
        },
      },
      {
        id: "economics",
        type: "card",
        position: { x: 0, y: 2 },
        data: {
          family: "economics",
          title: "Internal service",
          currency: "CAD",
          perspective: "internal",
        },
      },
    ] as unknown as BoardNode[];
    const edges = [
      { id: "e1", source: "demand", target: "match", sourceHandle: "volume_out", targetHandle: "volume_in", relation: "flows_to" },
      { id: "e2", source: "match", target: "release", sourceHandle: "volume_out", targetHandle: "volume_in", relation: "flows_to" },
      { id: "e3", source: "release", target: "economics", sourceHandle: "volume_out", targetHandle: "volume_in", relation: "flows_to" },
      { id: "e4", source: "clerk", target: "match", sourceHandle: "resource_out", targetHandle: "resource_in", relation: "uses_resource" },
      { id: "e5", source: "reviewer", target: "release", sourceHandle: "resource_out", targetHandle: "resource_in", relation: "uses_resource" },
    ] as unknown as BoardEdge[];
    return { nodes, edges };
  }

  it("does not call a route with an overloaded second pool the winner", () => {
    const base = twoPool(8, 2, 48);
    const prefill = twoPool(4, 3, 48);
    const left = sideOf({ name: "Baseline", ...base, requestedUnits: 20 });
    const right = sideOf({ name: "Prefilled", ...prefill, requestedUnits: 20 });

    // Twenty cases at three reviewer minutes is sixty of forty-eight available.
    const reviewer = right.poolLoads.find((pool) => pool.id === "reviewer");
    expect(reviewer?.state).toBe("blocked");
    expect(left.served).toBe(15);
    expect(right.served).toBe(16);

    const verdict = dominance(right, left);
    expect(verdict.dominates).toBe(false);
    expect(verdict.verdict).toBe("undetermined");
    expect(verdict.reason).toMatch(/reviewer|pool/i);
  });

  it("reports a pool overload next to the verdict instead of one pool standing for the branch", () => {
    const prefill = twoPool(4, 3, 48);
    const right = sideOf({ name: "Prefilled", ...prefill, requestedUnits: 20 });
    const blocked = right.poolLoads.filter((pool) => pool.state === "blocked").map((pool) => pool.id);
    expect(blocked).toContain("reviewer");
    const loads = right.poolLoads;
    expect(Array.isArray(loads)).toBe(true);
    expect(loads.length).toBe(2);
    expect(loads.every((load: { exceeds: boolean }) => typeof load.exceeds === "boolean")).toBe(true);
  });
  it("does not let card order decide which pool the comparison reads", () => {
    // Handbook 6.5 compares one named measure. Reading pools[0] meant the answer
    // depended on the order the cards were drawn in, so the same comparison could
    // flip between "dominates" and "trade-off".
    const clerkFirst = twoPool(4, 3, 48);
    const reviewerFirst = {
      nodes: [...clerkFirst.nodes].reverse(),
      edges: clerkFirst.edges,
    };
    const a = sideOf({ name: "Prefilled", ...clerkFirst, requestedUnits: 20 });
    const b = sideOf({ name: "Prefilled", ...reviewerFirst, requestedUnits: 20 });
    // Same graph, different draw order: the binding pool is the same one.
    expect(a.bindingPool).toBe(b.bindingPool);
    expect(a.minutesTicks).toBe(b.minutesTicks);
  });

  it("refuses a verdict when the two sides bind on different pools", () => {
    // Baseline: 8 clerk min/case against a tight clerk pool -> clerk-bound.
    // Prefill: 4 clerk min/case against a roomy clerk pool but only 24 reviewer
    // minutes for 20 cases at 3 minutes each -> reviewer-bound.
    const baseline = sideOf({ name: "Baseline", ...twoPool(8, 2, 600), requestedUnits: 20 });
    const prefill = sideOf({ name: "Prefilled", ...twoPool(4, 3, 24), requestedUnits: 20 });
    // The baseline is clerk-bound and the candidate reviewer-bound, so "operator
    // minutes" is a different measure on each side.
    expect(baseline.bindingPool).not.toBe(prefill.bindingPool);
    const verdict = dominance(prefill, baseline);
    expect(verdict.dominates).toBe(false);
    expect(verdict.reason).toMatch(/different pools/);
  });
  it("computes the binding pool the same way for the measure and the name", () => {
    // The side read the pool with one rule for the minute count and a second for
    // the name, so a zero-capacity or null-availability pool could disagree with
    // itself. One rule now answers both.
    // 20 cases at 8 clerk minutes is 160 of 120 available (133%); the reviewer
    // pool is 40 of 48 (83%). The clerk pool is the one that binds.
    const tight = sideOf({ name: "Tight", ...twoPool(8, 2, 48), requestedUnits: 20 });
    expect(tight.bindingPool).toBe("clerk");
    // The minute count is that pool's own load, not another pool's.
    const reviewer = tight.poolLoads.find((pool) => pool.id === "reviewer");
    expect(reviewer).toBeTruthy();
    expect(tight.minutesTicks).not.toBeNull();
  });

  it("prints an incomplete load as unknown, not as its lower bound", () => {
    const incomplete = seedNodes.map((node) =>
      node.id === "print" ? { ...node, data: { ...node.data, activeSeconds: undefined } } : node,
    );
    const side = sideOf({ name: "Incomplete", nodes: incomplete, edges: seedEdges, requestedUnits: 6 });
    expect(side.minutesTicks).toBeNull();
    const pair = compareSides(side, side);
    const minutes = pair.rows.find((row) => row.label === "Operator minutes");
    expect(minutes?.left).toBe("unknown");
    expect(minutes?.right).toBe("unknown");
    expect(side.pools.every((pool) => pool.used === "unknown")).toBe(true);
    // The per-pool row agrees: unknown is the state, not zero and not a floor.
    expect(side.pools.every((pool) => pool.usedMinutes === null)).toBe(true);
    // The counterfactual pool row reads the same load; a lower bound is unknown.
    expect(side.poolLoads.every((pool) => pool.usedMinutes === null)).toBe(true);
  });

  it("does not let array order decide an exact utilisation tie", () => {
    // The seed graph has ONE pool, so the original version of this test proved
    // nothing: there was no tie to break. Two pools at identical utilisation is
    // the case that matters, and reversing the card order must not change the
    // pool the comparison names.
    const tied = [
      { id: "demand", type: "card", position: { x: 0, y: 0 }, data: { family: "demand", title: "Cases", requestedUnits: 10, unitPriceCents: null, promisedDays: null, buyerMaxDays: null } },
      { id: "a", type: "card", position: { x: 1, y: 0 }, data: { family: "process", title: "A", resourceId: "pa", activeSeconds: 600, setupSeconds: 0, batchSize: 1, reworkBps: 0, rateCentsPerHour: null } },
      { id: "b", type: "card", position: { x: 2, y: 0 }, data: { family: "process", title: "B", resourceId: "pb", activeSeconds: 600, setupSeconds: 0, batchSize: 1, reworkBps: 0, rateCentsPerHour: null } },
      { id: "pa", type: "card", position: { x: 1, y: 2 }, data: { family: "constraint", title: "PA", resourceId: "pa", availableSeconds: 6000 } },
      { id: "pb", type: "card", position: { x: 2, y: 2 }, data: { family: "constraint", title: "PB", resourceId: "pb", availableSeconds: 6000 } },
      { id: "economics", type: "card", position: { x: 0, y: 2 }, data: { family: "economics", title: "Internal", currency: "CAD", perspective: "internal" } },
    ] as unknown as BoardNode[];
    const edges = [
      { id: "e1", source: "demand", target: "a", sourceHandle: "volume_out", targetHandle: "volume_in", relation: "flows_to" },
      { id: "e2", source: "a", target: "b", sourceHandle: "volume_out", targetHandle: "volume_in", relation: "flows_to" },
      { id: "e3", source: "b", target: "economics", sourceHandle: "volume_out", targetHandle: "volume_in", relation: "flows_to" },
      { id: "e4", source: "pa", target: "a", sourceHandle: "resource_out", targetHandle: "resource_in", relation: "uses_resource" },
      { id: "e5", source: "pb", target: "b", sourceHandle: "resource_out", targetHandle: "resource_in", relation: "uses_resource" },
    ] as unknown as BoardEdge[];
    const forward = sideOf({ name: "Same", nodes: tied, edges, requestedUnits: 10 });
    const reverse = sideOf({ name: "Same", nodes: [...tied].reverse(), edges, requestedUnits: 10 });
    expect(forward.bindingPool).toBe(reverse.bindingPool);
    expect(forward.minutesTicks).toBe(reverse.minutesTicks);
    // A self-comparison must not refuse itself for naming different pools.
    expect(dominance(forward, reverse).reason).not.toContain("different pools");
    // Both pools really are tied, so the choice above is a tie-break and not a
    // coincidence of the engine listing one first.
    expect(forward.poolLoads.map((pool) => pool.usedMinutes)).toEqual([100, 100]);
  });
});
describe("R1-17: one definition of a blank contract term", () => {
  // The same table api/tests/test_decision_runs.py reads: Python's `strip` and
  // JavaScript's `trim` disagree on U+001C..U+001F, U+0085 and U+FEFF, so the two
  // sides must not call either of them.
  const table = termTable as { cases: Array<{ input: string; expected: string | null }> };

  it("normalizes every case in the shared table", () => {
    expect(table.cases.length).toBeGreaterThan(10);
    for (const entry of table.cases) {
      expect(normalizeTerm(entry.input), JSON.stringify(entry.input)).toBe(entry.expected);
    }
  });

  it("reads a side's cohort through it", () => {
    const board = seedNodes.map((node) =>
      node.id === "demand" ? { ...node, data: { ...node.data, cohort: "Retail " } } : node,
    );
    expect(sideOf({ name: "a", nodes: board, edges: seedEdges, requestedUnits: 10 }).cohort).toBe("Retail");
  });
});


describe("R2-9: a money delta is exact above 2^53", () => {
  it("separates two amounts that differ by one cent", () => {
    // 2^53 = 9007199254740992; the next integers are not all representable.
    expect(deltaCents("9007199254740992", "9007199254740993", "CAD")).toBe("+CAD 0.01");
    expect(deltaCents("9007199254740993", "9007199254740992", "CAD")).toBe("-CAD 0.01");
    expect(deltaCents("9007199254740993", "9007199254740993", "CAD")).toBe("CAD 0");
    // Number would call both of these the same amount.
    expect(Number("9007199254740993")).toBe(Number("9007199254740992"));
  });

  it("keeps the ordinary small-amount text unchanged", () => {
    expect(deltaCents("1200", "7200", "CAD")).toBe("+CAD 60");
    expect(deltaCents("7200", "1200", "CAD")).toBe("-CAD 60");
    expect(deltaCents("0", "1250", "USD")).toBe("+USD 12.5");
    expect(deltaCents("0", "1205", "USD")).toBe("+USD 12.05");
    expect(deltaCents(null, "5", "CAD")).toBeNull();
    expect(formatCentsExact(123456789n, "CAD")).toBe("CAD 1,234,567.89");
  });
});

describe("V1 ordinary comparison policy", () => {
  const run = (nodes:BoardNode[], edges = seedEdges, requestedUnits = 6) =>
    sideOf({name:"Synthetic", nodes, edges, requestedUnits});
  it.each(["owner","unknown owner","reviewer","source","measurement","condition","carrier","gate state","payer","quality","unit label","cohort","buyer deadline"])(
    "withholds matched endorsement for a changed %s", field => {
      const graph = structuredClone(seedNodes);
      const demand = graph.find(n=>n.id==="demand")!.data;
      const work = graph.find(n=>n.id==="print")!.data;
      const gate=work.gates![0];
      if(field==="owner") demand.decisionOwner="Other private owner";
      if(field==="unknown owner") delete demand.decisionOwner;
      if(field==="reviewer") gate.reviewer="Another reviewer";
      if(field==="source") gate.sourceId="policy-2";
      if(field==="measurement") gate.measured="changed";
      if(field==="condition") gate.condition="control-2";
      if(field==="carrier") { demand.gates=work.gates; delete work.gates; }
      if(field==="gate state") gate.state="unknown";
      if(field==="payer") delete graph.find(n=>n.id==="score")!.data.perspective;
      if(field==="quality") demand.qualityFloor="new floor";
      if(field==="unit label") demand.unitLabel="bundle";
      if(field==="cohort") demand.cohort="new cohort";
      if(field==="buyer deadline") demand.buyerMaxDays=3;
      const a=run(seedNodes), b=run(graph);
      expect(a.projection.result && b.projection.result).toBeTruthy();
      const pair=compareSides(a,b);
      expect(pair.comparable).toBe(false);
      expect(pair.reasons.join(" ")).not.toMatch(/private owner|Another reviewer|policy-2/);
      expect(pair.rows.every(row=>row.delta===null)).toBe(true);
      expect(dominance(a,b).verdict).toBe("undetermined");
    });
  function money(price:number|null, fixed:number, variable=0) {
    const graph=structuredClone(seedNodes);
    Object.assign(graph[0].data,{unitPriceCents:price,requestedUnits:10000});
    Object.assign(graph[1].data,{unitCents:0,activeSeconds:1,rateCentsPerHour:0});
    graph[2].data.availableSeconds=10000;
    Object.assign(graph[3].data,{fixedWeeklyCents:fixed,variableBasis:"known",variableCentsPerUnit:variable});
    return run(graph, seedEdges, 10000);
  }
  it.each([
    [900719925475,9007,0,"9007199254740993","9007199254740992"],
    [0,992,900719925474,"-9007199254740992","-9007199254740993"],
  ] as const)("dominance_preserves_a_cent_past_2pow53 price %s", (price,fixed,variable,l,r)=>{
    const a=money(price,fixed,variable), b=money(price,fixed+1,variable);
    expect(JSON.parse(JSON.stringify([a.contributionCents,b.contributionCents]))).toEqual([l,r]);
    expect(dominance(a,b).verdict).toBe("left");
    expect(dominance(b,a).verdict).toBe("right");
    expect(dominance(a,a).verdict).toBe("tie");
    expect(compareSides(a,b).rows.find(row=>row.label==="Weekly contribution")).toMatchObject({
      left:formatCentsExact(BigInt(l),"CAD"), right:formatCentsExact(BigInt(r),"CAD"), delta:"-CAD 0.01"});
  });
  it("distinguishes zero, missing money and exact integer ticks",()=>{
    const a=money(0,0);
    expect(a.contributionCents).toBe("0");
    expect(dominance(a,money(null,0)).verdict).toBe("undetermined");
    expect(dominance({...a,minutesTicks:"9007199254740993"},{...a,minutesTicks:"9007199254740992"}).verdict).toBe("right");
  });
  it("never emits a delta for noncanonical amounts and preserves sub-display tick differences",()=>{
    const a=money(0,0);
    const blank=compareSides({...a,minutesTicks:"1e5",contributionCents:"1e5"},a);
    for(const label of ["Operator minutes","Weekly contribution"])
      expect(blank.rows.find(row=>row.label===label)).toMatchObject({left:"unknown",delta:null});
    const b={...a,minutesTicks:"9007199254740992"};
    const c={...a,minutesTicks:"9007199254740993"};
    expect(compareSides(b,c).rows.find(r=>r.label==="Operator minutes")!.delta).toBe("+1 tick");
    expect(compareSides(b,c,"archive_v4").rows.find(r=>r.label==="Operator minutes")!.delta).toBe("0.0");
  });
  it("permits the real split insertion as a pin only when both arms preserve the original approval",()=>{
    const state=useBlueprint.getState();
    const baseline={nodes:seedNodes,edges:seedEdges};
    let candidate:{nodes:BoardNode[];edges:BoardEdge[]};
    try {
      useBlueprint.setState({...baseline,requestedUnits:6,history:[],future:[],selectedId:"print",nextNodeNumber:5});
      expect(useBlueprint.getState().addDecision()).toBeTruthy();
      const {nodes,edges}=useBlueprint.getState();
      candidate=structuredClone({nodes,edges});
    } finally { useBlueprint.setState(state,true); }
    const arm=candidate.nodes.find(n=>n.id==="step-5")!, split=candidate.nodes.find(n=>n.data.family==="decision")!;
    expect(arm.data.gates).toEqual(seedNodes[1].data.gates);
    expect(classifyPair(baseline,candidate,"portable").level).toBe("standalone");
    expect(pinnedRouteBoundary(baseline,candidate)).toEqual({level:"scenario",reasons:[]});
    expect(evaluateRoutedRun({baseline,candidate}).comparable).toBe(true);
    const check=()=>expect(pinnedRouteBoundary(baseline,candidate).level).toBe("standalone");
    arm.data.gates=structuredClone(arm.data.gates!);
    arm.data.gates[0].reviewer="other";
    check();
    delete arm.data.gates![0].reviewer;
    split.data.holdGate="proof_approved";
    check();
    split.data.holdGate="";
    delete arm.data.gates;
    check();
  });
  it("distinguishes two unequal loads closer than a floating point epsilon",()=>{
    const nodes=structuredClone(seedNodes), edges=structuredClone(seedEdges);
    Object.assign(nodes[1].data,{resourceId:"a",activeSeconds:1});
    Object.assign(nodes[2].data,{resourceId:"a",availableSeconds:1_000_000_000});
    nodes.push({...nodes[1],id:"second",data:{...nodes[1].data,resourceId:"z",gates:[]}},
      {...nodes[2],id:"pool-z",data:{...nodes[2].data,resourceId:"z",availableSeconds:999_999_999}});
    const exit=edges.find(e=>e.id==="flow-print-score")!;
    edges.push({...exit,id:"exit-z",source:"second"},
      {...edges.find(e=>e.relation==="uses_resource")!,id:"resource-z",source:"pool-z",target:"second"});
    exit.target="second";
    const a=run(nodes,edges,1);
    expect(a.served).toBe(1);
    expect(a.pools.map(p=>p.id).sort()).toEqual(["a","z"]);
    expect(a.bindingPool).toBe("z");
    expect(run(nodes.reverse(),edges,1).bindingPool).toBe("z");
  });
});
