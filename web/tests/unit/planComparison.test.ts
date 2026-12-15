// @vitest-environment node
import { describe, expect, it } from "vitest";
import v3 from "../../../fixtures/studio/ap-plan.graph.json";
import v4 from "../../../fixtures/studio/ap-joint.graph.json";
import bike from "../../../fixtures/studio/bike-joint.graph.json";
import type { Branch } from "../../src/api/client";
import type { WalkSnapshot } from "../../src/api/export";
import { comparePlans, projectPlanWalk } from "../../src/domain/planComparison";
import type { GraphPayload } from "../../src/domain/snapshot";
import { compileOfflineSimulator } from "../../src/domain/offlineSimulator";
import { simulatePlan, simulateVectorPlan } from "../../src/engine/routedPlan.mjs";
import source from "../../src/engine/routedPlan.mjs?raw";

const fresh=(g:unknown=v4)=>structuredClone(g) as GraphPayload;
const card=(g:GraphPayload,id:string)=>g.nodes.find(n=>n.id==="ap-"+id)!.data;
function walk(current=fresh(),before:GraphPayload|null=null):WalkSnapshot {
  return {version:2,synthetic:true,comparison:before?"matched":"unpaired",
    current:{graph:current,meta:null},before:before && {graph:before,meta:null}};
}
function pair(source:unknown=v4) {
  const before:Branch={id:"base",name:"Base",blueprint_id:"bp",parent_id:null,parent_rev:null,rev:7,graph:fresh(source)};
  const current:Branch={...before,id:"child",name:"Fork",parent_id:"base",parent_rev:7,rev:1,graph:fresh(source)};
  return {scope:"parent" as const,before,current};
}

