// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import ap from "../../../fixtures/studio/ap-joint.graph.json";
import { fromBoardPayload, type GraphPayload } from "../../src/domain/snapshot";
import { planDigest } from "../../src/domain/sequentialView";
import { PlanLimits } from "../../src/panels/PlanLimits";
import { executePlanTask, type PlanRequest } from "../../src/workers/planTask";

const graph=fromBoardPayload(ap as GraphPayload);
const base={graph,branchId:"branch",version:4 as const,revision:5,disabled:false,preview:false,
  digest:planDigest(graph.nodes,graph.edges,graph.requestedUnits,4)};
class Fake {
  static jobs:Fake[]=[];
  constructor(){Fake.jobs.push(this);}
  request!:PlanRequest;
  postMessage(request:PlanRequest){this.request=request;}
  terminate=vi.fn();
  onmessage?: (e:unknown) => void;
  reply(){this.onmessage?.({data:{id:this.request.id,result:executePlanTask(this.request)}});}
}
const get=(id:string)=>document.querySelector<HTMLElement>("#plan-limit-"+id)!;
const click=(id:string)=>fireEvent.click(get(id));
const toggle=()=>fireEvent.click(document.querySelector("#plan-limits > summary")!);
async function finish(){await act(async()=>{Fake.jobs.at(-1)!.reply();});}
beforeEach(()=>{Fake.jobs=[];vi.stubGlobal("Worker",Fake);vi.stubGlobal("fetch",vi.fn());});
afterEach(()=>{cleanup();vi.useRealTimers();vi.unstubAllGlobals();});

it("uses a deliberate fresh worker for a certificate plus a lower-tech benchmark, but never stages automatically",async()=>{
  const onTry=vi.fn();
  render(<PlanLimits {...base} onTry={onTry}/>);
  toggle();click("run");
  expect(Fake.jobs).toHaveLength(1);
  expect(Fake.jobs[0].request.task).toMatchObject({type:"limits",input:{axis:{kind:"capacity",poolId:"translator"},target:10}});
  await finish();
  expect(get("report").getAttribute("data-proof")).toBe("certified");
  for(const token of ["40 s","10/10","39 s","9/10","#10","390 s","19 s","10 s","38 s"]) expect(get("report").textContent).toContain(token);
  expect(get("report").querySelector(".limit-witness")!.textContent).toContain("At 39 s · #10");
  expect(get("report").textContent).toContain("At 40 s: 1 gained · 0 lost vs current");
  expect(get("report").textContent).toContain("−5% from 40 s");
  expect(onTry).not.toHaveBeenCalled();
  expect(get("pin")).toBeTruthy();
  click("try");
  expect(onTry).toHaveBeenCalledWith("translatorCapacity",40);
  expect(fetch).not.toHaveBeenCalled();
});

it("keeps the adverse authority scenario separate and refuses any pin on a draft",async()=>{
  render(<PlanLimits {...base} preview onTry={vi.fn()}/>);
  toggle();
  fireEvent.change(get("fault"),{target:{value:"refused-0"}});
  click("probe");await finish();
  expect(get("report").textContent).toContain("2 rejected");
  expect(get("try")).toBeNull();
  expect(get("pin")).toBeNull();
  expect(get("pins")).toBeNull();
  expect(fetch).not.toHaveBeenCalled();
});

it("cancels every stale generation, including revision, identity, target and explicit cancel",async()=>{
  const view=render(<PlanLimits {...base} onTry={vi.fn()}/>);
  toggle();click("run");
  fireEvent.change(get("target"),{target:{value:"9"}});
  expect(Fake.jobs[0].terminate).toHaveBeenCalled();
  await finish();
  expect(get("report")).toBeNull();
  click("run");
  view.rerender(<PlanLimits {...base} revision={6} />);
  expect(Fake.jobs[1].terminate).toHaveBeenCalled();
  await finish();
  expect(get("report")).toBeNull();
  click("run");click("cancel");
  expect(Fake.jobs[2].terminate).toHaveBeenCalled();
  click("run");view.rerender(<PlanLimits {...base} disabled />);
  await finish();
  expect(Fake.jobs[3].terminate).toHaveBeenCalled();
  expect(get("report")).toBeNull();
});

