import { describe, expect, it } from "vitest";
import ap from "../../../fixtures/studio/ap.axiom.json";
import { projectGraph } from "../../src/domain/project";
import { projectRouted } from "../../src/domain/routedProjection";
import { simulateRouted } from "../../src/engine/routed.mjs";
import { fromGraphPayload, type GraphPayload } from "../../src/domain/snapshot";
import { traceOrder, tourStops } from "../../src/domain/traceTour";
import { poolLoads, routeVolumes } from "../../src/domain/telemetry";
import { seedEdges, seedNodes } from "../../src/domain/seed";
import type { BoardEdge, BoardNode, CardData } from "../../src/domain/types";

const board = fromGraphPayload(ap.graph as GraphPayload);

function fixture(changes: Record<string, Partial<CardData>> = {}, cards = board.nodes, edges = board.edges) {
  const nodes = cards.map((node) => ({ ...node, data: { ...node.data, ...changes[node.id] } }));
  const routed = projectRouted(nodes, edges);
  if (!routed.spec) throw new Error(JSON.stringify(routed.diagnostics));
  const routedRun = { result: simulateRouted(routed.spec) };
  const projection = projectGraph(nodes, edges, 10);
  return { nodes, edges, derived: { routed, routedRun, projection } };
}

function serial(changes: Record<string, Partial<CardData>> = {}) {
  const nodes = seedNodes.map((node) => ({ ...node, data: { ...node.data, ...changes[node.id] } }));
  return { nodes, edges: seedEdges, derived: {
    routed: null, routedRun: null, projection: projectGraph(nodes, seedEdges, 6),
  } };
}

function gated(placement: "before_exception" | "after_exception", state: "unknown" | "fail" = "unknown") {
  return fixture({
    "ap-split": { holdGate: "approval", holdPlacement: placement },
    "ap-exception": { gates: [{ id: "approval", state }] },
    "ap-reviewer": { availableSeconds: 1200 },
  });
}

describe("wire evidence", () => {
  it("shows arrivals, not demand through the deferred case or handles guessed from titles", () => {
    const { derived, nodes, edges } = fixture();
    expect(Object.fromEntries(routeVolumes(derived, nodes, edges))).toEqual({
      "ap-demand-intake": 10, "ap-intake-split": 10,
      "ap-split-standard": 8, "ap-split-exception": 2,
      "ap-standard-outcome": 8, "ap-exception-outcome": 1,
    });
    const loads = poolLoads(derived);
    expect(loads.get("clerk")).toMatchObject({ load: "50%", fillPercent: 50, state: "Clear" });
    expect(loads.get("reviewer")).toMatchObject({ load: "105.26%", fillPercent: 100, state: "Blocked" });
  });

  it("omits downstream unknowns without losing known arrivals or reporting unknown capacity as zero", () => {
    const { derived, nodes, edges } = fixture({ "ap-reviewer": { availableSeconds: null } });
    expect(Object.fromEntries(routeVolumes(derived, nodes, edges))).toEqual({
      "ap-demand-intake": 10, "ap-intake-split": 10, "ap-split-standard": 8, "ap-split-exception": 2,
    });
    expect(poolLoads(derived).get("reviewer")).toMatchObject({ state: "Unknown", fillPercent: null });
  });

  it("distinguishes a gate before exception work from one after it", () => {
    const before = gated("before_exception");
    const after = gated("after_exception");
    const a = routeVolumes(before.derived, before.nodes, before.edges);
    const b = routeVolumes(after.derived, after.nodes, after.edges);
    expect(a.get("ap-split-exception")).toBe(0);
    expect(b.get("ap-split-exception")).toBe(2);
    expect(b.get("ap-exception-outcome")).toBe(0);
  });

  it("uses only provable serial completions and leaves annotations out", () => {
    const { derived, nodes, edges } = serial({ "operator-pool": { availableSeconds: 1000 } });
    expect([...routeVolumes(derived, nodes, edges).values()]).toEqual([1, 1]);
    expect(poolLoads(derived).get("operator")).toMatchObject({ load: "432%", fillPercent: 100 });
  });
});

