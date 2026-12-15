/** Private operator attestations, never graph inputs or decisions. */
import {ApiError, request} from "./client";
import {sourceDigest, type CasePacket} from "./caseIntake";
import type {ReceiptSlot} from "../domain/caseReceipt";
import type {ReviewChoice} from "../domain/decisionFrame";
import {reviewedLines, type ReviewWindow} from "../domain/knowledgeWindow";
import type {ReviewManifest} from "../domain/manifestCheck";

export const choices: Record<ReviewChoice,string> = {
  entry:"Entry", assignment:"Assignment", approval:"Approval", dependency:"Upstream dependency",
  transmission:"Upload or receipt", contents:"Package contents", unknown:"Not established",
};
type Revision = {original:string; contrary:ReceiptSlot; choice:ReviewChoice};
export type Review = {
  version:1; purpose:"local_review"; branch_id:string; blueprint_id:string; target_id:string;
  source_id:string; source_sha256:string; base_rev:number; mapping_receipt:string;
  policy_binding:string; review_head:string|null; receipt:string;
  window:ReviewWindow|null; manifest:ReviewManifest|null;
  prediction:{original:string;choice:ReviewChoice}|null; revision:Revision|null;
};
export type Change =
  | {kind:"prediction";body:{choice:ReviewChoice}}
  | {kind:"revision";body:Revision}
  | {kind:"window";body:ReviewWindow}
  | {kind:"manifest";body:ReviewManifest}
  | {kind:"withdraw_review";body:Record<string,never>};
const fail = () => new Error("Reopen the private review to check its current access.");
const route = (p:CasePacket)=>"/api/branches/"+encodeURIComponent(p.branch_id)+"/case-reviews";
const hex = (v:unknown)=>typeof v==="string" && /^[0-9a-f]{64}$/.test(v);
const token = (v:unknown)=>typeof v==="string" && /^[A-Za-z0-9_./:-]{1,64}$/.test(v);
const time = (v:unknown)=>typeof v==="string" && /^(?:[01]\d|2[0-3]):[0-5]\d$/.test(v);
const exact = (x:object,keys:string[])=>x && typeof x==="object" && !Array.isArray(x) &&
  Object.keys(x).length===keys.length && keys.every(k=>Object.hasOwn(x,k));

// This closed schema has ASCII keys, exact safe integer offsets and decimal strings.
function ordered(value:unknown):string {
  return JSON.stringify(value,(_,v)=>!v || Array.isArray(v) || typeof v!=="object" ? v :
    Object.fromEntries(Object.keys(v).sort().map(k=>[k,v[k]])));
}
function validFields(p:CasePacket,r:Review) {
  const {window:w,manifest:m,prediction:a,revision:b}=r;
  const picks=p.choices!.picks;
  if (!r.review_head && (w || m || a || b)) return false;
  if (a!==null && (!exact(a,["original","choice"]) || !hex(a.original) ||
      typeof a.choice!=="string" || !Object.hasOwn(choices,a.choice))) return false;
  if (b!==null && (!a || !exact(b,["original","choice","contrary"]) || b.original!==a.original ||
      typeof b.contrary!=="string" || !Object.hasOwn(picks,b.contrary) ||
      typeof b.choice!=="string" || !Object.hasOwn(choices,b.choice))) return false;
  if (w!==null) {
    if (new Set(Object.values(picks).map(x=>x.start)).size!==Object.keys(picks).length) return false;
    if (p.choices!.clock!=="same_day" || !exact(w,["as_of","slots"]) || !time(w.as_of) ||
        !exact(w.slots,Object.keys(picks))) return false;
    for(const [k,s] of Object.entries(w.slots)){
      if (!exact(s,k==="rule" ? ["basis","known_at","applies","effective_from","effective_until"] : ["basis","known_at"]) ||
          !(s.known_at===null ? s.basis==="unknown" : time(s.known_at) && s.basis==="same_day_minute")) return false;
      if(k==="rule" && (!(s.applies==="event" || s.applies==="decision" || s.applies==="unknown") ||
          s.effective_from!==null && !time(s.effective_from) || s.effective_until!==null && !time(s.effective_until) ||
          s.effective_from && s.effective_until && s.effective_from>=s.effective_until)) return false;
    }
  }
  if(m!==null){
    const line=reviewedLines({text:p.source.text,sourceId:p.source_id,sourceSha256:p.source_sha256});
    if(!line || !exact(m,["required","submitted","upload_slot"]) ||
       !(m.upload_slot==="submitted" || m.upload_slot==="receipt") ||
       !picks.requirements || !picks.contents || !picks[m.upload_slot]) return false;
    const used=new Set([picks.requirements.start,picks.contents.start,picks[m.upload_slot]!.start]);
    if(used.size!==3 || [picks.requirements,picks.contents,picks[m.upload_slot]!].some(x=>x.revision!==p.choices!.revision)) return false;
    for(const pick of Object.values(picks)) used.add(pick.start);
    for(const list of [m.required,m.submitted]){
      if(!exact(list,["record","revision","package_ref","complete","rows"]) ||
        list.record!==p.choices!.record || list.revision!==p.choices!.revision || ![list.record,list.revision,list.package_ref].every(token) || typeof list.complete!=="boolean" ||
        !Array.isArray(list.rows) || list.rows.length>100) return false;
      for(const row of list.rows){
        if(!exact(row,["line_key","variant","unit","quantity","scale","zero_permitted","start","end"]) ||
          ![row.line_key,row.variant,row.unit].every(token) || typeof row.zero_permitted!=="boolean" ||
          !Number.isInteger(row.scale) || row.scale<0 || row.scale>9 || used.has(row.start) || !line(row)) return false;
        used.add(row.start);
        const q=row.quantity;
        if(q!==null && (typeof q!=="string" || !/^(?:0|[1-9][0-9]{0,29})(?:\.[0-9]{1,9})?$/.test(q) ||
          (q.split(".")[1]?.length ?? 0)>row.scale || !row.zero_permitted && !/[1-9]/.test(q))) return false;
      }
    }
  }
  return true;
}
async function checked(bp:string,p:CasePacket,r:Review,head?:string|null){
  if(!exact(r,["version","purpose","blueprint_id","branch_id","base_rev","target_id","source_id","source_sha256",
      "mapping_receipt","review_head","policy_binding","receipt","window","manifest","prediction","revision"]) ||
    r.version!==1 || r.purpose!=="local_review" || r.blueprint_id!==bp || r.branch_id!==p.branch_id ||
    r.base_rev!==p.base_rev || r.target_id!==p.target_id || r.source_id!==p.source_id ||
    r.source_sha256!==p.source_sha256 || r.mapping_receipt!==p.receipt || !hex(r.policy_binding) ||
    !(r.review_head===null || hex(r.review_head)) || head!==undefined && head!==r.review_head ||
    !hex(r.receipt) || !validFields(p,r)) throw fail();
  const {window,manifest,prediction,revision}=r;
  const vector=["case-review-receipt/1",r.purpose,r.policy_binding,p.receipt,r.review_head,{window,manifest,prediction,revision}];
  if (await sourceDigest(ordered(vector))!==r.receipt) throw fail();
  return r;
}

