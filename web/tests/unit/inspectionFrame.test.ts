import { describe, expect, it } from "vitest";
import payload from "../../../fixtures/evaluation/decision-inspection-v1.json";
import ap from "../../../fixtures/studio/ap.axiom.json";
import type { InspectionRequest, InspectionResponse } from "../../src/api/decisionInspection";
import type { Selection, Inspection } from "../../src/domain/selfInspection";
import { windowForReview } from "../../src/domain/knowledgeWindow";
import { reconcileManifest } from "../../src/domain/manifestCheck";
import { buildDecisionFrame, type Binding } from "../../src/domain/decisionFrame";
import type { ReceiptChoices } from "../../src/domain/caseReceipt";
import { projectProbe } from "../../src/domain/probe";
import { fromGraphPayload, type GraphPayload } from "../../src/domain/snapshot";
import { type InspectionBinding, buildInspectionFrame, bindInspectionModel } from "../../src/domain/inspectionFrame";

const now = Date.parse("2030-01-01T00:04:59Z");
function fixture() {
  const request = Object.freeze(payload.private_case.request as InspectionRequest);
  if (request.kind!=="private_case") throw Error();
  const result = payload.private_case.response as InspectionResponse;
  const [row] = result.refs;
  const source = {sourceId:row.source_id,sourceSha256:row.sha256,
    text:"🧾x\r\n15:58 | desk | submitted\r\n15:58 | desk | submitted"};
  const choices:ReceiptChoices = {record:"H8",revision:"R2",clock:"same_day",cutoff:null,inclusive:null,terms:null,
    picks:{submitted:{start:row.start,end:row.end,revision:"R2"}}};
  const view = windowForReview(source,choices,{as_of:"16:00",slots:{
    submitted:{known_at:"15:58",basis:"same_day_minute"}}},"as_known");
  const manifest = reconcileManifest(source, choices, null, view);
  const at:Binding = {blueprintId:request.blueprint_id,branchId:result.branch_id,baseRev:request.base_rev,
    layerId:request.layer,targetId:request.target_id,session:"session",requestSeq:1,
    evidenceReceipt:request.review_receipt,mappingReceipt:request.mapping_receipt,
    policyBinding:"policy",reviewHead:"head",semanticDigest:"digest",sourceId:row.source_id,
    sourceSha256:row.sha256,input:Object.freeze({view,manifest})};
  const input = buildDecisionFrame(at,{kind:"timeline",at,view,manifest},at)!;
  const binding:InspectionBinding = Object.freeze({blueprintId:at.blueprintId,branchId:at.branchId,
    session:"inspection",requestSeq:2,request,input,privatePicks:choices.picks});
  return {binding,result};
}

function saved() {
  const request = Object.freeze(payload.attached_claim.request as InspectionRequest);
  if (request.kind!=="attached_claim") throw Error();
  const result = structuredClone(payload.attached_claim.response) as InspectionResponse;
  const [row] = result.refs;
  const {nodes,edges} = fromGraphPayload(ap.graph as GraphPayload);
  const target = "ap-exception";
  for (const name of ["main","other"]) {
    nodes.push({...nodes[0],id:name,data:{family:"evidence",title:"PRIVATE",sourceId:row.source_id,
      sourceSha256:row.sha256,sourceStart:row.start,sourceEnd:row.end}});
    edges.push({id:"e-"+name,source:name,target,relation:"attaches_evidence"});
  }
  const input:Selection = Object.freeze({board:projectProbe(nodes,edges,10),targetId:target,claimId:"main",
    branchId:result.branch_id,revision:request.base_rev,evidence:{receipt:request.expected_receipt} as Selection["evidence"]});
  result.target_id = target;
  const binding:InspectionBinding = Object.freeze({blueprintId:result.blueprint_id,branchId:result.branch_id,
    session:"session",requestSeq:3,input,request:Object.freeze({...request,target_id:target})});
  return {binding,result};
}
const model:Inspection = {version:"decision-check/1",status:"reversal",comparison:"comparison",
  witness:"Step limit: 330 s serves all.",finding:"No release.",next:{question:"?",answerable_by:"Owner",answer_that_changes:"?"}};

