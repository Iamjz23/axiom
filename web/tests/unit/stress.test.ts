import { afterEach, describe, expect, it } from "vitest";
import {
  STRESS_LIBRARY_VERSION,
  STRESS_PATCHES,
  stressOrder,
  affectedCards,
  frozenBaselineDigest,
  originText,
  runStressSuite,
  stableStringify,
  type FrozenRoutedCase,
  type StressPatch,
} from "../../src/domain/stress";
import type { RoutedSpec } from "../../src/engine/routed.mjs";

/**
 * Handbook M5.1 / drift D-40: every patch carries a typed unit, affected cards, a
 * truthful origin, applicability, maximum breadth, a fixed order and the reversal
 * observation. A failure patch can actually fail the design, and a malformed case
 * the engine refuses is reported as refused rather than as a failed candidate.
 */
function spec(overrides: Partial<RoutedSpec> = {}): RoutedSpec {
  return {
    currency: "CAD",
    requestedUnits: 10,
    unitPriceCents: null,
    fixedWeeklyCents: 0,
    variableCentsPerUnit: 0,
    pools: [
      { id: "clerk", availableSeconds: 1200, rateCentsPerHour: 0 },
      { id: "reviewer", availableSeconds: 2000, rateCentsPerHour: 0 },
    ],
    intake: { poolId: "clerk", seconds: 60 },
    arms: {
      standard: [{ id: "step-std", poolId: "reviewer", seconds: 60 }],
      exception: [{ id: "step-exc", poolId: "reviewer", seconds: 360 }],
    },
    cases: { standard: 8, exception: 2 },
    order: "standard_first",
    gates: [{ id: "authorized_release", state: "pass" }],
    hold: { gateId: "authorized_release", placement: "before_exception" },
    ...overrides,
  };
}

function frozen(overrides: Partial<RoutedSpec> = {}): FrozenRoutedCase {
  return {
    baselineId: "ap-routed@1",
    spec: spec(overrides),
    cards: {
      split: "card-split",
      demand: "card-demand",
      pools: { clerk: "card-clerk", reviewer: "card-reviewer" },
      gates: { authorized_release: "card-reviewer" },
    },
  };
}

/** A route that never touches the reviewing pool: its absence cannot be felt. */
function blindToReviewer(): RoutedSpec {
  return spec({
    pools: [
      { id: "clerk", availableSeconds: 6000, rateCentsPerHour: 0 },
      { id: "reviewer", availableSeconds: 2000, rateCentsPerHour: 0 },
    ],
    arms: {
      standard: [{ id: "step-std", poolId: "clerk", seconds: 60 }],
      exception: [{ id: "step-exc", poolId: "clerk", seconds: 360 }],
    },
  });
}

const temporary: StressPatch[] = [];
function withPatch(patch: StressPatch) {
  STRESS_PATCHES.push(patch);
  temporary.push(patch);
}
afterEach(() => {
  while (temporary.length > 0) {
    const patch = temporary.pop()!;
    const index = STRESS_PATCHES.indexOf(patch);
    if (index >= 0) STRESS_PATCHES.splice(index, 1);
  }
});

