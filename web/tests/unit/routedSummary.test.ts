import { describe, expect, it } from "vitest";
import { simulateRouted } from "../../src/engine/routed.mjs";
import { summariseRouted } from "../../src/domain/routedSummary";

/** Handbook M3.4: the strip states released, held, deferred and the binding pool. */
function spec(overrides: Record<string, unknown> = {}) {
  return {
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
    ...overrides,
  };
}

describe("the routed summary", () => {
  it("reports released and held with the gate that held them", () => {
    const plan = spec() as never;
    const summary = summariseRouted(simulateRouted(plan), plan);
    expect(summary.completed).toBe(8);
    expect(summary.held).toBe(2);
    expect(summary.deferred).toBe(0);
    expect(summary.requestedStatus).toBe("pass");
    expect(summary.note).toContain("8 released");
    expect(summary.note).toContain("authorized_release");
    expect(summary.contributionText).toBe("unknown");
    expect(summary.pools.find((pool) => pool.id === "reviewer")?.usedMinutes).toBe(8);
  });

  it("reports capacity deferral and the demanding pool without inventing a release", () => {
    const plan = spec({
      gates: [],
      hold: null,
      pools: [
        { id: "clerk", availableSeconds: 1200, rateCentsPerHour: 0 },
        { id: "reviewer", availableSeconds: 1140, rateCentsPerHour: 0 },
      ],
    }) as never;
    const summary = summariseRouted(simulateRouted(plan), plan);
    expect(summary.requestedStatus).toBe("blocked");
    expect(summary.completed).toBe(9);
    expect(summary.deferred).toBe(1);
    expect(summary.note).toContain("asks 20 of 19 minutes");
    expect(summary.note).toContain("deferred");
    expect(summary.bottleneck).toContain("reviewer");
  });

  it("keeps an unknown capacity unknown", () => {
    const plan = spec({
      gates: [],
      hold: null,
      pools: [
        { id: "clerk", availableSeconds: 1200, rateCentsPerHour: 0 },
        { id: "reviewer", availableSeconds: null, rateCentsPerHour: 0 },
      ],
    }) as never;
    const summary = summariseRouted(simulateRouted(plan), plan);
    expect(summary.requestedStatus).toBe("unknown");
    expect(summary.note).toContain("unknown");
    // Ten cases reach the pool with no recorded capacity: unresolved, not zero.
    expect(summary.capacityUnknown).toBe(10);
    expect(summary.deferred).toBe(0);
    expect(summary.completedKnown).toBe(false);
    expect(summary.note).toContain("at least 0 released");
    expect(summary.note).toContain("10 capacity unknown (10 at reviewer)");
  });

  it("states a refused gate as rejected, apart from the held cases", () => {
    const plan = spec({ gates: [{ id: "authorized_release", state: "fail" }] }) as never;
    const summary = summariseRouted(simulateRouted(plan), plan);
    expect(summary.rejected).toBe(2);
    expect(summary.held).toBe(0);
    expect(summary.note).toContain("2 rejected (authorized_release 2)");
  });
  it("names cases with no classification apart from standard and holds them", () => {
    // 6 standard + 2 exception + 2 unclassified, reviewer 19 minutes, the authority
    // unrecorded: the two exceptions hold at the gate, the two unclassified hold
    // after intake. Six release.
    const plan = spec({
      cases: { standard: 6, exception: 2, missing: 2 },
      missing: { disposition: "hold" },
      pools: [
        { id: "clerk", availableSeconds: 1200, rateCentsPerHour: 0 },
        { id: "reviewer", availableSeconds: 1140, rateCentsPerHour: 0 },
      ],
    }) as never;
    const summary = summariseRouted(simulateRouted(plan), plan);
    expect(summary.unclassified).toBe(2);
    expect(summary.completed).toBe(6);
    expect(summary.held).toBe(4);
    expect(summary.note).toContain("missing_classification 2");
    expect(summary.driver).toContain("6 standard + 2 exception + 2 unclassified");
  });
});
