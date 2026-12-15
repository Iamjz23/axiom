import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { api, ApiError, type Branch } from "../../src/api/client";
import { studioTemplate } from "../../src/domain/studioTemplates";
import type { StudioMeta } from "../../src/domain/studio";
import { useBlueprint } from "../../src/state/blueprint";
import ap from "../../../fixtures/studio/ap.axiom.json";
import type { GraphPayload } from "../../src/domain/snapshot";
import { projectRouted } from "../../src/domain/routedProjection";
import { simulateRouted } from "../../src/engine/routed.mjs";

const get = useBlueprint.getState;
const initial = get();
const input = { template: "service", lens: "owner_pl", prompt: "" } as const;
const seed = studioTemplate(input);
const bp = { id: "bp_1", title: seed.title, mode: seed.mode };
const parent: Branch = { id: "br_main", name: "Baseline", blueprint_id: bp.id,
  parent_id: null, parent_rev: null, rev: 1, graph: seed.graph };
const child: Branch = { ...parent, id: "br_child", name: "Trial", parent_id: parent.id, parent_rev: 1 };
const meta: StudioMeta = { ...seed, confidence: {
  ...seed.confidence,
  demand: { ...seed.confidence.demand,
    unitPriceCents: { kind: "quoted", source_id: "src_1", source_label: "Rate card" } },
} };
const info = { meta, ground_truth_branch_id: null };

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  useBlueprint.setState(initial);
  localStorage.clear();
});

it("sends raw import text to strict validation and addresses a specific branch and revision", async () => {
  const calls: [string, RequestInit][] = [];
  vi.stubGlobal("fetch", async (path: string, options: RequestInit) => {
    calls.push([path, options]);
    return new Response("{}");
  });
  const raw = '{"version":1,"version":2}';
  await api.importStudio(raw);
  await api.readStudio("bp_1", "br_1", 14);
  await api.deleteBranch("br_1", 14);
  expect(calls[0]).toMatchObject(["/api/studio/import", { method: "POST", body: raw }]);
  expect(calls[1][0]).toEqual("/api/blueprints/bp_1/studio?branch_id=br_1&base_rev=14");
  expect(calls[2]).toMatchObject(["/api/branches/br_1?base_rev=14", { method: "DELETE" }]);
});

