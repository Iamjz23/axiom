import {describe,expect,it} from "vitest";
import ap from "../../../fixtures/studio/ap-plan.graph.json";
import joint from "../../../fixtures/studio/ap-joint.graph.json";
import bike from "../../../fixtures/studio/bike-joint.graph.json";
import {fromBoardPayload,type GraphPayload} from "../../src/domain/snapshot";
import {planDigest} from "../../src/domain/sequentialView";
import type {PlanAxis} from "../../src/domain/planLimits";
import {studyOptions,type StudyRequest} from "../../src/domain/optionStudy";
import {sourceFree} from "../../src/workers/studyInput";

const fresh=(g:unknown)=>structuredClone(g) as GraphPayload;
const card=(g:GraphPayload,id:string)=>g.nodes.find(n=>n.id===id)!.data;
const capacity=(poolId:string):PlanAxis=>({kind:"capacity",poolId});
const work=(nodeId:string,poolId:string):PlanAxis=>({kind:"seconds",nodeId,poolId});
function options(graph:GraphPayload,axis:PlanAxis,values:number[],target?:number) {
  const v=graph.schema_version;
  if(v!==3 && v!==4) throw new Error("Advanced synthetic fixtures only.");
  const {nodes,edges,requestedUnits:volume}=fromBoardPayload(graph);
  const q:StudyRequest={
    version:1,detail:true,volume,rounding:"retained_floor_v1",stresses:[],
    binding:{blueprintId:"synthetic",branchId:"training",revision:0,graphVersion:v,preview:false,
      session:3,sequence:7,computationDigest:planDigest(nodes,edges,volume,v),
      evidenceGeneration:"no-evidence",policyGeneration:"local-only"},
    alternatives:values.map((value,i)=>({id:"v"+i,kind:"scalar",axis,value})),
    objective:{target:target??volume,burdenPools:[axis.poolId],mandatory:["service","demand"]},
  };
  return q;
}
function verify(g:GraphPayload,q:StudyRequest){
  const before=structuredClone({g,q});
  const report=studyOptions(g,q);
  expect({g,q}).toEqual(before);
  expect(report.scheduledCells).toBeLessThanOrEqual(20);
  expect(report).not.toHaveProperty("certificate");
  return report;
}
function passed(){
  const g=fresh(ap);
  card(g,"ap-approval").gates![0].state="pass";
  card(g,"ap-signer").availableSeconds=120;
  return g;
}

