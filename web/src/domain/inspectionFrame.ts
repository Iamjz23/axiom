import type { CheckCode, InspectionRequest, InspectionResponse, InspectionRef } from "../api/decisionInspection";
import type { ReceiptChoices } from "./caseReceipt";
import type { Frame } from "./decisionFrame";
import type { Inspection, Selection } from "./selfInspection";
import { semanticDigest } from "./semantic";
import { ROUTED_ENGINE_VERSION } from "../engine/routed.mjs";

/** The controller owns freshness and permission. This adapter never fetches,
 * runs an engine, locates source text or accepts a client-provided objection. */
export type InspectionBinding = Readonly<{
  blueprintId:string; branchId:string; session:string; requestSeq:number;
  request:InspectionRequest; input:Frame|Selection; privatePicks?:ReceiptChoices["picks"];
}>;
export type InspectionFrame = Readonly<{
  objection:string; question:string; answerer:string; ifYes:string; ifNo:string;
  reversal:string; targetId:string; limit:string; witness:string|null; refs:readonly InspectionRef[];
}>;
type Prompt = Pick<InspectionFrame,"objection"|"question"|"answerer"|"ifYes"|"ifNo"|"reversal">;
const prompts:Record<CheckCode,Prompt> = {
  verify_authority:{
    objection:"Authority unresolved. Ask the process owner.",answerer:"Process owner",
    question:"Does the current rule delegate this operation to the named owner for these cases?",
    ifYes:"Verify the effective dates and scope of the delegation.",
    ifNo:"Hold the action and request the controlling delegation.",
    reversal:"Stop if the delegation expired or covers another operation.",
  },
  match_identity:{
    objection:"Similar labels do not establish a shared scope.",answerer:"Operator",
    question:"Is this the same record, revision, period and eligible population?",
    ifYes:"Review the linked revision and its exceptions.",ifNo:"Request the current matching record.",
    reversal:"Discard the comparison if any identity changes.",
  },
  compare_original:{
    objection:"A reported failure does not establish its cause.",answerer:"Reviewer",
    question:"Was the disputed information present on the complete original at intake?",
    ifYes:"Compare the extracted value and original lookup input with a known-good case.",
    ifNo:"Check whether the information was required before requesting a correction.",
    reversal:"Reopen the diagnosis if the original revision differs or the check was later.",
  },
  check_receipt:{
    objection:"Upload alone does not establish receipt.",answerer:"Operator",
    question:"Is there an external receipt for this exact revision on the controlling clock?",
    ifYes:"Compare the receipt with the stated cutoff and boundary.",
    ifNo:"Request the original acknowledgement. Do not infer non-receipt.",
    reversal:"Withhold the timing conclusion if the clocks or revisions differ.",
  },
  check_package:{
    objection:"Two linked documents do not establish matching contents.",answerer:"Operator",
    question:"Do both complete lists identify this package and revision?",
    ifYes:"Compare each item, variant, unit and quantity.",ifNo:"Request the current itemized manifest.",
    reversal:"Reopen the comparison if a list is incomplete or superseded.",
  },
  resolve_conflict:{
    objection:"A contrary record prevents relying on agreement alone.",answerer:"Reviewer",
    question:"Do the conflicting observations cover the same event and scope?",
    ifYes:"Reconcile the disagreement against the original records.",
    ifNo:"Separate the scopes before comparing claims.",
    reversal:"Keep the recommendation on hold while the conflict is unresolved.",
  },
  narrow_scope:{
    objection:"The evidence window cannot show every material condition.",answerer:"Reviewer",
    question:"Can the question be narrowed without omitting an exception?",
    ifYes:"Recheck the narrower question with complete conditions.",
    ifNo:"Withhold the recommendation and inspect the complete original.",
    reversal:"Stop if a qualification would be cut off.",
  },
  find_original:{
    objection:"The original evidence is missing from this check.",answerer:"Operator",
    question:"Can you locate the original record for this step and revision?",
    ifYes:"Verify its origin, scope and availability.",ifNo:"Record the gap and stop this check.",
    reversal:"Discard any inference that relied on the missing record.",
  },
};

export function isInspectionCurrent(a:InspectionBinding,b:InspectionBinding|null):boolean {
  if (!b || !a.session || a.session!==b.session || !Number.isSafeInteger(a.requestSeq) || a.requestSeq<0 ||
      a.requestSeq!==b.requestSeq || a.input!==b.input || a.request!==b.request ||
      a.privatePicks!==b.privatePicks || a.blueprintId!==b.blueprintId || a.branchId!==b.branchId) return false;
  const {input,request:q} = a;
  if (q.blueprint_id!==a.blueprintId || q.confirm_local!==true) return false;
  if (q.kind==="private_case") {
    if (!("at" in input)) return false;
    const {at,basis} = input;
    return at.blueprintId===a.blueprintId && at.branchId===a.branchId && at.baseRev===q.base_rev &&
      at.targetId===q.target_id && at.layerId===q.layer && at.mappingReceipt===q.mapping_receipt &&
      at.evidenceReceipt===q.review_receipt && at.input.view===basis.view && at.input.manifest===basis.manifest &&
      q.selected_slots.every(role=>basis.view.visible.includes(role));
  }
  return "board" in input && input.branchId===a.branchId && input.revision===q.base_rev &&
    input.targetId===q.target_id && input.claimId===q.claim_id && input.evidence.receipt===q.expected_receipt &&
    input.board.nodes.some(n=>n.id===q.target_id && n.data.family==="process") &&
    input.board.nodes.some(n=>n.id===q.claim_id && n.data.family==="evidence") &&
    input.board.edges.some(e=>e.relation==="attaches_evidence" && e.source===q.claim_id && e.target===q.target_id);
}

