import {studioCue} from "../domain/studioCue";
import {LocalInspection} from "./LocalInspection";
import {useLayoutEffect, useRef, useState} from "react";
import {choices} from "../api/caseReviews";
import {receiptSlots, type ReceiptSlot} from "../domain/caseReceipt";
import {reviewedLines, type ReviewStamp, type ReviewWindow} from "../domain/knowledgeWindow";
import type {ReviewChoice, Frame} from "../domain/decisionFrame";
import type {CaseReviewState} from "../state/useCaseReview";
import {labels} from "./receiptHints";
import {ManifestEditor, type ManifestDraft} from "./ManifestEditor";
import "../styles/caseReview.css";

type Props={review:CaseReviewState};
type Live=NonNullable<CaseReviewState["live"]>;
function selectedLine(live:Live) {
  const {packet:p}=live;
  const line=reviewedLines({sourceId:p.source_id,text:p.source.text,sourceSha256:p.source_sha256});
  return (slot:ReceiptSlot)=>line?.(p.choices!.picks[slot]!) ?? "";
}

type Drafts={dirty?:string;receipt:string; manifest:{current:ManifestDraft|null};
  window?:ReviewWindow; choice?:ReviewChoice|""; contrary?:ReceiptSlot|""};
type EditorProps=Props & {drafts:Drafts};
function Hypothesis({review,drafts}:EditorProps) {
  const {data,packet}=review.live!;
  const [choice,set]=useState<ReviewChoice|"">(drafts.choice ?? "");
  const [contrary,select]=useState<ReceiptSlot|"">(drafts.contrary ?? "");
  const original=data.prediction?.original;
  return <section>
    <h3>{original ? "What changed your mind?" : "Your first hypothesis"}</h3>
    {original && <><p>First: {choices[data.prediction!.choice]}</p>
      <label>Contrary observation<select id="review-contrary" value={contrary}
        onChange={e=>select(drafts.contrary=e.target.value as ReceiptSlot)}>
        <option value="">Choose linked evidence</option>
        {receiptSlots.filter(k=>packet.choices!.picks[k]).map(k=><option key={k} value={k}>{labels[k]}</option>)}
      </select></label>
      {contrary && <p><bdi>{selectedLine(review.live!)(contrary)}</bdi></p>}</>}
    <label>{original ? "Revised hypothesis" : "What would you investigate?"}
      <select id={original?"review-revised":"review-first"} value={choice}
        onChange={e=>set(drafts.choice=e.target.value as ReviewChoice)}>
        <option value="">Choose a hypothesis</option>
        {Object.entries(choices).map(([key,value])=><option value={key} key={key}>{value}</option>)}
      </select>
    </label>
    <button type="button" disabled={!choice || !!original && !contrary}
      id={original?"review-save-revision":"review-save-first"} onClick={()=>{
        if(original && choice && contrary) review.save({kind:"revision",body:{original,choice,contrary}});
        else if(!original && choice) review.save({kind:"prediction",body:{choice}});
      }}>{original?"Save revised choice":"Save first hypothesis"}</button>
    <p>Optional. This is your interpretation, not a result or a score.</p>
  </section>;
}

function Availability({review,drafts}:EditorProps){
  const live=review.live!;
  const {data,packet}=live;
  const [draft,set]=useState<ReviewWindow>(()=>drafts.window ?? data.window ?? {as_of:"",slots:Object.fromEntries(
    receiptSlots.filter(k=>packet.choices!.picks[k]).map(k=>[k,{basis:"unknown",known_at:null,
      ...(k==="rule"?{applies:"unknown",effective_from:null,effective_until:null}:{})}]))});
  useLayoutEffect(()=>{drafts.window=draft;},[draft,drafts]);
  const line=selectedLine(live);
  function patch(k:ReceiptSlot,changes:Partial<ReviewStamp>){
    set({...draft,slots:{...draft.slots,[k]:{...draft.slots[k]!,...changes}}});
  }
  if(packet.choices!.clock!=="same_day") return <section>
    <h3>Time basis not confirmed</h3><p>Return to links and confirm one synchronized day before comparing times.</p>
  </section>;
  const policy=draft.slots.rule;
  return <section>
    <h3>What could you know then?</h3>
    <label>Decision time<input type="time" id="review-as-of" value={draft.as_of}
      onChange={e=>set({...draft,as_of:e.target.value})}/></label>
    <p>Enter when each record became available, not when it happened. Use the same day and clock. Blank means unknown. List times must cover every linked item.</p>
    {receiptSlots.filter(k=>draft.slots[k]).map(k=><div key={k} className="review-stamp">
      <label>{labels[k]} · known at<input id={"review-known-"+k} type="time"
        value={draft.slots[k]?.known_at ?? ""} onChange={e=>patch(k,{known_at:e.target.value || null,
          basis:e.target.value ? "same_day_minute" : "unknown"})}/></label>
      <p><bdi>{line(k)}</bdi></p>
      {k==="rule" && policy && <>
        <label>Rule applies at<select id="review-applies" value={policy.applies}
          onChange={e=>patch(k,{applies:e.target.value as ReviewStamp["applies"]})}>
          <option value="unknown">Unknown</option><option value="decision">Decision</option>
          <option value="event">Approval event</option>
        </select></label>
        <label>Effective from (inclusive)<input type="time" id="review-effective-from" value={policy.effective_from ?? ""}
          onChange={e=>patch(k,{effective_from:e.target.value||null})}/></label>
        <label>Until (exclusive, blank for no end)<input type="time" id="review-effective-until" value={policy.effective_until ?? ""}
          onChange={e=>patch(k,{effective_until:e.target.value||null})}/></label>
      </>}
    </div>)}
    <button type="button" id="review-save-window" disabled={!draft.as_of ||
      !!(policy?.effective_from && policy.effective_until && policy.effective_from>=policy.effective_until)}
      onClick={()=>review.save({kind:"window",body:draft})}>Save and see what was known</button>
  </section>;
}

