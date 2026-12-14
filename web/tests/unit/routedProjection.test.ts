import { describe, expect, it } from "vitest";
import { simulateRouted } from "../../src/engine/routed.mjs";
import { projectRouted } from "../../src/domain/routedProjection";
import { validateConnection } from "../../src/domain/connections";
import { compareRouted } from "../../src/domain/routedComparison";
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

type Overrides = {
  batchSize?: number;
  holdGate?: string;
  standardCases?: number;
  exceptionCases?: number;
  missingCases?: number;
  missing?: "hold" | "exception";
  price?: number | null;
  /** Labour rates, by process card; absent means the card records none. */
  rates?: { intake?: number; std?: number; exc?: number };
  order?: "standard_first" | "exception_first" | "interleaved";
  /** Extra release gates, recorded on the outcome card (and optionally a second card). */
  releaseGates?: Array<{ id: string; state: "pass" | "fail" | "unknown"; sourceId?: string; measured?: string }>;
  /** The same gate ids recorded again on the clerk's intake card, to test merging. */
  repeatedOnIntake?: Array<{ id: string; state: "pass" | "fail" | "unknown" }>;
};

function graph(overrides: Overrides = {}) {
  const rate = (key: "intake" | "std" | "exc") =>
    overrides.rates && overrides.rates[key] !== undefined
      ? { rateCentsPerHour: overrides.rates[key] }
      : {};
  const nodes: BoardNode[] = [
    node("demand", { family: "demand", requestedUnits: 10, unitPriceCents: overrides.price ?? null } as never, 0),
    node("intake", { family: "process", activeSeconds: 60, resourceId: "clerk", ...rate("intake"), ...(overrides.repeatedOnIntake ? { gates: overrides.repeatedOnIntake } : {}) } as never, 100),
    node(
      "split",
      {
        family: "decision",
        attribute: "receipt_match",
        standardWhen: "verified",
        missing: overrides.missing ?? "hold",
        holdGate: overrides.holdGate ?? "authorized_release",
        holdPlacement: "before_exception",
        standardCases: overrides.standardCases ?? 8,
        exceptionCases: overrides.exceptionCases ?? 2,
        ...(overrides.order ? { order: overrides.order } : {}),
        ...(overrides.missingCases === undefined ? {} : { missingCases: overrides.missingCases }),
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
        ...rate("std"),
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
        ...rate("exc"),
        gates: [{ id: "authorized_release", state: "unknown" }],
      } as never,
      400,
    ),
    node("clerk", { family: "constraint", resourceId: "clerk", availableSeconds: 1200 } as never, 500),
    node("reviewer", { family: "constraint", resourceId: "reviewer", availableSeconds: 1140 } as never, 600),
    node("score", { family: "economics", currency: "CAD", fixedWeeklyCents: 0, variableCentsPerUnit: 0, variableBasis: "known", ...(overrides.releaseGates ? { gates: overrides.releaseGates } : {}) } as never, 700),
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
  it.each([
    [5, 3, null, "fail"], [5, 3, "pass", "fail"], [5, 3, "unknown", "fail"],
    [null, 3, "pass", "unknown"], [2, null, null, "unknown"], [null, null, "pass", "unknown"],
    [null, 3, "fail", "fail"], [2, 3, "fail", "fail"], [2, 3, "unknown", "unknown"],
    [3, 3, null, "pass"], [0, 0, null, "pass"], [null, null, null, null],
  ] as const)("derives a global delivery window: promise %s, deadline %s, recorded %s => %s",
    (promisedDays, buyerMaxDays, state, expected) => {
      const { nodes, edges } = graph({ price: 100,
        releaseGates: state ? [{ id: "delivery_window", state, sourceId: "old-approval" }] : [] });
      for (const { id, data } of nodes) {
        if (id === "demand") Object.assign(data, { promisedDays, buyerMaxDays });
        if (id === "reviewer") data.availableSeconds = 1200;
        if (id === "std" || id === "exc") data.gates = [{ id: "authorized_release", state: "pass" }];
      }
      for (const cards of [nodes, [...nodes].reverse()]) {
        const compiled = projectRouted(cards, edges);
        const gate = compiled.spec!.gates?.find((g) => g.id === "delivery_window");
        expect(gate?.state ?? null).toBe(expected);
        if (state && expected !== state) expect(gate?.sourceId).toBeUndefined();
        const { requested, feasible, ledger } = simulateRouted(compiled.spec!);
        expect(requested.status).toBe("pass");
        expect(ledger.pools.find((p) => p.id === "reviewer")?.usedSeconds).toBe(1200);
        expect(feasible.status).toBe(expected === "fail" ? "blocked" : expected ?? "pass");
        const released = expected === "fail" || expected === "unknown" ? 0 : 10;
        expect(ledger).toMatchObject({ completed: released, billedUnits: released,
          revenueCents: String(released * 100), held: expected === "unknown" ? 10 : 0,
          rejected: expected === "fail" ? 10 : 0 });
      }
    });

  it("never narrows the global buyer deadline to an exception-only hold", () => {
    const { nodes, edges } = graph({ holdGate: "delivery_window",
      releaseGates: [{ id: "delivery_window", state: "fail" }] });
    const compiled = projectRouted(nodes, edges);
    expect(compiled.spec).toBeNull();
    expect(compiled.diagnostics.some((d) => d.code === "delivery_window_scope")).toBe(true);
  });

  it("requires an unbroken path from the sole demand through at most one intake", () => {
    const { nodes, edges } = graph();
    const rest = edges.filter((wire) => wire.id !== "e1");
    expect(projectRouted(nodes, rest).spec).toBeNull();
    const extra = node("pre", { family: "process", activeSeconds: 3600, resourceId: "clerk" } as never);
    const chained = projectRouted([...nodes, extra], [...rest, edge("pre1", "demand", "pre"), edge("pre2", "pre", "intake")]);
    expect(chained.spec).toBeNull();
    expect(chained.diagnostics[0].message).toContain("intake");
    expect(projectRouted([...nodes, extra], [...edges, edge("pre3", "pre", "score")]).spec).toBeNull();
    expect(projectRouted(nodes, [...edges, edge("bypass", "demand", "score")]).spec).toBeNull();
    const secondDemand = node("more", { family: "demand", requestedUnits: 10 } as never);
    expect(projectRouted([secondDemand, ...nodes], edges).spec).toBeNull();
  });

  it("never prices one outcome using a different boundary", () => {
    const { nodes, edges } = graph();
    const other = node("other", { family: "economics", currency: "USD" } as never);
    for (const cards of [[other, ...nodes], [...nodes, other]]) {
      expect(projectRouted(cards, edges).spec).toBeNull();
      const separate = edges.map((wire) => wire.id === "e6" ? { ...wire, target: "other" } : wire);
      expect(projectRouted(cards, separate).spec).toBeNull();
    }
  });

  it("rejects a second resource wire before editing and when loading a conflicting draft in either order", () => {
    const { nodes, edges } = graph();
    const extra = { ...edges.find((wire) => wire.id === "r2")!, id: "conflict", source: "clerk" };
    expect(validateConnection(nodes, edges, { sourceId: "clerk", targetId: "std", relation: "uses_resource" }).ok).toBe(false);
    for (const wires of [[extra, ...edges], [...edges, extra]]) {
      const compiled = projectRouted(nodes, wires);
      expect(compiled.spec).toBeNull();
      expect(compiled.diagnostics[0].code).toBe("multiple_resource_wires");
    }
  });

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

  it("leaves an unrecorded labour rate unknown, with a note that is true", () => {
    // No process card records a rate: neither pool's cost is known.
    const { nodes, edges } = graph({ price: 100 });
    const { spec, diagnostics } = projectRouted(nodes, edges);
    expect(spec!.pools.map((pool) => [pool.id, pool.rateCentsPerHour])).toEqual([
      ["clerk", null],
      ["reviewer", null],
    ]);
    expect(diagnostics.filter((item) => item.code === "rate_missing").map((item) => item.message)).toEqual([
      "A step on pool clerk records no labour rate; its cost is unknown, not zero.",
      "A step on pool reviewer records no labour rate; its cost is unknown, not zero.",
    ]);
    const result = simulateRouted(spec!);
    expect(result.ledger.revenueCents).toBe("800");
    expect(result.ledger.costKnown).toBe(false);
    expect(result.ledger.contributionCents).toBeNull();
  });

  it("keeps an explicit zero rate as a known zero and a disagreement as unknown", () => {
    const zero = projectRouted(...Object.values(graph({ price: 100, rates: { intake: 0, std: 0, exc: 0 } })) as [BoardNode[], BoardEdge[]]);
    expect(zero.spec!.pools.map((pool) => pool.rateCentsPerHour)).toEqual([0, 0]);
    expect(zero.diagnostics.filter((item) => item.code.startsWith("rate_"))).toEqual([]);
    const known = simulateRouted(zero.spec!);
    // 8 released at 100 cents, no labour cost, fixed 0 -> 800.
    expect(known.ledger.contributionCents).toBe("800");

    // Two steps on the reviewer pool record different rates: that pool is unknown.
    const clash = projectRouted(...Object.values(graph({ price: 100, rates: { intake: 0, std: 1800, exc: 3600 } })) as [BoardNode[], BoardEdge[]]);
    expect(clash.spec!.pools.map((pool) => pool.rateCentsPerHour)).toEqual([0, null]);
    expect(clash.diagnostics.some((item) => item.code === "rate_conflict")).toBe(true);
    expect(simulateRouted(clash.spec!).ledger.contributionCents).toBeNull();

    // One step records a rate and the other does not: not a rate of zero.
    const partial = projectRouted(...Object.values(graph({ price: 100, rates: { intake: 0, std: 1800 } })) as [BoardNode[], BoardEdge[]]);
    expect(partial.spec!.pools.map((pool) => pool.rateCentsPerHour)).toEqual([0, null]);
  });

  it("carries a declared missing count to the engine and holds those cases", () => {
    // 6 standard + 2 exception + 2 with no triage attribute, 19 reviewer minutes.
    const { nodes, edges } = graph({ standardCases: 6, missingCases: 2, missing: "hold", rates: { intake: 0, std: 0, exc: 0 } });
    const { spec, diagnostics } = projectRouted(nodes, edges);
    expect(diagnostics.filter((item) => item.severity === "error")).toEqual([]);
    expect(spec!.cases).toEqual({ standard: 6, exception: 2, missing: 2 });
    expect(spec!.requestedUnits).toBe(10);
    expect(spec!.missing).toMatchObject({ disposition: "hold" });
    const result = simulateRouted(spec!);
    expect(result.ledger.arrived).toBe(10);
    // The authority is unrecorded: both exceptions hold; both missing cases hold.
    expect(result.ledger.completed).toBe(6);
    expect(result.ledger.held).toBe(4);
    expect(result.ledger.heldByReason).toEqual({ authorized_release: 2, missing_classification: 2 });
    expect(result.ledger.pools.find((pool) => pool.id === "clerk")!.usedSeconds).toBe(600);
    expect(result.ledger.pools.find((pool) => pool.id === "reviewer")!.usedSeconds).toBe(360);

    // Sent to the exception arm instead, the two missing cases get their review too.
    const asException = projectRouted(...Object.values(graph({ standardCases: 6, missingCases: 2, missing: "exception" })) as [BoardNode[], BoardEdge[]]);
    expect(asException.spec!.missing).toMatchObject({ disposition: "exception" });
  });

  it("replays the declared arrival order, not a hardcoded one", () => {
    const defaultOrder = projectRouted(graph().nodes, graph().edges);
    expect(defaultOrder.spec?.order).toBe("standard_first");
    const exceptionFirst = projectRouted(
      graph({ order: "exception_first" }).nodes,
      graph({ order: "exception_first" }).edges,
    );
    expect(exceptionFirst.spec?.order).toBe("exception_first");
    expect(exceptionFirst.diagnostics.filter((entry) => entry.severity === "error")).toEqual([]);
    if (!exceptionFirst.spec) throw new Error("the declared order must still project a spec");
    const result = simulateRouted(exceptionFirst.spec);
    expect(result.trace.length).toBeGreaterThan(0);
  });

  it("names a missing count that no disposition covers or that does not add up", () => {
    const { nodes, edges } = graph({ standardCases: 6, missingCases: 2 });
    const noDisposition = nodes.map((item) =>
      item.id === "split" ? ({ ...item, data: { ...item.data, missing: undefined } } as BoardNode) : item,
    );
    const refused = projectRouted(noDisposition, edges);
    expect(refused.spec).toBeNull();
    expect(refused.diagnostics.some((item) => item.code === "missing_disposition")).toBe(true);
    const wrong = projectRouted(...Object.values(graph({ standardCases: 8, missingCases: 2 })) as [BoardNode[], BoardEdge[]]);
    expect(wrong.spec).toBeNull();
    expect(wrong.diagnostics.some((item) => item.code === "count_mismatch")).toBe(true);
  });

  it("gives the same plan and result for any card order, wire order and position", () => {
    const base = graph({ standardCases: 6, missingCases: 2, price: 250, rates: { intake: 1200, std: 1800, exc: 1800 } });
    const reference = projectRouted(base.nodes, base.edges);
    expect(reference.spec).not.toBeNull();
    const expected = JSON.stringify({ reference, result: simulateRouted(reference.spec!) });

    // A small deterministic generator, so a failure names its permutation.
    let seed = 20261209;
    const next = () => {
      seed = (seed * 1664525 + 1013904223) % 4294967296;
      return seed / 4294967296;
    };
    const shuffled = <T,>(items: T[]): T[] => {
      const copy = [...items];
      for (let index = copy.length - 1; index > 0; index -= 1) {
        const pick = Math.floor(next() * (index + 1));
        [copy[index], copy[pick]] = [copy[pick], copy[index]];
      }
      return copy;
    };
    for (let round = 0; round < 40; round += 1) {
      const nodes = shuffled(base.nodes).map(
        (item) => ({ ...item, position: { x: Math.round(next() * 2000), y: Math.round(next() * 2000) } }) as BoardNode,
      );
      const edges = shuffled(base.edges);
      const moved = projectRouted(nodes, edges);
      expect(JSON.stringify({ reference: moved, result: simulateRouted(moved.spec!) }), "round " + round).toBe(expected);
    }
  });
});

