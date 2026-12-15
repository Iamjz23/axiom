import { describe, expect, it } from "vitest";
import {
  applyPlan,
  describeRejection,
  legalTargets,
  planConnect,
  planInsert,
  wireId,
  type RouteGraph,
} from "../../src/domain/routeEdit";
import { projectGraph } from "../../src/domain/project";
import { semanticCanonical } from "../../src/domain/semantic";
import { seedEdges, seedNodes } from "../../src/domain/seed";
import type { BoardEdge, BoardNode, CardData } from "../../src/domain/types";

const seedGraph: RouteGraph = { nodes: seedNodes, edges: seedEdges };

function card(id: string, data: Partial<CardData> & { family: CardData["family"] }): BoardNode {
  return { id, type: "card", position: { x: 0, y: 0 }, data: { title: id, ...data } as CardData };
}

const newStep: BoardNode = card("step-1", {
  family: "process",
  title: "Check artwork",
  resourceId: "operator",
  batchSize: 1,
  activeSeconds: 300,
  setupSeconds: 0,
  rateCentsPerHour: 4500,
  reworkBps: 0,
  unitCents: 0,
  repeatCents: 0,
  setupCents: 0,
});

const split: BoardNode = card("split-1", { family: "decision", title: "Triage", standardCases: 5, exceptionCases: 1 });

/** The seed with its volume wires removed, so every connection is still to be made. */
const unwired: RouteGraph = {
  nodes: seedNodes,
  edges: seedEdges.filter((edge) => edge.relation !== "flows_to"),
};

function frozen<T>(value: T): string {
  return JSON.stringify(value);
}

function ok<T extends { ok: boolean }>(result: T): Extract<T, { ok: true }> {
  expect(result.ok).toBe(true);
  return result as Extract<T, { ok: true }>;
}

