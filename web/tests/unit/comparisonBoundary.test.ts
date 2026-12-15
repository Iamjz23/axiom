// @vitest-environment node
import { describe, expect, it } from "vitest";
import ap from "../../../fixtures/studio/ap.axiom.json";
import plan from "../../../fixtures/studio/ap-plan.graph.json";
import joint from "../../../fixtures/studio/ap-joint.graph.json";
import bike from "../../../fixtures/studio/bike-joint.graph.json";
import dictionary from "../../../fixtures/studio/comparison-boundaries-v1.json";
import { classifyPair, exactInteger, type ComparisonPurpose } from "../../src/domain/comparisonBoundary";
import { fromGraphPayload, type GraphPayload } from "../../src/domain/snapshot";
import { compareEligibility, comparisonReason, compareSides, dominance, sideOf } from "../../src/domain/compare";
import { comparePlans } from "../../src/domain/planComparison";
import { comparisonSweep } from "../../src/domain/sweep";
import { evaluateRoutedRun } from "../../src/domain/routedRun";

const boards = {serial:ap.graph, ap:ap.graph, "ap-plan":plan, "ap-joint":joint, "bike-joint":bike};
type Fixture = typeof dictionary.cases[number];
function build(base:string, edits:Fixture["right"]):GraphPayload|null {
  const g=structuredClone(boards[base as keyof typeof boards]) as GraphPayload;
  if(base==="serial"){
    g.nodes=g.nodes.filter(n=>["ap-demand","ap-intake","ap-clerk","ap-outcome"].includes(n.id));
    g.edges=g.edges.filter(e=>["ap-demand-intake","ap-intake-split","ap-clerk-intake"].includes(e.id));
    g.edges.find(e=>e.id==="ap-intake-split")!.target="ap-outcome";
    Object.assign(g.nodes.find(n=>n.id==="ap-intake")!.data, {
      batchSize:1, setupSeconds:0, reworkBps:0, unitCents:0, repeatCents:0, setupCents:0,
    });
  }
  const family=(key:string)=>g.nodes.find(n=>n.data.family===key)!.data;
  const find=(key:string)=>g.nodes.find(n=>n.id===key)!.data;
  const demand=family("demand"), outcome=family("economics");
  const rules=outcome.gates=[
    {id:"release_test",state:"pass" as const,reviewer:"Desk reviewer"},
    {id:"filing_test",state:"pass" as const,reviewer:"Filing reviewer"}];
  const fields:Record<string,string>={title:"title",owner:"decisionOwner",period:"period",unit:"unitLabel",
    work:"unitOfWork",load:"committedLoad",cohort:"cohort",quality:"qualityFloor",buyer_deadline:"buyerMaxDays",
    outcome:"outcomeDefinition",price:"unitPriceCents",promised:"promisedDays"};
  const gate:Record<string,string>={reviewer:"reviewer",measurement:"measured",policy_source:"sourceId",
    condition:"condition",gate_state:"state"};
  for(const {field,value} of edits) {
    if(Object.hasOwn(fields,field)) Object.assign(demand,{[fields[field]]:value});
    else if(Object.hasOwn(gate,field)) Object.assign(rules[0],{[gate[field]]:value});
    else switch(field){
      case "unavailable": return null;
      case "omit_owner": delete demand.decisionOwner; break;
      case "gate_carrier": demand.gates=rules; delete outcome.gates; break;
      case "gate_duplicate": demand.gates=structuredClone(rules); break;
      case "gate_sequence": rules.reverse(); break;
      case "capacity": family("constraint").availableSeconds=Number(value); break;
      case "payer": outcome.perspective=String(value); break;
      case "currency": outcome.currency=demand.currency=value as "USD"; break;
      case "order": find("ap-split").order=value as "exception_first"; break;
      case "placement": find("ap-approval").holdPlacement=value as "after_exception";break;
      case "geometry": g.nodes[0].position.x+=Number(value);break;
      case "edge_identity": g.edges[0].id=String(value);break;
      case "card_order": g.nodes.reverse();break;
      case "resource": find("ap-sign").extraResources![0].resourceId=String(value);break;
      case "retry": find("ap-sign").retryEvents=[{
        ordinal:Number(value),caseId:"se-1",trigger:"verification_failed",secondOutcome:"pass"}]; break;
      case "identity":case "observed_source":case "swap_observed":
        for(const n of g.nodes.filter(n=>n.data.family==="decision")){
          const rows=n.data.observedCases!;
          if(field==="identity") rows[2].id=String(value);
          if(field==="observed_source") rows[2].source=String(value);
          if(field==="swap_observed") [rows[2],rows[4]]=[rows[4],rows[2]];
        }
        break;
      default: throw Error("Undefined perturbation: "+field);
    }
  }
  return g;
}

