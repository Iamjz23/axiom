import { describe,it,expect } from "vitest";
import { studyCapacity, sameStress } from "../../src/domain/optionStudy";

describe("stress_rounding_is_part_of_the_recipe",()=>{
  it.each([[0,0,0],[1,1,0],[19,19,18],[20,19,19],[1140,1083,1083],[1141,1084,1083]])(
    "checks both versions at %d s", (available,legacy,next)=>{
      const old=studyCapacity(available,500,"remove_floor_v1");
      const current=studyCapacity(available,500);
      expect(old).toEqual({recipe:"remove_floor_v1",available,cutBps:500,realized:legacy,changed:legacy!==available});
      expect(current).toEqual({recipe:"retained_floor_v1",available,cutBps:500,realized:next,changed:next!==available});
      expect(sameStress(old,current)).toBe(false);
      expect(sameStress(current,{...current})).toBe(true);
      expect(sameStress(current,{...current,realized:next+1})).toBe(false);
      if(available===1141) expect([old.realized>=1084,current.realized>=1084]).toEqual([true,false]);
    });
  it("agrees with legacy 5% calculations at every residue and domain endpoint",()=>{
    // At 5% all residues recur every 20 seconds. Products remain below 10^13,
    // and noninteger results are at least .05 from the next integer.
    for(const base of [0,20,1120,999_999_980]) for(let n=base;n<=base+20;n++){
      expect(studyCapacity(n,500,"remove_floor_v1").realized).toBe(n-Math.floor(n/20));
      expect(studyCapacity(n,500,"retained_floor_v1").realized).toBe(Math.floor(n*95/100));
    }
  });
  it("refuses missing, unbounded and malformed input instead of rounding or clamping",()=>{
    for(const n of [-1,0.1,1_000_000_001,NaN,Infinity]) expect(()=>studyCapacity(n,50)).toThrow();
    for(const n of [-1,0.1,10001,NaN,Infinity]) expect(()=>studyCapacity(1,n)).toThrow();
    expect(()=>studyCapacity(1,0,"unrecognized" as never)).toThrow();
    expect(studyCapacity(1_000_000_000,10000).realized).toBe(0);
    expect(studyCapacity(1141,0).changed).toBe(false);
    expect(sameStress(studyCapacity(20,500),studyCapacity(21,900))).toBe(false);
  });
});


import ap from "../../../fixtures/studio/ap.axiom.json";
import ap4 from "../../../fixtures/studio/ap-joint.graph.json";
import { fromBoardPayload, type GraphPayload } from "../../src/domain/snapshot";
import { planDigest } from "../../src/domain/sequentialView";
import { semanticDigest } from "../../src/domain/semantic";
import { studyOptions, type StudyRequest, type StudyAlternative } from "../../src/domain/optionStudy";
import type { GhostInput } from "../../src/domain/synthesis";

const fresh = (g: unknown = ap.graph) => structuredClone(g) as GraphPayload;
const data = (g: GraphPayload, id: string) => g.nodes.find(n => n.id === id)!.data;
function ghost(id: string, active_seconds: number, change: Partial<GhostInput> = {}): StudyAlternative {
  return {id, kind:"ghost", input:{version:1, engine_version:"routed-week/1", node_id:"ap-exception",
    kind:"standardize",active_seconds,review_seconds:null,auto_pass_bps:null,escape_bps:null,
    escaped_error_cents:null,review_rate_cents_per_hour:null,gross_savings_cents:null,automation_fee_cents:null,
    fallback_owner:null,...change}};
}
function request(g: GraphPayload, alternatives:StudyAlternative[]=[ghost("manual",270)]): StudyRequest {
  const {nodes,edges,requestedUnits:volume} = fromBoardPayload(g);
  const v=g.schema_version;
  return {version:1,binding:{blueprintId:"b",branchId:"a",revision:4,graphVersion:v,preview:false,
    session:1,sequence:1,computationDigest:v===3||v===4?planDigest(nodes,edges,volume,v):semanticDigest(nodes,edges,{titles:true}),
    evidenceGeneration:"synthetic",policyGeneration:"local"},detail:true,volume,rounding:"retained_floor_v1",
    objective:{target:volume,burdenPools:["reviewer"],mandatory:["service","demand"]},alternatives,stresses:[]};
}
function study(g:GraphPayload,r:StudyRequest) {
  const before=structuredClone({g,r});
  const res=studyOptions(g,r);
  expect({g,r}).toEqual(before);
  return res;
}
const mix={id:"three",relevance:0,kind:"mix" as const,exceptions:3};
const cut={id:"cut",relevance:1,kind:"capacity" as const,poolId:"reviewer",basis:"candidate" as const,cutBps:500};
const assist=(bps:number,extra:Partial<GhostInput>={})=>ghost("assist"+bps,180,{kind:"assist",
  review_seconds:90,auto_pass_bps:bps,fallback_owner:"AP lead",...extra});