describe("local inspection is a transient, exact read",()=>{
  it("keeps whole-line offsets and distinct alternatives without leaking text",()=>{
    const {binding,result} = fixture();
    const frame = buildInspectionFrame(binding,result,binding,null,now)!;
    expect(frame.question).toMatch(/receipt/i);
    expect(frame.ifYes).not.toBe(frame.ifNo);
    expect(frame.refs).toEqual(result.refs);
    expect(frame.witness).toBeNull();
    expect(JSON.stringify(frame)).not.toContain("15:58");
    expect(bindInspectionModel(binding,model)).toBeNull();
    const moved = {...result,refs:[{...result.refs[0],start:30,end:54}]};
    expect(buildInspectionFrame(binding,moved,binding,null,now)).toBeNull();
  });
  it("refuses a new layer, sibling, later request, expiry, missing permission or wrong question",()=>{
    const {binding,result} = fixture();
    for (const current of [null,{...binding,session:"other"},{...binding,requestSeq:3},
      {...binding,branchId:"sibling"},{...binding,input:{...binding.input}},{...binding,request:{...binding.request}}]) {
      expect(buildInspectionFrame(binding,result,current,null,now)).toBeNull();
    }
    for (const patch of [{branch_id:"other"},{expected_receipt:"never"},{question_code:"identity"},
        {layer:"retrospective"},{base_rev:9},{target_id:"other"},{purpose:"provider"}]) {
      expect(buildInspectionFrame(binding,{...result,...patch} as InspectionResponse,binding,null,now)).toBeNull();
    }
    expect(buildInspectionFrame(binding,result,binding,null,now+1000)).toBeNull();
  });
  it("rejects replaced model identity at the same digest, and an absent run",()=>{
    const {binding,result} = saved();
    const checked = bindInspectionModel(binding,model)!;
    const {derived} = (binding.input as Selection).board;
    expect(checked).not.toBeNull();
    derived.routedRun = {...derived.routedRun!};
    expect(buildInspectionFrame(binding,result,binding,checked,now)).toBeNull();
    derived.routedRun = null;
    expect(bindInspectionModel(binding,model)).toBeNull();
  });
  it("requires an actual current process and evidence node, not a dangling attachment edge",()=>{
    const {binding,result} = saved();
    const board = (binding.input as Selection).board;
    board.nodes = board.nodes.filter(n=>n.id!==result.target_id);
    expect(buildInspectionFrame(binding,result,binding,null,now)).toBeNull();
  });
  it("rejects mismatched check and authority codes instead of presenting a lower-priority prompt",()=>{
    const {binding,result} = saved();
    const authority:InspectionBinding = {...binding,request:{...binding.request,question_code:"authority"}};
    const stale:InspectionResponse = {...result,question_code:"authority"};
    expect(buildInspectionFrame(authority,stale,authority,null,now)).toBeNull();
    expect(buildInspectionFrame(binding,{...result,check:"verify_authority"},binding,null,now)).toBeNull();
  });
  it("accepts an independently attached adverse finding; rejects stale models and detached references",()=>{
    const {binding,result} = saved();
    const before = JSON.stringify(binding.input);
    result.refs.push({...result.refs[0],claim_id:"other"});
    const checked = bindInspectionModel(binding,model);
    const frame = buildInspectionFrame(binding,result,binding,checked,now)!;
    expect(frame.witness).toContain("330 s");
    expect(frame.question).toMatch(/same|scope/i);
    expect(frame.limit).toMatch(/authority/i);
    expect(JSON.stringify(frame)).not.toContain("PRIVATE");
    expect(bindInspectionModel(binding,{...model,status:"unsupported"})).toBeNull();
    expect(buildInspectionFrame(binding,result,binding,bindInspectionModel(saved().binding,model),now)).toBeNull();
    result.refs[1].claim_id = "unrelated";
    expect(buildInspectionFrame(binding,result,binding,null,now)).toBeNull();
    expect(JSON.stringify(binding.input)).toBe(before);
  });
});