describe("comparison-boundaries/1 shared with the pre-alias server",()=>{
  it("reports each unavailable route once without losing the structured boundary",()=>{
    const g=build("serial",[])!;
    const left=sideOf({...fromGraphPayload(g),name:"Baseline"});
    const right=sideOf({...fromGraphPayload(g),name:"Fork"});
    expect(left.projection.result).toBeTruthy();
    const unavailable={level:"unavailable",reasons:["unavailable"]};
    const a={...left,projection:{result:null}};
    const b={...right,projection:{result:null}};
    expect(compareEligibility(a,b)).toEqual({comparable:false,boundary:unavailable,
      reasons:["Baseline has no computable route.","Fork has no computable route."]});
    expect(compareEligibility(left,b)).toEqual({comparable:false,boundary:unavailable,
      reasons:["Fork has no computable route."]});
  });
  it("retains a generic unavailable reason when no specific cause was identified",()=>{
    const g=build("serial",[])!;
    const valid=sideOf({...fromGraphPayload(g),name:"S"});
    expect(valid.projection.result).toBeTruthy();
    expect(compareEligibility(valid,{...valid,nodes:[]})).toEqual({
      comparable:false,boundary:{level:"unavailable",reasons:["unavailable"]},
      reasons:["No complete model is available."]});
  });
  it("has unique cases and raw graph controls",()=>{
    expect(dictionary.version).toBe("comparison-boundaries/1");
    expect(new Set(dictionary.cases.map(x=>x.id)).size).toBe(dictionary.cases.length);
    expect(dictionary.cases.length).toBeGreaterThanOrEqual(100);
  });
  it.each(dictionary.cases)("$id",test=>{
    const a=build(test.base,test.left),b=build(test.base,test.right);
    const expected={level:test.level,reasons:test.reason?[test.reason]:[]};
    const purpose=test.purpose as ComparisonPurpose;
    expect(classifyPair(a,b,purpose)).toEqual(expected);
    expect(classifyPair(b,a,purpose)).toEqual(expected);
    if(!a||!b||purpose!=="local") return;
    const paired=test.level==="matched";
    if(a.schema_version>=3){
      const result=comparePlans({scope:"preview",current:{
        id:"parent",name:"Parent",rev:1,blueprint_id:"p",graph:a,parent_id:null,parent_rev:null},preview:b});
      expect(result.comparison).toBe(paired?"matched":"unpaired");
      expect(result.boundary).toEqual(expected);
      return;
    }
    const left={...fromGraphPayload(a),name:"A"},right={...fromGraphPayload(b),name:"B"};
    if(test.base==="ap"){
      const result=evaluateRoutedRun({baseline:left,candidate:right});
      expect(result.eligibility.comparable).toBe(paired);
      if(!paired) expect(result.rows.every(row=>row.delta===null)).toBe(true);
    }else expect(compareSides(sideOf(left),sideOf(right)).comparable).toBe(paired);
  });
  it("keeps the historical verdict and owner omission only for archive rechecks",()=>{
    const left=build("serial",[])!,right=build("serial",[{field:"owner",value:"Changed"}])!;
    const a=sideOf({...fromGraphPayload(left),name:"A"},"archive_v4");
    const b=sideOf({...fromGraphPayload(right),name:"B"},"archive_v4");
    expect(compareSides(a,b,"archive_v4").comparable).toBe(true);
    expect(dominance({...a,contributionCents:"9007199254740993"},{...b,contributionCents:"9007199254740992"},"archive_v4").verdict).toBe("tie");
    expect(compareSides(a,b).comparable).toBe(false);
    const baseline=fromGraphPayload(build("ap",[])!);
    const candidate=fromGraphPayload(build("ap",[{field:"owner",value:"Changed"}])!);
    expect(evaluateRoutedRun({baseline,candidate},undefined,"archive_v4").comparable).toBe(true);
    expect(evaluateRoutedRun({baseline,candidate}).comparable).toBe(false);
  });
  it("never echoes an untrusted reason or claims positive authority on absent roles",()=>{
    for(const unsafe of ["__proto__","constructor","private value"])
      expect(comparisonReason(unsafe as never)).toBe(comparisonReason("unavailable"));
    const g=build("ap",[])!;
    delete g.nodes.find(n=>n.id==="ap-outcome")!.data.gates![0].reviewer;
    expect(classifyPair(g,g,"local").level).toBe("matched");
    expect(classifyPair(g,g,"recommendation")).toEqual({level:"scenario",reasons:["unknown_reviewer"]});
  });
  it("normalizes optional nulls like the strict server without defaulting a payer or an owner",()=>{
    const g=build("ap",[])!, other=structuredClone(g);
    delete g.nodes.find(n=>n.id==="ap-demand")!.data.currency;
    Object.assign(other.nodes.find(n=>n.id==="ap-demand")!.data,{currency:null,decisionOwner:"\ufeff AP lead\u0085"});
    delete g.nodes.find(n=>n.id==="ap-split")!.data.order;
    Object.assign(other.nodes.find(n=>n.id==="ap-split")!.data,{order:null});
    expect(classifyPair(g,other,"local")).toEqual({level:"matched",reasons:[]});
  });
  it("refuses a purpose outside the closed dictionary",()=>{
    const g=build("ap",[])!;
    expect(()=>classifyPair(g,g,"unrecognized" as never)).toThrow();
  });
  it("preserves explicit v2 serial identity instead of guessing from the absence of a split",()=>{
    const g=build("serial",[])!, h={...g,schema_version:1 as const};
    const a=sideOf({...fromGraphPayload(g),name:"Current",schema_version:2});
    const b=sideOf({...fromGraphPayload(h),name:"Legacy",schema_version:1});
    expect(classifyPair(g,h,"local")).toEqual({level:"standalone",reasons:["version"]});
    expect(compareSides(a,b).boundary).toEqual({level:"standalone",reasons:["version"]});
    expect(comparisonSweep(a,b,10).usable).toBe(0);
    expect(compareSides(a,b,"archive_v4").comparable).toBe(true);
    expect(comparisonSweep(a,b,10,"archive_v4").usable).toBeGreaterThan(0);
  });
  it("parses only canonical signed exact engine scalars",()=>{
    for(const x of [null,undefined,NaN,Infinity,""," 1","-0","00","1e3",false,1.2,2**53,"1\n"])
      expect(exactInteger(x)).toBeNull();
    expect(exactInteger(0)).toBe(0n);
    expect(exactInteger("-9007199254740993")).toBe(-9007199254740993n);
  });
});
