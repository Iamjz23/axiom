import { describe, expect, it } from "vitest";
import ap3 from "../../../fixtures/studio/ap-plan.graph.json";
import ap4 from "../../../fixtures/studio/ap-joint.graph.json";
import bike3 from "../../../fixtures/studio/bike-plan.graph.json";
import bike4 from "../../../fixtures/studio/bike-joint.graph.json";
import legacy from "../../../fixtures/studio/ap.axiom.json";
import { planLimits, type PlanAxis } from "../../src/domain/planLimits";
import { planSetback } from "../../src/domain/planProbe";
import { fromBoardPayload, type GraphPayload } from "../../src/domain/snapshot";
import { projectPlan, projectVectorPlan } from "../../src/domain/planProjection";
import { simulatePlan, simulateVectorPlan } from "../../src/engine/routedPlan.mjs";

const fresh = (source:unknown) => structuredClone(source) as GraphPayload;
const data = (g:GraphPayload,id:string) => g.nodes.find(n=>n.id===id)!.data;
const capacity = (poolId:string):PlanAxis => ({kind:"capacity",poolId});
const seconds = (nodeId:string,poolId:string):PlanAxis => ({kind:"seconds",nodeId,poolId});

function ap(signer = 120) {
  const g = fresh(ap3);
  data(g,"ap-approval").gates![0].state="pass";
  data(g,"ap-signer").availableSeconds=signer;
  return g;
}
function observed(g:GraphPayload) {
  const routes=["ee","ss","ss","ss","ss","ss","ss","ss","se","es"];
  for(const [k,id] of ["ap-split","ap-approval"].entries()) {
    const d=data(g,id);
    d.order="observed";
    delete d.jointCounts;
    d.observedCases=routes.map((r,i)=>({id:"case-"+(99-i),route:r[k]==="s"?"standard":"exception"}));
  }
  return g;
}
function bike(tech=1200) {
  const g = fresh(bike3);
  data(g,"bike-inspection").gates![0].state="pass";
  data(g,"bike-technician").availableSeconds=tech;
  return g;
}
function retry(outcome:"pass"|"unknown"|"fail"="pass") {
  const g=fresh(ap4);
  data(g,"ap-signer").availableSeconds=180;
  data(g,"ap-translator").availableSeconds=60;
  data(g,"ap-sign").retryEvents=[{ordinal:8,caseId:"se-1",trigger:"verification_failed",secondOutcome:outcome}];
  return g;
}

// Only alter the named physical quantity. Independent replay never calls the
// frontier generator or any edit helper, and cannot silently swap the engine.
function replay(source:GraphPayload, axis:PlanAxis, value:number) {
  const g=fresh(source);
  if(axis.kind==="capacity") {
    g.nodes.find(n=>n.data.family==="constraint" && n.data.resourceId===axis.poolId)!.data.availableSeconds=value;
  } else {
    const d=data(g,axis.nodeId);
    if(d.resourceId===axis.poolId) d.activeSeconds=value;
    else d.extraResources!.find(r=>r.resourceId===axis.poolId)!.activeSeconds=value;
  }
  const {nodes,edges,requestedUnits}=fromBoardPayload(g);
  return g.schema_version===4
    ? simulateVectorPlan(projectVectorPlan(nodes,edges,requestedUnits).spec!)
    : simulatePlan(projectPlan(nodes,edges,requestedUnits).spec!);
}

// Hand boundaries from the two independent fixture tables. Capacity is the
// minimum total; duration is the maximum per visit after fixed work in that
// same pool. A second attempt counts even though its node ID is unchanged.
const tightDesk=ap();
data(tightDesk,"ap-clerk").availableSeconds=720;
const cliffs:[string,GraphPayload,PlanAxis,number,number,number][]=[
  ["AP3: 2 signatures of 60",ap(60),capacity("signer"),120,119,10],
  ["AP3: 2 signatures sharing 60",ap(60),seconds("ap-sign","signer"),30,31,10],
  ["AP3: 8x60 plus 2x330",ap(),capacity("reviewer"),1140,1139,10],
  ["AP3: 2x330 after 480",ap(),seconds("ap-exception","reviewer"),330,331,10],
  ["AP3: 8 filings share the final 600",ap(),seconds("ap-file","clerk"),75,76,10],
  ["AP3: 8 filings share the final 120",tightDesk,seconds("ap-file","clerk"),15,16,10],
  ["AP4: 2 translations of 20",fresh(ap4),capacity("translator"),40,39,10],
  ["AP4: 2 translations sharing 20",fresh(ap4),seconds("ap-sign","translator"),10,11,10],
  ["AP4: 3 signatures with retry",retry(),capacity("signer"),180,179,10],
  ["AP4: 3 translations with retry",retry(),capacity("translator"),60,59,10],
  ["AP4: 3 translations sharing 60",retry(),seconds("ap-sign","translator"),20,21,10],
  ["Bike3: 480 quick + 600 deep + 240 safety",bike(),capacity("technician"),1320,1319,6],
  ["Bike3: safety after 1080",bike(),seconds("bike-safety","technician"),60,61,6],
  ["Bike3: deep after 720",bike(),seconds("bike-deep","technician"),240,241,6],
  ["Bike4: 2 inspections plus 1 retry",fresh(bike4),capacity("inspector"),90,89,4],
  ["Bike4: 3 inspections sharing 60",fresh(bike4),seconds("bike-safety","inspector"),20,21,4],
];

