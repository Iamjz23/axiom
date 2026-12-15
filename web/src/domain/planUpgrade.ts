import { projectPlan, projectVectorPlan, type PlanProjection, type VectorProjection } from "./planProjection";
import { projectRouted } from "./routedProjection";
import { toGraphPayload, type GraphPayload } from "./snapshot";
import type { BoardNode, BoardEdge, CardData, GateState } from "./types";

export type PlanSettings = {
  jointCounts:NonNullable<CardData["jointCounts"]>|null;
  secondObserved?:NonNullable<CardData["observedCases"]>;
  firstExceptionSeconds:number;filingSeconds:number;signerSeconds:number;
  signerCapacity:number|null;signerRateCentsPerHour:number|null;
  approval:GateState;reviewer:string;secondOrder:"standard_first"|"exception_first"|"observed";
};
export type PlanPreview = PlanProjection & {graph:GraphPayload|null};

const gateId="authorized_release";
const newNodes=["ap-approval","ap-file","ap-sign","ap-signer"];
const newWires=["ap-approval-file","ap-approval-sign","ap-file-outcome","ap-sign-outcome","ap-clerk-file","ap-signer-sign"];
const rejected=(detail:string):PlanPreview=>({spec:null,graph:null,issues:[{code:"plan_settings",detail}]});

/** This editor adds a single sign-off check, not an arbitrary graph rewrite.
 * The engine accepts more paths than this narrowly reversible template. */
function shape(nodes:BoardNode[],edges:BoardEdge[],volume:number,version:number) {
  if(version!==2 && version!==3 && version!==4) return null;
  const byId=new Map(nodes.map(n=>[n.id,n]));
  const d2=version>=3 ? byId.get("ap-approval") : null;
  const first=nodes.find(n=>n.data.family==="decision" && n!==d2);
  const outcome=nodes.find(n=>n.data.family==="economics");
  if(!first || !outcome) return null;
  const flow=edges.filter(e=>e.relation==="flows_to");
  const firstException=flow.find(e=>e.source===first.id && e.sourceHandle==="exception_out");
  const exception=byId.get(firstException?.target ?? "");
  if(!exception || exception.data.family!=="process" || !exception.data.activeSeconds) return null;
  const observed=!!first.data.observedCases?.length;
  if(version===2) {
    if(nodes.some(n=>newNodes.includes(n.id) || n.data.resourceId==="signer" ||
        n.data.gates?.some(g=>g.id.trim()===gateId)) || edges.some(e=>newWires.includes(e.id))) return null;
    const compiled=projectRouted(nodes,edges).spec;
    if(!compiled?.intake || compiled.requestedUnits!==volume ||
        (!observed && (first.data.missingCases || !["standard_first","exception_first"].includes(first.data.order??""))) ||
        (observed && first.data.order!=="observed") ||
        compiled.arms.exception.length!==1 || compiled.arms.standard.length<1 ||
        compiled.arms.exception[0].id!==exception.id || !first.data.missing) return null;
    const tails=flow.filter(e=>e.target===outcome.id);
    const clerk=nodes.find(n=>n.data.family==="constraint" && (n.data.resourceId??n.id)===compiled.intake!.poolId);
    if(!clerk || tails.length!==2 || !tails.some(e=>e.source===exception.id)) return null;
    return {kind:"parent" as const,exception,first,outcome,observed,clerk,pool:compiled.intake.poolId,
      rate:compiled.pools.find(p=>p.id===compiled.intake!.poolId)?.rateCentsPerHour??null};
  }
  const filing=byId.get("ap-file"),sign=byId.get("ap-sign"),signer=byId.get("ap-signer");
  if(!d2 || d2.data.family!=="decision" || d2.data.holdGate!==gateId ||
      d2.data.holdPlacement!=="before_exception" || d2.data.missing!=="hold" ||
      !filing || !sign || !signer || filing.data.family!=="process" || sign.data.family!=="process" ||
      signer.data.family!=="constraint" || sign.data.resourceId!=="signer" || signer.data.resourceId!=="signer" ||
      d2.data.gates?.length!==1 || d2.data.gates[0].id!==gateId || d2.data.order==="interleaved" ||
      !flow.some(e=>e.source===exception.id && e.target===d2.id) ||
      !flow.some(e=>e.source===d2.id && e.sourceHandle==="standard_out" && e.target===filing.id) ||
      !flow.some(e=>e.source===d2.id && e.sourceHandle==="exception_out" && e.target===sign.id)) return null;
  return {kind:"plan" as const,exception,first,outcome,observed,filing,sign,signer,d2,gate:d2.data.gates[0]};
}

