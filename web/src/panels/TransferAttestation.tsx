import { useLayoutEffect, useRef, useState } from "react";
import { attestTransfer } from "../api/transferQualification";
import { canRecordSession, type FieldOverview } from "../domain/fieldRecords";
import { Fieldset, SelectField } from "./fieldForm";

type Props = {
  overview: Pick<FieldOverview,"transfers"|"enrolments">;
  recorder: string;
  onChange: (message:string) => void | Promise<void>;
};
const facts = [
  ["unseen","Had the learner never seen this case before?"],
  ["blind_to_method","Was the assessor unaware of the method used?"],
  ["independent","Was the assessor independent of the learner and recorder?"],
  ["real_evidence","Was the assessment based on real field evidence?"],
] as const;
type Fact = typeof facts[number][0];
type Choice = "yes" | "no" | "unknown";
const values = {yes:true, no:false, unknown:null};
const choices = [{value:"yes",label:"Yes"},{value:"no",label:"No"},{value:"unknown",label:"Unknown"}];

/** The raw observation and its grade stand on their own. An attestation
 * documents conditions; it neither identifies the grader nor scores a case. */
export function TransferAttestation({ overview, recorder, onChange }: Props) {
  const rows = overview.transfers.flatMap((transfer,index) => {
    const q = transfer.qualification;
    if (!transfer.current || q?.version !== "transfer/2" || !q.first_day_id || !q.assessment_id || q.attested !== false) return [];
    const person = overview.enrolments.find(e => e.id === transfer.enrolment_id);
    if (!person || person.synthetic !== false || !canRecordSession(person).ok) return [];
    // The ordinal is stable within this snapshot. Neither the learner nor
    // the case key or stored assessor code is needed to show this choice.
    const time = transfer.started_clock ?? transfer.attempted_at.slice(11,16);
    const date = transfer.attempted_at.slice(0,10);
    const label = "Return " + (index + 1) + " · " + date + (time ? " " + time : "") + " · current grade";
    return [{id:transfer.id, day:q.first_day_id, grade:q.assessment_id, label}];
  });
  const [selection,select] = useState<{overview:Props["overview"]; index:number}>();
  const index = selection?.overview === overview ? selection.index : -1;
  const selected = rows[index];
  if (!rows.length) return null;
  return <Fieldset id="transfer-attestation" legend="Conditions of a graded return">
    <p className="hint">The recorded result stays separate. These conditions are reported, not independently verified.</p>
    <SelectField id="transfer-attest-record" label="Return in this record list" placeholder="Choose a graded return"
      value={selected ? String(index + 1) : ""} options={rows.map((row,i)=>({label:row.label,value:String(i + 1)}))}
      onChange={value=>select({overview,index:Number(value)-1})}/>
    {selected && <Questions key={JSON.stringify([selected.id,selected.day,selected.grade])} {...selected}
      recorder={recorder} onChange={onChange}/>}
  </Fieldset>;
}

function Questions({id,day,grade,recorder,onChange}: Pick<Props,"recorder"|"onChange"> & {id:string; day:string; grade:string}) {
  const [answers,answer] = useState<Partial<Record<Fact,Choice>>>({});
  const [code,setCode] = useState("");
  const [status,setStatus] = useState<"idle"|"sending"|"error"|"saved">("idle");
  const active = useRef(false);
  const pending = useRef(false);
  useLayoutEffect(()=>{active.current=true;return ()=>{active.current=false;};},[]);
  const ref = code.trim();
  const allowed = !!recorder.trim() && /^[a-zA-Z0-9_-]{3,64}$/.test(ref) &&
    ref.toLowerCase() !== recorder.trim().toLowerCase() && facts.every(([key])=>!!answers[key]);
  const locked = status === "sending" || status === "saved";

  async function record() {
    const {unseen,independent,blind_to_method,real_evidence}=answers;
    if (pending.current || locked || !allowed || !unseen || !independent || !blind_to_method || !real_evidence) return;
    pending.current = true;
    setStatus("sending");
    setCode("");
    try {
      const result = await attestTransfer(id, {
        first_day_id:day,assessment_id:grade,assessor_ref:ref,unseen:values[unseen],blind_to_method:values[blind_to_method],
        independent:values[independent],real_evidence:values[real_evidence],
      });
      if (!active.current) return;
      if (!result.attested || result.first_day_id !== day || result.assessment_id !== grade || result.version !== "transfer/2")
        throw new Error("No matching record");
      setStatus("saved");
      await onChange("Reported conditions recorded. See Counts for the current field result.");
    } catch {
      if (active.current) setStatus("error");
    } finally { pending.current = false; }
  }
  return <fieldset className="field-record-set" disabled={locked}>
    <legend>Report only what you know</legend>
    <label className="mini-field" htmlFor="transfer-assessor-ref">
      <span>Observer code from the grade</span>
      <input id="transfer-assessor-ref" type="password" autoComplete="off" spellCheck={false}
        aria-describedby="assessor-code-note" value={code} onChange={e=>setCode(e.currentTarget.value)} />
    </label>
    <p id="assessor-code-note" className="hint">Use a separate code, not a name or email. Use 3–64 letters, numbers, hyphens or underscores.</p>
    {facts.map(([key,label])=><SelectField key={key} id={"transfer-"+key} label={label} value={answers[key] ?? ""}
      options={choices} placeholder="Select an answer" onChange={value=>answer(old=>({...old,[key]:value}))}/>)}
    <p className="hint">This adds one record to the current grade. A no or an unknown does not count as a qualified pass.</p>
    <button id="transfer-attest-submit" className="button" type="button" disabled={!allowed || locked} onClick={()=>void record()}>
      {status === "sending" ? "Recording…" : "Record these conditions"}
    </button>
    {status === "error" && <p role="alert" className="error-text">Not confirmed. Reopen the records and check the current grade and observer code.</p>}
  </fieldset>;
}
