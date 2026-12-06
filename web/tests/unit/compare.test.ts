import { describe, expect, it } from "vitest";
import { compareSides, dominance, sensitivity, sideOf } from "../../src/domain/compare";
import { seedEdges, seedNodes } from "../../src/domain/seed";
import type { BoardNode } from "../../src/domain/types";
import { ROUTE_PRESETS } from "../../src/state/blueprint";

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
    const worse = seedNodes.map((node) =>
      node.id === "print" ? { ...node, data: { ...node.data, unitCents: 3700 } } : node,
    );
    const good = sideOf({ name: "Individual", nodes: seedNodes, edges: seedEdges, requestedUnits: 10 });
    const bad = sideOf({ name: "Costly", nodes: worse, edges: seedEdges, requestedUnits: 10 });
    const verdict = dominance(good, bad);
    expect(verdict.dominates).toBe(true);
    expect(verdict.basis).toContain("contribution");
    expect(verdict.reason).toContain("dominates");
    expect(dominance(bad, good).dominates).toBe(false);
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
