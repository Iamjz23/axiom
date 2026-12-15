import { PLAN_ENGINE_VERSION, PLAN_LIMITS, simulatePlan, validatePlan } from "../engine/routedPlan.mjs";
import { VECTOR_ENGINE_VERSION, simulateVectorPlan, validateVectorPlan,
  type PlanResult, type VectorResult, type VectorSpec } from "../engine/routedPlan.mjs";
import type { PlanArm, PlanCase, PlanDecision, PlanGate, PlanSpec, PlanWork } from "../engine/routedPlan.mjs";
import { fromBoardPayload, type GraphPayload } from "./snapshot";
import type { BoardEdge, BoardNode, CardData, GateState } from "./types";
import { resolveVariableCost } from "./variableCost";

export type PlanIssue = { code:string; detail:string; nodeId?:string; edgeId?:string };
export type PlanProjection = { spec:PlanSpec|null; issues:PlanIssue[] };
class InvalidPlan extends Error {
  constructor(readonly issue:PlanIssue) { super(issue.detail); }
}
function reject(code:string,detail:string,nodeId?:string,edgeId?:string):never {
  throw new InvalidPlan({code,detail,nodeId,edgeId});
}
const byId = <T extends {id:string}>(a:T,b:T) => a.id<b.id ? -1 : a.id>b.id ? 1 : 0;
const nonnegative = (n:unknown):n is number => typeof n==="number" && Number.isSafeInteger(n) && n>=0;
const rank = {pass:0,unknown:1,fail:2};
const counts = (d:CardData) => [d.standardCases,d.exceptionCases,d.missingCases ?? 0];

/** Match by a declared joint cell or an identical ordered observation. There
 * is deliberately no "multiply the branch percentages" fallback. */
function cohort(first:BoardNode, second:BoardNode, volume:number):Pick<PlanSpec,"cases"|"basis"> {
  const a=first.data, b=second.data, m=b.jointCounts;
  if(a.jointCounts!=null) reject("matrix_at_first","Only the second decision records joint counts.",first.id);
  const left=a.observedCases, right=b.observedCases;
  if(left!=null || right!=null || a.order==="observed" || b.order==="observed") {
    if(m!=null || !left || !right || a.order!=="observed" || b.order!=="observed" ||
        left.length!==volume || right.length!==volume || !volume) {
      reject("observed_pair","Use one matching ordered row at both decisions for every arrival, without a matrix.",second.id);
    }
    const ids=new Set<string>();
    const cases=left.map((entry,i)=>{
      if(!entry.id?.trim() || entry.id.trim()!==entry.id || ids.has(entry.id) || entry.id!==right[i].id)
        reject("observed_identity","Keep unique case IDs in the same order at both decisions. Check row "+(i+1)+".",second.id);
      ids.add(entry.id);
      return {id:entry.id,first:entry.route,second:right[i].route};
    });
    for(const [node,rows] of [[first,left],[second,right]] as const) {
      const totals=["standard","exception","unknown"].map(route=>rows.filter(r=>r.route===route).length);
      const declared=[node.data.standardCases,node.data.exceptionCases,node.data.missingCases];
      if(declared.some((n,i)=>n!=null && n!==totals[i]))
        reject("observed_marginal","The declared counts disagree with the ordered observations.",node.id);
    }
    return {basis:"observed",cases};
  }
  if(!m || Object.keys(m).length!==4 || ![m.ss,m.se,m.es,m.ee].every(nonnegative))
    reject("joint_counts","Enter all four overlap counts as whole cases. Separate percentages do not determine overlap.",second.id);
  const {ss,se,es,ee}=m;
  if(ss+se+es+ee!==volume) reject("matrix_volume","The four joint counts must add up to requested volume.",second.id);
  for(const [node,expected] of [[first,[ss+se,es+ee,0]],[second,[ss+es,se+ee,0]]] as const) {
    if(counts(node.data).some((n,i)=>n!==expected[i]))
      reject("marginal_mismatch","Match the decision totals to the joint table; use ordered rows for missing classifications.",node.id);
    if(node.data.order!=="standard_first" && node.data.order!=="exception_first")
      reject("case_order","Choose standard first or exception first at each decision.",node.id);
  }
  const order=(d:CardData) => d.order==="standard_first" ? ["s","e"] as const : ["e","s"] as const;
  const cases:PlanCase[]=[];
  for(const row of order(a)) for(const col of order(b)) {
    const key=`${row}${col}` as keyof typeof m;
    for(let i=1;i<=m[key];i++) cases.push({id:key+"-"+i,
      first:row==="s"?"standard":"exception",second:col==="s"?"standard":"exception"});
  }
  return {basis:"scenario",cases};
}

