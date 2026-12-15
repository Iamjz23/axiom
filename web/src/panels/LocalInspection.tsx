import {useLayoutEffect, useRef, useState} from "react";
import {inspectLocal, type InspectionRef, type InspectionRequest, type InspectionResponse, type QuestionCode} from "../api/decisionInspection";
import type {CasePacket} from "../api/caseIntake";
import {ApiError,type SourceSummary} from "../api/client";
import type {ReceiptSlot} from "../domain/caseReceipt";
import type {Frame} from "../domain/decisionFrame";
import {bindInspectionModel, buildInspectionFrame, type InspectionBinding, type InspectionFrame} from "../domain/inspectionFrame";
import {inspectDecision, type Selection} from "../domain/selfInspection";
import {labels} from "./receiptHints";
import "../styles/decisionInspection.css";

type Props = {frame:Frame;packet:CasePacket} |
  {selection:Selection;blueprintId:string;sources:readonly SourceSummary[]};
type Result = {binding:InspectionBinding;response:InspectionResponse;frame:InspectionFrame;
  model:ReturnType<typeof bindInspectionModel>;quote?:string};
const questions:Record<QuestionCode,string> = {
  identity:"Do the records match?", timing:"Was it received in time?", contents:"Was the package complete?",
  cause:"What could explain the failure?", authority:"Who can authorize this action?",
};
const limits = {
  missing_record:"A required record is missing.", conflicting_records:"The records conflict.",
  scope_mismatch:"The scopes do not match.", authority_unresolved:"Authority remains unresolved.",
  incomplete:"Not all material conditions can be checked.", insufficient:"The evidence is insufficient for a conclusion.",
};

function locate(props:Props,ref:InspectionRef) {
  if ("packet" in props) {
    const source=props.packet.source;
    if (source.id!==ref.source_id || source.sha256!==ref.sha256 || source.version!==ref.version) return null;
    const chars=Array.from(source.text);
    const line=chars.slice(0,ref.start).join("").split(/\r\n?|\n/).length;
    if (ref.end>chars.length) return null;
    return "Line "+line+" · "+chars.slice(ref.start,ref.end).join("");
  }
  const source=props.sources.find(s=>s.id===ref.source_id);
  const node=props.selection.board.nodes.find(n=>n.id===ref.claim_id)?.data;
  if (!source || source.sha256!==ref.sha256 || source.version!==ref.version || source.share_scope!=="shareable" ||
      node?.family!=="evidence" || !node.quote || Array.from(node.quote).length!==ref.end-ref.start) return null;
  return node.quote;
}

// The legacy engine inspects all claims, including controls, and passes the
// graph to a local worker. Never filter the graph to manufacture clearance.
// Skip the optional model if ANY evidence lies outside this exact inspection.
function modelAllowed(props:Props,response:InspectionResponse) {
  if (!("selection" in props) || response.kind!=="attached_claim") return false;
  const {board,claimId}=props.selection;
  return !!board.derived.routedRun?.result && !!board.derived.routed?.spec &&
    response.refs.some(ref=>ref.claim_id===claimId) &&
    board.nodes.every(({id,data})=>data.family!=="evidence" || response.refs.some(ref=>
      ref.role==="attached" && ref.claim_id===id && data.sourceId===ref.source_id &&
      data.sourceSha256===ref.sha256 && data.sourceStart===ref.start && data.sourceEnd===ref.end &&
      locate(props,ref)!==null));
}

/** A fresh server check precedes the first paint and every exact excerpt.
 * Nothing is written to graph state, browser storage, or a provider packet. */
