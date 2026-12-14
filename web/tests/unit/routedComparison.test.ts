import { describe, expect, it } from "vitest";
import { simulateRouted } from "../../src/engine/routed.mjs";
import { compareRouted, routedMinutesAtSameCompletionsSentence } from "../../src/domain/routedComparison";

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

function compare(overrides: Record<string, unknown> = {}, baseline = 180) {
  const plan = spec(overrides);
  return compareRouted(plan, simulateRouted(plan), baseline)!;
}

const AT_19 = {
  pools: [
    { id: "clerk", availableSeconds: 1200, rateCentsPerHour: 0 },
    { id: "reviewer", availableSeconds: 1140, rateCentsPerHour: 0 },
  ],
};

describe("the routed comparison", () => {
  const twoArrivals = {
    requestedUnits: 2,
    pools: [AT_19.pools[0], { ...AT_19.pools[1], availableSeconds: 180 }],
  };

  it("does not call a different completed case a saving, or leak observed IDs in the warning", () => {
    const cases = [{ id: "private-E", route: "exception" }, { id: "private-S", route: "standard" }];
    const swapped = compare({ ...twoArrivals, cases, order: "observed" });
    expect([swapped.oldUnits, swapped.newUnits, swapped.oldMinutes, swapped.newMinutes]).toEqual([1, 1, 3, 1]);
    expect(swapped).toMatchObject({ basis: "unknown", releasedMinutes: null, throughputDelta: null });
    expect(swapped.sweep[0]).toMatchObject({ verdict: "unknown", releasedMinutes: null });
    expect(swapped.basisText).toMatch(/different cases/i);
    expect(swapped.reversal).not.toMatch(/private-|minutes less|ahead|no recorded capacity/i);
    expect(compare({ ...twoArrivals, cases: [...cases].reverse(), order: "observed" }))
      .toMatchObject({ basis: "minutes_at_same_completions", releasedMinutes: 2 });
  });

  it("rejects displaced modeled positions both at the current mix and inside a compressed sweep", () => {
    for (const exceptions of [0, 1, 2]) {
      const result = compare({ ...twoArrivals, cases: { standard: 2 - exceptions, exception: exceptions }, order: "exception_first" });
      expect(result.sweep[1]).toMatchObject({ verdict: "unknown", releasedMinutes: null });
      if (exceptions === 1) expect(result.basisText).toMatch(/modeled positions/i);
    }
  });

  it("does not call a held or rejected case a saving, even when the same prefix completes", () => {
    for (const state of ["unknown", "fail"]) {
      const result = compare({
        ...twoArrivals, cases: { standard: 1, exception: 1 },
        gates: [{ id: "release", state }], hold: { gateId: "release", placement: "before_exception" },
      });
      expect(result).toMatchObject({ basis: "unknown", releasedMinutes: null });
      expect(result.sweep[1]).toMatchObject({ verdict: "unknown", releasedMinutes: null });
      expect(result.reversal).toMatch(/eligibility/i);
    }
  });

  it("does not declare a gain when more finish by displacing a previously completed case", () => {
    const result = compare({ ...twoArrivals, requestedUnits: 3, cases: { standard: 2, exception: 1 }, order: "exception_first" });
    expect(result).toMatchObject({ oldUnits: 1, newUnits: 2, basis: "unknown", releasedMinutes: null });
    expect(result.sweep[1].verdict).toBe("unknown");
  });

  it("requires aligned observed IDs and recognizes only a qualifying strict superset", () => {
    const plan = {
      ...twoArrivals, order: "observed",
      cases: [{ id: "A", route: "standard" }, { id: "B", route: "standard" }],
      gates: [{ id: "release", state: "pass" }], requiredGates: ["release"],
    };
    const valid = compare(plan);
    expect(valid).toMatchObject({ basis: "throughput", throughputDelta: 1, releasedMinutes: null });
    expect(valid.sweep[0].verdict).toBe("ahead");
    const stale = simulateRouted(spec({ ...plan, cases: [...plan.cases].reverse() }));
    const refused = compareRouted(spec(plan), stale, 180)!;
    expect(refused).toMatchObject({ basis: "unknown", throughputDelta: null, releasedMinutes: null });
    expect(refused.sweep[0].verdict).toBe("unknown");
  });

  it("does not mix an observed row with a different, invented arrival order", () => {
    const observed = compare({
      requestedUnits: 3,
      order: "observed",
      cases: [
        { id: "E", route: "exception" },
        { id: "S1", route: "standard" },
        { id: "S2", route: "standard" },
      ],
    });
    expect(observed.coverage).toEqual({ from: 1, to: 1, omitted: 3 });
    expect(observed.sweep).toHaveLength(1);
    expect(observed.reversal).toMatch(/observed order/i);
  });

  it("does not round a one-second improvement into zero minutes more", () => {
    const result = compare({
      requestedUnits: 1,
      cases: { standard: 1, exception: 0 },
      arms: {
        standard: [{ id: "std", poolId: "reviewer", seconds: 179 }],
        exception: [{ id: "exc", poolId: "reviewer", seconds: 360 }],
      },
    });
    expect(result.sweep[0].verdict).toBe("ahead");
    expect(result.releasedMinutes).toBeGreaterThan(0);
    expect(result.reversal).toMatch(/minutes less/);
  });

  it("draws the old route from the recorded baseline and finds where it reverses", () => {
    const comparison = compare();
    expect(comparison.oldUnits).toBe(10);
    expect(comparison.oldMinutes).toBe(30);
    expect(comparison.newUnits).toBe(10);
    expect(comparison.newMinutes).toBe(20);
    expect(comparison.basis).toBe("minutes_at_same_completions");
    expect(comparison.releasedMinutes).toBe(10);
    expect(comparison.overloaded).toBeNull();
    expect(comparison.stopper).toBeNull();
    // Enumerated through the solver: 10 + 5e against 30. Ahead up to three
    // exceptions, a tie at four, first behind at five.
    expect(comparison.reversal).toContain("ahead at 0–3, ties at 4, behind at 5–10");
    expect(comparison.reversal).toContain("first behind at 5 exceptions");
    expect(comparison.changes.some((change) => change.id === "reversal")).toBe(true);
  });

  it("reproduces every handbook mix-table row: minutes released against the old route", () => {
    // Hand values from the handbook: 30 - (10 + 5e) at ten completions.
    const table: Array<[number, number]> = [[0, 20], [2, 10], [3, 5], [4, 0], [5, -5], [10, -30]];
    for (const [exceptions, released] of table) {
      const comparison = compare({ cases: { standard: 10 - exceptions, exception: exceptions } });
      expect(comparison.newUnits, "e=" + exceptions).toBe(10);
      expect(comparison.oldUnits).toBe(10);
      expect(comparison.oldMinutes).toBe(30);
      expect(comparison.newMinutes).toBe(10 + 5 * exceptions);
      expect(comparison.releasedMinutes, "e=" + exceptions).toBe(released);
    }
    // The sweep carries the whole row set: 30 - (10 + 5e) for e = 0..10.
    const sweep = compare().sweep;
    expect(sweep.map((row) => row.releasedMinutes)).toEqual([20, 15, 10, 5, 0, -5, -10, -15, -20, -25, -30]);
    expect(sweep.map((row) => row.verdict)).toEqual([
      "ahead", "ahead", "ahead", "ahead", "tie", "behind", "behind", "behind", "behind", "behind", "behind",
    ]);
  });

  it("states the handbook's minutes-at-same-completions sentence", () => {
    const comparison = compare();
    // The handbook sentence: five minutes saved at three exceptions, a tie at
    // four, five minutes more at five. It is read from the enumerated rows, not
    // from a closed-form threshold.
    expect(routedMinutesAtSameCompletionsSentence(comparison.sweep, comparison.pool)).toBe(
      "This redesign saves five reviewer minutes at three exceptions, ties at four, and costs five at five.",
    );
  });

  it("runs the old route through the same solver: reviewer capacity 19 completes six in 18 minutes", () => {
    const comparison = compare(AT_19);
    // Old route: three minutes a case, capacity 19 -> six cases, 18 minutes.
    expect(comparison.oldUnits).toBe(6);
    expect(comparison.oldMinutes).toBe(18);
    // Candidate: eight standard plus one exception, 14 minutes; one exception defers.
    expect(comparison.newUnits).toBe(9);
    expect(comparison.newMinutes).toBe(14);
    // The completions differ, so minutes are not claimed as saved.
    expect(comparison.basis).toBe("throughput");
    expect(comparison.releasedMinutes).toBeNull();
    expect(comparison.throughputDelta).toBe(3);
    expect(comparison.basisText).toContain("not compared");
    expect(comparison.overloaded).toMatchObject({ pool: "reviewer", demandMinutes: 20, availableMinutes: 19 });
    expect(comparison.changes.some((change) => change.id === "overloaded")).toBe(true);
    // Enumerated at capacity 19: 10, 10, 9, 9, 8, 7 completions beat six; at six
    // exceptions both complete six and the routed week uses 16 minutes against 18;
    // from seven exceptions it completes five or fewer.
    expect(comparison.reversal).toContain("ahead at 0–6, behind at 7–10");
    expect(comparison.reversal).toContain("first behind at 7 exceptions");
    expect(comparison.sweep.map((row) => row.newCompleted)).toEqual([10, 10, 9, 9, 8, 7, 6, 5, 4, 4, 3]);
    expect(comparison.sweep[6]).toMatchObject({ newSeconds: 960, oldSeconds: 1080, releasedMinutes: 2 });
  });

  it("names the gate that stops release, with its count", () => {
    const comparison = compare({
      gates: [{ id: "authorized_release", state: "unknown" }],
      hold: { gateId: "authorized_release", placement: "before_exception" },
    });
    expect(comparison.stopper).toEqual({ gate: "authorized_release", count: 2, kind: "held" });
    const hold = comparison.changes.find((change) => change.id === "hold")!;
    expect(hold.text).toContain("authorized_release");
    expect(hold.text).toContain("holds 2 case(s) before exception review");
    expect(hold.target).toBe("map-new-split");
  });

  it("separates a refusal from a hold, and says where the check sits", () => {
    const refused = compare({
      gates: [{ id: "authorized_release", state: "fail" }],
      hold: { gateId: "authorized_release", placement: "after_exception" },
    });
    expect(refused.stopper).toEqual({ gate: "authorized_release", count: 2, kind: "rejected" });
    const text = refused.changes.find((change) => change.id === "hold")!.text;
    expect(text).toContain("refuses 2 case(s) after exception review");
  });

  it("reports raw counts but no winner when unrecorded authority holds exceptions at capacity 19", () => {
    const comparison = compare({
      ...AT_19,
      gates: [{ id: "authorized_release", state: "unknown" }],
      hold: { gateId: "authorized_release", placement: "before_exception" },
    });
    // Eight standard release in eight minutes; the old route completes six in 18.
    expect(comparison.newUnits).toBe(8);
    expect(comparison.newMinutes).toBe(8);
    expect(comparison.oldUnits).toBe(6);
    expect(comparison.basis).toBe("unknown");
    expect(comparison.throughputDelta).toBe(2);
    expect(comparison.reversal).toContain("Release eligibility");
    expect(comparison.reversal).toContain("completion count only: first behind at 5 exceptions; not a verdict");
    expect(comparison.sweep.slice(1).every((row) => row.verdict === "unknown" && row.releasedMinutes === null)).toBe(true);
    expect(comparison.changes.map((change) => change.id)).toEqual(["overloaded", "hold", "reversal"]);
  });

  it("holds a case with no triage attribute and says it is held after intake", () => {
    const comparison = compare({
      cases: { standard: 6, exception: 2, missing: 2 },
      missing: { disposition: "hold" },
    });
    expect(comparison.stopper).toEqual({ gate: "missing_classification", count: 2, kind: "held" });
    expect(comparison.changes.find((change) => change.id === "hold")!.text).toContain("no triage attribute");
    // The old route completes all ten in 30 minutes; the routed week releases eight.
    expect(comparison.oldUnits).toBe(10);
    expect(comparison.newUnits).toBe(8);
    expect(comparison.throughputDelta).toBe(-2);
    expect(comparison.reversal).toContain("unknown at 0–8");
  });

  it("reports an unknown comparison, not a saving, when a pool has no recorded capacity", () => {
    const comparison = compare({
      pools: [
        { id: "clerk", availableSeconds: 1200, rateCentsPerHour: 0 },
        { id: "reviewer", availableSeconds: null, rateCentsPerHour: 0 },
      ],
    });
    expect(comparison.basis).toBe("unknown");
    expect(comparison.releasedMinutes).toBeNull();
    expect(comparison.throughputDelta).toBeNull();
    expect(comparison.sweep.every((row) => row.verdict === "unknown")).toBe(true);
    expect(comparison.reversal).toContain("unknown at 0–10");
    expect(comparison.changes.some((change) => change.id === "capacity-unknown")).toBe(true);
  });

  it("states the coverage when the sweep is capped", () => {
    const comparison = compare(
      {
        requestedUnits: 1000,
        pools: [
          { id: "clerk", availableSeconds: 100000, rateCentsPerHour: 0 },
          { id: "reviewer", availableSeconds: 1000000, rateCentsPerHour: 0 },
        ],
        cases: { standard: 990, exception: 10 },
      },
      180,
    );
    expect(comparison.sweep).toHaveLength(400);
    expect(comparison.coverage).toEqual({ from: 0, to: 399, omitted: 601 });
    expect(comparison.reversal).toContain("601 other exception count(s) were not evaluated");
  });

  it("says what a losing split looks like when it uses more minutes for the same completions", () => {
    const comparison = compare({
      pools: [
        { id: "clerk", availableSeconds: 1200, rateCentsPerHour: 0 },
        { id: "reviewer", availableSeconds: 7200, rateCentsPerHour: 0 },
      ],
      arms: {
        standard: [{ id: "std", poolId: "reviewer", seconds: 60 }],
        exception: [{ id: "exc", poolId: "reviewer", seconds: 2160 }],
      },
      cases: { standard: 8, exception: 2 },
    });
    // 8 x 1 + 2 x 36 = 80 minutes against 30 for the same ten completions.
    expect(comparison.basis).toBe("minutes_at_same_completions");
    expect(comparison.releasedMinutes).toBe(-50);
    expect(comparison.reversal).toContain("uses 50 reviewer minutes more than the old route");
  });

  it("returns nothing without a usable baseline", () => {
    const plan = spec();
    expect(compareRouted(plan, simulateRouted(plan), null)).toBeNull();
    expect(compareRouted(plan, simulateRouted(plan), 0)).toBeNull();
    expect(compareRouted(plan, simulateRouted(plan), 90.5)).toBeNull();
  });

  it("uses the observed simulation result at the observed exception count instead of standard_first", () => {
    // 2 clerk-minute standard cases and 2 exception cases interleaved in arrival order:
    // standard_first would release both standards cleanly, whereas observed order ("exception"
    // first exhausting clerk before standard) or differing pool pressure must match `result` at `here`.
    const observedPlan = {
      requestedUnits: 3,
      currency: "CAD" as const,
      unitPriceCents: 10_000,
      pools: [
        { id: "clerk", availableSeconds: 180, rateCentsPerHour: 0 },
        { id: "reviewer", availableSeconds: 600, rateCentsPerHour: 0 },
      ],
      arms: {
        standard: [{ id: "std", poolId: "clerk", seconds: 90 }],
        exception: [
          { id: "exc-intake", poolId: "clerk", seconds: 120 },
          { id: "exc-review", poolId: "reviewer", seconds: 300 },
        ],
      },
      cases: [
        { id: "C-1", route: "exception" as const },
        { id: "C-2", route: "standard" as const },
        { id: "C-3", route: "standard" as const },
      ],
      order: "observed" as const,
      gates: [{ id: "authorized_release", state: "pass" as const }],
      hold: { gateId: "authorized_release", placement: "before_exception" as const },
      missing: { disposition: "hold" as const },
    };
    const observedResult = simulateRouted(observedPlan);
    // In observed order: C-1 exception uses 120s clerk (leaving 60s), so C-2 and C-3 standard (90s each) block! -> 1 completed.
    // Under standard_first, C-2 and C-3 standard would finish (2 * 90 = 180s) -> 2 completed.
    expect(observedResult.ledger.completed).toBe(1);
    const comparison = compareRouted(observedPlan, observedResult, 180)!;
    const here = comparison.sweep.find((row) => row.exceptions === 1)!;
    expect(here.newCompleted).toBe(1);
    expect(comparison.newUnits).toBe(1);
  });
});
