import { describe, expect, it } from "vitest";
import { routedTraceToll, simulateRouted, type RoutedSpec } from "../../src/engine/routed.mjs";

const one: RoutedSpec = {
  currency: "CAD", requestedUnits: 1, cases: { standard: 1, exception: 0 },
  fixedWeeklyCents: 100, variableCentsPerUnit: 7, unitPriceCents: 0,
  pools: [
    { id: "a", availableSeconds: 2, rateCentsPerHour: 900 },
    { id: "b", availableSeconds: 2, rateCentsPerHour: 900 },
  ],
  intake: { poolId: "a", seconds: 1 },
  arms: { standard: [{ id: "s", poolId: "b", seconds: 1 }], exception: [] },
};

describe("one-order toll, never a replacement ledger", () => {
  it("rounds just once across pools, excludes fixed overhead and leaves replay bytes alone", () => {
    const result = simulateRouted(one);
    const before = JSON.stringify(result);
    // Two quarters of a cent together round to one. Seven cents on release, not 100 fixed.
    expect(routedTraceToll(one, result.trace[0])).toEqual({ seconds: 2, labourCents: "1", marginalCents: "8" });
    expect(result.ledger.labourCents).toBe("1");
    expect(result.ledger.contributionCents).toBe("-108");
    expect(JSON.stringify(result)).toBe(before);
  });

  it("does not turn unknown rates or a missing variable charge into free work", () => {
    const noRate = { ...one, pools: [one.pools[0], { id: "b", availableSeconds: 2 }] };
    const noVariable = { ...one, variableCentsPerUnit: null };
    expect(routedTraceToll(noRate, simulateRouted(noRate).trace[0])).toEqual({
      seconds: 2, labourCents: null, marginalCents: null,
    });
    expect(routedTraceToll(noVariable, simulateRouted(noVariable).trace[0])).toEqual({
      seconds: 2, labourCents: "1", marginalCents: null,
    });
    expect(routedTraceToll(one, { charged: { unknown: 2 }, disposition: null })).toBeNull();
  });

  it("never adds a release fee when intake was the only charge", () => {
    const tight = { ...one, pools: [one.pools[0], { id: "b", availableSeconds: 0 }] };
    const row = simulateRouted(tight).trace[0];
    expect(row.disposition).toBe("deferred");
    expect(routedTraceToll(tight, row)).toEqual({ seconds: 1, labourCents: "0", marginalCents: "0" });
  });

  it("keeps a numerator one tick below the half-cent threshold exact above 2^53", () => {
    // 999,996,200,002,801,799 = 277,776,722,223,000 * 3600 + 1799.
    expect(routedTraceToll({ pools: [{ id: "p", availableSeconds: 1e9, rateCentsPerHour: 999998999 }] },
      { charged: { p: 999997201 }, disposition: null })?.labourCents).toBe("277776722223000");
  });
});