function authorities(nodes:BoardNode[],demand:BoardNode,decisions:BoardNode[],first:PlanDecision):PlanGate[] {
  const merged=new Map<string,PlanGate>();
  const add=(id:string,state:GateState,reviewer:string|null)=>{
    const prev=merged.get(id);
    if(!prev || rank[state]>rank[prev.state]) merged.set(id,{id,state,reviewer});
    else if(prev.state===state && prev.reviewer!==reviewer) prev.reviewer=null;
  };
  const local=new Set<string>();
  for(const d of decisions) if(d.data.holdGate) {
    const id=d.data.holdGate;
    if(!id.trim() || id.trim()!==id || local.has(id) || id==="delivery_window")
      reject("gate_scope","Reserve distinct exception gates. The delivery window is always global.",d.id);
    local.add(id);
  }
  const priorArm=new Set(first.arms.exception.steps.map(s=>s.id));
  for(const step of first.arms.standard.steps) priorArm.delete(step.id);
  for(const node of nodes) for(const gate of node.data.gates ?? []) {
    if(!gate.id.trim() || gate.id.trim()!==gate.id)
      reject("gate_identity","Use a distinct gate ID without surrounding spaces.",node.id);
    // Never turn a global stop into an exception-only rule merely because a
    // decision used the same label. A v2 exception step may carry D1's gate.
    if(local.has(gate.id) && !(node.data.family==="decision" && node.data.holdGate===gate.id) &&
        !(first.hold?.gateId===gate.id && priorArm.has(node.id)))
      reject("gate_scope","Keep the stage authority separate from all global release gates.",node.id);
    if(!Object.hasOwn(rank,gate.state)) reject("gate_state","Declare pass, fail or unknown.",node.id);
    add(gate.id,gate.state,gate.reviewer?.trim() || null);
  }
  const {promisedDays:p,buyerMaxDays:b}=demand.data;
  if(p!=null || b!=null || merged.has("delivery_window"))
    add("delivery_window",!nonnegative(p)||!nonnegative(b)?"unknown":p>b?"fail":"pass",null);
  for(const d of decisions) if(d.data.holdGate && !merged.has(d.data.holdGate))
    reject("hold_gate_unknown","Record the exception authority before running the plan.",d.id);
  return [...merged.values()].sort(byId);
}

