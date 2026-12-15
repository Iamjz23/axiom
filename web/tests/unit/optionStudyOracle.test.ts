import { describe, expect, it } from "vitest";
import ap from "../../../fixtures/studio/ap.axiom.json";
import ap4 from "../../../fixtures/studio/ap-joint.graph.json";
import bike4 from "../../../fixtures/studio/bike-joint.graph.json";
import type { GraphPayload } from "../../src/domain/snapshot";
import { studyOptions, type StudyAlternative, type StudyRequest } from "../../src/domain/optionStudy";
import { projectStudyCell } from "../../src/domain/optionStudyProjection";
import { planDigest } from "../../src/domain/sequentialView";
import { semanticDigest } from "../../src/domain/semantic";

const copy=(graph:unknown)=>structuredClone(graph) as GraphPayload;
const data=(g:GraphPayload,id:string)=>g.nodes.find(n=>n.id===id)!.data;
function fixture(n:number,A:number,B:number,x:number,y:number,regular:number,first:boolean){
  // Two arms: exception A then B; routine A only. No engine edit helper.
  const g=copy(ap.graph);
  data(g,"ap-demand").requestedUnits=n;
  Object.assign(data(g,"ap-split"),{standardCases:n-1,exceptionCases:1,order:first?"exception_first":"standard_first"});
  data(g,"ap-standard").activeSeconds=regular;
  data(g,"ap-exception").activeSeconds=x;
  data(g,"ap-intake").activeSeconds=y;
  data(g,"ap-reviewer").availableSeconds=A;
  data(g,"ap-clerk").availableSeconds=B;
  for(const edge of g.edges){
    if(edge.id==="ap-demand-intake") edge.target="ap-split";
    if(edge.id==="ap-intake-split") edge.target="ap-outcome";
    if(edge.id==="ap-exception-outcome") edge.target="ap-intake";
  }
  return g;
}
function ask(g:GraphPayload, alternatives:StudyAlternative[],poolId="reviewer"):StudyRequest{
  const v=g.schema_version;
  const volume=g.nodes.find(n=>n.data.family==="demand")!.data.requestedUnits!;
  const edges=g.edges.map(e=>({...e,contextLabel:e.contextLabel??undefined,sourceHandle:e.sourceHandle??undefined,targetHandle:e.targetHandle??undefined}));
  const digest=v===3||v===4?planDigest(g.nodes,edges,volume,v):semanticDigest(g.nodes,edges,{titles:true});
  return {version:1,binding:{graphVersion:v,blueprintId:"bp",branchId:"child",revision:1,preview:false,
    session:1,sequence:1,computationDigest:digest,evidenceGeneration:"0",policyGeneration:"1"},
    volume,objective:{target:volume,burdenPools:[poolId],mandatory:["service","demand"]},detail:true,
    rounding:"retained_floor_v1",alternatives,stresses:[]};
}
function change(x:number):StudyAlternative{
  return {id:"x"+x,kind:"ghost",input:{version:1,kind:"standardize",node_id:"ap-exception",
    active_seconds:x,engine_version:"routed-week/1",review_seconds:null,auto_pass_bps:null,escape_bps:null,
    escaped_error_cents:null,gross_savings_cents:null,review_rate_cents_per_hour:null,automation_fee_cents:null,
    fallback_owner:null}};
}
const cap=(poolId:string,value:number):StudyAlternative=>({id:"c"+value,kind:"scalar",axis:{kind:"capacity",poolId},value});

