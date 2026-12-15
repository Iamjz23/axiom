import { sameStress } from "./studyCapacity";
import type { StudyCell, StudyRequest, StudyResult, StudySummary } from "./optionStudy";

const compare=(a:string,b:string)=>a===b?0:a<b?-1:1;
// Relevance is explicit. Compare distance only within a like unit, never seconds to bp.
export function scenarioOrder(r:StudyRequest,exceptions:number):number[] {
  return r.stresses.map((s,i)=>({id:s.id,index:i+1,kind:s.kind,relevance:s.relevance,
    distance:s.kind==="capacity"?s.cutBps:s.kind==="mix"?Math.abs(s.exceptions-exceptions):0}))
    .sort((a,b)=>a.relevance-b.relevance||compare(a.kind,b.kind)||a.distance-b.distance||compare(a.id,b.id))
    .map(s=>s.index);
}
function vector(c:StudyCell,r:StudyRequest):bigint[] {
  const values=[BigInt(Math.min(r.objective.target,c.served!))];
  for(const measure of r.objective.mandatory) {
    if(measure==="demand"||measure==="occupied"){
      for(const id of r.objective.burdenPools){
        const p=c.pools.find(x=>x.poolId===id)!;
        values.push(-BigInt((measure==="demand"?p.demandTicks:p.usedTicks)!));
      }
    }
    if(measure==="contribution") values.push(BigInt(c.contributionCents!));
  }
  return values;
}
function question(issues:string[],failed:StudyCell|undefined):string {
  if(issues.some(i=>["unknown_owner","unknown_reviewer","authority","fallback_owner"].includes(i)))
    return "Confirm the decision owner, fallback and applicable release rule.";
  if(issues.includes("unpriced")||issues.includes("unknown_risk")||issues.includes("quality_unverified"))
    return "Check the price, review cost and errors for the same eligible cases.";
  if(issues.includes("displaced")) return "Which previously served case would lose service?";
  if(issues.includes("unknown_capacity")) return "Confirm the usable seconds for the unresolved pool.";
  if(failed?.capacity) return "Check the pool's actual available seconds under the proposed change.";
  return "Check the actual order and number of exceptions in a comparable week.";
}

export function rankStudy(r:StudyRequest,cells:StudyCell[],order:number[]):Pick<StudyResult,"frontier"|"status"|"summaries"> {
  const width=r.alternatives.length+1;
  const {mandatory,target}=r.objective;
  const alternatives=cells.slice(0,width).map((original,i)=>{
    const series=cells.filter((_,j)=>j%width===i);
    const issues=new Set<string>();
    const recipe=r.alternatives[i-1];
    if(recipe?.kind==="ghost" && recipe.input.kind==="assist" && !recipe.input.fallback_owner)
      issues.add("fallback_owner");
    const economic=mandatory.includes("contribution")||mandatory.includes("risk");
    for(const [j,c] of series.entries()){
      const control=cells[j*width];
      if(control.capacity && c.capacity && !sameStress(control.capacity,c.capacity)) issues.add("different_pressure");
      for(const issue of c.issues){
        if(["unknown_risk","negative_net","unpriced"].includes(issue) && !economic) continue;
        issues.add(issue);
      }
      for(const id of r.objective.burdenPools){
        const p=c.pools.find(x=>x.poolId===id)!;
        if(mandatory.includes("demand") && p.demandTicks===null) issues.add("unknown_demand");
        if(mandatory.includes("occupied") && p.usedTicks===null) issues.add("unknown_occupied");
      }
      if(mandatory.includes("occupied") && (control.served!==c.served||c.gained||c.lost))
        issues.add("different_completed_set");
      // V1's verification tax has no reviewed-case risk denominator; a quoted
      // contribution alone cannot establish comparably scoped quality or loss.
      if(economic) issues.add("quality_unverified");
    }
    const passed=(c:StudyCell)=>c.served!==null && c.served>=target &&
      !c.issues.some(issue=>["displaced","authority","retry","unknown_capacity"].includes(issue));
    const failed=!passed(original)?original:order.map(index=>series[index]).find(c=>!passed(c));
    const reasons=[...issues];
    const summary:StudySummary={optionId:original.optionId,status:issues.size?"unresolved":"frontier",
      survived:series.slice(1).filter(passed).length,firstFailure:failed?.scenarioId??null,
      affectedOrdinal:failed?.firstLoss??failed?.firstStopOrdinal??null,
      ask:question(reasons,failed),issues:reasons};
    return {summary,values:issues.size?null:series.flatMap(c=>vector(c,r))};
  });
  for(const a of alternatives){
    const values=a.values;
    if(values && alternatives.some(b=>b.values && b.values.every((n,i)=>n>=values[i])
        && b.values.some((n,i)=>n>values[i]))) a.summary.status="dominated";
  }
  const summaries=alternatives.map(a=>a.summary);
  const frontier=summaries.filter(s=>s.status==="frontier").map(s=>s.optionId);
  return {summaries,frontier,status:summaries.some(s=>s.status==="unresolved")?"unresolved":
    frontier.length>1?"trade_off":"frontier"};
}