describe("bounded local study",()=>{
  it("C18: each stress has its own unchanged control; counted direct runs and no cross-context savings",()=>{
    const g=fresh();
    const r=request(g,[ghost("fit",330),ghost("miss",331),ghost("manual",270)]);
    r.stresses=[mix,cut];
    const out=study(g,r);
    expect(out).toMatchObject({complete:true,scheduledCells:12,missingCells:0,evaluations:12});
    expect(out.cells.map(c=>c.served)).toEqual([9,10,9,10, 9,9,9,9, 9,9,9,10]);
    expect(out.cells.slice(0,4).map(c=>c.pools.find(p=>p.poolId==="reviewer"))).toMatchObject([
      {demandTicks:"12000000",usedTicks:"8400000"},{demandTicks:"11400000",usedTicks:"11400000",remainingTicks:"0"},
      {demandTicks:"11420000",usedTicks:"8110000"},{demandTicks:"10200000",usedTicks:"10200000"}]);
    expect(out.cells[1]).toMatchObject({firstStop:null,firstGain:10,firstChanged:{ordinal:10}});
    expect(out.cells[8].capacity).toMatchObject({available:1140,realized:1083});
    expect(out.summaries.find(s=>s.optionId==="fit")?.firstFailure).toBe("three");
  });
  it("C19/C20: ceil, paid prefill, failed check, separate witnesses",()=>{
    const g=fresh();
    const r=request(g,[assist(3333),assist(3334),ghost("prefill",216,{kind:"prefill",review_seconds:36})]);
    r.stresses=[mix];
    const cells=study(g,r).cells.slice(5);
    expect(cells.map(c=>[c.tax?.reviewSeconds,c.served,c.pools.find(p=>p.poolId==="reviewer")?.demandTicks]))
      .toEqual([[61,9,"11430000"],[60,10,"11400000"],[undefined,9,"11760000"]]);
    expect(cells[2].firstStop).toMatchObject({ordinal:10,priorSeconds:276,
      claims:[{poolId:"reviewer",requiredSeconds:36,remainingSeconds:0,chargedSeconds:0}]});
    expect(cells[2].firstChanged).toBeNull();
  });
  it("C22: simultaneous partners are withheld at 39 with 390 earlier seconds retained",()=>{
    const g=fresh(ap4);
    data(g,"ap-translator").availableSeconds=39;
    const r=request(g,[{id:"translator",kind:"scalar",axis:{kind:"capacity",poolId:"translator"},value:40}]);
    const out=study(g,r);
    expect(out.cells.map(c=>c.served)).toEqual([9,10]);
    expect(out.cells[0].firstStop).toMatchObject({priorSeconds:390,claims:[
      {poolId:"signer",remainingSeconds:60,chargedSeconds:0},{poolId:"translator",remainingSeconds:19,chargedSeconds:0}]});
    expect(out.cells[1].firstGain).toBe(10);
  });
});