describe("fixed ordered cohort: one-second frontier oracles",()=>{
  for(const [name,g,axis,met,miss,firstStop] of cliffs) it(name,()=>{
    const original=fresh(g), target=fromBoardPayload(g).requestedUnits;
    const report=planLimits(g,{axis,target});
    expect(report).toMatchObject({proof:"certified",axis,target,
      met:{value:met,served:target},miss:{value:miss,served:target-1,deferred:1}});
    expect(report!.tested).toEqual(expect.arrayContaining([met,miss]));
    const success=replay(g,axis,met), short=replay(g,axis,miss);
    expect(success.ledger.completed).toBe(target);
    expect(short.trace.filter(c=>c.disposition!=="completed").map(c=>c.ordinal)).toEqual([firstStop]);
    expect(short.trace.map(t=>[t.id,t.first,t.second])).toEqual(success.trace.map(t=>[t.id,t.first,t.second]));
    expect(short.ledger.labourCents).toBe(report!.miss!.labourCents);
    expect(success.ledger.contributionCents).toBe(report!.met!.contributionCents);
    expect(g).toEqual(original);
  });

  it("the affordable partner is not charged when the other claim is one second short",()=>{
    const report=planLimits(fresh(ap4),{axis:capacity("translator"),target:10})!;
    expect(report.miss).toMatchObject({value:39,usedSeconds:20,labourCents:"1733",
      witness:{ordinal:10,chargedSeconds:390,attempt:1,disposition:"deferred"}});
    expect(report.miss!.witness!.claims).toEqual(expect.arrayContaining([
      expect.objectContaining({poolId:"signer",status:"withheld",remainingSeconds:60,chargedSeconds:0}),
      expect.objectContaining({poolId:"translator",status:"deferred",remainingSeconds:19,chargedSeconds:0}),
    ]));
  });

  it("more reviewer time can complete fewer observed cases: no global partial-target certificate",()=>{
    const g=observed(ap());
    const axis=capacity("reviewer"), target=5;
    data(g,"ap-reviewer").availableSeconds=329;
    const original=fresh(g);
    // At 329 the first case cannot debit 330. The next five each debit 60.
    // At 330 only the first can finish. At 570 it and four others finish.
    for(const [amount,completed] of [[299,4],[300,5],[329,5],[330,1],[569,4],[570,5]]) {
      expect(replay(g,axis,amount).ledger.completed).toBe(completed);
    }
    const report=planLimits(g,{axis,target})!;
    expect(report).toMatchObject({proof:"adjacent",met:{value:329,served:5},miss:{value:330,served:1,gained:1,lost:5},load:null});
    expect(report.reason).toMatch(/non.?monoton/i);
    expect(report.reason).toMatch(/tested values only/i);
    expect(report.reason).not.toMatch(/no solution|globally optimal|minimum required/i);
    expect(report.tested).toEqual(expect.arrayContaining([329,330]));
    expect(new Set(report.tested).size).toBe(report.tested.length);
    expect(report.tested.length).toBeLessThanOrEqual(24);
    expect(report.omitted).toBe(1_000_000_001-report.tested.length);
    for(const t of [report.current,report.met,report.miss]) {
      if(t) expect(t.served).toBe(replay(g,axis,t.value!).ledger.completed);
    }
    expect(g).toEqual(original);
  });

  it("a one-second feasible island can hide between samples: absence is not infeasibility",()=>{
    const g=observed(fresh(ap4)), axis=capacity("reviewer");
    data(g,"ap-clerk").availableSeconds=720;
    data(g,"ap-reviewer").availableSeconds=1000;
    data(g,"ap-exception").activeSeconds=301;
    // #1 needs both 301 reviewer and 599 clerk. Below 301 neither is
    // debited; at/above 301 only #1 fits as it consumes almost all the desk.
    data(g,"ap-exception").extraResources=[{resourceId:"clerk",activeSeconds:599,rateCentsPerHour:2200}];
    for (const [n,count] of [[299,4],[300,5],[301,1],[1_000_000_000,1]])
      expect(replay(g,axis,n).ledger.completed).toBe(count);
    const report=planLimits(g,{axis,target:5})!;
    expect(report.proof).toBe("sampled");
    expect(report.tested).not.toContain(300);
    expect(report.tested.length).toBeLessThanOrEqual(24);
    expect(report.tested.length+report.omitted).toBe(1_000_000_001);
    expect(report).toMatchObject({load:null,met:null,current:{served:1}});
    expect(report.reason).toMatch(/tested values only/i);
    expect(report.reason).not.toMatch(/impossible|no solution|not feasible|optimum/i);
  });

  it("a second-attempt loss is an adjacent witness, not a fixed-visit proof",()=>{
    const g=retry();
    Object.assign(data(g,"ap-sign").retryEvents![0],{ordinal:10,caseId:"ee-1"});
    const report=planLimits(g,{axis:capacity("signer"),target:10})!;
    expect(report).toMatchObject({proof:"adjacent",load:null,met:{served:10,value:180},miss:{value:179,served:9,
      witness:{ordinal:10,attempt:2,chargedSeconds:470,disposition:"deferred"}}});
    expect(report.miss!.witness!.claims.map(c=>c.chargedSeconds)).toEqual([0,0]);
  });

  it("a failed second result keeps both debits but cannot be assigned to the unselected case",()=>{
    const g=retry(), original=fresh(g), axis=capacity("signer");
    const fault={kind:"retry" as const,nodeId:"ap-sign",ordinal:8};
    const answer=planSetback(g,axis,fault);
    expect(answer).toMatchObject({current:{served:10,labourCents:"1913"},changed:{served:9,held:1,
      usedSeconds:180,labourCents:"1913",witness:{ordinal:8,attempt:2,chargedSeconds:280,retryStop:"exhausted"}}});
    expect(planSetback(g,axis,{...fault,ordinal:10})).toBeNull();
    expect(g).toEqual(original);
  });

  for(const state of ["unknown","fail"] as const) {
    it(state+" after both joint charges holds or rejects, never refunds already consumed time",()=>{
      const g=fresh(ap4);
      data(g,"ap-approval").holdPlacement="after_exception";
      data(g,"ap-translator").availableSeconds=40;
      const prior=fresh(g);
      const result=planSetback(g,capacity("translator"),{kind:state==="unknown"?"unknown":"refused",nodeId:"ap-approval"});
      expect(result).toMatchObject({current:{served:10,labourCents:"1823"},changed:{served:8,labourCents:"1823",
        usedSeconds:40,held:state==="unknown"?2:0,rejected:state==="fail"?2:0,witness:{ordinal:8,chargedSeconds:200}}});
      expect(g).toEqual(prior);
    });
    it(state+" authority cannot be removed by a staffing limit",()=>{
      const g=fresh(ap4);
      data(g,"ap-approval").gates![0].state=state;
      const report=planLimits(g,{axis:capacity("translator"),target:10})!;
      expect(report.proof).not.toBe("certified");
      expect(report.met).toBeNull();
      expect(report.current).toMatchObject({served:8,usedSeconds:0,held:state==="unknown"?2:0,rejected:state==="fail"?2:0});
    });
    it(state+" retry does not release a held case even with ample capacity",()=>{
      const g=retry(state);
      const report=planLimits(g,{axis:capacity("signer"),target:10})!;
      expect(report.proof).not.toBe("certified");
      expect(report.met).toBeNull();
      expect(report.current).toMatchObject({served:9,held:1,retryAttempts:1,usedSeconds:180,labourCents:"1913",
        witness:{ordinal:8,chargedSeconds:280,attempt:2,retryStop:state==="fail"?"exhausted":"unconfirmed"}});
    });
  }

  it("unknown partner capacity never becomes a zero or an assumed clearance",()=>{
    const g=fresh(ap4);
    data(g,"ap-signer").availableSeconds=null;
    const report=planLimits(g,{axis:capacity("translator"),target:10})!;
    expect(report.proof).not.toBe("certified");
    expect(report.met).toBeNull();
    expect(report.current).toMatchObject({served:null,completed:8,capacityUnknown:2});
  });

  it("no v2 approximation, unauthorized target, crossed pool binding, or malformed ordering",()=>{
    const g=fresh(bike4);
    const axis=capacity("inspector");
    expect(planLimits(fresh(legacy.graph),{axis,target:6})).toBeNull();
    for(const target of [-1,0,.5,7,NaN,Infinity]) expect(planLimits(g,{axis,target})).toBeNull();
    expect(planLimits(g,{axis:seconds("bike-quick","inspector"),target:6})).toBeNull();
    data(g,"bike-inspection").observedCases!.reverse();
    expect(planLimits(g,{axis,target:6})).toBeNull();
  });
});