export function planSettings(nodes:BoardNode[],edges:BoardEdge[],volume:number,version:number):PlanSettings|null {
  if(version!==2 && version!==3) return null;
  return readSettings(nodes,edges,volume,version);
}

function readSettings(nodes:BoardNode[],edges:BoardEdge[],volume:number,version:number):PlanSettings|null {
  const s=shape(nodes,edges,volume,version);
  if(!s) return null;
  const firstExceptionSeconds=s.exception.data.activeSeconds!;
  if(s.kind==="parent") return {
    firstExceptionSeconds,filingSeconds:15,signerSeconds:60,signerCapacity:null,signerRateCentsPerHour:null,
    approval:"unknown",reviewer:"",jointCounts:null,secondOrder:s.observed?"observed":"standard_first",
    ...(s.observed?{secondObserved:[]}:{}),
  };
  return {firstExceptionSeconds,filingSeconds:s.filing.data.activeSeconds??0,signerSeconds:s.sign.data.activeSeconds??0,
    signerCapacity:s.signer.data.availableSeconds??null,signerRateCentsPerHour:s.sign.data.rateCentsPerHour??null,
    approval:s.gate.state,reviewer:s.gate.reviewer??"",jointCounts:s.d2.data.jointCounts?{...s.d2.data.jointCounts}:null,
    secondOrder:s.observed?"observed":s.d2.data.order==="exception_first"?"exception_first":"standard_first",
    ...(s.observed?{secondObserved:s.d2.data.observedCases?.map(row=>({...row}))??[]}:{}),
  };
}

/** A changed assumption cannot retain the old claim or quotation. */
function revised(node:BoardNode, patch:Partial<CardData>):BoardNode {
  const next={...node.data,...patch};
  for(const key of Object.keys(patch)) {
    if(next[key]===node.data[key]) continue;
    next.provenance={...next.provenance,[key]:next[key]==null?"unknown":"assumed"};
    const meta=node.data.fieldMeta?.[key];
    if(meta) next.fieldMeta={...next.fieldMeta,[key]:{unit:meta.unit}};
  }
  return {...node,data:next};
}

