import { afterEach, describe, expect, it, vi } from "vitest";
import ap from "../../../fixtures/studio/ap.axiom.json";
import { api, ApiError, type Branch } from "../../src/api/client";
import { projectProbe } from "../../src/domain/probe";
import { fromGraphPayload, type GraphPayload } from "../../src/domain/snapshot";
import { seedEdges, seedNodes } from "../../src/domain/seed";
import type { CardData } from "../../src/domain/types";
import { constraintChain, ghostOptions, previewGhost, solveTarget, type GhostInput } from "../../src/domain/synthesis";
import { verificationTax } from "../../src/engine/simulate.mjs";
import { useBlueprint } from "../../src/state/blueprint";

type Edits = Record<string, Partial<CardData>>;
const step = "ap-exception";
function sample(changes: Edits = {}, serial = false) {
  const source = serial ? { nodes: seedNodes, edges: seedEdges, requestedUnits: 6 }
    : fromGraphPayload(ap.graph as GraphPayload);
  const nodes = source.nodes.map((n) => ({ ...n, data: { ...n.data, ...changes[n.id] } }));
  return projectProbe(nodes, source.edges, source.requestedUnits);
}
const assist = () => ghostOptions(sample(), step)[2];
const guard = (): GhostInput => ({
  ...assist(), gross_savings_cents: 120, review_rate_cents_per_hour: 3600,
  auto_pass_bps: 7500, review_seconds: 90, escape_bps: 100, escaped_error_cents: 10000, automation_fee_cents: 20,
});

describe("exact verification exposure per attempted case", () => {
  it("separates auto-pass share, escape conditional probability, fees and variable review cost", () => {
    // 25% × 90 s × 1 cent/s + 75% × 1% × 10000 cents + 20 cents = 117.5 cents.
    expect(verificationTax(guard())).toMatchObject({
      reviewCents: "23", errorCents: "75", netCents: "3", status: "positive",
    });
    expect(verificationTax({ ...guard(), gross_savings_cents: 117 })).toMatchObject({
      netCents: "-1", status: "negative",
    });
    expect(verificationTax({ ...guard(), gross_savings_cents: 118, review_seconds: 92 }).status).toBe("even");
  });
  it("does not round a fractional loss to a false break-even", () => {
    expect(verificationTax({ ...guard(), gross_savings_cents: 0, automation_fee_cents: 0,
      auto_pass_bps: 10000, escaped_error_cents: 1, escape_bps: 1 })).toMatchObject({ status: "negative", netCents: "0" });
  });
  it("does not supply a guessed error rate, fee or cash rate from wages", () => {
    for (const field of ["gross_savings_cents", "review_rate_cents_per_hour", "escape_bps",
      "escaped_error_cents", "automation_fee_cents"]) {
      expect(verificationTax({ ...guard(), [field]: null })).toMatchObject({ status: "unknown", netCents: null });
    }
    expect(verificationTax({ ...guard(), review_rate_cents_per_hour: 0, escaped_error_cents: 0,
      automation_fee_cents: 0 }).netCents).toBe("120");
  });
  it("keeps exact money beyond Number precision and rejects invalid basis points", () => {
    expect(verificationTax({ ...guard(), gross_savings_cents: 0, review_seconds: 10_000_000,
      review_rate_cents_per_hour: 1e12, auto_pass_bps: 0, automation_fee_cents: 0 }).netCents).toBe("-2777777777777778");
    expect(() => verificationTax({ ...guard(), auto_pass_bps: 10001 })).toThrow();
    expect(() => verificationTax({ ...guard(), review_seconds: 2.5 })).toThrow();
  });
});

