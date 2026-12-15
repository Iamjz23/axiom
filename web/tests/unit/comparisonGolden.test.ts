// @vitest-environment node
import { describe, expect, it } from "vitest";
import ap from "../../../fixtures/studio/ap.axiom.json";
import plan from "../../../fixtures/studio/ap-plan.graph.json";
import joint from "../../../fixtures/studio/ap-joint.graph.json";
import { stressBreakpoints } from "../../src/domain/breakpoints";
import { studyCapacity, sameStress } from "../../src/domain/optionStudy";
import { planSetback } from "../../src/domain/planProbe";
import { ghostOptions } from "../../src/domain/synthesis";
import { compareSides, dominance, sideOf } from "../../src/domain/compare";
import { classifyPair } from "../../src/domain/comparisonBoundary";
import { compareWitnesses } from "../../src/domain/decisionWitness";
import { comparePlans } from "../../src/domain/planComparison";
import { projectProbe } from "../../src/domain/probe";
import { evaluateRoutedRun } from "../../src/domain/routedRun";
import { seedEdges, seedNodes } from "../../src/domain/seed";
import { fromGraphPayload, type GraphPayload } from "../../src/domain/snapshot";

const card = (g: GraphPayload, id: string) => g.nodes.find(n => n.id === "ap-" + id)!.data;
const fixture = (version: 2|3|4) => structuredClone([ap.graph, plan, joint][version-2]) as GraphPayload;
function side(graph: GraphPayload) {
  const { nodes, edges, requestedUnits } = fromGraphPayload(graph);
  return {nodes, edges, requestedUnits, name:"Test"};
}
function witness(graph: GraphPayload) {
  const { nodes, edges, requestedUnits } = side(graph);
  return projectProbe(nodes, edges, requestedUnits);
}
function paired(left:GraphPayload, right:GraphPayload) {
  return comparePlans({scope:"preview", preview:right,current:{
    id:"br_A",rev:3,blueprint_id:"bp_test",name:"Parent",parent_id:null,parent_rev:null, graph:left,
  }});
}

describe("C04 the decision owner is not the release reviewer", () => {
  for (const version of [2,3,4] as const) {
    for (const owner of ["Procurement lead", undefined]) {
      it("v"+version+" keeps local arithmetic but refuses "+(owner??"missing owner"), () => {
        const left=fixture(version),right=structuredClone(left);
        if (owner===undefined) delete card(right,"demand").decisionOwner;
        else card(right,"demand").decisionOwner=owner;
        if (version===2) {
          const from=witness(left);
          expect(compareWitnesses(from, from).status).toBe("comparable");
          expect.soft(compareWitnesses(from,witness(right)).status).toBe("unpaired");
          const compare=(other:GraphPayload)=>evaluateRoutedRun({baseline:side(left),candidate:side(other)});
          expect(compare(left).eligibility.comparable).toBe(true);
          expect(compare(right).eligibility.comparable).toBe(false);
        } else {
          expect(paired(left,left).comparison).toBe("matched");
          expect(paired(left,right).comparison).toBe("unpaired");
        }
      });
    }
  }
});

function serial(price:number|null, variable:number, fixed:number) {
  const nodes=structuredClone(seedNodes);
  const data=(id:string)=>nodes.find(n=>n.id===id)!.data;
  Object.assign(data("demand"),{requestedUnits:10000,unitPriceCents:price});
  Object.assign(data("print"),{activeSeconds:1,unitCents:variable,rateCentsPerHour:0});
  data("operator-pool").availableSeconds=10000;
  data("score").fixedWeeklyCents=fixed;
  return sideOf({name:"Weekly",nodes,edges:seedEdges,requestedUnits:10000});
}

describe("C05/C06 compare exact signed contributions, not rounded displays",()=>{
  for (const [price,cost,fixed,a,b] of [
    [900719925475,0,9007,"9007199254740993","9007199254740992"],
    [0,900719925474,992,"-9007199254740992","-9007199254740993"],
    [0,0,0,"0","-1"],
  ] as const) {
    it("one cent decides the winner either way at "+a,()=>{
      const left=serial(price,cost,fixed),right=serial(price,cost,fixed+1);
      expect(left.served).toBe(10000);
      expect(JSON.parse(JSON.stringify([left.contributionCents,right.contributionCents]))).toEqual([a,b]);
      expect.soft(dominance(left,right).verdict).toBe("left");
      expect.soft(dominance(right,left).verdict).toBe("right");
      expect(dominance(right,right).verdict).toBe("tie");
    });
  }
  it("an unknown price cannot beat zero, nor lose to it",()=>{
    const a=serial(0,0,0),b=serial(null,0,0);
    expect(a.contributionCents).toBe("0");
    expect(b.contributionCents).toBeNull();
    expect(dominance(a,b).verdict).toBe("undetermined");
    expect(dominance(b,a).verdict).toBe("undetermined");
  });
});

