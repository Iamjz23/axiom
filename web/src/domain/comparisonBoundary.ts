import type { CardData, Relation } from "./types";

/** Classify the original, authorized inputs. A match is a scope check only,
 * never evidence that either release, solver result or recommendation is valid. */
export type ComparisonPolicy = "current" | "archive_v4";
export type ComparisonPurpose = "local" | "portable" | "recommendation" | "priority_test";
export type BoundaryReason =
  | "unavailable" | "version" | "volume" | "currency" | "payer" | "owner" | "buyer_deadline"
  | "unit" | "period" | "cohort" | "load" | "quality" | "outcome" | "gate_scope" | "authority"
  | "reviewer" | "condition" | "measurement" | "policy_source" | "order" | "case_identity"
  | "policy" | "resource" | "retry" | "route" | "unknown_owner" | "unknown_reviewer";
export type ComparisonBoundary = {
  level: "unavailable" | "standalone" | "scenario" | "matched";
  reasons: BoundaryReason[];
};
type Node = {id: string; data: CardData};
type Input = {
  nodes: Node[];
  edges: {source:string; target:string; sourceHandle?:string|null; targetHandle?:string|null; relation: Relation}[];
  schema_version?: number;
};

/**
 * One definition of "blank" for free-text contract terms, shared with the API
 * (`api/axiom/store.py: TERM_WHITESPACE`). `String.prototype.trim` and Python's
 * `str.strip` disagree about U+001C..U+001F and U+0085 (Python only) and U+FEFF
 * (JavaScript only), so a cohort of U+001C alone was a blank term on one side and a
 * named one on the other. Both sides strip exactly this set (R1-17).
 */
export const TERM_WHITESPACE =
  "\t\n\u000b\u000c\r\u001c-\u0020\u0085\u00a0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000\ufeff";
const TERM_EDGE = new RegExp("^[" + TERM_WHITESPACE + "]+|[" + TERM_WHITESPACE + "]+$", "g");

/** A free-text term with surrounding whitespace removed; null when nothing is left. */
export function normalizeTerm(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const text = value.replace(TERM_EDGE, "");
  return text === "" ? null : text;
}

/** No approximate numbers, exponent notation, parseInt prefixes or whitespace. */
export function exactInteger(value: unknown): bigint | null {
  if (typeof value === "number") return Number.isSafeInteger(value) ? BigInt(value) : null;
  if (typeof value !== "string" || !/^(?:0|-?[1-9][0-9]*)$/.test(value)) return null;
  return BigInt(value);
}

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
const byId = (a:Node,b:Node) => a.id === b.id ? 0 : a.id < b.id ? -1 : 1;
const unavailable = (): ComparisonBoundary => ({level:"unavailable",reasons:["unavailable"]});

function read(graph: Input) {
  const family = (name:string) => graph.nodes.filter(n=>n.data.family===name);
  const demand=family("demand"), end=family("economics"), splits=family("decision").sort(byId);
  const version=graph.schema_version ?? (splits.length ? 2 : 1);
  if(demand.length!==1 || end.length!==1 || ![1,2,3,4].includes(version) ||
      (version>=3 ? splits.length!==2 : splits.length>(version===2 ? 1 : 0))) return null;
  const rules = graph.nodes.filter(n=>n.data.gates?.length).sort(byId).flatMap(n=>
    n.data.gates!.map(g=>({carrier:[n.id,n.data.family,g.id], gate:g})));
  return {version, demand:demand[0].data, end:end[0].data, splits:splits.map(n=>n.data), rules};
}

/** Only v3/v4 require the same process IDs, resource vectors and stage wiring.
 * A new time or budget is an intervention; a changed retry event is not. */
function planShape(graph: Input) {
  const nodes = [...graph.nodes].sort(byId);
  return {
    resources:nodes.filter(n=>["constraint","process"].includes(n.data.family)).map(({id,data:d})=>
      [id,d.resourceId,(d.extraResources??[]).map(e=>e.resourceId)]),
    retries:nodes.filter(n=>n.data.retryEvents?.length).map(({id,data:d})=>
      [id,d.retryEvents!.map(e=>[e.ordinal,e.caseId,e.trigger,e.secondOutcome])]),
    cards:nodes.map(n=>[n.id,n.data.family]),
    paths:graph.edges.filter(e=>e.relation==="flows_to" || e.relation==="uses_resource")
      .map(e=>JSON.stringify([e.source,e.sourceHandle??"",e.relation,e.targetHandle??"",e.target])).sort(),
  };
}

/** Inserting a split clones the previous step onto a new sibling. Only the
 * candidate's former-route pin may fold that exact second copy. The original
 * process still has to carry every rule, and none may become arm-local. */
function pinCopy(serial: Input, candidate: Input): string | false | null {
  const split=candidate.nodes.find(n=>n.data.family==="decision")!;
  const arms=candidate.edges.filter(e=>e.source===split.id && e.relation==="flows_to");
  const standard=arms.find(e=>e.sourceHandle==="standard_out")?.target;
  const exception=arms.find(e=>e.sourceHandle==="exception_out")?.target;
  const original=serial.nodes.find(n=>n.id===standard && n.data.family==="process");
  if (split.data.holdGate && serial.nodes.some(n=>n.data.gates?.some(g=>g.id===split.data.holdGate))) return false;
  if (!original?.data.gates?.length) return null;
  if (arms.length!==2 || !exception || serial.nodes.some(n=>n.id===exception)) return false;
  const sibling=candidate.nodes.find(n=>n.id===exception && n.data.family==="process");
  const rules=(n:Node)=>n.data.gates?.map(g=>[g.id,g.state,g.reviewer,g.condition,g.measured,g.sourceId]);
  return sibling && same(rules(original),rules(sibling)) ? exception : false;
}

