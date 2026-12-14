import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createElement } from "react";
import { act, cleanup, fireEvent, render } from "@testing-library/react";
import { ActionPanel } from "../../src/panels/ActionPanel";
import { checkPrepared, composeOutward } from "../../src/domain/outwardEnvelope";
import { reviseConfidence } from "../../src/domain/studio";
import { FACT_IDS } from "../../src/domain/permittedFacts";
import ap from "../../../fixtures/studio/ap.axiom.json";
import { api, ApiError, type Branch } from "../../src/api/client";
import { getInlineControl, editInline } from "../../src/domain/inlineControl";
import { fromGraphPayload, type GraphPayload } from "../../src/domain/snapshot";
import { studioTemplate } from "../../src/domain/studioTemplates";
import { projectRouted } from "../../src/domain/routedProjection";
import { simulateRouted } from "../../src/engine/routed.mjs";
import { isPracticeOriginal, useBlueprint } from "../../src/state/blueprint";
import type { StudioMeta } from "../../src/domain/studio";

const get = useBlueprint.getState;
const initial = get();
const id = "ap-reviewer";
const graph = structuredClone(ap.graph) as GraphPayload;
const cases = Array.from({ length: 10 }, (_, i) => ({
  id: "private-invoice-" + (10 - i), route: i < 8 ? "standard" as const : "exception" as const,
  source: "private-row-" + i,
}));
const split = graph.nodes.find((n) => n.id === "ap-split")!;
Object.assign(split.data, { observedCases: cases, order: "observed" });
const pool = graph.nodes.find((n) => n.id === id)!;
pool.data.provenance = { availableSeconds: "observed" };
pool.data.fieldMeta = { availableSeconds: { claimId: "private-log", unit: "s" } };
const bp = { id: "bp_test", title: "Ground Truth", mode: "workflow" };
const root: Branch = { id: "br_truth", blueprint_id: bp.id, parent_id: null, parent_rev: null, rev: 5, name: "Baseline", graph };
const meta: StudioMeta = {
  staffing: ap.staffing, node_context: {}, lens: "owner_pl", shadow_work: [],
  domain_kpis: ap.domain_kpis as StudioMeta["domain_kpis"],
  confidence: { [id]: { availableSeconds: { kind: "quoted", source_id: "private-source", source_label: "private-title" } } },
};
const read = () => get().nodes.find((n) => n.id === id)!.data;
const run = () => simulateRouted(projectRouted(get().nodes, get().edges).spec!).ledger;
let child: Branch | null;
function install() {
  vi.spyOn(api, "readBlueprint").mockImplementation(async () => ({
    blueprint: bp, branches: child ? [root, child] : [root], sources: [], private_logs: 0,
  }));
  vi.spyOn(api, "readBranch").mockImplementation(async (key) => {
    if (key === root.id) return structuredClone(root);
    if (child && key === child.id) return child;
    throw new ApiError(404, "not_found", "Not found");
  });
  vi.spyOn(api, "readStudio").mockResolvedValue({ meta, ground_truth_branch_id: root.id });
  vi.spyOn(api, "saveBranch").mockImplementation(async (key, rev) => ({ id: key, rev: rev + 1 }));
  vi.spyOn(api, "forkBranch").mockImplementation(async (key, input) => {
    child = { ...root, id: input.child_id, rev: 0, name: input.name,
      graph: input.graph!, parent_id: key, parent_rev: input.base_rev };
    return child;
  });
  vi.spyOn(api, "listBlueprints").mockResolvedValue({ items: [] });
  vi.spyOn(api, "readIntent").mockResolvedValue({ intent: null, rev: null });
  vi.spyOn(api, "listDecisionRuns").mockResolvedValue({ items: [] });
  vi.spyOn(api, "listLogs").mockResolvedValue({ items: [] });
  vi.spyOn(api, "listDrills").mockResolvedValue({ items: [] });
}

