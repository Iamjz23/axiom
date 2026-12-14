import { describe, expect, it, vi, afterEach } from "vitest";
import ap from "../../../fixtures/studio/ap.axiom.json";
import { api, type Branch } from "../../src/api/client";
import { fromBoardPayload, fromGraphPayload, toGraphPayload, type GraphPayload } from "../../src/domain/snapshot";
import { projectPlan, evaluatePlanRun } from "../../src/domain/planProjection";
import { previewPlan, planSettings, type PlanSettings } from "../../src/domain/planUpgrade";
import { simulatePlan, validatePlan } from "../../src/engine/routedPlan.mjs";
import { useBlueprint } from "../../src/state/blueprint";

const settings: PlanSettings = { firstExceptionSeconds:330, filingSeconds:15, signerSeconds:60,
  signerCapacity:60, signerRateCentsPerHour:4200, reviewer:"AP reviewer", approval:"unknown",
  secondOrder:"standard_first", jointCounts:{ss:7,se:1,es:1,ee:1} };
const raw = () => structuredClone(ap.graph) as GraphPayload;
function prepared(patch:Partial<PlanSettings>={}, original=raw()) {
  const {nodes,edges} = fromGraphPayload(original);
  const plan = previewPlan(nodes,edges,10,2,{...settings,...patch});
  expect(plan.issues).toEqual([]);
  return plan.graph!;
}
function compiled(graph:GraphPayload) {
  const {nodes,edges,requestedUnits} = fromBoardPayload(graph);
  return projectPlan(nodes,edges,requestedUnits);
}
const data = (g:GraphPayload, id:string) => g.nodes.find(n=>n.id===id)!.data;
const run = (g:GraphPayload) => simulatePlan(compiled(g).spec!);
function observed() {
  const g = raw();
  Object.assign(data(g,"ap-split"),{order:"observed", observedCases:Array.from({length:10},(_,i)=>({
    id:"private-id-"+(10-i), source:"private-note-"+i, route:i<8?"standard":"exception",
  }))});
  const rows = data(g,"ap-split").observedCases!.map(({id},i)=>({id,
    route:i===7 || i===9 ? "exception" as const:"standard" as const}));
  return prepared({jointCounts:null,secondObserved:rows,secondOrder:"observed"},g);
}