// Integer debits, independently enumerated, not inferred from production totals.
function hand(n:number,A:number,B:number,x:number,y:number,regular:number,first:boolean){
  const rows=[];
  for(let i=0;i<n;i++){
    const exception=i===(first?0:n-1);
    const need=exception?x:regular;
    const a=need<=A?need:0;
    const b=exception && a && y<=B?y:0;
    A-=a; B-=b;
    rows.push([a && (!exception || b)?"completed":"deferred",a,b]);
  }
  return {rows,A,B};
}
describe("hand enumerated study oracle",()=>{
  for(let n=1;n<=4;n++) it("two pools, claims 1–3, exception first and last; n="+n,()=>{
    for(let A=0;A<=4;A++) for(let B=0;B<=4;B++) for(let x=1;x<=3;x++) for(let y=1;y<=3;y++)
      for(const first of [true,false]){
        const g=fixture(n,A,B,x,y,2,first);
        const expected=hand(n,A,B,x,y,2,first);
        const actual=projectStudyCell(g,{evaluations:0});
        const label=JSON.stringify({n,A,B,x,y,first});
        expect(actual.rows.map(r=>[r.disposition,r.charges.reviewer??0,r.charges.clerk??0]),label).toEqual(expected.rows);
        const pool=(id:string)=>actual.metrics.pools.find(p=>p.poolId===id)!;
        expect([pool("reviewer").demandTicks,pool("clerk").demandTicks,
          pool("reviewer").remainingTicks,pool("clerk").remainingTicks],label).toEqual(
          [x+2*(n-1),y,expected.A,expected.B].map(v=>String(v*10000)));
        if(x>1 && first) {
          const changed=hand(n,A,B,x-1,y,2,true);
          const lost=expected.rows.findIndex(([d],i)=>d==="completed" && changed.rows[i][0]!=="completed");
          const result=studyOptions(g,ask(g,[change(x-1)]));
          expect(result.cells[1]?.firstLoss,label).toBe(lost<0?null:lost+1);
        }
      }
  });
  it("C21: a monotone shortcut incorrectly predicts a gain from faster work",()=>{
    const g=fixture(3,10,0,11,1,5,true);
    const r=ask(g,[change(10),change(5)]);
    const result=studyOptions(g,r);
    expect(result.cells.map(c=>c.served)).toEqual([2,0,1]);
    expect(result.cells[1]).toMatchObject({firstStop:{ordinal:1,priorSeconds:10},
      firstChanged:{ordinal:2},lost:2,firstLoss:2,gained:0});
    g.nodes.reverse();
    expect(studyOptions(g,r)).toEqual(result);
    expect(JSON.stringify(result)).not.toMatch(/certified|optimal|impossible/i);
  });
  it("C22: repeated joint claim at 59/60. A refused post-work gate cannot refund the partners",()=>{
    const g=copy(ap4);
    data(g,"ap-signer").availableSeconds=180;
    data(g,"ap-translator").availableSeconds=59;
    data(g,"ap-sign").retryEvents=[{ordinal:8,caseId:"se-1",trigger:"verification_failed",secondOutcome:"pass"}];
    const r=ask(g,[cap("translator",60)]);
    const res=studyOptions(g,r);
    expect(res.cells.map(c=>[c.served,c.retries])).toEqual([[9,1],[10,1]]);
    expect(res.cells[0].firstStop?.claims.map(c=>c.chargedSeconds)).toEqual([0,0]);
    data(g,"ap-approval").holdPlacement="after_exception";
    const after=ask(g,[cap("translator",60)]);
    after.stresses=[{id:"denied",kind:"refused",nodeId:"ap-approval",relevance:0}];
    const denied=studyOptions(g,after).cells.at(-1)!;
    expect(denied.rejected).toBe(2);
    expect(denied.pools.find(p=>p.poolId==="translator")?.usedTicks).toBe("600000");
  });
  it("C23: bike recheck is inspector-bound, not a technician shortage",()=>{
    const g=copy(bike4);
    const r=ask(g,[cap("inspector",89),cap("inspector",90),cap("technician",1800)],"inspector");
    const results=studyOptions(g,r);
    expect(results.cells.map(c=>c.served)).toEqual([5,5,6,5]);
    // Order 1 consumes a repeat. Order 4 is blocked on its first visit.
    expect(results.cells[0].retries).toBe(1);
    expect(results.cells[0].firstStop).toMatchObject({ordinal:4,priorSeconds:330,attempt:1,
      claims:[{poolId:"technician",remainingSeconds:360,chargedSeconds:0},
        {poolId:"inspector",remainingSeconds:0,chargedSeconds:0}]});
  });
  it("a known partner shortage still defers; unknown alone cannot determine the lift",()=>{
    const g=copy(ap4);
    data(g,"ap-translator").availableSeconds=null;
    data(g,"ap-signer").availableSeconds=0;
    const out=studyOptions(g,ask(g,[cap("signer",120)]));
    expect(out.cells[0]).toMatchObject({served:8,deferred:2,capacityUnknown:0});
    expect(out.cells[1]).toMatchObject({served:null,lower:8,upper:10,gained:null,lost:null});
    expect(out.status).toBe("unresolved");
  });
  it("isolated feasible point at 300, not a global threshold",()=>{
    const g=copy(ap4);
    const routes=["ee","ss","ss","ss","ss","ss","ss","ss","se","es"];
    for(const [k,id] of ["ap-split","ap-approval"].entries()){
      const d=data(g,id);
      d.order="observed";delete d.jointCounts;
      d.observedCases=routes.map((r,i)=>({id:"case-"+(20-i),route:r[k]==="s"?"standard":"exception"}));
    }
    data(g,"ap-clerk").availableSeconds=720;
    data(g,"ap-reviewer").availableSeconds=1000;
    data(g,"ap-exception").activeSeconds=301;
    data(g,"ap-exception").extraResources=[{resourceId:"clerk",activeSeconds:599,rateCentsPerHour:2200}];
    const r=ask(g,[cap("reviewer",299),cap("reviewer",300),cap("reviewer",301)]);
    r.objective.target=5;
    expect(studyOptions(g,r).cells.map(c=>c.served)).toEqual([1,4,5,1]);
  });
});