function releaseGraph(version:2|3|4) {
  const g=fixture(version);
  const gate=gateOf(g);
  const id=version===2?"po_review":"authorized_release";
  gate.gates=[{id,state:"pass",reviewer:"AP reviewer",condition:"PO checked",
    sourceId:"source-1",measured:"Approval recorded"}];
  if(version===2) Object.assign(card(g,"split"),{holdGate:id,holdPlacement:"before_exception"});
  return g;
}
const gateOf=(g:GraphPayload)=>card(g,g.schema_version===2?"exception":"approval");
const rule=(g:GraphPayload)=>gateOf(g).gates![0];
const compare=(a:GraphPayload,b:GraphPayload)=>evaluateRoutedRun({baseline:side(a),candidate:side(b)});
const ordinary=(g:GraphPayload)=>compare(g,g).ledgers.candidate!.ledger;
const charged=(ledger:{pools:{id:string;usedSeconds:number}[]})=>
  Object.fromEntries(ledger.pools.map(p=>[p.id,p.usedSeconds]));

describe("C04 one change at a time, never a hidden change of release scope",()=>{
  const changes: Record<string,(g:GraphPayload)=>void>={
    reviewer:g=>rule(g).reviewer="Controller",
    measurement:g=>rule(g).measured="Match observed",
    source:g=>rule(g).sourceId="source-2",
    condition:g=>rule(g).condition="PO and cost centre checked",
    state:g=>rule(g).state="fail",
    placement:g=>card(g,g.schema_version===2?"split":"approval").holdPlacement="after_exception",
    order:g=>card(g,"split").order="exception_first",
    cohort:g=>card(g,"demand").cohort="First submissions",
    unit:g=>card(g,"demand").unitOfWork="PO line",
    period:g=>card(g,"demand").period="day",
    quality:g=>card(g,"demand").qualityFloor="Two exact matches",
    buyer:g=>card(g,"demand").buyerMaxDays=2,
    perspective:g=>card(g,"outcome").perspective="buyer",
  };
  for (const v of [2,3,4] as const) {
    it("v"+v+" cosmetic title is inert",()=>{
      const a=releaseGraph(v),b=structuredClone(a);
      card(b,"demand").title="Incoming work";
      if(v===2) {
        expect(compareWitnesses(witness(a),witness(b)).status).toBe("comparable");
        expect(compare(a,b).eligibility.comparable).toBe(true);
      } else expect(paired(a,b).comparison).toBe("matched");
    });
    for(const [name,change] of Object.entries(changes)) it("v"+v+" refuses changed "+name,()=>{
      const a=releaseGraph(v),b=structuredClone(a);
      change(b);
      if(v===2) {
        expect.soft(compareWitnesses(witness(a),witness(b)).status).toBe("unpaired");
        expect(compare(a,b).eligibility.comparable).toBe(false);
      } else expect(paired(a,b).comparison).toBe("unpaired");
    });
  }
});

describe("C07 eligible work, not physical work, governs billing",()=>{
  for (const [promise,completed,rejected,held] of [[2,10,0,0],[5,0,10,0],[null,0,0,10]] as const) {
    it("buyer max 3, promise "+promise,()=>{
      const g=fixture(2);
      card(g,"reviewer").availableSeconds=1200;
      Object.assign(card(g,"demand"),{unitPriceCents:100,buyerMaxDays:3,promisedDays:promise});
      const ledger=ordinary(g);
      expect(ledger).toMatchObject({completed,rejected,held,billedUnits:completed,deferred:0});
      expect(charged(ledger)).toEqual({clerk:600,reviewer:1200});
      expect(ledger.revenueCents).toBe(String(100*completed));
    });
  }
  for(const state of ["unknown","fail"] as const) it("early gate "+state+" retains only earlier work",()=>{
    const g=releaseGraph(2);
    card(g,"demand").unitPriceCents=100;
    rule(g).state=state;
    const ledger=ordinary(g);
    expect(ledger).toMatchObject({completed:8,billedUnits:8,revenueCents:"800",
      held:state==="unknown"?2:0,rejected:state==="fail"?2:0,deferred:0});
    expect(charged(ledger)).toEqual({clerk:600,reviewer:480});
  });
});