describe("explicit two-decision graph, with no legacy fallthrough", () => {
  it("does not infer overlap or mutate the source, preserves schema and geometry after a reload",()=>{
    const before = raw();
    const {nodes,edges}=fromGraphPayload(before);
    const values=planSettings(nodes,edges,10,2)!;
    expect(values.jointCounts).toBeNull();
    expect(values.firstExceptionSeconds).toBe(360);
    expect(previewPlan(nodes,edges,10,2,values).spec).toBeNull();
    const g = prepared({},before);
    expect(g.schema_version).toBe(3);
    expect(before).toEqual(raw());
    expect(()=>fromGraphPayload(g)).toThrow();
    const view = fromBoardPayload(g);
    expect(toGraphPayload(view.nodes,view.edges,3)).toEqual(g);
    expect(planSettings(view.nodes,view.edges,10,3)).toMatchObject(settings);
    expect(data(g,"ap-exception").provenance?.activeSeconds).toBe("assumed");
    expect(compiled(g).spec).toEqual(compiled({...g,nodes:[...g.nodes].reverse(),edges:[...g.edges].reverse()}).spec);
  });
  it.each(["authorized_release","delivery_window"])("does not steal an existing global %s gate",id=>{
    const g=raw();
    data(g,"ap-demand").gates=[{id,state:"fail"}];
    const {nodes,edges}=fromGraphPayload(g);
    const proposal=previewPlan(nodes,edges,10,2,settings);
    if(id==="authorized_release") expect(proposal.spec).toBeNull();
    else {
      expect(run(proposal.graph!).ledger.completed).toBe(0);
      data(proposal.graph!,"ap-approval").holdGate=id;
      expect(compiled(proposal.graph!).spec).toBeNull();
    }
  });
  it.each(["matrix","marginal","cycle","wire","unwired","duplicate","batch","missing","authority","nested","time","money"])(
    "refuses %s drafts with a named reason rather than an approximation",kind=>{
      const g=prepared();
      const d=data(g,"ap-approval"), p=data(g,"ap-sign");
      if(kind==="matrix") d.jointCounts=null;
      if(kind==="marginal") d.standardCases=9;
      if(kind==="cycle") g.edges.find(e=>e.source==="ap-sign")!.target="ap-split";
      if(kind==="wire") g.edges.find(e=>e.source==="ap-approval")!.sourceHandle="volume_out";
      if(kind==="unwired") g.edges=g.edges.filter(e=>e.source!=="ap-sign");
      if(kind==="duplicate") g.edges.push({...g.edges.find(e=>e.target==="ap-file" && e.relation==="uses_resource")!,id:"extra"});
      if(kind==="batch") p.batchSize=4;
      if(kind==="missing") d.missingCases=1;
      if(kind==="authority") d.holdGate="unrecorded";
      if(kind==="nested") g.edges.find(e=>e.source==="ap-standard")!.target="ap-sign";
      if(kind==="time") p.activeSeconds=0;
      if(kind==="money") data(g,"ap-demand").currency="USD";
      const result=compiled(g);
      expect(result.spec).toBeNull();
      expect(result.issues[0].detail.length).toBeGreaterThan(8);
      expect(result.issues[0].code).toBeTruthy();
    });
  it("preserves ordered evidence, never joins on count alone or surfaces raw strings in a replay receipt",()=>{
    const g=observed(), s=compiled(g).spec!;
    expect(s.cases.map(c=>c.id)).toEqual(data(g,"ap-split").observedCases!.map(c=>c.id));
    const receipt=evaluatePlanRun({baseline:raw(),candidate:g});
    expect(receipt.comparable).toBe(false);
    expect(receipt.ledgers.baseline).toBeNull();
    expect(receipt.plan.case_set).toEqual([7,1,0,1,1,0,0,0,0]);
    expect(JSON.stringify(receipt)).not.toMatch(/private-|AP reviewer|ap-sign/);
    const rows=data(g,"ap-approval").observedCases!;
    [rows[1],rows[2]]=[rows[2],rows[1]];
    expect(compiled(g).spec).toBeNull();
    expect(()=>evaluatePlanRun({baseline:raw(),candidate:g})).toThrow();
  });
  it("holds a missing second classification after charging first work, never routes it as standard",()=>{
    const g=observed(), d=data(g,"ap-approval");
    d.observedCases![0].route="unknown"; d.missingCases=1; d.standardCases=7;
    const t=run(g).trace[0];
    expect(t.disposition).toBe("held");
    expect(t.nodeIds.at(-1)).toBe("ap-approval");
    expect(t.attempts.map(a=>a.chargedSeconds)).toEqual([60,60]);
  });
});

