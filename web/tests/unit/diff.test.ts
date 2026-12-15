import { describe, expect, it } from "vitest";
import { graphDiff } from "../../src/domain/diff";
import { seedEdges, seedNodes } from "../../src/domain/seed";
import type { BoardEdge, BoardNode } from "../../src/domain/types";

const base = { nodes: seedNodes, edges: seedEdges };

function patch(id: string, data: Record<string, unknown>, nodes = seedNodes): BoardNode[] {
  return nodes.map((node) => (node.id === id ? { ...node, data: { ...node.data, ...data } } : node));
}

describe("graphDiff: what is not a difference", () => {
  it("reports nothing for the same graph", () => {
    const diff = graphDiff(base, base);
    expect(diff.isEmpty).toBe(true);
    expect(diff.nodes).toEqual({ added: [], removed: [], changed: [] });
    expect(diff.edges).toEqual({ added: [], removed: [], changed: [] });
    expect(diff.affectedResources).toEqual([]);
    expect(diff.changedAssumptions).toEqual([]);
  });

  it("ignores positions, array order, selection and wire ids", () => {
    const moved = seedNodes
      .map((node) => ({ ...node, position: { x: node.position.x + 50, y: node.position.y - 9 }, selected: true }))
      .reverse() as BoardNode[];
    const edges = [...seedEdges].reverse().map((edge) => ({ ...edge, id: `renamed-${edge.id}`, selected: true }));
    expect(graphDiff(base, { nodes: moved, edges }).isEmpty).toBe(true);
  });

  it("treats an absent port name and the default port name as the same wire", () => {
    const bare = seedEdges.map(({ sourceHandle: _s, targetHandle: _t, ...edge }) => edge as BoardEdge);
    expect(graphDiff(base, { nodes: seedNodes, edges: bare }).isEmpty).toBe(true);
  });
});

describe("graphDiff: nodes", () => {
  it("lists the fields that changed, sorted, with before and after", () => {
    const branch = { nodes: patch("print", { activeSeconds: 600, actor: "Second operator" }), edges: seedEdges };
    const diff = graphDiff(base, branch);
    expect(diff.nodes.added).toEqual([]);
    expect(diff.nodes.removed).toEqual([]);
    expect(diff.nodes.changed).toHaveLength(1);
    expect(diff.nodes.changed[0]).toMatchObject({
      id: "print",
      title: "Print labels",
      family: "process",
      fields: ["activeSeconds", "actor"],
    });
    expect(diff.nodes.changed[0].deltas).toEqual([
      { field: "activeSeconds", before: 720, after: 600 },
      { field: "actor", before: "Shop operator", after: "Second operator" },
    ]);
    expect(diff.isEmpty).toBe(false);
  });

  it("reports a field that was unset and a field that was cleared", () => {
    const set = graphDiff(base, { nodes: patch("print", { owner: undefined, tag: undefined }), edges: seedEdges });
    expect(set.nodes.changed[0].fields).toEqual(["owner", "tag"]);
    const added = graphDiff(base, { nodes: patch("print", { subtitle: "new" }), edges: seedEdges });
    expect(added.nodes.changed[0].deltas).toEqual([{ field: "subtitle", before: undefined, after: "new" }]);
  });

  it("lists added and removed cards by id", () => {
    const extra: BoardNode = { id: "step-1", type: "card", position: { x: 0, y: 0 }, data: { family: "process", title: "Check" } };
    const diff = graphDiff(base, { nodes: [...seedNodes.filter((node) => node.id !== "challenge"), extra], edges: seedEdges });
    expect(diff.nodes.added).toEqual([{ id: "step-1", title: "Check", family: "process" }]);
    expect(diff.nodes.removed).toEqual([{ id: "challenge", title: "Challenge the bottleneck", family: "action" }]);
  });

  it("reports a card that changes family", () => {
    const diff = graphDiff(base, { nodes: patch("challenge", { family: "evidence" }), edges: seedEdges });
    expect(diff.nodes.changed[0].fields).toEqual(["family"]);
  });
});

