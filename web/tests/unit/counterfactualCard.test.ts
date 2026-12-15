import { describe, expect, it } from "vitest";
import {
  assumptionText,
  buildCounterfactual,
  flipInputFor,
  flipPointsFromPoints,
  flipPointsForSweep,
  routedFlipPoints,
} from "../../src/domain/counterfactualCard";
import { apRoutedPack } from "../../src/domain/packs/data/apRouted";
import { projectRouted } from "../../src/domain/routedProjection";
import { evaluateRoutedRun } from "../../src/domain/routedRun";
import { summariseRouted } from "../../src/domain/routedSummary";
import { seedEdges, seedNodes } from "../../src/domain/seed";
import { sweepOf } from "../../src/domain/sweep";
import { simulateRouted } from "../../src/engine/routed.mjs";
import type { BoardEdge, BoardNode } from "../../src/domain/types";

function patch(id: string, data: Record<string, unknown>, nodes: BoardNode[] = seedNodes): BoardNode[] {
  return nodes.map((node) => (node.id === id ? { ...node, data: { ...node.data, ...data } } : node));
}

const baseline = {
  name: "Baseline",
  nodes: seedNodes,
  edges: seedEdges,
  requestedUnits: 6,
};
const faster = {
  name: "Fork",
  nodes: patch("print", { activeSeconds: 360 }),
  edges: seedEdges,
  requestedUnits: 6,
};

function modelFor(
  candidate: { name: string; nodes: BoardNode[]; edges: BoardEdge[]; requestedUnits: number },
  extra: Partial<Parameters<typeof buildCounterfactual>[0]> = {},
) {
  return buildCounterfactual({
    baseline,
    candidate,
    revision: 3,
    generation: "digest-3",
    ...extra,
  });
}

describe("flip neighbours", () => {
  it("counts a tie as an answer and a change to a win as a flip", () => {
    const flips = flipPointsFromPoints({
      points: [
        { value: 0, preference: "equal" },
        { value: 1, preference: "equal" },
        { value: 2, preference: "right" },
        { value: 3, preference: "right" },
      ],
      label: "Requested units on “Demand”",
      unit: "orders",
      names: { baseline: "Baseline", candidate: "Fork" },
    });
    expect(flips).toHaveLength(1);
    expect(flips[0]).toMatchObject({ value: 2, previous: 1, before: "equal", after: "candidate" });
    expect(flips[0].previousText).toBe("1 orders");
    expect(flips[0].valueText).toBe("2 orders");
    expect(flips[0].sentence).toContain("Fork wins at 2 orders");
  });

  it("names both decided neighbours across an unknown gap", () => {
    const flips = flipPointsFromPoints({
      points: [
        { value: 7, preference: "left" },
        { value: 8, preference: "unknown" },
        { value: 9, preference: "unknown" },
        { value: 10, preference: "right" },
      ],
      label: "Requested units",
      unit: "orders",
      names: { baseline: "Baseline", candidate: "Fork" },
    });
    expect(flips).toHaveLength(1);
    expect(flips[0]).toMatchObject({ value: 10, previous: 7, gap: [8, 9], before: "baseline", after: "candidate" });
    expect(flips[0].sentence).toContain("values 8–9 are unknown");
  });

  it("reads the routed sweep in the comparison's own vocabulary", () => {
    const flips = routedFlipPoints(
      [
        { exceptions: 0, verdict: "ahead" },
        { exceptions: 3, verdict: "ahead" },
        { exceptions: 4, verdict: "tie" },
        { exceptions: 5, verdict: "behind" },
        { exceptions: 6, verdict: "behind" },
      ],
      {
        kind: "exceptions",
        label: "Exception mix on “Route by receipt match”",
        unit: "exceptions",
        nodeId: "apr-split",
        nodeTitle: "Route by receipt match",
        splitId: "apr-split",
        totalUnits: 10,
      },
      { baseline: "Baseline", candidate: "Fork" },
    );
    expect(flips.map((flip) => [flip.previous, flip.value, flip.after])).toEqual([
      [3, 4, "equal"],
      [4, 5, "baseline"],
    ]);
  });

  it("finds the flip in the seed's faster print where the baseline hits its pool", () => {
    const flipInput = flipInputFor("requestedUnits", {
      baseline,
      candidate: faster,
      decisivePool: "operator",
    });
    const sweep = sweepOf({
      left: baseline,
      right: faster,
      sweep: { kind: "requestedUnits" },
      from: 0,
      to: 16,
      metric: "served",
      scope: "both",
    });
    const flips = flipPointsForSweep(sweep, flipInput, { baseline: "Baseline", candidate: "Fork" });
    expect(flips.length).toBeGreaterThan(0);
    expect(flips[0]).toMatchObject({ value: 9, previous: 8, before: "equal", after: "candidate" });
    expect(flips[0].sentence).toContain("Requested units on “Shelf-label orders”");
  });
});

