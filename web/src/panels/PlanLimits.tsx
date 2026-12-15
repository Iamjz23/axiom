import {OptionStudy} from "./OptionStudy";
import { useLayoutEffect, useMemo, useRef, useState } from "react";
import type { PlanAxis, PlanProbeAxis } from "../domain/planLimits";
import type { PlanFault } from "../domain/planProbe";
import { issuerForbidsMachineRelease } from "../domain/mechanisms";
import { toGraphPayload, type fromBoardPayload } from "../domain/snapshot";
import { runPlanTask } from "../workers/planLimits";
import { candidate, PlanLimitReport, type Report } from "./PlanLimitReport";
import { PinScenario, PlanHistory } from "./PlanPins";
import "../styles/planLimits.css";

export type LimitField = "signerCapacity" | "translatorCapacity" | "signerSeconds" |
  "translatorSeconds" | "firstExceptionSeconds" | "filingSeconds";
type Props = {
  graph: ReturnType<typeof fromBoardPayload>; branchId: string | null; revision: number; version: 3 | 4;
  digest: string; preview: boolean; disabled: boolean; onTry?: (field: LimitField, value: number) => void;
};
type Choice = { label:string; axis:PlanAxis; binding:PlanProbeAxis; field?:LimitField };
type Setback = { key:string; fault:PlanFault; label:string };

function choices({ graph, version }: Pick<Props,"graph"|"version">) {
  const { nodes, edges } = graph;
  const order: LimitField[] = ["translatorCapacity","signerCapacity","translatorSeconds","signerSeconds",
    "firstExceptionSeconds","filingSeconds"];
  const inputs: Choice[] = [];
  const pools = new Map<string,string>();
  const link = new Map(edges.filter(e => e.relation === "uses_resource").map(e => [e.target,e.source]));
  const first = nodes.find(n => n.data.family === "decision" && n.id !== "ap-approval");
  const exception = edges.find(e => e.source === first?.id && e.relation === "flows_to" && e.sourceHandle === "exception_out")?.target;
  for (const n of nodes) if (n.data.family === "constraint") {
    const poolId = n.data.resourceId ?? n.id;
    const name = n.data.title.replace(/ time$/i,"") || "Pool " + (pools.size + 1);
    pools.set(poolId,name);
    inputs.push({ axis:{kind:"capacity",poolId},label:name+" capacity",
      binding:{kind:"capacity",node_id:n.id,secondary_index:null},
      field:n.id === "ap-signer" && poolId === "signer" ? "signerCapacity" :
        version === 4 && n.id === "ap-translator" && poolId === "translator" ? "translatorCapacity" : undefined });
  }
  for (const n of nodes) if (n.data.family === "process") {
    const owner = nodes.find(p => p.id === link.get(n.id));
    const poolId = owner?.data.resourceId ?? owner?.id ?? n.data.resourceId;
    if (poolId && pools.has(poolId)) inputs.push({ axis:{kind:"seconds",nodeId:n.id,poolId},
      label:n.id === "ap-sign" ? pools.get(poolId)+" per attempt" : n.data.title+" · seconds",
      binding:{kind:"primary",node_id:n.id,secondary_index:null},field:n.id === "ap-sign" ? "signerSeconds"
        : version === 3 && n.id === "ap-file" ? "filingSeconds" : version === 3 && n.id === exception ? "firstExceptionSeconds" : undefined });
    n.data.extraResources?.forEach((e,i) => inputs.push({
      axis:{kind:"seconds",nodeId:n.id,poolId:e.resourceId}, label:pools.get(e.resourceId)+" per attempt",
      binding:{kind:"secondary",node_id:n.id,secondary_index:i},
      field:version === 4 && n.id === "ap-sign" && e.resourceId === "translator" ? "translatorSeconds" : undefined,
    }));
  }
  const rank = (a: Choice) => a.field ? order.indexOf(a.field) : order.length;
  inputs.sort((a,b) => rank(a)-rank(b));
  const required = nodes.filter(n => {
    const id = n.data.holdGate;
    const gates = nodes.flatMap(node => node.data.gates?.filter(g => g.id === id) ?? []);
    return n.data.family === "decision" && id && gates.length && gates.every(g => g.state === "pass");
  });
  const faults: Setback[] = [];
  required.forEach((n,i) => {
    for (const kind of ["unknown","refused"] as const) {
      const label = (required.length > 1 ? n.data.title+" · " : "") + "Approval " + (kind === "unknown" ? "unknown" : "refused");
      faults.push({ key:kind+"-"+i,label,fault:{kind,nodeId:n.id} });
    }
  });
  const repeat = nodes.find(n => n.data.retryEvents?.some(e => e.secondOutcome === "pass"));
  const ordinal = repeat?.data.retryEvents?.find(e => e.secondOutcome === "pass")?.ordinal;
  if (repeat && ordinal) faults.push({key:"retry-0",label:"Repeat check fails",fault:{kind:"retry",ordinal,nodeId:repeat.id}});
  // A capacity stop can hide a later authority stop. Check the inputs as
  // well as the visible outcomes before offering a modeled change or pin.
  const demand = nodes.find(n => n.data.family === "demand")?.data;
  const gates = new Set(nodes.flatMap(n => n.data.gates?.map(g=>g.id) ?? []));
  const promise = demand?.promisedDays, limit = demand?.buyerMaxDays;
  const deadline = (promise == null && limit == null && !gates.has("delivery_window")) ||
    (promise != null && limit != null && Number.isSafeInteger(promise) && Number.isSafeInteger(limit) &&
      promise >= 0 && promise <= limit);
  const pinAllowed = deadline && nodes.every(n => (n.data.family !== "constraint" || n.data.availableSeconds != null)
    && (!n.data.holdGate || gates.has(n.data.holdGate)) && !n.data.gates?.some(g => g.state !== "pass")
    && !n.data.retryEvents?.some(e=>e.secondOutcome !== "pass")
    && !Object.values(n.data.provenance ?? {}).includes("disputed"));
  const currency = nodes.find(n => n.data.family === "economics")?.data.currency ??
    nodes.find(n => n.data.family === "demand")?.data.currency ?? "";
  return { inputs, faults, pinAllowed, currency, pool:(id:string)=>pools.get(id) ?? "Pool" };
}