beforeEach(() => {
  child = null;
  vi.useFakeTimers();
  install();
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.useRealTimers();
  useBlueprint.setState(initial);
  sessionStorage.clear();
  localStorage.clear();
});

describe("an immutable rehearsal is not observed ground truth", () => {
  beforeEach(async () => {
    const training = { ...root, graph: structuredClone(ap.graph) as GraphPayload };
    vi.mocked(api.readBranch).mockResolvedValue(training);
    vi.mocked(api.readStudio).mockResolvedValue({
      meta: { ...meta, practice: "ap-practice/1" }, practice_branch_id: root.id, ground_truth_branch_id: null,
    });
    expect(await get().openBlueprint(bp.id)).toBe(true);
  });

  it("never writes the original; preview, recovery, revert and explicit fork preserve its identity", async () => {
    expect(isPracticeOriginal(get())).toBe(true);
    expect(get().groundTruthBranchId).toBeNull();
    expect(get().practiceBranchId).toBe(root.id);
    get().updateNodeData(id, { availableSeconds: 0 });
    expect(read().availableSeconds).toBe(1140);
    get().beginInlineEdit("ap-exception");
    get().applyInlineEdit("ap-exception", 330);
    get().finishInlineEdit("ap-exception");
    expect(get().whatIf?.branchId).toBe(root.id);
    expect(run().completed).toBe(10);
    expect(get().leavePractice()).toBe(false);
    await expect(get().flushSave()).rejects.toThrow(/What-If/);
    expect(api.saveBranch).not.toHaveBeenCalled();
    useBlueprint.setState(initial);
    await get().hydrate();
    expect(get().whatIf?.branchId).toBe(root.id);
    get().revertWhatIf();
    expect(run().completed).toBe(9);
    get().applyQuickBar({ teamSize: 2 });
    await get().saveWhatIf("My rehearsal");
    expect(isPracticeOriginal(get())).toBe(false);
    expect(get().practiceBranchId).toBe(root.id);
    expect(get().studioMeta?.practice).toBe("ap-practice/1");
    expect(get().leavePractice()).toBe(false);
    get().updateNodeData(id, { availableSeconds: 1180 });
    await get().flushSave();
    expect(api.saveBranch).toHaveBeenCalledTimes(1);
    expect(api.saveBranch).toHaveBeenCalledWith(get().branchId, 0, expect.anything(), expect.stringMatching(/^[a-f0-9]{32}$/));
  });

  it("exits only the stable saved practice original; never deletes or clears another active project", () => {
    const remove = vi.spyOn(api, "deleteBlueprint");
    get().beginInlineEdit("ap-exception");
    expect(get().leavePractice()).toBe(false);
    get().cancelInlineEdit("ap-exception");
    useBlueprint.setState({ saveState: "conflict" });
    expect(get().leavePractice()).toBe(false);
    useBlueprint.setState({ saveState: "saved" });
    localStorage.setItem("axiom:blueprint", "bp_another");
    expect(get().leavePractice()).toBe(true);
    expect(localStorage.getItem("axiom:blueprint")).toBe("bp_another");
    expect(get().branchId).toBeNull();
    expect(get().studioMeta).toBeNull();
    expect(get().practiceBranchId).toBeNull();
    expect(get().nodes).toEqual([]);
    expect(get().leavePractice()).toBe(false);
    expect(remove).not.toHaveBeenCalled();
  });

  it("removes only the active pointer so the stored practice remains reopenable", async () => {
    expect(get().leavePractice()).toBe(true);
    expect(localStorage.getItem("axiom:blueprint")).toBeNull();
    vi.spyOn(api, "state").mockResolvedValue({
      blueprint: bp, branch: { ...root, graph: structuredClone(ap.graph) as GraphPayload }, sources: [], private_logs: 0,
    });
    useBlueprint.setState(initial);
    await get().hydrate();
    expect(get().hydrated).toBe(true);
    expect(get().blueprintId).toBeNull();
    expect(get().nodes).toEqual([]);
    expect(await get().openBlueprint(bp.id)).toBe(true);
    expect(isPracticeOriginal(get())).toBe(true);
    expect(run().completed).toBe(9);
  });
});