export async function readReview(bp:string,p:CasePacket,head?:string|null){
  const q=new URLSearchParams({base_rev:String(p.base_rev),mapping_receipt:p.receipt});
  if(head!==undefined) q.set("expected_parent",head ?? "");
  try { return await checked(bp,p,await request<Review>(route(p)+"?"+q),head); }
  catch { throw fail(); }
}

export async function saveReview(p:CasePacket,prior:Review,change:Change,current:()=>boolean){
  const bp=prior.blueprint_id;
  const parent=prior.review_head;
  const body=JSON.stringify({version:1,base_rev:p.base_rev,mapping_receipt:p.receipt,expected_parent:parent,
    command_id:crypto.randomUUID().replaceAll("-",""),...change});
  const send=()=>{
    if(!current()) throw fail();
    return request<Review>(route(p),{method:"POST",body});
  };
  try {
    if((await readReview(bp,p,parent)).receipt!==prior.receipt) throw fail();
    let ack:Review;
    try { ack=await send(); }
    catch(error){
      if(!current()) throw fail();
      if(error instanceof ApiError && error.status===422) throw new RangeError();
      if(error instanceof ApiError && error.status && error.status<500) throw fail();
      // Only the original command can acknowledge a lost response. Never rebase.
      await readReview(bp,p);
      ack=await send();
    }
    const result=await checked(bp,p,ack);
    if(!result.review_head || result.review_head===parent || result.policy_binding!==prior.policy_binding) throw fail();
    const fields={window:prior.window,prediction:prior.prediction,revision:prior.revision,manifest:prior.manifest};
    const expected=change.kind==="withdraw_review" ? {window:null,manifest:null,prediction:null,revision:null} :
      {...fields,[change.kind]:change.kind==="prediction"? {...change.body,original:result.review_head} : change.body};
    const {window,manifest,prediction,revision}=result;
    if(ordered(expected)!==ordered({window,manifest,prediction,revision})) throw fail();
    const live=await readReview(bp,p,result.review_head);
    if(live.receipt!==result.receipt) throw fail();
    return live;
  } catch(error) {
    if(error instanceof RangeError && (await readReview(bp,p,parent)).receipt===prior.receipt)
      throw new RangeError("Check the review fields and linked lines.");
    throw fail();
  }
}
