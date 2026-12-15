// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../../src/api/client", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../src/api/client")>();
  return {
    ...actual,
    api: {
      ...actual.api,
      createBlueprint: vi.fn(),
      addSource: vi.fn(),
      readIntent: vi.fn(),
      saveIntent: vi.fn(),
      listSources: vi.fn(),
      listBlueprints: vi.fn(),
    },
  };
});

import { api, ApiError } from "../../src/api/client";
import {
  startModeOf,
  startModeOfBoard,
  type IntentFields,
} from "../../src/domain/intent";
import { useBlueprint } from "../../src/state/blueprint";
import { PENDING_SOURCE_NOTICE, pendingStateFor, pendingSourceKey } from "../../src/state/pendingSource";

const pasted = (source: Parameters<typeof api.addSource>[1]) => ({
  ...source, id:source.source_id, version:1,
}) as never;

const FIELDS: IntentFields = {
  path: "role",
  decision: "Hold or release?",
  decision_owner: "Desk lead",
  evidence: [],
  day_end_artifact: "A rule",
  // The hostile value: what a free radio could have sent for a pasted source.
  start_mode: "sample",
  pack_id: null,
  source_id: null,
};

function reset() {
  localStorage.clear();
  vi.mocked(api.createBlueprint).mockReset();
  vi.mocked(api.addSource).mockReset();
  vi.mocked(api.readIntent).mockReset();
  vi.mocked(api.saveIntent).mockReset();
  vi.mocked(api.listSources).mockReset().mockResolvedValue({ items: [] } as never);
  vi.mocked(api.listBlueprints).mockReset().mockResolvedValue({ items: [] } as never);
  vi.mocked(api.createBlueprint).mockResolvedValue({
    blueprint: { id: "bp-1", title: "x" },
    branch_id: "br-1",
    rev: 0,
  } as never);
  useBlueprint.setState({
    blueprintId: null,
    saveState: "idle",
    pendingSource: null,
    sourceNotice: null,
    intent: null,
    intentRev: null,
  });
}

describe("UX-01 start_mode is derived from the start action", () => {
  it("maps each start action to one mode", () => {
    expect(startModeOf({ kind: "pack" })).toBe("sample");
    expect(startModeOf({ kind: "seed", seed: "shelf" })).toBe("sample");
    expect(startModeOf({ kind: "source" })).toBe("private");
    expect(startModeOf({ kind: "blank" })).toBe("blank");
  });

  it("reads a legacy board's mode from what it holds", () => {
    expect(startModeOfBoard({ hasPack: true, sourceTypes: [] })).toBe("sample");
    expect(startModeOfBoard({ hasPack: true, sourceTypes: ["synthetic"] })).toBe("sample");
    expect(startModeOfBoard({ hasPack: true, sourceTypes: ["pasted"] })).toBe("private");
    expect(startModeOfBoard({ hasPack: false, sourceTypes: [] })).toBe("blank");
  });

  beforeEach(reset);

  it("a private pasted source is never stored as a sample and the intent links the source", async () => {
    vi.mocked(api.addSource).mockImplementation(
      async (_id, input) => pasted(input),
    );
    const stored = { ...FIELDS, start_mode: "private", created_at: "", updated_at: "" };
    vi.mocked(api.readIntent).mockResolvedValue({ intent: stored, rev: 0 } as never);
    vi.mocked(api.saveIntent).mockImplementation(
      async (_id, input) => ({ intent: input, rev: 1 }) as never,
    );
    await useBlueprint.getState().startCustomCase(
      { word: "w", sourceTitle: "t", text: "customer note", shareScope: "shareable" },
      FIELDS,
    );
    const sent = vi.mocked(api.createBlueprint).mock.calls[0][0].intent;
    expect(sent?.start_mode).toBe("private");
    const sourceId = vi.mocked(api.addSource).mock.calls[0][1].source_id;
    expect(sourceId).toBeTruthy();
    expect(vi.mocked(api.saveIntent).mock.calls[0][1]).toMatchObject({
      source_id: sourceId,
      start_mode: "private",
      base_rev: 0,
    });
  });

  it("a catalog pack is a sample even if the form said private", async () => {
    await useBlueprint.getState().startPack("ap-exception", { ...FIELDS, start_mode: "private" });
    expect(vi.mocked(api.createBlueprint).mock.calls[0][0].intent?.start_mode).toBe("sample");
  });
});

