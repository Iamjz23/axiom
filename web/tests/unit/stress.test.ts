import { afterEach, describe, expect, it } from "vitest";
import {
  BUYER_FEE_GATE,
  STRESS_LIBRARY_VERSION,
  STRESS_PATCHES,
  SWITCHING_COST_GATE,
  applyStressInputs,
  decodeCounterexample,
  encodeCounterexample,
  stressOrder,
  affectedCards,
  frozenBaselineDigest,
  originText,
  replayStressInputs,
  runStressSuite,
  stableStringify,
  type FrozenRoutedCase,
  type StressPatch,
} from "../../src/domain/stress";
import { simulateRouted } from "../../src/engine/routed.mjs";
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
    const report = runStressSuite(frozen({ unitPriceCents: 5000 }), { maxCases: 1 });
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
    // The incumbent has no price to undercut on a route that carries none.
    const incumbent = report.outcomes.find((entry) => entry.patchId === "incumbent_response")!;
    expect(incumbent.status).toBe("inapplicable");
    expect(incumbent.reason).toContain("no unit price");
    expect(report.counts.inapplicable).toBe(3);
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

  it("names a route with no fee as inapplicable to a refused budget, not as a pass", () => {
    const report = runStressSuite(frozen(), { patchIds: ["budget_refusal"] });
    expect(report.outcomes[0].status).toBe("inapplicable");
    expect(report.outcomes[0].reason).toContain("no unit price");
    expect(report.counts.passed).toBe(0);
  });
});

/**
 * Handbook section 4 item 3 / AI-1: a buyer scenario is a typed acceptance gate,
 * not an observation. A recorded refusal fails the candidate with the exact
 * input, a sourced acceptance passes, and no sourced willingness to buy opens a
 * demand question ("blocked pending evidence") instead of a pass.
 *
 * Hand arithmetic for the priced week below: ten cases, intake 60 s each on the
 * clerk (600 s of 1200), eight standard steps of 60 s (480 s) and two exception
 * steps of 360 s (720 s) on the reviewer (1200 s of 2000): all ten reach release.
 * With the buyer's gate failed all ten are rejected there: 0 released, 10
 * rejected, (600 + 480 + 720) / 60 = 30 occupied minutes. A fee of 5000 cents has
 * a rival at floor(5000 x 80 / 100) = 4000 cents.
 */
function priced(gates: Array<{ id: string; state: "pass" | "fail" | "unknown"; sourceId?: string }> = []): FrozenRoutedCase {
  const base = frozen({ unitPriceCents: 5000 });
  base.spec = {
    ...base.spec,
    gates: [...(base.spec.gates ?? []), ...gates],
  };
  base.cards = { ...base.cards, gates: { ...base.cards?.gates, [BUYER_FEE_GATE]: "card-demand" } };
  return base;
}

