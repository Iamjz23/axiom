import { afterEach, describe, expect, it, vi } from "vitest";
import ap from "../../../fixtures/studio/ap-plan.graph.json";
import { api, type Branch } from "../../src/api/client";
import { fromBoardPayload, fromGraphPayload, toGraphPayload, type GraphPayload } from "../../src/domain/snapshot";
import { projectPlan, projectVectorPlan, evaluatePlanRun, evaluateVectorPlanRun } from "../../src/domain/planProjection";
import { vectorSettings, previewVectorPlan, type RetryEvent, type VectorSettings } from "../../src/domain/planUpgrade";
import { simulateVectorPlan, validateVectorPlan } from "../../src/engine/routedPlan.mjs";
import { useBlueprint } from "../../src/state/blueprint";

const base = () => structuredClone(ap) as GraphPayload;
const row8:RetryEvent={ordinal:8,caseId:"se-1",trigger:"verification_failed",secondOutcome:"pass"};
function build(settings:Partial<VectorSettings>={}) {
  const {nodes,edges}=fromBoardPayload(base());
  const saved=vectorSettings(nodes,edges,10,3)!;
  expect(saved.approval).toBe("unknown");
  expect(saved.translatorCapacity).toBeNull();
  expect(saved.retryEvents).toEqual([]);
  const proposal=previewVectorPlan(nodes,edges,10,3,{...saved,
    approval:"pass",signerCapacity:120,translatorSeconds:20,translatorRateCentsPerHour:3600,translatorCapacity:20,...settings});
  expect(proposal.issues).toEqual([]);
  return proposal.graph!;
}
const data=(g:GraphPayload,id="ap-sign")=>g.nodes.find(n=>n.id===id)!.data;
function compile(g:GraphPayload) {
  const {nodes,edges,requestedUnits}=fromBoardPayload(g);
  return projectVectorPlan(nodes,edges,requestedUnits);
}
const run=(g:GraphPayload)=>simulateVectorPlan(compile(g).spec!);
const amounts=(g:GraphPayload)=>run(g).ledger.pools.map(p=>[p.id,p.usedSeconds,p.demandSeconds]);