describe("UX-06 the pending source retries only in this project and visible session", () => {
  beforeEach(reset);

  it("keeps the text under the project id and says the exact sentence", async () => {
    vi.mocked(api.addSource).mockRejectedValue(new Error("network down"));
    await useBlueprint.getState().startCustomCase(
      { word: "w", sourceTitle: "Note", text: "the only copy of this note", shareScope: "private" },
    );
    expect(useBlueprint.getState().sourceNotice).toBe("Project saved. Retry saving the source.");
    expect(PENDING_SOURCE_NOTICE).toBe("Project saved. Retry saving the source.");
    expect(useBlueprint.getState().pendingSource).toMatchObject({
      text:"the only copy of this note", blueprintId:"bp-1", branchId:"br-1", baseRev:0,
    });
    expect(localStorage.getItem(pendingSourceKey("bp-1"))).toBeNull();
    // Neither a reload nor a different project may acquire a paste from browser storage.
    expect(pendingStateFor("bp-1").pendingSource).toBeNull();
    expect(pendingStateFor("bp-other").pendingSource).toBeNull();
  });

  it("retries the exact same source id, key and revision without another project or version", async () => {
    vi.mocked(api.addSource).mockRejectedValueOnce(new Error("down"));
    await useBlueprint.getState().startCustomCase(
      { word: "w", sourceTitle: "Note", text: "body", shareScope: "private" },
    );
    const [bp,first] = vi.mocked(api.addSource).mock.calls[0];
    expect(first).toMatchObject({source_id:expect.any(String),source_key:expect.any(String),branch_id:"br-1",base_rev:0});
    vi.mocked(api.addSource).mockResolvedValueOnce(pasted(first));
    expect(await useBlueprint.getState().retryPendingSource()).toBe(true);
    expect(vi.mocked(api.addSource).mock.calls[1]).toEqual([bp,first]);
    expect(vi.mocked(api.createBlueprint)).toHaveBeenCalledTimes(1);
    expect(localStorage.getItem(pendingSourceKey("bp-1"))).toBeNull();
    expect(useBlueprint.getState().pendingSource).toBeNull();
  });

  const command={word:"w",sourceTitle:"Note",text:"body",shareScope:"private" as const};
  it("keeps the text only in memory when the retry fails again", async () => {
    vi.mocked(api.addSource).mockRejectedValue(new Error("down"));
    await useBlueprint.getState().startCustomCase(command);
    expect(await useBlueprint.getState().retryPendingSource()).toBe(false);
    expect(useBlueprint.getState().pendingSource?.text).toBe("body");
    expect(localStorage.getItem(pendingSourceKey("bp-1"))).toBeNull();
  });
  it.each(["conflict","identity"])("never treats a foreign response as an acknowledgement: %s",async(kind)=>{
    vi.mocked(api.addSource).mockRejectedValueOnce(new Error("down"));
    await useBlueprint.getState().startCustomCase(command);
    if(kind==="conflict") vi.mocked(api.addSource).mockRejectedValueOnce(new ApiError(409,"exists","PRIVATE"));
    else vi.mocked(api.addSource).mockResolvedValueOnce(pasted({...vi.mocked(api.addSource).mock.calls[0][1],source_id:"foreign"}));
    expect(await useBlueprint.getState().retryPendingSource()).toBe(false);
    expect(useBlueprint.getState().pendingSource).toBeNull();
    expect(useBlueprint.getState().sourceNotice).not.toMatch(/PRIVATE|Source saved/);
    expect(api.saveIntent).not.toHaveBeenCalled();
  });
  it.each(["hidden","project","branch","revision"])("invalidates the in-flight retry on %s",async(kind)=>{
    vi.mocked(api.addSource).mockRejectedValueOnce(new Error("down"));
    await useBlueprint.getState().startCustomCase(command);
    let done!:(x:never)=>void;
    vi.mocked(api.addSource).mockImplementationOnce(()=>new Promise(r=>{done=r;}));
    const retry=useBlueprint.getState().retryPendingSource();
    if(kind==="hidden") window.dispatchEvent(new Event("pagehide"));
    else useBlueprint.setState(kind==="project"?{blueprintId:"elsewhere"}:kind==="branch"?{branchId:"elsewhere"}:{rev:1});
    expect(useBlueprint.getState().pendingSource).toBeNull();
    done(pasted(vi.mocked(api.addSource).mock.calls[0][1]));
    expect(await retry).toBe(false);
    expect(api.readIntent).not.toHaveBeenCalled();
    expect(useBlueprint.getState().sourceNotice).toBeNull();
    expect(await useBlueprint.getState().retryPendingSource()).toBe(false);
  });
  it("never rehydrates a failed paste after a hidden first write completes",async()=>{
    let reject!: (e:Error)=>void;
    vi.mocked(api.addSource).mockImplementationOnce(()=>new Promise((_r,j)=>{reject=j;}));
    const start=useBlueprint.getState().startCustomCase(command);
    await vi.waitFor(()=>expect(api.addSource).toHaveBeenCalledOnce());
    const hidden=vi.spyOn(document,"hidden","get").mockReturnValue(true);
    document.dispatchEvent(new Event("visibilitychange"));
    hidden.mockRestore();
    reject(new Error("PRIVATE"));
    await start;
    expect(useBlueprint.getState().pendingSource).toBeNull();
    expect(useBlueprint.getState().sourceNotice).toBeNull();
  });
});