describe("one-order trace", () => {
  it("chooses AP 10 by default and stops on the exact uncharged exception step", () => {
    const result = traceOrder(fixture())!;
    expect(result.ordinal).toBe(10);
    expect(result.frames.map((f) => f.nodeId)).toEqual(["ap-demand", "ap-intake", "ap-split", "ap-exception"]);
    expect(result.frames.map((f) => f.edgeId)).toEqual([null, "ap-demand-intake", "ap-intake-split", "ap-split-exception"]);
    expect(result.frames.at(-1)).toMatchObject({
      disposition: "deferred", poolNodeId: "ap-reviewer", time: "60 s", cost: "CAD 0.37",
    });
  });

  it("explains the exact live reviewer shortfall at the refused step, not end-of-week spare time", () => {
    expect(traceOrder(fixture())?.frames.at(-1)?.capacity).toEqual({ required: 360, remaining: 300 });
    const exceptionFirst = fixture({ "ap-split": { order: "exception_first" } });
    const blocked = traceOrder(exceptionFirst)?.frames.at(-1);
    expect(blocked?.nodeId).toBe("ap-standard");
    expect(blocked?.capacity).toEqual({ required: 60, remaining: 0 });
    // A later, cheaper order can still spend time left at an earlier failed attempt.
    const early = fixture({ "ap-split": { order: "exception_first" }, "ap-reviewer": { availableSeconds: 180 } });
    expect(traceOrder(early, 1)?.frames.at(-1)?.capacity).toEqual({ required: 360, remaining: 180 });
    expect(early.derived.routedRun.result.ledger.pools.find(p => p.id === "reviewer")?.usedSeconds).toBe(180);
  });

  it("never turns a gate, an uncertain charge or inconsistent ledger into a capacity explanation", () => {
    for (const data of [gated("before_exception"), gated("after_exception", "fail"),
      fixture({ "ap-reviewer": { availableSeconds: null } })]) {
      expect(traceOrder(data)?.frames.at(-1)?.capacity).toBeUndefined();
    }
    const data = fixture();
    data.derived.routedRun.result.trace[0].charged.reviewer = 55;
    expect(traceOrder(data)?.frames.at(-1)?.capacity).toBeUndefined();
  });

  it("never sums rounded steps or prorates weekly overhead", () => {
    const data = fixture({ "ap-outcome": { fixedWeeklyCents: 500000 } });
    expect(traceOrder(data, 1)?.frames.at(-1)).toMatchObject({
      disposition: "completed", nodeId: "ap-outcome", time: "120 s", cost: "CAD 1",
    });
    expect(traceOrder(data, 9)?.frames.at(-1)).toMatchObject({
      disposition: "completed", edgeId: "ap-exception-outcome", time: "420 s", cost: "CAD 4.17",
    });
    expect(traceOrder(data, 0)).toBeNull();
    expect(traceOrder(data, 11)).toBeNull();
  });

  it("stops at pre-review holds, post-review refusals and release gates without faking a successful pass", () => {
    expect(traceOrder(gated("before_exception"), 9)?.frames.at(-1)).toMatchObject({
      nodeId: "ap-split", disposition: "held", time: "60 s",
    });
    expect(traceOrder(gated("after_exception", "fail"), 9)?.frames.at(-1)).toMatchObject({
      nodeId: "ap-exception", disposition: "rejected", time: "420 s",
    });
    const pending = fixture({ "ap-outcome": { gates: [{ id: "release", state: "unknown" }] } });
    expect(traceOrder(pending, 1)?.frames.at(-1)).toMatchObject({ nodeId: "ap-outcome", disposition: "held" });
  });

  it("uses the declared observed order and missing-data policy without printing identifiers or source text", () => {
    const observed = fixture({
      "ap-demand": { requestedUnits: 3 },
      "ap-split": { observedCases: [
        { id: "client-x", route: "exception", source: "secret-row" },
        { id: "client-y", route: "unknown" }, { id: "client-z", route: "standard" },
      ], missing: "hold", order: "observed" },
    });
    const first = traceOrder(observed, 1)!;
    expect(first.frames[3].nodeId).toBe("ap-exception");
    expect(JSON.stringify(first)).not.toMatch(/client-x|secret-row/);
    expect(traceOrder(observed, 2)?.frames.at(-1)).toMatchObject({ nodeId: "ap-split", disposition: "held" });
  });

  it("uses the original shared-tail edges, never synthetic per-arm engine IDs", () => {
    const shared: BoardNode = {
      id: "send", type: "card", position: { x: 1100, y: 0 },
      data: { title: "Send", family: "process", activeSeconds: 3, resourceId: "clerk", rateCentsPerHour: 2200 },
    };
    const edges: BoardEdge[] = board.edges.map((e) => e.target === "ap-outcome" ? { ...e, target: "send" } : e);
    edges.push({ id: "finish", source: "send", target: "ap-outcome", relation: "flows_to",
      sourceHandle: "volume_out", targetHandle: "volume_in" });
    const joined = fixture({}, [...board.nodes, shared], edges);
    expect(traceOrder(joined, 9)?.frames.slice(-2).map((f) => f.nodeId)).toEqual(["send", "ap-outcome"]);
    expect(routeVolumes(joined.derived, joined.nodes, edges).get("finish")).toBe(9);
  });

  it("shows only charges incurred before uncertainty; no synthetic downstream activity", () => {
    const uncertain = fixture({ "ap-reviewer": { availableSeconds: null } });
    expect(traceOrder(uncertain, 1)?.frames.at(-1)).toMatchObject({
      disposition: "capacity_unknown", nodeId: "ap-standard", time: "60 s", cost: "CAD 0.37",
    });
    const missing = fixture({ "ap-intake": { rateCentsPerHour: null } });
    expect(traceOrder(missing, 1)?.frames.at(-1)?.cost).toBe("Unknown");
    const noIntake = fixture({ "ap-clerk": { availableSeconds: 0 } });
    expect(traceOrder(noIntake, 1)?.frames.map((f) => f.nodeId)).toEqual(["ap-demand", "ap-intake"]);
  });

  it("declines broken mappings and contradictory charges rather than making up a path", () => {
    const data = fixture();
    expect(traceOrder({ ...data, edges: [] })).toBeNull();
    data.derived.routedRun.result.trace[9].charged.clerk = 120;
    expect(traceOrder(data, 10)).toBeNull();
  });

  it("quotes a modeled first serial unit including weighted rework, never an observed queue or weekly overhead", () => {
    const data = serial({ print: { reworkBps: 1000 }, score: { fixedWeeklyCents: 12345 } });
    const result = traceOrder(data)!;
    expect(result.frames.map((f) => f.nodeId)).toEqual(["demand", "print", "score"]);
    expect(result.frames[1].story).toMatch(/rework/i);
    expect(result.frames.at(-1)).toMatchObject({ time: "792 s", cost: "CAD 36.9" });
    expect(traceOrder(serial({ print: { rateCentsPerHour: null } }))?.frames.at(-1)?.cost).toBe("Unknown");
    expect(traceOrder(serial({ "operator-pool": { availableSeconds: 30 } }))?.frames.at(-1)).toMatchObject({
      nodeId: "print", disposition: "blocked",
    });
  });
});

