import { describe, it, expect } from "vitest";
import ap from "../../../fixtures/studio/ap-plan.graph.json";
import joint from "../../../fixtures/studio/ap-joint.graph.json";
import bike from "../../../fixtures/studio/bike-joint.graph.json";
import { assessPlanPair, planLimits, toPlanProbeAxis, type PlanAxis } from "../../src/domain/planLimits";
import { fromBoardPayload, type GraphPayload } from "../../src/domain/snapshot";
import { projectVectorPlan } from "../../src/domain/planProjection";
import { simulateVectorPlan } from "../../src/engine/routedPlan.mjs";

const graph=(value:unknown=joint)=>structuredClone(value) as GraphPayload;
const card=(g:GraphPayload,id:string)=>g.nodes.find(n=>n.id===id)!.data;
const budget=(poolId:string):PlanAxis=>({kind:"capacity",poolId});
const time=(nodeId:string,poolId:string):PlanAxis=>({kind:"seconds",nodeId,poolId});
const run=(g:GraphPayload,axis:PlanAxis,target=10)=>planLimits(g,{axis,target})!;
const pass=()=>{
  const g=graph(ap);
  card(g,"ap-approval").gates![0].state="pass";
  card(g,"ap-signer").availableSeconds=120;
  return g;
};

describe("fixed-assignment limits",()=>{
  it.each([
    [budget("reviewer"),1140,1139,0,1140],
    [budget("signer"),120,119,0,120],
    [time("ap-exception","reviewer"),330,331,2,480],
    [time("ap-sign","signer"),60,61,2,0],
  ] as const)("certifies %j only when all arrivals release and the neighbor actually stops on this pool",(axis,met,miss,visits,fixedSeconds)=>{
    const g=pass(), old=structuredClone(g);
    const r=run(g,axis);
    expect(r).toMatchObject({proof:"certified",load:{visits,fixedSeconds},met:{value:met,served:10},
      miss:{value:miss,served:9,witness:{ordinal:10,disposition:"deferred"}}});
    expect(r.miss!.witness!.claims.filter(c=>c.status==="deferred").map(c=>c.poolId)).toEqual([axis.poolId]);
    expect(r.tested).toEqual(expect.arrayContaining([met,miss]));
    expect(r.omitted+r.tested.length).toBe(axis.kind==="seconds"?86400:1_000_000_001);
    expect(g).toEqual(old);
  });
  it("shows 40 vs 39 including the zero partner debit and a complementary time intervention",()=>{
    const r=run(graph(),budget("translator"));
    expect(r).toMatchObject({proof:"certified",current:{value:20,served:9,labourCents:"1733",contributionCents:null},
      met:{value:40,served:10,gained:1,lost:0,labourCents:"1823"},miss:{value:39,served:9,witness:{
        ordinal:10,first:"exception",second:"exception",attempt:1,chargedSeconds:390,claims:[
          {poolId:"signer",requiredSeconds:60,remainingSeconds:60,chargedSeconds:0,status:"withheld"},
          {poolId:"translator",requiredSeconds:20,remainingSeconds:19,chargedSeconds:0,status:"deferred"}]}},
      reduced:{availableSeconds:38,served:9},alternative:{axis:time("ap-sign","translator"),trial:{value:10,served:10}}});
    const dual=run(graph(),time("ap-sign","translator"));
    expect(dual).toMatchObject({proof:"certified",met:{value:10},miss:{value:11},
      load:{visits:2,fixedSeconds:0,capacity:20},alternative:{axis:budget("translator"),trial:{value:40,served:10}}});
  });
  it("binds every retry to the exact observed row but does not serialize its id",()=>{
    const r=run(graph(bike),budget("inspector"),6);
    expect(r).toMatchObject({proof:"certified",current:{value:60,served:5,retryAttempts:1,contributionCents:"12835"},
      met:{value:90,served:6,retryAttempts:1,contributionCents:"15635"},
      miss:{value:89,served:5,witness:{ordinal:4,chargedSeconds:330}},
      alternative:{axis:time("bike-safety","inspector"),trial:{value:20,served:6}}});
    const alternative=run(graph(bike),time("bike-safety","inspector"),6);
    expect(alternative).toMatchObject({proof:"certified",met:{value:20},miss:{value:21},load:{visits:3}});
    expect(JSON.stringify(r)).not.toMatch(/bike-Z|bike-A|Qualified service inspector/);
  });
  it("withholds a certificate when the neighbor blocks a retry that the proposal actually consumed",()=>{
    const g=graph();
    card(g,"ap-sign").retryEvents=[{ordinal:10,caseId:"ee-1",trigger:"verification_failed",secondOutcome:"pass"}];
    card(g,"ap-signer").availableSeconds=180;
    card(g,"ap-translator").availableSeconds=60;
    expect(run(g,budget("translator"))).toMatchObject({proof:"adjacent",load:null,met:{value:60},
      miss:{value:59,witness:{ordinal:10,attempt:2,chargedSeconds:470}}});
  });
  it.each(["fail","unknown"] as const)("retains terminal retry %s and forbids a capacity-only rescue",secondOutcome=>{
    const g=graph(bike);
    card(g,"bike-safety").retryEvents![0].secondOutcome=secondOutcome;
    expect(run(g,budget("inspector"),6)).toMatchObject({proof:"blocked",met:null,load:null,current:{served:4,held:1,
      witness:{ordinal:1,chargedSeconds:450,retryStop:secondOutcome==="fail"?"exhausted":"unconfirmed"}}});
  });
  it("never repairs a refused release or missing capacity by inventing a value",()=>{
    const g=graph(ap);
    expect(run(g,budget("signer"))).toMatchObject({proof:"blocked",current:{served:8,held:2},met:null});
    card(g,"ap-approval").gates![0].state="fail";
    expect(run(g,budget("signer"))).toMatchObject({proof:"blocked",current:{rejected:2},met:null});
    const x=graph();
    card(x,"ap-translator").availableSeconds=null;
    expect(run(x,budget("translator"))).toMatchObject({proof:"unknown",current:{served:null,gained:null,lost:null},met:null});
    expect(toPlanProbeAxis(x,budget("translator"))).toBeNull();
  });
  it("does not elevate disputed or unrelated pressure to a mathematical proof",()=>{
    const g=graph();
    card(g,"ap-sign").provenance={extraResources:"disputed"};
    expect(run(g,budget("translator")).proof).not.toBe("certified");
    delete card(g,"ap-sign").provenance;
    card(g,"ap-signer").availableSeconds=60;
    const report=run(g,budget("translator"));
    expect(report.proof).not.toBe("certified");
    expect(report.met).toBeNull();
  });
  it("does not optimize a partial target monotonically. A larger reviewer budget serves four fewer.",()=>{
    const g=pass(), a=card(g,"ap-split"),b=card(g,"ap-approval");
    const cases=["ee",...Array(8).fill("ss"),"es"];
    for(const [i,d] of [a,b].entries()) {
      d.order="observed";
      d.observedCases=cases.map((code,k)=>({id:"ANON-"+k,route:code[i]==="s"?"standard":"exception"}));
    }
    delete b.jointCounts;
    b.standardCases=9;b.exceptionCases=1;
    card(g,"ap-reviewer").availableSeconds=329;
    const report=run(g,budget("reviewer"),5);
    expect(report.current.served).toBe(5);
    expect(report.proof).toBe("adjacent");
    expect(report.met).toMatchObject({value:329,served:5});
    expect(report.miss).toMatchObject({value:330,served:1,gained:1,lost:5});
    expect(report.reason).toMatch(/non.?monotonic/i);
    expect(report.tested.length).toBeLessThanOrEqual(24);
    expect(report.tested.length+report.omitted).toBe(1_000_000_001);
    expect(report.load).toBeNull();
    expect(JSON.stringify(report)).not.toContain("ANON-");
  });
  it("rejects legacy graphs, unknown axes, malformed plans and out of range targets",()=>{
    const g=graph();
    for(const target of [0,11,1.1,Infinity]) expect(run(g,budget("signer"),target)).toBeNull();
    expect(run(g,budget("no-pool"))).toBeNull();
    expect(run(g,time("ap-sign","clerk"))).toBeNull();
    expect(run({...g,schema_version:2},budget("signer"))).toBeNull();
    expect(run({...g,edges:[]},budget("signer"))).toBeNull();
    expect(run({...g,schema_version:3},budget("signer"))).toBeNull();
  });
  it("maps only one exact named scalar to a branch replay recipe",()=>{
    const g=graph();
    expect(toPlanProbeAxis(g,budget("translator"))).toEqual({kind:"capacity",node_id:"ap-translator",secondary_index:null});
    expect(toPlanProbeAxis(g,time("ap-sign","signer"))).toEqual({kind:"primary",node_id:"ap-sign",secondary_index:null});
    expect(toPlanProbeAxis(g,time("ap-sign","translator"))).toEqual({kind:"secondary",node_id:"ap-sign",secondary_index:0});
    expect(toPlanProbeAxis(g,time("ap-sign","clerk"))).toBeNull();
  });
  it("can summarize fault scenarios but not collapse a new cohort into a matching stress result",()=>{
    const side=(g:GraphPayload)=>{
      const {nodes,edges}=fromBoardPayload(g);
      const spec=projectVectorPlan(nodes,edges,10).spec!;
      return {spec,result:simulateVectorPlan(spec)};
    };
    const g=graph(), before=side(g);
    card(g,"ap-approval").gates![0].state="fail";
    expect(assessPlanPair(before,side(g),budget("translator"))).toMatchObject({
      current:{served:9},changed:{served:8,rejected:2,gained:0,lost:1}});
    card(g,"ap-split").order="exception_first";
    expect(assessPlanPair(before,side(g),budget("translator"))).toBeNull();
  });
});
