import type {GraphPayload} from "../domain/snapshot";
import type {StudyCell,StudyPool,StudyRequest,StudyResult} from "../domain/optionStudy";
import {studyRecipeDigest} from "../domain/studyRecipeDigest";
import {sourceFree} from "./studyInput";

let active:(()=>void)|undefined;
export const STUDY_TIMEOUT_MS=20000;
const codes=(v:string[])=>Array.isArray(v) && v.every(k=>typeof k==="string");
const nat=(n:unknown,max=Number.MAX_SAFE_INTEGER):n is number=>
  typeof n==="number" && Number.isSafeInteger(n) && n>=0 && n<=max;
const amount=(x:unknown,signed=false)=>typeof x==="string" &&
  (signed?/^(?:0|-?[1-9]\d{0,63})$/:/^(?:0|[1-9]\d{0,63})$/).test(x);
function poolOk(p:StudyPool,serial:boolean) {
  if(!p || !p.poolId || typeof p.poolId!=="string" || !(serial && p.demandTicks===null || amount(p.demandTicks)) ||
    !(p.availableSeconds===null || nat(p.availableSeconds))) return false;
  if(p.usedTicks===null) return serial && p.remainingTicks===null;
  if(!amount(p.usedTicks) || p.demandTicks!==null && BigInt(p.usedTicks)>BigInt(p.demandTicks)) return false;
  return p.availableSeconds===null?p.remainingTicks===null:
    amount(p.remainingTicks) && BigInt(p.usedTicks)+BigInt(p.remainingTicks!)===BigInt(p.availableSeconds)*10000n;
}
function conserved(c:StudyCell,control:StudyCell,n:number):boolean {
  if(c.basis!==control.basis || c.engineVersion!==control.engineVersion) return false;
  if(c.basis==="serial" || c.served===null || control.served===null)
    return c.gained===null && c.lost===null;
  return c.gained!==null && c.lost!==null && c.gained-c.lost===c.served-control.served &&
    c.gained<=Math.min(c.served,n-control.served) && c.lost<=Math.min(control.served,n-c.served) &&
    (c.optionId!=="control" || c.gained===0 && c.lost===0);
}
function validCell(q:StudyRequest,c:StudyCell):boolean {
  const n=q.volume,serial=c.basis==="serial";
  const ordinal=(i:unknown)=>nat(i,n) && i>0;
  const first=(count:number|null,i:number|null)=>count===null?i===null||ordinal(i):
    nat(count,n) && (count===0?i===null:ordinal(i));
  if(!(serial || c.basis==="scenario") || !c.engineVersion || typeof c.engineVersion!=="string" ||
     !nat(c.lower,n) || !nat(c.upper,n) || c.upper<c.lower || !nat(c.retries) ||
     !Array.isArray(c.pools) || !c.pools.length || !c.pools.every(p=>poolOk(p,serial)) ||
     !codes(c.issues) || !(c.labourCents===null || amount(c.labourCents)) ||
     !(c.contributionCents===null || amount(c.contributionCents,true))) return false;
  const ids=new Set(c.pools.map(p=>p.poolId));
  if(ids.size!==c.pools.length || !q.objective.burdenPools.every(id=>ids.has(id))) return false;
  if(c.served!==null && (c.served!==c.lower || c.upper!==c.lower)) return false;
  if(serial){
    if([c.held,c.rejected,c.deferred,c.capacityUnknown,c.gained,c.lost].some(x=>x!==null) ||
       (c.served===null && (c.lower!==0 || c.upper!==n))) return false;
  } else {
    if(!nat(c.held,n) || !nat(c.rejected,n) || !nat(c.deferred,n) || !nat(c.capacityUnknown,n) ||
       c.upper!==c.lower+c.capacityUnknown || c.upper+c.held+c.rejected+c.deferred!==n ||
       (c.served===null)!==(c.capacityUnknown>0)) return false;
  }
  const d=c.priorityDelta;
  const stress=q.stresses.find(s=>s.id===c.scenarioId);
  if((c.gained===null)!==(c.lost===null) || !first(c.gained,c.firstGain) || !first(c.lost,c.firstLoss) ||
    d!==undefined && (!d || stress?.kind!=="priority" || !nat(d.gained,n) || !nat(d.lost,n) ||
      !first(d.gained,d.firstGain) || !first(d.lost,d.firstLoss))) return false;
  const cap=c.capacity,tax=c.tax;
  if(stress?.kind==="capacity"){
    if(!cap || cap.recipe!==q.rounding || cap.cutBps!==stress.cutBps || !nat(cap.available,1e9) ||
       cap.realized!==Math.floor(cap.available*(10000-cap.cutBps)/10000) || cap.changed!==(cap.realized!==cap.available) ||
       c.pools.find(p=>p.poolId===stress.poolId)?.availableSeconds!==cap.realized) return false;
  } else if(cap!==null) return false;
  const a=q.alternatives.find(x=>x.id===c.optionId);
  if(a?.kind==="ghost" && a.input.kind==="assist"){
    if(!tax || !nat(tax.reviewSeconds) || !["positive","negative","even","unknown"].includes(tax.status) ||
      !(tax.errorCents===null || amount(tax.errorCents)) || !(tax.reviewCents===null || amount(tax.reviewCents)) ||
      !(tax.netCents===null || amount(tax.netCents,true)) || (tax.status==="unknown")!==(tax.netCents===null)) return false;
  } else if(tax!==null) return false;
  if(c.firstStopOrdinal!==null && !ordinal(c.firstStopOrdinal)) return false;
  if((c.firstStop?.ordinal??null)!==(q.detail?c.firstStopOrdinal:null)) return false;
  return [c.firstChanged,c.firstStop].every(w=>w===null ||
    q.detail && w && typeof w.disposition==="string" && ordinal(w.ordinal) && nat(w.priorSeconds) &&
    (w.attempt===null || w.attempt===1 || w.attempt===2) && Array.isArray(w.claims) &&
    w.claims.every(v=>v && ids.has(v.poolId) && nat(v.requiredSeconds) && nat(v.chargedSeconds,v.requiredSeconds) &&
      (v.chargedSeconds===0 || (v.chargedSeconds===v.requiredSeconds &&
        w.disposition!=="deferred" && w.disposition!=="capacity_unknown")) &&
      (v.remainingSeconds===null || nat(v.remainingSeconds))));
}
/** Validate the bounded projection, not another engine simulation. A single
 * inconsistent cell invalidates the entire study, including its frontier. */
