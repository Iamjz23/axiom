// @vitest-environment node
import { describe, expect, it } from "vitest";
import ap from "../../../fixtures/studio/ap.axiom.json";
import { compareWitnesses, decisionWitness, isCurrentWitness } from "../../src/domain/decisionWitness";
import { projectProbe } from "../../src/domain/probe";
import { fromGraphPayload, type GraphPayload } from "../../src/domain/snapshot";
import { reviseConfidence, type StudioMeta } from "../../src/domain/studio";
import { ghostOptions, previewGhost } from "../../src/domain/synthesis";
import { traceOrder } from "../../src/domain/traceTour";
import { evaluateRun, REPLAY_RUNNER_VERSION } from "../../src/replay/entry";
import { compileOfflineSimulator } from "../../src/domain/offlineSimulator";
import { simulateRouted } from "../../src/engine/routed.mjs";
import type { CardData, GateState } from "../../src/domain/types";

function graph(changes: Record<string, Partial<CardData>> = {}) {
  const g = structuredClone(ap.graph) as GraphPayload;
  for (const [id, patch] of Object.entries(changes)) Object.assign(g.nodes.find(n => n.id === "ap-" + id)!.data, patch);
  return g;
}
function board(changes?: Parameters<typeof graph>[0]) {
  const {nodes, edges, requestedUnits} = fromGraphPayload(graph(changes));
  return projectProbe(nodes, edges, requestedUnits);
}
const context = { ordinal: 10, branchId: "br_demo", rev: 7, layer: "practice" as const, evidenceRevision: "packet-1" };
const gated = (state:GateState) => board({
  split:{holdGate:"approval",holdPlacement:"before_exception"},
  exception:{gates:[{id:"approval",state,reviewer:"Review lead"}]},
});
const observed = (ids: string[]) => board({ split: { order: "observed",
  observedCases: ids.map((id,i)=>({id,route:i<8 ? "standard" : "exception",source:"PRIVATE note"})) } });
const ids = Array.from({length:10}, (_,i) => "PRIVATE invoice " + i);

