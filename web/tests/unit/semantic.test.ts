import { describe, expect, it } from "vitest";
import {
  hashText,
  isAnnotationEdge,
  isEngineEdge,
  semanticCanonical,
  semanticDigest,
} from "../../src/domain/semantic";
import { seedEdges, seedNodes } from "../../src/domain/seed";
import type { BoardEdge, BoardNode } from "../../src/domain/types";

const digest = (nodes: BoardNode[], edges: BoardEdge[]) => semanticDigest(nodes, edges);
const base = digest(seedNodes, seedEdges);

function patch(id: string, data: Record<string, unknown>, nodes = seedNodes): BoardNode[] {
  return nodes.map((node) => (node.id === id ? { ...node, data: { ...node.data, ...data } } : node));
}

describe("isEngineEdge", () => {
  const edge = (relation: BoardEdge["relation"]) => ({ relation });

  it("is true for the wires the engine executes", () => {
    expect(isEngineEdge(edge("flows_to"))).toBe(true);
    expect(isEngineEdge(edge("uses_resource"))).toBe(true);
  });

  it("is false for evidence, action and context wires", () => {
    expect(isEngineEdge(edge("attaches_evidence"))).toBe(false);
    expect(isEngineEdge(edge("targets"))).toBe(false);
    expect(isEngineEdge(edge("context"))).toBe(false);
    expect(isAnnotationEdge(edge("context"))).toBe(true);
    expect(isAnnotationEdge(edge("flows_to"))).toBe(false);
  });
});

describe("semanticDigest leaves the digest alone", () => {
  it("is deterministic and a short string", () => {
    expect(base).toBe(digest(seedNodes, seedEdges));
    expect(base).toMatch(/^[0-9a-z]{6,12}$/);
  });

  it("when a card is moved", () => {
    const moved = seedNodes.map((node) =>
      node.id === "print" ? { ...node, position: { x: 999, y: -40 } } : node,
    );
    expect(digest(moved, seedEdges)).toBe(base);
  });

  it("for selection, measured size and other canvas state", () => {
    const decorated = seedNodes.map((node) => ({
      ...node,
      selected: true,
      dragging: true,
      measured: { width: 240, height: 120 },
      width: 240,
      height: 120,
      className: "is-dimmed",
      style: { opacity: 0.2 },
    })) as BoardNode[];
    const drawn = seedEdges.map((edge) => ({ ...edge, selected: true, animated: true, label: "x", style: { stroke: "red" } }));
    expect(digest(decorated, drawn)).toBe(base);
  });

  it("when node and edge arrays are reordered", () => {
    expect(digest([...seedNodes].reverse(), [...seedEdges].reverse())).toBe(base);
  });

  it("when a wire is re-created with another id", () => {
    const renamed = seedEdges.map((edge) => ({ ...edge, id: `x-${edge.id}` }));
    expect(digest(seedNodes, renamed)).toBe(base);
  });

  it("when an absent port name is written out as the default", () => {
    const bare = seedEdges.map(({ sourceHandle: _s, targetHandle: _t, ...edge }) => edge as BoardEdge);
    expect(digest(seedNodes, bare)).toBe(base);
  });

  it("when a context wire is added, relabelled or removed", () => {
    const context: BoardEdge = {
      id: "ctx-1",
      source: "demand",
      target: "print",
      sourceHandle: "context_out",
      targetHandle: "context_in",
      relation: "context",
      contextLabel: "money",
    };
    expect(digest(seedNodes, [...seedEdges, context])).toBe(base);
    expect(digest(seedNodes, [...seedEdges, { ...context, contextLabel: "decision" }])).toBe(base);
  });

  it("when an annotation is edited, while a route edit still changes it", () => {
    const context: BoardEdge = {
      id: "ctx-edit",
      source: "demand",
      target: "print",
      sourceHandle: "context_out",
      targetHandle: "context_in",
      relation: "context",
      contextLabel: "material",
    };
    const annotated = [...seedEdges, context];
    const edited: BoardEdge[] = annotated.map((edge) =>
      edge.id === context.id ? { ...edge, contextLabel: "decision" } : edge,
    );
    expect(digest(seedNodes, edited)).toBe(digest(seedNodes, annotated));
    const rerouted = seedEdges.map((edge) =>
      edge.id === "flow-demand-print" ? { ...edge, target: "score" } : edge,
    );
    expect(digest(seedNodes, rerouted)).not.toBe(base);
  });

  it("when an evidence or action wire changes: neither feeds the arithmetic", () => {
    const withoutEvidence = seedEdges.filter((edge) => edge.relation !== "attaches_evidence" && edge.relation !== "targets");
    expect(digest(seedNodes, withoutEvidence)).toBe(base);
  });

  it("for cosmetic text and derived records", () => {
    expect(digest(patch("print", { subtitle: "new", detail: "x", tag: "Other" }), seedEdges)).toBe(base);
    expect(
      digest(patch("print", { candidates: [{ id: "c1" }], pilotOffer: { feeCents: 1 } }), seedEdges),
    ).toBe(base);
  });

  it("when a card is only renamed, unless titles are asked for", () => {
    const renamed = patch("print", { title: "Print the labels" });
    expect(digest(renamed, seedEdges)).toBe(base);
    expect(semanticDigest(renamed, seedEdges, { titles: true })).not.toBe(
      semanticDigest(seedNodes, seedEdges, { titles: true }),
    );
  });

  it("when a card's gate list is reordered", () => {
    const gates = [
      { id: "a_gate", state: "pass" as const },
      { id: "b_gate", state: "unknown" as const },
    ];
    expect(digest(patch("print", { gates }), seedEdges)).toBe(digest(patch("print", { gates: [...gates].reverse() }), seedEdges));
  });

  it("when keys inside a card are written in another order", () => {
    const reordered = seedNodes.map((node) =>
      node.id === "print"
        ? { ...node, data: Object.fromEntries(Object.entries(node.data).reverse()) as typeof node.data }
        : node,
    );
    expect(digest(reordered, seedEdges)).toBe(base);
  });

  it("when a wire points at a card that does not exist", () => {
    const ghost: BoardEdge = {
      id: "ghost",
      source: "print",
      target: "gone",
      sourceHandle: "volume_out",
      targetHandle: "volume_in",
      relation: "flows_to",
    };
    expect(digest(seedNodes, [...seedEdges, ghost])).toBe(base);
  });
});

