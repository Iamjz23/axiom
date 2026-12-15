// @vitest-environment jsdom
import {act, cleanup, fireEvent, render} from "@testing-library/react";
import {StrictMode} from "react";
import {afterEach, beforeEach, describe, expect, it, vi} from "vitest";
import {api, type ImportPreview, type ImportReceipt} from "../../src/api/client";
import {ImportReview} from "../../src/panels/ImportReview";
import {useBlueprint} from "../../src/state/blueprint";

const original = useBlueprint.getState();
const dest = {project:"alpha", branch:"route", rev:2};
const filename = "NOT-FOR-DISPLAY.csv";
const csv = "\ufeffcase_key,SECRET-COLUMN\r\n1,42\r\n";
function upload(content:string|Uint8Array = csv, name = filename) {
  const bytes = typeof content === "string" ? new TextEncoder().encode(content) : content;
  const buffer = Uint8Array.from(bytes).buffer;
  const file = new File([buffer],name,{type:"text/csv"});
  // jsdom does not implement Blob.arrayBuffer / text.
  const slice = (start = 0,end = bytes.length) => ({
    arrayBuffer:async()=>buffer.slice(start,end),
    text:async()=>new TextDecoder().decode(bytes.slice(start,end)),
  });
  return Object.assign(file,{...slice(),slice}) as File;
}
const staged = {id:"staged-here",bytes:csv.length,sha256:"a".repeat(64),state:"staged"};
const projected = {
  preview_fingerprint:"f".repeat(64),mapping:{case_key:"case_key",currency:"CAD"},detected:{},
  totals:{rows:1,imported:1,excluded:0,quarantined:0},
  cohort:{cases:1,units:1,value_minor:120,currency:"CAD",case_keys:[]},
  cases:[],problems:[],warnings:[],
} as unknown as ImportPreview;
const receipt = {
  ...projected,id:"batch",source_id:"source-1",replayed:false,
} as unknown as ImportReceipt;
function pending<T>() {
  let resolve!:(value:T)=>void;
  const promise = new Promise<T>(r=>{resolve=r;});
  return {promise,resolve};
}
const q = (selector:string) => document.querySelector(selector);
const tick = async () => {await act(async()=>{});};
const click = async (id:string) => {fireEvent.click(q(id)!);await tick();};
async function start(file=upload(), destination:typeof dest|null=dest) {
  const props = {onClose:vi.fn(),initialFile:file,destination:destination ?? undefined};
  const ui = render(<StrictMode><ImportReview {...props}/></StrictMode>);
  await tick();
  return ui;
}
async function preview() {
  await start();
  fireEvent.change(q("#import-case-key")!,{target:{value:"case_key"}});
  await click("#import-preview");
  expect(api.previewStaged).toHaveBeenCalledTimes(1);
}
function gone() {
  expect(q("#import-summary,#import-staged,#import-accept")).toBeNull();
  expect(document.body.innerHTML).not.toContain("SECRET-COLUMN");
  expect(document.body.innerHTML).not.toContain(filename);
}
beforeEach(()=>{
  vi.stubGlobal("fetch",vi.fn().mockRejectedValue(new Error("No provider or API fallback")));
  useBlueprint.setState({
    ...original,blueprintId:dest.project,branchId:dest.branch,rev:dest.rev,
    title:"Orders team",saveState:"saved",practiceBranchId:null,
    flushSave:vi.fn(async()=>{}),refreshStudio:vi.fn(async()=>{}),refreshSources:vi.fn(async()=>[]),
  });
  vi.spyOn(api,"stageImport").mockResolvedValue(staged);
  vi.spyOn(api,"cancelStaged").mockResolvedValue({id:staged.id,state:"cancelled"});
  vi.spyOn(api,"previewStaged").mockResolvedValue(projected);
  vi.spyOn(api,"commitStaged").mockResolvedValue(receipt);
  vi.spyOn(api,"readSequences").mockRejectedValue(new Error("SECRET-ROWS"));
});
afterEach(()=>{
  cleanup();
  expect(fetch).not.toHaveBeenCalled();
  vi.restoreAllMocks();vi.unstubAllGlobals();
  useBlueprint.setState(original,true);
});
describe("V2.4 · stage in the named destination, never the next open notebook",()=>{
  it.each([null,{...dest,project:"beta"},{...dest,branch:"other"},{...dest,rev:1}])(
    "no staging on missing or stale drop destination %j",async destination=>{
      await start(upload(),destination);
      expect(api.stageImport).not.toHaveBeenCalled();
      gone();
    });
  it("does not stage into a practice origin",async()=>{
    useBlueprint.setState({practiceBranchId:dest.branch});
    await start();
    expect(api.stageImport).not.toHaveBeenCalled();
  });
  it.each([
    ["empty",upload("")],["header only",upload("a,b\n")],
    ["binary",upload("a,b\n1,\0")],["malformed UTF-8",upload(new Uint8Array([97,44,98,10,49,44,255]))],
    ["model renamed as CSV",upload('{\n  "schema_version": 2\n}')],
    ["wrong extension",upload(csv,"private.txt")],
  ] as const)("rejects %s before staging",async(_,file)=>{
    await start(file);
    expect(api.stageImport).not.toHaveBeenCalled();
    expect(q("#import-error")?.textContent).toMatch(/CSV/i);
    gone();
  });
  it("stages a BOM CSV once, then requires mapping, preview and affirmative acceptance",async()=>{
    await preview();
    expect(api.stageImport).toHaveBeenCalledTimes(1);
    expect(api.stageImport).toHaveBeenCalledWith(dest.project,expect.any(File));
    expect(api.previewStaged).toHaveBeenCalledWith(dest.project,staged.id,expect.objectContaining({case_key:"case_key"}));
    expect(api.commitStaged).not.toHaveBeenCalled();
    expect(q("#import-destination")?.textContent).toMatch(/Orders team.*2/);
    expect((q("#import-text") as HTMLTextAreaElement).disabled).toBe(true);
    await click("#import-accept");
    expect(api.commitStaged).toHaveBeenCalledWith(dest.project,staged.id,expect.objectContaining({
      preview_fingerprint:projected.preview_fingerprint,mapping:expect.objectContaining({case_key:"case_key"}),
    }));
    expect(q("#import-receipt")?.textContent).toContain("Committed");
    expect(q("#import-staged")).toBeNull();
    expect(q("#import-accept")).toBeNull();
    expect(document.body.innerHTML).not.toContain("SECRET-ROWS");
    expect(document.body.innerHTML).not.toContain(filename);
    cleanup();
    expect(api.cancelStaged).not.toHaveBeenCalled();
  });
  it("cancels only the new temporary stage if project switches before reply",async()=>{
    const late = pending<typeof staged>();
    vi.mocked(api.stageImport).mockReturnValue(late.promise);
    await start();
    expect(api.stageImport).toHaveBeenCalledTimes(1);
    act(()=>useBlueprint.setState({blueprintId:"beta"}));
    await act(async()=>late.resolve(staged));
    expect(api.cancelStaged).toHaveBeenCalledWith(dest.project,staged.id);
    expect(api.stageImport).toHaveBeenCalledTimes(1);
    gone();
  });
  it.each([{blueprintId:"beta"},{branchId:"another"},{rev:3}])(
    "rejects acceptance after a matching-label transition %j, even on return",async state=>{
      await preview();
      expect(q("#import-summary")).not.toBeNull();
      act(()=>{
        useBlueprint.setState(state);
        useBlueprint.setState({blueprintId:dest.project,branchId:dest.branch,rev:dest.rev});
      });
      if(q("#import-accept")) await click("#import-accept");
      expect(api.commitStaged).not.toHaveBeenCalled();
      gone();
    });
  it("rechecks the reviewed revision after the save barrier",async()=>{
    useBlueprint.setState({flushSave:vi.fn(async()=>{useBlueprint.setState({rev:3});})});
    await preview();
    await click("#import-accept");
    expect(api.commitStaged).not.toHaveBeenCalled();
    gone();
  });
  it("drops a late preview on page hide and releases the uncommitted stage",async()=>{
    const late = pending<ImportPreview>();
    vi.mocked(api.previewStaged).mockReturnValue(late.promise);
    await preview();
    act(()=>{window.dispatchEvent(new Event("pagehide"));});
    await act(async()=>late.resolve(projected));
    expect(api.cancelStaged).toHaveBeenCalledWith(dest.project,staged.id);
    expect(api.commitStaged).not.toHaveBeenCalled();
    gone();
  });
  it("releases an uncommitted stage on close; no late flush crosses the close",async()=>{
    const wait = pending<void>();
    useBlueprint.setState({flushSave:vi.fn(()=>wait.promise)});
    await preview();
    await click("#import-accept");
    cleanup();
    await act(async()=>wait.resolve());
    expect(api.commitStaged).not.toHaveBeenCalled();
    expect(api.cancelStaged).toHaveBeenCalledWith(dest.project,staged.id);
  });
  it("removing a staged file clears its preview and sensitive header",async()=>{
    await preview();
    await click("#import-cancel");
    gone();
    expect(api.commitStaged).not.toHaveBeenCalled();
    cleanup();
    expect(api.cancelStaged).toHaveBeenCalledExactlyOnceWith(dest.project,staged.id);
  });
  it("does not log duplicate, privately named columns before normalization",async()=>{
    const errors = vi.spyOn(console,"error").mockImplementation(()=>{});
    const warnings = vi.spyOn(console,"warn").mockImplementation(()=>{});
    render(<ImportReview onClose={vi.fn()}/>);
    fireEvent.change(q("#import-text")!,{target:{value:"SECRET-COLUMN,SECRET-COLUMN\n1,2"}});
    await tick();
    expect(JSON.stringify([...errors.mock.calls,...warnings.mock.calls])).not.toContain("SECRET-COLUMN");
    expect((q("#import-preview") as HTMLButtonElement).disabled).toBe(true);
  });
  it("a stale destination with a pending private source cannot stage",async()=>{
    useBlueprint.setState({pendingSource:{
      blueprintId:dest.project,branchId:dest.branch,baseRev:dest.rev,sourceId:"a",sourceKey:"b",
      title:"Note",text:"pending",shareScope:"private",sourceType:"pasted",author:null,url:null,truncated:false,
    }});
    await start();
    expect(api.stageImport).not.toHaveBeenCalled();
    gone();
  });
  it("a revision change during the file read prevents staging and never emits a filename or body",async()=>{
    const late = pending<ArrayBuffer>();
    const file = upload();
    Object.defineProperty(file,"slice",{value:()=>({arrayBuffer:()=>late.promise})});
    await start(file);
    expect(api.stageImport).not.toHaveBeenCalled();
    act(()=>useBlueprint.setState({rev:3}));
    await act(async()=>late.resolve(new TextEncoder().encode(csv).buffer as ArrayBuffer));
    expect(api.stageImport).not.toHaveBeenCalled();
    gone();
  });
  it("editing a target after review never reuses the previous mapping",async()=>{
    await preview();
    expect(q("#import-summary")).not.toBeNull();
    fireEvent.change(q("#import-case-key")!,{target:{value:"SECRET-COLUMN"}});
    expect(q("#import-summary,#import-accept")).toBeNull();
    expect(api.commitStaged).not.toHaveBeenCalled();
  });
  it("guards the manual picker against mixed input and never echoes upload errors",async()=>{
    render(<ImportReview onClose={vi.fn()}/>);
    const picker = q("#import-file")!;
    fireEvent.change(picker,{target:{files:[upload(),upload()]}});
    await tick();
    expect(api.stageImport).not.toHaveBeenCalled();
    vi.mocked(api.stageImport).mockRejectedValue(new Error("SECRET-COLUMN "+filename));
    fireEvent.change(picker,{target:{files:[upload()]}});
    await tick();
    expect(api.stageImport).toHaveBeenCalledTimes(1);
    gone();
  });
});
