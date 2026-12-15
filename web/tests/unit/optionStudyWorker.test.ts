import {semanticDigest} from "../../src/domain/semantic";
import {fromBoardPayload} from "../../src/domain/snapshot";
import {planDigest} from "../../src/domain/sequentialView";
import {studyOptions} from "../../src/domain/optionStudy";
import {studioTemplate} from "../../src/domain/studioTemplates";
import {it,expect,vi,afterEach} from "vitest";
import graphJson from "../../../fixtures/studio/ap-joint.graph.json";
import {currentStudy,beginLogRead,beginIntentRead} from "../../src/state/studyScope";
import {sourceFree} from "../../src/workers/studyInput";
import {runStudy,matchesStudy} from "../../src/workers/optionStudy";
import type {GraphPayload} from "../../src/domain/snapshot";
import type {StudyRequest} from "../../src/domain/optionStudy";

const graph=graphJson as GraphPayload;
const request:StudyRequest={version:1,volume:10,detail:false,rounding:"retained_floor_v1",
  binding:{blueprintId:"bp",branchId:"zero",revision:0,session:7,sequence:12,preview:false,graphVersion:4,
    computationDigest:"digest",evidenceGeneration:"source-free:1",policyGeneration:"local:1"},
  alternatives:[{id:"a",kind:"scalar",axis:{kind:"capacity",poolId:"translator"},value:40}],
  objective:{target:10,burdenPools:["translator"],mandatory:["service"]},stresses:[]};
const scope=()=>({
  hydrated:true,blueprintId:"bp",branchId:"zero",parentId:"base",rev:0,saveState:"saved",nodes:graph.nodes,
  edges:graph.edges,requestedUnits:10,graphVersion:4,studioMeta:{confidence:{}},privateLogCount:0,
  sources:[],logs:[],intent:null,intentRev:null,
}) as unknown as Parameters<typeof currentStudy>[0];
afterEach(()=>{vi.unstubAllGlobals();vi.useRealTimers();});
it("requires a successful complete metadata read, not empty bootstrap arrays",()=>{
  const s=scope();
  expect(currentStudy(s)).toBeNull();
  beginIntentRead(s)(null,null);
  const finish=beginLogRead(s);
  expect(currentStudy(s)).toBeNull();
  finish(s,true);
  expect(currentStudy(s)).not.toBeNull();
  for(const replacement of [{rev:1},{branchId:"sibling"},{blueprintId:"other"},{groundTruthBranchId:"b"},
    {practiceBranchId:"a"},{saveUnconfirmed:true},{intent:{source_id:"private"}},{logs:[{}]},{sources:[{}]},
    {pendingSource:{}},{privateLogCount:1},{nodes:s.nodes.map(n=>({...n,data:{...n.data}}))},{edges:[...s.edges]},{studioMeta:{confidence:{}}}]){
      expect(currentStudy({...s,...replacement} as typeof s)).toBeNull();
  }
  const old=beginLogRead(s);
  const next=beginLogRead(s);
  old(s,true);
  expect(currentStudy(s)).toBeNull();
  next(s,false);
  expect(currentStudy(s)).toBeNull();
});
it("does not authorize an equal revision or a different input after a delayed read",()=>{
  const s=scope();beginIntentRead(s)(null,null);
  const finish=beginLogRead(s);
  const other={...s,nodes:s.nodes.map(n=>({...n,data:{...n.data}}))};
  finish(other,true);
  expect(currentStudy(other)).toBeNull();
});
it.each([{family:"evidence"},{quote:"private"},{sourceId:"hidden"},{fieldMeta:{owner:{claimId:"secret"}}},
  {provenance:{owner:"observed"}},{provenance:{owner:"disputed"}},{observedCases:[{source:"private"}]},
  {exceptionRegister:[{source:"private"}]},{order:"observed"},{detail:"secret"},{gates:[{id:"a",state:"pass",sourceId:"p"}]},
  {candidates:[{}]},{scenarios:[{}]},{unrecognized:"payload"}])("rejects sensitive board fields %j",patch=>{
  const clone=structuredClone(graph);
  Object.assign(clone.nodes[0].data,patch);
  expect(sourceFree(clone)).toBe(false);
});
class MockWorker {
  static jobs:MockWorker[]=[];
  constructor(){MockWorker.jobs.push(this);}
  onmessage?:(msg:{data:unknown})=>void;
  onerror?:()=>void;
  postMessage=vi.fn();
  terminate=vi.fn();
}
it("never dispatches unauthorized work and kills replaced jobs, timeout and crash",async()=>{
  expect(sourceFree(graph)).toBe(true);
  vi.useFakeTimers();vi.stubGlobal("Worker",MockWorker);
  const run=(allowed=true)=>runStudy(graph,request,new AbortController().signal,()=>allowed).catch(()=>null);
  expect(await run(false)).toBeNull();
  expect(MockWorker.jobs.length).toBe(0);
  const a=run(),b=run();
  const [old,current]=MockWorker.jobs;
  expect(old.terminate).toHaveBeenCalledOnce();
  expect(await a).toBeNull();
  old.onmessage?.({data:{}});
  current.onerror?.();
  expect(await b).toBeNull();
  expect(current.terminate).toHaveBeenCalledOnce();
  const c=run();vi.advanceTimersByTime(30001);
  expect(await c).toBeNull();
  expect(MockWorker.jobs[2].terminate).toHaveBeenCalledOnce();
});