describe("planInsert", () => {
  it("replaces one volume wire with two and plans the card, without mutating the graph", () => {
    const before = frozen(seedGraph);
    const plan = ok(planInsert(seedGraph, "flow-demand-print", newStep));
    expect(frozen(seedGraph)).toBe(before);
    expect(plan.addNodes).toEqual([newStep]);
    expect(plan.removeEdges).toEqual(["flow-demand-print"]);
    expect(plan.addEdges.map((edge) => [edge.id, edge.source, edge.target, edge.sourceHandle, edge.targetHandle, edge.relation])).toEqual([
      ["flow-add-step-1", "demand", "step-1", "volume_out", "volume_in", "flows_to"],
      ["flow-add-out-step-1", "step-1", "print", "volume_out", "volume_in", "flows_to"],
    ]);
    expect(plan.selectId).toBe("step-1");
    expect(plan.summary).toBe("Check artwork inserted between Shelf-label orders and Print labels.");
    expect(plan.preview.before).toEqual(["Shelf-label orders (volume out) → Print labels"]);
    expect(plan.preview.after).toEqual([
      "Shelf-label orders (volume out) → Check artwork",
      "Check artwork (volume out) → Print labels",
    ]);
  });

  it("produces a route the projection accepts, in order", () => {
    const first = applyPlan(seedGraph, ok(planInsert(seedGraph, "flow-demand-print", newStep)));
    expect(projectGraph(first.nodes, first.edges, 6).processIds).toEqual(["step-1", "print"]);
    const last = applyPlan(seedGraph, ok(planInsert(seedGraph, "flow-print-score", newStep)));
    expect(projectGraph(last.nodes, last.edges, 6).processIds).toEqual(["print", "step-1"]);
  });

  it("saves the same graph content as removing the wire and connecting twice", () => {
    const inserted = applyPlan(seedGraph, ok(planInsert(seedGraph, "flow-demand-print", newStep)));
    let manual: RouteGraph = {
      nodes: [...seedNodes, newStep],
      edges: seedEdges.filter((edge) => edge.id !== "flow-demand-print"),
    };
    manual = applyPlan(manual, ok(planConnect(manual, "demand", "volume_out", "step-1", "volume_in", "flows_to")));
    manual = applyPlan(manual, ok(planConnect(manual, "step-1", "volume_out", "print", "volume_in", "flows_to")));
    expect(semanticCanonical(manual.nodes, manual.edges)).toBe(semanticCanonical(inserted.nodes, inserted.edges));
  });

  it("validates the new wires after removing the old one, so the old target is free to receive again", () => {
    // Without the removal, `print` would still have an incoming wire and refuse the second one.
    expect(planInsert(seedGraph, "flow-demand-print", newStep).ok).toBe(true);
  });

  it("inserts into a split arm and keeps the arm", () => {
    const nodes = [
      card("d", { family: "demand" }),
      split,
      card("a", { family: "process" }),
      card("b", { family: "process" }),
      card("e", { family: "economics" }),
    ];
    const edges: BoardEdge[] = [
      { id: "w1", source: "d", target: "split-1", sourceHandle: "volume_out", targetHandle: "volume_in", relation: "flows_to" },
      { id: "w2", source: "split-1", target: "a", sourceHandle: "standard_out", targetHandle: "volume_in", relation: "flows_to" },
      { id: "w3", source: "split-1", target: "b", sourceHandle: "exception_out", targetHandle: "volume_in", relation: "flows_to" },
    ];
    const plan = ok(planInsert({ nodes, edges }, "w3", newStep));
    expect(plan.addEdges[0]).toMatchObject({ source: "split-1", target: "step-1", sourceHandle: "exception_out" });
    expect(plan.addEdges[1]).toMatchObject({ source: "step-1", target: "b" });
  });

  it("can insert a split, wiring its first free arm onward", () => {
    const plan = ok(planInsert(seedGraph, "flow-demand-print", split));
    expect(plan.addEdges[0]).toMatchObject({ source: "demand", target: "split-1", sourceHandle: "volume_out" });
    expect(plan.addEdges[1]).toMatchObject({ source: "split-1", target: "print", sourceHandle: "standard_out" });
  });

  it("refuses a second split, a wrong card kind, a taken id and a non-volume wire", () => {
    const withSplit: RouteGraph = { nodes: [...seedNodes, split], edges: seedEdges };
    const second = planInsert(withSplit, "flow-demand-print", card("split-2", { family: "decision" }));
    expect(second).toMatchObject({ ok: false, reason: "one_split" });
    expect(planInsert(seedGraph, "flow-demand-print", card("ev", { family: "evidence" }))).toMatchObject({
      ok: false,
      reason: "wrong_card_kind",
    });
    expect(planInsert(seedGraph, "flow-demand-print", card("print", { family: "process" }))).toMatchObject({
      ok: false,
      reason: "duplicate_card",
    });
    expect(planInsert(seedGraph, "pool-print", newStep)).toMatchObject({ ok: false, reason: "not_volume_wire" });
    expect(planInsert(seedGraph, "nope", newStep)).toMatchObject({ ok: false, reason: "unknown_wire" });
  });

  it("tells a person what to do instead when a second split is refused", () => {
    const nodes = [card("d", { family: "demand" }), split, card("a", { family: "process" })];
    const edges: BoardEdge[] = [
      { id: "w1", source: "d", target: "split-1", sourceHandle: "volume_out", targetHandle: "volume_in", relation: "flows_to" },
      { id: "w2", source: "split-1", target: "a", sourceHandle: "standard_out", targetHandle: "volume_in", relation: "flows_to" },
    ];
    // A second split is refused before the wires are even judged.
    const result = planInsert({ nodes, edges }, "w2", card("split-2", { family: "decision", title: "Second" }));
    expect(result).toMatchObject({ ok: false, reason: "one_split" });
    expect(describeRejection(result)).toBe(
      "Cannot insert a card there. This version models one split per week; edit the existing split instead. Next: edit the existing split, or insert a process step.",
    );
  });

  it("leaves the graph alone when nothing is planned", () => {
    const before = frozen(seedGraph);
    planInsert(seedGraph, "pool-print", newStep);
    planInsert(seedGraph, "flow-demand-print", newStep);
    expect(frozen(seedGraph)).toBe(before);
  });
});