describe("simultaneous work is all or nothing per attempt",()=>{
  it("does not reinterpret a vector under a one-pool contract",()=>{
    const g=build(), before=base();
    const {nodes,edges}=fromBoardPayload(g);
    expect(g.schema_version).toBe(4);
    expect(toGraphPayload(nodes,edges,4)).toEqual(g);
    expect(()=>fromGraphPayload(g)).toThrow();
    expect(projectPlan(nodes,edges,10).spec).toBeNull();
    expect(()=>evaluatePlanRun({candidate:g,baseline:before})).toThrow();
    expect(()=>evaluateVectorPlanRun({candidate:before,baseline:g})).toThrow();
    const receipts=evaluateVectorPlanRun({candidate:g,baseline:before});
    expect(receipts.engine_version).toBe("routed-week/3");
    expect(receipts.plan.version).toBe(2);
    expect(JSON.stringify(receipts)).not.toMatch(/ap-sign|translator|AP reviewer|se-1/i);
    expect(receipts.comparable).toBe(false);
    expect(before).toEqual(ap);
  });
  it("keeps earlier 390 resource seconds and debits neither partner on the second joint claim",()=>{
    const g=build(), result=run(g), r=result.trace[9];
    expect(result.ledger).toMatchObject({completed:9,deferred:1,held:0,retryAttempts:0,labourCents:"1733"});
    expect(r.disposition).toBe("deferred");
    expect(r.attempts.reduce((a,b)=>a+b.chargedSeconds,0)).toBe(390);
    expect(r.visits.at(-1)?.claims.map(c=>[c.status,c.remainingSeconds,c.chargedSeconds])).toEqual([
      ["withheld",60,0],["deferred",0,0]]);
    expect(amounts(g)).toEqual([["clerk",720,720],["reviewer",1140,1140],["signer",60,120],["translator",20,40]]);
  });
  it("prioritizes a certain block over unknown; otherwise taints simultaneous partners and only reachable downstream",()=>{
    const g=build({signerCapacity:null,translatorCapacity:0});
    expect(run(g).ledger).toMatchObject({completed:8,deferred:2,capacityUnknown:0,labourCents:"1643"});
    data(g,"ap-translator").availableSeconds=40;
    expect(run(g).ledger).toMatchObject({completed:8,capacityUnknown:2,labourCents:null});
    expect(run(g).trace[9].visits.at(-1)!.claims[1]).toMatchObject({remainingSeconds:null,status:"capacity_unknown"});
    expect(run(g).trace[8].disposition).toBe("completed");
  });
  it("supports up to three distinct extra claims without claiming an inconsistent rate as known",()=>{
    const g=build({translatorCapacity:40});
    const extra=data(g).extraResources!;
    extra.push({resourceId:"clerk",activeSeconds:5,rateCentsPerHour:999},
      {resourceId:"reviewer",activeSeconds:10,rateCentsPerHour:3800});
    data(g,"ap-reviewer").availableSeconds=1160;
    const r=run(g);
    expect(r.ledger).toMatchObject({completed:10,labourCents:null});
    expect(r.trace[9].visits.find(v=>v.nodeId==="ap-sign")!.claims).toHaveLength(4);
    expect(r.trace[9].visits.at(-1)).toMatchObject({nodeId:"ap-outcome",claims:[]});
    expect(r.ledger.pools.find(p=>p.id==="reviewer")!.usedSeconds).toBe(1160);
  });
  it.each(["primary","duplicate","unrecorded","implicit","time","rate","null","padded","nested"])("refuses malformed %s vector",kind=>{
    const g=build(),d=data(g),a=d.extraResources![0];
    if(kind==="primary") a.resourceId="signer";
    if(kind==="duplicate") d.extraResources!.push({...a});
    if(kind==="unrecorded") a.resourceId="ghost";
    if(kind==="implicit") {
      delete data(g,"ap-translator").resourceId;
      a.resourceId="ap-translator";
    }
    if(kind==="time") a.activeSeconds=0;
    if(kind==="rate") Reflect.deleteProperty(a,"rateCentsPerHour");
    if(kind==="null") Object.assign(d,{extraResources:null});
    if(kind==="padded") a.resourceId=" translator";
    if(kind==="nested") Object.assign(a,{ticks:1});
    expect(compile(g).spec).toBeNull();
  });
});
describe("exactly one explicitly declared retry",()=>{
  it.each(["pass","fail","unknown"] as const)("records %s after paying for both attempts",secondOutcome=>{
    const g=build({signerCapacity:180,translatorCapacity:60,retryEvents:[{...row8,secondOutcome}]});
    const r=run(g), t=r.trace[7];
    expect(r.ledger).toMatchObject({completed:secondOutcome==="pass"?10:9,held:secondOutcome==="pass"?0:1,
      retryAttempts:1,retryExhausted:secondOutcome==="fail"?1:0,retryUnconfirmed:secondOutcome==="unknown"?1:0,
      labourCents:"1913"});
    const visits=t.visits.filter(v=>v.nodeId==="ap-sign");
    expect(visits.map(v=>[v.attempt,v.trigger,v.outcome])).toEqual([[1,"verification_failed","fail"],[2,null,secondOutcome]]);
    expect(visits[1].edgeId).toBeNull();
    expect(t.nodeIds.filter(id=>id==="ap-sign")).toHaveLength(1);
    expect(t.retryStop).toBe(secondOutcome==="pass"?null:secondOutcome==="fail"?"exhausted":"unconfirmed");
    expect(amounts(g).slice(-2)).toEqual([["signer",180,180],["translator",60,60]]);
  });
  it("does not disclose or apply the second outcome if the retry cannot start",()=>{
    const g=build({retryEvents:[row8]});
    const {ledger,trace}=run(g);
    expect(ledger).toMatchObject({completed:8,deferred:2,retryAttempts:1,retryExhausted:0});
    expect(trace[7].visits.at(-1)).toMatchObject({attempt:2,trigger:null,outcome:null});
    expect(trace[9].visits.at(-1)).toMatchObject({attempt:1,trigger:null,outcome:null});
    expect(trace[7].attempts.reduce((n,c)=>n+c.chargedSeconds,0)).toBe(200);
    expect(amounts(g).slice(-2)).toEqual([["signer",60,180],["translator",20,60]]);
  });
  it("retains release checks after a physically successful repeat",()=>{
    const g=build({retryEvents:[row8],signerCapacity:180,translatorCapacity:60});
    data(g,"ap-outcome").gates=[{id:"final",state:"fail"}];
    const result=run(g);
    expect(result.ledger).toMatchObject({retryAttempts:1,completed:0,rejected:10,billedUnits:0});
    expect(result.trace[7]).toMatchObject({disposition:"rejected",gateId:"final",stopNodeId:"ap-outcome"});
    expect(result.trace[7].visits.filter(v=>v.nodeId==="ap-sign").map(v=>v.outcome)).toEqual(["fail","pass"]);
  });
  it("records only anonymous ordered claim outcomes, not the selected case's raw identity",()=>{
    const g=build({retryEvents:[row8],signerCapacity:180,translatorCapacity:60});
    const receipt=evaluateVectorPlanRun({candidate:g,baseline:base()});
    expect(receipt.plan.attempts.filter(a=>a[0]===8).map(a=>a.slice(2))).toEqual([
      [1,0,0],[1,0,0],[1,1,0,0],[2,2,0,0],
    ]);
    expect(JSON.stringify(receipt)).not.toMatch(/se-1|AP reviewer|ap-approval|signer|translator/);
  });
  it.each(["unknown","fail"] as const)("never retries through an authority marked %s",approval=>{
    const g=build({approval,retryEvents:[row8]});
    expect(run(g).ledger).toMatchObject({completed:8,retryAttempts:0,rejected:approval==="fail"?2:0,
      held:approval==="unknown"?2:0});
    expect(run(g).trace[7].visits.some(v=>v.nodeId==="ap-sign")).toBe(false);
  });
  it.each(["ordinal","id","reordered","skipped","duplicate","descending","two steps","trigger","unknown outcome","cycle"])(
    "rejects %s retargeting or ambiguous retry policy",kind=>{
      const g=build({retryEvents:[{...row8}]});
      const events=data(g).retryEvents!;
      if(kind==="ordinal") events[0].ordinal=0;
      if(kind==="id") events[0].caseId="ee-1";
      if(kind==="reordered") data(g,"ap-approval").order="exception_first";
      if(kind==="skipped") Object.assign(events[0],{ordinal:1,caseId:"ss-1"});
      if(kind==="duplicate") events.push({...events[0]});
      if(kind==="descending") events.unshift({...events[0],ordinal:10,caseId:"ee-1"});
      if(kind==="two steps") data(g,"ap-intake").retryEvents=[{...row8}];
      if(kind==="trigger") Object.assign(events[0],{trigger:"not_enough_capacity"});
      if(kind==="unknown outcome") Reflect.deleteProperty(events[0],"secondOutcome");
      if(kind==="cycle") Object.assign(events[0],{next:"ap-intake"});
      expect(compile(g).spec).toBeNull();
    });
  it("binds budgets to actual attempts and resource claims",()=>{
    const spec=compile(build({retryEvents:[row8]})).spec!;
    const long=Array.from({length:57},(_,i)=>({id:"extra-"+i,poolId:"reviewer",seconds:1,via:"via-"+i}));
    expect(()=>validateVectorPlan({...spec,prefix:[...spec.prefix,...long]})).toThrow(/64/);
    const g=build();
    data(g,"ap-demand").requestedUnits=10000;
    Object.assign(data(g,"ap-split"),{standardCases:0,exceptionCases:10000});
    Object.assign(data(g,"ap-approval"),{standardCases:0,exceptionCases:10000,jointCounts:{ss:0,se:0,es:0,ee:10000}});
    const s=compile(g).spec!;
    const prefix=long.slice(0,11).map(step=>({...step,extraResources:[{resourceId:"clerk",activeSeconds:1,rateCentsPerHour:2200}]}));
    expect(()=>validateVectorPlan({...s,prefix})).not.toThrow(); // 25 claims per row
    expect(()=>validateVectorPlan({...s,prefix:[...s.prefix,...prefix]})).toThrow(/250,000/);
  });
});
const get=useBlueprint.getState;
const initial=get();
afterEach(()=>{vi.restoreAllMocks();useBlueprint.setState(initial);localStorage.clear();});
it("explicitly forks an advanced variant without modifying old inputs; atomic edit, autosave, undo retain v4",async()=>{
  const parent=base(), b=fromBoardPayload(parent);
  useBlueprint.setState({...initial,...b,blueprintId:"b",branchId:"p",rev:1,saveState:"saved",graphVersion:3});
  vi.spyOn(api,"saveBranch").mockImplementation(async(id,rev)=>({id,rev:rev+1}));
  vi.spyOn(api,"forkBranch").mockImplementation(async(id,body):Promise<Branch>=>({
    id:body.child_id,blueprint_id:"b",parent_id:id,parent_rev:body.base_rev,rev:0,graph:body.graph!,name:body.name,
  }));
  vi.spyOn(api,"readStudio").mockResolvedValue({meta:null,ground_truth_branch_id:null});
  vi.spyOn(api,"listBlueprints").mockResolvedValue({items:[]});
  vi.spyOn(api,"listLogs").mockResolvedValue({items:[]});
  vi.spyOn(api,"listDrills").mockResolvedValue({items:[]});
  const settings=vectorSettings(b.nodes,b.edges,10,3)!;
  const input={branchId:"p",baseRev:1,name:"Translation",settings};
  expect(await get().upgradeVectorPlan({...input,baseRev:7})).toBeNull();
  expect(api.forkBranch).not.toHaveBeenCalled();
  const id=await get().upgradeVectorPlan(input);
  expect(id).toBeTruthy();
  expect(api.forkBranch).toHaveBeenCalledWith("p",expect.objectContaining({upgrade:"routed-week/3",base_rev:1}));
  expect(api.saveBranch).not.toHaveBeenCalled();
  expect(get().graphVersion).toBe(4);
  expect(get().updatePlan({branchId:id!,baseRev:0,settings})).toBe(false);
  expect(get().updateVectorPlan({branchId:id!,baseRev:0,settings:{...settings,secondOrder:"exception_first"}})).toBe(false);
  expect(get().updateVectorPlan({branchId:id!,baseRev:0,settings:{...settings,translatorCapacity:40,retryEvents:[row8]}})).toBe(true);
  await get().flushSave();
  expect(vi.mocked(api.saveBranch).mock.calls[0][2].schema_version).toBe(4);
  expect(get().history).toHaveLength(1);
  get().undo();
  await get().flushSave();
  expect(get().nodes.find(n=>n.id==="ap-translator")!.data.availableSeconds).toBeNull();
  expect(parent).toEqual(ap);
});
