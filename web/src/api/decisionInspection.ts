import {ApiError,request} from "./client";
import {receiptSlots} from "../domain/caseReceipt";
import type {ReceiptSlot} from "../domain/caseReceipt";
import type {ReviewLayer} from "../domain/knowledgeWindow";

export type QuestionCode = "authority"|"identity"|"cause"|"timing"|"contents";
export type CheckCode = "verify_authority"|"match_identity"|"compare_original"|"check_receipt"|"check_package"|"resolve_conflict"|"narrow_scope"|"find_original";
export type StopReason = "missing_record"|"conflicting_records"|"scope_mismatch"|"authority_unresolved"|"incomplete"|"insufficient";
export type EvidenceStatus = "missing"|"insufficient"|"disputed"|"out_of_scope"|"located";
export type MissingField = "source"|"identity"|"authority"|"acquired_at"|"scope"|"coverage"|"causality"|"material_condition";
type Range = {source_id:string;version:number;sha256:string;start:number;end:number};
export type InspectionRef = Range & {role:ReceiptSlot|"attached"|"candidate";claim_id:string|null};
type Scope = {version:1;blueprint_id:string;base_rev:number;target_id:string;question_code:QuestionCode};
type Prior = {inspection_receipt:string;expires_at:string};
export type InspectionRequest = Scope & {confirm_local:true;prior:Prior|null} & (
  | {kind:"private_case";mapping_receipt:string;review_receipt:string;layer:ReviewLayer;selected_slots:ReceiptSlot[]}
  | {kind:"attached_claim";claim_id:string;expected_receipt:string;reviewed_ranges:(Range & {complete:true})[]}
);
export type InspectionResponse = Scope & Prior & {
  branch_id:string;purpose:"inspect_local";expected_receipt:string;scope_digest:string;
  evidence_status:EvidenceStatus;missing_fields:MissingField[];check:CheckCode;stop_reason:StopReason;refs:InspectionRef[];
} & (
  | {kind:"private_case";layer:ReviewLayer;claim_id:null}
  | {kind:"attached_claim";layer:null;claim_id:string}
);

const exact=(v:object,keys:string[])=>v && typeof v==="object" && !Array.isArray(v) &&
  Object.keys(v).length===keys.length && keys.every(k=>Object.hasOwn(v,k));
const id=(v:unknown)=>typeof v==="string" && /^[A-Za-z0-9_-]{1,64}$/.test(v);
const digest=(v:unknown)=>typeof v==="string" && /^[a-f0-9]{64}$/.test(v);
const code=(value:unknown,allowed:string)=>typeof value==="string" && allowed.split(" ").includes(value);
const count=(v:number)=>Number.isSafeInteger(v) && v>=0;
const time=(v:string)=>typeof v==="string" && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/.test(v) &&
  new Date(v).toISOString().replace(".000Z","Z")===v;
const scope=["version","kind","blueprint_id","target_id","base_rev","question_code"];
const span=["source_id","version","sha256","start","end"];
const range=(r:Range)=>id(r.source_id) && count(r.version) && r.version>0 && digest(r.sha256) &&
  count(r.start) && count(r.end) && r.start<r.end;
