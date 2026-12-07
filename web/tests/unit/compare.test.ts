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
