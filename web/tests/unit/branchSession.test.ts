// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { api, ApiError, type Branch } from "../../src/api/client";
import { studioTemplate } from "../../src/domain/studioTemplates";
import { useBlueprint } from "../../src/state/blueprint";

const get = useBlueprint.getState;
const initial = get();
const seed = studioTemplate({ template: "service", lens: "owner_pl", prompt: "" });
const bp = { id: "bp_session", title: seed.title, mode: seed.mode };
const parent: Branch = { id: "br_main", blueprint_id: bp.id, name: "Baseline", rev: 2,
  graph: seed.graph, parent_id: null, parent_rev: null };
const info = { meta: { ...seed, confidence: { ...seed.confidence, demand: { ...seed.confidence.demand,
  unitPriceCents: { kind: "quoted" as const, source_label: "Source", source_id: "private" } } } },
  ground_truth_branch_id: null };
const edit = (value = 111) => get().updateNodeData("demand",{ unitPriceCents: value });
const value = () => get().nodes.find(n => n.id === "demand")!.data.unitPriceCents;
const conflict = (rev: number) => new ApiError(409, "revision_conflict","Moved", { details: { current_rev: rev } });
const writes = () => vi.mocked(api.saveBranch).mock.calls;
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(yes => { resolve = yes; });
  return { promise, resolve };
}

beforeEach(async () => {
  vi.useFakeTimers();
  vi.spyOn(api,"readBlueprint").mockResolvedValue({ blueprint: bp, branches: [parent], sources: [], private_logs: 0 });
  vi.spyOn(api,"readStudio").mockResolvedValue(info);
  vi.spyOn(api,"readBranch").mockResolvedValue(parent);
  vi.spyOn(api,"saveBranch").mockImplementation(async (id,rev) => ({ id, rev: rev+1 }));
  vi.spyOn(api,"forkBranch").mockImplementation(async (id,input) => ({
    ...parent, id: input.child_id, rev: 0, parent_id: id, parent_rev: input.base_rev, name: input.name,
    graph: input.graph ?? parent.graph,
  }));
  vi.spyOn(api,"readIntent").mockResolvedValue({ intent: null, rev: null });
  vi.spyOn(api,"listBlueprints").mockResolvedValue({ items: [] });
  vi.spyOn(api,"listDecisionRuns").mockResolvedValue({ items: [] });
  vi.spyOn(api,"listLogs").mockResolvedValue({ items: [] });
  vi.spyOn(api,"listDrills").mockResolvedValue({ items: [] });
  await get().openBlueprint(bp.id);
  vi.mocked(api.readBranch).mockClear();
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  useBlueprint.setState(initial);
  localStorage.clear();
});