function compile(nodes:BoardNode[],edges:BoardEdge[],requestedUnits:number):PlanSpec;
function compile(nodes:BoardNode[],edges:BoardEdge[],requestedUnits:number,vector:true):VectorSpec;
function compile(nodes:BoardNode[],edges:BoardEdge[],requestedUnits:number,vector=false):PlanSpec|VectorSpec {
  if(nodes.length>200 || edges.length>400) reject("size","Use at most 200 cards and 400 wires.");
  for(const node of nodes) {
    if(!("extraResources" in node.data || "retryEvents" in node.data)) continue;
    if(!vector || node.data.family!=="process")
      reject("plan_version","Only a process on an explicit joint-work branch can carry these entries.",node.id);
    const {extraResources:extras,retryEvents:events}=node.data;
    if(("extraResources" in node.data && (!Array.isArray(extras) || extras.length>3)) ||
        ("retryEvents" in node.data && (!Array.isArray(events) || events.length>requestedUnits)))
      reject("bad_vector","Use at most three extra pools and one repeat for each selected case.",node.id);
  }
  const nodeById=new Map(nodes.map(n=>[n.id,n]));
  if(nodeById.size!==nodes.length || new Set(edges.map(e=>e.id)).size!==edges.length)
    reject("duplicate_id","Every card and wire must have a unique ID.");
  const family=(f:CardData["family"])=>nodes.filter(n=>n.data.family===f);
  const demands=family("demand"),outcomes=family("economics"),decisions=family("decision");
  if(demands.length!==1 || outcomes.length!==1 || decisions.length!==2)
    reject("shape","Use a single demand, two sequential decisions and a single outcome.");
  const demand=demands[0],outcome=outcomes[0];
  if(!nonnegative(requestedUnits) || requestedUnits>PLAN_LIMITS.cases || demand.data.requestedUnits!==requestedUnits)
    reject("volume","Enter a matching whole volume of up to 10,000 cases.",demand.id);
  const currency=outcome.data.currency ?? demand.data.currency;
  if(!currency || (demand.data.currency && currency!==demand.data.currency))
    reject("currency","Declare one consistent currency for demand and outcome.",outcome.id);
  const flow=new Map<string,Map<string,BoardEdge>>(), resource=new Map<string,string>();
  const pools=new Map<string,BoardNode>(), rates=new Map<string,number|null>();
  const recordRate=(poolId:string,rate:number|null)=>{
    rates.set(poolId,rates.has(poolId) && rates.get(poolId)!==rate ? null : rate);
  };
  for(const node of family("constraint")) {
    const key=node.data.resourceId ?? node.id;
    if(!key.trim() || pools.has(key)) reject("pool_identity","Give each capacity pool a distinct ID.",node.id);
    pools.set(key,node);
  }
  for(const e of edges) {
    if(e.relation!=="flows_to" && e.relation!=="uses_resource") continue;
    const source=nodeById.get(e.source),target=nodeById.get(e.target);
    if(!source || !target || source===target) reject("endpoint","Reconnect this wire to two different cards.",e.source,e.id);
    if(e.relation==="uses_resource") {
      if(source.data.family!=="constraint" || target.data.family!=="process" ||
          e.sourceHandle!=="resource_out" || e.targetHandle!=="resource_in" || resource.has(target.id))
        reject("pool_wire","Connect exactly one capacity output to this step’s resource input.",e.target,e.id);
      resource.set(target.id,source.data.resourceId ?? source.id);
      continue;
    }
    const ports=flow.get(source.id) ?? new Map<string,BoardEdge>();
    const port=e.sourceHandle ?? "";
    const legal=source.data.family==="decision" ? port==="standard_out" || port==="exception_out" :
      (source.data.family==="demand" || source.data.family==="process") && port==="volume_out";
    if(!legal || ports.has(port) || e.targetHandle!=="volume_in")
      reject("volume_wire","Use each typed output once and connect it to a volume input.",e.source,e.id);
    ports.set(port,e); flow.set(source.id,ports);
  }
  const used=new Set<string>();
  function wire(id:string,port:string):BoardEdge {
    const edge=flow.get(id)?.get(port);
    if(!edge) reject("path_gap","Connect this card's "+port+" to the next step.",id);
    used.add(edge.id);
    return edge;
  }
  function segment(origin:BoardNode,port:string) {
    const steps:PlanWork[]=[], seen=new Set<string>();
    let e=wire(origin.id,port);
    while(true) {
      const node=nodeById.get(e.target)!;
      if(node.data.family==="decision" || node.data.family==="economics")
        return {end:node,arm:{steps,exit:e.id} satisfies PlanArm};
      if(node.data.family!=="process" || seen.has(node.id))
        reject("cycle","Connect an acyclic path of processes between decisions.",node.id,e.id);
      seen.add(node.id);
      const d=node.data, poolId=resource.get(node.id) ?? d.resourceId;
      if(!poolId || !pools.has(poolId) || (d.resourceId!=null && d.resourceId!==poolId))
        reject("pool_missing","Assign this process to one matching capacity pool.",node.id,e.id);
      if(!nonnegative(d.activeSeconds) || !d.activeSeconds || d.activeSeconds>86400)
        reject("time","Enter 1–86,400 whole active seconds per case.",node.id);
      if((d.batchSize??1)!==1 || (d.setupSeconds??0)!==0 || (d.reworkBps??0)!==0 ||
          [d.unitCents,d.setupCents,d.repeatCents].some(v=>v!=null && v!==0))
        reject("unsupported_work","This plan cannot run batches, setup, rework or separate step charges.",node.id);
      recordRate(poolId,d.rateCentsPerHour??null);
      const reserved=new Set([poolId]);
      for(const extra of d.extraResources??[]) {
        if(!extra || !extra.resourceId || pools.get(extra.resourceId)?.data.resourceId!==extra.resourceId ||
            reserved.has(extra.resourceId))
          reject("joint_pool","Name a different existing capacity pool for each partner.",node.id);
        reserved.add(extra.resourceId);
        recordRate(extra.resourceId,extra.rateCentsPerHour);
      }
      steps.push({id:node.id,via:e.id,poolId,seconds:d.activeSeconds,
        ...(d.extraResources?.length?{extraResources:d.extraResources.map(x=>({...x}))}:{}),
        ...(d.retryEvents?.length?{retryEvents:d.retryEvents.map(x=>({...x}))}:{})});
      e=wire(node.id,"volume_out");
    }
  }
  const first=segment(demand,"volume_out");
  function split(node:BoardNode) {
    if(node.data.family!=="decision") reject("missing_decision","Both decisions must precede the outcome.",node.id);
    if(node.data.missing!=="hold" && node.data.missing!=="exception")
      reject("missing_disposition","Declare whether a missing attribute holds or takes the exception arm.",node.id);
    const standard=segment(node,"standard_out"),exception=segment(node,"exception_out");
    if(standard.end!==exception.end || standard.end===node || !standard.arm.steps.length || !exception.arm.steps.length)
      reject("reunion","Run both arms through work and rejoin them before the next decision or outcome.",node.id);
    const d=node.data;
    const decision:PlanDecision={id:node.id,missing:node.data.missing,
      hold:d.holdGate?{gateId:d.holdGate,placement:d.holdPlacement??"before_exception"}:null,
      arms:{standard:standard.arm,exception:exception.arm}};
    return {decision,end:standard.end};
  }
  const a=split(first.end),b=split(a.end);
  if(b.end!==outcome) reject("terminal","Both decisions must rejoin at the same single outcome.",b.end.id);
  const stray=edges.find(e=>e.relation==="flows_to" && !used.has(e.id));
  if(stray) reject("unreachable_wire","Remove the path outside the two decision stages.",stray.source,stray.id);
  const unreachable=family("process").find(n=>!flow.get(n.id)?.size);
  if(unreachable) reject("unreachable_step","Connect this step to the modeled flow or remove it.",unreachable.id);
  const cost=resolveVariableCost(outcome.data);
  const spec:PlanSpec|VectorSpec={
    engineVersion:vector?VECTOR_ENGINE_VERSION:PLAN_ENGINE_VERSION,currency,requestedUnits,unitPriceCents:demand.data.unitPriceCents??null,
    fixedWeeklyCents:outcome.data.fixedWeeklyCents??null,
    variableCentsPerUnit:cost.engineValue===undefined ? 0 : cost.engineValue,
    pools:[...pools].map(([id,n])=>({id,availableSeconds:n.data.availableSeconds??null,
      rateCentsPerHour:rates.get(id)??null})).sort(byId),
    demandId:demand.id,outcomeId:outcome.id,prefix:first.arm.steps,firstVia:first.arm.exit,
    decisions:[a.decision,b.decision],gates:authorities(nodes,demand,decisions,a.decision),
    ...cohort(first.end,a.end,requestedUnits),
  };
  if(spec.engineVersion===VECTOR_ENGINE_VERSION) validateVectorPlan(spec);
  else validatePlan(spec);
  return spec;
}

