import { simulatePlan, simulateVectorPlan, type VectorClaim } from "../engine/routedPlan.mjs";
import type { RoutedDisposition, RoutedPoolResult } from "../engine/routed.mjs";
import { capacityAtStop } from "./tracePath";
import { classifyPair } from "./comparisonBoundary";
import { projectProbe, type ProbeBoard } from "./probe";
import { previewGhost } from "./synthesis";
import { projectPlan, projectVectorPlan } from "./planProjection";
import { toPlanProbeAxis, type PlanAxis } from "./planLimits";
import { fromBoardPayload, toGraphPayload, type GraphPayload } from "./snapshot";
import { editInline } from "./inlineControl";
import { studyCapacity } from "./studyCapacity";
import type { CardData } from "./types";
import type { StudyAlternative, StudyCell, StudyPool, StudyRequest, StudyStress, StudyWitness } from "./optionStudy";

export class Refusal extends Error {}
export function requireStudy(valid:unknown, code:string):asserts valid {
  if (!valid) throw new Refusal(code);
}

type Row = {
  disposition:RoutedDisposition;key:string;witness:()=>StudyWitness;
  charges:Record<string,number>;retryPassedAt?:string;
};
type Metrics = Pick<StudyCell,"basis"|"engineVersion"|"served"|"lower"|"upper"|"held"|"rejected"|
  "deferred"|"capacityUnknown"|"retries"|"pools"|"contributionCents"|"labourCents">;
/** Local-only rows. IDs and raw claims are not returned by studyOptions. */
export type Execution = {
  graph:GraphPayload;metrics:Metrics;rows:Row[];board?:ProbeBoard;
  delivery:"pass"|"fail"|"unknown"|undefined;
  tax:StudyCell["tax"];capacity:StudyCell["capacity"];
};
type Counter = {evaluations:number};
const ticks=(s:number)=>String(BigInt(s)*10000n);
function pool(poolId:string, availableSeconds:number|null, demandTicks:string|null, usedTicks:string|null):StudyPool {
  return {poolId,availableSeconds,demandTicks,usedTicks,
    remainingTicks:availableSeconds===null||usedTicks===null?null:String(BigInt(ticks(availableSeconds))-BigInt(usedTicks))};
}
function pools(values:RoutedPoolResult[]) {
  return values.map(p=>pool(p.id,p.availableSeconds,ticks(p.demandSeconds),ticks(p.usedSeconds)));
}

function patch(graph:GraphPayload,id:string,fields:Partial<CardData>):GraphPayload {
  const target=graph.nodes.find(n=>n.id===id);
  requireStudy(target,"missing_binding");
  const fieldMeta={...target.data.fieldMeta},provenance={...target.data.provenance};
  for(const key of Object.keys(fields)){
    requireStudy(provenance[key]!=="disputed","disputed");
    delete fieldMeta[key];
    provenance[key]="assumed";
  }
  return {...graph,nodes:graph.nodes.map(n=>n!==target?n:{...n,data:{...n.data,...fields,fieldMeta,provenance}})};
}

function changeScalar(g:GraphPayload, axis:PlanAxis, value:number) {
  const binding=toPlanProbeAxis(g,axis);
  requireStudy(binding,"missing_binding");
  const {node_id:id,kind,secondary_index:index}=binding;
  const d=g.nodes.find(n=>n.id===id)!.data;
  const previous=kind==="capacity"?d.availableSeconds:kind==="primary"?d.activeSeconds:
    d.extraResources?.[index!]?.activeSeconds;
  requireStudy(previous!=null && Number.isSafeInteger(value) && value>=0 && value!==previous,"invalid_scalar");
  if(kind==="capacity") return patch(g,id,{availableSeconds:value});
  if(kind==="primary") return patch(g,id,{activeSeconds:value});
  requireStudy(index!=null && d.extraResources?.[index]?.resourceId===axis.poolId,"missing_binding");
  return patch(g,id,{extraResources:d.extraResources.map((e,i)=>i!==index?e:{...e,activeSeconds:value})});
}

