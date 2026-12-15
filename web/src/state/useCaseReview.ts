import {useLayoutEffect, useMemo, useRef, useState} from "react";
import type {CasePacket} from "../api/caseIntake";
import {readReview, saveReview, type Review, type Change} from "../api/caseReviews";
import {windowForReview, type ReviewLayer} from "../domain/knowledgeWindow";
import {reconcileManifest} from "../domain/manifestCheck";
import {buildDecisionFrame, type Binding} from "../domain/decisionFrame";
import {useBlueprint} from "./blueprint";

type Context = {blueprintId:string|null; branchId:string|null; revision:number;
  sourceId?:string; sha?:string; enabled:boolean; reading:boolean; selected:string|null; tools:boolean};
type Mode = ReviewLayer | "edit";
type Session = {scope:string; id:string; packet:CasePacket; data?:Review; mode:Mode};
type Live = Session & {data:Review; seq:number; view:string; warning:boolean};

function project(live:Live) {
  const {packet,data:r,mode}=live;
  if (!packet.choices || !r.review_head || !r.window || mode==="edit") return null;
  const source={text:packet.source.text,sourceId:r.source_id,sourceSha256:r.source_sha256};
  const view=windowForReview(source,packet.choices,r.window,mode);
  const manifest=reconcileManifest(source,packet.choices,r.manifest,view);
  const revision=mode==="retrospective" && r.revision && view.visible.includes(r.revision.contrary) ? r.revision : null;
  const at:Binding={blueprintId:r.blueprint_id,branchId:r.branch_id,baseRev:r.base_rev,
    targetId:r.target_id,session:live.id,layerId:mode,requestSeq:live.seq,evidenceReceipt:r.receipt,
    policyBinding:r.policy_binding,sourceId:r.source_id,sourceSha256:r.source_sha256,
    mappingReceipt:r.mapping_receipt,reviewHead:r.review_head,semanticDigest:r.receipt,input:Object.freeze({view,manifest,revision})};
  return buildDecisionFrame(at,{kind:"timeline",at,view,manifest,revision},at);
}

/** Opt-in, in-memory only. No legacy source hints are mounted in a historical
 * view. Suppress all three projections together before a request or a reveal. */
export function useCaseReview(context:Context) {
  const {blueprintId:bp,branchId,revision,sourceId,sha,enabled,reading,selected,tools}=context;
  const scope=JSON.stringify([bp,branchId,revision,sourceId,sha]);
  const view=JSON.stringify([reading,selected,tools]);
  const session=useRef<Session|null>(null);
  const sequence=useRef(0);
  const owner=useRef<string|null>(null);
  const [state,setState]=useState<Live|null>(null);
  const [status,setStatus]=useState<"off"|"busy"|"ready"|"blocked">("off");
  const active=status!=="off";
  const live=enabled && state?.scope===scope && state.view===view && status==="ready" ? state : null;
  const frame=useMemo(()=>live ? project(live) : null,[live]);
  function stop(next:"off"|"blocked"){
    ++sequence.current;
    session.current=null;
    if(next==="off") owner.current=null;
    setState(null); setStatus(next);
  }
  function belongs(s:Session){
    const b=useBlueprint.getState(),p=s.packet;
    return enabled && bp && !document.hidden && s.scope===scope && p.branch_id===branchId &&
      p.base_rev===revision && p.source_id===sourceId && p.source_sha256===sha && p.choices &&
      b.blueprintId===bp && b.branchId===branchId && b.rev===revision && b.saveState==="saved" &&
      !b.whatIf && !b.deletingBranchId && p.target_id==="case-handoff" &&
      b.nodes.some(n=>n.id===p.target_id && n.data.family==="process") &&
      b.sources.some(x=>x.id===sourceId && x.sha256===sha && x.version===1 &&
        x.source_type==="case_record" && x.share_scope==="private" && x.source_key===p.source.source_key);
  }
  async function verify(s:Session,change?:Change) {
    if(!bp || !belongs(s)) return stop("blocked");
    const seq=++sequence.current;
    session.current=s; owner.current=scope;
    setState(null); setStatus("busy");
    try {
      let data:Review;
      let warning=false;
      if(change && s.data){
        try { data=await saveReview(s.packet,s.data,change,()=>seq===sequence.current && !!belongs(s)); }
        catch(error){
          if (!(error instanceof RangeError)) throw error;
          data=s.data; warning=true;
        }
      } else {
        data=await readReview(bp,s.packet,s.data?.review_head);
        if(s.data && data.receipt!==s.data.receipt) throw Error();
        // A stale successful response can be delayed in transit on any
        // layer switch or focus check, not just the initial disclosure.
        if(seq!==sequence.current || !belongs(s)) throw Error();
        const confirmed=await readReview(bp,s.packet,data.review_head);
        if(confirmed.receipt!==data.receipt) throw Error();
      }
      if(seq!==sequence.current) return;
      if(!belongs(s)) return stop("blocked");
      const mode=warning || !data.window ? "edit" : !s.data || change?.kind==="window" ? "as_known" :
        change ? "retrospective" : s.mode;
      const next={...s,mode,data};
      session.current=next;
      setState({...next,seq,view,warning}); setStatus("ready");
    } catch { if(seq===sequence.current) stop("blocked"); }
  }
  useLayoutEffect(()=>{
    if(!active) return;
    const s=session.current;
    if(owner.current!==scope) {stop("off"); return;}
    if(!s) return;
    if(!enabled) {stop("blocked"); return;}
    if(s.data && state && state.view!==view) void verify(s);
    const hide=()=>stop("blocked");
    const check=()=>{ if(session.current?.data && status==="ready") void verify(session.current); };
    const visibility=()=>{ if(document.hidden) hide(); };
    document.addEventListener("visibilitychange",visibility);
    window.addEventListener("pagehide",hide);
    window.addEventListener("focus",check);
    const timer=window.setInterval(check,60_000);
    return ()=>{
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange",visibility);
      window.removeEventListener("pagehide",hide);
      window.removeEventListener("focus",check);
    };
  },[active,scope,enabled,view,status]);
  useLayoutEffect(()=>()=>{++sequence.current;session.current=null;},[]);
  return {active,live,frame,status,close:()=>stop("off"),
    open:(packet:CasePacket)=>void verify({scope,packet,id:crypto.randomUUID(),mode:"edit"}),
    switchTo:(mode:Mode)=>{if(live) void verify({...live,mode});},
    save:(change:Change)=>{if(live) void verify(live,change);},
  };
}
export type CaseReviewState=ReturnType<typeof useCaseReview>;
