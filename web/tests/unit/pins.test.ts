import { describe, expect, it, vi } from "vitest";
import {
  RELATION_WORD,
  edgeLabel,
  edgeLabels,
  handleNamesFor,
  pinLabel,
  relationForHandles,
} from "../../src/domain/connections";
import { seedEdges, seedNodes } from "../../src/domain/seed";

/**
 * W4c: a pin is named by its relation, its direction and — when a wire already
 * reaches it — the card at the other end. The words come from the connection
 * contract, not from the card.
 */
describe("pin names", () => {
  it("indexes wire titles once, preserving first duplicate, blanks, missing IDs and order", () => {
    const first = { ...seedNodes[0], data: { ...seedNodes[0].data, title: "" } };
    const nodes = [first, ...seedNodes];
    const extra = { ...seedEdges[0], source: first.id, target: "no-target", relation: "context" as const };
    const edges = [extra, ...seedEdges, { ...extra, source: "no-source", target: first.id }];
    const reference = edges.map((edge) => edgeLabel(edge, nodes));
    const scan = vi.spyOn(nodes, "find");
    try {
      expect(edgeLabels(edges, nodes)).toEqual(reference);
      expect(scan).not.toHaveBeenCalled();
    } finally {
      scan.mockRestore();
    }
  });

  it("uses the contract's word for each relation", () => {
    expect(RELATION_WORD).toEqual({
      flows_to: "volume",
      uses_resource: "minutes",
      attaches_evidence: "claim",
      targets: "action",
      context: "context",
    });
    for (const [sourceHandle, targetHandle] of [
      ["volume_out", "volume_in"],
      ["standard_out", "volume_in"],
      ["exception_out", "volume_in"],
      ["resource_out", "resource_in"],
      ["evidence_out", "evidence_in"],
      ["action_out", "action_in"],
      ["context_out", "context_in"],
    ]) {
      const relation = relationForHandles(sourceHandle, targetHandle);
      expect(relation, sourceHandle).not.toBeNull();
      expect(pinLabel(sourceHandle, "Print labels")?.toLowerCase(), sourceHandle).toContain(
        RELATION_WORD[relation!],
      );
    }
  });

  it("names the relation, the direction and the other end", () => {
    expect(pinLabel("volume_out", "Print labels")).toBe("Volume out, to Print labels");
    expect(pinLabel("volume_in", "Shelf-label orders")).toBe(
      "Volume in, from Shelf-label orders",
    );
    expect(pinLabel("resource_in", "Operator time")).toBe("Minutes in, from Operator time");
    expect(pinLabel("evidence_out", "Print labels")).toBe("Claim out, to Print labels");
    expect(pinLabel("action_out", "Print labels")).toBe("Action out, to Print labels");
    expect(pinLabel("context_in", "Shop contribution")).toBe(
      "Context in, from Shop contribution",
    );
  });

  it("names an arm of a split, and an unwired pin without inventing an end", () => {
    expect(pinLabel("standard_out", "Check")).toBe(
      "Volume out (standard arm), to Check",
    );
    expect(pinLabel("exception_out", null)).toBe("Volume out (exception arm)");
    expect(pinLabel("context_out", null)).toBe("Context out");
    expect(pinLabel("unknown_handle", "Print labels")).toBeNull();
  });

  it("reads the seed graph through the card that owns the pin", () => {
    const demand = handleNamesFor(seedNodes, seedEdges, "demand");
    expect(demand.volume_out).toBe("Volume out, to Print labels");
    // A pin with no wire is absent: the card falls back to its direction only.
    expect(demand.context_in).toBeUndefined();

    const print = handleNamesFor(seedNodes, seedEdges, "print");
    expect(print).toEqual({
      volume_in: "Volume in, from Shelf-label orders",
      volume_out: "Volume out, to Shop contribution",
      resource_in: "Minutes in, from Operator time",
      evidence_in: "Claim in, from Proof approval",
      action_in: "Action in, from Challenge the bottleneck",
    });
  });

  it("joins several claims on one pin instead of picking one", () => {
    const nodes = [
      ...seedNodes,
      {
        id: "receipt-evidence",
        type: "card" as const,
        position: { x: 0, y: 0 },
        data: { family: "evidence" as const, title: "Receipt photo", review: "supported" as const },
      },
    ];
    const edges = [
      ...seedEdges,
      {
        id: "evidence-receipt",
        source: "receipt-evidence",
        target: "print",
        sourceHandle: "evidence_out",
        targetHandle: "evidence_in",
        relation: "attaches_evidence" as const,
      },
    ];
    expect(handleNamesFor(nodes, edges, "print").evidence_in).toBe(
      "Claim in, from Proof approval, Receipt photo",
    );
  });

  it("keeps a card's names identical while only a position changes", () => {
    const before = handleNamesFor(seedNodes, seedEdges, "print");
    const moved = seedNodes.map((node) =>
      node.id === "print" ? { ...node, position: { x: 1, y: 2 } } : { ...node },
    );
    const after = handleNamesFor(moved, seedEdges, "print");
    // Same object: a drag frame must not re-render every card to rename a pin.
    expect(after).toBe(before);
    const renamed = moved.map((node) =>
      node.id === "demand" ? { ...node, data: { ...node.data, title: "New orders" } } : node,
    );
    expect(handleNamesFor(renamed, seedEdges, "print")).not.toBe(before);
    expect(handleNamesFor(renamed, seedEdges, "print").volume_in).toBe(
      "Volume in, from New orders",
    );
  });
});