function advanced(graph:GraphPayload,count:Counter,fault?:StudyStress):Execution {
  const {nodes,edges,requestedUnits}=fromBoardPayload(graph);
  const projection=graph.schema_version===4?projectVectorPlan(nodes,edges,requestedUnits):projectPlan(nodes,edges,requestedUnits);
  const spec=projection.spec;
  requireStudy(spec,projection.issues[0]?.code??"invalid_plan");
  let gate:string|undefined;
  if(fault?.kind==="refused"||fault?.kind==="unknown"){
    gate=spec.decisions.find(d=>d.id===fault.nodeId)?.hold?.gateId;
    requireStudy(gate && spec.gates.some(g=>g.id===gate && g.state==="pass"),"invalid_gate");
    const state=fault.kind==="refused"?"fail" as const:"unknown" as const;
    // A fresh compiled spec only; never change any carrier in the graph.
    spec.gates=spec.gates.map(g=>g.id===gate?{...g,state}:g);
  }
  count.evaluations++;
  const result=spec.engineVersion==="routed-week/3"?simulateVectorPlan(spec):simulatePlan(spec);
  if(gate) requireStudy(result.trace.some(r=>r.gateId===gate),"unreached_fault");
  if(fault?.kind==="retry") requireStudy(result.engineVersion==="routed-week/3" &&
    result.trace[fault.ordinal-1]?.retryStop==="exhausted","unreached_fault");
  const rows:Row[]=result.trace.map((r,i)=>{
    const charges:Record<string,number>=Object.create(null);
    for(const a of r.attempts) charges[a.poolId]=(charges[a.poolId]??0)+a.chargedSeconds;
    const visits="visits" in r?r.visits:null;
    const retryPassedAt=visits?.find(v=>v.attempt===2 && v.outcome==="pass")?.nodeId;
    const witness=()=>{
      const last=visits?.at(-1);
      const failed=r.disposition==="deferred"||r.disposition==="capacity_unknown"||
        ("retryStop" in r && !!r.retryStop);
      const claims:VectorClaim[]=!failed?[]:last?.claims??r.attempts.slice(-1);
      return {ordinal:i+1,disposition:r.disposition,priorSeconds:sum(charges),
        attempt:last?.attempt??(claims.length?1:null),claims:claims.map(publicClaim)};
    };
    return {key:JSON.stringify([r.id,r.first,r.second]),disposition:r.disposition,witness,charges,retryPassedAt};
  });
  const l=result.ledger;
  const delivery=spec.gates.find(g=>g.id==="delivery_window")?.state;
  return {graph,rows,delivery,tax:null,capacity:null,metrics:{basis:spec.basis,engineVersion:result.engineVersion,
    served:l.completedKnown?l.completed:null,lower:l.completedBounds.min,upper:l.completedBounds.max,
    held:l.held,rejected:l.rejected,deferred:l.deferred,capacityUnknown:l.capacityUnknown,
    retries:"retryAttempts" in l?l.retryAttempts:0,pools:pools(l.pools),
    contributionCents:l.contributionCents,labourCents:l.labourCents}};
}
function publicClaim({poolId,requiredSeconds,remainingSeconds,chargedSeconds,status}:VectorClaim) {
  return {poolId,requiredSeconds,remainingSeconds,chargedSeconds,status};
}
const sum=(charges:Record<string,number>)=>Object.values(charges).reduce((a,b)=>a+b,0);

function simple(graph:GraphPayload,board:ProbeBoard):Execution {
  const {routed,routedRun,projection}=board.derived;
  if(!routed){
    const result=projection.result;
    requireStudy(result,projection.diagnostics.find(d=>d.severity==="error")?.code??"invalid_serial");
    const {requested:q,feasible:f}=result;
    const delivery=projection.scenario?.gates.find(g=>g.id==="delivery_window")?.state;
    return {graph,board,delivery,rows:[],tax:null,capacity:null,metrics:{basis:"serial",engineVersion:result.engineVersion,
      served:f?.units??null,lower:f?.units??0,upper:f?.units??q.units,held:null,rejected:null,
      deferred:null,capacityUnknown:null,retries:0,contributionCents:f?.profitCents??null,labourCents:null,
      pools:q.pools.map(p=>pool(p.id,p.availableSeconds,p.usedTicks,f?.pools.find(v=>v.id===p.id)?.usedTicks??null))}};
  }
  const result=routedRun?.result,spec=routed.spec;
  requireStudy(result&&spec,routed.diagnostics.find(d=>d.severity==="error")?.code??"invalid_split");
  const l=result.ledger;
  const ordinal=new Map<string,number>();
  const rows:Row[]=result.trace.map((r,i)=>{
    const n=(ordinal.get(r.classification)??0)+1;
    ordinal.set(r.classification,n);
    const key=r.basis==="observed"?JSON.stringify([r.id,r.classification]):r.classification+":"+n;
    const witness=()=>{
      const stop=r.deferredAt??r.capacityUnknownAt;
      const step=stop==="intake"?spec.intake:
        r.route!=="hold"?spec.arms[r.route].find(s=>s.id===stop):null;
      const claims:StudyWitness["claims"]=step?[{poolId:step.poolId,requiredSeconds:step.seconds,
        remainingSeconds:capacityAtStop(result,i,step.poolId,step.seconds)?.remaining??null,
        chargedSeconds:0,status:r.disposition}]:[];
      return {ordinal:i+1,disposition:r.disposition,priorSeconds:sum(r.charged),
        attempt:step?1:null,claims};
    };
    return {key,disposition:r.disposition,witness,charges:r.charged};
  });
  const delivery=spec.gates?.find(g=>g.id==="delivery_window")?.state;
  return {graph,board,rows,delivery,tax:null,capacity:null,metrics:{basis:l.basis??"scenario",engineVersion:result.engineVersion,
    served:l.completedKnown?l.completed:null,lower:l.completedBounds.min,upper:l.completedBounds.max,
    held:l.held,rejected:l.rejected,deferred:l.deferred,capacityUnknown:l.capacityUnknown,retries:0,
    pools:pools(l.pools),contributionCents:l.contributionCents,labourCents:l.labourKnown?l.labourCents:null}};
}