describe("planConnect", () => {
  it("gives the same plan from the form (no ports) and a drag (ports)", () => {
    const fromForm = ok(planConnect(unwired, "demand", null, "print", null, "flows_to"));
    const fromDrag = ok(planConnect(unwired, "demand", "volume_out", "print", "volume_in", "flows_to"));
    expect(fromDrag.addEdges).toEqual(fromForm.addEdges);
    expect(fromDrag.addEdges).toEqual([
      {
        id: "wire-flows_to-demand-print",
        source: "demand",
        target: "print",
        sourceHandle: "volume_out",
        targetHandle: "volume_in",
        relation: "flows_to",
      },
    ]);
    expect(fromDrag.removeEdges).toEqual([]);
    expect(fromDrag.addNodes).toEqual([]);
    expect(fromDrag.summary).toBe("Connected Shelf-label orders (volume out) to Print labels.");
    expect(wireId("flows_to", "demand", "print")).toBe(fromDrag.addEdges[0].id);
  });

  it("forwards a split's exception arm instead of taking the first free arm", () => {
    const nodes = [card("s", { family: "decision" }), card("a", { family: "process" })];
    const plan = ok(planConnect({ nodes, edges: [] }, "s", "exception_out", "a", "volume_in", "flows_to"));
    expect(plan.addEdges[0].sourceHandle).toBe("exception_out");
    const unnamed = ok(planConnect({ nodes, edges: [] }, "s", null, "a", null, "flows_to"));
    expect(unnamed.addEdges[0].sourceHandle).toBe("standard_out");
  });

  it("refuses a second wire on a split arm that is already taken", () => {
    const nodes = [card("s", { family: "decision" }), card("a", { family: "process" }), card("b", { family: "process" })];
    const edges: BoardEdge[] = [
      { id: "w", source: "s", target: "a", sourceHandle: "exception_out", targetHandle: "volume_in", relation: "flows_to" },
    ];
    const result = planConnect({ nodes, edges }, "s", "exception_out", "b", "volume_in", "flows_to");
    expect(result).toMatchObject({ ok: false, reason: "invalid_connection" });
    if (!result.ok) expect(result.message).toBe("The exception arm of this split already carries a wire. Remove it before adding another.");
  });

  it("labels a context wire and ids it like the store does", () => {
    const plan = ok(planConnect(seedGraph, "demand", "context_out", "print", "context_in", "context", "money"));
    expect(plan.addEdges[0]).toMatchObject({
      id: "wire-context-demand-print-money",
      relation: "context",
      contextLabel: "money",
      sourceHandle: "context_out",
    });
  });

  it("refuses ports that do not belong to the relation", () => {
    const result = planConnect(unwired, "demand", "volume_out", "operator-pool", "resource_in", "uses_resource");
    expect(result).toMatchObject({ ok: false, reason: "handle_mismatch" });
    const reversed = planConnect(unwired, "demand", "volume_out", "print", "resource_in", "flows_to");
    expect(reversed).toMatchObject({ ok: false, reason: "handle_mismatch" });
  });

  it("refuses an unknown card, a self-wire and a duplicate with the validator's reason", () => {
    expect(planConnect(unwired, "nope", null, "print", null, "flows_to")).toMatchObject({ ok: false, reason: "unknown_card" });
    const self = planConnect(unwired, "print", null, "print", null, "flows_to");
    expect(self).toMatchObject({ ok: false, message: "A card cannot wire to itself. Add a separate step instead." });
    const duplicate = planConnect(seedGraph, "operator-pool", "resource_out", "print", "resource_in", "uses_resource");
    expect(duplicate).toMatchObject({ ok: false, message: "That wire already exists." });
  });

  it("does not mutate the graph, accepted or refused", () => {
    const before = frozen(unwired);
    planConnect(unwired, "demand", null, "print", null, "flows_to");
    planConnect(unwired, "score", null, "print", null, "flows_to");
    expect(frozen(unwired)).toBe(before);
  });

  it("agrees with legalTargets: every legal target plans, every other target is refused", () => {
    const legal = legalTargets(unwired, { nodeId: "demand", handle: "volume_out" }).map((target) => target.nodeId);
    for (const node of seedNodes) {
      if (node.id === "demand") continue;
      const plan = planConnect(unwired, "demand", "volume_out", node.id, "volume_in", "flows_to");
      expect(plan.ok).toBe(legal.includes(node.id));
    }
  });
});

