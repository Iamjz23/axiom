// @vitest-environment jsdom
// Independent privacy probes. The transport is intentionally deferred: a real
// response may arrive after its requester lost permission or left the page.
import {act, cleanup, fireEvent, render} from "@testing-library/react";
import {afterEach, beforeEach, describe, expect, it, vi} from "vitest";
import {api, type LocateResult, type SourceSummary} from "../../src/api/client";
import * as intake from "../../src/api/caseIntake";
import {SourcesDrawer} from "../../src/panels/SourcesDrawer";
import {useBlueprint} from "../../src/state/blueprint";

const literal = "SYNTH-PRIVATE-ROOM-11";
const prefix = "\u{1f4c4} first\r\n" + literal + "\r\n";
const suffix = "\r\nSYNTH-NEIGHBOUR-72";
const text = prefix + literal + suffix;
const start = Array.from(prefix).length, end = start + literal.length;
const source: SourceSummary = {
  id:"record", title:"Private case record", source_key:"key", version:1, source_type:"case_record",
  share_scope:"private", author:null, as_of:null, url:null, sha256:"a".repeat(64),
  captured_at:"2026-01-01T00:00:00Z",
};
const packet: intake.CasePacket = {
  version:1, branch_id:"branch", base_rev:6, source:{...source,text}, source_id:source.id,
  source_sha256:source.sha256, target_id:"case-handoff", receipt:"b".repeat(64), choices:null,
};
const result: LocateResult = {
  source_id:source.id, source_sha256:source.sha256, status:"matched",
  span:{start,end}, context:{prefix,match:literal,suffix},
};
const original = useBlueprint.getState();
const focus = {id:source.id,start,end};
const scope = {focus, caseReceipt:packet.receipt};
const drawer = () => render(<SourcesDrawer {...scope} onClose={vi.fn()}/>);
const q = (selector:string) => document.querySelector(selector);
const body = () => q("#source-body") as HTMLTextAreaElement | null;
const readerGone = () => {
  expect(q("#source-body,#locate-result,#attach-claim")).toBeNull();
  expect(document.body.innerHTML).not.toContain("SYNTH-");
};
function deferred<T>() {
  let release!:(value:T)=>void;
  const promise = new Promise<T>(resolve => { release = resolve; });
  return {promise,release};
}
async function settle(action:()=>void) {
  await act(async()=>{action();});
}
function assertOpened() {
  const area = body();
  expect(area?.value).toBe(text.replaceAll("\r\n","\n"));
  expect(area!.value.slice(area!.selectionStart,area!.selectionEnd)).toBe(literal);
  expect(area!.selectionStart).toBe(prefix.replaceAll("\r\n","\n").length);
}
const leaked = /SYNTH-(PRIVATE|NEIGHBOUR|OTHER|DRAFT)/;
const otherTraffic = vi.fn();
const addEvidence = vi.fn(()=> "evidence-1");
let hidden = false;
beforeEach(()=>{
  hidden = false;
  localStorage.clear();
  sessionStorage.clear();
  vi.stubGlobal("fetch",otherTraffic.mockReset().mockRejectedValue(new Error("Unexpected network")));
  vi.spyOn(document,"hidden","get").mockImplementation(()=>hidden);
  vi.spyOn(intake,"readCaseReceipt").mockResolvedValue(packet);
  vi.spyOn(api,"locate").mockResolvedValue(result);
  addEvidence.mockClear();
  useBlueprint.setState({
    blueprintId:"project",branchId:"branch",rev:6,saveState:"saved",graphVersion:2,
    selectedId:"case-handoff",nodes:[{id:"case-handoff",type:"card",position:{x:0,y:0},
      data:{family:"process",title:"Check the handoff"}}],edges:[],sources:[source],
    saveUnconfirmed:false,whatIf:null,groundTruthBranchId:null,practiceBranchId:null,deletingBranchId:null,
    refreshSources:vi.fn(async()=>useBlueprint.getState().sources),addEvidence,
  });
});
afterEach(()=>{
  cleanup();
  useBlueprint.setState(original,true);
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  localStorage.clear();
  sessionStorage.clear();
});