/**
 * G1: a gate card recorded on a routed board gates the release of every arm, as it
 * does on the serial projection. The split's own hold gate is the exception arm's
 * authority check and is not a release gate.
 */
describe("release gates on a routed board", () => {
  const project = (overrides: Overrides) => {
    const { nodes, edges } = graph({ rates: { intake: 0, std: 0, exc: 0 }, ...overrides });
    const compiled = projectRouted(nodes, edges);
    expect(compiled.diagnostics.filter((item) => item.severity === "error")).toEqual([]);
    return { compiled, result: simulateRouted(compiled.spec!) };
  };

  it("keeps the hold gate out of the release gates and releases as before when the gate passes", () => {
    const plain = project({});
    expect(plain.compiled.spec!.requiredGates).toEqual([]);
    const passing = project({ releaseGates: [{ id: "ap_signoff", state: "pass" }] });
    expect(passing.compiled.spec!.requiredGates).toEqual(["ap_signoff"]);
    expect(passing.result.ledger.completed).toBe(8);
    expect(passing.result.ledger.held).toBe(2);
    expect(passing.result.ledger.rejected).toBe(0);
    expect(passing.result.ledger.heldByReason).toEqual({ authorized_release: 2 });
    expect(passing.result.ledger.pools.find((pool) => pool.id === "reviewer")!.usedSeconds).toBe(8 * 60);
  });

  it("carries a gate's source into the spec, from sourceId or from a legacy measured text", () => {
    const structured = project({ releaseGates: [{ id: "ap_signoff", state: "pass", sourceId: "src_9" }] });
    expect(structured.compiled.spec!.gates!.find((gate) => gate.id === "ap_signoff")).toEqual({
      id: "ap_signoff",
      state: "pass",
      sourceId: "src_9",
    });
    const legacy = project({
      releaseGates: [{ id: "ap_signoff", state: "pass", measured: "source src_9 · Signed order" }],
    });
    expect(legacy.compiled.spec!.gates!.find((gate) => gate.id === "ap_signoff")!.sourceId).toBe("src_9");
    // No source recorded: the key is absent, so an unsourced board's spec is unchanged.
    const plain = project({ releaseGates: [{ id: "ap_signoff", state: "pass" }] });
    expect(plain.compiled.spec!.gates!.find((gate) => gate.id === "ap_signoff")).toEqual({
      id: "ap_signoff",
      state: "pass",
    });
    // A second card that records the same pass without a source leaves the gate unsourced.
    const mixed = project({
      releaseGates: [{ id: "ap_signoff", state: "pass", sourceId: "src_9" }],
      repeatedOnIntake: [{ id: "ap_signoff", state: "pass" }],
    });
    expect(mixed.compiled.spec!.gates!.find((gate) => gate.id === "ap_signoff")!.sourceId).toBeUndefined();
  });

  it("a failed release gate releases nothing and names the gate that refused", () => {
    const { result } = project({ releaseGates: [{ id: "ap_signoff", state: "fail" }] });
    // Hand count: the eight standard cases are reviewed (8 reviewer minutes) and then
    // refused by the failed gate; the two exceptions stop at the authority check first.
    expect(result.ledger.completed).toBe(0);
    expect(result.ledger.rejected).toBe(8);
    expect(result.ledger.rejectedByReason).toEqual({ ap_signoff: 8 });
    expect(result.ledger.held).toBe(2);
    expect(result.ledger.revenueCents).toBeNull();
    expect(result.ledger.pools.find((pool) => pool.id === "reviewer")!.usedSeconds).toBe(8 * 60);
  });

  it("an unknown release gate is a wait, distinct from both a pass and a refusal", () => {
    const { result } = project({ releaseGates: [{ id: "ap_signoff", state: "unknown" }] });
    expect(result.ledger.completed).toBe(0);
    expect(result.ledger.rejected).toBe(0);
    expect(result.ledger.held).toBe(10);
    expect(result.ledger.heldByReason).toEqual({ ap_signoff: 8, authorized_release: 2 });
    expect(result.trace.filter((entry) => entry.disposition === "held" && entry.heldAt === "ap_signoff")).toHaveLength(8);
  });

  it("a recorded refusal never softens into unknown, whichever card is read first", () => {
    for (const [first, second] of [["fail", "pass"], ["pass", "fail"], ["fail", "unknown"], ["unknown", "fail"]] as const) {
      const { compiled, result } = project({
        releaseGates: [{ id: "ap_signoff", state: first }],
        repeatedOnIntake: [{ id: "ap_signoff", state: second }],
      });
      expect(compiled.spec!.gates!.find((gate) => gate.id === "ap_signoff")!.state, first + "/" + second).toBe("fail");
      expect(compiled.diagnostics.some((item) => item.code === "gate_conflict")).toBe(true);
      expect(result.ledger.completed).toBe(0);
      expect(result.ledger.rejectedByReason).toEqual({ ap_signoff: 8 });
    }
    // pass and unknown merge to the stricter unknown, never to pass.
    const { compiled } = project({
      releaseGates: [{ id: "ap_signoff", state: "pass" }],
      repeatedOnIntake: [{ id: "ap_signoff", state: "unknown" }],
    });
    expect(compiled.spec!.gates!.find((gate) => gate.id === "ap_signoff")!.state).toBe("unknown");
  });

  it("the comparison names the gate that stops release, and a refusal outranks a wait", () => {
    const comparisonFor = (state: "pass" | "fail" | "unknown") => {
      const { compiled, result } = project({ releaseGates: [{ id: "ap_signoff", state }] });
      return { comparison: compareRouted(compiled.spec!, result, 180)!, result };
    };
    expect(comparisonFor("pass").comparison.stopper).toEqual({ gate: "authorized_release", count: 2, kind: "held" });
    const unknown = comparisonFor("unknown");
    expect(unknown.comparison.stopper).toEqual({ gate: "ap_signoff", count: 8, kind: "held" });
    expect(unknown.comparison.newUnits).toBe(0);
    expect(unknown.comparison.changes.find((change) => change.id === "hold")!.text).toContain("ap_signoff holds 8");
    const failed = comparisonFor("fail");
    expect(failed.comparison.stopper).toEqual({ gate: "ap_signoff", count: 8, kind: "rejected" });
    expect(failed.comparison.newUnits).toBe(0);
    expect(failed.comparison.changes.find((change) => change.id === "hold")!.text).toContain("ap_signoff refuses 8");
    // The old route is run under the same release gate: it cannot release what the gate stops.
    expect(failed.comparison.oldUnits).toBe(0);
    expect(unknown.comparison.oldUnits).toBe(0);
    expect(comparisonFor("pass").comparison.oldUnits).toBe(6);
  });

  it("compiles explicit observedCases without collapsing order to counts", () => {
    const base = graph();
    const observedCases = [
      { id: "C1", route: "exception" as const, source: "EXC-1" },
      { id: "C2", route: "standard" as const, source: "STD-1" },
      { id: "C3", route: "unknown" as const, source: "UNK-1" },
    ];
    const nodes = base.nodes.map((item) => {
      if (item.id === "demand") {
        return { ...item, data: { ...item.data, requestedUnits: 3 } } as never;
      }
      if (item.id === "split") {
        return { ...item, data: { ...item.data, order: "observed", observedCases } } as never;
      }
      return item;
    });
    const compiled = projectRouted(nodes, base.edges);
    expect(compiled.spec).not.toBeNull();
    expect(compiled.spec!.order).toBe("observed");
    expect(compiled.spec!.cases).toEqual(observedCases);
  });

  it("resolves a wired constraint pool when resourceId is omitted, flags mismatches, and supports a trailing shared step", () => {
    const nodes: BoardNode[] = [
      node("demand", { family: "demand", requestedUnits: 4, unitPriceCents: null } as never, 0),
      node("intake", { family: "process", activeSeconds: 60 } as never, 100),
      node(
        "split",
        {
          family: "decision",
          attribute: "match",
          standardWhen: "ok",
          missing: "hold",
          holdGate: "authorized_release",
          holdPlacement: "before_exception",
          standardCases: 3,
          exceptionCases: 1,
        } as never,
        200,
      ),
      node("std", { family: "process", activeSeconds: 60, resourceId: "reviewer" } as never, 300),
      node(
        "exc",
        {
          family: "process",
          activeSeconds: 120,
          resourceId: "reviewer",
          gates: [{ id: "authorized_release", state: "unknown" }],
        } as never,
        300,
      ),
      node("pack", { family: "process", activeSeconds: 30, resourceId: "clerk" } as never, 400),
      node("econ", { family: "economics", currency: "CAD" } as never, 500),
      node("clerk-pool", { family: "constraint", resourceId: "clerk", availableSeconds: 1200, unit: "second" } as never, 100),
      node("rev-pool", { family: "constraint", resourceId: "reviewer", availableSeconds: 3600, unit: "second" } as never, 300),
    ];
    const edges: BoardEdge[] = [
      edge("e1", "demand", "intake"),
      edge("e2", "intake", "split"),
      edge("e3", "split", "std", "standard_out"),
      edge("e4", "split", "exc", "exception_out"),
      edge("e5", "std", "pack"),
      edge("e6", "exc", "pack"),
      edge("e7", "pack", "econ"),
      { id: "r1", source: "clerk-pool", target: "intake", sourceHandle: "resource_out", targetHandle: "resource_in", relation: "uses_resource" } as BoardEdge,
      { id: "r2", source: "clerk-pool", target: "std", sourceHandle: "resource_out", targetHandle: "resource_in", relation: "uses_resource" } as BoardEdge,
    ];
    const compiled = projectRouted(nodes, edges);
    expect(compiled.spec).not.toBeNull();
    expect(compiled.diagnostics.some((item) => item.code === "resource_mismatch")).toBe(true);
    expect(compiled.spec!.intake!.poolId).toBe("clerk");
    expect(compiled.spec!.arms.standard.map((step) => step.id)).toEqual(["std", "pack__standard"]);
    expect(compiled.spec!.arms.exception.map((step) => step.id)).toEqual(["exc", "pack__exception"]);
  });
});
