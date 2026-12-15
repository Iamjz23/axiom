/** Local arithmetic only. No study result is a certificate, pin or authority. */
import type { GraphPayload } from "./snapshot";
import type { PlanAxis } from "./planLimits";
import type { GhostInput } from "./synthesis";
import type { CapacityStress } from "./studyCapacity";
export * from "./studyCapacity";
export { studyRecipeDigest } from "./studyRecipeDigest";

export type StudyBinding = {
  blueprintId:string; branchId:string; revision:number; graphVersion:GraphPayload["schema_version"];
  preview:boolean; session:number; sequence:number; computationDigest:string;
  evidenceGeneration:string; policyGeneration:string;
};
export type StudyMeasure = "service" | "demand" | "occupied" | "contribution" | "risk";
export type StudyAlternative =
  | {id:string;kind:"ghost";input:GhostInput}
  | {id:string;kind:"scalar";axis:PlanAxis;value:number};
export type StudyStress = {id:string;relevance:number} & (
  | {kind:"capacity";poolId:string;cutBps:number;basis:"candidate"}
  | {kind:"mix";exceptions:number}
  | {kind:"priority" | "full_review"}
  | {kind:"unknown" | "refused";nodeId:string}
  | {kind:"retry";nodeId:string;ordinal:number}
);
export type StudyRequest = {
  version:1;binding:StudyBinding;detail:boolean;volume:number;
  objective:{target:number;burdenPools:string[];mandatory:StudyMeasure[]};
  alternatives:StudyAlternative[];stresses:StudyStress[];rounding:"retained_floor_v1";
};
export type StudyPool = {
  poolId:string;availableSeconds:number|null;demandTicks:string|null;usedTicks:string|null;remainingTicks:string|null;
};
export type StudyWitness = {
  ordinal:number;disposition:string;priorSeconds:number;attempt:number|null;
  claims:{poolId:string;requiredSeconds:number;remainingSeconds:number|null;chargedSeconds:number;status:string}[];
};
export type StudyCell = {
  optionId:string;scenarioId:string;basis:"serial"|"scenario"|"observed";engineVersion:string;
  served:number|null;lower:number;upper:number;held:number|null;rejected:number|null;
  deferred:number|null;capacityUnknown:number|null;retries:number;pools:StudyPool[];
  gained:number|null;lost:number|null;firstGain:number|null;firstLoss:number|null;
  priorityDelta?:{gained:number;lost:number;firstGain:number|null;firstLoss:number|null};
  firstStopOrdinal?:number|null;firstStop:StudyWitness|null;firstChanged:StudyWitness|null;
  contributionCents:string|null;labourCents:string|null;
  tax:{reviewSeconds:number;reviewCents:string|null;errorCents:string|null;netCents:string|null;status:string}|null;
  capacity:CapacityStress|null;issues:string[];
};
export type StudySummary = {
  optionId:string;status:"unresolved"|"dominated"|"frontier";survived:number;firstFailure:string|null;
  affectedOrdinal:number|null;ask:string;issues:string[];
};
export type StudyResult = {
  binding:StudyBinding;recipeDigest:string;complete:boolean;scheduledCells:number;missingCells:number;
  evaluations:number;cells:StudyCell[];summaries:StudySummary[];
  status:"incomplete"|"unresolved"|"trade_off"|"frontier";frontier:string[];reason:string|null;
};

import { fromBoardPayload } from "./snapshot";
import { planDigest } from "./sequentialView";
import { semanticDigest } from "./semantic";
import { studyRecipeDigest } from "./studyRecipeDigest";
import { alternative, projectStudyCell, Refusal, requireStudy, stress, summarize } from "./optionStudyProjection";
import { rankStudy, scenarioOrder } from "./optionStudyRanking";

