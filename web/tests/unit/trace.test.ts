import { describe, expect, it } from "vitest";
import ap from "../../../fixtures/studio/ap.axiom.json";
import { seedEdges, seedNodes } from "../../src/domain/seed";
import { fromGraphPayload, type GraphPayload } from "../../src/domain/snapshot";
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
    // Ownership and an unnamed passing gate do not confer release authority.
    expect(trace.releaseOwner).toBeNull();
    expect(trace.releaseCondition).toBeNull();
    expect(trace.releaseGate).toMatchObject({ id: "proof_approved", reviewer: null, state: "pass" });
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
    // An explicit gate reviewer is recorded, but failure is not permission.
    expect(trace.releaseOwner).toBe("AP lead");
    expect(trace.releaseGate).toMatchObject({ id: "authorized_release", state: "fail" });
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

describe("read route and responsibilities on a typed split", () => {
  const { nodes, edges } = fromGraphPayload(ap.graph as GraphPayload);
  for (const arm of ["standard", "exception"] as const) it("follows " + arm + " for the actual selected card", () => {
    const id = "ap-" + arm;
    for (const wires of [edges, [...edges].reverse()]) {
      const selected = traceOf(nodes, wires, id);
      expect(selected).toMatchObject({ ordered: true, route: arm });
      expect(selected.steps.map(s => [s.id, s.focus])).toEqual([["ap-intake", false], [id, true]]);
      expect(selected.outcome?.id).toBe("ap-outcome");
    }
  });
  it("does not guess an arm or release authority when only the common prefix is known", () => {
    for (const id of ["ap-intake", null]) {
      const shared = traceOf(nodes, [...edges].reverse(), id);
      expect(shared).toMatchObject({ ordered: false, routeIssue: "choose-route",
        outcome: null, releaseOwner: null, releaseCondition: null });
      expect(shared.steps.map(s => [s.id, s.focus])).toEqual([["ap-intake", id !== null]]);
    }
  });
  it("keeps the real shared tail ID in either lane without assuming the route on the tail", () => {
    const shared = step("shared");
    const wires = edges.map(e => e.target === "ap-outcome" && e.relation === "flows_to"
      ? { ...e, target: shared.id } : e).concat(flow(shared.id, "ap-outcome"));
    const cards = [...nodes, shared];
    expect(traceOf(cards, wires, "shared")).toMatchObject({ routeIssue: "choose-route", releaseOwner: null });
    expect(traceOf(cards, wires, "ap-standard").steps.map(s => s.id)).toEqual(["ap-intake", "ap-standard", shared.id]);
  });
  it("reads the known topology even when a missing time prevents simulation", () => {
    const cards = nodes.map(n => n.id === "ap-standard" ? { ...n, data: { ...n.data, activeSeconds: null } } : n);
    const selected = traceOf(cards, edges, "ap-standard");
    expect(selected).toMatchObject({ route: "standard", ordered: true });
    expect(selected.steps[1].unknowns).toContain("active time");
  });
  it("withholds route and release on colliding ports or a cycle", () => {
    const wire = edges.find(e => e.id === "ap-split-standard")!;
    const broken = [
      [...edges, { ...wire, id: "duplicate", target: "ap-exception" }],
      edges.map(e => e.id === "ap-standard-outcome" ? { ...e, target: "ap-intake" } : e),
    ];
    for (const wires of broken) {
      const result = traceOf(nodes, wires, "ap-standard");
      expect(result).toMatchObject({ ordered: false, routeIssue: "unverified-route",
        steps: [], outcome: null, releaseOwner: null, releaseCondition: null });
    }
  });
});

describe("static decision ownership and modeled release are separate", () => {
  const { nodes, edges } = fromGraphPayload(ap.graph as GraphPayload);
  const cards = (id: string, data: Partial<BoardNode["data"]>, source = nodes) =>
    source.map(n => n.id === id ? { ...n, data: { ...n.data, ...data } } : n);
  const read = (source = nodes, focus = "ap-standard") => traceOf(source, edges, focus);
  const rule = { id: "release", state: "pass", reviewer: "Controller", condition: "Match verified" } as const;

  it("does not promote the exact AP decision owner or a step owner + output to release authority", () => {
    expect(read()).toMatchObject({ decisionOwner: "AP lead", releaseGate: null, releaseOwner: null, releaseCondition: null });
    expect(read(cards("ap-standard", { owner: "Clerk", artifactOut: "Invoice" }))).toMatchObject({
      releaseOwner: null, releaseCondition: null,
    });
  });
  it("reads a genuine outcome release rule and preserves the actual state", () => {
    for (const state of ["pass", "fail", "unknown"] as const) {
      const gate = { ...rule, state };
      expect(read(cards("ap-outcome", { gates: [gate] }))).toMatchObject({
        releaseOwner: "Controller", releaseCondition: "Match verified", releaseGate: gate, decisionOwner: "AP lead",
      });
    }
    expect(read(cards("ap-outcome", { gates: [{ id: "release", state: "unknown" }] }))).toMatchObject({
      releaseGate: { id: "release", state: "unknown" }, releaseOwner: null, releaseCondition: null,
    });
  });
  it("does not choose a reviewer by card order or apply an exception-only gate to the standard lane", () => {
    const conflict = cards("ap-standard", { gates: [{ ...rule, reviewer: "Clerk" }] },
      cards("ap-outcome", { gates: [rule] }));
    for (const source of [conflict, [...conflict].reverse()])
      expect(read(source)).toMatchObject({ releaseGate: null, releaseOwner: null, releaseCondition: null });
    const exception = cards("ap-exception", { gates: [rule] }, cards("ap-split", { holdGate: rule.id }));
    expect(read(exception).releaseOwner).toBeNull();
    expect(read(exception, "ap-exception").releaseOwner).toBe("Controller");
  });
  it("does not mark common intake held by an exception-only gate on the standard or undecided route", () => {
    const gate = { ...rule, state: "fail" } as const;
    const classified = cards("ap-intake", { gates: [gate] },
      cards("ap-split", { holdGate: gate.id }));
    for (const focus of ["ap-standard", "ap-intake"]) {
      const route = read(classified, focus);
      expect(route.steps[0]).toMatchObject({ id: "ap-intake", gates: [], blockedBy: null });
      expect(route.releaseGate).toBeNull();
    }
    const exception = read(classified, "ap-exception");
    expect(exception.steps[0]).toMatchObject({
      id: "ap-intake", gates: [gate], blockedBy: gate,
    });
    expect(exception.releaseGate).toEqual(gate);
  });
  it("withholds pool assignment for colliding or mismatched resource wires independent of order", () => {
    const wire = edges.find(e => e.id === "ap-reviewer-standard")!;
    for (const wires of [
      [...edges, { ...wire, id: "conflict", source: "ap-clerk" }],
      edges.map(e => e === wire ? { ...e, source: "ap-clerk" } : e),
    ]) for (const order of [wires, [...wires].reverse()]) {
      const t = traceOf(nodes, order, "ap-standard");
      expect(t.ordered).toBe(true);
      expect(t.steps[1].pool).toBeNull();
      expect(t.steps[1].unknowns).toContain("resource assignment unclear");
    }
  });
});