export function LocalInspection(props:Props & {onScopeInvalid:()=>void}) {
  const input="frame" in props ? props.frame : props.selection;
  const [question,setQuestion]=useState<QuestionCode|"">("");
  const [slots,setSlots]=useState<ReceiptSlot[]>([]);
  const [result,setResult]=useState<Result|null>(null);
  const [status,setStatus]=useState<"ready"|"busy"|"blocked">("ready");
  const current=useRef<InspectionBinding|null>(null);
  const pending=useRef<AbortController|null>(null);
  const sequence=useRef(0);

  function forget() {
    current.current=null;
    pending.current?.abort();
    pending.current=null;
  }
  function clear(blocked=false) {
    forget();
    setResult(null);
    setStatus(blocked?"blocked":"ready");
  }
  useLayoutEffect(()=>{
    clear(); setQuestion(""); setSlots([]);
    function hide(){clear(true);}
    function visibility(){if(document.hidden) hide();}
    document.addEventListener("visibilitychange",visibility);
    window.addEventListener("pagehide",hide);
    return ()=>{
      forget();
      document.removeEventListener("visibilitychange",visibility);
      window.removeEventListener("pagehide",hide);
    };
  },[input]);
  useLayoutEffect(()=>{
    if(!result && status!=="busy") return;
    const ms=result ? Date.parse(result.response.expires_at)-Date.now() : 20000;
    const timer=window.setTimeout(()=>clear(true),Math.max(0,ms));
    return ()=>window.clearTimeout(timer);
  },[result,status]);

  function begin(q:QuestionCode):InspectionBinding {
    const shared={version:1,question_code:q,confirm_local:true,prior:null} as const;
    const request:InspectionRequest="frame" in props ?
      {...shared,kind:"private_case",blueprint_id:props.frame.at.blueprintId,base_rev:props.frame.at.baseRev,
        target_id:props.frame.at.targetId,mapping_receipt:props.frame.at.mappingReceipt,review_receipt:props.frame.at.evidenceReceipt,
        layer:props.frame.at.layerId,selected_slots:[...slots]} :
      {...shared,kind:"attached_claim",blueprint_id:props.blueprintId,
        base_rev:props.selection.revision,target_id:props.selection.targetId,claim_id:props.selection.claimId,
        expected_receipt:props.selection.evidence.receipt,reviewed_ranges:[]};
    Object.freeze(request.kind==="private_case"? request.selected_slots:request.reviewed_ranges);
    return Object.freeze({input,request:Object.freeze(request),blueprintId:request.blueprint_id,
      branchId:"at" in input ? input.at.branchId:input.branchId,requestSeq:++sequence.current,
      session:"at" in input ? input.at.session : crypto.randomUUID(),
      privatePicks:"packet" in props ? props.packet.choices!.picks : undefined});
  }

  async function check(index?:number) {
    if(!question || document.hidden || pending.current) return;
    const previous=index===undefined?null:result;
    const binding=previous?.binding ?? begin(question);
    const {branchId,request}=binding;
    const controller=new AbortController();
    const {signal}=controller;
    current.current=binding;
    pending.current=controller;
    setResult(null);setStatus("busy");
    try {
      const first=previous?.response ?? await inspectLocal(branchId,request,signal);
      if(signal.aborted || !buildInspectionFrame(binding,first,current.current)) throw Error();
      let model=previous?.model ?? null;
      if(!previous && "board" in input && modelAllowed(props,first)) {
        model=bindInspectionModel(binding,await inspectDecision(input,signal));
      }
      if(signal.aborted) return;
      const prior={inspection_receipt:first.inspection_receipt,expires_at:first.expires_at};
      const checked=await inspectLocal(branchId,{...request,prior},signal);
      if(model && !modelAllowed(props,checked)) throw Error();
      const frame=buildInspectionFrame(binding,checked,current.current,model);
      if(signal.aborted || document.hidden || !frame || JSON.stringify(first)!==JSON.stringify(checked)) throw Error();
      const quote=index===undefined ? undefined : locate(props,frame.refs[index]);
      if(quote===null) throw Error();
      setResult({binding,response:checked,frame,model,quote});
      setStatus("ready");
    } catch(error) {
      if(!signal.aborted) {
        clear(true);
        // Immediately mask dependent projections on a known scope failure.
        // Their original readers revalidate the same head/receipt, never a model.
        if(error instanceof ApiError && error.status===409) props.onScopeInvalid();
      }
    } finally {
      if(pending.current===controller) pending.current=null;
    }
  }
  const busy=status==="busy";
  const frame=result?.binding.input===input ? result.frame:null;
  return <section id="local-inspection" aria-label="Inspect a decision locally">
    <h3>Challenge a decision</h3>
    <label>What needs checking?
      <select id="inspection-question" value={question} onChange={e=>{clear();setQuestion(e.target.value as QuestionCode|"");}}>
        <option value="">Choose a question</option>
        {Object.entries(questions).map(([code,title])=><option key={code} value={code}>{title}</option>)}
      </select>
    </label>
    {"at" in input && <fieldset><legend>Use up to three visible lines</legend>
      {input.basis.view.visible.map(k=><label key={k}><input type="checkbox" id={"inspection-range-"+k}
        checked={slots.includes(k)} disabled={!slots.includes(k) && slots.length===3} onChange={e=>{
          clear();setSlots(e.target.checked?[...slots,k]:slots.filter(s=>s!==k));
        }}/>{labels[k]}</label>)}
      {!slots.length && <small>No lines selected. Only gaps can be identified.</small>}
    </fieldset>}
    <small>{"board" in input?"Uses permitted attachments to this step. ":""}Local only. No AI call or saved changes.</small>
    <div className="inspection-actions">
      <button type="button" id="inspection-run" disabled={!question || busy} onClick={()=>void check()}>
        {busy?"Checking…":"Confirm and check locally"}</button>
      <button type="button" id="inspection-cancel" onClick={()=>{clear();setQuestion("");setSlots([]);}}>
        {busy?"Cancel":result?"Dismiss":"Not now"}</button>
    </div>
    {status==="blocked" && <p role="alert">Check unavailable. Reopen the record and confirm its current permissions.</p>}
    {frame && result && <div id="inspection-result" role="status" data-status={result.response.evidence_status}>
      <strong>{frame.objection}</strong>
      {result.response.evidence_status==="disputed" && <p>A reviewer disputed this claim. Check the original.</p>}
      <p><b>{frame.answerer}:</b> {frame.question}</p>
      <p><b>If yes:</b> {frame.ifYes}</p><p><b>If no:</b> {frame.ifNo}</p>
      <p><b>Stop:</b> {limits[result.response.stop_reason]} {frame.reversal}</p>
      {frame.witness && <p><b>Modeled only:</b> {frame.witness}</p>}
      <small>{frame.limit}</small>
      <div className="inspection-actions">{frame.refs.map((r,i)=>
        <button key={i} type="button" id={"inspection-ref-"+i} onClick={()=>void check(i)}>
          Locate {r.role==="attached" || r.role==="candidate" ? "record "+(i+1) : labels[r.role]}
        </button>)}</div>
      {result.quote && <p id="inspection-quote"><bdi>{result.quote}</bdi></p>}
    </div>}
  </section>;
}