export function FrameSummary({frame,place}:{frame:Frame;place:"readout"|"selected"|"text"|"board"}){
  // This checked Frame stays local. Only closed status flags reach the selector.
  const cue=place==="readout"?studioCue({masked:false,blocked:false,recovery:false,
    evidence:frame.evidence==="disputed"?"conflict":frame.evidence==="missing"?"missing":undefined,
    displaced:false,reversal:false,enabled:new Set(["check-evidence"])}):null;
  return <span className="review-summary" data-review={place} data-next-action={cue?.action}>
    <strong>{frame.at.layerId==="as_known" ? "As known" : "Retrospective"} · {frame.summary}</strong>
    <span id={place==="readout"?"review-next":undefined}>{frame.nextCheck}</span>
  </span>;
}

function Findings({review,frame}:Props & {frame:Frame}){
  const live=review.live!;
  const {view,manifest:m}=frame.basis;
  const r=view.report;
  const line=selectedLine(live);
  const {prediction}=live.data;
  const revision=frame.basis.revision;
  return <div className="review-grid">
    <div>
      <section><h3>Chronology</h3>
        <p>Upload: {r.submittedAt ?? "unknown"} · External receipt: {r.receiptAt ?? "not established"} · Cutoff: {r.cutoff ?? "unknown"}</p>
        {r.assignmentGap!==null && <p>Request to assignment: {r.assignmentGap} min elapsed, not measured labor.</p>}
        <h3>Linked evidence in source order</h3>
        {[...view.visible].sort((a,b)=>live.packet.choices!.picks[a]!.start-live.packet.choices!.picks[b]!.start).map(k=><div className="review-stamp" key={k}>
          <strong>{labels[k]} · known at {live.data.window!.slots[k]!.known_at}</strong>
          <p><bdi>{line(k)}</bdi></p></div>)}
        {view.issues.map((s,i)=><p key={i}>{s}</p>)}
      </section>
      <section><h3>Authority</h3><p>Approval: {r.approval==="confirmed" ? "recorded at "+r.approvalAt : r.approval.replaceAll("_"," ")}. Release authority is not established.</p>
        {r.margin && <p>Margin {(r.margin.bps/100).toFixed(2)}% · {r.margin.needsLead ? "Lead review required" : "Not below the linked threshold"}.</p>}
      </section>
    </div>
    <div>
      <section><h3>Package completeness</h3>
        <p>{m.state==="matched"?"All listed items match.":m.state==="mismatch"?"Listed items differ.":"Contents not verified."}</p>
        {m.rows.map((row,i)=><div className="review-stamp" key={i}>
          <strong>{row.line_key} / {row.variant} · {row.status} {row.difference} {row.unit}</strong>
          {(["required","submitted"] as const).map(k=>{
            const item=row[k];
            return <p key={k}>{k==="required"?"Required":"Submitted"}: {item?.quantity ?? "unknown"}
              {item && <> · source characters {item.start+1}-{item.end}</>}</p>;
          })}
        </div>)}
        {m.unresolved>0 && <p>{m.unresolved} unresolved</p>}
        {m.issues.map((s,i)=><p key={i}>{s}</p>)}
      </section>
      {live.mode==="retrospective" && prediction && <section><h3>What changed</h3>
        <p>First: {choices[prediction.choice]}</p>
        {revision ? <><p>Contrary observation ({labels[revision.contrary]}): <bdi>{line(revision.contrary)}</bdi></p>
          <p>Revised: {choices[revision.choice]}. The times and authority did not change.</p></> :
          <p>{live.data.revision ? "The contrary observation is not verified in this view." : "No revision saved."}</p>}
      </section>}
      <LocalInspection frame={frame} packet={live.packet} onScopeInvalid={()=>review.switchTo(live.mode)} />
      <section><h3>Limits</h3>{frame.limitations.map(s=><p key={s}>{s}</p>)}</section>
    </div>
  </div>;
}