describe("same hypothesis boundary",()=>{
  it("returns exact anonymous case displacement and no recommendation",()=>{
    const p=pair();
    card(p.current.graph,"translator").availableSeconds=40;
    const analysis=comparePlans(p);
    expect(analysis).toMatchObject({comparison:"matched",deltaCompleted:1,changes:[
      {ordinal:10,first:"exception",second:"exception",before:"deferred",after:"completed"},
    ]});
    expect(analysis).not.toHaveProperty("winner");
    expect(JSON.stringify(analysis)).not.toMatch(/ap-sign|ee-1|AP reviewer/);
    expect(comparePlans({scope:"preview",current:p.before,preview:p.current.graph})).toEqual(analysis);
    const trial=projectPlanWalk(walk(p.current.graph,p.before.graph));
    expect(trial).toMatchObject({comparison:"matched",deltaCompleted:1,
      poolNames:{p1:"Clerk",p2:"Reviewer",p3:"Signer",p4:"Translator"}});
    card(p.current.graph,"translator").availableSeconds=null;
    expect(comparePlans(p)).toMatchObject({comparison:"matched",deltaCompleted:null});
  });
  it("names both changed cases even with the same total, with no inference from marginals",()=>{
    const p=pair(v3);
    for (const g of [p.current.graph,p.before.graph]) card(g,"approval").gates![0].state="pass";
    card(p.current.graph,"signer").availableSeconds=120;
    card(p.before.graph,"signer").availableSeconds=60;
    // Seven filings of 100 s; after #9 intake, 60 s remain. Filing #9
    // cannot start; #10 can still spend those 60 s on its own intake.
    card(p.current.graph,"file").activeSeconds=100;
    card(p.current.graph,"clerk").availableSeconds=1300;
    expect(comparePlans(p)).toMatchObject({comparison:"matched",deltaCompleted:0,
      changes:[{ordinal:9,before:"completed",after:"deferred"},{ordinal:10,before:"deferred",after:"completed"}]});
  });
  it.each(["version","cohort","buyer","currency","outcome","period","unit","quality","perspective","load","assignment",
    "step order","overlap","policy","reviewer","authority","evidence","placement","retry","secondary","endpoint","marginal"])(
    "refuses a changed %s both locally and as a forged prepared match",field=>{
      const p=pair(),g=p.current.graph,d=card(g,"demand"),split=card(g,"approval"),control=split.gates![0];
      if(field==="version") p.current.graph=fresh(v3);
      if(field==="cohort") d.cohort="new cohort";
      if(field==="buyer") d.buyerMaxDays=3;
      if(field==="currency") d.currency=card(g,"outcome").currency="USD";
      if(field==="outcome") d.outcomeDefinition="paid";
      if(field==="period") d.period="month";
      if(field==="unit") d.unitOfWork="bundle";
      if(field==="quality") d.qualityFloor="changed";
      if(field==="perspective") card(g,"outcome").perspective="issuer";
      if(field==="load") d.committedLoad="other";
      if(field==="assignment") split.attribute="different decision";
      if(field==="step order") split.order="exception_first";
      if(field==="overlap") split.jointCounts={ss:6,se:2,es:2,ee:0};
      if(field==="policy") split.missing="exception";
      if(field==="reviewer") control.reviewer="AP REVIEWER";
      if(field==="authority") control.state="unknown";
      if(field==="evidence") control.sourceId="another";
      if(field==="placement") split.holdPlacement="after_exception";
      if(field==="retry") card(g,"sign").retryEvents=[{ordinal:8,caseId:"se-1",trigger:"verification_failed",secondOutcome:"pass"}];
      if(field==="secondary") card(g,"sign").extraResources![0].resourceId="clerk";
      if(field==="endpoint") g.edges[0].target="ap-sign";
      if(field==="marginal") split.missingCases=null;
      expect(comparePlans(p).comparison).toBe("unpaired");
      expect(()=>projectPlanWalk(walk(p.current.graph,p.before.graph))).toThrow();
    });
  it("checks actual observed identities before replacing them with local ordinals",()=>{
    const p=pair(bike);
    const decisions=p.current.graph.nodes.filter(n=>n.data.family==="decision");
    for(const n of decisions) n.data.observedCases![1].id="another";
    expect(comparePlans(p).comparison).toBe("unpaired");
    expect(()=>projectPlanWalk(walk(p.current.graph,p.before.graph))).toThrow();
  });
  it("binds the payer and every explicit rule in its declared sequence",()=>{
    const p=pair();
    delete card(p.current.graph,"demand").currency;
    expect(comparePlans(p).comparison).toBe("unpaired");
    card(p.current.graph,"demand").currency="CAD";
    for(const b of [p.current,p.before]) card(b.graph,"outcome").gates=[
      {id:"after",state:"fail",measured:"no"},{id:"before",state:"fail",measured:"yes"}];
    card(p.current.graph,"outcome").gates!.reverse();
    expect(comparePlans(p).comparison).toBe("unpaired");
  });
  it("does not turn an annotation into a different route",()=>{
    const p=pair();
    p.current.graph.edges.push({...p.current.graph.edges[0],id:"reference",relation:"context"});
    expect(comparePlans(p).comparison).toBe("matched");
  });
  it("ignores geometry, array permutation and wire ID, binds the direct revision and owner",()=>{
    const p=pair();
    p.current.graph.nodes.reverse();
    p.current.graph.nodes[0].position.x+=1;
    p.current.graph.edges.reverse();
    p.current.graph.edges[0].id="another-id";
    expect(comparePlans(p)).toMatchObject({comparison:"matched",deltaCompleted:0,changes:[]});
    for(const update of [{id:"unrelated"},{blueprint_id:"other"},{rev:8},{rev:6},{rev:-1}]) {
      const check=comparePlans({...p,before:{...p.before,...update}});
      expect(check.comparison).toBe("stale");
      expect(check).not.toHaveProperty("current");
    }
  });
});
const packet=(html:string)=>JSON.parse(html.match(/<script id="packet" type="application\/json">([^<]*)<\/script>/)![1]);
const sha=async (s:string)=>btoa(String.fromCharCode(...new Uint8Array(await crypto.subtle.digest("SHA-256",new TextEncoder().encode(s)))));
describe("offline plan artifact",()=>{
  it.each([v3,v4,bike].map(g=>[g] as const))("bundles exact engine and allows no external assets",async graph=>{
    const w=walk(fresh(graph));
    const html=await compileOfflineSimulator(w);
    expect(await compileOfflineSimulator(w)).toBe(html);
    const mod=source.replace(/\r\n?/g,"\n"), script=html.match(/<script type="module">([\s\S]+?)<\/script>/)![1];
    expect(script.startsWith(mod)).toBe(true);
    expect(html).toContain("script-src 'sha256-"+await sha(script)+"'");
    expect(html).toContain("style-src 'sha256-"+await sha(html.match(/<style>([\s\S]+?)<\/style>/)![1])+"'");
    expect(html).toContain("connect-src 'none'");
    expect(html).not.toMatch(/unsafe-inline|unsafe-eval|\b(?:src|href)=|https?:\/\/|fetch\(|localStorage|sessionStorage|indexedDB|new Function\(|innerHTML/);
    const saved=packet(html);
    expect(saved).toMatchObject({version:2,engine:graph.schema_version===3?"routed-week/2":"routed-week/3",
      engineSha256:await sha(mod),comparison:"unpaired",before:null});
    const result=graph.schema_version===3?simulatePlan(saved.current):simulateVectorPlan(saved.current);
    expect(result).toEqual(projectPlanWalk(w).current.result);
  });
  it("strips graph/evidence text and relinks the retry and both observations to the same anonymous row",async()=>{
    const g=fresh(bike),secret="CANARY</script><script>bad()</script>\u2028end";
    for(const node of g.nodes) {
      const data=node.data;
      data.title=secret;
      for(const gate of data.gates??[]) {gate.reviewer=secret;gate.measured=secret;}
      if(data.observedCases) {
        data.observedCases[0].id=secret;
        data.observedCases[0].source=secret;
      }
      if(data.retryEvents?.length) data.retryEvents[0].caseId=secret;
    }
    const original=structuredClone(g),html=await compileOfflineSimulator(walk(g));
    expect(g).toEqual(original);
    expect(html).not.toMatch(/CANARY|bike-Z|bike-|bad\(\)/);
    const spec=packet(html).current;
    expect(spec.cases[0].id).toBe("c1");
    expect(JSON.stringify(spec)).toContain('"caseId":"c1"');
    expect(simulateVectorPlan(spec).ledger.retryAttempts).toBe(1);
    // Whitespace-padded identities remain invalid even when both decisions
    // and the retry would collapse to matching aliases after minimization.
    for(const {data} of g.nodes) {
      if(data.observedCases) data.observedCases[0].id+="\u2028";
      if(data.retryEvents?.length) data.retryEvents[0].caseId+="\u2028";
    }
    await expect(compileOfflineSimulator(walk(g))).rejects.toThrow();
  });
  it("preserves a blocked simultaneous claim and frozen before on a valid pair, and omits stale before",async()=>{
    const g=fresh(),b=fresh();
    card(b,"translator").availableSeconds=40;
    const p=packet(await compileOfflineSimulator(walk(g,b)));
    expect(simulateVectorPlan(p.before).ledger.completed).toBe(10);
    const row=simulateVectorPlan(p.current).trace[9];
    expect(row.visits.at(-1)?.claims.map(c=>[c.status,c.chargedSeconds])).toEqual([["withheld",0],["deferred",0]]);
    expect(row.attempts.reduce((sum,c)=>sum+c.chargedSeconds,0)).toBe(390);
    const stale=packet(await compileOfflineSimulator({...walk(g),comparison:"stale"}));
    expect(stale.before).toBeNull();
    card(g,"approval").gates![0].state="unknown";
    await expect(compileOfflineSimulator(walk(g,b))).rejects.toThrow();
    g.edges=[];
    await expect(compileOfflineSimulator(walk(g))).rejects.toThrow();
  });
});

describe("V1 plan ownership, independent of reviewer and appearance",()=>{
  it.each([v3,v4].flatMap(g=>["Procurement lead",undefined].map(owner=>[g,owner] as const)))(
    "checks demand decision owner before reducing to aliases", (graph,owner)=>{
      const p=pair(graph);
      const d=card(p.current.graph,"demand");
      if(owner) d.decisionOwner=owner;
      else delete d.decisionOwner;
      expect(comparePlans(p).comparison).toBe("unpaired");
      expect(()=>projectPlanWalk(walk(p.current.graph,p.before.graph))).toThrow();
      expect(JSON.stringify(comparePlans(p))).not.toMatch(/AP lead|Procurement lead/);
    });
  it("accepts a change of display title alone",()=>{
    const p=pair();
    card(p.current.graph,"demand").title="Renamed";
    expect(comparePlans(p).comparison).toBe("matched");
  });
});
