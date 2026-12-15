import {studioCue} from "../domain/studioCue";
import {useStudioActivation} from "./studioActivation";
import { useEffect, useRef, useState } from "react";
import { request, type Branch } from "../api/client";
import { comparePlans, type PlanCompare, type PlanSide } from "../domain/planComparison";
import type { GraphPayload } from "../domain/snapshot";
import { comparisonReason } from "../domain/compare";
import "../styles/planDifference.css";

export type DifferenceSource = {
  project:string; branch:string; rev:number; version:3|4; parent:string|null; preview?:GraphPayload;
};

const stale: PlanCompare = {comparison:"stale", reason:"This saved route changed. Reload before comparing."};
const unavailable: PlanCompare = {comparison:"stale", reason:"Couldn’t verify both versions. Check the connection and try again."};

/** A view-only check. A loaded canvas is not proof that its parent still
 * exists at the revision that was forked. Fetch raw inputs only while open;
 * retain only the anonymous, scope-checked projection for rendering. */
async function check(source:DifferenceSource, signal:AbortSignal):Promise<PlanCompare> {
  const read = (id:string) => request<Branch>("/api/branches/"+encodeURIComponent(id), {signal});
  const current = await read(source.branch);
  if (signal.aborted || current.id!==source.branch || current.blueprint_id!==source.project ||
      current.rev!==source.rev || current.parent_id!==source.parent || current.graph.schema_version!==source.version)
    return stale;
  if (source.preview) return comparePlans({scope:"preview", current, preview:source.preview});
  if (!source.parent) return {comparison:"unpaired",reason:"This route has no parent. Change a budget to compare a preview."};
  const before = await read(source.parent);
  if (signal.aborted || before.id!==source.parent || before.blueprint_id!==source.project) return stale;
  if (before.rev === current.parent_rev && before.graph.schema_version !== source.version)
    return {comparison:"unpaired",reason:"The parent uses a different route. Change a budget here to compare the same cases."};
  return comparePlans({scope:"parent", current, before});
}

type Matched = Extract<PlanCompare,{comparison:"matched"}>;
const amount = (side: PlanSide) => {
  const ledger = side.result.ledger;
  return (ledger.completedKnown ? "" : "at least ") + ledger.completed;
};
const charged = (side:PlanSide) => side.result.ledger.pools.reduce((sum,pool)=>sum+pool.usedSeconds,0);
const clean = (text:string) => text.replace("_"," ");
const seconds = (n:number|null) => n === null ? "Unknown" : n+" s";

function budgets(data:Matched) {
  const old = new Map(data.before.result.ledger.pools.map(p=>[p.id,p.availableSeconds]));
  return data.current.result.ledger.pools.flatMap(p=>{
    const prior = old.get(p.id);
    return prior === undefined || prior === p.availableSeconds ? [] :
      [data.poolNames[p.id]+" capacity: "+seconds(prior)+" → "+seconds(p.availableSeconds)+" per week"];
  });
}

function Independent({side,label}:{side: PlanSide;label:string}) {
  const l=side.result.ledger;
  return <div data-standalone={label} className="diff-cases">
    <strong>{label}: {amount(side)} of {l.arrived} completed</strong>
    <span>{l.held} held · {l.deferred} deferred · {l.rejected} rejected · {l.capacityUnknown} capacity unknown</span>
    <span>{charged(side)} resource-seconds charged</span>
  </div>;
}