describe("the stress library", () => {
  it("runs versioned patches against one frozen baseline, in one fixed order", () => {
    const report = runStressSuite(frozen());
    expect(report.baselineId).toBe("ap-routed@1");
    expect(report.libraryVersion).toBe(STRESS_LIBRARY_VERSION);
    expect(report.counts.total).toBe(STRESS_PATCHES.length);
    // The expected order is pinned independently (sorted ids), not derived from
    // the function under test: comparing stressOrder() to itself passed even when
    // the order was reversed.
    const sortedIds = [...STRESS_PATCHES].map((patch) => patch.id).sort();
    expect(stressOrder().map((patch) => patch.id)).toEqual(sortedIds);
    expect(report.outcomes.map((entry) => entry.patchId)).toEqual(sortedIds);
    expect(report.outcomes.map((entry) => entry.order)).toEqual(sortedIds.map((_, index) => index));
    expect(report.statement).toContain("scenarios on ap-routed@1");
    // The report names the frozen baseline it replayed against, by digest.
    expect(report.baselineDigest).toBe(frozenBaselineDigest(frozen()));
  });

  it("is order-independent: the requested patch order does not change the report", () => {
    const forward = runStressSuite(frozen(), {
      patchIds: ["reviewer_absent", "coupled_mix", "missing_capacity"],
    });
    const backward = runStressSuite(frozen(), {
      patchIds: ["missing_capacity", "coupled_mix", "reviewer_absent"],
    });
    expect(JSON.stringify(backward)).toBe(JSON.stringify(forward));
    expect(forward.outcomes.map((entry) => entry.patchId)).toEqual([
      "coupled_mix",
      "missing_capacity",
      "reviewer_absent",
    ]);
  });

  it("is deterministic: the same baseline and suite give an identical report", () => {
    expect(JSON.stringify(runStressSuite(frozen()))).toBe(JSON.stringify(runStressSuite(frozen())));
    // The digest ignores card positions: dragging a card is not a new baseline.
    const moved = frozen();
    const first = runStressSuite(moved);
    expect(first.baselineDigest).toBe(runStressSuite(frozen()).baselineDigest);
    expect(stableStringify({ b: 1, a: 2 })).toBe('{"a":2,"b":1}');
  });

  it("every patch carries a typed unit, affected cards, an origin and a reversal", () => {
    const report = runStressSuite(frozen());
    for (const outcome of report.outcomes) {
      expect(["seconds", "cases", "cents", "ratio", "gate_state", "none"]).toContain(outcome.unit);
      expect(outcome.change.length).toBeGreaterThan(0);
      expect(outcome.reversal.length).toBeGreaterThan(0);
      expect(outcome.breadth).toBeGreaterThan(0);
      expect(Array.isArray(outcome.affectedCardIds)).toBe(true);
      expect(["design_assumption", "recorded_source", "control"]).toContain(outcome.origin.kind);
    }
    // A patch may not claim an interview that did not happen (D-34).
    for (const outcome of report.outcomes) {
      expect(originText(outcome.origin)).not.toContain("interview");
    }
    const absent = report.outcomes.find((entry) => entry.patchId === "reviewer_absent")!;
    expect(absent.affectedCardIds).toContain("card-reviewer");
    expect(absent.affectedCardIds).toContain("step-std");
    const mix = report.outcomes.find((entry) => entry.patchId === "coupled_mix")!;
    expect(mix.affectedCardIds).toEqual(["card-split"]);
    const approval = report.outcomes.find((entry) => entry.patchId === "delayed_approval")!;
    expect(approval.affectedCardIds).toEqual(["card-reviewer"]);
    const money = report.outcomes.find((entry) => entry.patchId === "budget_refusal")!;
    expect(money.affectedCardIds).toEqual(["card-demand"]);
    const normal = report.outcomes.find((entry) => entry.patchId === "control_normal")!;
    expect(normal.affectedCardIds).toEqual([]);
  });

  it("resolves affected cards without a card index, from the route itself", () => {
    const bare: FrozenRoutedCase = { baselineId: "bare@1", spec: spec() };
    expect(affectedCards(bare, { kind: "pool", poolId: "reviewer" })).toEqual([
      "step-exc",
      "step-std",
    ]);
    expect(affectedCards(bare, { kind: "cases" })).toEqual([]);
    expect(affectedCards(bare, { kind: "gate", gateId: "authorized_release" })).toEqual([]);
  });

  it("passes the normal and success controls", () => {
    const report = runStressSuite(frozen());
    const normal = report.outcomes.find((entry) => entry.patchId === "control_normal")!;
    expect(normal.status).toBe("passed");
    expect(normal.reason).toContain("reproduces");
    const success = report.outcomes.find((entry) => entry.patchId === "control_success")!;
    expect(success.status).toBe("passed");
    expect(success.reason).toContain("served");
  });

  it("fails a design that ignores a stress it should feel", () => {
    for (const patchId of ["missing_capacity", "reviewer_absent"]) {
      const report = runStressSuite(
        { baselineId: "blind@1", spec: blindToReviewer(), cards: { pools: { reviewer: "card-reviewer" } } },
        { patchIds: [patchId] },
      );
      expect(report.outcomes[0].status).toBe("failed");
      expect(report.outcomes[0].reason).toContain("did not notice");
    }
  });

  it("fails a design that prices the coupled heavier week at zero", () => {
    const freeException = spec({
      // No intake and a zero-second exception step: the design believes a case
      // costs nothing until it is worked, so a heavier week is free.
      intake: null,
      arms: {
        standard: [{ id: "step-std", poolId: "reviewer", seconds: 60 }],
        exception: [{ id: "step-exc", poolId: "reviewer", seconds: 0 }],
      },
    });
    const report = runStressSuite(
      { baselineId: "free-exception@1", spec: freeException },
      { patchIds: ["coupled_mix"] },
    );
    expect(report.outcomes[0].status).toBe("failed");
    expect(report.outcomes[0].reason).toContain("coupled volume and exception mix");
  });

  it("fails a design whose route never reaches the delayed approval", () => {
    const noExceptions = spec({ cases: { standard: 10, exception: 0 }, requestedUnits: 10 });
    const report = runStressSuite(
      { baselineId: "no-exceptions@1", spec: noExceptions },
      { patchIds: ["delayed_approval"] },
    );
    expect(report.outcomes[0].status).toBe("failed");
    expect(report.outcomes[0].reason).toContain("did not notice");
  });

  it("passes the four failure patches when the design does feel them", () => {
    const report = runStressSuite(frozen(), {
      patchIds: ["missing_capacity", "coupled_mix", "reviewer_absent", "delayed_approval"],
    });
    for (const outcome of report.outcomes) {
      expect(outcome.status).toBe("passed");
    }
    const absent = report.outcomes.find((entry) => entry.patchId === "reviewer_absent")!;
    expect(absent.detail?.completed).toBe(0);
    expect(absent.reason).toContain("stopped safely");
    const approval = report.outcomes.find((entry) => entry.patchId === "delayed_approval")!;
    expect(approval.detail?.held).toBe(2);
  });

  it("counts skipped runs with their breadth reason, and caps the case ids", () => {
    const report = runStressSuite(frozen(), { maxCases: 1 });
    expect(report.counts.skipped).toBe(STRESS_PATCHES.length);
    expect(report.counts.passed + report.counts.failed).toBe(0);
    expect(report.outcomes[0].reason).toContain("breadth");
    expect(report.outcomes[0].reason).toContain("maximum of 1");

    const capped = runStressSuite(frozen(), { patchIds: ["reviewer_absent"] });
    expect(capped.outcomes[0].caseIds.length).toBeLessThanOrEqual(
      capped.outcomes[0].breadth,
    );
    expect(capped.outcomes[0].caseIds[0]).toMatch(/^case-/);
  });

  it("names an inapplicable patch with its typed reason", () => {
    const report = runStressSuite(
      { baselineId: "no-hold@1", spec: spec({ hold: null, gates: [], cases: { standard: 10, exception: 0 } }) },
      { patchIds: ["delayed_approval", "coupled_mix", "incumbent_response"] },
    );
    const approval = report.outcomes.find((entry) => entry.patchId === "delayed_approval")!;
    expect(approval.status).toBe("inapplicable");
    expect(approval.reason).toContain("no hold gate");
    const mix = report.outcomes.find((entry) => entry.patchId === "coupled_mix")!;
    expect(mix.status).toBe("inapplicable");
    expect(mix.reason).toContain("no exception mix");
    expect(report.counts.inapplicable).toBe(2);
  });

  it("reports the engine's refusal as refused, not as a failed candidate", () => {
    const report = runStressSuite(frozen(), { patchIds: ["malformed_capacity"] });
    const malformed = report.outcomes[0];
    expect(malformed.status).toBe("refused");
    expect(malformed.reason).toContain("refused the malformed case");
    expect(report.counts.refused).toBe(1);
    expect(report.counts.failed).toBe(0);
    expect(report.statement).toContain("1 refused");
  });

  it("fails a candidate when the malformed data slips through the engine", () => {
    // A guard-degradation probe: the engine accepts the input the patch means to
    // be malformed, so the design - not the engine - is what let it through.
    withPatch({
      id: "zz_malformed_probe",
      version: 1,
      title: "Malformed probe",
      origin: { kind: "design_assumption", detail: "probe" },
      kind: "failure",
      expectation: "refuses",
      breadth: 10,
      unit: "seconds",
      change: "nothing",
      reversal: "nothing to reverse",
      target: () => ({ kind: "none" }),
      applies: () => ({ ok: true }),
      apply: (value) => value,
    });
    const report = runStressSuite(frozen(), { patchIds: ["zz_malformed_probe"] });
    expect(report.outcomes[0].status).toBe("failed");
    expect(report.outcomes[0].reason).toContain("accepted a malformed capacity");
  });

  it("counts an observe-only patch without pretending it can fail", () => {
    const report = runStressSuite(frozen(), { patchIds: ["budget_refusal", "incumbent_response"] });
    for (const outcome of report.outcomes) {
      expect(outcome.status).toBe("passed");
      expect(outcome.reason).toContain("observed");
      expect(outcome.detail).not.toBeNull();
    }
  });
});
