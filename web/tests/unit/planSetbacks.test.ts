// @vitest-environment node
import { describe, expect, it } from "vitest";
import ap from "../../../fixtures/studio/ap-joint.graph.json";
import seq from "../../../fixtures/studio/ap-plan.graph.json";
import bike from "../../../fixtures/studio/bike-joint.graph.json";
import { planSetback } from "../../src/domain/planProbe";
import { executePlanTask } from "../../src/workers/planTask";
import { fromBoardPayload, type GraphPayload } from "../../src/domain/snapshot";
import { planDigest } from "../../src/domain/sequentialView";

const capacity = {kind:"capacity",poolId:"translator"} as const;
const seconds = {kind:"seconds",poolId:"translator",nodeId:"ap-sign"} as const;
const copy = (src:unknown = ap) => structuredClone(src) as GraphPayload;
const node = (g: GraphPayload, id:string) => g.nodes.find(n=>n.id===id)!.data;

describe("single advanced setback",()=>{
  it("rounds within a conservative integer budget and never mutates the source",()=>{
    const g = copy();
    const prior = JSON.stringify(g);
    const run = planSetback(g,capacity,{kind:"capacity"});
    expect(run?.changed).toMatchObject({value:19,served:8,deferred:2,lost:1,gained:0});
    expect(run?.changed.witness).toMatchObject({ordinal:8,attempt:1,chargedSeconds:120});
    expect(run?.changed.witness?.claims[1]).toMatchObject({requiredSeconds:20,remainingSeconds:19,chargedSeconds:0});
    expect(planSetback(g,seconds,{kind:"seconds"})?.changed).toMatchObject({value:21,demandSeconds:42,served:8});
    expect(planSetback(g,{...seconds,poolId:"signer"},{kind:"seconds"})?.changed).toMatchObject({value:63,demandSeconds:126});
    expect(JSON.stringify(g)).toEqual(prior);
    expect(planSetback(g,seconds,{kind:"capacity"})).toBeNull();
    const redirected={kind:"capacity" as const,nodeId:"ap-signer"};
    expect(planSetback(g,capacity,redirected)).toBeNull();
    node(g,"ap-translator").availableSeconds = null;
    expect(planSetback(g,capacity,{kind:"capacity"})).toBeNull();
    node(g,"ap-translator").availableSeconds = 19;
    expect(planSetback(g,capacity,{kind:"capacity"})?.changed.value).toBe(18);
  });

  it("only tightens existing passing required gates; never creates permission",()=>{
    const graph = copy();
    const nodeId = "ap-approval";
    expect(planSetback(graph,capacity,{kind:"unknown",nodeId})?.changed).toMatchObject({held:2,rejected:0,served:8,usedSeconds:0});
    expect(planSetback(graph,capacity,{kind:"refused",nodeId})?.changed).toMatchObject({held:0,rejected:2,served:8,usedSeconds:0});
    expect(planSetback(graph,capacity,{kind:"unknown",nodeId:"ap-demand"})).toBeNull();
    const start = copy(seq);
    const axis = {...capacity,poolId:"signer"};
    expect(planSetback(start,axis,{kind:"refused",nodeId})).toBeNull();
    node(start,nodeId).gates![0].state="pass";
    expect(planSetback(start,axis,{kind:"unknown",nodeId})?.changed.held).toBe(2);
  });

  it("changes an explicitly successful second check only after verifying it actually ran",()=>{
    const g=copy(bike);
    const axis={...capacity,poolId:"inspector"};
    const recipe={kind:"retry",nodeId:"bike-safety",ordinal:1} as const;
    const replay=planSetback(g,axis,recipe);
    expect(replay?.changed).toMatchObject({served:4,held:1,deferred:1,retryAttempts:1});
    expect(replay?.changed.witness).toMatchObject({ordinal:1,attempt:2,retryStop:"exhausted",chargedSeconds:450});
    expect(JSON.stringify(replay)).not.toContain("bike-Z");
    expect(planSetback(g,axis,{...recipe,ordinal:4})).toBeNull();
    expect(planSetback(g,axis,{...recipe,nodeId:"bike-deep"})).toBeNull();
    node(g,"bike-inspector").availableSeconds=30;
    expect(planSetback(g,axis,recipe)).toBeNull();
    expect(node(g,"bike-safety").retryEvents![0].secondOutcome).toBe("pass");
  });

  it("rejects wrong versions, mismatched identity, altered issuer evidence and impossible targets before replay",()=>{
    const graph=copy();
    const b=fromBoardPayload(graph);
    const digest=planDigest(b.nodes,b.edges,b.requestedUnits,4);
    const request={version:4 as const,digest,id:1,graph,task:{type:"limits" as const,input:{axis:capacity,target:10}}};
    expect(executePlanTask(request)).toMatchObject({proof:"certified",met:{value:40},miss:{value:39}});
    expect(executePlanTask({...request,version:3})).toBeNull();
    expect(executePlanTask({...request,digest:"prior"})).toBeNull();
    expect(executePlanTask({...request,graph:{...graph,schema_version:2}})).toBeNull();
    graph.nodes.push({...graph.nodes[0],id:"issuer",data:{family:"evidence",title:"Local",detail:"No automation."}});
    expect(executePlanTask(request)).toBeNull();
  });
});