describe("independent V5 hand witnesses; no search helpers or generated oracle",()=>{
  it("C21: A sequential failure keeps A charges; first stop and first changed case are different",()=>{
    const g=passed();
    card(g,"ap-demand").requestedUnits=3;
    for(const id of ["ap-split","ap-approval"]) Object.assign(card(g,id),{
      standardCases:2,exceptionCases:1,order:"exception_first"});
    card(g,"ap-approval").jointCounts={ss:2,se:0,es:0,ee:1};
    card(g,"ap-exception").activeSeconds=11;
    card(g,"ap-standard").activeSeconds=5;
    card(g,"ap-reviewer").availableSeconds=10;
    card(g,"ap-sign").activeSeconds=1;
    card(g,"ap-signer").availableSeconds=0;
    const r=verify(g,options(g,work("ap-exception","reviewer"),[10,5],2));
    expect(r.complete,r.reason??"").toBe(true);
    expect(r.cells.map(c=>c.served)).toEqual([2,0,1]);
    const [base,x10,x5]=r.cells;
    expect(base.firstStop).toMatchObject({ordinal:1,priorSeconds:60,
      claims:[{requiredSeconds:11,remainingSeconds:10,chargedSeconds:0}]});
    expect(x10.firstStop).toMatchObject({ordinal:1,priorSeconds:70,
      claims:[{requiredSeconds:1,remainingSeconds:0,chargedSeconds:0}]});
    expect(x10).toMatchObject({lost:2,firstLoss:2,firstChanged:{ordinal:2}});
    expect(x5).toMatchObject({lost:1,firstLoss:3,firstChanged:{ordinal:3},firstStop:{ordinal:1,priorSeconds:65}});
    for(const c of r.cells) expect(c.pools.find(p=>p.poolId==="reviewer")?.usedTicks).toBe("100000");
    expect(r.status).toBe("unresolved");
  });

  it("C21: 329→330→570 gives 5→1→5; equal totals can displace a completion",()=>{
    // Ordered synthetic exercise only: this is NOT sent to a source-free worker.
    const g=passed(),routes=["ee","ss","ss","ss","ss","ss","ss","ss","se","es"];
    for(const [i,id] of ["ap-split","ap-approval"].entries()){
      const d=card(g,id);
      delete d.jointCounts;
      d.order="observed";
      d.observedCases=routes.map((route,k)=>({id:"never-publish-"+k,route:route[i]==="s"?"standard":"exception"}));
    }
    card(g,"ap-reviewer").availableSeconds=329;
    expect(sourceFree(g)).toBe(false);
    const r=verify(g,options(g,capacity("reviewer"),[330,570],5));
    expect(r.complete,r.reason??"").toBe(true);
    expect(r.cells.map(c=>c.served)).toEqual([5,1,5]);
    expect(r.cells[1]).toMatchObject({gained:1,lost:5,firstGain:1,firstLoss:2});
    expect(r.cells[2]).toMatchObject({gained:1,lost:1,firstGain:1,firstLoss:6});
    expect(r.cells[2].issues).toContain("displaced");
    expect(JSON.stringify(r.cells)).not.toContain("never-publish-");
    const q=options(g,capacity("reviewer"),[570],5);
    q.stresses=[{id:"fabricated",kind:"mix",exceptions:3,relevance:0}];
    expect(verify(g,q)).toMatchObject({complete:false,status:"incomplete",frontier:[]});
  });

  it("C23: inspector, not technician, crosses at 90; order four has 330s of prior work",()=>{
    const g=fresh(bike);
    const r=verify(g,options(g,capacity("inspector"),[89,90]));
    expect(r.complete,r.reason??"").toBe(true);
    const [base,below,met]=r.cells;
    expect(r.cells.map(c=>c.served)).toEqual([5,5,6]);
    for(const [i,c] of [base,below].entries()){
      expect(c.firstStop).toMatchObject({ordinal:4,disposition:"deferred",priorSeconds:330});
      expect(c.firstStop?.claims).toEqual(expect.arrayContaining([
        expect.objectContaining({poolId:"technician",remainingSeconds:360,chargedSeconds:0}),
        expect.objectContaining({poolId:"inspector",requiredSeconds:30,remainingSeconds:i?29:0,chargedSeconds:0}),
      ]));
    }
    expect(met).toMatchObject({gained:1,firstGain:4,lost:0,retries:1});
    expect(verify(g,options(g,capacity("technician"),[1800])).cells[1].served).toBe(5);
    card(g,"bike-inspection").gates![0].state="unknown";
    const locked=verify(g,options(g,capacity("inspector"),[90]));
    expect(locked.cells[1]).toMatchObject({held:2,served:4});
    expect(locked.frontier).toEqual([]);
  });

  it("C22: unknown does not zero the pool or permit precision; a known shortage can still be decisive",()=>{
    const g=fresh(joint);
    card(g,"ap-translator").availableSeconds=null;
    const r=verify(g,options(g,capacity("signer"),[59]));
    expect(r.complete,r.reason??"").toBe(true);
    expect(r.cells[0]).toMatchObject({served:null,lower:8,upper:10,gained:null,lost:null});
    expect(r.cells[1]).toMatchObject({served:8,deferred:2,capacityUnknown:0,gained:null,lost:null});
    expect(r.cells[1].firstStop?.claims.map(c=>c.chargedSeconds)).toEqual([0,0]);
    expect(r.status).toBe("unresolved");
  });

  for(const malformed of ["volume","cycle","duplicate pool","missing partner","too many options","too many pressures","overridden task"]){
    it("C24: reject "+malformed+" without a partial verdict",()=>{
      const g=fresh(joint);
      if(malformed==="volume") card(g,"ap-demand").requestedUnits=10001;
      if(malformed==="cycle") g.edges.find(e=>e.id==="ap-sign-outcome")!.target="ap-approval";
      if(malformed==="duplicate pool") card(g,"ap-translator").resourceId="signer";
      if(malformed==="missing partner") card(g,"ap-sign").extraResources![0].resourceId="not-a-resource";
      const q=options(g,capacity("translator"),[39,40]);
      if(malformed==="too many options") q.alternatives.push(...q.alternatives);
      if(malformed==="too many pressures") q.stresses=[1,2,3,4,5].map(cutBps=>({
        id:"test"+cutBps,kind:"capacity",relevance:0,poolId:"signer",cutBps,basis:"candidate"}));
      if(malformed==="overridden task") Object.assign(q.alternatives[0],{authority:"pass"});
      const r=verify(g,q);
      expect(r).toMatchObject({complete:false,status:"incomplete",frontier:[],summaries:[]});
      expect(r.reason).toBeTruthy();
    });
  }
});