import { seedNodes, seedEdges } from "../../src/domain/seed";
import { toGraphPayload } from "../../src/domain/snapshot";
import ap3 from "../../../fixtures/studio/ap-plan.graph.json";
import * as routed from "../../src/engine/routed.mjs";
import { vi } from "vitest";

describe("study contract and limits",()=>{
  it.each([[5,2,10,40,2500,279,280],[11,5,30,10,1000,210,211],[10,5,30,10,1000,170,170]])(
    "serial schema 2 preserves exact expected ticks for q=%d, without ordinals",(q,b,s,t,r,capacity,total)=>{
      const g=fresh(toGraphPayload(seedNodes,seedEdges,2));
      data(g,"demand").requestedUnits=q;
      data(g,"operator-pool").availableSeconds=capacity;
      Object.assign(data(g,"print"),{batchSize:b,setupSeconds:s,activeSeconds:t,reworkBps:r});
      const req=request(g,[ghost("manual",t-1,{engine_version:"serial-week/1",node_id:"print"})]);
      req.objective.burdenPools=["operator"];
      const out=study(g,req);
      expect(out.complete).toBe(true);
      expect(out.cells[0].pools[0].demandTicks).toBe(String(total*10000));
      expect(out.cells[0].served===q).toBe(capacity>=total);
      for(const c of out.cells) expect(c).toMatchObject({gained:null,lost:null,firstStop:null,firstChanged:null});
    });
  it("keeps the exact sign before cent rounding; a priced draft is not an earned benefit",()=>{
    const g=fresh();
    const priced=(rate:number,loss:number|null)=>({...assist(7500,{escape_bps:rate,escaped_error_cents:loss,
      review_rate_cents_per_hour:3600,gross_savings_cents:120,automation_fee_cents:20}),id:"risk"+rate});
    const req=request(g,[priced(103,10000),priced(104,10000),priced(105,null)]);
    req.objective.mandatory.push("risk","contribution");
    const out=study(g,req);
    expect(out.cells.slice(1).map(c=>[c.tax?.reviewSeconds,c.tax?.netCents,c.tax?.status])).toEqual(
      [[23,"0","positive"],[23,"-1","negative"],[23,null,"unknown"]]);
    expect(out.cells.every(c=>c.contributionCents===null)).toBe(true);
    expect(out.frontier).toEqual([]);
  });
  it("20 cells are 20 direct probes, including fresh controls, never nested searches",()=>{
    const g=fresh();
    const req=request(g,[ghost("manual",270),ghost("prefill",216,{kind:"prefill",review_seconds:36}),assist(7500)]);
    req.stresses=[mix,cut,{kind:"priority",id:"first",relevance:0},{kind:"full_review",id:"full",relevance:1}];
    const spy=vi.spyOn(routed,"simulateRouted");
    try {
      const out=study(g,req);
      expect(out).toMatchObject({complete:true,scheduledCells:20,missingCells:0,evaluations:20});
      expect(spy).toHaveBeenCalledTimes(20);
      expect(out.cells.at(-1)?.tax?.reviewSeconds).toBe(90);
      expect(out.cells.at(-1)?.pools.find(p=>p.poolId==="reviewer")?.demandTicks).toBe("10200000");
      expect(out.cells.filter(c=>c.optionId==="control")).toHaveLength(5);
    } finally {spy.mockRestore();}
  });
  it("rejects input drift, identical recipes, duplicate setters and unsupported plan edits",()=>{
    const g=fresh();
    const r=request(g);
    const one=r.alternatives[0];
    for(const patch of [{volume:11},{rounding:"remove_floor_v1"},{version:2},
        {alternatives:[one,{...one,id:"alias"}]}, {alternatives:[{...one,gate:"pass"}]},
        {alternatives:[ghost("noop",360)]},{alternatives:[ghost("bad",216,{kind:"prefill"})]},
        {stresses:[mix,{...mix,id:"duplicate"}]}, {stresses:[{...cut,secondSetter:1}]},
        {alternatives:[one,one,one,one]},{stresses:[mix,mix,mix,mix,mix]}, {objective:{...r.objective,burdenPools:[]}}]){
      const out=study(g,{...r,...patch} as StudyRequest);
      expect(out.complete).toBe(false);
      expect(out.frontier).toEqual([]);
      expect(out.reason).toBeTruthy();
    }
    data(g,"ap-demand").decisionOwner="Other";
    expect(study(g,r)).toMatchObject({reason:"stale_graph",evaluations:0});
    delete data(g,"ap-demand").decisionOwner;
    expect(study(g,request(g)).status).toBe("unresolved");
    const plan=fresh(ap4);
    expect(study(plan,request(plan))).toMatchObject({complete:false,evaluations:0});
  });
  it("does not reclassify a measured list to fit a stress",()=>{
    const g=fresh();
    const d=data(g,"ap-split");
    d.order="observed";d.observedCases=Array.from({length:10},(_,i)=>({id:"case-"+i,route:i<8?"standard":"exception"}));
    delete d.standardCases;delete d.exceptionCases;delete d.missingCases;
    const r=request(g);r.stresses=[mix];
    expect(study(g,r)).toMatchObject({complete:false,frontier:[],missingCells:2,reason:"observed_or_invalid_mix"});
  });
  it("C24 invalid shape, cycle, duplicate pool and 10001 arrivals never fall back to a legacy graph",()=>{
    const rcp:StudyAlternative={id:"quick",kind:"scalar",axis:{kind:"seconds",nodeId:"ap-sign",poolId:"signer"},value:50};
    const invalid=fresh(ap4),cycle=fresh(ap4),duplicate=fresh(ap4),large=fresh(ap4),missing=fresh(ap4);
    invalid.nodes=invalid.nodes.filter(n=>n.data.family!=="decision");
    cycle.edges.find(e=>e.id==="ap-sign-outcome")!.target="ap-intake";
    data(duplicate,"ap-signer").resourceId="reviewer";
    data(large,"ap-demand").requestedUnits=10001;
    missing.edges=missing.edges.filter(e=>e.id!=="ap-signer-sign");
    delete data(missing,"ap-sign").resourceId;
    for(const g of [invalid,cycle,duplicate,large,missing])
      expect(study(g,request(g,[rcp]))).toMatchObject({complete:false,frontier:[],evaluations:0});
  });
  it("secondary means exactly the marked partner, not the primary; percent is applied after editing",()=>{
    const g=fresh(ap4);
    const r=request(g,[{id:"faster",kind:"scalar",axis:{kind:"seconds",poolId:"translator",nodeId:"ap-sign"},value:19},
      {id:"boost",kind:"scalar",axis:{kind:"capacity",poolId:"translator"},value:42}]);
    r.stresses=[{...cut,poolId:"translator"}];
    const result=study(g,r);
    expect(result.cells[1].pools.find(p=>p.poolId==="translator")?.demandTicks).toBe("380000");
    expect(result.cells[1].pools.find(p=>p.poolId==="signer")?.demandTicks).toBe("1200000");
    expect(result.cells[5].capacity).toMatchObject({available:42,realized:39});
    expect(result.summaries[2].issues).toContain("different_pressure");
  });
  it("first changed case and first stop can differ; occupying less on a different served set cannot win",()=>{
    const g=fresh(ap3);
    data(g,"ap-approval").gates![0].state="pass";
    data(g,"ap-signer").availableSeconds=120;
    data(g,"ap-file").activeSeconds=76;
    const r=request(g,[{id:"slower",kind:"scalar",axis:{kind:"seconds",nodeId:"ap-file",poolId:"clerk"},value:83}]);
    r.objective.mandatory.push("occupied");
    const out=study(g,r);
    expect(out.cells[1]).toMatchObject({served:9,firstGain:10,firstLoss:9,firstChanged:{ordinal:9},lost:1,gained:1});
    expect(out.summaries[1].issues).toEqual(expect.arrayContaining(["displaced","different_completed_set"]));
  });
  it("irrelevant gate and never-reached retry abort the verdict without suppressing valid earlier cells",()=>{
    const g=fresh(ap4);
    const req=request(g,[{id:"lower",kind:"scalar",axis:{kind:"capacity",poolId:"translator"},value:39}]);
    for(const fault of [{kind:"retry" as const,nodeId:"ap-sign",ordinal:9},{kind:"unknown" as const,nodeId:"ap-split"}]){
      req.stresses=[{id:"bad",relevance:1,...fault}];
      expect(study(g,req)).toMatchObject({scheduledCells:4,complete:false,missingCells:2,frontier:[],status:"incomplete"});
    }
  });
});