it("React Flow may measure a card without changing any arithmetic data reference",()=>{
  const s=scope();
  beginIntentRead(s)(null,null); beginLogRead(s)(s,true);
  const measured={...s,nodes:s.nodes.map(n=>({...n,measured:{width:200,height:120}}))};
  expect(currentStudy(measured)).not.toBeNull();
  expect(currentStudy({...measured,nodes:measured.nodes.map(n=>({...n,data:{...n.data}}))})).toBeNull();
});
it("prefix spoof cannot bypass missing intent, a linked source, practice or quoted confidence",()=>{
  for(const replacement of [{sources:[{}]}, {logs:[{}]}, {privateLogCount:1},{studioMeta:{practice:"ap-practice/1",confidence:{}}},
      {groundTruthBranchId:"other"}, {practiceBranchId:"other"}, {studioMeta:{confidence:{n:{v:{kind:"quoted"}}}}}]){
    const s={...scope(),pack:{id:"ap-exception"},...replacement} as ReturnType<typeof scope>;
    beginIntentRead(s)(null,null);beginLogRead(s)(s,true);
    expect(currentStudy(s)).toBeNull();
  }
  const s=scope();
  beginLogRead(s)(s,true);
  expect(currentStudy(s)).toBeNull();
});
it("never accepts an incomplete worker shape or stale recipe as a displayable study",()=>{
  const hydrated=fromBoardPayload(graph);
  const q={...request,binding:{...request.binding,computationDigest:planDigest(hydrated.nodes,hydrated.edges,10,4)}};
  const r=studyOptions(graph,q);
  expect(matchesStudy(q,r)).toBe(true);
  for(const patch of [{frontier:undefined},{summaries:r.summaries.map(s=>({...s,issues:undefined}))},
     {binding:{...r.binding,sequence:4}},{recipeDigest:"fake"},{cells:[r.cells[0],r.cells[0]]},
     {cells:r.cells.map(c=>({...c,firstChanged:{ordinal:2,claims:[null]}}))}]){
    expect(matchesStudy(q,{...r,...patch} as typeof r)).toBe(false);
  }
});
it("supports the source-free serial template, never an attached annotation",()=>{
  const serial=studioTemplate({template:"service",lens:"owner_pl",prompt:""}).graph;
  expect(sourceFree(serial)).toBe(true);
  serial.nodes[0].data.detail="PRIVATE";
  expect(sourceFree(serial)).toBe(false);
});

it("refuses a legacy source recorded in measured before any worker postMessage",async()=>{
  MockWorker.jobs=[];
  vi.stubGlobal("Worker",MockWorker);
  const legacy=structuredClone(graph);
  const gate=legacy.nodes.flatMap(n=>n.data.gates??[])[0];
  gate.measured="source src_hidden \u00b7 private title";
  const controller=new AbortController();
  const job=runStudy(legacy,request,controller.signal,()=>true).catch(()=>null);
  controller.abort();
  expect(await job).toBeNull();
  expect(MockWorker.jobs.flatMap(worker=>worker.postMessage.mock.calls)).toEqual([]);
});

it.each(["atomic","gains","partial","excess","cost","ticks","balance","pools","known","ordinal","attempt","summary","frontier","burden"])(
  "withholds the whole result on malformed worker %s",kind=>{
    const saved=fromBoardPayload(graph);
    const q={...request,detail:true,binding:{...request.binding,computationDigest:planDigest(saved.nodes,saved.edges,10,4)}};
    const r=studyOptions(graph,q);
    expect(matchesStudy(q,r)).toBe(true);
    const c=r.cells[0],p=c.pools[0];
    switch(kind){
      case "gains": r.cells[1].gained=10; r.cells[1].firstGain=1; break;
      case "atomic": c.firstStop!.claims[0].chargedSeconds=1; break;
      case "excess": c.served=11; break;
      case "partial": c.held=10; break;
      case "cost": c.labourCents="-1"; break;
      case "ticks": p.usedTicks="-1"; break;
      case "balance": p.remainingTicks="10000000000000000"; break;
      case "pools": c.pools=[]; break;
      case "known": c.served=null; break;
      case "ordinal": c.firstStop!.ordinal=11; break;
      case "attempt": c.firstStop!.claims[0].chargedSeconds=-1; break;
      case "summary": r.summaries[0].survived=-1; break;
      case "frontier": r.frontier=["control","control"]; break;
      case "burden": c.pools=c.pools.filter(p=>p.poolId!=="translator"); break;
    }
    expect(matchesStudy(q,r)).toBe(false);
  });

it("keeps legitimate unknown demand in a serial rehearsal, without accepting coerced ticks",()=>{
  const g=studioTemplate({template:"service",lens:"owner_pl",prompt:""}).graph;
  const steps=g.nodes.filter(n=>n.data.family==="process");
  steps[0].data.setupSeconds=null;
  const {nodes,edges,requestedUnits:volume}=fromBoardPayload(g);
  const q:StudyRequest={...request,volume,binding:{...request.binding,graphVersion:g.schema_version,
    computationDigest:semanticDigest(nodes,edges,{titles:true})},
    alternatives:[{id:"standardize",kind:"ghost",input:{version:1,engine_version:"serial-week/1",
      node_id:steps[1].id,kind:"standardize",active_seconds:steps[1].data.activeSeconds!-1,
      review_seconds:null,auto_pass_bps:null,escape_bps:null,escaped_error_cents:null,
      review_rate_cents_per_hour:null,gross_savings_cents:null,automation_fee_cents:null,fallback_owner:null}}],
    objective:{target:volume,burdenPools:["team"],mandatory:["service","demand"]}};
  const r=studyOptions(g,q);
  expect(r.reason).toBeNull();
  expect(r.status).toBe("unresolved");
  const p=r.cells[0].pools[0];
  expect(p.demandTicks).toBeNull();
  expect(matchesStudy(q,r)).toBe(true);
  for(const malformed of [0,"-1","1.0","NaN",undefined]){
    Object.assign(p,{demandTicks:malformed});
    expect(matchesStudy(q,r)).toBe(false);
  }
});
