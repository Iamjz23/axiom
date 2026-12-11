import { describe, expect, it } from "vitest";
import { compileRouted, simulateRouted, type RoutedSpec } from "../../src/engine/routed.mjs";
import fixtureJson from "../../../fixtures/release/ap-series/cases.json";

/**
 * W7c / D-74 (2): the synthetic AP case series.
 *
 * The register is the evidence and the routed model runs on declared class
 * counts, so the test derives the counts from the register and compares the
 * engine's answer with the versioned expectation in the fixture. A change to an
 * expected number is a release decision, not a test edit.
 */

const fixture = fixtureJson as any;

type CaseRow = {
  id: string;
  received: string;
  lane: "standard" | "exception" | null;
  attribute: string;
  approval: string;
  disposition: string;
  note: string;
  objection?: string;
};
type Counts = { standard: number; exception: number; missing: number };

function countsFromRegister(cases: CaseRow[]): Counts {
  return {
    standard: cases.filter((row) => row.lane === "standard").length,
    exception: cases.filter((row) => row.lane === "exception").length,
    missing: cases.filter((row) => row.lane === null).length,
  };
}

function specFor(counts: Counts, change: { arm: string; stepId: string; seconds: number } | null = null) {
  const model = JSON.parse(JSON.stringify(fixture.model));
  if (change) {
    const step = model.arms[change.arm].find((item: { id: string }) => item.id === change.stepId);
    if (!step) throw new Error("unknown step " + change.stepId);
    step.seconds = change.seconds;
  }
  return {
    engine: model.engine,
    engineVersion: model.engine,
    currency: model.currency,
    requestedUnits: counts.standard + counts.exception + counts.missing,
    cases: counts,
    missing: model.missing,
    order: model.order,
    pools: model.pools,
    intake: model.intake,
    arms: model.arms,
    gates: model.gates,
  } as unknown as RoutedSpec;
}

function reviewerSeconds(counts: Counts, change = null): number {
  const result = simulateRouted(specFor(counts, change));
  const pool = result.ledger.pools.find((entry: { id: string }) => entry.id === "pool-reviewer")!;
  return pool.usedSeconds;
}

describe("AP case series fixture", () => {
  const cases: CaseRow[] = fixture.register.cases;
  const expected = fixture.expected;

  it("is a small register with both lanes, one missing approval and a recorded objection", () => {
    expect(cases).toHaveLength(10);
    expect(new Set(cases.map((row) => row.id)).size).toBe(10);
    expect(countsFromRegister(cases)).toEqual(expected.counts);
    expect(cases.filter((row) => row.disposition === "held")).toHaveLength(1);
    const held = cases.find((row) => row.disposition === "held")!;
    expect(held.id).toBe(expected.held.case);
    expect(held.approval).toBe("missing");
    const objections = cases.filter((row) => row.objection);
    expect(objections).toHaveLength(1);
    expect(objections[0].id).toBe(expected.objection.case);
    expect(objections[0].objection).toBe(expected.objection.text);
  });

  it("derives the model's class counts from the register instead of assuming them", () => {
    // The model declares ten requested cases; the register is what proves the
    // split is 7 / 2 / 1 rather than a number typed into the scenario.
    const counts = countsFromRegister(cases);
    expect(counts.standard + counts.exception + counts.missing).toBe(fixture.model.requestedUnits);
    expect(counts).not.toEqual({ standard: 10, exception: 0, missing: 0 });
    // And a missing classification with no disposition is refused rather than
    // silently treated as standard.
    const withoutRule = { ...specFor(counts) } as Record<string, unknown>;
    delete withoutRule.missing;
    expect(() => compileRouted(withoutRule as unknown as RoutedSpec)).toThrow(/explicit disposition/);
  });

  it("holds exactly the missing-approval case and releases the rest", () => {
    const result = simulateRouted(specFor(countsFromRegister(cases)));
    expect(result.ledger.arrived).toBe(expected.ledger.arrived);
    expect(result.ledger.completed).toBe(expected.ledger.completed);
    expect(result.ledger.held).toBe(expected.ledger.held);
    expect(result.ledger.released).toEqual(expected.ledger.released);
    expect(result.ledger.heldByReason).toEqual(expected.ledger.heldByReason);
    const held = result.trace.find((row: { disposition: string }) => row.disposition === "held")!;
    expect(held.heldAt).toBe(expected.held.gate);
    expect(String(held.reason)).toContain(expected.held.reason_contains);
    const reviewer = result.ledger.pools.find((pool: { id: string }) => pool.id === "pool-reviewer")!;
    const clerk = result.ledger.pools.find((pool: { id: string }) => pool.id === "pool-clerk")!;
    expect(reviewer.usedSeconds).toBe(expected.ledger.reviewerSeconds);
    expect(clerk.usedSeconds).toBe(expected.ledger.clerkSeconds);
  });

  it("ties the old route exactly at this cohort, and flips with one more exception", () => {
    const counts = countsFromRegister(cases);
    const routed = reviewerSeconds(counts);
    const baseline = (counts.standard + counts.exception) * fixture.model.baselineSecondsPerCase;
    expect(routed).toBe(expected.tie.reviewerSeconds);
    expect(baseline).toBe(expected.tie.baselineSeconds);
    expect(routed).toBe(baseline);
    expect(new Set([routed, baseline]).size).toBe(1);
    expect(expected.tie.statement).toContain("ties");

    const more = { ...counts, standard: counts.standard - 1, exception: counts.exception + 1 };
    const routedAfter = reviewerSeconds(more);
    expect(more).toEqual(expected.reversal.cohort);
    expect(routedAfter).toBe(expected.reversal.reviewerSeconds);
    const baselineAfter =
      (more.standard + more.exception) * fixture.model.baselineSecondsPerCase;
    expect(baselineAfter).toBe(expected.reversal.baselineSeconds);
    expect(routedAfter).toBeGreaterThan(baselineAfter);
  });

  it("keeps the scenario's declared additional reviewer as the expected losing candidate", () => {
    const counts = countsFromRegister(cases);
    for (const alternative of fixture.alternatives) {
      const routed = reviewerSeconds(counts, alternative.change);
      expect(routed, alternative.id).toBe(alternative.expected.reviewerSeconds);
      const baseline = (counts.standard + counts.exception) * fixture.model.baselineSecondsPerCase;
      const verdict = routed < baseline ? "wins" : routed === baseline ? "ties" : "loses";
      expect(verdict, alternative.id).toBe(alternative.expected.verdict);
    }
    expect(fixture.alternatives.find((item: { id: string }) => item.id === expected.losingCandidate)
      .expected.verdict).toBe("loses");
  });

  it("answers the buyer objection with behaviour, not with a note", () => {
    // The objection asks that a duplicate-flagged exception never be released
    // before the approval gate. The fixture's answer is that its unapproved case
    // is held, so no run of this cohort releases ten cases.
    const result = simulateRouted(specFor(countsFromRegister(cases)));
    expect(result.ledger.completed).toBeLessThan(result.ledger.arrived);
    expect(result.ledger.released.exception + result.ledger.released.standard).toBe(9);
    expect(expected.objection.text).toContain("will not accept");
  });
});