export function matchesStudy(q:StudyRequest,r:StudyResult):boolean {
  const options=["control",...q.alternatives.map(a=>a.id)];
  const scenarios=["original",...q.stresses.map(s=>s.id)];
  const size=options.length*scenarios.length;
  if(!r || JSON.stringify(r.binding)!==JSON.stringify(q.binding) || r.recipeDigest!==studyRecipeDigest(q) ||
     r.scheduledCells!==size || size>20 || !nat(r.evaluations) || !nat(r.missingCells,size) ||
     !Array.isArray(r.cells) || r.cells.length+r.missingCells!==size ||
     !r.cells.every((c,i)=>c && c.optionId===options[i%options.length] &&
       c.scenarioId===scenarios[Math.floor(i/options.length)] && validCell(q,c) &&
       conserved(c,r.cells[i-i%options.length],q.volume))) return false;
  if(r.complete===false) return r.status==="incomplete" && typeof r.reason==="string";
  if(r.complete!==true || r.missingCells || r.reason!==null || !codes(r.frontier) ||
     !Array.isArray(r.summaries) || r.summaries.length!==options.length ||
     !r.summaries.every((s,i)=>s && s.optionId===options[i] && codes(s.issues) && typeof s.ask==="string" &&
       nat(s.survived,q.stresses.length) && (s.firstFailure===null || scenarios.includes(s.firstFailure)) &&
       (s.affectedOrdinal===null || nat(s.affectedOrdinal,q.volume) && s.affectedOrdinal>0) &&
       ["frontier","dominated","unresolved"].includes(s.status))) return false;
  const expected=r.summaries.filter(s=>s.status==="frontier").map(s=>s.optionId);
  const unresolved=r.summaries.some(s=>s.status==="unresolved");
  return (unresolved || expected.length>0) && JSON.stringify(expected)===JSON.stringify(r.frontier) &&
     r.status===(unresolved?"unresolved":expected.length>1?"trade_off":"frontier");
}

/** One active job. A newer explicit request terminates the old worker before
 * starting, so there's no unbounded queue and no main-thread fallback. */
export function runStudy(graph:GraphPayload,request:StudyRequest,signal:AbortSignal,current:()=>boolean):Promise<StudyResult> {
  return new Promise((resolve,reject)=>{
    if(signal.aborted || !current() || !sourceFree(graph) || typeof Worker==="undefined")
      return reject(Error("No current study."));
    active?.();
    const worker=new Worker(new URL("./optionStudy.worker.ts",import.meta.url),{type:"module",name:"axiom-option-study"});
    let finished=false;
    const cancel=()=>settle(null);
    const timer=setTimeout(cancel,STUDY_TIMEOUT_MS);
    active=cancel;
    function settle(value:StudyResult|null) {
      if(finished) return;
      finished=true;
      if(active===cancel) active=undefined;
      clearTimeout(timer);signal.removeEventListener("abort",cancel);
      worker.terminate();
      if(value && !signal.aborted && current()) resolve(value);
      else reject(Error("Study unavailable."));
    }
    signal.addEventListener("abort",cancel,{once:true});
    worker.onerror=cancel;
    worker.onmessageerror=cancel;
    worker.onmessage=({data})=>{
      if(finished) return;
      try {
        if(!current() || !matchesStudy(request,data)) return cancel();
        settle(data);
      } catch {cancel();}
    };
    try {
      if(signal.aborted || !current()) return cancel();
      worker.postMessage({graph,request});
    } catch {cancel();}
  });
}