function keys(row:object, expected:string):boolean {
  return !!row && Object.keys(row).sort().join(" ")===expected.split(" ").sort().join(" ");
}
const text=(s:unknown):s is string=>typeof s==="string" && !!s.trim();
const integer=(v:number,min=0,max=Number.MAX_SAFE_INTEGER)=>Number.isSafeInteger(v)&&v>=min&&v<=max;
const unique=(items:unknown[])=>new Set(items).size===items.length;
function canonical(x:unknown):string {
  if(Array.isArray(x)) return "["+x.map(canonical).join(",")+"]";
  if(x!==null && typeof x==="object") return "{"+Object.entries(x).sort(([a],[b])=>a<b?-1:a>b?1:0)
    .map(([k,v])=>JSON.stringify(k)+":"+canonical(v)).join(",")+"}";
  return JSON.stringify(x);
}
function preflight(graph:GraphPayload,r:StudyRequest) {
  requireStudy(keys(r,"version binding detail volume objective alternatives stresses rounding") &&
    r.version===1 && r.rounding==="retained_floor_v1" && typeof r.detail==="boolean","invalid_request");
  const b=r.binding;
  requireStudy(keys(b,"blueprintId branchId revision graphVersion preview session sequence computationDigest evidenceGeneration policyGeneration") &&
    text(b.branchId)&&text(b.blueprintId)&&integer(b.session)&&integer(b.sequence)&&integer(b.revision)&&
    text(b.evidenceGeneration)&&text(b.policyGeneration)&&typeof b.preview==="boolean"&&b.graphVersion===graph.schema_version,
    "invalid_binding");
  const {nodes,edges,requestedUnits}=fromBoardPayload(graph);
  const v=b.graphVersion;
  const splits=nodes.filter(n=>n.data.family==="decision");
  requireStudy(nodes.filter(n=>n.data.family==="demand").length===1 &&
    nodes.filter(n=>n.data.family==="economics").length===1 &&
    (v>=3?splits.length===2:splits.length<=(v===2?1:0) && !nodes.some(n=>"jointCounts" in n.data)) &&
    unique(nodes.map(n=>n.id)) && unique(edges.map(e=>e.id)) &&
    unique(nodes.filter(n=>n.data.family==="constraint").map(n=>n.data.resourceId??n.id)),"invalid_graph");
  requireStudy(integer(r.volume,1,10000) && requestedUnits===r.volume,"volume");
  const digest=v===3||v===4?planDigest(nodes,edges,r.volume,v):semanticDigest(nodes,edges,{titles:true});
  requireStudy(b.computationDigest===digest,"stale_graph");
  const o=r.objective;
  requireStudy(keys(o,"target burdenPools mandatory") && integer(o.target,1,r.volume)&&
    Array.isArray(o.burdenPools)&&o.burdenPools.length&&o.burdenPools.every(text)&&unique(o.burdenPools)&&
    Array.isArray(o.mandatory)&&o.mandatory.includes("service")&&unique(o.mandatory)&&
    o.mandatory.every(m=>["service","demand","occupied","contribution","risk"].includes(m)),"invalid_objective");
  const ids=[...r.alternatives,...r.stresses].map(x=>x.id);
  requireStudy(unique(ids) && ids.every(id=>text(id)&&/^[A-Za-z0-9_-]{1,64}$/.test(id) &&
    id!=="original"&&id!=="control"),"invalid_id");
  for(const option of r.alternatives){
    if(option.kind==="ghost") requireStudy(v<=2 && keys(option,"id kind input"),"invalid_ghost");
    else requireStudy(v>=3 && option.kind==="scalar" && keys(option,"id kind axis value") &&
      (option.axis.kind==="capacity"?keys(option.axis,"kind poolId"):
        option.axis.kind==="seconds" && keys(option.axis,"kind poolId nodeId")),"invalid_scalar");
  }
  for(const s of r.stresses){
    const common="id relevance kind";
    const valid=s.kind==="capacity"?keys(s,common+" poolId cutBps basis") && s.basis==="candidate" &&
        text(s.poolId) && integer(s.cutBps,1,10000):
      s.kind==="mix"?keys(s,common+" exceptions") && integer(s.exceptions,0,r.volume):
      s.kind==="priority"?keys(s,common):
      s.kind==="full_review"?keys(s,common) && r.alternatives.some(a=>a.kind==="ghost" &&
        a.input.kind==="assist" && a.input.auto_pass_bps):
      s.kind==="retry"?keys(s,common+" nodeId ordinal") && integer(s.ordinal,1,r.volume) && text(s.nodeId):
      (s.kind==="refused"||s.kind==="unknown") && keys(s,common+" nodeId") && text(s.nodeId);
    requireStudy(valid&&integer(s.relevance),"invalid_stress");
  }
  requireStudy(unique(r.alternatives.map(({id,...recipe})=>canonical(recipe))) &&
    unique(r.stresses.map(({id,relevance,...recipe})=>canonical(recipe))),"duplicate_recipe");
  return scenarioOrder(r,splits[0]?.data.exceptionCases??0);
}

/** Each scheduled point is a direct replay. No sweep, saved alternative, or
 * mixed projected/measured recommendation is produced here. */
export function studyOptions(graph:GraphPayload,r:StudyRequest):StudyResult {
  const count={evaluations:0};
  const cells:StudyCell[]=[];
  let scheduledCells=0,recipeDigest="";
  try {
    requireStudy(Array.isArray(r.alternatives)&&integer(r.alternatives.length,1,3)&&
      Array.isArray(r.stresses)&&integer(r.stresses.length,0,4),"invalid_budget");
    scheduledCells=(1+r.alternatives.length)*(1+r.stresses.length);
    recipeDigest=studyRecipeDigest(r);
    const order=preflight(graph,r);
    const base=projectStudyCell(graph,count);
    const recipes=[null,...r.alternatives];
    const original=[base];
    for(const recipe of recipes){
      if(recipe) original.push(alternative(base,recipe,count));
      const source=original.at(-1)!;
      requireStudy((source.rows.length||r.volume)===r.volume,"volume");
      cells.push(summarize(source,base,r,recipe?.id??"control"));
    }
    for(const s of r.stresses){
      const control=stress(base,base,null,s,count);
      cells.push(summarize(control,control,r,"control",s,base));
      for(const [i,option] of r.alternatives.entries()){
        const run=stress(base,original[i+1],option,s,count);
        cells.push(summarize(run,control,r,option.id,s,original[i+1]));
      }
    }
    requireStudy(cells.length===scheduledCells,"missing_cells");
    return {binding:r.binding,recipeDigest,scheduledCells,missingCells:0,evaluations:count.evaluations,
      complete:true,cells,reason:null,...rankStudy(r,cells,order)};
  } catch(error) {
    return {binding:r?.binding,recipeDigest,scheduledCells,missingCells:scheduledCells-cells.length,
      evaluations:count.evaluations,complete:false,cells,summaries:[],frontier:[],status:"incomplete",
      reason:error instanceof Refusal?error.message:"invalid_input"};
  }
}
