import { describe, expect, it } from "vitest";
import { relationForHandles, validateConnection } from "../../src/domain/connections";
import { seedEdges, seedNodes } from "../../src/domain/seed";
import type { BoardEdge } from "../../src/domain/types";

function check(sourceId: string, targetId: string, relation: BoardEdge["relation"]) {
  return validateConnection(seedNodes, seedEdges, { sourceId, targetId, relation });
}

describe("typed connection rules", () => {
  it("accepts a labelled context wire and refuses an unannotatable pair", () => {
    const ok = validateConnection(seedNodes, seedEdges, {
      sourceId: "demand",
      targetId: "print",
      relation: "context",
      contextLabel: "money",
    });
    expect(ok.ok).toBe(true);
    if (ok.ok) expect(ok.sourceHandle).toBe("context_out");
    expect(relationForHandles("context_out", "context_in")).toBe("context");
    const bad = validateConnection(seedNodes, seedEdges, {
      sourceId: "proof-evidence",
      targetId: "print",
      relation: "context",
    });
    expect(bad.ok).toBe(false);
  });

  it("joins the four known port pairs to their relations", () => {
    expect(relationForHandles("volume_out", "volume_in")).toBe("flows_to");
    expect(relationForHandles("resource_out", "resource_in")).toBe("uses_resource");
    expect(relationForHandles("evidence_out", "evidence_in")).toBe("attaches_evidence");
    expect(relationForHandles("action_out", "action_in")).toBe("targets");
    expect(relationForHandles("volume_out", "resource_in")).toBeNull();
    expect(relationForHandles(null, undefined)).toBeNull();
  });

  it("accepts a flow to an unclaimed target and returns its ports", () => {
    const nodes = [
      ...seedNodes,
      {
        id: "step",
        type: "card" as const,
        position: { x: 0, y: 0 },
        data: {
          family: "process" as const,
          title: "Intake",
          resourceId: "operator",
          batchSize: 1,
          activeSeconds: 60,
          setupSeconds: 0,
        },
      },
      {
        id: "second-score",
        type: "card" as const,
        position: { x: 0, y: 0 },
        data: { family: "economics" as const, title: "Second score", fixedWeeklyCents: 0 },
      },
    ];
    const result = validateConnection(nodes, seedEdges, {
      sourceId: "step",
      targetId: "second-score",
      relation: "flows_to",
    });
    expect(result).toEqual({ ok: true, sourceHandle: "volume_out", targetHandle: "volume_in" });
  });

  it("refuses volume from evidence, from a pool, and from the economics card", () => {
    expect(check("proof-evidence", "print", "flows_to")).toMatchObject({ ok: false });
    expect(check("operator-pool", "print", "flows_to")).toMatchObject({ ok: false });
    expect(check("score", "print", "flows_to")).toMatchObject({ ok: false });
  });

  it("refuses a second outgoing flow and names the existing destination", () => {
    const result = check("demand", "score", "flows_to");
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.message).toContain("already sends its volume");
  });

  it("refuses a second incoming flow to one step", () => {
    const result = check("demand", "print", "flows_to");
    expect(result.ok).toBe(false);
  });

  it("keeps capacity and claims on their own relations", () => {
    expect(check("operator-pool", "print", "uses_resource")).toMatchObject({ ok: false });
    expect(check("demand", "print", "attaches_evidence")).toMatchObject({ ok: false });
    expect(check("challenge", "score", "targets")).toMatchObject({ ok: true });
  });

  it("refuses self-wiring and a duplicate wire", () => {
    expect(check("print", "print", "flows_to")).toMatchObject({ ok: false });
    expect(check("operator-pool", "print", "uses_resource")).toMatchObject({ ok: false });
  });
});