export function previewPlan(nodes:BoardNode[],edges:BoardEdge[],volume:number,version:number,input:PlanSettings):PlanPreview {
  if(version!==2 && version!==3) return rejected("Use the joint-work editor for this branch.");
  const s=shape(nodes,edges,volume,version);
  if(!s) return rejected("Start from a single intake and two review paths with a separate sign-off authority.");
  const reviewer=input.reviewer.trim();
  if(!reviewer || reviewer.length>120) return rejected("Name the reviewing role in 1–120 characters.");
  const rows=input.secondObserved, m=input.jointCounts;
  if(s.observed) {
    if(input.secondOrder!=="observed" || m!=null || !rows || rows.length!==volume)
      return rejected("Keep the original order and classify every case at the second decision.");
    if(s.kind==="plan" && rows.some((r,i)=>{
      const existing=s.d2.data.observedCases?.[i];
      return existing?.id!==r.id || existing.route!==r.route || existing.source!==r.source;
    })) return rejected("Existing observations cannot be reclassified here.");
  } else if(!m || rows!=null || input.secondOrder==="observed")
    return rejected("Give all four joint counts. The second decision cannot be inferred from separate totals.");
  const standard=m ? m.ss+m.es : rows!.filter(r=>r.route==="standard").length;
  const exception=m ? m.se+m.ee : rows!.filter(r=>r.route==="exception").length;
  const matrix={standardCases:standard,exceptionCases:exception,missingCases:volume-standard-exception,
    order:input.secondOrder,...(m?{jointCounts:{...m}}:{})};
  const gate={id:gateId,state:input.approval,reviewer};
  let next=nodes.map(n=>n===s.exception?revised(n,{activeSeconds:input.firstExceptionSeconds}):n);
  let wires=edges;
  if(s.kind==="parent") {
    const {x,y}=s.outcome.position;
    if(!Number.isFinite(x)||!Number.isFinite(y)||Math.abs(x)>1e7||Math.abs(y)>1e7)
      return rejected("Move the outcome within the board before adding a decision.");
    next=next.map(n=>n===s.outcome?{...n,position:{x:x+640,y}}:n);
    function card(id:string,dx:number,dy:number,data:CardData):BoardNode {
      return {id,type:"card",position:{x:x+dx,y:y+dy},data};
    }
    const time=(n:number|null)=>n===null?"unknown":"assumed";
    next.push(
      card("ap-approval",0,0,{family:"decision",title:"Approval needed?",attribute:"approval",standardWhen:"ordinary",
        missing:"hold",holdGate:gateId,holdPlacement:"before_exception",gates:[gate],...matrix,
        ...(rows?{observedCases:rows.map(r=>({id:r.id,route:r.route,...(r.source?{source:r.source}:{})}))}:{}),
        provenance:rows?{observedCases:"observed"}:{jointCounts:"assumed"}}),
      card("ap-file",320,-140,{family:"process",title:"File ordinary records",activeSeconds:input.filingSeconds,
        resourceId:s.pool,rateCentsPerHour:s.rate,provenance:{activeSeconds:"assumed",rateCentsPerHour:time(s.rate)}}),
      card("ap-sign",320,180,{family:"process",title:"Record sign-off",activeSeconds:input.signerSeconds,
        resourceId:"signer",rateCentsPerHour:input.signerRateCentsPerHour,
        provenance:{activeSeconds:"assumed",rateCentsPerHour:time(input.signerRateCentsPerHour)}}),
      card("ap-signer",320,470,{family:"constraint",title:"Signer time",resourceId:"signer",
        availableSeconds:input.signerCapacity,provenance:{availableSeconds:time(input.signerCapacity)}}),
    );
    const flow=(id:string,source:string,target:string,sourceHandle="volume_out"):BoardEdge=>
      ({id,source,target,sourceHandle,targetHandle:"volume_in",relation:"flows_to"});
    const link=(id:string,source:string,target:string):BoardEdge=>({id,source,target,relation:"uses_resource",
      sourceHandle:"resource_out",targetHandle:"resource_in"});
    wires=edges.map(e=>e.relation==="flows_to"&&e.target===s.outcome.id?{...e,target:"ap-approval"}:e);
    wires.push(flow(newWires[0],"ap-approval","ap-file","standard_out"),
      flow(newWires[1],"ap-approval","ap-sign","exception_out"),flow(newWires[2],"ap-file",s.outcome.id),
      flow(newWires[3],"ap-sign",s.outcome.id),link(newWires[4],s.clerk.id,"ap-file"),link(newWires[5],"ap-signer","ap-sign"));
  } else {
    next=next.map(n=>{
      if(n===s.d2) {
        const updated = revised(n,matrix);
        if(s.gate.state!==gate.state || s.gate.reviewer!==reviewer) updated.data.gates=[gate];
        return updated;
      }
      if(n===s.filing) return revised(n,{activeSeconds:input.filingSeconds});
      if(n===s.sign) return revised(n,{activeSeconds:input.signerSeconds,rateCentsPerHour:input.signerRateCentsPerHour});
      if(n===s.signer) return revised(n,{availableSeconds:input.signerCapacity});
      return n;
    });
  }
  const plan=projectPlan(next,wires,volume);
  return {...plan,graph:plan.spec?toGraphPayload(next,wires,3):null};
}

export type RetryEvent = NonNullable<CardData["retryEvents"]>[number];
export type VectorSettings = PlanSettings & {
  translatorSeconds:number; translatorCapacity:number|null;
  translatorRateCentsPerHour:number|null; retryEvents:RetryEvent[];
};
export type VectorPreview = VectorProjection & { graph:GraphPayload|null };

function fixedAssignment(a:PlanSettings,b:PlanSettings) {
  const x=a.jointCounts, y=b.jointCounts;
  if(a.secondOrder!==b.secondOrder || !!x!==!!y) return false;
  if(x && y) return x.ss===y.ss && x.se===y.se && x.es===y.es && x.ee===y.ee && !b.secondObserved;
  const left=a.secondObserved, right=b.secondObserved;
  return !!left && !!right && left.length===right.length && left.every((row,i)=>
    row.id===right[i].id && row.route===right[i].route && row.source===right[i].source);
}

