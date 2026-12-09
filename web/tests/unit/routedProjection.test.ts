import { describe, expect, it } from "vitest";
import { simulateRouted } from "../../src/engine/routed.mjs";
import { projectRouted } from "../../src/domain/routedProjection";
import type { BoardEdge, BoardNode } from "../../src/domain/types";

/**
 * Handbook M3.3: the schema-2 board compiles to the routed plan, and the plan
 * evaluates to the hand oracle: ten cases, 1 clerk minute each, 8 standard and 2
 * exceptions without an authority, held before exception review → eight release,
 * two hold, reviewer 8 minutes.
 */
function node(id: string, data: BoardNode["data"], x = 0): BoardNode {
  return { id, type: "card", position: { x, y: 0 }, data: { ...data, title: data.title ?? id } } as BoardNode;
}

function edge(id: string, source: string, target: string, sourceHandle = "volume_out"): BoardEdge {
  return { id, source, target, sourceHandle, targetHandle: "volume_in", relation: "flows_to" } as BoardEdge;
}

function graph(overrides: { batchSize?: number; holdGate?: string; standardCases?: number } = {}) {
  const nodes: BoardNode[] = [
    node("demand", { family: "demand", requestedUnits: 10, unitPriceCents: null } as never, 0),
    node("intake", { family: "process", activeSeconds: 60, resourceId: "clerk" } as never, 100),
    node(
      "split",
      {
        family: "decision",
        attribute: "receipt_match",
        standardWhen: "verified",
        missing: "hold",
        holdGate: overrides.holdGate ?? "authorized_release",
        holdPlacement: "before_exception",
        standardCases: overrides.standardCases ?? 8,
        exceptionCases: 2,
      } as never,
      200,
    ),
    node(
      "std",
      {
        family: "process",
        activeSeconds: 60,
        resourceId: "reviewer",
        batchSize: overrides.batchSize ?? 1,
        gates: [{ id: "authorized_release", state: "unknown" }],
      } as never,
      300,
    ),
    node(
      "exc",
      {
        family: "process",
        activeSeconds: 360,
        resourceId: "reviewer",
        gates: [{ id: "authorized_release", state: "unknown" }],
      } as never,
      400,
    ),
    node("clerk", { family: "constraint", resourceId: "clerk", availableSeconds: 1200 } as never, 500),
    node("reviewer", { family: "constraint", resourceId: "reviewer", availableSeconds: 1140 } as never, 600),
    node("score", { family: "economics", currency: "CAD", fixedWeeklyCents: 0 } as never, 700),
  ];
  const edges: BoardEdge[] = [
    edge("e1", "demand", "intake"),
    edge("e2", "intake", "split"),
    edge("e3", "split", "std", "standard_out"),
    edge("e4", "split", "exc", "exception_out"),
    edge("e5", "std", "score"),
    edge("e6", "exc", "score"),
    { id: "r1", source: "clerk", target: "intake", sourceHandle: "resource_out", targetHandle: "resource_in", relation: "uses_resource" } as BoardEdge,
    { id: "r2", source: "reviewer", target: "std", sourceHandle: "resource_out", targetHandle: "resource_in", relation: "uses_resource" } as BoardEdge,
    { id: "r3", source: "reviewer", target: "exc", sourceHandle: "resource_out", targetHandle: "resource_in", relation: "uses_resource" } as BoardEdge,
  ];
  return { nodes, edges };
}

describe("the routed projection", () => {
  it("compiles the hand fixture and evaluates it to the oracle", () => {
    const { nodes, edges } = graph();
    const { spec, diagnostics } = projectRouted(nodes, edges);
    expect(diagnostics.filter((item) => item.severity === "error")).toEqual([]);
    expect(spec).not.toBeNull();
    const result = simulateRouted(spec!);
    expect(result.ledger.arrived).toBe(10);
    expect(result.ledger.completed).toBe(8);
    expect(result.ledger.held).toBe(2);
    expect(result.ledger.heldByReason.authorized_release).toBe(2);
    const reviewer = result.ledger.pools.find((pool) => pool.id === "reviewer")!;
    const clerk = result.ledger.pools.find((pool) => pool.id === "clerk")!;
    expect(reviewer.usedSeconds).toBe(8 * 60);
    expect(clerk.usedSeconds).toBe(10 * 60);
    // The requested overlay still names the full demand.
    expect(reviewer.demandSeconds).toBe(8 * 60 + 2 * 360);
    expect(result.ledger.revenueCents).toBeNull();
  });

  it("names a count that does not match the demand", () => {
    const { nodes, edges } = graph({ standardCases: 9 });
    const { spec, diagnostics } = projectRouted(nodes, edges);
    expect(spec).toBeNull();
    expect(diagnostics.some((item) => item.code === "count_mismatch")).toBe(true);
  });

  it("names a hold that names a gate no card records", () => {
    const { nodes, edges } = graph({ holdGate: "no_such_gate" });
    const { spec, diagnostics } = projectRouted(nodes, edges);
    expect(spec).toBeNull();
    expect(diagnostics.some((item) => item.code === "hold_gate_unknown")).toBe(true);
  });

  it("refuses a batch step rather than approximating it", () => {
    const { nodes, edges } = graph({ batchSize: 4 });
    const { spec, diagnostics } = projectRouted(nodes, edges);
    expect(spec).toBeNull();
    expect(diagnostics.some((item) => item.code === "unsupported_batch")).toBe(true);
  });

  it("requires a decision card for a routed week", () => {
    const { nodes } = graph();
    const without = nodes.filter((item) => item.data.family !== "decision");
    const { spec, diagnostics } = projectRouted(without, []);
    expect(spec).toBeNull();
    expect(diagnostics[0].code).toBe("missing_decision");
  });
});