describe("eligibility before reducing the local frontier",()=>{
  it("priority is a declared cross-order diagnostic only; pair class occurrences, not shifted rows",()=>{
    const g=fresh();
    const r=request(g,[ghost("one",331)]);
    r.stresses=[{kind:"priority",id:"reorder",relevance:0}];
    const out=study(g,r);
    expect(out.cells[2]).toMatchObject({served:9,priorityDelta:{gained:1,lost:1,firstGain:2,firstLoss:8}});
    expect(out.cells[3]).toMatchObject({served:9,gained:0,lost:0});
  });
  it("keeps the same failure ordinal before and after detail, with the exact scenario ordering",()=>{
    const g=fresh();
    const r=request(g,[ghost("fit",330)]);
    r.stresses=[{...cut,id:"far",cutBps:700},mix,{...cut,id:"near",cutBps:100}];
    r.stresses[1].relevance=2;
    const a=study(g,{...r,detail:false}), b=study(g,r);
    expect(a.summaries[1]).toMatchObject({firstFailure:"near",affectedOrdinal:10});
    expect(a.summaries).toEqual(b.summaries);
    expect(a.cells.every(c=>!c.firstStop&&!c.firstChanged)).toBe(true);
  });
  it("unresolved service never defeats a known alternative; missing mandatory price suppresses a financial frontier",()=>{
    const g=fresh();
    const r=request(g,[ghost("fit",330),ghost("manual",270)]);
    const raw=study(g,r);
    expect(raw.frontier).toEqual(["manual"]);
    const paid=study(g,{...r,objective:{...r.objective,mandatory:["service","contribution"]}});
    expect(paid).toMatchObject({status:"unresolved",frontier:[]});
    expect(paid.cells.map(c=>c.served)).toEqual([9,10,10]);
    const noOwner=study(g,request(g,[assist(7500,{fallback_owner:null})]));
    expect(noOwner.summaries[1].issues).toContain("fallback_owner");
  });
  it("rejects total stage budget overflow before any execution",()=>{
    const g=fresh(ap3);
    data(g,"ap-demand").requestedUnits=10000;
    for(const id of ["ap-split","ap-approval"]) Object.assign(data(g,id),{standardCases:10000,exceptionCases:0});
    data(g,"ap-approval").jointCounts={ss:10000,se:0,es:0,ee:0};
    const old=g.edges.find(e=>e.id==="ap-intake-split")!;
    for(let i=0;i<24;i++){
      const id="step-"+i;
      g.nodes.push({...g.nodes.find(n=>n.id==="ap-intake")!,id});
      g.edges.push({...old,id:"wire-"+i,target:id});
      old.source=id;
    }
    const result=study(g,request(g,[{id:"time",kind:"scalar",axis:{kind:"capacity",poolId:"reviewer"},value:2000}]));
    expect(result).toMatchObject({complete:false,evaluations:0,frontier:[]});
  });
});


