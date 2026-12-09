import { describe, expect, it } from "vitest";
import { simulateRouted } from "../../src/engine/routed.mjs";
import { compareRouted } from "../../src/domain/routedComparison";

/** The handbook fixture: ten cases, 3 old minutes each, 1 standard / 6 exception. */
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
    gates: [],
    hold: null,
    ...overrides,
  } as never;
}

describe("the routed comparison", () => {
  it("draws the old route from the recorded baseline and finds where it reverses", () => {
    const plan = spec();
    const comparison = compareRouted(plan, simulateRouted(plan), 180)!;
    expect(comparison.oldUnits).toBe(10);
    expect(comparison.oldMinutes).toBe(30);
    expect(comparison.newUnits).toBe(10);
    expect(comparison.newMinutes).toBe(20);
    expect(comparison.overloaded).toBeNull();
    expect(comparison.stopper).toBeNull();
    // 10 + 5e against 30: the routed week wins up to four exceptions.
    expect(comparison.reversal).toContain("above 4 exceptions of 10");
    expect(comparison.changes.some((change) => change.id === "reversal")).toBe(true);
  });

  it("names the overloaded reviewer and the case that defers", () => {
    const plan = spec({
      pools: [
        { id: "clerk", availableSeconds: 1200, rateCentsPerHour: 0 },
        { id: "reviewer", availableSeconds: 1140, rateCentsPerHour: 0 },
      ],
    });
    const comparison = compareRouted(plan, simulateRouted(plan), 180)!;
    expect(comparison.overloaded).toMatchObject({ pool: "reviewer", demandMinutes: 20, availableMinutes: 19 });
    expect(comparison.newUnits).toBe(9);
    expect(comparison.changes.some((change) => change.id === "overloaded")).toBe(true);
  });

  it("names the gate that stops release, with its count", () => {
    const plan = spec({
      gates: [{ id: "authorized_release", state: "unknown" }],
      hold: { gateId: "authorized_release", placement: "before_exception" },
    });
    const comparison = compareRouted(plan, simulateRouted(plan), 180)!;
    expect(comparison.stopper).toEqual({ gate: "authorized_release", count: 2 });
    const hold = comparison.changes.find((change) => change.id === "hold")!;
    expect(hold.text).toContain("authorized_release");
    expect(hold.target).toBe("map-new-split");
  });

  it("says what a losing split would need to win", () => {
    const plan = spec({
      arms: {
        standard: [{ id: "std", poolId: "reviewer", seconds: 60 }],
        exception: [{ id: "exc", poolId: "reviewer", seconds: 2160 }],
      },
      cases: { standard: 8, exception: 2 },
    });
    const comparison = compareRouted(plan, simulateRouted(plan), 180)!;
    expect(comparison.reversal).toContain("minutes more");
    expect(comparison.reversal).toContain("standard arm must fall below");
  });

  it("returns nothing without a baseline", () => {
    const plan = spec();
    expect(compareRouted(plan, simulateRouted(plan), null)).toBeNull();
  });
});