/** The opt-in form owns a narrow signer + translator transaction. Custom
 * vector DAGs can still be read, traced and replayed without rewriting them. */
export function vectorSettings(nodes:BoardNode[],edges:BoardEdge[],volume:number,version:number):VectorSettings|null {
  if(version!==3 && version!==4) return null;
  const base=readSettings(nodes,edges,volume,version);
  if(!base) return null;
  const sign=nodes.find(n=>n.id==="ap-sign")!;
  if(version===3) {
    if(nodes.some(n=>n.id==="ap-translator" || n.data.resourceId==="translator" ||
        "extraResources" in n.data || "retryEvents" in n.data)) return null;
    return {...base,translatorSeconds:20,translatorCapacity:null,translatorRateCentsPerHour:null,retryEvents:[]};
  }
  const translator=nodes.find(n=>n.id==="ap-translator");
  const extras=sign.data.extraResources;
  if(!translator || translator.data.family!=="constraint" || translator.data.resourceId!=="translator" ||
      extras?.length!==1 || extras[0].resourceId!=="translator" ||
      nodes.some(n=>n!==sign && (n.data.retryEvents?.length || n.data.extraResources?.length))) return null;
  return {...base,translatorSeconds:extras[0].activeSeconds,translatorCapacity:translator.data.availableSeconds??null,
    translatorRateCentsPerHour:extras[0].rateCentsPerHour,retryEvents:sign.data.retryEvents?.map(e=>({...e}))??[]};
}

export function previewVectorPlan(nodes:BoardNode[],edges:BoardEdge[],volume:number,version:number,
  settings:VectorSettings):VectorPreview {
  const reject=(detail:string):VectorPreview=>({graph:null,spec:null,issues:[{code:"joint_settings",detail}]});
  const prior=vectorSettings(nodes,edges,volume,version);
  if(!prior || !fixedAssignment(prior,settings))
    return reject("Keep the exact order and classifications that identify each retry.");
  if(!Array.isArray(settings.retryEvents) || settings.retryEvents.length>volume)
    return reject("Use a single check for each selected case.");
  const reviewer=settings.reviewer.trim();
  if(!reviewer || reviewer.length>120) return reject("Name the reviewing role in 1–120 characters.");
  const next=nodes.map(n=>{
    if(n.id==="ap-sign") {
      const extraResources=[{resourceId:"translator",activeSeconds:settings.translatorSeconds,
        rateCentsPerHour:settings.translatorRateCentsPerHour}];
      const changed=revised(n,{activeSeconds:settings.signerSeconds,rateCentsPerHour:settings.signerRateCentsPerHour,
        extraResources,retryEvents:settings.retryEvents.map(event=>({...event}))});
      if(!settings.retryEvents.length) {
        delete changed.data.retryEvents;
        if(changed.data.provenance) delete changed.data.provenance.retryEvents;
      }
      return changed;
    }
    if(n.id==="ap-signer") return revised(n,{availableSeconds:settings.signerCapacity});
    if(n.id==="ap-translator") return revised(n,{availableSeconds:settings.translatorCapacity});
    if(n.id==="ap-approval" && (reviewer!==prior.reviewer || settings.approval!==prior.approval))
      return revised(n,{gates:[{id:gateId,state:settings.approval,reviewer}]});
    return n;
  });
  if(settings.filingSeconds!==prior.filingSeconds || settings.firstExceptionSeconds!==prior.firstExceptionSeconds)
    return reject("Edit first-stage work in its own child before assigning a repeat.");
  if(version===3) {
    const {x,y}=nodes.find(n=>n.id==="ap-signer")!.position;
    if(!Number.isFinite(x)||!Number.isFinite(y)||Math.abs(x)>1e7||Math.abs(y)>1e7)
      return reject("Move the signer within the board first.");
    next.push({id:"ap-translator",type:"card",position:{x:x+320,y},data:{
      family:"constraint",resourceId:"translator",title:"Translator time",availableSeconds:settings.translatorCapacity,
      provenance:{availableSeconds:settings.translatorCapacity==null?"unknown":"assumed"},
    }});
  }
  const plan=projectVectorPlan(next,edges,volume);
  return {...plan,graph:plan.spec?toGraphPayload(next,edges,4):null};
}