describe("one exact save command, even under lost acknowledgments", () => {
  it("carries the acknowledged parent revision into a sibling fork and leaves unrelated branches alone", async () => {
    const sibling = { id: "br_other", parent_id: parent.id, name: "Other", rev: 8 };
    useBlueprint.setState({ branches: [parent, sibling] });
    const ack = deferred<{id:string;rev:number}>();
    vi.mocked(api.saveBranch).mockReturnValueOnce(ack.promise);
    edit();
    const pending = get().forkFrom(parent.id, "Recompute this");
    await vi.advanceTimersByTimeAsync(2);
    expect(get().branches).toEqual([parent, sibling]);
    expect(api.forkBranch).not.toHaveBeenCalled();
    ack.resolve({ id: parent.id, rev: 3 });
    const child = await pending;
    expect(child).toBeTruthy();
    expect(get().branchId).toBe(child);
    expect(get().branches.find(b => b.id === parent.id)?.rev).toBe(3);
    expect(get().branches.find(b => b.id === sibling.id)).toEqual(sibling);
    expect(get().branches.find(b => b.id === child)?.rev).toBe(0);
    expect(api.forkBranch).toHaveBeenCalledWith(parent.id, expect.objectContaining({ base_rev: 3 }));
  });
  it("does not publish a newer baseline revision on an unconfirmed write", async () => {
    vi.mocked(api.saveBranch).mockRejectedValueOnce(new TypeError("lost"));
    edit();
    await get().saveNow();
    expect(get().branches[0].rev).toBe(2);
    vi.mocked(api.saveBranch).mockResolvedValueOnce({ id: parent.id, rev: 3, replayed: true });
    await get().retrySave();
    expect(get().branches[0].rev).toBe(3);
  });
  it("keeps a legacy PUT unchanged and carries a separate command ID when supplied", async () => {
    vi.mocked(api.saveBranch).mockRestore();
    const calls: Record<string,unknown>[] = [];
    vi.stubGlobal("fetch",async (_path: string, options: RequestInit) => {
      calls.push(JSON.parse(options.body as string)); return new Response("{}");
    });
    const token = "f".repeat(32);
    await api.saveBranch(parent.id,2,parent.graph);
    await api.saveBranch(parent.id,2,parent.graph,token);
    expect(calls).toEqual([{base_rev:2,graph:parent.graph},{base_rev:2,graph:parent.graph,command_id:token}]);
  });
  it("does not silently adopt the other tab's revision after a network error", async () => {
    vi.mocked(api.saveBranch).mockRejectedValueOnce(new TypeError("lost")).mockRejectedValueOnce(conflict(4));
    vi.mocked(api.readBranch).mockResolvedValue({ ...parent, rev: 4 });
    edit();
    await get().saveNow();
    await get().retrySave();
    expect(writes().map(w=>w[1])).toEqual([2,2]);
    expect(writes()[0][3]).toMatch(/^[a-f0-9]{32}$/);
    expect(writes()[1]).toEqual(writes()[0]);
    expect(api.readBranch).not.toHaveBeenCalled();
    expect(get()).toMatchObject({ rev: 2, saveState:"conflict", conflictRev:4, saveUnconfirmed:false });
    await get().retrySave();
    expect(writes()).toHaveLength(2);
    vi.mocked(api.saveBranch).mockRejectedValueOnce(conflict(5));
    await get().retrySave("replace");
    expect(writes()[2][1]).toBe(4);
    expect(writes()[2][3]).not.toBe(writes()[1][3]);
    expect(get()).toMatchObject({ rev:2, conflictRev:5 });
    await get().retrySave("replace");
    expect(writes()[3][1]).toBe(5);
    expect(get()).toMatchObject({ rev:6, saveState:"saved", conflictRev:null });
    expect(value()).toBe(111);
  });
  it("acknowledges the exact old payload first, then writes an edit made meanwhile as a new revision", async () => {
    vi.mocked(api.saveBranch).mockRejectedValueOnce(new ApiError(503,"unavailable","Offline"))
      .mockResolvedValueOnce({id:parent.id,rev:3,replayed:true});
    edit(); await get().saveNow();
    expect(get().saveUnconfirmed).toBe(true);
    edit(222);
    await vi.advanceTimersByTimeAsync(1000);
    expect(writes()).toHaveLength(1);
    await get().retrySave();
    expect(writes()).toHaveLength(3);
    expect(writes()[1]).toEqual(writes()[0]);
    expect(writes()[2][3]).not.toBe(writes()[0][3]);
    expect(writes()[2][1]).toBe(3);
    expect(writes()[2][2].nodes.find(n=>n.id==="demand")!.data.unitPriceCents).toBe(222);
    expect(get()).toMatchObject({ rev:4, saveState:"saved", saveUnconfirmed:false });
    expect(get().studioMeta?.confidence.demand.unitPriceCents).toEqual({kind:"base_rate",modified:true});
  });
  it("does not lose Undo back to the saved graph during the first in-flight save", async () => {
    const pending = deferred<{id:string;rev:number}>();
    vi.mocked(api.saveBranch).mockReturnValueOnce(pending.promise);
    const original = value();
    edit();
    const flushing = get().flushSave();
    await vi.advanceTimersByTimeAsync(5);
    get().undo();
    await vi.advanceTimersByTimeAsync(600);
    expect(get().saveState).not.toBe("saved");
    pending.resolve({id:parent.id,rev:3});
    await flushing;
    expect(writes().map(w=>w[1])).toEqual([2,3]);
    expect(value()).toBe(original);
    expect(get().studioMeta?.confidence.demand.unitPriceCents.kind).toBe("quoted");
  });
  it("fences the first PUT, no outbound or navigation; a late completion cannot advance it", async () => {
    const pending = deferred<{id:string;rev:number}>();
    vi.mocked(api.saveBranch).mockReturnValueOnce(pending.promise);
    edit();
    const send = vi.fn();
    const flushing = get().flushSave().then(send, () => "blocked");
    const nav = get().openBlueprint("another");
    await vi.advanceTimersByTimeAsync(15_001);
    expect(get()).toMatchObject({ rev:2, saveState:"error", saveUnconfirmed:true });
    expect(await flushing).toBe("blocked");
    expect(await nav).toBe(false);
    expect(send).not.toHaveBeenCalled();
    pending.resolve({id:parent.id,rev:3});
    await vi.advanceTimersByTimeAsync(0);
    expect(get().rev).toBe(2);
    await get().retrySave();
    expect(writes()[0]).toEqual(writes()[1]);
    expect(get().rev).toBe(3);
  });
  it.each([{id:"br_else",rev:3},{id:parent.id,rev:9},{id:parent.id,rev:3,ground_truth_branch_id:"other"}])(
    "does not accept wrong branch, revision or lock acknowledgment %j", async ack => {
      vi.mocked(api.saveBranch).mockResolvedValueOnce(ack);
      edit();
      await expect(get().flushSave()).rejects.toThrow();
      expect(get()).toMatchObject({rev:2,saveUnconfirmed:true});
    });
  it.each(["ground_truth_locked", "practice_baseline_locked", "save_command_conflict"])(
    "never offers an overwrite for %s, even with a misleading current revision", async code => {
      vi.mocked(api.saveBranch).mockRejectedValueOnce(new ApiError(409,code,"Locked",{details:{current_rev:8}}));
      edit(); await get().saveNow();
      expect(get()).toMatchObject({ conflictRev:null, saveState:"conflict", saveUnconfirmed:false });
      await get().retrySave("replace");
      expect(writes()).toHaveLength(1);
      expect(await get().forkCurrent("Late")).toBeNull();
      expect(api.forkBranch).not.toHaveBeenCalled();
    });
  it("retains the draft and conflict on failed reload, foreign identity or late local edit",async () => {
    vi.mocked(api.saveBranch).mockRejectedValueOnce(conflict(4));
    edit(); await get().saveNow();
    vi.mocked(api.readBranch).mockRejectedValueOnce(new Error("Offline"))
      .mockResolvedValueOnce({...parent,blueprint_id:"elsewhere",rev:4})
      .mockImplementationOnce(async()=>{ edit(777); return {...parent,rev:4}; });
    await get().reloadSaved();
    expect(get()).toMatchObject({saveState:"conflict",conflictRev:4});
    await get().reloadSaved();
    expect(value()).toBe(111);
    await get().reloadSaved();
    expect(value()).toBe(777);
    expect(get().rev).toBe(2);
  });
  it("replays a submitted command only to confirm its own newly locked GT receipt", async () => {
    edit();
    vi.mocked(api.saveBranch).mockRejectedValueOnce(new TypeError("Connection closed"))
      .mockResolvedValueOnce({id:parent.id,rev:3,ground_truth_branch_id:parent.id,replayed:true});
    await get().saveNow();
    // Metadata refresh saw the lock before the interrupted command was confirmed.
    vi.mocked(api.readStudio).mockResolvedValueOnce({...info,ground_truth_branch_id:parent.id});
    await get().refreshStudio();
    await get().saveNow();
    expect(writes()).toHaveLength(1);
    await get().retrySave();
    expect(writes()).toHaveLength(2);
    expect(writes()[1]).toEqual(writes()[0]);
    expect(get()).toMatchObject({ rev:3, saveState:"saved", saveUnconfirmed:false, groundTruthBranchId:parent.id, history:[] });
    await get().retrySave();
    expect(writes()).toHaveLength(2);
  });
  it("never changes the replacement target after a lost response, even with later user input", async () => {
    edit();
    vi.mocked(api.saveBranch).mockRejectedValueOnce(conflict(5)).mockRejectedValueOnce(new TypeError("Offline"))
      .mockResolvedValueOnce({id:parent.id,rev:6,replayed:true});
    await get().saveNow();
    await get().retrySave("replace");
    expect(get()).toMatchObject({ rev:2, saveState:"error", saveUnconfirmed:true });
    edit(333);
    await get().retrySave();
    expect(writes()[1]).toEqual(writes()[2]);
    expect(writes().map(w => w[1])).toEqual([2,5,5,6]);
    expect(get()).toMatchObject({ rev:7, saveState:"saved", saveUnconfirmed:false });
  });
});