describe("ordered shared pool debit",()=>{
  it("refuses over-budget work before simulation and never truncates arrivals",()=>{
    const one=compiled(prepared()).spec!;
    const longer=(n:number)=>[...one.prefix,...Array.from({length:n},(_,i)=>({
      id:"step-"+i,via:"link-"+i,poolId:"clerk",seconds:1,
    }))];
    expect(()=>validatePlan({...one,prefix:longer(57)})).not.toThrow(); // 64 stages
    expect(()=>validatePlan({...one,prefix:longer(58)})).toThrow(/64/);
    const many={...one,requestedUnits:10000,cases:Array.from({length:10000},(_,i)=>({...one.cases[0],id:"row-"+i}))};
    expect(()=>validatePlan({...many,prefix:longer(18)})).not.toThrow(); // exactly 250,000
    expect(()=>validatePlan({...many,prefix:longer(19)})).toThrow(/250,000/);
    expect(()=>validatePlan({...many,requestedUnits:10001,cases:[...many.cases,one.cases[0]]})).toThrow(/10,000/);
    const large=simulatePlan({...many,unitPriceCents:1e12,fixedWeeklyCents:1,
      pools:many.pools.map(p=>({...p,availableSeconds:1e9,rateCentsPerHour:0}))});
    expect(large.trace).toHaveLength(10000);
    expect(large.ledger.contributionCents).toBe("9999999999999999");
  });
  it("never promises a later shared-pool claim that an earlier unresolved row could still consume",()=>{
    const g=prepared({approval:"pass"});
    data(g,"ap-reviewer").availableSeconds=null;
    const result=run(g);
    expect(result.ledger).toMatchObject({completed:0,capacityUnknown:10,completedKnown:false,labourCents:null});
    expect(result.trace[0].attempts.map(a=>a.chargedSeconds)).toEqual([60,0]);
    expect(result.trace[1].stopNodeId).toBe("ap-intake");
    expect(result.ledger.pools.find(p=>p.id==="clerk")!.usedSeconds).toBe(60);
  });
  it("changes arrival priority without renaming hypothetical identities",()=>{
    const g=prepared({approval:"pass"}), before=run(g);
    data(g,"ap-split").order="exception_first";
    const after=run(g);
    expect(before.trace.find(t=>t.disposition==="deferred")!.id).toBe("ee-1");
    expect(after.trace.find(t=>t.disposition==="deferred")!.id).toBe("se-1");
    expect(after.ledger.completed).toBe(9);
  });
  it.each([
    ["unknown",60,8,2,0,0,0],["fail",60,8,0,2,0,0],["pass",60,9,0,0,1,60],["pass",120,10,0,0,0,120],
  ] as const)("authority %s and %i seconds", (approval,signerCapacity,completed,held,rejected,deferred,sign)=>{
    const g=prepared({approval,signerCapacity});
    const result=run(g);
    expect(result.ledger).toMatchObject({completed,held,rejected,deferred,capacityUnknown:0,
      completedKnown:true,arrived:10,billedUnits:completed,contributionCents:null,revenueCents:null});
    expect(result.trace.map(t=>t.id)).toEqual(["ss-1","ss-2","ss-3","ss-4","ss-5","ss-6","ss-7","se-1","es-1","ee-1"]);
    expect(result.ledger.pools.map(p=>[p.id,p.usedSeconds,p.demandSeconds])).toEqual([
      ["clerk",720,720],["reviewer",1140,1140],["signer",sign,120]]);
    if(approval==="pass" && signerCapacity===60) {
      expect(result.trace[9].attempts.at(-1)).toMatchObject({requiredSeconds:60,remainingSeconds:0,
        chargedSeconds:0,status:"deferred",nodeId:"ap-sign"});
    }
    if(approval!=="pass") {
      expect(result.trace[7].gateId).toBe("authorized_release");
      expect(result.trace[7].nodeIds.at(-1)).toBe("ap-approval");
      expect(result.trace[7].reviewer).toBe("AP reviewer");
    }
  });
  it("the original 360s assumption defers before sign-off and retains the earlier clerk debit",()=>{
    const g=prepared({firstExceptionSeconds:360,approval:"pass",signerCapacity:120});
    const row=run(g).trace[9];
    expect(row.stopNodeId).toBe("ap-exception");
    expect(row.attempts.map(a=>[a.chargedSeconds,a.remainingSeconds])).toEqual([[60,540],[0,300]]);
    expect(row.edgeIds).not.toContain("ap-approval-sign");
  });
  it("keeps globally failed delivery blocked after charging work; does not equate a week with a promise",()=>{
    const g=prepared({approval:"pass",signerCapacity:120});
    Object.assign(data(g,"ap-demand"),{promisedDays:5,buyerMaxDays:3,gates:[{id:"delivery_window",state:"pass"}]});
    expect(run(g).ledger).toMatchObject({completed:0,rejected:10});
    data(g,"ap-demand").promisedDays=null;
    expect(run(g).ledger.held).toBe(10);
    data(g,"ap-demand").promisedDays=2;
    expect(run(g).ledger.completed).toBe(10);
  });
  it("retains 'after' signoff spend; unknown capacity is not zero or a release",()=>{
    const g=prepared({signerCapacity:120});
    data(g,"ap-approval").holdPlacement="after_exception";
    expect(run(g).ledger.pools.find(p=>p.id==="signer")!.usedSeconds).toBe(120);
    data(g,"ap-signer").availableSeconds=null;
    expect(run(g).ledger).toMatchObject({completed:8,capacityUnknown:2,completedKnown:false,
      completedBounds:{min:8,max:10},labourCents:null});
  });
  it("calculates exact positive and negative half-cent ties without rounding each pool",()=>{
    const g=prepared({approval:"pass",signerCapacity:120,signerRateCentsPerHour:15});
    data(g,"ap-demand").unitPriceCents=0;
    for(const n of g.nodes) if(n.data.family==="process" && n.id!=="ap-sign") n.data.rateCentsPerHour=0;
    expect(run(g).ledger).toMatchObject({labourCents:"1",contributionCents:"-1"});
    data(g,"ap-demand").unitPriceCents=1000000000000;
    expect(run(g).ledger.contributionCents).toBe("10000000000000");
  });
});

