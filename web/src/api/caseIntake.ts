/** A local private source is one creation command, never a project followed by an unguarded paste. */
import {ApiError, request, type SourceDetail} from "./client";
import {receiptSlots, type ReceiptChoices} from "../domain/caseReceipt";

export type CaseCommand = {command_id:string; title:string; text:string};
export type PrivateCase = {
  blueprint:{id:string;title:string;mode:"workflow"}; branch_id:string; rev:0; target_id:string;
  source_id:string; source_sha256:string;
};
export type CasePacket = {
  version:1; branch_id:string; base_rev:number; target_id:string;
  source:SourceDetail; source_id:string; source_sha256:string; receipt:string; choices:ReceiptChoices|null;
};

const hex=(v:unknown)=>typeof v==="string" && /^[a-f0-9]{64}$/.test(v);
const id=(v:unknown)=>typeof v==="string" && /^[A-Za-z0-9_-]{1,64}$/.test(v);
const invalid=()=>new Error("This private record no longer matches. Reopen the case.");

/** Only a lost delivery response is ambiguous. Never retain a free-form error or its payload. */
export function isAmbiguousCaseSave(error:unknown):boolean {
  return error instanceof ApiError && error.code==="case_save_unconfirmed";
}
async function privateRequest<T>(path:string, options:RequestInit={}):Promise<T> {
  try { return await request<T>(path,options); }
  catch(error) {
    const status=error instanceof ApiError?error.status:0;
    const aborted=error instanceof Error && error.name==="AbortError";
    if (options.method==="PUT" && !aborted && (!status||status===408||status>=500)) {
      throw new ApiError(status,"case_save_unconfirmed","Save unconfirmed. Retry the same change.");
    }
    throw new ApiError(status,"case_unavailable","Reopen the original record and check access.");
  }
}

const object=(v:unknown):v is Record<string,unknown>=>!!v&&typeof v==="object"&&!Array.isArray(v);
const exact=(v:unknown,keys:string[])=>object(v)&&Object.keys(v).length===keys.length&&
  keys.every(k=>Object.prototype.hasOwnProperty.call(v,k));
const label=(v:unknown)=>typeof v==="string"&&!!v.trim()&&Array.from(v).length<=64&&!v.includes("\0");
const integer=(v:number,max:number)=>Number.isSafeInteger(v)&&v>=0&&v<=max;

/** Stable comparison of typed operator inputs, not the server's map of keys, nor a derived result. */
function choiceKey(v:ReceiptChoices|null,text:string):string {
  if(v===null) return "null";
  if(!exact(v,["record","revision","clock","cutoff","inclusive","picks","terms"])||
     !label(v.record)||!label(v.revision)||(v.clock!=="same_day"&&v.clock!=="unknown")||
     (v.cutoff!==null && (typeof v.cutoff!=="string"||!/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(v.cutoff)))||
     (v.inclusive!==null && typeof v.inclusive!=="boolean")||!object(v.picks)) throw invalid();
  const spans=receiptSlots.filter(k=>Object.prototype.hasOwnProperty.call(v.picks,k));
  if(spans.length!==Object.keys(v.picks).length) throw invalid();
  const points=Array.from(text);
  for(const k of spans){
    const p=v.picks[k]!;
    if(!exact(p,["start","end","revision"])||!label(p.revision)||
       !integer(p.start,points.length)||!integer(p.end,points.length)||p.start>=p.end||
       (p.start>0&&!/[\r\n]/.test(points[p.start-1]))||
       (p.end<points.length&&!/[\r\n]/.test(points[p.end]))) throw invalid();
    const line=points.slice(p.start,p.end).join("");
    if(!line.trim()||/[\r\n]/.test(line)) throw invalid();
  }
  const t=v.terms;
  if(t!==null&&(!exact(t,["price","net","freight","floor_bps","currency"])||
     !integer(t.price,1e12)||!integer(t.net,1e12)||!integer(t.freight,1e12)||
     !integer(t.floor_bps,1e4)||(t.currency!=="CAD"&&t.currency!=="USD"))) throw invalid();
  return JSON.stringify([v.record,v.revision,v.clock,v.cutoff,v.inclusive,
    spans.map(k=>[k,v.picks[k]!.start,v.picks[k]!.end,v.picks[k]!.revision]),
    t&&[t.price,t.net,t.freight,t.floor_bps,t.currency]]);
}
export async function sourceDigest(text:string) {
  const bytes=await crypto.subtle.digest("SHA-256",new TextEncoder().encode(text));
  return Array.from(new Uint8Array(bytes),n=>n.toString(16).padStart(2,"0")).join("");
}

export async function createPrivateCase(input:CaseCommand):Promise<PrivateCase>{
  const {command_id,title,text}=input;
  const expected=await sourceDigest(text);
  const c=await privateRequest<PrivateCase>("/api/case-intake",{
    method:"POST",body:JSON.stringify({command_id,title,text}),
  });
  if(!id(c?.blueprint?.id)||c.blueprint.title!==title||c.blueprint.mode!=="workflow"||
     !id(c.branch_id)||c.rev!==0||!id(c.source_id)||!id(c.target_id)||c.source_sha256!==expected) throw invalid();
  return c;
}

const url=(branchId:string)=>"/api/branches/"+encodeURIComponent(branchId)+"/case-receipt";
async function checked(p:CasePacket,branchId:string,rev:number,expected?:string):Promise<CasePacket>{
  if(p?.version!==1||p.branch_id!==branchId||p.base_rev!==rev||
     !hex(p.receipt)||(expected!==undefined && p.receipt!==expected)||
     !id(p.target_id)||!id(p.source_id)||p.source?.id!==p.source_id||
     p.source.share_scope!=="private"||p.source.source_type!=="case_record"||p.source.version!==1||
     typeof p.source.text!=="string"||!hex(p.source_sha256)||p.source.sha256!==p.source_sha256||
     await sourceDigest(p.source.text)!==p.source_sha256||
     !p.source.text.trim()||Array.from(p.source.text).length>200_000) throw invalid();
  choiceKey(p.choices,p.source.text);
  return p;
}
export async function readCaseReceipt(branchId:string,rev:number,expected_receipt?:string):Promise<CasePacket>{
  const q=new URLSearchParams({base_rev:String(rev)});
  if(expected_receipt!==undefined) q.set("expected_receipt",expected_receipt);
  return checked(await privateRequest<CasePacket>(url(branchId)+"?"+q),branchId,rev,expected_receipt);
}
export async function saveCaseReceipt(packet:CasePacket,choices:ReceiptChoices|null):Promise<CasePacket>{
  const {branch_id,base_rev,source_id,source_sha256,receipt,target_id}=packet;
  const sent=choiceKey(choices,packet.source.text);
  const result=await privateRequest<CasePacket>(url(branch_id),{
    method:"PUT",body:JSON.stringify({version:1,base_rev,source_id,source_sha256,expected_receipt:receipt,choices}),
  });
  if(result?.source_id!==source_id||result?.source_sha256!==source_sha256||result?.target_id!==target_id) throw invalid();
  await checked(result,branch_id,base_rev);
  if(result.receipt===receipt||choiceKey(result.choices,result.source.text)!==sent) throw invalid();
  return result;
}