describe("creating a project is not a save of the selected branch", () => {
  it("reports a refused target without parking the already-saved board", async () => {
    vi.spyOn(api,"createBlueprint").mockRejectedValueOnce(new ApiError(409,"refused","Target refused"));
    await get().startSeed("blank", "New topic");
    expect(get()).toMatchObject({branchId:parent.id,blueprintId:bp.id,rev:2,saveState:"saved",
      saveError:"Target refused",saveUnconfirmed:false,conflictRev:null});
    expect(writes()).toHaveLength(0);
  });
  it("cannot replace a real conflict with an unrelated creation failure", async () => {
    vi.spyOn(api,"createBlueprint").mockImplementationOnce(async () => {
      edit(123);
      vi.mocked(api.saveBranch).mockRejectedValueOnce(conflict(7));
      await get().saveNow();
      throw new Error("Target refused");
    });
    await get().startSeed("blank", "New topic");
    expect(value()).toBe(123);
    expect(get()).toMatchObject({branchId:parent.id,saveState:"conflict",conflictRev:7,saveError:"Moved"});
  });
  it("does not mark a different session when a late creation fails", async () => {
    vi.spyOn(api,"createBlueprint").mockImplementationOnce(async () => {
      await get().forkCurrent("Later");
      throw new Error("Target refused");
    });
    await get().startSeed("blank", "New topic");
    expect(get()).toMatchObject({branchName:"Later",rev:0,saveState:"saved",saveError:null});
  });
});

