import { describe, expect, it } from "vitest";
import { seedEdges, seedNodes } from "../../src/domain/seed";
import { projectGraph } from "../../src/domain/project";
import { resolveVariableCost } from "../../src/domain/variableCost";
import { fromGraphPayload, toGraphPayload } from "../../src/domain/snapshot";
import { buildDocument, factsFrom } from "../../src/domain/documents";
import { firstBreakEven } from "../../src/engine/simulate.mjs";
import type { BoardNode } from "../../src/domain/types";

/**
 * Handbook M1.1: omitted legacy cost, explicit zero, a known amount and an
 * explicitly unknown amount are four different states. The six-order reference
 * case makes the arithmetic hand-checkable: 7200 cents of contribution at six
 * units, so a 25-cent per-unit charge is 7200 - 6 x 25 = 7050.
 */
function withScore(patch: Record<string, unknown>, remove: string[] = []): BoardNode[] {
  return seedNodes.map((node) => {
    if (node.id !== "score") return node;
    const data = { ...node.data, ...patch } as Record<string, unknown>;
    for (const key of remove) delete data[key];
    return { ...node, data: data as BoardNode["data"] };
  });
}

function project(patch: Record<string, unknown>, remove: string[] = [], units = 6) {
  return projectGraph(withScore(patch, remove), seedEdges, units);
}

describe("the per-unit cost resolver", () => {
  it("reads an explicit exclusion as no charge", () => {
    expect(resolveVariableCost({ variableBasis: "excluded", variableCentsPerUnit: null })).toEqual({
      basis: "excluded",
      cents: null,
      engineValue: undefined,
      diagnostic: null,
    });
  });

  it("keeps zero as a known amount", () => {
    const reading = resolveVariableCost({ variableBasis: "known", variableCentsPerUnit: 0 });
    expect(reading.basis).toBe("known");
    expect(reading.engineValue).toBe(0);
  });

  it("turns a known basis without an amount into unknown", () => {
    const reading = resolveVariableCost({ variableBasis: "known", variableCentsPerUnit: null });
    expect(reading.basis).toBe("unknown");
    expect(reading.engineValue).toBeNull();
    expect(reading.diagnostic).toMatch(/no amount/);
  });

  it("refuses an amount that contradicts its basis", () => {
    const reading = resolveVariableCost({ variableBasis: "excluded", variableCentsPerUnit: 25 });
    expect(reading.basis).toBe("unknown");
    expect(reading.engineValue).toBeNull();
    expect(reading.diagnostic).toMatch(/ignored/);
  });

  it("reads a legacy null as never stated, not as excluded or unknown", () => {
    const reading = resolveVariableCost({ variableCentsPerUnit: null });
    expect(reading.basis).toBe("legacy_unspecified");
    expect(reading.engineValue).toBeNull();
    expect(reading.diagnostic).toMatch(/never stated/);
  });

  it("reads a legacy number as the one unambiguous legacy case", () => {
    expect(resolveVariableCost({ variableCentsPerUnit: 25 }).basis).toBe("known");
  });
});

describe("the projection and the six-order fixture", () => {
  it("keeps the 7200-cent baseline when the cost is excluded", () => {
    expect(project({}).result?.feasible?.profitCents).toBe("7200");
  });

  it("charges a known 25 cents on every served unit", () => {
    const projection = project({ variableBasis: "known", variableCentsPerUnit: 25 });
    expect(projection.result?.feasible?.profitCents).toBe("7050");
    expect(projection.result?.feasible?.units).toBe(6);
  });

  it("keeps an explicit zero at 7200 and still serves six", () => {
    const projection = project({ variableBasis: "known", variableCentsPerUnit: 0 });
    expect(projection.result?.feasible?.profitCents).toBe("7200");
    expect(projection.result?.feasible?.units).toBe(6);
  });

  it("withholds contribution and break-even when the cost is unknown", () => {
    const projection = project({ variableBasis: "unknown", variableCentsPerUnit: null });
    expect(projection.result?.feasible?.profitCents).toBeNull();
    expect(projection.result?.feasible?.units).toBe(6);
    expect(projection.scenario).not.toBeNull();
    expect(firstBreakEven(projection.scenario!, 6).state).toBe("unknown");
    expect(projection.diagnostics.some((item) => item.code === "variable_cost_legacy")).toBe(false);
  });

  it("withholds a legacy null and names the legacy basis", () => {
    const projection = project({}, ["variableBasis"]);
    expect(projection.result?.feasible?.profitCents).toBeNull();
    const note = projection.diagnostics.find((item) => item.code === "variable_cost_legacy");
    expect(note?.message).toMatch(/never stated/);
  });

  it("keeps a legacy numeric amount as a known charge", () => {
    const projection = project({ variableCentsPerUnit: 25 }, ["variableBasis"]);
    expect(projection.result?.feasible?.profitCents).toBe("7050");
  });
});

describe("the intent survives serialization and reaches the export", () => {
  it("round-trips the basis through the graph payload", () => {
    const payload = toGraphPayload(
      withScore({ variableBasis: "known", variableCentsPerUnit: 25 }),
      seedEdges,
    );
    const restored = fromGraphPayload(payload);
    const score = restored.nodes.find((node) => node.id === "score");
    expect(score?.data.variableBasis).toBe("known");
    expect(score?.data.variableCentsPerUnit).toBe(25);
  });

  it("names an unknown per-unit cost in the document's open conditions", () => {
    const nodes = withScore({ variableBasis: "unknown", variableCentsPerUnit: null });
    const projection = projectGraph(nodes, seedEdges, 6);
    const facts = factsFrom({
      title: "Six orders",
      route: "individual",
      requestedUnits: 6,
      nodes,
      projection,
      feeCents: null,
    });
    expect(facts.variableCost?.basis).toBe("unknown");
    const document = buildDocument("pilot", facts);
    expect(document.sections.some((section) => /per-unit cost is unknown/.test(section.body))).toBe(
      true,
    );
  });
});