describe("effective delivery authority before comparing local alternatives",()=>{
  for(const schema of [1,2,3,4] as const) it("checks both delivery terms and merged gates in schema "+schema,()=>{
    const source=schema===1?toGraphPayload(seedNodes,seedEdges,1):schema===2?ap.graph:schema===3?ap3:ap4;
    const cases=[
      [2,null,false,"unknown"],[null,4,false,"unknown"],[null,null,true,"unknown"],
      [2,null,true,"unknown"],[null,4,true,"unknown"],[5,4,true,"fail"],[5,4,false,"fail"],
      [2,4,false,"pass"],[2,4,true,"pass"],[null,null,false,"pass"],
    ] as const;
    for(const [promise,deadline,explicit,state] of cases){
      const g=fresh(source);
      const d=data(g,schema===1?"demand":"ap-demand");
      d.promisedDays=promise;
      d.buyerMaxDays=deadline;
      if(schema===1) data(g,"print").gates=[];
      else {
        d.unitPriceCents=100;
        data(g,"ap-reviewer").availableSeconds=1200;
        if(schema>=3) data(g,"ap-signer").availableSeconds=120;
        if(schema===4) data(g,"ap-translator").availableSeconds=40;
      }
      if(schema===3) data(g,"ap-approval").gates![0].state="pass";
      if(explicit) d.gates=[{id:"delivery_window",state:"pass",reviewer:"account lead"}];
      const r=request(g,[schema===1?ghost("quick",500,{engine_version:"serial-week/1",node_id:"print"}):
        schema===2?ghost("quick",270):{id:"quick",kind:"scalar",axis:{kind:"seconds",nodeId:"ap-exception",poolId:"reviewer"},value:270}]);
      if(schema===1) r.objective.burdenPools=["operator"];
      const out=study(g,r);
      const label=JSON.stringify({promise,deadline,explicit,state});
      expect(out.complete,label).toBe(true);
      if(state==="pass"){
        expect(out.frontier.length,label).toBeGreaterThan(0);
      }else{
        if(schema!==1){
          expect(out.cells.map(c=>[c.served,c.held,c.rejected]),label).toEqual(
            Array(2).fill(state==="unknown"?[0,10,0]:[0,0,10]));
        }
        expect(out.frontier,label).toEqual([]);
        expect(out.summaries.every(s=>s.issues.includes("authority")),label).toBe(true);
      }
    }
  });
});