type SessionProps = Props & { config: ReturnType<typeof choices>; choice: Choice; target: number; setback: Setback };
function Session({ graph, version, digest, branchId, revision, preview, onTry, choice, target, config, setback }: SessionProps) {
  const [status,setStatus] = useState<"busy"|"error"|Report|null>(null);
  const pending = useRef<AbortController|null>(null);
  useLayoutEffect(() => () => { pending.current?.abort(); pending.current=null; }, []);
  function cancel() {
    pending.current?.abort();
    pending.current=null;
    setStatus(null);
  }
  const valid = Number.isSafeInteger(target) && target >= 1 && target <= graph.requestedUnits;
  async function execute(probe:boolean) {
    if (!valid || pending.current) return;
    const {axis} = choice;
    const controller = new AbortController();
    pending.current = controller;
    setStatus("busy");
    try {
      const result = await runPlanTask({ version, digest, graph:toGraphPayload(graph.nodes,graph.edges,version),
        task:probe ? {type:"probe",axis,fault:setback.fault} : {type:"limits",input:{axis,target}} }, controller.signal);
      if (pending.current === controller) setStatus(result);
    } catch {
      if (pending.current === controller) setStatus("error");
    } finally {
      if (pending.current === controller) pending.current=null;
    }
  }
  const report = status && typeof status === "object" ? status : null;
  const next = config.pinAllowed && report && candidate(report);
  const proof = report ? "fault" in report ? "setback" : report.proof : typeof status === "string" ? status : undefined;
  const saved = !preview && branchId ? { branch:branchId,revision,version } : null;
  function pinLabel(axis:PlanProbeAxis) {
    return config.inputs.find(i => i.binding.kind===axis.kind && i.binding.node_id===axis.node_id &&
      i.binding.secondary_index===axis.secondary_index)?.label ?? null;
  }
  return <>
    <div className="limit-buttons">
      {status === "busy" ? <button id="plan-limit-cancel" type="button" onClick={cancel}>Cancel test</button> : <>
        <button id="plan-limit-run" type="button" disabled={!valid} onClick={() => execute(false)}>Find limit</button>
        <button id="plan-limit-probe" type="button" disabled={!valid} onClick={() => execute(true)}>Test setback</button>
      </>}
    </div>
    {status && <section id="plan-limit-report" data-proof={proof} role="status">
      {status === "busy" ? "Checking this model…" : status === "error"
        ? "No verified test. Check that the event occurs, or try a different input." : report && <>
          <PlanLimitReport report={report} pool={config.pool} currency={config.currency} scenario={setback.label}/>
          {next && <div className="limit-buttons">
            {choice.field && onTry && proof === "certified" && <button type="button" id="plan-limit-try"
              title="Change the preview only" onClick={()=>onTry(choice.field!,next.value!)}>Try {next.value} s</button>}
            {saved && <PinScenario {...saved} target={target} axis={choice.binding}
              before={report.current} after={next}/>}
          </div>}
        </>}
    </section>}
    {saved && <PlanHistory {...saved} label={pinLabel}/>}
  </>;
}