describe("Studio branch lifecycle", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.spyOn(api, "importStudio").mockResolvedValue({ blueprint: bp, branch_id: parent.id, rev: 1 });
    vi.spyOn(api, "readStudio").mockResolvedValue(info);
    vi.spyOn(api, "readBlueprint").mockResolvedValue({ blueprint: bp, branches: [parent, child], sources: [], private_logs: 0 });
    vi.spyOn(api, "readBranch").mockImplementation(async (id) => id === parent.id ? parent : child);
    vi.spyOn(api, "deleteBranch").mockResolvedValue({ deleted: true, parent_id: parent.id });
    vi.spyOn(api, "saveBranch").mockImplementation(async (id, rev) => ({ id, rev: rev + 1 }));
    vi.spyOn(api, "listBlueprints").mockResolvedValue({ items: [] });
    vi.spyOn(api, "readIntent").mockResolvedValue({ intent: null, rev: null });
    vi.spyOn(api, "listDecisionRuns").mockResolvedValue({ items: [] });
    vi.spyOn(api, "listLogs").mockResolvedValue({ items: [] });
    vi.spyOn(api, "listDrills").mockResolvedValue({ items: [] });
  });

  it("creates from a real template, saves one undoable change and keeps serial v2", async () => {
    await get().startStudio(input);
    expect(api.importStudio).toHaveBeenCalledWith(JSON.stringify(seed));
    expect(get().studioMeta).toEqual(meta);
    expect(get().branchId).toBe(parent.id);
    get().applyQuickBar({ volume: 12, teamSize: 3, priceCents: 123 });
    expect(get().requestedUnits).toBe(12);
    expect(get().history).toHaveLength(1);
    expect(get().studioMeta?.confidence.demand.unitPriceCents).toEqual({ kind: "base_rate", modified: true });
    expect(get().nodes[0].data.provenance?.unitPriceCents).toBe("assumed");
    await get().flushSave();
    expect(api.saveBranch).toHaveBeenCalledWith(parent.id, 1, expect.objectContaining({ schema_version: 2 }),
      expect.stringMatching(/^[a-f0-9]{32}$/));
    get().undo();
    expect(get().nodes[0].data.unitPriceCents).toBe(seed.graph.nodes[0].data.unitPriceCents);
    expect(get().studioMeta?.confidence.demand.unitPriceCents.kind).toBe("quoted");
    expect(get().requestedUnits).toBe(seed.graph.nodes[0].data.requestedUnits);
  });

  it("drops quoted confidence even before an inspector edit reaches disk", async () => {
    await get().startStudio(input);
    get().updateNodeData("demand", { unitPriceCents: null });
    expect(get().studioMeta?.confidence.demand.unitPriceCents).toEqual({ kind: "missing", modified: true });
    expect(get().nodes[0].data.provenance?.unitPriceCents).toBe("unknown");
  });

  it("does not leave the current board on validation failure or a failed dirty save", async () => {
    await get().startStudio(input);
    vi.mocked(api.importStudio).mockRejectedValueOnce(new Error("Invalid schema"));
    await expect(get().importStudio("bad file")).rejects.toThrow("Invalid schema");
    expect(get().branchId).toBe(parent.id);
    get().applyQuickBar({ volume: 91 });
    vi.mocked(api.saveBranch).mockRejectedValueOnce(new ApiError(409, "revision_conflict", "Moved"));
    await expect(get().importStudio("new file")).rejects.toThrow();
    expect(api.importStudio).toHaveBeenCalledTimes(2);
    expect(get().requestedUnits).toBe(91);
    expect(get().saveState).toBe("conflict");
  });

  it("blocks writes on immutable ground truth but permits edits on an explicitly opened child", async () => {
    vi.mocked(api.readStudio).mockResolvedValue({ meta, ground_truth_branch_id: parent.id });
    await get().startStudio(input);
    get().applyQuickBar({ volume: 12 });
    expect(get().whatIf?.modifiedNodeIds).toEqual(["demand"]);
    expect(get().requestedUnits).toBe(12);
    expect(api.saveBranch).not.toHaveBeenCalled();
    get().revertWhatIf();
    expect(get().requestedUnits).toBe(parent.graph.nodes[0].data.requestedUnits);
    get().updateNodeData("demand", { unitPriceCents: 9 });
    get().setRequestedUnits(10);
    get().nudgeNode("demand", 5, 0);
    await get().flushSave();
    expect(api.saveBranch).not.toHaveBeenCalled();
    expect(get().nodes[0]).toMatchObject(parent.graph.nodes[0]);
    expect(get().history).toEqual([]);
    await get().switchBranch(child.id);
    expect(api.readStudio).toHaveBeenLastCalledWith(bp.id, child.id, child.rev);
    get().applyQuickBar({ volume: 11 });
    await get().flushSave();
    expect(api.saveBranch).toHaveBeenCalledWith(child.id, 1, expect.objectContaining({ schema_version: 2 }),
      expect.stringMatching(/^[a-f0-9]{32}$/));
  });

  it("cannot undo across branches or re-use an old branch's quote status", async () => {
    await get().startStudio(input);
    get().applyQuickBar({ priceCents: 100 });
    vi.mocked(api.readStudio).mockResolvedValueOnce({ meta: null, ground_truth_branch_id: null });
    await get().switchBranch(child.id);
    expect(get().studioMeta).toBeNull();
    expect(get().history).toEqual([]);
    get().undo();
    expect(get().nodes[0].data.unitPriceCents).toBe(child.graph.nodes[0].data.unitPriceCents);
  });

  it("deletes only a saved child at the post-flush revision; restores the parent", async () => {
    await get().startStudio(input);
    await expect(get().deleteCurrentBranch()).rejects.toThrow();
    expect(api.deleteBranch).not.toHaveBeenCalled();
    await get().switchBranch(child.id);
    get().applyQuickBar({ volume: 41 });
    await get().deleteCurrentBranch();
    expect(api.deleteBranch).toHaveBeenCalledWith(child.id, 2);
    expect(get().branchId).toBe(parent.id);
    expect(get().history).toHaveLength(0);
    expect(localStorage.getItem("axiom:branch:bp_1")).toBe(parent.id);
  });

  it("does not remove a refused branch, even after a concurrent server revision", async () => {
    await get().startStudio(input);
    await get().switchBranch(child.id);
    vi.mocked(api.deleteBranch).mockRejectedValueOnce(new ApiError(409, "revision_conflict", "Moved"));
    await expect(get().deleteCurrentBranch()).rejects.toThrow("Moved");
    expect(get().branchId).toBe(child.id);
    expect(get().branches.some((b) => b.id === child.id)).toBeTruthy();
  });

  it("does not apply a delayed metadata response to another branch", async () => {
    await get().startStudio(input);
    let resolve!: (value: typeof info) => void;
    vi.mocked(api.readStudio).mockImplementationOnce(() => new Promise((done) => { resolve = done; }));
    const pending = get().refreshStudio();
    await get().switchBranch(child.id);
    resolve({ ...info, meta: { ...meta, lens: "role_mastery" } });
    await pending;
    expect(get().studioMeta?.lens).toBe(meta.lens);
    expect(get().branchId).toBe(child.id);
  });

  it("does not delete after a late edit while checking the parent", async () => {
    await get().startStudio(input);
    await get().switchBranch(child.id);
    vi.mocked(api.readBranch).mockImplementationOnce(async () => {
      get().applyQuickBar({ volume: 14 });
      return parent;
    });
    await expect(get().deleteCurrentBranch()).rejects.toThrow(/changed/);
    expect(api.deleteBranch).not.toHaveBeenCalled();
    expect(get().requestedUnits).toBe(14);
  });

  it("a late retry response after moving to a new branch cannot change its revision", async () => {
    await get().startStudio(input);
    get().applyQuickBar({ volume: 14 });
    let resolve!: (value: { id: string; rev: number }) => void;
    vi.mocked(api.saveBranch).mockRejectedValueOnce(new TypeError("Lost reply"))
      .mockImplementationOnce(() => new Promise((done) => { resolve = done; }));
    await get().saveNow();
    const pending = get().retrySave();
    await vi.advanceTimersByTimeAsync(15_001);
    await pending;
    expect(get().saveUnconfirmed).toBe(true);
    await get().reloadSaved();
    await get().switchBranch(child.id);
    resolve({ id: parent.id, rev: 2 });
    await vi.advanceTimersByTimeAsync(0);
    expect(get().rev).toBe(child.rev);
    expect(get().branchId).toBe(child.id);
  });

  it("does not switch to a late fork if the user already moved away", async () => {
    await get().startStudio(input);
    vi.spyOn(api, "forkBranch").mockImplementation(async () => {
      await get().switchBranch(child.id);
      return { ...child, id: "br_late" };
    });
    const result = await get().forkCurrent("Other experiment");
    expect(result).toBeNull();
    expect(get().branchId).toBe(child.id);
  });

  it("does not preserve deleted cards' confidence by ID", async () => {
    await get().startStudio(input);
    get().deleteNode("check");
    expect(get().studioMeta?.confidence.check).toBeUndefined();
    get().undo();
    expect(get().studioMeta?.confidence.check).toEqual(meta.confidence.check);
  });

  it("forks the exact server-owned observed cohort, preserving case order, IDs and sources on save", async () => {
    const graph = structuredClone(ap.graph) as GraphPayload;
    const decision = graph.nodes.find((node) => node.data.family === "decision")!;
    const cases = Array.from({ length: 10 }, (_, i) => ({
      id: "invoice-" + (10 - i), route: i === 1 || i === 3 ? "exception" as const : "standard" as const,
      source: "row " + (i + 1),
    }));
    decision.data.order = "observed";
    decision.data.observedCases = cases;
    const root = { ...parent, graph };
    let variant = { ...child, graph, rev: 0, name: "What-If" };
    vi.mocked(api.readBranch).mockImplementation(async (id) => id === root.id ? root : variant);
    vi.mocked(api.readStudio).mockResolvedValue({
      ground_truth_branch_id: root.id,
      meta: { ...meta, staffing: ap.staffing, confidence: { [decision.id]: {
        observedCases: { kind: "quoted", source_id: "src_trace", source_label: "Observed trace" },
      } } },
    });
    const fork = vi.spyOn(api, "forkBranch").mockImplementation(async (_id, payload) => {
      variant = { ...variant, id: payload.child_id };
      return variant;
    });
    // The server returns a validated graph and a sanitized source reference.
    await get().openBlueprint(bp.id);
    expect(get().groundTruthBranchId).toBe(root.id);
    expect(await get().forkCurrent("What-If")).toBe(variant.id);
    expect(fork.mock.calls[0][1]).not.toHaveProperty("graph");
    expect(() => get().applyQuickBar({ volume: 8 })).toThrow(/observed/);
    get().applyQuickBar({ teamSize: 2 });
    const projected = projectRouted(get().nodes, get().edges);
    expect(projected.diagnostics).toEqual([]);
    expect(simulateRouted(projected.spec!).ledger.completed).toBe(10);
    await get().flushSave();
    const saved = vi.mocked(api.saveBranch).mock.calls[0];
    expect(saved[0]).toBe(variant.id);
    expect(saved[2].nodes.find((node) => node.id === decision.id)?.data)
      .toMatchObject({ order: "observed", observedCases: cases });
    expect(root.graph.nodes.find((node) => node.id === "ap-reviewer")?.data.availableSeconds).toBe(1140);
  });
});