function Paired({data,onInspect}:{data:Matched;onInspect:(ordinal:number)=>void}) {
  const [start,setStart] = useState(0);
  const {before,current,changes,deltaCompleted} = data;
  const left = before.result.ledger, right = current.result.ledger;
  const size = 2;
  const inputs = budgets(data);
  const activate=useStudioActivation();
  const lost=changes.find(c=>c.before==="completed" && c.after!=="completed" && c.after!=="capacity_unknown");
  const gained=changes.some(c=>c.after==="completed" && c.before!=="completed" && c.before!=="capacity_unknown");
  const cue=studioCue({blocked:false,masked:false,recovery:false,
    displaced:!!lost && gained && deltaCompleted!==null,reversal:false,enabled:new Set(["compare"])});
  return <>
    {inputs.length>0 && <div id="plan-budget-changes">
      {inputs.slice(0,size).join(" · ")}{inputs.length>size?" · "+(inputs.length-size)+" more":""}
    </div>}
    <div className="diff-totals">
      <strong>{amount(before)} → {amount(current)} completed</strong>
      <span>{left.held} → {right.held} held</span>
      <span>{left.deferred} → {right.deferred} deferred</span>
      <span>{left.rejected} → {right.rejected} rejected</span>
      {(left.capacityUnknown > 0 || right.capacityUnknown > 0) &&
        <span>{left.capacityUnknown} → {right.capacityUnknown} capacity unknown</span>}
      <span>{charged(before)} → {charged(current)} resource-seconds charged</span>
    </div>
    <div className="diff-cases" aria-live="polite" data-next-action={cue?.action}>
      {cue && <p>Different cases finish. Inspect the cases that changed before choosing a variant.</p>}
      <span>{deltaCompleted === null ? "Change uncertain. " : ""}
        {changes.length === 0 ? "No case changed status." : changes.length === 1 ? "1 case changed" : changes.length+" cases changed"}</span>
      {changes.slice(start,start+size).map(change=>
        <button key={change.ordinal} id={"plan-diff-inspect-"+change.ordinal} data-changed-case={change.ordinal}
          type="button" onClick={activate(()=>onInspect(change.ordinal))}
          aria-label={"Inspect case "+change.ordinal+", "+clean(change.before)+" to "+clean(change.after)}>
          #{change.ordinal} · {clean(change.before)} → {clean(change.after)}
        </button>)}
      {changes.length > size && <>
        <button type="button" disabled={!start} onClick={()=>setStart(start-size)}>Previous</button>
        <span>{start+1}–{Math.min(start+size, changes.length)} of {changes.length}</span>
        <button type="button" disabled={start+size>=changes.length} onClick={()=>setStart(start+size)}>Next</button>
      </>}
    </div>
    <details>
      <summary>Matched cases &amp; work by pool</summary>
      <p>Same {left.arrived} {current.spec.basis==="observed"?"ordered cases":"modeled positions"}, rules and retry policy.
        Work counts modeled charges, not elapsed time or cash savings. A matched model is not approval to release.</p>
      {inputs.slice(size).map(change=><p key={change}>{change}</p>)}
      <table aria-label="Charged resource-seconds by pool"><thead><tr><th>Resource</th><th>Before</th><th>After</th></tr></thead>
        <tbody>{right.pools.map(pool=>{
          const previous = left.pools.find(p=>p.id===pool.id);
          return <tr key={pool.id}><th scope="row">{data.poolNames[pool.id]}</th>
            <td>{previous ? previous.usedSeconds+" s":"Unknown"}</td><td>{pool.usedSeconds} s</td></tr>;
        })}</tbody>
      </table>
    </details>
  </>;
}

type Props = {
  source:DifferenceSource; onClose:()=>void;
  onInspect:(ordinal:number)=>void; onFirstChange:(ordinal:number)=>void;
};

export function PlanDifference({source,onClose,onInspect,onFirstChange}:Props) {
  const [checked,setChecked] = useState<{source:DifferenceSource;data:PlanCompare}|null>(null);
  // A new request must never borrow the last matched report, even for one render.
  const data = checked?.source===source ? checked.data : null;
  const title = useRef<HTMLHeadingElement>(null);
  useEffect(()=>{
    title.current?.focus({preventScroll:true});
    const controller = new AbortController();
    const setData = (data:PlanCompare)=>setChecked({source,data});
    const timer = window.setTimeout(()=>{controller.abort();setData(unavailable);},15000);
    void check(source,controller.signal).then(report=>{
      if (controller.signal.aborted) return;
      setData(report);
      if (report.comparison==="matched" && report.changes.length) onFirstChange(report.changes[0].ordinal);
    }).catch(()=>{
      if (!controller.signal.aborted) setData(unavailable);
    }).finally(()=>window.clearTimeout(timer));
    return ()=>{controller.abort();window.clearTimeout(timer);};
  },[source,onFirstChange]);
  const level=data?.boundary?.level ?? (!data?"loading":data.comparison==="matched"?"matched":
    data.comparison==="stale"?"unavailable":"standalone");
  return <section id="plan-difference" data-level={level} data-comparison={data?.comparison ?? "loading"}
    aria-labelledby="plan-heading" onKeyDown={e=>{if(e.key==="Escape"){e.preventDefault();onClose();}}}>
    <div className="diff-head">
      <h1 tabIndex={-1} id="plan-heading" ref={title}>{level==="matched" ? (source.preview?"Saved → Preview":"Parent → Variant") :
          source.preview?"Saved vs preview":"Parent vs variant"}</h1>
      <span>{data?.comparison==="matched"?"Matched · modeled":data?.comparison==="stale"?"Not current":data?level==="unavailable"?"Unavailable":"Standalone models":"Checking…"}</span>
      <button type="button" id="plan-diff-close" onClick={onClose}>Close comparison</button>
    </div>
    {data?.comparison==="matched" ? <Paired data={data} onInspect={onInspect}/> : <>
      <p role="status">{data?.boundary?.reasons.length && level!=="unavailable"
        ? data.boundary.reasons.map(comparisonReason).join(" ")+" Read each model separately. No paired change or release approval."
        : data?.reason ?? "Checking case order, scope and revision…"}</p>
      {level==="standalone" && data?.standalone && <>
        <Independent side={data.standalone.before} label={source.preview?"Saved":"Parent"}/>
        <Independent side={data.standalone.current} label={source.preview?"Preview":"Variant"}/>
      </>}
    </>}
  </section>;
}