function valid(q:InspectionRequest){
  const common=[...scope,"confirm_local","prior"];
  if(q.version!==1 || !id(q.blueprint_id) || !id(q.target_id) || !count(q.base_rev) ||
     !code(q.question_code,"authority identity cause timing contents") || q.confirm_local!==true ||
     q.prior!==null && (!exact(q.prior,["inspection_receipt","expires_at"]) ||
       !digest(q.prior.inspection_receipt) || !time(q.prior.expires_at))) return false;
  if(q.kind==="private_case") return exact(q,[...common,"mapping_receipt","review_receipt","layer","selected_slots"]) &&
    digest(q.mapping_receipt) && digest(q.review_receipt) && code(q.layer,"as_known retrospective") &&
    Array.isArray(q.selected_slots) && q.selected_slots.length<=3 &&
    q.selected_slots.every(s=>receiptSlots.includes(s)) && new Set(q.selected_slots).size===q.selected_slots.length;
  return q.kind==="attached_claim" && exact(q,[...common,"expected_receipt","claim_id","reviewed_ranges"]) &&
    id(q.claim_id) && digest(q.expected_receipt) && Array.isArray(q.reviewed_ranges) &&
    q.reviewed_ranges.length<=3 && q.reviewed_ranges.every(r=>exact(r,[...span,"complete"]) && r.complete===true && range(r)) &&
    q.reviewed_ranges.reduce((n,r)=>n+r.end-r.start,0)<=12000;
}
function checked(branch:string,q:InspectionRequest,r:InspectionResponse,now:number){
  if(!exact(r,[...scope,"branch_id","purpose","claim_id","layer","expected_receipt","scope_digest",
      "inspection_receipt","expires_at","evidence_status","missing_fields","stop_reason","check","refs"]) ||
    r.version!==1 || r.kind!==q.kind || r.purpose!=="inspect_local" || r.branch_id!==branch ||
    r.blueprint_id!==q.blueprint_id || r.base_rev!==q.base_rev || r.target_id!==q.target_id ||
    r.question_code!==q.question_code || !digest(r.scope_digest) || !digest(r.inspection_receipt) ||
    !time(r.expires_at) || Date.parse(r.expires_at)<=now || Date.parse(r.expires_at)>now+300000 ||
    q.prior && (r.inspection_receipt!==q.prior.inspection_receipt || r.expires_at!==q.prior.expires_at) ||
    !code(r.evidence_status,"missing insufficient disputed out_of_scope located") ||
    !code(r.stop_reason,"missing_record conflicting_records scope_mismatch authority_unresolved incomplete insufficient") ||
    !code(r.check,"verify_authority match_identity compare_original check_receipt check_package resolve_conflict narrow_scope find_original") ||
    !Array.isArray(r.missing_fields) || !r.missing_fields.every(v=>code(v,"source identity authority acquired_at scope coverage causality material_condition")) ||
    new Set(r.missing_fields).size!==r.missing_fields.length || !Array.isArray(r.refs) || r.refs.length>3 ||
    !r.refs.every(v=>exact(v,[...span,"role","claim_id"]) && range(v))) return false;
  if(q.kind==="private_case") return r.layer===q.layer && r.claim_id===null && r.expected_receipt===q.review_receipt &&
    r.refs.length===q.selected_slots.length && r.refs.every((v,i)=>v.role===q.selected_slots[i] && v.claim_id===null);
  return r.layer===null && r.claim_id===q.claim_id && r.expected_receipt===q.expected_receipt &&
    r.refs.every(v=>v.role==="attached" && id(v.claim_id) || v.role==="candidate" && v.claim_id===null &&
      q.reviewed_ranges.some(x=>x.source_id===v.source_id && x.sha256===v.sha256 && x.version===v.version &&
        x.start===v.start && x.end===v.end));
}
export async function inspectLocal(branch:string,q:InspectionRequest,signal:AbortSignal,now?:number):Promise<InspectionResponse>{
  try {
    if(signal.aborted || !id(branch) || !valid(q)) throw Error();
    const r=await request<InspectionResponse>("/api/branches/"+branch+"/inspect-decision",{
      method:"POST",body:JSON.stringify(q),signal,
    });
    if(signal.aborted || !checked(branch,q,r,now ?? Date.now())) throw Error();
    return r;
  } catch(error) {
    const message="Inspection unavailable. Recheck the saved selection and permissions.";
    // Preserve only the fact that the bound scope failed, not its content.
    if(error instanceof ApiError && error.status===409 && error.code!=="inspection_disabled")
      throw new ApiError(409,"inspection_unavailable",message);
    throw Error(message);
  }
}