export function projectStudyCell(graph:GraphPayload,count:Counter):Execution {
  if(graph.schema_version===3||graph.schema_version===4) return advanced(graph,count);
  const {nodes,edges,requestedUnits}=fromBoardPayload(graph);
  const board=projectProbe(nodes,edges,requestedUnits);
  if(board.derived.routedRun || board.derived.projection.result) count.evaluations++;
  return simple(graph,board);
}

export function alternative(base:Execution,recipe:StudyAlternative,count:Counter):Execution {
  if(recipe.kind==="scalar"){
    requireStudy(!base.board,"wrong_engine");
    return advanced(changeScalar(base.graph,recipe.axis,recipe.value),count);
  }
  requireStudy(base.board,"wrong_engine");
  const preview=previewGhost(base.board,recipe.input);
  requireStudy(preview,"invalid_ghost");
  count.evaluations++;
  const {nodes,edges}=preview.preview;
  return {...simple(toGraphPayload(nodes,edges,base.graph.schema_version),preview.preview),tax:preview.tax};
}

export function stress(base:Execution,source:Execution,recipe:StudyAlternative|null,
                       s:StudyStress,count:Counter):Execution {
  const g=source.graph;
  let graph=g,capacity=null;
  if(s.kind==="capacity"){
    const node=g.nodes.find(n=>n.data.family==="constraint" && (n.data.resourceId??n.id)===s.poolId);
    requireStudy(node && node.data.availableSeconds!=null,"missing_capacity");
    capacity=studyCapacity(node.data.availableSeconds,s.cutBps);
    graph=patch(g,node.id,{availableSeconds:capacity.realized});
  } else if(s.kind==="mix"||s.kind==="priority"){
    const spec=source.board?.derived.routed?.spec;
    requireStudy(spec && !Array.isArray(spec.cases),"observed_or_invalid_mix");
    const split=g.nodes.find(n=>n.data.family==="decision")!;
    if(s.kind==="mix"){
      requireStudy(s.exceptions!==spec.cases.exception,"unchanged_mix");
      const {nodes,edges}=fromBoardPayload(g);
      graph=toGraphPayload(editInline(nodes,edges,split.id,s.exceptions),edges,g.schema_version);
    }else{
      requireStudy(spec.cases.standard && spec.cases.exception,"unchanged_priority");
      graph=patch(g,split.id,{order:spec.order==="exception_first"?"standard_first":"exception_first"});
      requireStudy(classifyPair(g,graph,"priority_test").level==="scenario","invalid_priority");
    }
  } else if(s.kind==="full_review"){
    requireStudy(source.board,"wrong_engine");
    if(recipe?.kind==="ghost" && recipe.input.kind==="assist"){
      requireStudy(recipe.input.review_seconds,"missing_check");
      return alternative(base,{...recipe,input:{...recipe.input,auto_pass_bps:0}},count);
    }
  } else if(s.kind==="retry"){
    requireStudy(!source.board && source.rows[s.ordinal-1]?.retryPassedAt===s.nodeId,"unreached_fault");
    const events=g.nodes.find(n=>n.id===s.nodeId)?.data.retryEvents;
    requireStudy(events && events.some(e=>e.ordinal===s.ordinal && e.secondOutcome==="pass"),"invalid_retry");
    graph=patch(g,s.nodeId,{retryEvents:events.map(e=>e.ordinal===s.ordinal?{...e,secondOutcome:"fail"}:e)});
  } else requireStudy(!source.board,"wrong_engine");
  const run=source.board?projectStudyCell(graph,count):advanced(graph,count,s);
  return {...run,tax:source.tax,capacity};
}

