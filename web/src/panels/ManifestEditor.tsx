import { useId, useMemo, useState } from "react";
import type { CasePacket } from "../api/caseIntake";
import { deriveReceipt, type ReceiptLine } from "../domain/caseReceipt";
import type { ManifestList, ManifestRow, ReviewManifest } from "../domain/manifestCheck";

type Side = "required"|"submitted";
type Row = Omit<ManifestRow,"start"|"end"|"quantity"> & {line:string; quantity:string};
type List = {package_ref:string; complete:boolean; rows:Row[]};
export type ManifestDraft = {
  receipt:string; required:List; submitted:List; upload_slot:ReviewManifest["upload_slot"]|"";
};
type Props = {
  packet:CasePacket; manifest:ReviewManifest|null; onSave:(manifest:ReviewManifest)=>void;
  draftRef?:{current:ManifestDraft|null};
};
const id = (s:string)=>/^[A-Za-z0-9_./:-]{1,64}$/.test(s);
const token = (line:ReceiptLine|undefined,ref:string)=>line?.text.split(/[^\p{L}\p{N}_./:-]+/u).includes(ref);
const selected = (lines:ReceiptLine[],n:string)=>/^[1-9]\d{0,5}$/.test(n) ? lines[Number(n)-1] : undefined;

function initial({packet,manifest,draftRef}:Props,lines:ReceiptLine[]):ManifestDraft {
  if (draftRef?.current?.receipt===packet.receipt) return draftRef.current;
  const index = new Map(lines.map((line,i)=>[line.start,i+1]));
  const list = (value?:ManifestList):List=>({
    package_ref:value?.package_ref??"",complete:value?.complete??false,
    rows:value?.rows.map(({start,end,quantity,...row})=>{
      const n = index.get(start);
      return {...row,line:n && lines[n-1].end===end ? String(n) : "",quantity:quantity??""};
    })??[],
  });
  return {receipt:packet.receipt,upload_slot:manifest?.upload_slot??"",
    required:list(manifest?.required),submitted:list(manifest?.submitted)};
}

function prepare(packet:CasePacket,draft:ManifestDraft,lines:ReceiptLine[]):ReviewManifest|string {
  const {record,revision,picks} = packet.choices!;
  const upload = draft.upload_slot;
  if (!upload || !picks[upload]) return "Choose the upload or acknowledgement for this package.";
  const refs = [picks.requirements!,picks.contents!,picks[upload]!];
  const used = new Set(refs.map(p=>p.start));
  if (used.size!==3 || refs.some(p=>p.revision!==revision)) return "Link three separate records for this revision.";
  for (const pick of Object.values(picks)) if (pick) used.add(pick.start);
  const [required,submitted,witness] = refs.map(p=>lines.find(l=>l.start===p.start && l.end===p.end));
  if (!id(draft.required.package_ref) || !token(required,draft.required.package_ref))
    return "Enter the reference exactly as shown on the requirements line.";
  if (!id(draft.submitted.package_ref) || draft.submitted.package_ref===draft.required.package_ref ||
      !token(submitted,draft.submitted.package_ref) || !token(witness,draft.submitted.package_ref))
    return "Use a distinct sent reference shown on both the contents line and the selected witness.";
  const scope = {record,revision};
  const body:ReviewManifest = {upload_slot:upload,
    required:{...scope,package_ref:draft.required.package_ref,complete:draft.required.complete,rows:[]},
    submitted:{...scope,package_ref:draft.submitted.package_ref,complete:draft.submitted.complete,rows:[]}};
  for (const side of ["required","submitted"] as const) {
    const list = draft[side];
    if (list.complete && !list.rows.length) return "An empty extract cannot confirm a complete list.";
    for (const [i,{line,quantity,...row}] of list.rows.entries()) {
      const prefix = (side==="required"?"Required":"Submitted")+" line "+(i+1)+": ";
      const ref = selected(lines,line);
      if (!ref || used.has(ref.start)) return prefix+"select a separate source line.";
      used.add(ref.start);
      if (![row.line_key,row.variant,row.unit].every(id)) return prefix+"check the item key, variant and unit.";
      if (quantity!=="" && (!/^(?:0|[1-9]\d{0,29})(?:\.\d{1,9})?$/.test(quantity) ||
          (quantity.split(".")[1]?.length??0)>row.scale || !row.zero_permitted && !/[1-9]/.test(quantity)))
        return prefix+"check the exact quantity, scale and permission for zero.";
      body[side].rows.push({...row,quantity:quantity||null,start:ref.start,end:ref.end});
    }
  }
  return body;
}