describe("three on-node assumptions become real, comparable models", () => {
  it("keeps the AP cohort, caps and parent unchanged and charges the real shared pool", () => {
    const b = sample();
    const before = JSON.stringify(b);
    const options = ghostOptions(b, step);
    expect(options.map((o) => o.kind)).toEqual(["standardize", "prefill", "assist"]);
    const all = options.map((i) => previewGhost(b, i)!);
    expect(all.map((g) => g.input.active_seconds)).toEqual([270, 216, 180]);
    expect(all.map((g) => g.reviewSeconds)).toEqual([0, 36, 23]);
    for (const g of all) {
      expect(g).toMatchObject({ before: { served: 9 }, after: { served: 10 },
        lift: 1, guard: "lift", currency: "CAD", replacedNodeIds: [step] });
      expect(g.preview.derived.routed?.spec?.cases).toEqual(b.derived.routed?.spec?.cases);
      expect(g.preview.derived.routed?.spec?.pools).toEqual(b.derived.routed?.spec?.pools);
      expect(g.preview.derived.routed?.spec?.order).toBe(b.derived.routed?.spec?.order);
      expect(g.preview.derived.routed?.spec?.gates).toEqual(b.derived.routed?.spec?.gates);
    }
    expect(all[0].addedNodeIds).toEqual([]);
    expect(all[2].tax?.status).toBe("unknown");
    expect(all[2].addedNodeIds).toEqual(["sx-review-1"]);
    expect(all[2].preview.nodes.at(-1)?.data).toMatchObject({ title: "Human draft review", activeSeconds: 23,
      resourceId: "reviewer", rateCentsPerHour: 3800, provenance: { activeSeconds: "assumed" } });
    expect(all[2].preview.edges.slice(-2).map((e) => e.id)).toEqual(["sx-in-1", "sx-pool-1"]);
    expect(all[2].preview.derived.routedRun?.result.ledger.pools.find((p) => p.id === "reviewer")?.usedSeconds).toBe(886);
    expect(JSON.stringify(b)).toBe(before);
  });
  it("preserves case IDs, order, gates and authority while removing the modified field's old quote", () => {
    const observedCases = Array.from({ length: 10 }, (_, i) => ({
      id: "id-" + (10-i), source: "private-line", route: i < 2 ? "exception" as const : "standard" as const,
    }));
    const gates = [{ id: "signoff", state: "unknown" as const, reviewer: "Controller", sourceId: "source-own" }];
    const b = sample({
      "ap-split": { observedCases, order: "observed", holdGate: "signoff" },
      [step]: { gates, fieldMeta: { activeSeconds: { claimId: "secret" }, unitCents: { unit: "cents" } },
        provenance: { activeSeconds: "observed" } },
    });
    const g = previewGhost(b, assist())!;
    expect(g.preview.derived.routedRun?.result.ledger.held).toBe(2);
    expect(g.preview.derived.routed?.spec?.cases).toEqual(b.derived.routed?.spec?.cases);
    const data = g.preview.nodes.find((n) => n.id === step)!.data;
    expect(data.gates).toEqual(gates);
    expect(data.provenance?.activeSeconds).toBe("assumed");
    expect(data.fieldMeta).toEqual({ unitCents: { unit: "cents" } });
  });
  it("never creates a second routed intake, and never promotes local speed to throughput", () => {
    const b = sample();
    const g = previewGhost(b, ghostOptions(b,"ap-intake")[2])!;
    expect(g.addedNodeIds).toEqual([]);
    expect(g.preview.derived.routed?.spec?.intake?.seconds).toBe(34);
    expect(g).toMatchObject({ guard: "local_only", lift: 0 });
    const full = sample({ "ap-reviewer": { availableSeconds: 2000 } });
    expect(previewGhost(full, assist())?.guard).toBe("local_only");
  });
  it("keeps unknown throughput unknown and labels regressions distinctly", () => {
    const b = sample({ "ap-reviewer": { availableSeconds: null } });
    expect(previewGhost(b, assist())).toMatchObject({ guard: "unknown", lift: null, after: { served: null } });
    expect(previewGhost(sample(), { ...assist(), review_seconds: 8000 })?.guard).toBe("regression");
  });
  it("preserves issuer prohibitions; no review bypass or fake evidence", () => {
    const b = sample({ "proof-evidence": { quote: "The issuer forbids machine release." } }, true);
    const options = ghostOptions(b, "print");
    expect(options[2].auto_pass_bps).toBe(0);
    expect(previewGhost(b, { ...options[2], auto_pass_bps: 1 })).toBeNull();
    expect(previewGhost(b, options[2])?.preview.nodes.find((n) => n.id === "print")?.data.gates)
      .toEqual(b.nodes.find((n) => n.id === "print")?.data.gates);
  });
  it("does not invent times or integer-rounded no-op inputs", () => {
    expect(ghostOptions(sample(), "ap-split")).toEqual([]);
    expect(ghostOptions(sample({ [step]: { activeSeconds: null } }), step)).toEqual([]);
    expect(ghostOptions(sample({ [step]: { activeSeconds: 1 } }), step)).toEqual([]);
    for (const active_seconds of [0, -1, 360, 1.2]) expect(previewGhost(sample(), { ...assist(), active_seconds })).toBeNull();
    expect(previewGhost(sample(), { ...assist(), review_seconds: 0 })).toBeNull();
    expect(previewGhost(sample(), { ...assist(), engine_version: "serial-week/1" })).toBeNull();
  });
  it("declines unsafe layout arithmetic and avoids already-used names and occupied positions", () => {
    const b = sample();
    const target = b.nodes.find((n) => n.id === step)!;
    target.position = { x: 1e25, y: 0 };
    expect(previewGhost(b, assist())).toBeNull();
    target.position = { x: 0, y: 0 };
    b.nodes[0] = { ...b.nodes[0], position: { x:130, y:210 } };
    b.edges[0] = { ...b.edges[0], id:"sx-in-1" };
    const g = previewGhost(b, assist())!;
    expect(g.addedNodeIds).toEqual(["sx-review-2"]);
    expect(g.preview.nodes.at(-1)?.position.y).toBeGreaterThanOrEqual(420);
  });
  it("rejects malformed recipe fields, unsupported raw verdicts and nonprintable owners", () => {
    for (const bad of [{ escape_bps: -1 }, { gross_savings_cents: 1.25 }, { fallback_owner: " " },
      { fallback_owner: "A\nB" }, { verdict: "won" }, { auto_pass_bps: null }]) {
      expect(previewGhost(sample(), { ...assist(), ...bad })).toBeNull();
    }
  });
  it("will not imply speedup when verification makes an unchanged weekly result slower", () => {
    const b = sample({ "ap-reviewer": { availableSeconds: 3000 } });
    const g = previewGhost(b, { ...assist(), review_seconds: 1000 })!;
    expect(g.lift).toBe(0);
    expect(g.guard).not.toBe("local_only");
  });
});

