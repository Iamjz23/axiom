import { describe, expect, it } from "vitest";
import ap from "../../../fixtures/studio/ap.axiom.json";
import { stressBreakpoints } from "../../src/domain/breakpoints";
import { projectProbe } from "../../src/domain/probe";
import { fromGraphPayload, type GraphPayload } from "../../src/domain/snapshot";
import { ghostOptions, previewGhost, solveTarget } from "../../src/domain/synthesis";
import type { CardData } from "../../src/domain/types";

const selected = "ap-exception";
const mix3 = { "ap-split": { standardCases: 7, exceptionCases: 3 } };
function sample(changes: Record<string, Partial<CardData>> = {}) {
  const { nodes, edges } = fromGraphPayload(ap.graph as GraphPayload);
  const changed = nodes.map(n => ({ ...n, data: { ...n.data, ...changes[n.id] } }));
  return projectProbe(changed, edges, changes["ap-demand"]?.requestedUnits ?? 10);
}
function report(b = sample(), choice = 0, target = 10) {
  return stressBreakpoints(b, ghostOptions(b, selected)[choice], target)!;
}
describe("one-knob reversals, all measured against the actual routed trace", () => {
  it("separates capacity used from requested work, loss at 95%, and a third exception", () => {
    const b = sample();
    const before = JSON.stringify(b);
    const r = report(b);
    expect(r.core).toEqual(solveTarget(b, ghostOptions(b, selected)[0], 10).boundary);
    expect(r.reduced).toMatchObject({ value: 330, served: 9, poolAvailableSeconds: 1083, poolDemandSeconds: 1140,
      witness: { ordinal: 10, requiredSeconds: 330, remainingSeconds: 273 } });
    expect(r.extra).toMatchObject({ value: 270, served: 9, poolDemandSeconds: 1230, poolAvailableSeconds: 1140 });
    expect(r.priority).toMatchObject({ status: "unpaired", sameCompletions: false,
      before: { completed: 9 }, after: { completed: 9 },
      lost: [{ classification: "standard", previousOrdinal: 8, ordinal: 10 }],
      gained: [{ classification: "exception", previousOrdinal: 10, ordinal: 2 }],
    });
    expect(JSON.stringify(b)).toBe(before);
    expect(r).toEqual(report(b));
  });
  it("shows all five controls at both mixes and prior debits at a failed review", () => {
    const r = report();
    expect(r.controls.map(c => [c.kind, c.trial.served, c.trial.poolDemandSeconds, c.extra?.served])).toEqual([
      ["current", 9, 1200, 9], ["standardize", 10, 1020, 9], ["prefill", 10, 984, 9],
      ["assist", 10, 886, 10], ["full_review", 10, 1020, 9],
    ]);
    expect(r.controls[0].trial).toMatchObject({ poolUsedSeconds: 840, witness: { requiredSeconds: 360, remainingSeconds: 300 } });
    expect(r.controls[2].extra).toMatchObject({ poolUsedSeconds: 1140, poolDemandSeconds: 1176, reviewSeconds: 36,
      witness: { ordinal: 10, requiredSeconds: 36, remainingSeconds: 0, chargedSeconds: 276, disposition: "deferred" } });
  });
  it("shows the same five rows on a surge and a half-capacity week, not a normal-week winner", () => {
    const surge = sample({ "ap-demand": { requestedUnits: 14 }, "ap-split": { standardCases: 11, exceptionCases: 3 } });
    expect(report(surge, 0, 14).controls.map(c => c.trial.served)).toEqual([12,12,12,13,12]);
    const half = sample({ "ap-reviewer": { availableSeconds: 570 } });
    expect(report(half).controls.map(c => c.trial.served)).toEqual([8,8,8,8,8]);
    const clerk = sample();
    const input = ghostOptions(clerk, "ap-intake")[0];
    const test = stressBreakpoints(clerk,{ ...input, active_seconds: 30 },10)!;
    expect(test.core.met).toBeNull();
    expect(test.controls.every(c => c.trial.served === 9)).toBe(true);
  });
  it("replays integer-bp exemption neighbors on the explicitly changed mix only", () => {
    const r = report();
    expect(r.passShareMix).toBe("extra");
    expect(r.passShare).toMatchObject({ proof: "certified", axis: "auto_pass_bps", tested: [3334,3333], omitted: 9999,
      met: { value: 3334, reviewSeconds: 60, poolDemandSeconds: 1140, served: 10 },
      miss: { value: 3333, reviewSeconds: 61, poolDemandSeconds: 1143, served: 9,
        witness: { ordinal: 10, requiredSeconds: 61, remainingSeconds: 58, chargedSeconds: 240 } },
    });
    const current = report(sample(mix3), 2);
    expect(current.passShareMix).toBe("current");
    expect(current.passShare).toEqual(r.passShare);
    expect(current.core.met).toMatchObject({ value: 217, reviewSeconds: 23, served: 10 });
    expect(current.core.miss).toMatchObject({ value: 218, served: 9 });
  });
  it("uses changed assumptions, not the default draft time or a hard-wired AP threshold", () => {
    const b = sample(mix3);
    const input = { ...ghostOptions(b, selected)[2], review_seconds: 120, active_seconds: 200 };
    const r = stressBreakpoints(b, input, 10)!;
    expect(r.passShare).toMatchObject({ proof: "certified", met: { value: 6667, reviewSeconds: 40 },
      miss: { value: 6666, reviewSeconds: 41 } });
    expect(r.core.met).toMatchObject({ value: 210, reviewSeconds: 30 });
    expect(r.controls.find(c => c.kind === "assist")?.trial).toMatchObject({ value: 200, reviewSeconds: 30 });
  });
  it("keeps the actual order and private IDs on observed cohorts; never fabricates a changed mix", () => {
    const observedCases = Array.from({ length: 10 }, (_, i) => ({ id: "sensitive-ID-" + i, source: "sensitive-source",
      route: i < 2 ? "exception" as const : "standard" as const }));
    const b = sample({ "ap-split": { observedCases, order: "observed" } });
    const r = report(b);
    expect(r.priority).toBeNull();
    expect(r.extra).toBeNull();
    expect(r.controls.every(c => !c.extra)).toBe(true);
    expect(r.core).toMatchObject({ proof: "certified", met: { value: 330 }, miss: {
      value: 331, witness: { classification: "standard", requiredSeconds: 60, remainingSeconds: 58 } } });
    expect(JSON.stringify(r)).not.toContain("sensitive-");
    expect(b.derived.routed?.spec?.cases).toEqual(observedCases);
  });
  it.each(["unknown","fail"] as const)("a %s exception authorization cannot be fixed by speed or review exemption", state => {
    const b = sample({ "ap-split": { holdGate: "signoff" }, [selected]: { gates: [{ id: "signoff", state }] } });
    const r = report(b, 2);
    expect(r.core.proof).toBe("blocked");
    expect(r.core.met).toBeNull();
    expect(r.controls.every(c => c.trial.served === 8 && (state === "fail" ? c.trial.rejected : c.trial.held) === 2)).toBe(true);
    expect(r.passShare?.proof).not.toBe("certified");
  });
  it("does not replace unrecorded capacity, disputed inputs, stale digests or invalid targets with a certificate", () => {
    const b = sample({ "ap-reviewer": { availableSeconds: null } });
    const input = ghostOptions(b, selected)[0];
    expect(report(b).core.proof).toBe("unknown");
    expect(report(sample({ "ap-reviewer": { provenance: { availableSeconds: "disputed" } } })).core.proof).not.toBe("certified");
    expect(stressBreakpoints(b,input,11)).toBeNull();
    b.derived.digest = "stale";
    expect(stressBreakpoints(b,input,10)).toBeNull();
    const stale = sample();
    stale.derived.digest = "old";
    expect(solveTarget(stale,input,8).status).toBe("invalid");
    const disputed = sample({ "ap-split": { provenance: { exceptionCases: "disputed" } } });
    expect(report(disputed).passShare?.proof).not.toBe("certified");
  });
  it("does not search every interior exemption when a complete observed mix fits with full review", () => {
    const observedCases = Array.from({ length: 10 }, (_, i) => ({ id: String(i),
      route: i < 2 ? "exception" as const : "standard" as const }));
    const r = report(sample({ "ap-split": { observedCases, order: "observed" } }));
    expect(r.passShare).toMatchObject({ proof: "tested", met: { value: 0, served: 10 }, miss: null });
    expect(r.passShare!.tested.length).toBeLessThanOrEqual(3);
  });
  it("enumerates the small three-case counterexample without certifying a partial-release objective", () => {
    const b = sample({ "ap-demand": { requestedUnits: 3 }, "ap-split": { standardCases: 2, exceptionCases: 1, order: "exception_first" },
      "ap-standard": { activeSeconds: 5 }, "ap-reviewer": { availableSeconds: 10 }, [selected]: { activeSeconds: 11 } });
    const constrained = projectProbe([...b.nodes, {
      ...b.nodes.find(n => n.id === "ap-clerk")!, id: "b", data: { family: "constraint", title: "B", resourceId: "b", availableSeconds: 0 },
    }, { ...b.nodes.find(n => n.id === selected)!, id: "stop",
      data: { family: "process", title: "Stop", resourceId: "b", activeSeconds: 1 } }],
    [...b.edges.map(e => e.source === selected ? { ...e, target: "stop" } : e),
      { ...b.edges.find(e => e.source === selected)!, source: "stop", id: "after-stop" }], 3);
    const option = ghostOptions(constrained,selected)[0];
    expect(constrained.derived.routedRun?.result.ledger.completed).toBe(2);
    expect(previewGhost(constrained,{ ...option, active_seconds: 10 })?.after.served).toBe(0);
    const cut = stressBreakpoints(constrained,option,1)!.core;
    expect(cut).toMatchObject({ proof: "tested", met: { value: 5, served: 1 }, miss: { value: 6, served: 0 }, omitted: 0 });
    expect(cut.tested).toHaveLength(10);
  });
  it("offers no exemption when the issuer requires human release", () => {
    const b = sample(mix3);
    const nodes = [...b.nodes, { ...b.nodes[0], id: "evidence", data: { family: "evidence" as const, title: "Limits",
      quote: "The issuer forbids machine release." } }];
    const guarded = projectProbe(nodes, b.edges, 10);
    expect(ghostOptions(guarded, selected)[2].auto_pass_bps).toBe(0);
    const r = report(guarded);
    expect(r.passShare?.proof).not.toBe("certified");
    expect(r.controls.find(c => c.kind === "assist")?.trial.reviewSeconds).toBe(90);
  });
  it("uses only bounded distinct trials for partial service and never extrapolates sampled neighbors", () => {
    const b = sample({ "ap-reviewer": { availableSeconds: 800 } });
    const input = ghostOptions(b,selected)[0];
    const result = solveTarget(b, input, 9);
    const cut = result.boundary!;
    expect(cut.proof).toBe("tested");
    expect(cut.tested).toContain(input.active_seconds);
    expect(cut.tested).toContain(1);
    expect(cut.tested).toContain(359);
    expect(cut.tested).toContain(cut.met!.value + 1);
    expect(cut.met!.served).toBeGreaterThanOrEqual(9);
    expect(cut.omitted + cut.tested.length).toBe(359);
    expect(result.trials).toBe(new Set(cut.tested).size);
    expect(result.trials).toBeLessThanOrEqual(24);
    expect(result.exhaustive).toBe(false);
    expect(previewGhost(b,{ ...input, active_seconds: result.activeSeconds! })?.after.served).toBe(result.served);
  });
  it("keeps no-hit and unknown distinct from impossible, and reports the actual displaced step", () => {
    const b = sample({ "ap-clerk": { availableSeconds: 120 } });
    const result = solveTarget(b,ghostOptions(b, selected)[0],10);
    expect(result).toMatchObject({ status: "none_tested", exhaustive: false,
      boundary: { proof: "tested", met: null, miss: { witness: { ordinal: 3, requiredSeconds: 60, remainingSeconds: 0 } } } });
    expect(result.trials).toBeLessThanOrEqual(24);
    expect(result.boundary?.reason).not.toMatch(/impossible|optimum/i);
  });
  it("conserves the exact order, authority and capacity of an alternative intake target", () => {
    const b = sample({ "ap-reviewer": { availableSeconds: 1300 }, "ap-clerk": { availableSeconds: 424 } });
    const i = ghostOptions(b,"ap-intake")[1];
    expect(solveTarget(b,i,10)).toMatchObject({ status: "met", activeSeconds: 36, boundary: { proof: "certified",
      met: { reviewSeconds: 6, poolUsedSeconds: 420 }, miss: { poolDemandSeconds: 430 } } });
  });
});