describe("bounded card controls", () => {
  it("allows only typed changes; observed volume and order stay locked", () => {
    const { nodes, edges } = fromGraphPayload(graph);
    expect(getInlineControl(nodes, edges, "ap-standard")).toMatchObject({
      kind: "processSeconds", value: 60, max: 86_400, min: 0, step: 1,
    });
    expect(getInlineControl(nodes, edges, "ap-outcome")).toBeNull();
    for (const target of ["ap-split", "ap-demand"]) {
      expect(getInlineControl(nodes, edges, target)?.lockReason).toMatch(/observed/i);
      expect(() => editInline(nodes, edges, target, 9)).toThrow();
    }
    for (const value of [86_401, NaN, 1.5, -2, Infinity]) {
      expect(() => editInline(nodes, edges, "ap-standard", value)).toThrow();
    }
    expect(editInline(nodes, edges, "ap-standard", 0).find((n) => n.id === "ap-standard")?.data.activeSeconds).toBe(0);
  });

  it("preserves unknown classifications, total demand and queue order when changing aggregate mix", () => {
    const { nodes, edges } = fromGraphPayload(structuredClone(ap.graph) as GraphPayload);
    const decision = nodes.find((node) => node.id === "ap-split")!;
    Object.assign(decision.data, { standardCases: 6, missingCases: 2, order: "exception_first" });
    expect(getInlineControl(nodes, edges, decision.id)).toMatchObject({ value: 2, max: 8 });
    expect(editInline(nodes, edges, decision.id, 5).find((n) => n.id === decision.id)?.data)
      .toMatchObject({ standardCases: 3, exceptionCases: 5, missingCases: 2, order: "exception_first" });
    expect(() => editInline(nodes, edges, decision.id, 9)).toThrow();
    expect(decision.data.standardCases).toBe(6);
  });

  it("never supplies zero for missing input", () => {
    const { nodes, edges } = fromGraphPayload(structuredClone(graph));
    nodes.find((n) => n.id === id)!.data.availableSeconds = null;
    expect(getInlineControl(nodes, edges, id)?.value).toBeNull();
  });

  it("matches the serial solver's tighter step-time ceiling rather than the database maximum", () => {
    const packet = studioTemplate({ template: "service", lens: "owner_pl", prompt: "" });
    const { nodes, edges } = fromGraphPayload(packet.graph);
    expect(getInlineControl(nodes, edges, "check")?.max).toBe(10_000_000);
    expect(() => editInline(nodes, edges, "check", 10_000_001)).toThrow();
    expect(getInlineControl(nodes, edges, "capacity")?.max).toBe(1_000_000_000);
  });

  it("preserves a newly confirmed observation without attributing a quote to it", () => {
    const { nodes } = fromGraphPayload(structuredClone(graph));
    const old = structuredClone(nodes);
    old.find((n) => n.id === split.id)!.data.observedCases = null;
    nodes.find((n) => n.id === split.id)!.data.provenance = { observedCases: "observed" };
    const next = reviseConfidence(old, nodes, { ...meta, confidence: {
      [split.id]: { observedCases: { kind: "missing" } },
    } });
    expect(next.nodes.find((n) => n.id === split.id)?.data.provenance?.observedCases).toBe("observed");
    expect(next.studioMeta.confidence[split.id].observedCases).toBeUndefined();
    const quoted = reviseConfidence(old, nodes, { ...meta, confidence: {
      [split.id]: { observedCases: { kind: "quoted", source_id: "earlier", source_label: "Earlier" } },
    } });
    expect(quoted.studioMeta.confidence[split.id].observedCases).toEqual({ kind: "base_rate", modified: true });
  });
});

