// @vitest-environment jsdom
// Synthetic private markers, no live API and no access to a user's storage.
import {act, cleanup, fireEvent, render} from "@testing-library/react";
import {afterEach, beforeEach, describe, expect, it, vi} from "vitest";
import {api} from "../../src/api/client";
import {ScenarioLibrary} from "../../src/panels/ScenarioLibrary";
import {useBlueprint} from "../../src/state/blueprint";
import {pendingStateFor} from "../../src/state/pendingSource";

const draftKey = "axiom:library-draft";
const pendingKey = "axiom:pending-source:bp-1";
const note = {word:"issue",sourceTitle:"SYNTH-PRIVATE-TITLE",text:"SYNTH-PRIVATE-R2",shareScope:"private" as const};
const field = (id:string)=>document.getElementById(id) as HTMLInputElement;
const input = (id:string,value:string)=>fireEvent.change(field(id),{target:{value}});
const original = useBlueprint.getState();
function open(){
  const ui=render(<ScenarioLibrary/>);
  fireEvent.click(field("route-role"));
  return ui;
}
function enter(){
  input("custom-word","SYNTH-PRIVATE-topic");
  input("custom-source-title",note.sourceTitle);
  input("custom-source-text",note.text);
  expect(field("custom-source-scope").value).toBe("private");
  expect(field("custom-source-text").value).toBe(note.text);
}
function expectEmpty(){
  expect(field("custom-word").value).toBe("");
  expect(field("custom-source-title").value).toBe("");
  expect(field("custom-source-text").value).toBe("");
}
beforeEach(()=>{
  localStorage.clear();sessionStorage.clear();
  vi.stubGlobal("fetch",vi.fn().mockRejectedValue(new Error("unplanned request")));
  vi.spyOn(api,"createBlueprint").mockResolvedValue({
    blueprint:{id:"bp-1",title:"new project"},branch_id:"br-1",rev:0,
  } as never);
  vi.spyOn(api,"addSource").mockImplementation(async(_bp,payload)=>({
    id:payload.source_id,source_key:payload.source_key,version:1,share_scope:payload.share_scope,
    source_type:payload.source_type,title:payload.title,
  }) as never);
  vi.spyOn(api,"listSources").mockResolvedValue({items:[]} as never);
  vi.spyOn(api,"listBlueprints").mockResolvedValue({items:[]} as never);
  vi.spyOn(api,"readIntent").mockResolvedValue({intent:null,rev:0} as never);
  useBlueprint.setState({...original,saveState:"idle",blueprintId:null,branchId:null});
});
afterEach(()=>{
  cleanup();useBlueprint.setState(original,true);
  expect(fetch).not.toHaveBeenCalled();
  vi.restoreAllMocks();vi.unstubAllGlobals();
  localStorage.clear();sessionStorage.clear();
});
describe("V2.3 · unsent sources belong only to the current private session",()=>{
  it("a private library draft never reaches storage, persisted state, or a second project",()=>{
    const writes = vi.spyOn(Storage.prototype,"setItem");
    const ui=open();
    enter();
    expect(JSON.stringify(writes.mock.calls)).not.toContain("SYNTH-PRIVATE");
    expect(JSON.stringify(useBlueprint.getState())).not.toContain("SYNTH-PRIVATE");
    expect(api.createBlueprint).not.toHaveBeenCalled();
    expect(api.addSource).not.toHaveBeenCalled();
    ui.unmount();
    useBlueprint.setState({blueprintId:"beta",branchId:"b"});
    open();
    expectEmpty();
  });
  it("drops the draft if the project changes while the library is mounted",()=>{
    open();enter();
    act(()=>useBlueprint.setState({blueprintId:"beta",branchId:"b"}));
    expectEmpty();
  });
  it("clears private fields on page hide without submitting anything",()=>{
    open();enter();
    act(()=>{window.dispatchEvent(new Event("pagehide"));});
    expectEmpty();
    expect(api.createBlueprint).not.toHaveBeenCalled();
    expect(api.addSource).not.toHaveBeenCalled();
  });
  it("never restores or deletes unscoped legacy browser text",()=>{
    const draft = JSON.stringify({word:"SYNTH-PRIVATE-topic",sourceTitle:note.sourceTitle,sourceText:note.text,sourceScope:"private"});
    const pending = JSON.stringify({blueprintId:"bp-1",sourceId:"s",sourceKey:"k",title:note.sourceTitle,text:note.text});
    localStorage.setItem(draftKey,draft);
    localStorage.setItem(pendingKey,pending);
    const read=vi.spyOn(Storage.prototype,"getItem");
    open();
    expectEmpty();
    expect(pendingStateFor("bp-1").pendingSource).toBeNull();
    expect(read.mock.calls.flat()).not.toContain(draftKey);
    expect(read.mock.calls.flat()).not.toContain(pendingKey);
    expect(localStorage.getItem(draftKey)).toBe(draft);
    expect(localStorage.getItem(pendingKey)).toBe(pending);
  });
  it.each([true,false])("no private at-rest copy even during a successful retry (first ACK lost: %s)",async lost=>{
    const writes=vi.spyOn(Storage.prototype,"setItem");
    if(lost) vi.mocked(api.addSource).mockRejectedValueOnce(new Error("Unconfirmed write"));
    await useBlueprint.getState().startCustomCase(note);
    expect(api.addSource).toHaveBeenCalledTimes(1);
    const first=vi.mocked(api.addSource).mock.calls[0];
    expect(first[0]).toBe("bp-1");
    expect(first[1]).toMatchObject({source_id:expect.any(String),text:note.text,share_scope:"private"});
    if(lost){
      expect(await useBlueprint.getState().retryPendingSource()).toBe(true);
      expect(vi.mocked(api.addSource).mock.calls[1]).toEqual(first);
    }
    expect(api.createBlueprint).toHaveBeenCalledTimes(1);
    expect(useBlueprint.getState().pendingSource).toBeNull();
    expect(JSON.stringify(writes.mock.calls)).not.toContain("SYNTH-PRIVATE");
  });
});