describe("V2 | private source locator lifetime",()=>{
  it("selects only the second occurrence in code points and never widens access on inspection",async()=>{
    const storage = vi.spyOn(Storage.prototype,"setItem");
    const write = vi.spyOn(intake,"saveCaseReceipt");
    await settle(drawer);
    assertOpened();
    expect(vi.mocked(intake.readCaseReceipt).mock.calls[0]?.slice(0,3)).toEqual(["branch",6,packet.receipt]);
    expect(q("#toggle-source-share,#new-version-source")).toBeNull();
    expect(q("#locate-result")).toBeNull();
    await settle(()=>fireEvent.click(q("#use-selection")!));
    expect(api.locate).toHaveBeenCalledWith(source.id,{start,end,quote:literal});
    expect(q("#locate-result mark")?.textContent).toBe(literal);
    expect(q("#locate-result")?.textContent).toMatch(/not proof/i);
    expect(document.querySelectorAll('[title*="SYNTH-"],[download*="SYNTH-"]')).toHaveLength(0);
    expect(JSON.stringify(useBlueprint.getState())).not.toMatch(leaked);
    expect(JSON.stringify(storage.mock.calls)).not.toMatch(leaked);
    expect(otherTraffic).not.toHaveBeenCalled();
    expect(addEvidence).not.toHaveBeenCalled();
    expect(write).not.toHaveBeenCalled();
  });

  it.each(["pagehide","visibilitychange"])("purges on %s even before the first read completes",async(event)=>{
    const pending = deferred<intake.CasePacket>();
    vi.mocked(intake.readCaseReceipt).mockReturnValueOnce(pending.promise);
    await settle(drawer);
    expect(intake.readCaseReceipt).toHaveBeenCalled();
    await settle(()=>{
      if(event==="pagehide") window.dispatchEvent(new Event(event));
      else {hidden=true;document.dispatchEvent(new Event(event));}
    });
    await settle(()=>pending.release(packet));
    readerGone();
    expect(api.locate).not.toHaveBeenCalled();
  });

  it("purges an open selection, a tentative paste and any late locator reply on pagehide",async()=>{
    const pending = deferred<LocateResult>();
    vi.mocked(api.locate).mockReturnValueOnce(pending.promise);
    await settle(drawer);
    assertOpened();
    await settle(()=>fireEvent.click(q("#use-selection")!));
    expect(api.locate).toHaveBeenCalledTimes(1);
    fireEvent.change(q("#source-text")!,{target:{value:"SYNTH-DRAFT-19"}});
    await settle(()=>window.dispatchEvent(new Event("pagehide")));
    await settle(()=>pending.release(result));
    readerGone();
    expect((q("#source-text") as HTMLTextAreaElement|null)?.value??"").toBe("");
  });

  it.each(["removed","new version","changed hash","share changed"])("removes a private reader immediately when its source is %s", async(change)=>{
    await settle(drawer);
    assertOpened();
    const sources = change==="removed" ? [] : [{...source,...(
      change==="new version" ? {version:2} :
      change==="changed hash" ? {sha256:"c".repeat(64)} : {share_scope:"shareable"}
    )}];
    await settle(()=>useBlueprint.setState({sources}));
    readerGone();
    expect(q("#toggle-source-share")).toBeNull();
  });

  it("cannot carry text to a different project at the same revision and source hash",async()=>{
    await settle(drawer);
    assertOpened();
    await settle(()=>useBlueprint.setState({blueprintId:"other",branchId:"second",rev:6,sources:[{...source}]}));
    readerGone();
    expect(addEvidence).not.toHaveBeenCalled();
  });

  it("refuses an answer received after the receipt was replaced, including withdrawal + reinstatement",async()=>{
    const wait = deferred<LocateResult>();
    vi.mocked(api.locate).mockReturnValueOnce(wait.promise);
    await settle(drawer);
    assertOpened();
    await settle(()=>fireEvent.click(q("#use-selection")!));
    expect(api.locate).toHaveBeenCalledTimes(1);
    vi.mocked(intake.readCaseReceipt).mockImplementation(async(_branch,_rev,expected)=>{
      if(expected) throw new Error("SYNTH-OTHER-11");
      return {...packet,receipt:"c".repeat(64)};
    });
    await settle(()=>wait.release(result));
    readerGone();
    expect(addEvidence).not.toHaveBeenCalled();
    expect(otherTraffic).not.toHaveBeenCalled();
  });

  it("does not trust unrelated locator context even if the selected literal and offsets agree", async()=>{
    vi.mocked(api.locate).mockResolvedValue({...result,context:{prefix:"SYNTH-OTHER-11",match:literal,suffix:""}});
    await settle(drawer);
    await settle(()=>fireEvent.click(q("#use-selection")!));
    expect(document.body.innerHTML).not.toContain("SYNTH-OTHER-11");
    expect(addEvidence).not.toHaveBeenCalled();
  });

  it("revocation drops a pending attachment, never copying the revoked selection into graph state",async()=>{
    await settle(drawer);
    await settle(()=>fireEvent.click(q("#use-selection")!));
    expect(q("#attach-claim")).not.toBeNull();
    vi.mocked(intake.readCaseReceipt).mockRejectedValue(new Error("SYNTH-OTHER-11"));
    vi.spyOn(api,"readBranch").mockRejectedValue(new Error("SYNTH-OTHER-12"));
    await settle(()=>fireEvent.click(q("#attach-claim")!));
    readerGone();
    expect(addEvidence).not.toHaveBeenCalled();
    expect(JSON.stringify(useBlueprint.getState())).not.toMatch(leaked);
  });

  it("does not reopen a private body when a delayed focus validation lands after page hide",async()=>{
    await settle(drawer);
    assertOpened();
    const pending = deferred<intake.CasePacket>();
    vi.mocked(intake.readCaseReceipt).mockReturnValueOnce(pending.promise);
    await settle(()=>window.dispatchEvent(new Event("focus")));
    await settle(()=>window.dispatchEvent(new Event("pagehide")));
    await settle(()=>pending.release(packet));
    readerGone();
  });
});
