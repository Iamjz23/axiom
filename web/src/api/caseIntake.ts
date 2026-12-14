/** A local private source is one creation command, never a project followed by an unguarded paste. */
import {request, type SourceDetail} from "./client";
import type {ReceiptChoices} from "../domain/caseReceipt";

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
export async function sourceDigest(text:string) {
  const bytes=await crypto.subtle.digest("SHA-256",new TextEncoder().encode(text));
  return Array.from(new Uint8Array(bytes),n=>n.toString(16).padStart(2,"0")).join("");
}

export async function createPrivateCase(input:CaseCommand):Promise<PrivateCase>{
  const {command_id,title,text}=input;
  const expected=await sourceDigest(text);
  const c=await request<PrivateCase>("/api/case-intake",{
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
     (p.choices!==null && (!p.choices||typeof p.choices!=="object"||Array.isArray(p.choices)))) throw invalid();
  return p;
}
export async function readCaseReceipt(branchId:string,rev:number,expected_receipt?:string):Promise<CasePacket>{
  const q=new URLSearchParams({base_rev:String(rev)});
  if(expected_receipt!==undefined) q.set("expected_receipt",expected_receipt);
  return checked(await request<CasePacket>(url(branchId)+"?"+q),branchId,rev,expected_receipt);
}
export async function saveCaseReceipt(packet:CasePacket,choices:ReceiptChoices|null):Promise<CasePacket>{
  const {branch_id,base_rev,source_id,source_sha256,receipt,target_id}=packet;
  const result=await request<CasePacket>(url(branch_id),{
    method:"PUT",body:JSON.stringify({version:1,base_rev,source_id,source_sha256,expected_receipt:receipt,choices}),
  });
  if(result?.source_id!==source_id||result?.source_sha256!==source_sha256||result?.target_id!==target_id) throw invalid();
  return checked(result,branch_id,base_rev);
}