describe("Same count is not the same work",()=>{
  it("observed E then S: both serve one but not the same one",()=>{
    const a=fixture(2);
    card(a,"demand").requestedUnits=2;
    card(a,"reviewer").availableSeconds=180;
    Object.assign(card(a,"split"),{order:"observed",standardCases:1,exceptionCases:1,
      observedCases:[{id:"e",route:"exception",source:"first"},{id:"s",route:"standard",source:"second"}]});
    const b=structuredClone(a);
    card(a,"standard").activeSeconds=card(a,"exception").activeSeconds=180;
    expect(compareWitnesses(witness(a),witness(b))).toMatchObject({status:"unpaired",
      before:{completed:1},after:{completed:1},gained:[{ordinal:2}],lost:[{ordinal:1}]});
  });

  for(const v of [3,4] as const) for(const file of [75,83] as const) {
    it("v"+v+" parent 76s vs "+file+"s filing",()=>{
      const a=releaseGraph(v);
      card(a,"signer").availableSeconds=120;
      if(v===4) card(a,"translator").availableSeconds=40;
      card(a,"file").activeSeconds=76;
      const b=structuredClone(a);
      card(b,"file").activeSeconds=file;
      const p=paired(a,b);
      if(p.comparison!=="matched") throw Error("Same 10 ordered inputs must be alignable");
      const displaced=file===83;
      expect(p.deltaCompleted).toBe(displaced?0:1);
      expect(p.before.result.ledger.completed).toBe(9);
      expect(charged(p.before.result.ledger)).toMatchObject({p1:1148,p2:810,p3:60,...(v===4?{p4:20}:{})});
      expect(charged(p.current.result.ledger)).toMatchObject({p1:displaced?1181:1200,p2:1140,p3:120,...(v===4?{p4:40}:{})});
      expect(p.changes.map(c=>[c.ordinal,c.before,c.after])).toEqual([
        ...(displaced?[[9,"completed","deferred"]]:[]),[10,"deferred","completed"]]);
    });
  }
});

it("1141s: replay legacy removal 57 separately from new retention 1083",()=>{
  // Required load 8*60 + 2*302 = 1084; one second moves the last case across the line.
  const a=fixture(2);
  card(a,"reviewer").availableSeconds=1141;
  const board=witness(a);
  const draft=ghostOptions(board,"ap-exception").find(o=>o.kind==="standardize")!;
  const legacy=stressBreakpoints(board,{...draft,active_seconds:302},10)!;
  expect(legacy.controls.find(c=>c.kind==="standardize")!.reduced).toMatchObject({
    poolDemandSeconds:1084,poolAvailableSeconds:1084,served:10});
  const b=fixture(4);
  card(b,"reviewer").availableSeconds=1141;
  card(b,"exception").activeSeconds=302;
  card(b,"translator").availableSeconds=40;
  const retained=planSetback(b,{kind:"capacity",poolId:"reviewer"},{kind:"capacity"});
  expect(retained?.changed).toMatchObject({demandSeconds:1084,availableSeconds:1083,served:9,deferred:1});
});

it("retention and removal are not the same recorded recipe, even for a coincident result",()=>{
  const cases=[0,1,19,20,1140,1141];
  const retained=cases.map(c=>studyCapacity(c,500));
  const removed=cases.map(c=>studyCapacity(c,500,"remove_floor_v1"));
  expect(retained.map(r=>r.realized)).toEqual([0,0,18,19,1083,1083]);
  expect(removed.map(r=>r.realized)).toEqual([0,1,19,19,1083,1084]);
  for(const i of [0,3,4]) expect(sameStress(retained[i],removed[i])).toBe(false);
  expect(sameStress(retained[5],{...retained[5],realized:1084})).toBe(false);
});

describe("Unknown means no current delta or winner after JSON transfer",()=>{
  for (const unsupported of ["1e5","01","5 ","-0","2.5",null]) {
    it("withholds a missing or noncanonical contribution "+JSON.stringify(unsupported),()=>{
      const zero=serial(0,0,0);
      const bad={...zero,contributionCents:unsupported};
      const saved=JSON.parse(JSON.stringify(compareSides(bad,zero)));
      expect(saved.rows.find((r:{label:string})=>r.label==="Weekly contribution")).toMatchObject({
        left:"unknown",right:"CAD 0",delta:null,
      });
      expect(dominance(bad,zero).verdict).toBe("undetermined");
    });
  }
  it("prints both signed one-cent differences exactly",()=>{
    for(const [top,low,shown] of [
      ["9007199254740993","9007199254740992","CAD 90,071,992,547,409.93"],
      ["-9007199254740992","-9007199254740993","-CAD 90,071,992,547,409.92"],
    ]) {
      const a={...serial(0,0,0),contributionCents:top},b={...a,contributionCents:low};
      const row=(left:typeof a,right:typeof a)=>compareSides(left,right).rows.find(r=>r.label==="Weekly contribution");
      expect(row(a,b)).toMatchObject({left:shown,delta:"-CAD 0.01"});
      expect(row(b,a)).toMatchObject({right:shown,delta:"+CAD 0.01"});
    }
  });
});
for(const v of [2,3,4] as const) it("v"+v+" two missing owners permit a model, not authority",()=>{
  const a=releaseGraph(v);
  delete card(a,"demand").decisionOwner;
  const b=structuredClone(a);
  card(b,"reviewer").availableSeconds=1200;
  expect(classifyPair(a,b,"portable")).toEqual({level:"matched",reasons:[]});
  expect(classifyPair(a,b,"recommendation")).toEqual({level:"scenario",reasons:["unknown_owner"]});
});