describe("deterministic target and actual constraint shifts", () => {
  it("solves serial models exactly for the smallest useful reduction and refuses invalid targets", () => {
    const b = sample({ "operator-pool": { availableSeconds: 2400 } },true);
    const i = ghostOptions(b, "print")[0];
    expect(solveTarget(b,i,6)).toMatchObject({ status: "met", activeSeconds: 400, served: 6, exhaustive: true });
    expect(solveTarget(b,i,3).status).toBe("already");
    expect(solveTarget(b,i,7).status).toBe("invalid");
    expect(solveTarget(b,i,1.1).status).toBe("invalid");
    expect(solveTarget(sample({ "operator-pool": { availableSeconds: null } }, true),i,6).status).toBe("unknown");
  });
  it("certifies the AP full-load threshold by replaying 330 and 331, without implying full enumeration", () => {
    const b = sample();
    const i = ghostOptions(b,step)[0];
    const result = solveTarget(b,i,10);
    expect(result).toMatchObject({ status: "met", served: 10, exhaustive: false });
    expect(result.trials).toBeLessThanOrEqual(24);
    expect(result.activeSeconds).toBe(330);
    expect(result.trials).toBe(2);
    expect(result.boundary).toMatchObject({
      axis: "active_seconds", proof: "certified", tested: [330, 331], omitted: 357,
      met: { value: 330, served: 10, poolDemandSeconds: 1140, poolUsedSeconds: 1140 },
      miss: { value: 331, served: 9, poolDemandSeconds: 1142, poolUsedSeconds: 811,
        witness: { ordinal: 10, disposition: "deferred", requiredSeconds: 331, remainingSeconds: 329, chargedSeconds: 60 } },
    });
    expect(previewGhost(b,{ ...i, active_seconds: result.activeSeconds! })?.after.served).toBe(10);
    expect(solveTarget(b,i,10)).toEqual(result);
    const blocked = sample({ "ap-clerk": { availableSeconds: 120 } });
    expect(solveTarget(blocked,i,10).status).toBe("none_tested");
  });
  it("marks only genuinely relieved constraints and shows uncertainty or exact fit honestly", () => {
    const b = sample({ "ap-clerk": { availableSeconds: 580 } });
    const after = previewGhost(b, assist())!.preview;
    expect(constraintChain(b,after)).toEqual([
      expect.objectContaining({ poolId:"reviewer", status:"fixed" }),
      expect.objectContaining({ poolId:"clerk", status:"active" }),
    ]);
    const exact = sample({ "ap-reviewer": { availableSeconds: 1200 } });
    expect(constraintChain(sample(),exact)[0].status).toBe("at_capacity");
    const missing = sample({ "ap-reviewer": { availableSeconds: null } });
    expect(constraintChain(sample(),missing)[0].status).toBe("unknown");
  });
});