describe("split ports (schema 2)", () => {
  function fixture() {
    const nodes = [
      { id: "demand", type: "card", position: { x: 0, y: 0 }, data: { family: "demand", title: "Load" } },
      {
        id: "split",
        type: "card",
        position: { x: 0, y: 0 },
        data: {
          family: "decision",
          title: "Route",
          standardCases: 6,
          exceptionCases: 0,
        },
      },
      { id: "std", type: "card", position: { x: 0, y: 0 }, data: { family: "process", title: "Std", resourceId: "p", activeSeconds: 60 } },
      { id: "exc", type: "card", position: { x: 0, y: 0 }, data: { family: "process", title: "Exc", resourceId: "p", activeSeconds: 360 } },
      { id: "score", type: "card", position: { x: 0, y: 0 }, data: { family: "economics", title: "Score" } },
    ] as never[];
    const edges = [
      { id: "e1", source: "demand", target: "split", sourceHandle: "volume_out", targetHandle: "volume_in", relation: "flows_to" },
    ] as never[];
    return { nodes, edges };
  }

  it("assigns the two arms in order and refuses a third", () => {
    const { nodes, edges } = fixture();
    const first = validateConnection(nodes, edges, {
      sourceId: "split",
      targetId: "std",
      relation: "flows_to",
    });
    expect(first).toEqual({ ok: true, sourceHandle: "standard_out", targetHandle: "volume_in" });
    const withStandard = [
      ...edges,
      { id: "e2", source: "split", target: "std", sourceHandle: "standard_out", targetHandle: "volume_in", relation: "flows_to" },
    ] as never[];
    const second = validateConnection(nodes, withStandard, {
      sourceId: "split",
      targetId: "exc",
      relation: "flows_to",
    });
    expect(second).toMatchObject({ ok: true, sourceHandle: "exception_out" });
    const both = [
      ...withStandard,
      { id: "e3", source: "split", target: "exc", sourceHandle: "exception_out", targetHandle: "volume_in", relation: "flows_to" },
    ] as never[];
    const third = validateConnection(nodes, both, {
      sourceId: "split",
      targetId: "score",
      relation: "flows_to",
    });
    expect(third.ok).toBe(false);
    expect(relationForHandles("standard_out", "volume_in")).toBe("flows_to");
    expect(relationForHandles("exception_out", "volume_in")).toBe("flows_to");
  });

  it("refuses an explicitly named arm that is already taken", () => {
    const { nodes, edges } = fixture();
    const withStandard = [
      ...edges,
      { id: "e2", source: "split", target: "std", sourceHandle: "standard_out", targetHandle: "volume_in", relation: "flows_to" },
    ] as never[];
    const taken = validateConnection(nodes, withStandard, {
      sourceId: "split",
      targetId: "exc",
      relation: "flows_to",
      sourceHandle: "standard_out",
    });
    expect(taken.ok).toBe(false);
    if (!taken.ok) expect(taken.message).toContain("standard arm");
  });

  it("refuses an ordinary step using a split port", () => {
    const { nodes, edges } = fixture();
    const result = validateConnection(nodes, edges, {
      sourceId: "std",
      targetId: "score",
      relation: "flows_to",
      sourceHandle: "standard_out",
    });
    expect(result.ok).toBe(false);
  });

  it("lets both routed arms meet at the outcome boundary", () => {
    const { nodes, edges } = fixture();
    const withStandard = [
      ...edges,
      { id: "e2", source: "std", target: "score", sourceHandle: "volume_out", targetHandle: "volume_in", relation: "flows_to" },
    ] as never[];
    const exception = validateConnection(nodes, withStandard, {
      sourceId: "exc",
      targetId: "score",
      relation: "flows_to",
    });
    expect(exception).toEqual({ ok: true, sourceHandle: "volume_out", targetHandle: "volume_in" });
  });

  it("keeps the one-incoming rule on a serial board's outcome", () => {
    const nodes = [
      ...seedNodes,
      {
        id: "extra-step",
        type: "card" as const,
        position: { x: 0, y: 0 },
        data: {
          family: "process" as const,
          title: "Extra step",
          resourceId: "operator",
          batchSize: 1,
          activeSeconds: 60,
          setupSeconds: 0,
        },
      },
    ];
    const result = validateConnection(nodes, seedEdges, {
      sourceId: "extra-step",
      targetId: "score",
      relation: "flows_to",
    });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.message).toContain("A step takes one incoming wire");
  });
});