describe("server-validated fork recovery", () => {
  it("fences a hung fork and replays the same identity; the delayed receipt cannot navigate", async () => {
    const late = deferred<Branch>();
    vi.mocked(api.forkBranch).mockReturnValueOnce(late.promise);
    const selection = get().forkCurrent("Bounded");
    await vi.advanceTimersByTimeAsync(15_001);
    const id = await selection;
    const calls = vi.mocked(api.forkBranch).mock.calls;
    expect(calls).toHaveLength(2);
    expect(calls[1]).toEqual(calls[0]);
    expect(id).toBe(calls[0][1].child_id);
    late.resolve(parent);
    await vi.advanceTimersByTimeAsync(0);
    expect(get().branchId).toBe(id);
  });
  it("preserves a single child key across two failed responses and a manual retry",async () => {
    vi.mocked(api.forkBranch).mockRejectedValueOnce(new TypeError("lost"))
      .mockRejectedValueOnce(new ApiError(503,"unavailable","lost"));
    expect(await get().forkCurrent("Duplicate")).toBeNull();
    const id = await get().forkCurrent("Duplicate");
    const calls = vi.mocked(api.forkBranch).mock.calls;
    expect(calls).toHaveLength(3);
    expect(calls[0]).toEqual(calls[1]);
    expect(calls[0]).toEqual(calls[2]);
    expect(id).toBe(calls[0][1].child_id);
  });
  it("does not silently fork a newer revision of the selected parent from another tab",async () => {
    vi.mocked(api.readBranch).mockResolvedValueOnce({...parent,rev:12});
    await get().forkFrom(parent.id,"Changed since viewing");
    expect(api.forkBranch).toHaveBeenCalledWith(parent.id,expect.objectContaining({base_rev:2}));
    expect(api.readBranch).not.toHaveBeenCalled();
  });
  it("sends the identical POST once more after transport failure, not a read by ID",async () => {
    vi.mocked(api.forkBranch).mockRejectedValueOnce(new TypeError("lost"));
    const id = await get().forkCurrent("New");
    const calls=vi.mocked(api.forkBranch).mock.calls;
    expect(calls).toHaveLength(2);
    expect(calls[0]).toEqual(calls[1]);
    expect(id).toBe(calls[0][1].child_id);
    expect(get().branchId).toBe(id);
    expect(api.readBranch).not.toHaveBeenCalled();
  });
  it("refuses a 409; a GET by ID alone cannot prove the requested graph, lineage or authority",async () => {
    vi.mocked(api.forkBranch).mockRejectedValueOnce(new ApiError(409,"exists","Different graph"));
    vi.mocked(api.readBranch).mockImplementation(async id => ({...parent,id,parent_id:parent.id,parent_rev:2,rev:0}));
    expect(await get().forkCurrent("New")).toBeNull();
    expect(api.forkBranch).toHaveBeenCalledTimes(1);
    expect(api.readBranch).not.toHaveBeenCalled();
    expect(get()).toMatchObject({branchId:parent.id,rev:2,saveState:"saved"});
  });
  it.each([{id:"other"},{parent_rev:4},{rev:2},{name:"wrong"},{blueprint_id:"else"}])(
    "does not switch on mismatched receipt %j", async patch => {
      vi.mocked(api.forkBranch).mockImplementationOnce(async (id, input) => ({
        ...parent, id:input.child_id, parent_id:id,parent_rev:2, name:input.name, rev:0,...patch,
      }));
      expect(await get().forkCurrent("New")).toBeNull();
      expect(get().branchId).toBe(parent.id);
      expect(api.readBranch).not.toHaveBeenCalled();
    });
});