export function ReviewPanel({review,boardSafe}:Props & {boardSafe:boolean}){
  const {live,frame}=review;
  // Remove the entire form while checking access. Carry inputs only if the
  // same composite generation is confirmed; never persist the editor state.
  const previous=useRef<Drafts|null>(null);
  const [,render]=useState(0);
  const [reset,resetEditor]=useState(0);
  const drafts:Drafts=live && previous.current?.receipt===live.data.receipt ? previous.current :
    {receipt:live?.data.receipt ?? "",manifest:{current:null}};
  useLayoutEffect(()=>{
    if(review.status!=="busy") previous.current=live?.mode==="edit" ? drafts : null;
  },[live,review.status,drafts]);
  function scope(label:string) {
    const mark=()=>{
      if(!drafts.dirty){drafts.dirty=label;render(x=>x+1);}
    };
    return {className:"review-section",disabled:!!drafts.dirty && drafts.dirty!==label,
      onChangeCapture:mark,onClickCapture:(event:React.MouseEvent)=>{
        const button=(event.target as HTMLElement).closest("button");
        if(button && /^(Add |Remove item )/.test(button.textContent ?? "")) mark();
      }};
  }
  const repeated=live && new Set(Object.values(live.packet.choices!.picks).map(x=>x.start)).size!==Object.keys(live.packet.choices!.picks).length;
  return <main id="case-receipt" aria-label="Private case review" tabIndex={-1}>
    {!live ? <div className="case-pending" role="status">
      {review.status==="blocked"? <p id="review-blocked">Review unavailable. Recheck current links and permissions.</p> :
        "Checking this private review..."}
      <button type="button" onClick={review.close}>Return to saved links</button>
    </div> : <div id="case-review">
      <header>
        <div><small>Private review · this saved version</small>
          <h2>{live.mode==="edit" ? "Review inputs · full record" : live.mode==="as_known" ?
            "As known at "+live.data.window?.as_of : "Retrospective"}</h2>
        </div>
        <nav aria-label="Evidence views">
          {live.data.window && <>
            <button disabled={!!drafts.dirty} id="review-as-known" aria-pressed={live.mode==="as_known"} onClick={()=>review.switchTo("as_known")}>As known</button>
            <button disabled={!!drafts.dirty} id="review-retrospective" aria-pressed={live.mode==="retrospective"} onClick={()=>review.switchTo("retrospective")}>Retrospective</button>
          </>}
          <button disabled={!!drafts.dirty} id="review-edit" aria-pressed={live.mode==="edit"} onClick={()=>review.switchTo("edit")}>Review inputs</button>
          <button disabled={!!drafts.dirty} id="review-close" onClick={review.close}>Back to all links</button>
        </nav>
      </header>
      {!boardSafe && <p id="review-board-limit">Blueprint hidden: board edits may include unreviewed evidence. Exit review to inspect the full board.</p>}
      {live.warning && <p role="alert">Check linked lines, unique item rows, quantities and time fields before saving.</p>}
      {repeated ? <p role="alert">One source line has multiple roles. Return to links and choose a separate line for each role before reviewing.</p> : live.mode==="edit" ? <>
        {drafts.dirty ? <div role="status" id="review-unsaved">Unsaved {drafts.dirty}. Save this section before switching.
          <button type="button" onClick={()=>{previous.current=null;resetEditor(x=>x+1);}}>Discard section changes</button>
        </div> : <p>Full source visible. Save one section at a time. Blank times remain unknown.</p>}
        <div className="review-grid" key={reset}><div>
          <fieldset {...scope("hypothesis")}><Hypothesis review={review} drafts={drafts}/></fieldset>
          {live.data.window && <fieldset {...scope("package")}><ManifestEditor draftRef={drafts.manifest} packet={live.packet} manifest={live.data.manifest}
            onSave={body=>review.save({kind:"manifest",body})}/></fieldset>}
          {!drafts.dirty && (live.data.window || live.data.prediction || live.data.manifest) && <details><summary>Withdraw this review</summary>
            <p>Remove the current hypotheses, time window and package attestations from use. Saved links and local history stay intact.</p>
            <button id="review-withdraw" onClick={()=>review.save({kind:"withdraw_review",body:{}})}>Confirm withdrawal</button>
          </details>}
        </div><fieldset {...scope("time window")}><Availability review={review} drafts={drafts}/></fieldset></div>
      </> : frame ? <><FrameSummary frame={frame} place="readout"/><Findings frame={frame} review={review}/></> :
        <p role="status">No current decision. Recheck the linked evidence.</p>}
    </div>}
  </main>;
}
