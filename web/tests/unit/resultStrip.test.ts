import { describe, expect, it } from "vitest";
import type { Metric } from "../../src/domain/packs/manifest";
import { PACKS } from "../../src/domain/packs";
import { instantiatePack } from "../../src/domain/packs/instantiate";
import { projectGraph } from "../../src/domain/project";
import type { RoutedSummary } from "../../src/domain/routedSummary";
import { seedEdges, seedNodes } from "../../src/domain/seed";
import { SEEDS } from "../../src/domain/seeds";
import { runStatusOf, stripModel } from "../../src/domain/resultStrip";
import type { BoardNode } from "../../src/domain/types";

const contribution: Metric = { kind: "contribution", currency: "CAD", period: "week" };
const throughput: Metric = { kind: "throughput", unit: "exception", period: "week" };
const occupied: Metric = { kind: "occupied_time", pool: "operator", unit: "second", commonOutput: 6 };

const shelf = projectGraph(seedNodes, seedEdges, 6);
const common = { saveState: "saved" as const, rev: 4 };

function patched(id: string, data: Record<string, unknown>): BoardNode[] {
  return seedNodes.map((node) => (node.id === id ? { ...node, data: { ...node.data, ...data } } : node));
}

function routed(overrides: Partial<RoutedSummary> = {}): RoutedSummary {
  return {
    standard: 8,
    exception: 4,
    requestedStatus: "pass",
    completed: 12,
    held: 0,
    rejected: 0,
    deferred: 0,
    capacityUnknown: 0,
    completedKnown: true,
    contributionText: "CAD 100",
    note: "",
    bottleneck: "reviewer",
    driver: "",
    pools: [
      { id: "clerk", usedMinutes: 10, availableMinutes: 60, demandMinutes: 10, state: "pass" },
      { id: "reviewer", usedMinutes: 42, availableMinutes: 48, demandMinutes: 42, state: "pass" },
    ],
    ...overrides,
  };
}

describe("headline follows the main metric", () => {
  it("contribution with fixed weekly costs reads as operating profit", () => {
    // Same shelf fixture as below: CAD 72 of contribution before fixed costs.
    const strip = stripModel({ mainMetric: contribution, projection: shelf, fixedCosts: true, ...common });
    expect(strip.headline).toBe("Modeled operating profit / week");
    expect(strip.valueText).toBe("CAD 72");
  });

  // Expected before running, from the seed: 6 orders at 4800c, 72 min of labour at 4500c/h
  // (5400c) plus 6 x 2700c of material (16200c) leaves 28800 - 21600 = 7200c = CAD 72.
  it("contribution: the modeled contribution, as money", () => {
    const strip = stripModel({ mainMetric: contribution, projection: shelf, ...common });
    expect(strip).toMatchObject({
      metric: "contribution",
      headline: "Modeled contribution / week",
      valueText: "CAD 72",
      unit: "CAD",
      valueWithUnit: "CAD 72",
      known: true,
      bound: "exact",
      cadence: "week",
      period: null,
      reason: null,
    });
  });

  it("a board with no pack keeps the contribution headline", () => {
    const strip = stripModel({ projection: shelf, ...common });
    expect(strip.metric).toBe("contribution");
    expect(strip.headline).toBe("Modeled contribution / week");
    expect(strip.valueText).toBe("CAD 72");
  });

  it("throughput: cases released, in the pack's unit", () => {
    const strip = stripModel({ mainMetric: throughput, projection: shelf, ...common });
    expect(strip).toMatchObject({
      metric: "throughput",
      headline: "Cases released / week",
      valueText: "6",
      unit: "exception",
      valueWithUnit: "6 exception",
    });
    expect(strip.headline).not.toContain("contribution");
  });

  it("occupied time: minutes in the named pool", () => {
    const strip = stripModel({ mainMetric: occupied, projection: shelf, ...common });
    expect(strip).toMatchObject({
      metric: "occupied_time",
      headline: "Operator minutes occupied / week",
      valueText: "72",
      unit: "minutes",
      valueWithUnit: "72 minutes",
    });
  });

  it("names a hyphenated pool readably", () => {
    const strip = stripModel({
      mainMetric: { kind: "occupied_time", pool: "ap-reviewer", unit: "second", commonOutput: 1 },
      projection: shelf,
      ...common,
    });
    expect(strip.headline).toBe("Ap reviewer minutes occupied / week");
  });

  it("carries the case's observation period when it names one", () => {
    expect(stripModel({ mainMetric: contribution, projection: shelf, period: "  week of 7 June ", ...common }).period).toBe("week of 7 June");
    expect(stripModel({ mainMetric: contribution, projection: shelf, period: "  ", ...common }).period).toBeNull();
  });
});

