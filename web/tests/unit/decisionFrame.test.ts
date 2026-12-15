import {describe,expect,it} from "vitest";
import {deriveReceipt,type ReceiptChoices,type ReceiptSlot} from "../../src/domain/caseReceipt";
import {windowForReview,type ReviewWindow} from "../../src/domain/knowledgeWindow";
import {reconcileManifest} from "../../src/domain/manifestCheck";
import {statusHandoff} from "../../src/domain/statusHandoff";
import type {Binding, TimelineBasis} from "../../src/domain/decisionFrame";

import { buildDecisionFrame,isCurrent } from "../../src/domain/decisionFrame";

function sample() {
  const source = {sourceId:"private",sourceSha256:"a".repeat(64),text:[
    "15:56 | lead | approval","15:58 | desk | submitted","16:02 | buyer | receipt",
    "By 16:00","15:46 | supplier | eligibility update",
  ].join("\n")};
  const choices:ReceiptChoices = {record:"Q47",revision:"R2",clock:"same_day",cutoff:"16:00",
    inclusive:true,terms:null,picks:{}};
  const window:ReviewWindow = {as_of:"16:00",slots:{}};
  const roles:ReceiptSlot[] = ["approval","submitted","receipt","deadline","status"];
  deriveReceipt(source).lines.forEach(({start,end,time},i)=>{
    const slot = roles[i];
    choices.picks[slot] = {start,end,revision:"R2"};
    window.slots[slot] = {known_at:time??"13:00",basis:"same_day_minute"};
  });
  const common = {blueprintId:"book",branchId:"main",baseRev:4,targetId:"case-handoff",session:"s1",
    layerId:"retrospective",requestSeq:8,evidenceReceipt:"composite",policyBinding:"grant",
    sourceId:source.sourceId,sourceSha256:source.sourceSha256,mappingReceipt:"map",reviewHead:"head",
    semanticDigest:"arithmetic"};
  function basisFor(layerId:Binding["layerId"],revision?:TimelineBasis["revision"],as_of="16:00"):TimelineBasis {
    const view = windowForReview(source,choices,{...window,as_of},layerId);
    const manifest = reconcileManifest(source,choices,null,view);
    const at:Binding = {...common,layerId,input:Object.freeze({view,manifest,revision})};
    return {kind:"timeline",at,view,manifest,revision};
  }
  const basis = basisFor("retrospective");
  return {at:basis.at,basis,basisFor};
}

describe("one current, private projection",()=>{
  it.each(["blueprintId","branchId","baseRev","targetId","session","layerId","requestSeq","evidenceReceipt",
    "policyBinding","sourceId","sourceSha256","mappingReceipt","reviewHead","semanticDigest","input"] as const)
    ("invalidates the entire view after a change in %s",key=>{
      const {at,basis} = sample();
      const moved = {...at,[key]:key==="input"?{...at.input}:key==="layerId"?"as_known":
        typeof at[key]==="number"?99:"other"};
      expect(isCurrent(at,moved)).toBe(false);
      expect(buildDecisionFrame(at,basis,moved)).toBeNull();
      expect(buildDecisionFrame(at,{...basis,at:moved},at)).toBeNull();
    });

  it("requires the exact source, layer, projection, immutable inputs and current policy",()=>{
    const {at,basis,basisFor} = sample();
    expect(isCurrent(at,{...at})).toBe(true);
    expect(buildDecisionFrame(at,basis,null)).toBeNull();
    expect(buildDecisionFrame(at,{...basis,manifest:basisFor(at.layerId).manifest},at)).toBeNull();
    for (const patch of [{sourceId:"unrelated"},{sourceSha256:"b".repeat(64)},
        {layerId:"as_known" as const},{policyBinding:""},{requestSeq:-1}]) {
      const wrong = {...at,...patch};
      expect(buildDecisionFrame(wrong,{...basis,at:wrong},wrong)).toBeNull();
    }
  });
  it("retains arithmetic but changes the next check with contrary dependency evidence",()=>{
    const {at,basis} = sample();
    const initial = buildDecisionFrame(at,basis,at)!;
    expect(initial.summary).toContain("2 min late");
    expect(initial.nextCheck).toMatch(/eligib/i);
    const changed = sample().basisFor("retrospective",{contrary:"status",choice:"dependency"});
    const revised = buildDecisionFrame(changed.at,changed,changed.at)!;
    expect(revised.nextCheck).toMatch(/upstream/i);
    expect(revised.summary).toBe(initial.summary);
    expect(revised.authority).toBe("unknown");
    expect(revised.change).toBe("hypothesis");
    expect(revised.basis.kind).toBe("timeline");
    expect(revised.basis).not.toHaveProperty("released");
  });
  it("does not expose a hypothesis from a later receipt or assert non-receipt",()=>{
    const {basisFor} = sample();
    const basis = basisFor("as_known",{contrary:"receipt",choice:"dependency"});
    const prior = buildDecisionFrame(basis.at,basis,basis.at)!;
    expect(prior.summary).toMatch(/not established/i);
    expect(prior.basis.revision).toBeNull();
    expect(prior.change).toBe("none");
  });
  it("refuses retagging an entire later view and manifest as the current one",()=>{
    const {basisFor} = sample();
    const now = basisFor("as_known");
    const later = basisFor("as_known",null,"16:05");
    expect(later.view.report.minutesLate).toBe(2);
    expect(buildDecisionFrame(now.at,{...later,at:now.at},now.at)).toBeNull();
    expect(buildDecisionFrame(now.at,{...now,revision:{choice:"dependency",contrary:"status"}},now.at)).toBeNull();
  });
});

describe("C15 • separate UTC-second status adapter",()=>{
  const status = (...rows:string[])=>statusHandoff(["Status handoff | 1",
    "Scope | Acct | A1 | 2026-05-01T15:00:00Z | 2026-05-01T16:00:00Z",
    ...rows.map(row=>"Status | Acct | A1 | 2026-05-01T"+row),
    "Rule | ready | desk | inspect | report | hold | revert",
    "Rule | held | desk | wait | update | hold | revert"].join("\n"));
  it.each([["15:00:00Z","withheld"],["15:00:01Z","matched"],["16:00:00Z","matched"],["16:00:01Z","withheld"]])
    ("checks edit < %s <= cutoff",(time,kind)=>expect(status(time+" | ready")?.kind).toBe(kind));
  it("withholds opposed eligible statuses in both orders",()=>{
    const rows = ["15:00:01Z | ready","16:00:00Z | held"];
    for (const pair of [rows,[...rows].reverse()]) expect(status(...pair)).toEqual({kind:"withheld",reason:"contradictory"});
  });
});
