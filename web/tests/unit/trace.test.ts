import { describe, expect, it } from "vitest";
import { seedEdges, seedNodes } from "../../src/domain/seed";
import { traceOf } from "../../src/domain/trace";
import type { BoardEdge, BoardNode } from "../../src/domain/types";

function step(id: string, overrides: Record<string, unknown> = {}): BoardNode {
  return {
    id,
    type: "card",
    position: { x: 0, y: 0 },
    data: {
      family: "process",
      title: id,
      actor: "Clerk",
      owner: "Clerk",
      artifactIn: "in",
      artifactOut: "out",
      activeSeconds: 60,
      ...overrides,
    },
  } as BoardNode;
}

function flow(source: string, target: string): BoardEdge {
  return {
    id: `flow-${source}-${target}`,
    source,
    target,
    sourceHandle: "volume_out",
    targetHandle: "volume_in",
    relation: "flows_to",
  };
}

describe("trace one case", () => {
  it("reads the shelf route in work order with its owner, artifacts and release", () => {
    const trace = traceOf(seedNodes, seedEdges, "print");
    expect(trace.ordered).toBe(true);
    expect(trace.request).toMatchObject({
      title: "Shelf-label orders",
      units: 6,
      unitLabel: "order",
      priceKnown: true,
    });
    expect(trace.steps.map((entry) => entry.id)).toEqual(["print"]);
    const print = trace.steps[0];
    expect(print).toMatchObject({
      index: 1,
      title: "Print labels",
      owner: "Shop operator",
      actor: "Shop operator",
      artifactIn: "Approved artwork",
      artifactOut: "Printed labels",
      pool: "spare minutes this week",
      focus: true,
    });
    // The gate passes, but nobody is named to say yes: that is the finding.
    expect(print.gates).toEqual([
      { id: "proof_approved", state: "pass", reviewer: null, condition: null },
    ]);
    expect(print.unknowns).toContain("no named releaser for proof_approved");
    expect(print.evidence).toHaveLength(1);
    expect(print.evidence[0]).toMatchObject({ title: "Proof approval", review: "assumed" });
    expect(trace.outcome).toMatchObject({ title: "Shop contribution", currency: "CAD" });
    // The fallback release is the accountable owner of the last step.
    expect(trace.releaseOwner).toBe("Shop operator");
    expect(trace.releaseCondition).toContain("Printed labels");
  });

  it("does not give an unknown placeholder release rights", () => {
    const unmapped = seedNodes.map(node => ({ ...node, data: {
      ...node.data, decisionOwner: " Unknown ", owner: "unknown", actor: "unknown",
      gates: [{ id: "proof", state: "pass" as const, reviewer: "UNKNOWN" }],
    }}));
    const trace = traceOf(unmapped, seedEdges);
    expect(trace.releaseOwner).toBeNull();
    expect(trace.releaseCondition).toBeNull();
    expect(trace.steps[0].unknowns).toEqual(expect.arrayContaining(["accountable owner", "no named releaser for proof"]));
  });

  it("names every gap instead of filling it", () => {
    const unknownTime = seedNodes.map((node) =>
      node.id === "demand"
        ? { ...node, data: { ...node.data, decisionOwner: "" } }
        : node.id === "print"
        ? {
            ...node,
            data: {
              ...node.data,
              activeSeconds: null,
              artifactIn: "",
              owner: "",
              gates: [{ id: "proof_approved", state: "unknown" as const }],
            },
          }
        : node,
    );
    const trace = traceOf(unknownTime, seedEdges);
    const print = trace.steps[0];
    expect(print.unknowns).toEqual(
      expect.arrayContaining([
        "artifact in",
        "accountable owner",
        "active time",
        "proof_approved approval",
      ]),
    );
    expect(print.blockedBy).toMatchObject({ id: "proof_approved", state: "unknown" });
    expect(trace.unverified).toEqual(
      expect.arrayContaining([
        "Print labels: active time",
        "Print labels: proof_approved approval",
        "Print labels: evidence: Proof approval is assumed",
      ]),
    );
    // The actor still does the work, but nobody is accountable: the release is
    // unnamed rather than credited to the person doing the job.
    expect(trace.steps[0].actor).toBe("Shop operator");
    expect(trace.releaseOwner).toBeNull();
  });

  it("orders a two-step route and marks a failing gate as the hold", () => {
    const nodes: BoardNode[] = [
      { ...seedNodes[0] },
      step("first"),
      step("second", { gates: [{ id: "authorized_release", state: "fail", reviewer: "AP lead" }] }),
      { ...seedNodes[3] },
    ];
    const edges: BoardEdge[] = [flow("demand", "first"), flow("first", "second"), flow("second", "score")];
    const trace = traceOf(nodes, edges);
    expect(trace.ordered).toBe(true);
    expect(trace.steps.map((entry) => entry.title)).toEqual(["first", "second"]);
    expect(trace.steps[1].blockedBy).toMatchObject({ id: "authorized_release", state: "fail" });
    // The named reviewer on the last gate is the accountable release.
    expect(trace.releaseOwner).toBe("AP lead");
  });

  it("refuses to pretend an unconnected step is on the route", () => {
    const nodes: BoardNode[] = [
      { ...seedNodes[0] },
      step("wired"),
      step("orphan"),
      { ...seedNodes[3] },
    ];
    const edges: BoardEdge[] = [flow("demand", "wired"), flow("wired", "score")];
    const trace = traceOf(nodes, edges);
    expect(trace.ordered).toBe(false);
    expect(trace.steps.map((entry) => entry.id)).toEqual(["wired"]);
  });

  it("traces an empty branch without inventing a case", () => {
    const trace = traceOf([], []);
    expect(trace.request).toBeNull();
    expect(trace.outcome).toBeNull();
    expect(trace.steps).toEqual([]);
    expect(trace.unverified).toEqual([]);
    expect(trace.ordered).toBe(true);
  });
  it("names the missing elapsed interval instead of implying the minutes are it", () => {
    // Handbook 6.1/6.2: an elapsed window and occupied work are different clocks.
    // A route with no recorded interval cannot answer "how long did it take", and
    // the trace says so rather than letting the occupied minutes stand in for it.
    const withoutElapsed = traceOf(seedNodes, seedEdges);
    expect(withoutElapsed.unverified).toContain("elapsed days from request to release");

    const withElapsed = traceOf(
      seedNodes.map((node) =>
        node.id === "demand" ? { ...node, data: { ...node.data, elapsedDays: 2 } } : node,
      ),
      seedEdges,
    );
    expect(withElapsed.unverified).not.toContain("elapsed days from request to release");
  });
});
