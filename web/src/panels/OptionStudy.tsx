import {useLayoutEffect,useMemo,useRef,useState,useSyncExternalStore} from "react";
import type {StudyAlternative,StudyMeasure,StudyRequest,StudyResult,StudyStress} from "../domain/optionStudy";
import type {PlanAxis} from "../domain/planLimits";
import type {PlanFault} from "../domain/planProbe";
import type {BoardNode,BoardEdge} from "../domain/types";
import {toGraphPayload} from "../domain/snapshot";
import {useBlueprint} from "../state/blueprint";
import {currentStudy,watchStudyRead,sameInputs} from "../state/studyScope";
import {runStudy} from "../workers/optionStudy";
import {sourceFree} from "../workers/studyInput";
import type {Choice} from "./Synthesis";
import {StudyReport} from "./StudyReport";
import "../styles/optionStudy.css";

type Props={nodes:BoardNode[];edges:BoardEdge[];branchId:string;revision:number;digest:string} & (
  {choices:Choice[];chosen:number} | {axis:PlanAxis;label:string;fault:PlanFault;target:number});
type Job={q:StudyRequest;result?:StudyResult;failed?:boolean};
const snapshot=()=>currentStudy(useBlueprint.getState());
const watch=(change:()=>void)=>{
  const stop=useBlueprint.subscribe(change),unwatch=watchStudyRead(change);
  return ()=>{stop();unwatch();};
};
let sequence=0;
function integer(v:string){return /^(0|[1-9][0-9]{0,8})$/.test(v)?Number(v):-1;}
export function OptionStudy(props:Props) {
  const [open,setOpen]=useState(false);
  if(import.meta.env.VITE_AXIOM_DISABLE_OPTION_STUDY==="1") return null;
  return <details id="option-study" open={open}>
    <summary id="study-open" onClick={e=>{e.preventDefault();setOpen(x=>!x);}}>Compare changes under pressure</summary>
    {open && <Eligibility {...props}/>}
  </details>;
}