describe("semanticDigest changes", () => {
  it("when a volume wire is removed or re-pointed", () => {
    expect(digest(seedNodes, seedEdges.filter((edge) => edge.id !== "flow-demand-print"))).not.toBe(base);
    const repointed = seedEdges.map((edge) => (edge.id === "flow-demand-print" ? { ...edge, target: "score" } : edge));
    expect(digest(seedNodes, repointed)).not.toBe(base);
  });

  it("when a resource wire is removed", () => {
    expect(digest(seedNodes, seedEdges.filter((edge) => edge.id !== "pool-print"))).not.toBe(base);
  });

  it("when a split arm is swapped", () => {
    const arm = (handle: string): BoardEdge => ({
      id: "arm",
      source: "print",
      target: "score",
      sourceHandle: handle,
      targetHandle: "volume_in",
      relation: "flows_to",
    });
    expect(digest(seedNodes, [arm("standard_out")])).not.toBe(digest(seedNodes, [arm("exception_out")]));
  });

  it("when a numeric field changes by one", () => {
    expect(digest(patch("print", { activeSeconds: 721 }), seedEdges)).not.toBe(base);
    expect(digest(patch("operator-pool", { availableSeconds: 6001 }), seedEdges)).not.toBe(base);
    expect(digest(patch("demand", { requestedUnits: 7 }), seedEdges)).not.toBe(base);
  });

  it("when a number becomes unknown, and unknown is not zero", () => {
    const unknown = digest(patch("print", { activeSeconds: null }), seedEdges);
    const zero = digest(patch("print", { activeSeconds: 0 }), seedEdges);
    expect(unknown).not.toBe(base);
    expect(unknown).not.toBe(zero);
  });

  it("when a gate state changes", () => {
    expect(digest(patch("print", { gates: [{ id: "proof_approved", state: "fail" }] }), seedEdges)).not.toBe(base);
  });

  it("when a card is added or removed", () => {
    const extra: BoardNode = { id: "extra", type: "card", position: { x: 0, y: 0 }, data: { family: "process", title: "Extra" } };
    expect(digest([...seedNodes, extra], seedEdges)).not.toBe(base);
    expect(digest(seedNodes.filter((node) => node.id !== "challenge"), seedEdges)).not.toBe(base);
  });

  it("when an evidence card's review changes", () => {
    expect(digest(patch("proof-evidence", { review: "supported" }), seedEdges)).not.toBe(base);
  });
});

describe("semanticCanonical and hashText", () => {
  it("drops positions from the canonical text", () => {
    const text = semanticCanonical(seedNodes, seedEdges);
    expect(text).not.toContain("position");
    expect(text).toContain('"relation":"flows_to"');
    expect(text).not.toContain('"relation":"context"');
  });

  it("hashes different text differently and equal text equally", () => {
    expect(hashText("a")).toBe(hashText("a"));
    expect(hashText("a")).not.toBe(hashText("b"));
    expect(hashText("ab")).not.toBe(hashText("ba"));
  });
});
