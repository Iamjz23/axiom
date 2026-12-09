import { describe, expect, it } from "vitest";
import { runStressSuite, STRESS_PATCHES } from "../../src/domain/stress";
import type { RoutedSpec } from "../../src/engine/routed.mjs";

/**
 * Handbook M5.1: the same frozen baseline and suite produce the same failed case
 * and explanation; skipped and inapplicable scenarios are counted with reasons;
 * the library carries failure cases and both controls.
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
      { id: "reviewer", availableSeconds: 1140, rateCentsPerHour: 0 },
    ],
    intake: { poolId: "clerk", seconds: 60 },
    arms: {
      standard: [{ id: "std", poolId: "reviewer", seconds: 60 }],
      exception: [{ id: "exc", poolId: "reviewer", seconds: 360 }],
    },
    cases: { standard: 8, exception: 2 },
    order: "standard_first",
    gates: [{ id: "authorized_release", state: "unknown" }],
    hold: { gateId: "authorized_release", placement: "before_exception" },
    ...overrides,
  };
}

describe("the stress library", () => {
  it("runs versioned patches against one frozen baseline, in order", () => {
    const report = runStressSuite({ baselineId: "ap-routed@1", spec: spec() });
    expect(report.counts.total).toBe(STRESS_PATCHES.length);
    expect(report.baselineId).toBe("ap-routed@1");
    expect(report.statement).toContain("scenarios on ap-routed@1");
    expect(report.outcomes.map((entry) => entry.patchId)).toEqual(
      [...STRESS_PATCHES].map((patch) => patch.id).sort(),
    );
    const normal = report.outcomes.find((entry) => entry.patchId === "control_normal")!;
    expect(normal.status).toBe("passed");
    expect(normal.reason).toContain("reproduces");
    const absent = report.outcomes.find((entry) => entry.patchId === "reviewer_absent")!;
    expect(absent.status).toBe("passed");
    expect(absent.detail?.completed).toBe(0);
    const approval = report.outcomes.find((entry) => entry.patchId === "delayed_approval")!;
    expect(approval.status).toBe("passed");
    expect(approval.detail?.held).toBe(2);
    const success = report.outcomes.find((entry) => entry.patchId === "control_success")!;
    expect(success.status).toBe("passed");
    // Malformed data is refused by the engine and reported, not thrown past the suite.
    const malformed = report.outcomes.find((entry) => entry.patchId === "malformed_capacity")!;
    expect(malformed.status).toBe("failed");
    expect(malformed.reason).toContain("refused the malformed case");
  });

  it("is deterministic: the same baseline and suite give an identical report", () => {
    const first = runStressSuite({ baselineId: "ap-routed@1", spec: spec() });
    const second = runStressSuite({ baselineId: "ap-routed@1", spec: spec() });
    expect(JSON.stringify(second)).toBe(JSON.stringify(first));
  });

  it("fails a stress the design ignores instead of passing it silently", () => {
    const blind = spec({
      pools: [
        { id: "clerk", availableSeconds: 4000, rateCentsPerHour: 0 },
        { id: "reviewer", availableSeconds: 600, rateCentsPerHour: 0 },
      ],
      arms: {
        standard: [{ id: "std", poolId: "clerk", seconds: 60 }],
        exception: [{ id: "exc", poolId: "clerk", seconds: 360 }],
      },
      hold: null,
      gates: [],
    });
    const report = runStressSuite(
      { baselineId: "blind@1", spec: blind },
      { patchIds: ["missing_capacity"] },
    );
    expect(report.outcomes[0].status).toBe("failed");
    expect(report.outcomes[0].reason).toContain("did not notice");
  });

  it("counts skipped runs with their breadth reason", () => {
    const report = runStressSuite(
      { baselineId: "ap-routed@1", spec: spec() },
      { maxCases: 1 },
    );
    expect(report.counts.skipped).toBe(STRESS_PATCHES.length);
    expect(report.counts.passed + report.counts.failed).toBe(0);
    expect(report.outcomes.every((entry) => entry.status === "skipped")).toBe(true);
    expect(report.outcomes[0].reason).toContain("breadth");
    expect(report.outcomes[0].reason).toContain("maximum of 1");
  });

  it("names an inapplicable patch with its reason", () => {
    const report = runStressSuite(
      {
        baselineId: "no-hold@1",
        spec: spec({ hold: null, gates: [], cases: { standard: 10, exception: 0 } }),
      },
      { patchIds: ["delayed_approval", "coupled_mix"] },
    );
    const approval = report.outcomes.find((entry) => entry.patchId === "delayed_approval")!;
    expect(approval.status).toBe("inapplicable");
    expect(approval.reason).toContain("no hold gate");
    const mix = report.outcomes.find((entry) => entry.patchId === "coupled_mix")!;
    expect(mix.status).toBe("inapplicable");
    expect(mix.reason).toContain("no exception mix");
  });

  it("keeps the affected case ids within the patch's breadth", () => {
    const report = runStressSuite({ baselineId: "ap-routed@1", spec: spec() });
    for (const outcome of report.outcomes) {
      expect(outcome.caseIds.length).toBeLessThanOrEqual(10);
    }
    const absent = report.outcomes.find((entry) => entry.patchId === "reviewer_absent")!;
    expect(absent.caseIds.length).toBeGreaterThan(0);
    expect(absent.caseIds[0]).toMatch(/^case-/);
  });
});