describe("legalTargets", () => {
  it("lists the cards a volume-out pin may reach, by id", () => {
    expect(legalTargets(unwired, { nodeId: "demand", handle: "volume_out" })).toEqual([
      { nodeId: "print", title: "Print labels", handle: "volume_in", relation: "flows_to", direction: "to" },
      { nodeId: "score", title: "Shop contribution", handle: "volume_in", relation: "flows_to", direction: "to" },
    ]);
  });

  it("lists the cards that can send into a volume-in pin", () => {
    expect(legalTargets(unwired, { nodeId: "print", handle: "volume_in" })).toEqual([
      { nodeId: "demand", title: "Shelf-label orders", handle: "volume_out", relation: "flows_to", direction: "from" },
    ]);
  });

  it("offers every operating card to an evidence pin, filtered by the real rules", () => {
    const targets = legalTargets({ nodes: seedNodes, edges: [] }, { nodeId: "proof-evidence", handle: "evidence_out" });
    expect(targets.map((target) => target.nodeId)).toEqual(["demand", "print", "score"]);
    expect(targets.every((target) => target.handle === "evidence_in")).toBe(true);
  });

  it("offers nothing once the single volume port is used", () => {
    expect(legalTargets(seedGraph, { nodeId: "demand", handle: "volume_out" })).toEqual([]);
  });

  it("gives a split two arm pins and refuses the wrong pin for a card kind", () => {
    const nodes = [card("s", { family: "decision" }), card("a", { family: "process" }), card("e", { family: "economics" })];
    const graph = { nodes, edges: [] };
    expect(legalTargets(graph, { nodeId: "s", handle: "exception_out" }).map((target) => target.nodeId)).toEqual(["a", "e"]);
    expect(legalTargets(graph, { nodeId: "s", handle: "volume_out" })).toEqual([]);
    expect(legalTargets(graph, { nodeId: "a", handle: "standard_out" })).toEqual([]);
    expect(legalTargets(graph, { nodeId: "a", handle: "no_such_pin" })).toEqual([]);
    expect(legalTargets(graph, { nodeId: "missing", handle: "volume_out" })).toEqual([]);
  });

  it("offers nothing from an arm that already carries a wire", () => {
    const nodes = [card("s", { family: "decision" }), card("a", { family: "process" }), card("b", { family: "process" })];
    const edges: BoardEdge[] = [
      { id: "w", source: "s", target: "a", sourceHandle: "standard_out", targetHandle: "volume_in", relation: "flows_to" },
    ];
    expect(legalTargets({ nodes, edges }, { nodeId: "s", handle: "standard_out" })).toEqual([]);
    expect(legalTargets({ nodes, edges }, { nodeId: "s", handle: "exception_out" }).map((target) => target.nodeId)).toEqual(["b"]);
  });
});

describe("describeRejection", () => {
  it("names source, target, the incompatibility and a legal next move", () => {
    const result = planConnect(unwired, "demand", "volume_out", "operator-pool", "volume_in", "flows_to");
    expect(result.ok).toBe(false);
    expect(describeRejection(result)).toBe(
      "Cannot connect “Shelf-label orders” (volume out) to “Operator time”. " +
        "A capacity card is not a step. Send volume to a process or the economics card. " +
        "Next: connect “Shelf-label orders” (volume out) to “Print labels” or “Shop contribution” instead.",
    );
  });

  it("falls back to freeing a port when nothing can accept the wire", () => {
    const result = planConnect(seedGraph, "demand", "volume_out", "operator-pool", "volume_in", "flows_to");
    expect(describeRejection(result)).toBe(
      "Cannot connect “Shelf-label orders” (volume out) to “Operator time”. " +
        "A capacity card is not a step. Send volume to a process or the economics card. " +
        "Next: remove a wire that blocks this port, or start from a different card than “Shelf-label orders”.",
    );
  });

  it("explains an unknown card without inventing names", () => {
    expect(describeRejection(planConnect(unwired, "nope", null, "print", null, "flows_to"))).toBe(
      "Cannot make that connection. That connection refers to a card that is no longer here. Next: pick a card or wire that is still on the board.",
    );
  });

  it("describes a plan that succeeded by its own summary", () => {
    const plan = planConnect(unwired, "demand", null, "print", null, "flows_to");
    expect(describeRejection(plan)).toBe("Connected Shelf-label orders (volume out) to Print labels.");
  });

  it("limits the legal list it carries and keeps the sentence to three names", () => {
    const nodes = [
      card("src", { family: "demand" }),
      ...["a", "b", "c", "d", "e"].map((id) => card(id, { family: "process", title: id.toUpperCase() })),
      card("pool", { family: "constraint", title: "Pool" }),
    ];
    const result = planConnect({ nodes, edges: [] }, "src", "volume_out", "pool", "volume_in", "flows_to");
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.legal.map((target) => target.nodeId)).toEqual(["a", "b", "c", "d", "e"]);
    expect(describeRejection(result)).toContain("to “A”, “B” or “C”, or 2 more instead.");
  });

  it("allows two post-split arm steps to reunite into a trailing process step on a routed board", () => {
    const nodes = [
      card("split", { family: "decision", title: "Split" }),
      card("std", { family: "process", title: "Standard" }),
      card("exc", { family: "process", title: "Exception" }),
      card("tail", { family: "process", title: "Dispatch" }),
    ];
    const edges: BoardEdge[] = [
      { id: "w1", source: "split", target: "std", sourceHandle: "standard_out", targetHandle: "volume_in", relation: "flows_to" },
      { id: "w2", source: "split", target: "exc", sourceHandle: "exception_out", targetHandle: "volume_in", relation: "flows_to" },
      { id: "w3", source: "std", target: "tail", sourceHandle: "volume_out", targetHandle: "volume_in", relation: "flows_to" },
    ];
    const merge = planConnect({ nodes, edges }, "exc", "volume_out", "tail", "volume_in", "flows_to");
    expect(merge.ok).toBe(true);
  });
});