function Controls(props: Props) {
  const { graph, version, branchId, revision, digest, preview } = props;
  const config = useMemo(() => choices({graph,version}), [graph,version]);
  const [index,setIndex] = useState(0);
  const [value,setValue] = useState(String(graph.requestedUnits));
  const [fault,setFault] = useState("");
  const [repeat,setRepeat] = useState<string|null>(null);
  const choice = config.inputs[index] ?? config.inputs[0];
  if (!choice || !graph.requestedUnits) return <span>No workload to test.</span>;
  const scalar:Setback = choice.axis.kind === "capacity"
    ? {key:"capacity",label:"Capacity −5% · floor",fault:{kind:"capacity"}}
    : {key:"seconds",label:"Work +5% · ceiling",fault:{kind:"seconds"}};
  const selected = config.faults.find(f=>f.key===fault) ?? scalar;
  const setback:Setback = selected.fault.kind === "retry" && repeat !== null
    ? { ...selected,fault:{...selected.fault,ordinal:Number(repeat)} } : selected;
  const target = /^[1-9]\d*$/.test(value) ? Number(value) : 0;
  const restricted = issuerForbidsMachineRelease(graph.nodes).length>0;
  const key = JSON.stringify([branchId,revision,version,digest,preview,restricted,choice.axis,value,setback.fault]);
  return <>
    <label className="limit-line">Test
      <select aria-label="Input to test" id="plan-limit-axis" value={index} onChange={e=>{
        setIndex(Number(e.currentTarget.value));setFault("");setRepeat(null);
      }}>{config.inputs.map((c,i)=><option key={i} value={i}>{c.label}</option>)}</select>
    </label>
    <label className="limit-line">Complete out of {graph.requestedUnits}
      <input type="number" id="plan-limit-target" min={1} max={graph.requestedUnits} step={1} value={value}
        aria-invalid={!target || target>graph.requestedUnits} onChange={e=>setValue(e.currentTarget.value)} />
    </label>
    <label className="limit-line">Setback
      <select id="plan-limit-fault" value={selected.key} onChange={e=>setFault(e.currentTarget.value)}>
        {[scalar,...config.faults].map(f=><option key={f.key} value={f.key}>{f.label}</option>)}
      </select>
    </label>
    {setback.fault.kind==="retry" && <label className="limit-line">Case with a passed retry
      <input type="number" id="plan-limit-retry" min={1} max={graph.requestedUnits}
        value={repeat ?? setback.fault.ordinal} onChange={e=>setRepeat(e.currentTarget.value)} />
    </label>}
    {branchId && !preview && <OptionStudy key={"study:"+key} nodes={graph.nodes} edges={graph.edges}
      branchId={branchId} revision={revision} digest={digest} axis={choice.axis} label={choice.label}
      fault={setback.fault} target={target}/>}
    <Session {...props} key={key} config={config} choice={choice} target={target} setback={setback}/>
  </>;
}

export function PlanLimits(props: Props) {
  const [open,setOpen] = useState(false);
  if (props.disabled) return null;
  return <details id="plan-limits" open={open}>
    <summary onClick={e=>{e.preventDefault();setOpen(v=>!v);}}>Find the limit</summary>
    {open && <Controls {...props}/>}
  </details>;
}