describe("three-stop tour", () => {
  it("never calls a clear pool a jam, an unrecorded repeat a loop, or positive contribution a leak", () => {
    const tour = tourStops(serial({ print: { reworkBps: 0 } }))!;
    expect(tour.frames.map(f => f.title)).toEqual(["Capacity", "Check for repeats", "Modeled contribution"]);
    const split = tourStops(fixture())!;
    expect(split.frames.map(f => f.title)).toEqual(["Top jam", "Exception route", "Check price"]);
  });
  it("does not call exceptions rework or invent margin with no price", () => {
    const tour = tourStops(fixture())!;
    expect(tour.frames.map((f) => f.nodeId)).toEqual(["ap-reviewer", "ap-split", "ap-demand"]);
    expect(tour.frames[0].story).toContain("105.26%");
    expect(tour.frames[1].story).toMatch(/not .*rework|rework .*not/i);
    expect(tour.frames[2].story).toMatch(/price/i);
  });

  it("distinguishes a clear primary pool, actual modeled rework and positive modeled contribution", () => {
    const tour = tourStops(serial({ print: { reworkBps: 1000 } }))!;
    expect(tour.frames.map((f) => f.nodeId)).toEqual(["operator-pool", "print", "score"]);
    expect(tour.frames[0].story).toMatch(/clear/i);
    expect(tour.frames[1].story).toContain("10%");
    expect(tour.frames[2].story).toContain("CAD 66.6");
  });
});

describe("pool dependents are a tour overlay, not visited trace steps", () => {
  it("uses distinct linked process IDs on the two reviewer arms, not labels", () => {
    const input=fixture({"ap-intake":{title:"Reviewer time"}});
    const frame=tourStops(input)!.frames[0];
    expect(frame.nodeId).toBe("ap-reviewer");
    expect(frame.dependentNodeIds).toEqual(["ap-standard","ap-exception"]);
    expect(frame.story).toContain("Both routes draw on");
    expect(frame.story).toContain("105.26%");
    expect(traceOrder(input,1)!.frames.some(f=>f.nodeId==="ap-exception" || f.dependentNodeIds)).toBe(false);
    expect(traceOrder(input,10)?.frames.at(-1)?.capacity).toEqual({required:360,remaining:300});
    expect(tourStops(input)!.frames[1].story).toMatch(/not measured rework/i);
  });
  it("will not invent a shared pool on an absent or competing wire", () => {
    const input=fixture();
    const wire=input.edges.find(e=>e.id==="ap-reviewer-exception")!;
    for(const edges of [input.edges.filter(e=>e!==wire),[...input.edges,{...wire,id:"other",source:"ap-clerk"}]]){
      const frame=tourStops({...input,edges})!.frames[0];
      expect(frame.dependentNodeIds??[]).not.toContain("ap-exception");
      expect(frame.story).not.toContain("Both routes draw on");
    }
  });
  it("keeps the ordinary serial tour and does not pretend it has two arms", () => {
    const frame=tourStops(serial())!.frames[0];
    expect(frame.dependentNodeIds).toEqual(["print"]);
    expect(frame.story).not.toContain("Both routes draw on");
  });
});
