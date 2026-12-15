import {useLayoutEffect,useRef} from "react";
import type {StudyCell,StudyPool,StudyRequest,StudyResult,StudyWitness} from "../domain/optionStudy";

const words:Record<string,string>={
  original:"Same workload",mix:"Changed mix",priority:"Reordered",full:"Full review",cut:"Capacity cut",setback:"Setback",
  standardize:"Standardize",prefill:"Prefill",assist:"Assist",control:"Unchanged",first:"Option A",second:"Option B",third:"Option C",
};
const number=(n:number)=>n.toLocaleString("en-US");
function seconds(ticks:string|null) {
  if(ticks===null) return "unknown";
  const digits=ticks.replace(/^-/,"").padStart(5,"0");
  const decimal=digits.slice(-4).replace(/0+$/,"");
  return (ticks.startsWith("-")?"−":"")+BigInt(digits.slice(0,-4)).toLocaleString("en-US")+(decimal?"."+decimal:"")+" s";
}
const cents=(n:string|number|null)=>n===null?"unpriced":n+"¢";
const served=(c:StudyCell,n:number)=>c.served===null?c.lower+"–"+c.upper+" of "+n:c.served+"/"+n;
function witness(title:string,w:StudyWitness|null,names:Map<string,string>) {
  if(!w) return null;
  return <p><b>{title} #{w.ordinal}</b> · {w.disposition.replaceAll("_"," ")}
    {w.attempt && " · attempt "+w.attempt} · {number(w.priorSeconds)} s retained
    {w.claims.map((c,i)=><span className="study-line" key={i}>
      {names.get(c.poolId)??"Pool"}: needs {c.requiredSeconds} s, {c.remainingSeconds??"unknown"} left, {c.chargedSeconds} s charged.
    </span>)}</p>;
}
function work(p:StudyPool,c:StudyCell) {
  if(c.capacityUnknown || c.served===null)
    return <>{seconds(p.demandTicks)} demanded / {seconds(p.usedTicks)} confirmed charges / remaining unknown</>;
  return <>{seconds(p.demandTicks)} demanded · {seconds(p.usedTicks)} used · {seconds(p.remainingTicks)} left
    {p.availableSeconds!==null?" of "+number(p.availableSeconds)+" s":" · capacity unknown"}</>;
}
function detail(c:StudyCell,q:StudyRequest,names:Map<string,string>,title:string){
  const t=c.tax;
  const a=q.alternatives.find(x=>x.id===c.optionId);
  const assist=a?.kind==="ghost" && a.input.kind==="assist"?a.input:null;
  const key=c.scenarioId+":"+c.optionId;
  return <div data-cell={key} key={key} className="study-cell">
    <b>{title} · {served(c,q.volume)}</b>
    {c.basis!=="serial" && <p>{c.held??"?"} held · {c.rejected??"?"} rejected · {c.deferred??"?"} deferred · {c.capacityUnknown??"?"} uncertain · {c.retries} retries</p>}
    {c.capacity && <p>{c.capacity.available} s × {100-c.capacity.cutBps/100}% → {c.capacity.realized} s, rounded down.</p>}
    {c.pools.map(p=><p key={p.poolId}>{names.get(p.poolId)??"Pool"}: {work(p,c)}</p>)}
    {c.optionId!=="control" && c.gained!==null && <p>{c.gained} gained{c.firstGain && " (first #"+c.firstGain+")"} · {c.lost} lost{c.firstLoss && " (first #"+c.firstLoss+")"}</p>}
    {c.priorityDelta && <p>Reordering alone: {c.priorityDelta.gained} gained{c.priorityDelta.firstGain && " (new #"+c.priorityDelta.firstGain+")"}, {c.priorityDelta.lost} lost{c.priorityDelta.firstLoss && " (original #"+c.priorityDelta.firstLoss+")"}.</p>}
    {witness("First stop",c.firstStop,names)}
    {witness("First changed",c.firstChanged,names)}
    <p>{c.basis==="serial"?"Labor not itemized":"Modeled labor "+cents(c.labourCents)} · contribution {cents(c.contributionCents)}</p>
    {t && <p>Per draft: {t.reviewSeconds} s check, {cents(t.reviewCents)} · expected escape loss {cents(t.errorCents)} · net {
      t.netCents==="0" && ["positive","negative"].includes(t.status) ?
        (t.status==="negative"?"loss":"gain")+" below 1¢":cents(t.netCents)}</p>}
    {assist && <p>{c.scenarioId==="full"?0:(assist.auto_pass_bps??0)/100}% skip a draft check.
      Error risk on skips {assist.escape_bps===null?"unknown":assist.escape_bps/100+"%"} /
      loss per escape {cents(assist.escaped_error_cents)} / fee {cents(assist.automation_fee_cents)}.</p>}
    {!t && <p>Escape risk unpriced.</p>}
    {!!c.issues.length && <small>{c.issues.map(x=>x.replaceAll("_"," ")).join(" · ")}</small>}
  </div>;
}
export function StudyReport({result:r,request:q,chosen,names,expand}:{
  result:StudyResult;request:StudyRequest;chosen:string;names:Map<string,string>;expand:()=>void;
}) {
  function label(id:string,scenario="original") {
    const a=q.alternatives.find(x=>x.id===id);
    if(!a) return words.control;
    if(a.kind==="scalar") return words[id]+" · "+a.value+" s";
    const v=a.input;
    const cell=r.cells.find(c=>c.optionId===id && c.scenarioId===scenario);
    const check=v.kind==="assist"?cell?.tax?.reviewSeconds:v.review_seconds;
    return words[id]+" · "+v.active_seconds+" s"+(check!=null?" + "+check+" s check":"")+
      (v.kind==="assist"?" ("+v.review_seconds+" s full check)":"");
  }
  function stress(id:string) {
    const s=q.stresses.find(x=>x.id===id);
    if(!s) return words.original;
    if(s.kind==="mix") return s.exceptions+" exceptions";
    if(s.kind==="capacity") return names.get(s.poolId)+" −"+(s.cutBps/100)+"%";
    if(s.kind==="retry") return "Failed repeat #"+s.ordinal;
    if(s.kind==="unknown" || s.kind==="refused") return "Approval "+s.kind;
    return words[s.id];
  }
  const main=r.cells.find(c=>c.optionId===chosen && c.scenarioId==="original")!;
  const summary=r.summaries.find(s=>s.optionId===chosen)!;
  const pool=main.pools.find(p=>p.poolId===q.objective.burdenPools[0]);
  const loss=r.cells.find(c=>c.lost);
  const reordered=r.cells.find(c=>c.optionId===chosen && c.priorityDelta?.lost)?.priorityDelta;
  const heading=useRef<HTMLElement>(null), more=useRef<HTMLButtonElement>(null);
  useLayoutEffect(()=>{
    const active=document.activeElement;
    if(document.hidden || active!==document.body && active?.id!=="study-run") return;
    const target=q.detail?more.current:heading.current;
    target?.focus({preventScroll:true});
    target?.scrollIntoView({block:"start",inline:"nearest"});
  },[q]);
  return <div id="study-result" data-verdict={r.status}>
    <strong ref={heading} tabIndex={-1}>{label(chosen)} · {served(main,q.volume)} served</strong>
    <p>{r.status==="unresolved"?"No winner. Required checks are unresolved.":r.status==="trade_off"?
      "Trade-off: several options remain.":"Best on the tested measures: "+label(r.frontier[0])+"."}</p>
    {pool && <p>{names.get(pool.poolId)}: {work(pool,main)}</p>}
    {loss && <p className="study-warning">Displacement: {label(loss.optionId,loss.scenarioId)} loses case #{loss.firstLoss} under {stress(loss.scenarioId)}.</p>}
    {reordered && <p className="study-warning">Reordering alone displaces original case #{reordered.firstLoss}.</p>}
    {!!q.stresses.length && <p>Met service target without a known loss in {summary.survived} of {q.stresses.length} stress scenarios.</p>}
    <p id="study-next">{summary.firstFailure?"First break: "+stress(summary.firstFailure)+(summary.affectedOrdinal?" · #"+summary.affectedOrdinal:""):
      "No break reported in the tested set."} {summary.ask}</p>
    <div className="study-comparison">{r.summaries.map(s=>{
      const cell=r.cells.find(c=>c.optionId===s.optionId && c.scenarioId==="original")!;
      return <div key={s.optionId}><span>{label(s.optionId)}</span><b>{served(cell,q.volume)}</b>
        <small>{s.status==="dominated"?"Outperformed":s.status==="frontier"?"Not outperformed":"Unresolved"}
          {s.issues.length?" · "+s.issues.map(x=>x.replaceAll("_"," ")).join(", "):""}</small></div>;
    })}</div>
    <small>{r.scheduledCells} cells · {r.evaluations} engine evaluations incl. validation.
      Modeled inputs only. Compare each option to its own scenario control.
      Not a probability, optimum, approval or actual payment.</small>
    <button ref={more} id="study-details" type="button" aria-expanded={q.detail} onClick={expand}>{q.detail?"Hide details":"Show each test"}</button>
    {q.detail && ["original",...q.stresses.map(s=>s.id)].map(id=><section className="study-scenario" key={id}>
      <h4>{stress(id)}</h4>
      {r.cells.filter(c=>c.scenarioId===id).map(c=>detail(c,q,names,label(c.optionId,c.scenarioId)))}
    </section>)}
  </div>;
}