describe("graphDiff: edges", () => {
  it("names an added context wire with its label and a removed volume wire", () => {
    const context: BoardEdge = {
      id: "c1",
      source: "demand",
      target: "print",
      sourceHandle: "context_out",
      targetHandle: "context_in",
      relation: "context",
      contextLabel: "money",
    };
    const edges = [...seedEdges.filter((edge) => edge.id !== "flow-print-score"), context];
    const diff = graphDiff(base, { nodes: seedNodes, edges });
    expect(diff.edges.added.map((edge) => edge.text)).toEqual(["Shelf-label orders → Print labels (context: money)"]);
    expect(diff.edges.removed.map((edge) => edge.text)).toEqual(["Print labels → Shop contribution (volume)"]);
    expect(diff.edges.changed).toEqual([]);
  });

  it("tells two context wires between the same pair apart by label", () => {
    const wire = (label: "money" | "material"): BoardEdge => ({
      id: `c-${label}`,
      source: "demand",
      target: "print",
      sourceHandle: "context_out",
      targetHandle: "context_in",
      relation: "context",
      contextLabel: label,
    });
    const diff = graphDiff({ nodes: seedNodes, edges: [wire("money")] }, { nodes: seedNodes, edges: [wire("money"), wire("material")] });
    expect(diff.edges.added.map((edge) => edge.contextLabel)).toEqual(["material"]);
    expect(diff.edges.removed).toEqual([]);
  });

  it("reports a wire that keeps its ends but moves to another port as changed", () => {
    const arm = (handle: string): BoardEdge => ({
      id: "arm",
      source: "print",
      target: "score",
      sourceHandle: handle,
      targetHandle: "volume_in",
      relation: "flows_to",
    });
    const diff = graphDiff(
      { nodes: seedNodes, edges: [arm("standard_out")] },
      { nodes: seedNodes, edges: [arm("exception_out")] },
    );
    expect(diff.edges.changed.map((edge) => [edge.key, edge.fields])).toEqual([["flows_to|print|score|", ["sourceHandle"]]]);
    expect(diff.edges.added).toEqual([]);
  });
});