const initial = useBlueprint.getState();
afterEach(()=>{ vi.restoreAllMocks(); useBlueprint.setState(initial); localStorage.clear(); });
it("only upgrades via an explicitly bound child, then edits the joint plan atomically at schema 3",async()=>{
  const get=useBlueprint.getState;
  const g=raw(); const board=fromGraphPayload(g);
  useBlueprint.setState({...initial,...board,blueprintId:"bp",branchId:"br",rev:4,graphVersion:2,saveState:"saved"});
  vi.spyOn(api,"saveBranch").mockImplementation(async(id,rev)=>({id,rev:rev+1}));
  vi.spyOn(api,"forkBranch").mockImplementation(async(id,body):Promise<Branch>=>({
    id:body.child_id,blueprint_id:"bp",parent_id:id,parent_rev:body.base_rev,rev:0,graph:body.graph!,name:body.name,
  }));
  vi.spyOn(api,"readStudio").mockResolvedValue({meta:null,ground_truth_branch_id:null});
  vi.spyOn(api,"listBlueprints").mockResolvedValue({items:[]});
  vi.spyOn(api,"listLogs").mockResolvedValue({items:[]});
  vi.spyOn(api,"listDrills").mockResolvedValue({items:[]});
  expect(await get().upgradePlan({branchId:"br",baseRev:3,name:"Invalid",settings})).toBeNull();
  expect(api.forkBranch).not.toHaveBeenCalled();
  const child=await get().upgradePlan({branchId:"br",baseRev:4,name:"Second check",settings});
  expect(child).toBeTruthy();
  expect(api.forkBranch).toHaveBeenCalledWith("br",expect.objectContaining({upgrade:"routed-week/2",base_rev:4}));
  expect(api.saveBranch).not.toHaveBeenCalled();
  expect(get().graphVersion).toBe(3);
  expect(()=>get().applyQuickBar({volume:11})).toThrow();
  expect(get().updatePlan({branchId:child!,baseRev:0,settings:{...settings,approval:"pass"}})).toBe(true);
  await get().flushSave();
  expect(vi.mocked(api.saveBranch).mock.calls[0][2].schema_version).toBe(3);
  expect(get().history).toHaveLength(1);
  get().undo();
  expect(get().nodes.find(n=>n.id==="ap-approval")!.data.gates![0].state).toBe("unknown");
  await get().flushSave();
});