describe("unknown is never zero", () => {
  it("an unknown selling price reads unknown for money but not for throughput", () => {
    const projection = projectGraph(patched("demand", { unitPriceCents: null }), seedEdges, 6);
    const money = stripModel({ mainMetric: contribution, projection, ...common });
    expect(money).toMatchObject({ valueText: "unknown", known: false, bound: "unknown", unit: "CAD" });
    expect(money.valueWithUnit).toBe("unknown");
    expect(money.reason).toBe("A price, a capacity or a cost is unknown.");
    expect(stripModel({ mainMetric: throughput, projection, ...common }).valueText).toBe("6");
  });

  it("an unknown capacity makes released work unknown, not 0", () => {
    const projection = projectGraph(patched("operator-pool", { availableSeconds: null }), seedEdges, 6);
    const strip = stripModel({ mainMetric: throughput, projection, ...common });
    expect(strip).toMatchObject({ valueText: "unknown", known: false, valueWithUnit: "unknown" });
    expect(strip.valueText).not.toBe("0");
    expect(stripModel({ mainMetric: contribution, projection, ...common }).valueText).toBe("unknown");
  });

  it("a route with no result carries the first error as its reason", () => {
    const projection = projectGraph(seedNodes.filter((node) => node.id !== "demand"), seedEdges, 6);
    expect(projection.result).toBeNull();
    for (const mainMetric of [contribution, throughput, occupied]) {
      const strip = stripModel({ mainMetric, projection, ...common });
      expect(strip.valueText).toBe("unknown");
      expect(strip.reason).toBe("Add one demand card so the route has a volume.");
    }
    expect(stripModel({ mainMetric: occupied, projection: null, ...common }).valueText).toBe("unknown");
  });

  it("an occupied-time pool that is not on the board is unknown", () => {
    const strip = stripModel({
      mainMetric: { kind: "occupied_time", pool: "nowhere", unit: "second", commonOutput: 1 },
      projection: shelf,
      ...common,
    });
    expect(strip.valueText).toBe("unknown");
  });

  it("the accounting case still reads unknown for contribution", () => {
    const { nodes, edges } = SEEDS.accounting;
    const demand = nodes.find((node) => node.data.family === "demand");
    const units = typeof demand?.data.requestedUnits === "number" ? demand.data.requestedUnits : 0;
    const strip = stripModel({ mainMetric: contribution, projection: projectGraph(nodes, edges, units), ...common });
    expect(strip.valueText).toBe("unknown");
  });
});