/** A priority diagnostic compares each class occurrence to the same
 * occurrence before the reorder. Gain ordinal is new; loss ordinal is old. */
function priorityDelta(before:Execution,after:Execution) {
  requireStudy(before.metrics.basis==="scenario" && after.metrics.basis==="scenario","invalid_priority");
  if(before.metrics.served===null || after.metrics.served===null) return;
  const old=new Map(before.rows.map((row,i)=>[row.key,{row,i}]));
  let gained=0,lost=0,firstGain=null,firstLoss=null;
  for(const [i,row] of after.rows.entries()){
    const prior=old.get(row.key);
    requireStudy(prior,"case_identity");
    if(prior.row.disposition===row.disposition) continue;
    if(row.disposition==="completed"){gained++;firstGain??=i+1;}
    if(prior.row.disposition==="completed"){lost++;firstLoss=Math.min(firstLoss??Infinity,prior.i+1);}
  }
  return {gained,lost,firstGain,firstLoss};
}

export function summarize(run:Execution,reference:Execution,r:StudyRequest,id:string,
                          s?:StudyStress,original?:Execution):StudyCell {
  const {rows,metrics}=run;
  const issues:string[]=[];
  const boundary=classifyPair(reference.graph,run.graph,"recommendation");
  if(boundary.level!=="matched") issues.push(...boundary.reasons);
  if(s?.kind==="refused"||s?.kind==="unknown") issues.push("authority");
  if(s?.kind==="retry") issues.push("retry");
  // Raw gate carriers omit derived delivery rules. Use the same effective
  // permission as the actual projection, not a second interpretation of dates.
  if(run.delivery==="unknown" || run.delivery==="fail"){
    if(!issues.includes("authority")) issues.push("authority");
    issues.push(run.delivery==="unknown"?"deadline_unverified":"deadline_failed");
  }
  const required=r.objective.burdenPools.map(poolId=>metrics.pools.find(p=>p.poolId===poolId));
  requireStudy(required.every(Boolean),"missing_pool");
  if(metrics.served===null) issues.push("unknown_service");
  if(metrics.pools.some(p=>p.availableSeconds===null && p.demandTicks!=="0")) issues.push("unknown_capacity");
  if(metrics.contributionCents===null) issues.push("unpriced");
  if(!run.tax || run.tax.status==="unknown") issues.push("unknown_risk");
  if(run.tax && run.tax.status==="negative") issues.push("negative_net");
  const known=metrics.served!==null && reference.metrics.served!==null && rows.length>0;
  const stopIndex=rows.findIndex(row=>row.disposition!=="completed");
  const firstStopOrdinal=stopIndex<0?null:stopIndex+1;
  const firstStop=r.detail && stopIndex>=0?rows[stopIndex].witness():null;
  const priority=s?.kind==="priority" && original?priorityDelta(original,run):null;
  let gained=0,lost=0,firstGain=null,firstLoss=null,firstChanged=null;
  requireStudy(reference.rows.length===rows.length,"case_identity");
  for(let i=0;i<rows.length;i++){
    const row=rows[i],other=reference.rows[i];
    requireStudy(row.key===other.key,"case_identity");
    if(row.disposition===other.disposition) continue;
    if(r.detail && !firstChanged) firstChanged=row.witness();
    if(row.disposition==="completed" && other.disposition!=="capacity_unknown"){gained++; firstGain??=i+1;}
    if(other.disposition==="completed" && row.disposition!=="capacity_unknown"){lost++; firstLoss??=i+1;}
  }
  if(lost) issues.push("displaced");
  return {...metrics,optionId:id,scenarioId:s?.id??"original",gained:known?gained:null,lost:known?lost:null,
    firstGain,firstLoss,firstStopOrdinal,firstStop,firstChanged,issues,tax:run.tax,capacity:run.capacity,
    ...(priority?{priorityDelta:priority}:{})};
}