type BoundModel = Readonly<{at:InspectionBinding; digest:string; run:object; spec:object; witness:string}>;
export function bindInspectionModel(at:InspectionBinding,inspection:Inspection):BoundModel|null {
  if (!isInspectionCurrent(at,at) || !("board" in at.input) || inspection.version!=="decision-check/1" ||
      inspection.status==="unsupported" || !inspection.witness) return null;
  const {nodes,edges,derived} = at.input.board;
  const run = derived.routedRun?.result;
  if (!derived.routedRun || !run || run.engineVersion!==ROUTED_ENGINE_VERSION || !derived.routed?.spec ||
      run.ledger.arrived!==derived.routed.spec.requestedUnits ||
      semanticDigest(nodes,edges,{titles:true})!==derived.digest) return null;
  return Object.freeze({at,digest:derived.digest,run:derived.routedRun,spec:derived.routed.spec,witness:inspection.witness});
}

function matches(at:InspectionBinding,r:InspectionResponse) {
  const {request:q,input} = at;
  const acting = q.question_code==="authority";
  if (acting!==(r.check==="verify_authority") || acting!==(r.stop_reason==="authority_unresolved")) return false;
  if (r.version!==1 || r.purpose!=="inspect_local" || r.blueprint_id!==at.blueprintId || r.branch_id!==at.branchId ||
      r.base_rev!==q.base_rev || r.target_id!==q.target_id || r.question_code!==q.question_code || r.refs.length>3 ||
      q.prior && (q.prior.inspection_receipt!==r.inspection_receipt || q.prior.expires_at!==r.expires_at)) return false;
  if (q.kind==="private_case") {
    return "at" in input && r.kind==="private_case" && r.layer===q.layer && r.expected_receipt===q.review_receipt &&
      r.refs.length===q.selected_slots.length && r.refs.every((ref,i)=>{
        const slot = q.selected_slots[i], pick = at.privatePicks?.[slot];
        return ref.role===slot && ref.claim_id===null && ref.source_id===input.at.sourceId && ref.version===1 &&
          ref.sha256===input.at.sourceSha256 && pick?.start===ref.start && pick.end===ref.end;
      });
  }
  return "board" in input && r.kind==="attached_claim" && r.claim_id===q.claim_id &&
    r.expected_receipt===q.expected_receipt && r.refs.every(ref=>{
      if (ref.role==="candidate") return q.reviewed_ranges.some(s=>s.complete && s.source_id===ref.source_id &&
        s.version===ref.version && s.sha256===ref.sha256 && s.start===ref.start && s.end===ref.end);
      // Check against all current attachments, not the three old display slots.
      const {nodes,edges} = input.board;
      const data = nodes.find(n=>n.id===ref.claim_id)?.data;
      return ref.role==="attached" && data?.family==="evidence" && data.sourceId===ref.source_id &&
        data.sourceSha256===ref.sha256 && data.sourceStart===ref.start && data.sourceEnd===ref.end &&
        edges.some(e=>e.relation==="attaches_evidence" && e.source===ref.claim_id && e.target===q.target_id);
    });
}

/** Reproject a freshly validated response only. No partial stale results,
 * positive recommendation, inferred authority or new editable graph state. */
export function buildInspectionFrame(expected:InspectionBinding,result:InspectionResponse,
    current:InspectionBinding|null,model:BoundModel|null=null,now=Date.now()):InspectionFrame|null {
  const expiry = Date.parse(result.expires_at);
  if (!isInspectionCurrent(expected,current) || !(now<expiry && expiry<=now+300000) ||
      !matches(expected,result) || !Object.hasOwn(prompts,result.check)) return null;
  if (model) {
    if (!isInspectionCurrent(model.at,current) || !("board" in expected.input)) return null;
    const {nodes,edges,derived} = expected.input.board;
    if (derived.routedRun!==model.run || derived.routed?.spec!==model.spec ||
        derived.digest!==model.digest || semanticDigest(nodes,edges,{titles:true})!==model.digest) return null;
  }
  return {...prompts[result.check],targetId:result.target_id,refs:result.refs,witness:model?.witness??null,
    limit:"Local evidence only. No change to capacity, release authority or the saved workflow."};
}