export function ManifestEditor(props:Props) {
  const {packet} = props;
  const p = packet.choices?.picks;
  if (!p?.requirements || !p.contents || !(p.submitted || p.receipt))
    return <p>Link the requirements, sent contents and an upload or external receipt first.</p>;
  if (!id(packet.choices!.record) || !id(packet.choices!.revision))
    return <p>Package review needs a short record and revision code.</p>;
  return <Editor key={packet.receipt} {...props}/>;
}

function Editor(props:Props) {
  const {packet,draftRef,onSave} = props;
  const {record,revision,picks} = packet.choices!;
  const lines = useMemo(()=>deriveReceipt({sourceId:packet.source_id,sourceSha256:packet.source_sha256,
    text:packet.source.text}).lines,[packet]);
  const [draft,setDraft] = useState(()=>initial(props,lines));
  const [page,setPage] = useState(0);
  const group = useId();
  const body = prepare(packet,draft,lines);
  function patch(change:Partial<ManifestDraft>) {
    const next = {...draft,...change};
    if (draftRef) draftRef.current = next;
    setDraft(next);
  }
  const witness = (role:"requirements"|"contents"|"receipt"|"submitted") =>
    lines.find(line=>line.start===picks[role]?.start)?.text;
  function listEditor(side:Side) {
    const list = draft[side];
    const update = (change:Partial<List>)=>patch({[side]:{...list,complete:false,...change}});
    const edit = (i:number,change:Partial<Row>)=>update({rows:list.rows.map((r,j)=>i===j?{...r,...change}:r)});
    return <fieldset className="manifest-list" data-testid={"manifest-"+side}>
      <legend>{side==="required"?"Required":"Submitted"}</legend>
      <p>{witness(side==="required"?"requirements":"contents")}</p>
      <label>Package reference<input autoComplete="off" value={list.package_ref}
        onChange={e=>update({package_ref:e.target.value})}/></label>
      {list.rows.map((row,i)=><fieldset className="manifest-row" key={i}>
        <legend>Item {i+1}</legend>
        <label>Source line<input autoComplete="off" inputMode="numeric" value={row.line}
          onChange={e=>edit(i,{line:e.target.value})}/></label>
        <small>{selected(lines,row.line)?.text??"Choose a line number from the source."}</small>
        {([["line_key","Item key"],["variant","Variant"],["unit","Unit"],["quantity","Quantity"]] as const)
          .map(([field,label])=><label key={field}>{label}<input autoComplete="off" value={row[field]}
            inputMode={field==="quantity"?"decimal":"text"} onChange={e=>edit(i,{[field]:e.target.value})}/></label>)}
        <label>Scale<select value={row.scale} onChange={e=>edit(i,{scale:Number(e.target.value)})}>
          {Array.from({length:10},(_,n)=><option key={n} value={n}>{n} decimal places</option>)}
        </select></label>
        <label><input type="checkbox" checked={row.zero_permitted}
          onChange={e=>edit(i,{zero_permitted:e.target.checked})}/>Zero permitted</label>
        <button type="button" onClick={()=>update({rows:list.rows.filter((_,j)=>i!==j)})}>Remove item {i+1}</button>
      </fieldset>)}
      <button type="button" disabled={list.rows.length>=100} onClick={()=>update({rows:[...list.rows,
        {line:"",line_key:"",variant:"",unit:"",quantity:"",scale:0,zero_permitted:false}]})}>Add {side} line</button>
      <label><input type="checkbox" disabled={!list.rows.length} checked={list.complete}
        onChange={e=>update({complete:e.target.checked})}/>Complete list</label>
    </fieldset>;
  }

  return <section className="manifest-editor" aria-label="Package comparison">
    <h3>Compare package lines</h3>
    <p>{record} / {revision} · Use one separate line per item. Leave unknown quantities blank.
      Mark a list complete only after verifying every item was available at its header’s known time.</p>
    <details>
      <summary>Source line numbers</summary>
      <ol start={page+1}>{lines.slice(page,page+8).map(l=><li key={l.start}>{l.text}</li>)}</ol>
      <button type="button" disabled={!page} onClick={()=>setPage(page-8)}>Previous lines</button>
      <button type="button" disabled={page+8>=lines.length} onClick={()=>setPage(page+8)}>Next lines</button>
    </details>
    <fieldset><legend>Which record identifies the sent package?</legend>
      {(["submitted","receipt"] as const).map(slot=>picks[slot] && <div key={slot}>
        <label><input name={group} type="radio" checked={draft.upload_slot===slot}
          onChange={()=>patch({upload_slot:slot})}/>{slot==="submitted"?"Upload":"External receipt"}</label>
        <small>{witness(slot)}</small>
      </div>)}
    </fieldset>
    {listEditor("required")}
    {listEditor("submitted")}
    {typeof body==="string" && <p role="status">{body}</p>}
    <button type="button" disabled={typeof body==="string"}
      onClick={()=>{if (typeof body!=="string") onSave(body);}}>Save package review</button>
  </section>;
}