describe("buildCounterfactual: the six states", () => {
  it("an exact tie has no missing measurement and no reversal", () => {
    const model = modelFor({ ...baseline, name: "Fork" });
    expect(model.state.state).toBe("tie");
    expect(model.state.smallestMissingMeasurement).toBeNull();
    expect(model.state.owner).toBeNull();
    expect(model.firstReversal).toContain("No reversal");
    expect(model.decisivePool).toBe("operator");
    expect(model.denominator).toBe("6 orders / week · CAD · unnamed cohort");
    expect(model.assumptions).toEqual([]);
  });

  it("a comparable trial carries a conditional first reversal", () => {
    const model = modelFor(faster);
    expect(model.state.state).toBe("comparable");
    expect(model.state.leader).toBe("right");
    expect(model.flips.length).toBeGreaterThan(0);
    expect(model.flips[0].value).toBe(9);
    expect(model.conditional).toContain("Conditional:");
    expect(model.firstReversal).toContain("First reversal");
    expect(model.displaced.join(" ")).toContain("Print labels: 12 min → 6 min per case");
    expect(model.flipInput.kind).toBe("requestedUnits");
    expect(model.revision).toBe(3);
    expect(model.generation).toBe("digest-3");
  });

  it("does not borrow a different baseline volume to assert a saved winner", () => {
    const model = modelFor({ ...faster, requestedUnits: 9 });
    expect(model.state.state).toBe("unpaired");
    expect(model.state.leader).toBe("undetermined");
    expect(model.totals.every(row => row.delta === null)).toBe(true);
    expect(model.conditional).toBeNull();
    expect(model.firstReversal).not.toMatch(/wins|holds/i);
  });

  it("an incomplete graph names the smallest missing measurement and its owner", () => {
    const model = modelFor({
      ...baseline,
      name: "Fork",
      nodes: seedNodes.filter((node) => node.id !== "score"),
    });
    expect(model.state.state).toBe("incomplete_graph");
    expect(model.state.smallestMissingMeasurement).toBe("An outcome card naming who pays on Fork");
    expect(model.state.owner).toBe("the branch author");
  });

  it("an unknown buyer threshold names the missing deadline and the decision owner", () => {
    const model = modelFor({
      ...baseline,
      name: "Fork",
      nodes: patch("demand", { buyerMaxDays: null }),
    });
    expect(model.state.state).toBe("unknown_buyer_threshold");
    expect(model.state.smallestMissingMeasurement).toBe(
      "The buyer's maximum acceptable delivery days on Fork",
    );
    expect(model.state.owner).toBe("Shop owner");
  });

  it("disputed evidence blocks a verdict and names the reviewer", () => {
    const model = modelFor({
      ...baseline,
      name: "Fork",
      nodes: patch("proof-evidence", { review: "contradicted", reviewer: "Ana" }),
    });
    expect(model.state.state).toBe("disputed_evidence");
    expect(model.state.owner).toBe("Ana");
    expect(model.state.smallestMissingMeasurement).toBe(
      "A reviewer decision on the claim “Proof approval” (Fork)",
    );
  });

  it("a parked comparison is not compared at all", () => {
    const model = modelFor(faster, { paused: { right: true } });
    expect(model.state.state).toBe("paused");
    expect(model.state.pausedSides).toEqual(["right"]);
    expect(model.state.smallestMissingMeasurement).toBeNull();
  });
});

