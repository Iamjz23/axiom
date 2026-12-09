import { describe, expect, it } from "vitest";
import { simulateRouted } from "../../src/engine/routed.mjs";
import { summariseRouted } from "../../src/domain/routedSummary";
import { factsFrom } from "../../src/domain/documents";
import { seedNodes } from "../../src/domain/seed";

/** The memo for a routed week states released/held, not a serial served count. */

function routedSummary() {
  const spec = {
    currency: "CAD" as const,
    requestedUnits: 10,
    unitPriceCents: null,
    fixedWeeklyCents: 0,
    variableCentsPerUnit: 0,
    pools: [
      { id: "clerk", availableSeconds: 1200, rateCentsPerHour: 0 },
      { id: "reviewer", availableSeconds: 3600, rateCentsPerHour: 0 },
    ],
    intake: { poolId: "clerk", seconds: 60 },
    arms: {
      standard: [{ id: "std", poolId: "reviewer", seconds: 60 }],
      exception: [{ id: "exc", poolId: "reviewer", seconds: 360 }],
    },
    cases: { standard: 8, exception: 2 },
    order: "standard_first" as const,
    gates: [{ id: "authorized_release", state: "unknown" as const }],
    hold: { gateId: "authorized_release", placement: "before_exception" as const },
  };
  return summariseRouted(simulateRouted(spec), spec);
}

function facts(routed = routedSummary()) {
  return factsFrom({
    title: "Routed week",
    route: "individual",
    requestedUnits: 10,
    nodes: seedNodes,
    projection: { scenario: null, result: null, diagnostics: [], processIds: [] },
    feeCents: null,
    routed,
  });
}

describe("the routed memo", () => {
  it("states released and held from the same routed result", () => {
    const built = facts();
    expect(built.served).toBe(8);
    expect(built.servedVerb).toBe("released");
    expect(built.status).toBe("Fits");
    expect(built.routedNote).toContain("8 released");
    expect(built.routedNote).toContain("held");
    expect(built.contribution).toBe("unknown");
    // The memo names the engine that produced the result, not the serial one.
    expect(built.engineVersion).toBe("routed-week/1");
  });
});