describe("decision witness reads the existing routed ledger, not a new single-case simulation", () => {
  it("shows AP #10's exact charges and unknown authority without asserting payment", () => {
    const b = board();
    const w = decisionWitness(b,context)!;
    expect(w).toMatchObject({ordinal:10,basis:"scenario",classification:"exception",route:"exception",
      nodeId:"ap-exception",poolNodeId:"ap-reviewer",disposition:"deferred",requiredSeconds:360,remainingSeconds:300,
      chargedAtStepSeconds:0,chargedSeconds:60,marginalCents:"37",currency:"CAD",gateId:null,reviewer:null,
      decisionOwner:"AP lead",receipt:{branchId:"br_demo",rev:7,layer:"practice",engineVersion:"routed-week/1",
        evidenceRevision:"packet-1", computeKey:b.derived.digest} });
    expect(w.inputs).toContainEqual(expect.objectContaining({nodeId:"ap-reviewer",field:"availableSeconds"}));
    expect(decisionWitness(b)?.ordinal).toBe(10);
    expect(traceOrder(b,10)?.frames.at(-1)?.capacity).toEqual({required:360,remaining:300});
    expect(isCurrentWitness(w,b,context)).toBe(true);
    for (const patch of [{rev:8},{branchId:"br_else"},{evidenceRevision:"packet-2"},{layer:"draft" as const}]) {
      expect(isCurrentWitness(w,b,{...context,...patch})).toBe(false);
    }
    expect(isCurrentWitness(w,board({reviewer:{availableSeconds:1200}}),context)).toBe(false);
    for (const ordinal of [0,1.5,11]) expect(decisionWitness(b,{ordinal})).toBeNull();
    b.nodes.find(n=>n.id==="ap-exception")!.data.activeSeconds=12;
    expect(decisionWitness(b,context)).toBeNull();
  });

  it("retains partial work at a later failed check and the balance at that exact step", () => {
    const b=board({split:{standardCases:7,exceptionCases:3}});
    const g=ghostOptions(b,"ap-exception").find(x=>x.kind==="prefill")!;
    const after=previewGhost(b,g)!.preview;
    expect(decisionWitness(after,context)).toMatchObject({requiredSeconds:36,remainingSeconds:0,
      chargedSeconds:276,chargedAtStepSeconds:0,disposition:"deferred"});
    const first=board({split:{order:"exception_first"},reviewer:{availableSeconds:300}});
    expect(decisionWitness(first,{ordinal:1})).toMatchObject({requiredSeconds:360,remainingSeconds:300});
    expect(first.derived.routedRun!.result.ledger.pools.find(p=>p.id==="reviewer")!.usedSeconds).toBe(300);
  });

  it("keeps a named veto, a hold, unknown capacity and missing classification distinct", () => {
    for (const s of ["unknown","fail"] as const) {
      const b=gated(s);
      expect(decisionWitness(b,context)).toMatchObject({reviewer:"Review lead",gateId:"approval",
        disposition:s==="fail"?"rejected":"held",requiredSeconds:null,remainingSeconds:null,chargedSeconds:60});
      expect(b.derived.routedRun!.result.ledger.completed).toBe(8);
    }
    expect(decisionWitness(board({reviewer:{availableSeconds:null}}),context))
      .toMatchObject({disposition:"capacity_unknown",remainingSeconds:null,chargedAtStepSeconds:null});
    expect(decisionWitness(board({split:{exceptionCases:1,missingCases:1}}),context))
      .toMatchObject({classification:"missing",disposition:"held",reviewer:null,gateId:null});
    expect(compareWitnesses(gated("unknown"),board()).status).toBe("unpaired");
    expect(compareWitnesses(board(),board({reviewer:{availableSeconds:null}})).status).toBe("unknown");
  });

  it("does not imply approval on a path with no release rule", () => {
    const completed=traceOrder(board(),1)!.frames.at(-1)!;
    expect(completed.disposition).toBe("completed");
    expect(completed.story).not.toMatch(/all required checks passed/i);
    expect(completed.story).toMatch(/model/i);
  });

  it("keeps only eligible local field pointers and removes a superseded quote", () => {
    const b=board();
    const meta:StudioMeta = {lens:"owner_pl",domain_kpis:ap.domain_kpis as StudioMeta["domain_kpis"],
      node_context:{},shadow_work:[],confidence:{"ap-exception":{activeSeconds:{kind:"quoted",
        source_id:"src_demo",source_label:"PRIVATE label"}}}};
    const read=(w:ReturnType<typeof decisionWitness>)=>w!.inputs.find(i=>i.nodeId==="ap-exception"&&i.field==="activeSeconds");
    const first=decisionWitness({...b,meta},context);
    expect(read(first)).toMatchObject({status:"quoted",sourceId:"src_demo"});
    expect(JSON.stringify(first)).not.toContain("PRIVATE");
    const edit=reviseConfidence(b.nodes,board({exception:{activeSeconds:331}}).nodes,meta);
    const revised=decisionWitness({...projectProbe(edit.nodes,b.edges,10),meta:edit.studioMeta},context);
    expect(read(revised)?.status).toBe("assumed");
    expect(read(revised)?.sourceId).toBeUndefined();
    const challenged=board({exception:{provenance:{activeSeconds:"disputed"}}});
    expect(read(decisionWitness({...challenged,meta},context))?.status).toBe("disputed");
    expect(read(decisionWitness({...challenged,meta},context))?.sourceId).toBeUndefined();
  });
});