describe("V5 scenario grammar",()=>{
  for(const schema of [1,2] as const) it("C24 refuses jointCounts in legacy schema "+schema+" before evaluation",()=>{
    for(const value of [{ss:7,se:1,es:1,ee:1},null]){
      const g=fresh(schema===1?toGraphPayload(seedNodes,seedEdges,1):ap.graph);
      data(g,schema===1?"print":"ap-split").jointCounts=value;
      const r=request(g,[schema===1?ghost("quick",500,{engine_version:"serial-week/1",node_id:"print"}):ghost("quick",270)]);
      if(schema===1) r.objective.burdenPools=["operator"];
      expect(study(g,r)).toMatchObject({complete:false,reason:"invalid_graph",evaluations:0,frontier:[]});
    }
  });
  it("7/3 assistance loses its tenth completion under mandatory full review",()=>{
    const g=fresh();
    Object.assign(data(g,"ap-split"),{standardCases:7,exceptionCases:3});
    const r=request(g,[assist(7500)]);
    r.stresses=[{kind:"full_review",id:"all",relevance:1}];
    const out=study(g,r);
    expect(out.cells.filter(c=>c.optionId==="assist7500").map(c=>[c.tax?.reviewSeconds,c.served,
      c.pools.find(p=>p.poolId==="reviewer")?.demandTicks])).toEqual([[23,10,"10290000"],[90,9,"12300000"]]);
    expect(out.summaries[1]).toMatchObject({firstFailure:"all",affectedOrdinal:10});
  });
});