describe("a local What-If on the immutable baseline", () => {
  beforeEach(async () => { expect(await get().openBlueprint(bp.id)).toBe(true); });

  it("focus alone is inert, any cancelled first edit restores the precise original", async () => {
    get().beginInlineEdit(id);
    get().finishInlineEdit(id);
    expect(get().whatIf).toBeNull();
    get().beginInlineEdit(id);
    get().applyInlineEdit(id, 42);
    get().beginInlineEdit(id);
    get().applyInlineEdit(id, 43);
    get().cancelInlineEdit(id);
    expect(get().whatIf).toBeNull();
    expect(get().history).toHaveLength(0);
    expect(read()).toEqual(pool.data);
    expect(get().saveState).toBe("saved");
    await vi.advanceTimersByTimeAsync(1_000);
    expect(api.saveBranch).not.toHaveBeenCalled();
    expect(api.forkBranch).not.toHaveBeenCalled();
  });

  it("recomputes live, removes inherited claims, coalesces drag history, restores exact quotes on undo", async () => {
    expect(run().completed).toBe(9);
    get().beginInlineEdit(id);
    for (const value of [1200, 1300, 1500]) get().applyInlineEdit(id, value);
    get().finishInlineEdit(id);
    expect(get().history).toHaveLength(1);
    expect(get().whatIf).toMatchObject({ status: "preview", modifiedNodeIds: [id] });
    expect(get().saveState).toBe("unsaved");
    expect(get().branchId).toBe(root.id);
    expect(get().rev).toBe(root.rev);
    expect(read().provenance?.availableSeconds).toBe("assumed");
    expect(read().fieldMeta?.availableSeconds?.claimId).toBeUndefined();
    expect(get().studioMeta?.confidence[id].availableSeconds).toEqual({ kind: "base_rate", modified: true });
    expect(run().completed).toBe(10);
    await expect(get().flushSave()).rejects.toThrow(/what-if/i);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(api.saveBranch).not.toHaveBeenCalled();
    expect(api.forkBranch).not.toHaveBeenCalled();
    get().undo();
    expect(read()).toEqual(pool.data);
    expect(get().studioMeta?.confidence[id]).toEqual(meta.confidence[id]);
    get().redo();
    expect(read().availableSeconds).toBe(1500);
    get().revertWhatIf();
    expect(get().whatIf).toBeNull();
    expect(read()).toEqual(pool.data);
    expect(run().completed).toBe(9);
    expect(get().future).toEqual([]);
  });

  it("restores source status per field, not per card or layer", () => {
    get().applyQuickBar({ teamSize: 2, priceCents: 12_500 });
    get().applyQuickBar({ teamSize: 1 });
    expect(read()).toEqual(pool.data);
    expect(get().whatIf?.modifiedNodeIds).toEqual(["ap-demand"]);
    expect(get().studioMeta?.confidence[id]).toEqual(meta.confidence[id]);
    expect(() => get().applyQuickBar({ volume: 20 })).toThrow();
    expect(get().requestedUnits).toBe(10);
  });

  it("never lets an unsaved preview become audit evidence, an outgoing payload, or a branch mutation", async () => {
    get().applyQuickBar({ teamSize: 2 });
    const source = vi.spyOn(api, "addSource");
    const deleted = vi.spyOn(api, "deleteBlueprint");
    get().updateNodeData(id, { title: "Sneaky edit" });
    get().deleteNode("ap-split");
    get().nudgeNode(id, 4, 9);
    await get().reloadSaved();
    await get().retrySave();
    expect(await get().forkCurrent("No")).toBeNull();
    expect(await get().openBlueprint("another")).toBe(false);
    expect(await get().deleteProject(bp.id)).toBe(false);
    await expect(get().addSource({ title: "No", text: "No" })).rejects.toThrow(/what-if/i);
    expect(source).not.toHaveBeenCalled();
    expect(deleted).not.toHaveBeenCalled();
    expect(api.saveBranch).not.toHaveBeenCalled();
    expect(api.forkBranch).not.toHaveBeenCalled();
    expect(get().nodes.find((node) => node.id === id)?.position).toEqual(pool.position);
    expect(get().nodes.find((node) => node.id === split.id)?.data.observedCases).toEqual(cases);
    expect(read()).toMatchObject({ availableSeconds: 2280, title: pool.data.title });
  });

  it("recovers only scoped edits after reload, without retaining any source or case text", async () => {
    get().applyQuickBar({ teamSize: 2, priceCents: 0 });
    expect(get().whatIf?.recoverable).toBe(true);
    expect(sessionStorage.length).toBeGreaterThan(0);
    expect(JSON.stringify(sessionStorage)).not.toContain("private-");
    useBlueprint.setState(initial);
    await get().hydrate();
    expect(get().whatIf?.status).toBe("preview");
    expect(read().availableSeconds).toBe(2280);
    expect(get().nodes.find((n) => n.id === "ap-demand")?.data.unitPriceCents).toBe(0);
    get().revertWhatIf();
    useBlueprint.setState(initial);
    await get().hydrate();
    expect(get().whatIf).toBeNull();
  });

  it("blocks even a previously open provider panel, print and markdown with a valid parent envelope", async () => {
    const invoke = vi.spyOn(api, "runAction").mockRejectedValue(new Error("Provider invoked"));
    const { container } = render(createElement(ActionPanel, { onClose: vi.fn() }));
    act(() => get().applyQuickBar({ teamSize: 2 }));
    fireEvent.change(container.querySelector("#deconstruct-topic")!, { target: { value: "Analyze cases" } });
    await act(async () => { fireEvent.click(container.querySelector("#run-deconstruct")!); });
    expect(invoke).not.toHaveBeenCalled();
    expect(container.textContent).toMatch(/what-if/i);
    for (const destination of ["print", "markdown"] as const) {
      const now = Date.now();
      const draft = (whatIf: boolean) => composeOutward({
        envelope: {
          envelope_id: "env", generation_id: "gen", blueprint_id: bp.id, branch_id: root.id,
          branch_revision: root.rev, destination, policy_revision: "policy",
          issued_at: new Date(now).toISOString(), expires_at: new Date(now + 5_000).toISOString(),
          sources: [], logs: [], blocked: [], reasons: {}, restricted: false,
          permitted_fact_ids: [...FACT_IDS], withheld_fact_ids: [], permitted_claim_ids: [], permitted_fingerprint: "fingerprint",
        },
        kind: "interview", destination, now,
        board: {
          title: bp.title, route: "individual", requestedUnits: get().requestedUnits, nodes: get().nodes,
          edges: get().edges, revision: get().rev, saved: get().saveState === "saved", whatIf,
          branchName: root.name, blueprintId: bp.id, branchId: root.id, selection: null,
          baseline: { side: null, unavailable: null },
        },
      });
      const ordinary = draft(false);
      if (!ordinary.ok) throw new Error("An ordinary v4 draft remains previewable.");
      expect(checkPrepared(ordinary.artifact, {
        blueprintId: bp.id, branchId: root.id, revision: root.rev, now, whatIf: !!get().whatIf,
      })?.code).toBe("revision_mismatch");
      expect(draft(!!get().whatIf)).toMatchObject({ ok: false, refusal: { code: "revision_mismatch" } });
    }
  });

  it("stays usable when tab storage is unavailable and never falls back to local storage", () => {
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => { throw new Error("Blocked"); });
    get().applyQuickBar({ teamSize: 2 });
    expect(get().whatIf?.recoverable).toBe(false);
    expect(run().completed).toBe(10);
    get().revertWhatIf();
    expect(run().completed).toBe(9);
  });

  it("recovers the exact retry identity on reload after an interrupted submission", async () => {
    get().applyQuickBar({ teamSize: 2 });
    vi.mocked(api.forkBranch).mockRejectedValueOnce(new Error("Interrupted"));
    await expect(get().saveWhatIf("Same trial")).rejects.toThrow();
    useBlueprint.setState(initial);
    await get().hydrate();
    expect(get().whatIf?.status).toBe("error");
    await get().saveWhatIf("Different trial");
    const calls = vi.mocked(api.forkBranch).mock.calls;
    expect(calls[1]).toEqual(calls[0]);
    expect(get().branchId).toBe(child!.id);
  });

  it("adopts an observation lock returned by a successful PUT before any further write", async () => {
    vi.mocked(api.readStudio).mockResolvedValue({ meta, ground_truth_branch_id: null });
    await get().openBlueprint(bp.id);
    vi.mocked(api.saveBranch).mockResolvedValueOnce({ id: root.id, rev: 6, ground_truth_branch_id: root.id });
    get().updateNodeData(id, { availableSeconds: 1270 });
    await get().flushSave();
    expect(get().groundTruthBranchId).toBe(root.id);
    expect(get().history).toEqual([]);
    get().applyQuickBar({ teamSize: 3 });
    expect(get().whatIf?.rev).toBe(6);
    await get().saveNow();
    expect(api.saveBranch).toHaveBeenCalledTimes(1);
  });

  it("does not retry a refused GT write when another tab locks the parent", async () => {
    vi.mocked(api.readStudio).mockResolvedValueOnce({ meta, ground_truth_branch_id: null });
    await get().openBlueprint(bp.id);
    vi.mocked(api.saveBranch).mockRejectedValueOnce(new ApiError(409, "ground_truth_locked", "Original locked"));
    get().updateNodeData(id, { availableSeconds: 1270 });
    await expect(get().flushSave()).rejects.toThrow("Original locked");
    expect(get().groundTruthBranchId).toBe(root.id);
    expect(get().saveState).toBe("conflict");
    await get().retrySave();
    expect(api.saveBranch).toHaveBeenCalledTimes(1);
    await get().reloadSaved();
    expect(read()).toEqual(pool.data);
  });

  it("discards a stale same-tab patch, including when an old backup reuses the same rev", async () => {
    get().applyQuickBar({ teamSize: 2 });
    useBlueprint.setState(initial);
    const moved = structuredClone(root);
    moved.graph.nodes.find((n) => n.id === id)!.data.availableSeconds = 2;
    vi.mocked(api.readBranch).mockResolvedValue(moved);
    await get().hydrate();
    expect(get().whatIf).toBeNull();
    expect(read().availableSeconds).toBe(2);
  });

  it.each([[[0, "price"]], [[0, "price", 4], [0, "price", 5]], [[2, "slider", 7]],
    [[0, "price", 123, "unrelated"]]])("refuses malformed or ambiguous draft edits %o", async (...edits) => {
    get().applyQuickBar({ teamSize: 2 });
    const key = sessionStorage.key(0)!;
    const saved = JSON.parse(sessionStorage.getItem(key)!);
    sessionStorage.setItem(key, JSON.stringify({ ...saved, edits }));
    useBlueprint.setState(initial);
    await get().hydrate();
    expect(get().whatIf).toBeNull();
    expect(get().nodes.find((n) => n.id === split.id)?.data.observedCases).toEqual(cases);
    expect(api.forkBranch).not.toHaveBeenCalled();
  });

  it.each([{rev:1},{name:"Other variant"}])("does not adopt a mismatched variant receipt %j", async patch => {
    get().applyQuickBar({ teamSize: 2 });
    vi.mocked(api.forkBranch).mockImplementationOnce(async (_id, input) => ({
      ...root, id: input.child_id, parent_id: root.id, parent_rev: root.rev, rev: 0, name: input.name, graph: input.graph!, ...patch,
    }));
    await expect(get().saveWhatIf()).rejects.toThrow();
    expect(get().branchId).toBe(root.id);
    expect(get().whatIf?.status).toBe("error");
    expect(read().availableSeconds).toBe(2280);
  });

  it("saves exactly one fork, pinned to original revision, with original ordered source rows", async () => {
    get().applyQuickBar({ teamSize: 2 });
    const saving = get().saveWhatIf("Extra reviewer");
    expect(() => get().applyQuickBar({ teamSize: 4 })).toThrow();
    await saving;
    expect(api.forkBranch).toHaveBeenCalledTimes(1);
    const [parentId, sent] = vi.mocked(api.forkBranch).mock.calls[0];
    expect(parentId).toBe(root.id);
    expect(sent.base_rev).toBe(root.rev);
    expect(sent.graph?.schema_version).toBe(2);
    expect(sent.graph?.nodes.find((n) => n.id === "ap-split")?.data.observedCases).toEqual(cases);
    expect(api.saveBranch).not.toHaveBeenCalled();
    expect(get().branchId).toBe(child!.id);
    expect(get().parentId).toBe(root.id);
    expect(get().whatIf).toBeNull();
    expect(get().history).toEqual([]);
    expect(pool.data.availableSeconds).toBe(1140);
  });

  it("freezes ambiguous saves and reuses the exact transaction identity on retry", async () => {
    get().applyQuickBar({ teamSize: 2 });
    vi.mocked(api.forkBranch).mockRejectedValueOnce(new Error("Lost response"));
    await expect(get().saveWhatIf("Trial")).rejects.toThrow();
    expect(get().whatIf?.status).toBe("error");
    expect(() => get().applyQuickBar({ teamSize: 3 })).toThrow();
    await get().saveWhatIf();
    const calls = vi.mocked(api.forkBranch).mock.calls;
    expect(calls[0]).toEqual(calls[1]);
    expect(api.saveBranch).not.toHaveBeenCalled();
  });

  it("retains the preview on conflict and never resolves by silently rebasing", async () => {
    get().applyQuickBar({ teamSize: 3 });
    vi.mocked(api.forkBranch).mockRejectedValueOnce(new ApiError(409, "revision_conflict", "Moved"));
    await expect(get().saveWhatIf()).rejects.toThrow();
    expect(get().whatIf?.error).toMatch(/moved|changed/i);
    expect(read().availableSeconds).toBe(3420);
    expect(get().branchId).toBe(root.id);
    get().revertWhatIf();
    expect(read().availableSeconds).toBe(1140);
  });

  it("keeps ordinary editable branches as normal one-save gestures, including Escape", async () => {
    const current = studioTemplate({ template: "service", lens: "owner_pl", prompt: "" });
    vi.mocked(api.readBranch).mockResolvedValue({ ...root, graph: current.graph });
    vi.mocked(api.readStudio).mockResolvedValue({ meta: current, ground_truth_branch_id: null });
    await get().openBlueprint(bp.id);
    const first = get().nodes.find((n) => n.id === "check")!.data.activeSeconds;
    get().beginInlineEdit("check");
    get().applyInlineEdit("check", 99);
    await vi.advanceTimersByTimeAsync(800);
    expect(api.saveBranch).not.toHaveBeenCalled();
    get().cancelInlineEdit("check");
    expect(get().nodes.find((n) => n.id === "check")!.data.activeSeconds).toBe(first);
    get().beginInlineEdit("check");
    get().applyInlineEdit("check", 101);
    get().applyInlineEdit("check", 102);
    get().finishInlineEdit("check");
    await vi.advanceTimersByTimeAsync(800);
    expect(get().history).toHaveLength(1);
    expect(api.saveBranch).toHaveBeenCalledTimes(1);
    expect(get().whatIf).toBeNull();
  });
});