describe("routed week", () => {
  it("labels a hand-built split as throughput, not the serial money default", () => {
    const strip = stripModel({ mainMetric: null, projection: null, routed: routed(), ...common });
    expect(strip).toMatchObject({ metric: "throughput", headline: "Cases released / week", valueText: "12" });
  });

  it("contribution: the routed text, or unknown", () => {
    expect(stripModel({ mainMetric: contribution, projection: null, routed: routed(), ...common }).valueText).toBe("CAD 100");
    const unknown = stripModel({
      mainMetric: contribution,
      projection: null,
      routed: routed({ contributionText: "unknown" }),
      ...common,
    });
    expect(unknown).toMatchObject({ valueText: "unknown", known: false, unit: "CAD" });
  });

  it("throughput: completed cases, a lower bound when capacity is unresolved", () => {
    expect(stripModel({ mainMetric: throughput, projection: null, routed: routed(), ...common })).toMatchObject({
      valueText: "12",
      bound: "exact",
      headline: "Cases released / week",
    });
    const bounded = stripModel({
      mainMetric: throughput,
      projection: null,
      routed: routed({ completed: 3, completedKnown: false, capacityUnknown: 2 }),
      ...common,
    });
    expect(bounded).toMatchObject({ valueText: "at least 3", bound: "lower_bound", known: true });
    const empty = stripModel({
      mainMetric: throughput,
      projection: null,
      routed: routed({ completed: 0, completedKnown: false, capacityUnknown: 5 }),
      ...common,
    });
    expect(empty).toMatchObject({ valueText: "unknown", bound: "unknown", known: false });
  });

  it("occupied time: the named pool's used minutes, unknown when that pool is unknown", () => {
    const reviewer: Metric = { kind: "occupied_time", pool: "reviewer", unit: "second", commonOutput: 12 };
    const strip = stripModel({ mainMetric: reviewer, projection: null, routed: routed(), ...common });
    expect(strip).toMatchObject({ valueText: "42", headline: "Reviewer minutes occupied / week", unit: "minutes" });
    const unknown = stripModel({
      mainMetric: reviewer,
      projection: null,
      routed: routed({
        pools: [{ id: "reviewer", usedMinutes: 0, availableMinutes: null, demandMinutes: 30, state: "unknown" }],
      }),
      ...common,
    });
    expect(unknown.valueText).toBe("unknown");
  });
});

describe("run status", () => {
  it("is saved with its revision only when the save completed", () => {
    expect(runStatusOf("saved", 4)).toEqual({ kind: "saved", rev: 4, text: "Saved, revision 4" });
    expect(stripModel({ mainMetric: contribution, projection: shelf, saveState: "saved", rev: 9 }).runStatus.rev).toBe(9);
  });

  it("is a draft while there is nothing saved or unsaved edits exist", () => {
    for (const saveState of ["idle", "saving", "unsaved"] as const) {
      expect(runStatusOf(saveState, 4)).toMatchObject({ kind: "draft", rev: null });
    }
    expect(runStatusOf("unsaved", 4).text).toBe("Draft, unsaved changes");
    expect(runStatusOf("idle", 0).text).toBe("Draft, not saved yet");
  });

  it("is stale after a conflict or a failed save", () => {
    expect(runStatusOf("conflict", 4)).toEqual({ kind: "stale", rev: null, text: "Stale, another copy was saved first" });
    expect(runStatusOf("error", 4)).toEqual({ kind: "stale", rev: null, text: "Stale, the last save did not complete" });
  });
});

describe("every catalog pack", () => {
  it("leads with its own metric and says contribution only for a contribution pack", () => {
    const kinds = new Set<string>();
    for (const pack of PACKS) {
      kinds.add(pack.mainMetric.kind);
      const strip = stripModel({ mainMetric: pack.mainMetric, projection: null, ...common });
      expect(strip.metric).toBe(pack.mainMetric.kind);
      expect(strip.headline.includes("Modeled contribution")).toBe(pack.mainMetric.kind === "contribution");
    }
    expect([...kinds].sort()).toEqual(expect.arrayContaining(["contribution", "throughput"]));
  });

  it("never renders a computed 0 for a value its own projection could not compute", () => {
    for (const pack of PACKS) {
      const { nodes, edges } = instantiatePack(pack);
      const demand = nodes.find((node) => node.data.family === "demand");
      const units = typeof demand?.data.requestedUnits === "number" ? demand.data.requestedUnits : 0;
      const projection = projectGraph(nodes, edges, units);
      const strip = stripModel({ mainMetric: pack.mainMetric, projection, ...common });
      if (!projection.result) expect(strip.valueText).toBe("unknown");
      expect(strip.valueText).not.toBe("");
    }
  });

  it("the AP exception pack does not say Modeled contribution; the retail pack does", () => {
    const ap = PACKS.find((pack) => pack.id === "ap-exception")!;
    const retail = PACKS.find((pack) => pack.id === "retail-order")!;
    expect(stripModel({ mainMetric: ap.mainMetric, projection: null, ...common }).headline).not.toContain("Modeled contribution");
    expect(stripModel({ mainMetric: retail.mainMetric, projection: null, ...common }).headline).toBe("Modeled contribution / week");
  });
});