describe("contract and stable case identity",()=>{
  it("only labels a saved parent comparison with matching revision and layer bindings, not a pinned route",()=>{
    const left=board(), right=board({exception:{activeSeconds:330}});
    const parent=decisionWitness(left,{...context,layer:"saved"})!.receipt;
    const child=decisionWitness(right,{...context,branchId:"br_child",rev:0,layer:"saved"})!.receipt;
    const lineage={parent,child,parentId:context.branchId,parentRev:context.rev};
    expect(compareWitnesses(left,right,"saved_parent").status).toBe("unpaired");
    expect(compareWitnesses(left,right,"saved_parent",lineage).status).toBe("comparable");
    for (const mismatch of [{parentId:"wrong"},{parentRev:6},{child:{...child,computeKey:"stale"}},
      {parent:{...parent,layer:"what_if" as const}},{child:{...child,engineVersion:"future/5"}}]) {
      expect(compareWitnesses(left,right,"saved_parent",{...lineage,...mismatch}).status).toBe("unpaired");
    }
  });

  it("shows displaced classes under a deliberate priority test, not savings or a fabricated observed case",()=>{
    const a=board(),b=board({split:{order:"exception_first"}});
    const p=compareWitnesses(a,b,"priority_test");
    expect(p).toMatchObject({status:"unpaired",sameCompletions:false,before:{completed:9},after:{completed:9},
      gained:[{ordinal:2,previousOrdinal:10,classification:"exception"}],
      lost:[{ordinal:10,previousOrdinal:8,classification:"standard"}]});
    expect(p.reasons.join(" ")).toMatch(/displac|different cases/i);
    expect(compareWitnesses(a,b,"saved_parent").status).toBe("unpaired");
    expect(compareWitnesses(a,board({exception:{activeSeconds:330}}))).toMatchObject({
      status:"comparable",sameCompletions:false,gained:[{ordinal:10}],lost:[]});
  });

  it("rejects altered identity, order or comparator terms; never publishes a private ID",()=>{
    const w=decisionWitness(observed(ids),context);
    expect(w).toMatchObject({basis:"observed",ordinal:10});
    expect(JSON.stringify(w)).not.toContain("PRIVATE");
    for (const changed of [[ids[1],ids[0],...ids.slice(2)],["new",...ids.slice(1)]]) {
      const pair=compareWitnesses(observed(ids),observed(changed),"priority_test");
      expect(pair.status).toBe("unpaired");
      expect(JSON.stringify(pair)).not.toContain("PRIVATE");
    }
    for (const patch of [{buyerMaxDays:3},{committedLoad:"premium"},{period:"month"},{qualityFloor:"A"},
      {cohort:"else"},{outcomeDefinition:"cash"},{unitOfWork:"purchase"},{unitLabel:"PO"}]) {
      expect(compareWitnesses(board(),board({demand:patch})).status).toBe("unpaired");
    }
    expect(compareWitnesses(board(),board({outcome:{perspective:"buyer"}})).status).toBe("unpaired");
    expect(compareWitnesses(board(),board({outcome:{currency:"USD"}})).status).toBe("unpaired");
  });

  it.each([[360,2,9,1200],[331,2,9,1142],[330,2,10,1140],[270,2,10,1020],[270,3,9,1230]])(
    "keeps %i s with %i exceptions consistent across live witness, replay and anonymous offline math",
    async (seconds,count,completed,demand)=>{
      const patch={exception:{activeSeconds:seconds},split:{exceptionCases:count,standardCases:10-count}};
      const b=board(patch),g=graph(patch);
      expect(decisionWitness(b,context)!.disposition).toBe(completed===10?"completed":"deferred");
      const replay=evaluateRun({baseline:g,candidate:g,engine_version:"routed-week/1"});
      if(!("ledgers" in replay) || !("old_route" in replay.ledgers)) throw new Error("Wrong replay engine");
      expect(REPLAY_RUNNER_VERSION).toBe("axiom-replay/7");
      const html=await compileOfflineSimulator({version:1,current:{graph:g,meta:null},before:null,comparison:"unpaired",synthetic:true});
      const packet=JSON.parse(html.match(/<script id="packet" type="application\/json">([^<]*)<\/script>/)![1]);
      const offline=simulateRouted(packet.current);
      for (const l of [b.derived.routedRun!.result.ledger,replay.ledgers.candidate!.ledger,offline.ledger]) {
        expect(l.completed).toBe(completed);
        expect(l.pools.some(p=>p.demandSeconds===demand&&p.availableSeconds===1140)).toBe(true);
        expect(l.contributionCents).toBeNull();
      }
      expect(replay.ledgers.old_route!.completed).toBe(6);
      expect(replay.ledgers.baseline!.ledger.completed).toBe(completed);
      expect(html).not.toContain(context.branchId);
    });
});