function Eligibility(props:Props) {
  const stamp=useSyncExternalStore(watch,snapshot);
  const s=useBlueprint.getState();
  const graph=useMemo(()=>stamp && sameInputs(s.nodes,props.nodes) && s.edges===props.edges &&
    s.rev===props.revision && s.branchId===props.branchId ? toGraphPayload(props.nodes,props.edges,s.graphVersion):null,
    [stamp,props.nodes,props.edges,props.revision,props.branchId,s.nodes,s.edges,s.rev,s.branchId,s.graphVersion]);
  if(!stamp || !graph || !s.blueprintId || !sourceFree(graph))
    return <p id="study-notice">Reopen a saved, source-free model. Local comparisons cannot check external withdrawals.
      Linked records, practice and unsaved changes are excluded.</p>;
  return <Experiment key={stamp.epoch} base={props} epoch={stamp.epoch} graph={graph}
    volume={s.requestedUnits} project={s.blueprintId}/>;
}
type ExperimentProps={base:Props;epoch:number;graph:ReturnType<typeof toGraphPayload>;volume:number;project:string};
function Experiment({base,epoch,graph,volume,project}:ExperimentProps){
  const legacy="choices" in base;
  const split=legacy && graph.nodes.find(n=>n.data.family==="decision");
  const options=legacy?base.choices:null;
  const chosen=legacy?base.choices[base.chosen].input.kind:"first";
  const names=new Map(graph.nodes.filter(n=>n.data.family==="constraint")
    .map(n=>[n.data.resourceId??n.id,n.data.title] as const));
  const edited=legacy?graph.nodes.find(n=>n.id===base.choices[base.chosen].input.node_id):null;
  const linked=graph.edges.find(e=>e.target===edited?.id && e.relation==="uses_resource");
  const pool=legacy?(graph.nodes.find(n=>n.id===linked?.source)?.data.resourceId??linked?.source??edited?.data.resourceId):base.axis.poolId;
  const [burden,setBurden]=useState(pool && names.has(pool)?pool:[...names.keys()][0]);
  const [target,setTarget]=useState(String(legacy?volume:base.target));
  const [values,setValues]=useState(["","",""]);
  const [cut,setCut]=useState(false),[mix,setMix]=useState(false),[full,setFull]=useState(false);
  const [priority,setPriority]=useState(false),[fault,setFault]=useState(false);
  const [cost,setCost]=useState(false),[occupied,setOccupied]=useState(false);
  const [count,setCount]=useState(String(Math.min(volume,(split && split.data.exceptionCases||0)+1)));
  const [session]=useState(()=>++sequence);
  const [job,setJob]=useState<Job|null>(null);
  const live=useRef<AbortController|null>(null);
  function stop(){
    live.current?.abort(); live.current=null;
  }
  function reset(){stop();setJob(null);}
  // An equal-valued replacement still supersedes a pending result. Watch the
  // live store synchronously; React may coalesce a whole ABA into one render.
  useLayoutEffect(()=>{
    reset();
    const unsubscribe=watch(()=>{if(snapshot()?.epoch!==epoch) reset();});
    const hide=()=>{if(document.hidden) reset();};
    document.addEventListener("visibilitychange",hide);
    window.addEventListener("pagehide",reset);
    return ()=>{
      stop();unsubscribe();document.removeEventListener("visibilitychange",hide);
      window.removeEventListener("pagehide",reset);
    };
  },[epoch,options,chosen,graph,base.digest]);
  const alternatives:StudyAlternative[]=legacy?base.choices.map(c=>({id:c.input.kind,kind:"ghost",input:c.input})):
    values.flatMap((v,i)=>v?[{id:["first","second","third"][i],kind:"scalar",axis:base.axis,value:integer(v)} as const]:[]);
  const stresses:StudyStress[]=[];
  if(mix) stresses.push({kind:"mix",id:"mix",relevance:1,exceptions:integer(count)});
  if(cut) stresses.push({kind:"capacity",id:"cut",relevance:2,poolId:burden,cutBps:500,basis:"candidate"});
  if(full) stresses.push({kind:"full_review",id:"full",relevance:3});
  if(priority) stresses.push({kind:"priority",id:"priority",relevance:4});
  if(!legacy && fault && "nodeId" in base.fault) stresses.push({id:"setback",relevance:1,...base.fault});
  const mandatory:StudyMeasure[]=["service","demand"];
  if(occupied) mandatory.push("occupied");
  if(cost) mandatory.push("contribution","risk");
  const valid=names.has(burden) && integer(target)>0 && integer(target)<=volume &&
    (!mix || (integer(count)>=0 && integer(count)<=volume && split && integer(count)!==split.data.exceptionCases)) &&
    (legacy?base.choices.every(c=>c.model):values[0]!=="" && values.every(v=>!v||integer(v)>=0));
  async function execute(detail=false) {
    if(!valid || document.hidden || epoch!==snapshot()?.epoch) return;
    stop();
    const token=new AbortController();
    live.current=token;
    const q:StudyRequest={version:1,volume,detail,rounding:"retained_floor_v1",alternatives,stresses,
      objective:{target:integer(target),burdenPools:[burden],mandatory},
      binding:{blueprintId:project,branchId:base.branchId,revision:base.revision,graphVersion:graph.schema_version,
        preview:false,session,sequence:++sequence,computationDigest:base.digest,
        evidenceGeneration:"source-free:"+epoch,policyGeneration:"local-only:"+epoch}};
    const current=()=>!document.hidden && !token.signal.aborted && live.current===token && snapshot()?.epoch===epoch;
    setJob({q});
    try {
      const result=await runStudy(graph,q,token.signal,current);
      if(current()) setJob({q,result});
    } catch {if(current()) setJob({q,failed:true});}
  }
  const pending=job && !job.failed && !job.result;
  const r=job?.result;
  const check=(id:string,text:string,enabled:boolean,update:(value:boolean)=>void)=>
    <label className="study-check"><input type="checkbox" id={"study-"+id} checked={enabled}
      onChange={e=>{reset();update(e.target.checked);}}/>{text}</label>;
  return <div className="study-form">
    <p>{legacy?"Compare the current drafts, including manual standardization, against the unchanged workflow.":
      "Change only "+base.label+". Each option starts from this saved plan."}</p>
    {!legacy && values.map((value,i)=><label key={i}>Option {["A","B","C"][i]} · seconds{i>0?" (optional)":""}
      <input inputMode="numeric" id={["study-axis-value","study-axis-alt","study-axis-third"][i]} value={value}
        onChange={e=>{reset();setValues(values.map((v,j)=>j===i?e.target.value:v));}}/></label>)}
    <label>Target of {volume}<input id="study-target" inputMode="numeric" value={target}
      onChange={e=>{reset();setTarget(e.target.value);}}/></label>
    <label>Demand on<select id="study-burden" value={burden} onChange={e=>{reset();setBurden(e.target.value);}}>
      {[...names].map(([id,name])=><option key={id} value={id}>{name}</option>)}</select></label>
    <small>Compare service and demanded seconds. Also require:</small>
    {check("occupied","Occupied time on identical completions",occupied,setOccupied)}
    {check("cost","Comparable cost and error risk",cost,setCost)}
    <b>Same tests for every option</b>
    {split && check("mix","Different exception count",mix,setMix)}
    {mix && <label>Of {volume} arrivals<input id="study-count" inputMode="numeric" value={count}
      onChange={e=>{reset();setCount(e.target.value);}}/></label>}
    {check("cut","95% of each option’s capacity, rounded down",cut,setCut)}
    {split && check("priority","Change priority order",priority,setPriority)}
    {options?.some(c=>c.input.kind==="assist" && c.input.auto_pass_bps) && check("full","Review every draft",full,setFull)}
    {!legacy && "nodeId" in base.fault && check("setback","Include the chosen approval or retry setback",fault,setFault)}
    <small>Local only · {(1+alternatives.length)*(1+stresses.length)} cells · no pin, export or branch.</small>
    <div className="study-actions">
      <button type="button" id="study-run" disabled={!valid || !!pending} onClick={()=>void execute()}>Compare options</button>
      {job && <button id="study-cancel" type="button" onClick={reset}>{pending?"Cancel":"Clear"}</button>}
    </div>
    {pending && <p role="status">Replaying each option…</p>}
    {job && (job.failed || r && !r.complete) && <p role="alert" id="study-notice">
      {r?r.missingCells:(1+alternatives.length)*(1+stresses.length)} cells missing. No verdict.
      {r?.reason==="unreached_fault"?" That gate or retry was not reached.":" Check the changed inputs and retry."}</p>}
    {r?.complete && job && <StudyReport result={r} request={job.q} chosen={chosen}
      names={names} expand={()=>void execute(!job.q.detail)}/>}
  </div>;
}