describe("buyer scenarios", () => {
  it("opens a demand question when no willingness to buy is sourced", () => {
    const report = runStressSuite(priced(), { patchIds: ["budget_refusal"] });
    const outcome = report.outcomes[0];
    expect(outcome.status).toBe("blocked_pending_evidence");
    expect(outcome.reason).toContain("Will the buyer pay 5000 cents per unit");
    expect(outcome.reason).toContain("0 released and 10 of 10 rejected at buyer_accepts_fee");
    expect(report.counts.blocked).toBe(1);
    expect(report.counts.passed).toBe(0);
    expect(report.statement).toContain("1 blocked pending evidence");
    // Its patch is typed: the gate it drives, its unit, origin and reversal.
    expect(outcome.unit).toBe("gate_state");
    expect(outcome.origin.kind).toBe("design_assumption");
    expect(outcome.reversal).toContain("purchase order");
    expect(outcome.affectedCardIds).toEqual(["card-demand"]);
  });

  it("an unknown acceptance gate is also a question, never a pass", () => {
    const report = runStressSuite(priced([{ id: BUYER_FEE_GATE, state: "unknown" }]), {
      patchIds: ["budget_refusal"],
    });
    expect(report.outcomes[0].status).toBe("blocked_pending_evidence");
  });

  it("fails the candidate when the buyer's refusal is recorded, with the exact input", () => {
    const route = priced([{ id: BUYER_FEE_GATE, state: "fail" }]);
    const report = runStressSuite(route, { patchIds: ["budget_refusal"] });
    const outcome = report.outcomes[0];
    expect(outcome.status).toBe("failed");
    expect(outcome.reason).toContain("buyer_accepts_fee on card card-demand = fail");
    expect(outcome.reason).toContain("0 released and 10 of 10 rejected");
    expect(outcome.detail?.completed).toBe(0);
    expect(outcome.detail?.rejected).toBe(10);
    expect(outcome.detail?.minutes).toBe(30);
    const counterexample = outcome.counterexample!;
    expect(counterexample.scenario).toBe("budget_refusal");
    expect(counterexample.metrics).toEqual({
      completed: 0,
      held: 0,
      rejected: 10,
      deferred: 0,
      capacityUnknown: 0,
      minutes: 30,
    });
    // The recorded gate is already fail; the patch only makes it a release condition.
    expect(counterexample.inputs).toEqual([
      { path: "requiredGates", before: null, after: [BUYER_FEE_GATE] },
    ]);
  });

  it("treats a buyer pass that cites no source as an assumption, not as evidence", () => {
    const unsourced = runStressSuite(priced([{ id: BUYER_FEE_GATE, state: "pass" }]), {
      patchIds: ["budget_refusal"],
    });
    expect(unsourced.outcomes[0].status).toBe("blocked_pending_evidence");
    expect(unsourced.outcomes[0].reason).toContain("cites no source");
    const route = priced();
    route.spec = {
      ...route.spec,
      gates: [...(route.spec.gates ?? []), { id: BUYER_FEE_GATE, state: "pass", sourceId: "src_1" }],
    };
    expect(runStressSuite(route, { patchIds: ["budget_refusal"] }).outcomes[0].status).toBe("passed");
  });

  it("passes only when the buyer's condition is sourced, and says what rides on it", () => {
    const report = runStressSuite(priced([{ id: BUYER_FEE_GATE, state: "pass", sourceId: "src_1" }]), {
      patchIds: ["budget_refusal"],
    });
    expect(report.outcomes[0].status).toBe("passed");
    expect(report.outcomes[0].reason).toContain("sourced");
    expect(report.outcomes[0].reason).toContain("the fee is load-bearing");
    expect(report.outcomes[0].counterexample).toBeNull();
  });

  it("supplies a rival price and blocks a candidate that has no switching-cost evidence", () => {
    const report = runStressSuite(priced(), { patchIds: ["incumbent_response"] });
    const outcome = report.outcomes[0];
    expect(outcome.status).toBe("blocked_pending_evidence");
    expect(outcome.reason).toContain("keeps the buyer at 5000 cents when a rival offers 4000 cents");
    expect(outcome.counterexample?.parameters).toEqual({
      candidatePriceCents: 5000,
      rivalPriceCents: 4000,
    });
    expect(outcome.unit).toBe("cents");
    // It no longer speeds up the candidate's own standard arm.
    const patched = applyStressInputs(priced().spec, outcome.counterexample!.inputs);
    expect(patched.arms).toEqual(priced().spec.arms);
  });

  it("fails the candidate when switching costs are recorded as not holding the buyer", () => {
    const report = runStressSuite(priced([{ id: SWITCHING_COST_GATE, state: "fail" }]), {
      patchIds: ["incumbent_response"],
    });
    expect(report.outcomes[0].status).toBe("failed");
    expect(report.outcomes[0].counterexample?.metrics.rejected).toBe(10);
    const sourced = runStressSuite(priced([{ id: SWITCHING_COST_GATE, state: "pass", sourceId: "src_1" }]), {
      patchIds: ["incumbent_response"],
    });
    expect(sourced.outcomes[0].status).toBe("passed");
  });

  it("gives the same failed case and the same explanation on every run", () => {
    const route = priced([{ id: BUYER_FEE_GATE, state: "fail" }]);
    const first = runStressSuite(route);
    const second = runStressSuite(priced([{ id: BUYER_FEE_GATE, state: "fail" }]));
    expect(JSON.stringify(second)).toBe(JSON.stringify(first));
    const failed = first.outcomes.filter((entry) => entry.status === "failed");
    expect(failed.map((entry) => entry.patchId)).toEqual(["budget_refusal"]);
    expect(first.counts.passed).toBeGreaterThan(0);
  });

  it("reproduces a counterexample: re-running its inputs through the solver gives its metrics", () => {
    const route = priced([{ id: BUYER_FEE_GATE, state: "pass", sourceId: "src_1" }]);
    // Hypothetical refusal on a sourced pass: inputs flip the gate and require it.
    const outcome = runStressSuite(
      { ...route, spec: { ...route.spec, gates: route.spec.gates!.filter((gate) => gate.id !== BUYER_FEE_GATE) } },
      { patchIds: ["budget_refusal"] },
    ).outcomes[0];
    const counterexample = outcome.counterexample!;
    expect(counterexample.inputs).toEqual([
      { path: "gates[1]", before: null, after: { id: BUYER_FEE_GATE, state: "fail" } },
      { path: "requiredGates", before: null, after: [BUYER_FEE_GATE] },
    ]);
    const unpatched = simulateRouted(route.spec);
    expect(unpatched.ledger.completed).toBe(10);
    const replayed = replayStressInputs(
      { ...route.spec, gates: route.spec.gates!.filter((gate) => gate.id !== BUYER_FEE_GATE) },
      counterexample,
    );
    expect(replayed).toEqual(counterexample.metrics);
    expect(replayed).toEqual({ completed: 0, held: 0, rejected: 10, deferred: 0, capacityUnknown: 0, minutes: 30 });
  });

  it("stores a counterexample as one short, round-trippable line", () => {
    const outcome = runStressSuite(priced(), { patchIds: ["incumbent_response"] }).outcomes[0];
    const line = encodeCounterexample(outcome.counterexample!);
    expect(line.length).toBeLessThanOrEqual(500);
    expect(decodeCounterexample(line)).toEqual(outcome.counterexample);
    expect(decodeCounterexample("a prose counterexample")).toBeNull();
    expect(decodeCounterexample("counterexample/1 {not json")).toBeNull();
  });

  it("keeps a line within the notebook limit however many inputs there are", () => {
    const outcome = runStressSuite(priced(), { patchIds: ["incumbent_response"] }).outcomes[0];
    const crowded = {
      ...outcome.counterexample!,
      inputs: Array.from({ length: 30 }, (_, index) => ({
        path: "gates[" + index + "].state",
        before: "unknown",
        after: "fail",
      })),
    };
    const line = encodeCounterexample(crowded);
    expect(line.length).toBeLessThanOrEqual(500);
    const decoded = decodeCounterexample(line)!;
    // What is dropped is said so, and the scenario and its metric values survive.
    expect(decoded.inputsOmitted).toBe(true);
    expect(decoded.scenario).toBe("incumbent_response");
    expect(decoded.metrics).toEqual(outcome.counterexample!.metrics);
  });
});