export function projectPlan(nodes:BoardNode[],edges:BoardEdge[],requestedUnits:number):PlanProjection {
  try { return {spec:compile(nodes,edges,requestedUnits),issues:[]}; }
  catch(error) {
    return {spec:null,issues:[error instanceof InvalidPlan ? error.issue :
      {code:"plan_rejected",detail:error instanceof Error ? error.message : "Invalid plan."}]};
  }
}

function freeze(graph:GraphPayload) {
  if(graph.schema_version!==3) throw new Error("Only schema 3 is a two-decision plan.");
  const {nodes,edges,requestedUnits}=fromBoardPayload(graph);
  const spec=compile(nodes,edges,requestedUnits), result=simulatePlan(spec);
  const {snapshot,plan}=summary(nodes,result,spec.basis);
  return {currency:spec.currency,requestedUnits,snapshot,plan};
}

function summary(nodes:BoardNode[],result:PlanResult|VectorResult,basis:PlanSpec["basis"]) {
  const {pools,...ledger}=result.ledger;
  const index=new Map([...nodes].sort(byId).map((n,i)=>[n.id,i+1]));
  const case_set=Array<number>(9).fill(0);
  const routes={standard:0,exception:1,unknown:2};
  const dispositions={completed:0,held:1,rejected:2,deferred:3,capacity_unknown:4};
  const traces=result.trace.map(t=>{
    case_set[3*routes[t.first]+routes[t.second]]++;
    return [t.first[0]+t.second[0],dispositions[t.disposition],t.stopNodeId?index.get(t.stopNodeId)!:0,
      ...t.nodeIds.map(id=>index.get(id)!)];
  });
  return {index,snapshot:{...ledger,pools:pools.map(p=>({
      availableSeconds:p.availableSeconds,usedSeconds:p.usedSeconds,demandSeconds:p.demandSeconds,
      rateCentsPerHour:p.rateCentsPerHour,state:p.state,
    }))},plan:{version:1,basis,stages:2,case_set,traces}};
}