function examine(left:Input|null,right:Input|null,purpose:ComparisonPurpose,pinned:boolean):ComparisonBoundary {
  if(!left || !right) return unavailable();
  const a=read(left), b=read(right);
  if(!a || !b) return unavailable();
  const reasons:BoundaryReason[]=[];
  const check=(diff:boolean,key:BoundaryReason)=>{ if(diff && !reasons.includes(key)) reasons.push(key); };
  const l=a.demand,r=b.demand;
  // A serial former-route pin is not a saved-parent pair: adding the split is
  // the intervention under study. Never use this exception for two split boards.
  const pin=pinned && a.version<=2 && b.version===2 && !a.splits.length && b.splits.length===1;
  check(!pin && a.version!==b.version,"version");
  check((l.requestedUnits??null)!==(r.requestedUnits??null),"volume");
  check((l.currency??null)!==(r.currency??null) || (a.end.currency??null)!==(b.end.currency??null),"currency");
  check((a.end.perspective??null)!==(b.end.perspective??null),"payer");
  check(normalizeTerm(l.decisionOwner)!==normalizeTerm(r.decisionOwner),"owner");
  check((l.buyerMaxDays??null)!==(r.buyerMaxDays??null),"buyer_deadline");
  check(normalizeTerm(l.unitLabel)!==normalizeTerm(r.unitLabel) ||
    normalizeTerm(l.unitOfWork)!==normalizeTerm(r.unitOfWork),"unit");
  check(normalizeTerm(l.period)!==normalizeTerm(r.period),"period");
  check(normalizeTerm(l.cohort)!==normalizeTerm(r.cohort),"cohort");
  check(normalizeTerm(l.committedLoad)!==normalizeTerm(r.committedLoad),"load");
  check(normalizeTerm(l.qualityFloor)!==normalizeTerm(r.qualityFloor),"quality");
  check(normalizeTerm(l.outcomeDefinition)!==normalizeTerm(r.outcomeDefinition),"outcome");

  // No gate in the old serial control means this is only a conditional pin.
  // An existing rule cannot disappear or be silently assigned another role.
  if(!pin || a.rules.length){
    const copy=pin ? pinCopy(left,right) : null;
    const controls=copy ? b.rules.filter(g=>g.carrier[0]!==copy) : b.rules;
    const moved=copy===false || !same(a.rules.map(g=>g.carrier),controls.map(g=>g.carrier));
    check(moved,"gate_scope");
    if(!moved) a.rules.forEach(({gate:g},i)=>{
      const h=controls[i].gate;
      check(g.state!==h.state,"authority");
      check((g.reviewer??null)!==(h.reviewer??null),"reviewer");
      check((g.condition??null)!==(h.condition??null),"condition");
      check((g.measured??null)!==(h.measured??null),"measurement");
      check((g.sourceId??null)!==(h.sourceId??null),"policy_source");
    });
  }
  if(!pin){
    check(a.splits.length!==b.splits.length,"route");
    a.splits.forEach((x,i)=>{
      const y=b.splits[i]; if(!y) return;
      const cohort=(d:CardData)=>[d.standardCases,d.exceptionCases,d.missingCases,
        d.jointCounts && [d.jointCounts.ss,d.jointCounts.se,d.jointCounts.es,d.jointCounts.ee],
        d.observedCases?.map(c=>[c.id,c.route,c.source])];
      check(!same([x.holdGate,x.holdPlacement],[y.holdGate,y.holdPlacement]),"gate_scope");
      check((x.order??null)!==(y.order??null),"order");
      check(!same(cohort(x),cohort(y)),"case_identity");
      check(!same([x.attribute,x.standardWhen,x.missing],[y.attribute,y.standardWhen,y.missing]),"policy");
    });
    if(a.version>=3 && b.version>=3){
      const x=planShape(left), y=planShape(right);
      check(!same(x.resources,y.resources),"resource");
      check(!same(x.retries,y.retries),"retry");
      check(!same(x.cards,y.cards)||!same(x.paths,y.paths),"route");
    }
  }
  if(reasons.length){
    const priority=purpose==="priority_test" && a.version===2 && reasons.length===1 && reasons[0]==="order" &&
      ![...a.splits,...b.splits].some(d=>d.observedCases || d.order==="observed");
    return {level:priority?"scenario":"standalone",reasons};
  }
  if(purpose==="recommendation"){
    check(!normalizeTerm(l.decisionOwner),"unknown_owner");
    check(a.rules.some(g=>!normalizeTerm(g.gate.reviewer)),"unknown_reviewer");
    check(a.rules.some(g=>g.gate.state!=="pass"),"authority");
  }
  return {level:pin || reasons.length?"scenario":"matched",reasons};
}

export function classifyPair(left:Input|null,right:Input|null,purpose:ComparisonPurpose="local"):ComparisonBoundary {
  if (!["local","portable","recommendation","priority_test"].includes(purpose))
    throw new RangeError("Unknown comparison purpose.");
  return examine(left,right,purpose,false);
}

/** Descriptor of a candidate's own hypothetical old route. Not for artifact
 * eligibility, saved-parent comparisons, shortlist ranking or authorization. */
export function pinnedRouteBoundary(serial:Input,candidate:Input):ComparisonBoundary {
  return examine(serial,candidate,"local",true);
}