const initial = useBlueprint.getState();
const get = useBlueprint.getState;
const input = () => ({ branchId: "br_truth", baseRev: 5, childId: "br_abcdef123456", name: "Reviewed", input: assist() });
function install() {
  const b = sample();
  useBlueprint.setState({ ...initial, branchId: "br_truth", rev: 5, saveState: "saved", blueprintId: "bp_1",
    graphVersion: 2, groundTruthBranchId: "br_truth", nodes: b.nodes, edges: b.edges, requestedUnits: 10 });
  const receipt = { branch_id: input().childId, base_rev: 0, parent_id: "br_truth", parent_rev: 5,
    synthesis: assist(), stale: false };
  vi.spyOn(api, "readSynthesis").mockResolvedValue(receipt);
  vi.spyOn(api, "readStudio").mockResolvedValue({ meta: null, ground_truth_branch_id: "br_truth" });
  vi.spyOn(api, "saveBranch").mockRejectedValue(new Error("must not PUT"));
  vi.spyOn(api, "listBlueprints").mockResolvedValue({ items: [] });
  vi.spyOn(api, "listLogs").mockResolvedValue({ items: [] });
  vi.spyOn(api, "listDrills").mockResolvedValue({ items: [] });
  vi.spyOn(api, "forkBranch").mockImplementation(async (key, request): Promise<Branch> =>
    ({ id: request.child_id, parent_id: key, parent_rev: request.base_rev, name: request.name, rev: 0,
      blueprint_id: "bp_1", graph: request.graph! }));
  return receipt;
}

afterEach(() => {
  vi.restoreAllMocks();
  useBlueprint.setState(initial);
  localStorage.clear();
});

describe("transactional acceptance and raw receipts", () => {
  it("accepts from the frozen parent into a rev-0 child, checks the receipt, and never writes the source", async () => {
    install();
    expect(await get().acceptGhost(input())).toBe(input().childId);
    expect(api.forkBranch).toHaveBeenCalledWith("br_truth", expect.objectContaining({
      child_id: input().childId, base_rev: 5, synthesis: assist(), graph: expect.objectContaining({ schema_version:2 }),
    }));
    expect(api.readSynthesis).toHaveBeenCalledWith(input().childId,0);
    expect(api.saveBranch).not.toHaveBeenCalled();
    expect(get().nodes.at(-1)?.id).toBe("sx-review-1");
  });
  it("rejects stale sessions, unsaved graphs, negative automation and false receipts", async () => {
    const r = install();
    expect(await get().acceptGhost({...input(), branchId: "other"})).toBeNull();
    expect(await get().acceptGhost({...input(), baseRev: 4})).toBeNull();
    expect(await get().acceptGhost({...input(), input: { ...guard(), gross_savings_cents: 50 } })).toBeNull();
    useBlueprint.setState({ saveState:"unsaved" });
    expect(await get().acceptGhost(input())).toBeNull();
    expect(api.forkBranch).not.toHaveBeenCalled();
    useBlueprint.setState({ saveState:"saved" });
    vi.mocked(api.readSynthesis).mockResolvedValueOnce({ ...r, stale: true });
    expect(await get().acceptGhost(input())).toBeNull();
    expect(get().branchId).toBe("br_truth");
  });
  it("allows an exact retry after lost response without new IDs or stale parent adoption", async () => {
    install();
    vi.mocked(api.forkBranch).mockRejectedValueOnce(new TypeError("lost response"));
    await expect(get().acceptGhost(input())).rejects.toThrow(/retry/i);
    expect(get().saveState).toBe("saved");
    expect(await get().acceptGhost(input())).toBe(input().childId);
    const calls = vi.mocked(api.forkBranch).mock.calls;
    expect(calls[0]).toEqual(calls[1]);
  });
  it("never switches to a child on revision conflict or after concurrently leaving the parent", async () => {
    const r = install();
    vi.mocked(api.forkBranch).mockRejectedValueOnce(new ApiError(409, "revision_conflict", "stale"));
    expect(await get().acceptGhost(input())).toBeNull();
    vi.mocked(api.readSynthesis).mockImplementationOnce(async () => {
      useBlueprint.setState({ branchId: "br_other" });
      return r;
    });
    expect(await get().acceptGhost(input())).toBeNull();
    expect(get().branchId).toBe("br_other");
  });
});