it("interrupts a long solve at 15 seconds without activating a legacy solver",async()=>{
  vi.useFakeTimers();
  render(<PlanLimits {...base}/>);
  toggle();click("run");
  await act(async()=>{await vi.advanceTimersByTimeAsync(15001);});
  expect(Fake.jobs[0].terminate).toHaveBeenCalled();
  expect(get("report").getAttribute("data-proof")).toBe("error");
  await finish();
  expect(get("try")).toBeNull();
});

it("stores only verified saved scalar results on request; rechecks scope before showing a past result",async()=>{
  const before={arrived:10,completed:9,held:0,rejected:0,deferred:1,capacityUnknown:0,retryAttempts:0};
  const pin={version:1,base_rev:5,engine_version:"routed-week/3",target:10,axis:{kind:"capacity",node_id:"ap-translator",secondary_index:null},
    value_seconds:40,branch_id:"branch",before,after:{...before,completed:10,deferred:0},receipt:"c".repeat(64)};
  const request=vi.fn(async(_url:string,opts:RequestInit)=>({ok:true,json:async()=>opts.method==="GET"
    ?{branch_id:"branch",base_rev:5,pins:[pin],stale_count:0}:pin}));
  vi.stubGlobal("fetch",request);
  render(<PlanLimits {...base}/>);
  toggle();click("run");await finish();
  click("pin");await waitFor(()=>expect(get("report").textContent).toContain("Pinned"));
  click("pins");await waitFor(()=>expect(get("review")).toBeTruthy());
  expect(request).toHaveBeenCalledTimes(2);
  click("review");await waitFor(()=>expect(document.body.textContent).toContain("Verified"));
  expect(JSON.parse(String(request.mock.calls[2][1].body)).expected_receipt).toBe(pin.receipt);
  expect(document.body.textContent).not.toContain(pin.receipt);
});

it("never stages or pins a scalar when a shortage hides a delivery or retry stop",async()=>{
  for (const retry of [false,true]) {
    const graph=fromBoardPayload(structuredClone(ap) as GraphPayload);
    const data=(id:string)=>graph.nodes.find(n=>n.id===id)!.data;
    data("ap-clerk").availableSeconds=0;
    if (retry) data("ap-sign").retryEvents=[{ordinal:8,caseId:"se-1",trigger:"verification_failed",secondOutcome:"fail"}];
    else data("ap-demand").buyerMaxDays=1;
    const digest=planDigest(graph.nodes,graph.edges,graph.requestedUnits,4);
    const view=render(<PlanLimits {...base} graph={graph} digest={digest} onTry={vi.fn()}/>);
    toggle();click("probe");await finish();
    expect(get("report").getAttribute("data-proof")).toBe("setback");
    expect(get("try")).toBeNull();
    expect(get("pin")).toBeNull();
    view.unmount();
  }
});

it("hides stored quantities until recheck, and removes the result on lost permission",async()=>{
  const before={arrived:10,completed:9,held:0,rejected:0,deferred:1,capacityUnknown:0,retryAttempts:0};
  const pin={version:1,base_rev:5,engine_version:"routed-week/3",target:10,axis:{kind:"capacity",node_id:"ap-translator",secondary_index:null},
    value_seconds:40,branch_id:"branch",before,after:{...before,completed:10,deferred:0},receipt:"c".repeat(64)};
  vi.stubGlobal("fetch",vi.fn().mockResolvedValueOnce({ok:true,json:async()=>({branch_id:"branch",base_rev:5,pins:[pin],stale_count:0})})
    .mockResolvedValueOnce({ok:true,json:async()=>pin}).mockResolvedValueOnce({ok:false}));
  render(<PlanLimits {...base}/>);
  toggle();click("pins");
  await waitFor(()=>expect(get("review")).toBeTruthy());
  expect(document.body.textContent).not.toContain("40 s");
  click("review");await waitFor(()=>expect(document.body.textContent).toContain("Verified"));
  click("review");await waitFor(()=>expect(document.body.textContent).toContain("Could not verify"));
  expect(document.body.textContent).not.toMatch(/Verified|40 s|target 10/i);
});