/** /7 intentionally binds anonymous execution codes and exact totals only.
 * Case keys and evidence remain on their authorized source snapshots. */
export function evaluatePlanRun({baseline,candidate}:{baseline:GraphPayload;candidate:GraphPayload}) {
  const current=freeze(candidate);
  if(![1,2,3].includes(baseline.schema_version)) throw new Error("Unsupported parent.");
  return {engine_version:PLAN_ENGINE_VERSION,comparable:false,reasons:["single_plan_only"],
    verdict:"undetermined",verdict_reason:"Two-decision runs are single-plan receipts, not a paired recommendation.",
    rows:[],currency:current.currency,requested_units:current.requestedUnits,
    ledgers:{baseline:baseline.schema_version===3?freeze(baseline).snapshot:null,candidate:current.snapshot},
    plan:current.plan};
}

export type VectorProjection = {spec:VectorSpec|null;issues:PlanIssue[]};

export function projectVectorPlan(nodes:BoardNode[],edges:BoardEdge[],requestedUnits:number):VectorProjection {
  try { return {spec:compile(nodes,edges,requestedUnits,true),issues:[]}; }
  catch(error) {
    return {spec:null,issues:[error instanceof InvalidPlan ? error.issue :
      {code:"vector_rejected",detail:error instanceof Error ? error.message : "Invalid joint work or retry."}]};
  }
}

function freezeVector(graph:GraphPayload) {
  if(graph.schema_version!==4) throw new Error("A joint-work plan requires schema 4.");
  const {nodes,edges,requestedUnits}=fromBoardPayload(graph);
  const spec=compile(nodes,edges,requestedUnits,true);
  const result=simulateVectorPlan(spec);
  const {snapshot,plan,index}=summary(nodes,result,spec.basis);
  // Case ordinal + canonical node number identify the ordered original
  // vector. Status codes bind every debit, including withheld companions.
  const attempts:number[][]=[];
  const claimStatus={charged:0,deferred:1,capacity_unknown:2,withheld:3};
  for(const row of result.trace) for(const visit of row.visits) {
    if(!visit.claims.length) continue;
    const outcome=visit.trigger?1:visit.outcome==="pass"?2:visit.outcome==="fail"?3:visit.outcome==="unknown"?4:0;
    attempts.push([row.ordinal,index.get(visit.nodeId)!,visit.attempt,outcome,
      ...visit.claims.map(c=>claimStatus[c.status])]);
  }
  return {currency:spec.currency,requestedUnits,snapshot,plan:{...plan,version:2,attempts}};
}

export function evaluateVectorPlanRun({baseline,candidate}:{baseline:GraphPayload;candidate:GraphPayload}) {
  const current=freezeVector(candidate);
  const parent=baseline.schema_version===3?freeze(baseline):freezeVector(baseline);
  return {engine_version:VECTOR_ENGINE_VERSION,comparable:false,reasons:["single_plan_only"],
    verdict:"undetermined",verdict_reason:"Two-decision runs are single-plan receipts, not a paired recommendation.",
    rows:[],currency:current.currency,requested_units:current.requestedUnits,
    ledgers:{baseline:parent.snapshot,candidate:current.snapshot},plan:current.plan};
}