describe("graphDiff: affected resources", () => {
  it("names the pool of a step whose time changed", () => {
    expect(graphDiff(base, { nodes: patch("print", { activeSeconds: 600 }), edges: seedEdges }).affectedResources).toEqual(["operator"]);
  });

  it("names a pool whose capacity changed", () => {
    expect(graphDiff(base, { nodes: patch("operator-pool", { availableSeconds: 7200 }), edges: seedEdges }).affectedResources).toEqual(["operator"]);
  });

  it("does not name a pool for a change that only moves money", () => {
    const diff = graphDiff(base, { nodes: patch("print", { unitCents: 2500 }), edges: seedEdges });
    expect(diff.nodes.changed[0].fields).toEqual(["unitCents"]);
    expect(diff.affectedResources).toEqual([]);
  });

  it("names every pool when the demand volume changes", () => {
    expect(graphDiff(base, { nodes: patch("demand", { requestedUnits: 9 }), edges: seedEdges }).affectedResources).toEqual(["operator"]);
  });

  it("names the pool a step moves from and to", () => {
    const second = { id: "reviewer-pool", type: "card" as const, position: { x: 0, y: 0 }, data: { family: "constraint" as const, title: "Reviewer", resourceId: "reviewer", availableSeconds: 600 } };
    const withPool = { nodes: [...seedNodes, second], edges: seedEdges };
    const moved = { nodes: patch("print", { resourceId: "reviewer" }, withPool.nodes), edges: seedEdges };
    expect(graphDiff(withPool, moved).affectedResources).toEqual(["operator", "reviewer"]);
  });

  it("names the pool when a resource wire is removed or a new pool card is added", () => {
    const noWire = { nodes: seedNodes, edges: seedEdges.filter((edge) => edge.id !== "pool-print") };
    expect(graphDiff(base, noWire).affectedResources).toEqual(["operator"]);
    const second = { id: "reviewer-pool", type: "card" as const, position: { x: 0, y: 0 }, data: { family: "constraint" as const, title: "Reviewer", resourceId: "reviewer" } };
    expect(graphDiff(base, { nodes: [...seedNodes, second], edges: seedEdges }).affectedResources).toEqual(["reviewer"]);
  });

  it("does not name a pool for an annotation wire", () => {
    const context: BoardEdge = {
      id: "c1",
      source: "demand",
      target: "print",
      sourceHandle: "context_out",
      targetHandle: "context_in",
      relation: "context",
      contextLabel: "money",
    };
    expect(graphDiff(base, { nodes: seedNodes, edges: [...seedEdges, context] }).affectedResources).toEqual([]);
  });

  it("marks every pool affected when observedCases or split order changes on a decision node", () => {
    const split: BoardNode = {
      id: "split",
      type: "card",
      position: { x: 0, y: 0 },
      data: {
        family: "decision",
        title: "Triage",
        standardCases: 1,
        exceptionCases: 1,
        order: "standard_first",
      },
    };
    const withSplit = { nodes: [...seedNodes, split], edges: seedEdges };
    const orderChanged = {
      nodes: [...seedNodes, { ...split, data: { ...split.data, order: "exception_first" as const } }],
      edges: seedEdges,
    };
    expect(graphDiff(withSplit, orderChanged).affectedResources).toEqual(["operator"]);
    const observedChanged = {
      nodes: [
        ...seedNodes,
        {
          ...split,
          data: {
            ...split.data,
            order: "observed" as const,
            observedCases: [{ id: "C-1", route: "standard" as const }],
          },
        },
      ],
      edges: seedEdges,
    };
    expect(graphDiff(withSplit, observedChanged).affectedResources).toEqual(["operator"]);
    const missingRuleChanged = {
      nodes: [...seedNodes, { ...split, data: { ...split.data, missing: "exception" as const } }],
      edges: seedEdges,
    };
    expect(graphDiff(withSplit, missingRuleChanged).affectedResources).toEqual(["operator"]);
  });
});

describe("graphDiff: changed assumptions", () => {
  const assumed = { activeSeconds: "assumed" as const, rateCentsPerHour: "observed" as const };
  const withProvenance = { nodes: patch("print", { provenance: assumed }), edges: seedEdges };

  it("reports a value that rests on an assumption", () => {
    const branch = { nodes: patch("print", { provenance: assumed, activeSeconds: 600 }), edges: seedEdges };
    expect(graphDiff(withProvenance, branch).changedAssumptions).toEqual([
      { nodeId: "print", title: "Print labels", kind: "value", field: "activeSeconds", before: 720, after: 600 },
    ]);
  });

  it("does not report a changed value that is observed", () => {
    const branch = { nodes: patch("print", { provenance: assumed, rateCentsPerHour: 5000 }), edges: seedEdges };
    expect(graphDiff(withProvenance, branch).changedAssumptions).toEqual([]);
  });

  it("reports a provenance that changed", () => {
    const branch = { nodes: patch("print", { provenance: { ...assumed, activeSeconds: "observed" as const } }), edges: seedEdges };
    expect(graphDiff(withProvenance, branch).changedAssumptions).toEqual([
      { nodeId: "print", title: "Print labels", kind: "provenance", field: "activeSeconds", before: "assumed", after: "observed" },
    ]);
  });

  it("reports an evidence review and a gate state", () => {
    const review = graphDiff(base, { nodes: patch("proof-evidence", { review: "supported" }), edges: seedEdges });
    expect(review.changedAssumptions).toEqual([
      { nodeId: "proof-evidence", title: "Proof approval", kind: "review", field: "review", before: "assumed", after: "supported" },
    ]);
    const gate = graphDiff(base, { nodes: patch("print", { gates: [{ id: "proof_approved", state: "fail" }] }), edges: seedEdges });
    expect(gate.changedAssumptions).toEqual([
      { nodeId: "print", title: "Print labels", kind: "gate", field: "gates.proof_approved", before: "pass", after: "fail" },
    ]);
  });
});