describe("buildCounterfactual: a routed trial", () => {
  const graph = apRoutedPack.graph;
  const base = {
    name: "Baseline",
    nodes: graph.nodes as BoardNode[],
    edges: graph.edges as BoardEdge[],
    requestedUnits: 10,
  };
  const chosen = {
    ...base,
    name: "Fork",
    nodes: (graph.nodes as BoardNode[]).map((node) =>
      node.id === "apr-split"
        ? { ...node, data: { ...node.data, standardCases: 5, exceptionCases: 5 } }
        : node,
    ),
  };

  it("reads the exception sweep and the held exception arm", () => {
    const plan = projectRouted(chosen.nodes, chosen.edges);
    const summary =
      plan.spec ? summariseRouted(simulateRouted(plan.spec), plan.spec) : null;
    const routed = evaluateRoutedRun({
      baseline: { name: base.name, nodes: base.nodes, edges: base.edges },
      candidate: { name: chosen.name, nodes: chosen.nodes, edges: chosen.edges },
    });
    const model = modelFor(chosen, { baseline: base, routed, routedSummary: summary });
    expect(model.routed).toBe(true);
    expect(model.flipInput.kind).toBe("exceptions");
    expect(model.tested).toMatchObject({ from: 0, to: 10, unit: "exceptions" });
    expect(model.flips.length).toBeGreaterThan(0);
    expect(model.flips[0]).toMatchObject({ value: 5, previous: 4, before: "unknown", after: "unknown" });
    expect(model.flips[0].sentence).toContain("Counts only: 6 → 5");
    expect(model.state.leader).toBe("undetermined");
    expect(model.state.wins).toEqual([]);
    expect(model.state.loses).toEqual([]);
    expect(model.conditional).toBeNull();
    expect(model.firstReversal).toContain("exceptions");
    expect(model.decisivePool).toBe("reviewer");
    expect(model.denominator).toBe("10 invoice exceptions / week · CAD · unnamed cohort");
    expect(model.overflow).toContain("reviewer");
    expect(model.totals.some((row) => row.label === "Released cases")).toBe(true);
    expect(model.state.state).toBe("unpaired");
    expect(model.state.message).toMatch(/pinned route/i);
    expect(model.state.reasons.join(" ")).toMatch(/cases|mix|cohort/i);
    expect(model.totals.every(row => row.delta === null)).toBe(true);
    expect(model.firstReversal).not.toMatch(/wins|ahead|behind/i);
  });

  it("preserves the same-mix pinned control without implying parent equivalence", () => {
    const twin = { ...base, name: "Same mix" };
    const routed = evaluateRoutedRun({ baseline: base, candidate: twin });
    const model = modelFor(twin, { baseline: base, routed });
    expect(routed.comparable).toBe(true);
    expect(model.state.state).toBe("comparable");
    expect(model.state.leader).toBe("undetermined");
    expect(model.flips[0]).toMatchObject({ previous: 4, value: 5 });
    expect(model.firstReversal).toContain("first behind at 5 exceptions");
    expect(model.state.message).toMatch(/pinned route/i);
  });

  it("does not reclassify an uncomputable routed baseline as two lawful separate scenarios", () => {
    const broken = { ...base, edges: [] };
    const routed = evaluateRoutedRun({ baseline: broken, candidate: chosen });
    const model = modelFor(chosen, { baseline: broken, routed });
    expect(routed.ledgers.baseline).toBeNull();
    expect(model.state.state).toBe("incomplete_graph");
    expect(model.flips).toEqual([]);
    expect(model.conditional).toBeNull();
  });

  it("names the decisive pool's work instead of a serial projection that cannot read a split", () => {
    const plan = projectRouted(chosen.nodes, chosen.edges);
    const summary =
      plan.spec ? summariseRouted(simulateRouted(plan.spec), plan.spec) : null;
    const routed = evaluateRoutedRun({
      baseline: { name: base.name, nodes: base.nodes, edges: base.edges },
      candidate: { name: chosen.name, nodes: chosen.nodes, edges: chosen.edges },
    });
    const model = modelFor(chosen, { baseline: base, routed, routedSummary: summary });
    expect(model.displaced.join(" ")).toContain("Route by receipt match");
    expect(model.state.state).not.toBe("incomplete_graph");
  });
});

describe("assumption text", () => {
  it("formats a time and a money assumption with the branch currency", () => {
    expect(
      assumptionText(
        { nodeId: "print", title: "Print labels", kind: "value", field: "activeSeconds", before: 720, after: 360 },
        "CAD",
      ),
    ).toBe("Print labels · active time: 12 min → 6 min (value)");
    expect(
      assumptionText(
        { nodeId: "score", title: "Shop contribution", kind: "value", field: "fixedWeeklyCents", before: 0, after: 5000 },
        "CAD",
      ),
    ).toBe("Shop contribution · fixed cost: CAD 0 → CAD 50 (value)");
  });
});
