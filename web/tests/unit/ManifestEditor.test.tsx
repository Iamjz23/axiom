import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type { CasePacket } from "../../src/api/caseIntake";
import { deriveReceipt } from "../../src/domain/caseReceipt";
import { ManifestEditor, type ManifestDraft } from "../../src/panels/ManifestEditor";

afterEach(cleanup);
const source = {sourceId:"case",sourceSha256:"a".repeat(64),text:[
  "📌 Q47/R2 requirements REQ","","Q47/R2 contents SENT","15:58 | desk | uploaded SENT",
  "Required: 6 C2","Submitted: 4 C2",
].join("\r\n")};
const lines = deriveReceipt(source).lines;
const span = (i:number)=>({start:lines[i].start,end:lines[i].end});
const pick = (i:number)=>({...span(i),revision:"R2"});
const packet = {source_id:source.sourceId,source_sha256:source.sourceSha256,source:{text:source.text},
  receipt:"A",choices:{record:"Q47",revision:"R2",picks:{requirements:pick(0),contents:pick(1),submitted:pick(2)}}} as CasePacket;
const set = (control:HTMLElement,value:string)=>fireEvent.change(control,{target:{value}});
const form = (side:string)=>within(screen.getByTestId("manifest-"+side));
const save = ()=>screen.getByRole("button",{name:"Save package review"});

function fill(side:"required"|"submitted",line:string,q:string) {
  const f = form(side);
  set(f.getByLabelText("Package reference"),side==="required"?"REQ":"SENT");
  fireEvent.click(f.getByText("Add "+side+" line"));
  set(f.getByLabelText("Source line"),line);
  set(f.getByLabelText("Item key"),"controller");
  set(f.getByLabelText("Variant"),"C2");
  set(f.getByLabelText("Unit"),"ea");
  set(f.getByLabelText("Quantity"),q);
}
it("saves explicitly closed lists with exact code-point spans, not source copies or inferred quantities",()=>{
  const onSave = vi.fn();
  render(<ManifestEditor packet={packet} manifest={null} onSave={onSave}/>);
  fireEvent.click(screen.getByLabelText("Upload"));
  fill("required","4","6");
  fill("submitted","5","4");
  for (const side of ["required","submitted"]) {
    const box = form(side).getByLabelText("Complete list");
    expect(box).not.toBeChecked();
    fireEvent.click(box);
  }
  fireEvent.click(save());
  expect(onSave).toHaveBeenCalledOnce();
  const row = {line_key:"controller",variant:"C2",unit:"ea",scale:0,zero_permitted:false};
  const scope = {record:"Q47",revision:"R2",complete:true};
  expect(onSave.mock.calls[0][0]).toEqual({upload_slot:"submitted",
    required:{...scope,package_ref:"REQ",rows:[{...row,...span(3),quantity:"6"}]},
    submitted:{...scope,package_ref:"SENT",rows:[{...row,...span(4),quantity:"4"}]}});
});

it("refuses partial numbers, reused spans, unpermitted zero or a wrong upload token and preserves explicit unknown",()=>{
  const onSave = vi.fn();
  render(<ManifestEditor packet={packet} manifest={null} onSave={onSave}/>);
  fireEvent.click(screen.getByLabelText("Upload"));
  fill("required","4","6");
  fill("submitted","4","4");
  const sent = form("submitted");
  expect(save()).toBeDisabled();
  set(sent.getByLabelText("Source line"),"5");
  for(const q of ["4.","01","0","4.1","-1"]) {
    set(sent.getByLabelText("Quantity"),q);
    expect(save()).toBeDisabled();
  }
  set(sent.getByLabelText("Quantity"),"");
  set(sent.getByLabelText("Package reference"),"SEN");
  expect(save()).toBeDisabled();
  set(sent.getByLabelText("Package reference"),"SENT");
  fireEvent.click(save());
  expect(onSave.mock.calls[0][0].submitted).toMatchObject({complete:false,rows:[{quantity:null}]});
});
it("drops an unsaved package on a new mapping; needs all three witnesses",()=>{
  const props = {packet,manifest:null,onSave:vi.fn()};
  const {rerender} = render(<ManifestEditor {...props}/>);
  fill("required","4","6");
  rerender(<ManifestEditor {...props} packet={{...packet,receipt:"B"}}/>);
  expect(form("required").getByLabelText("Package reference")).toHaveValue("");
  rerender(<ManifestEditor {...props} packet={{...packet,receipt:"C",choices:null}}/>);
  expect(screen.queryByText("Save package review")).not.toBeInTheDocument();
});

it("does not borrow the physical span of another mapped observation",()=>{
  const choices = {...packet.choices!,picks:{...packet.choices!.picks,status:pick(4)}};
  render(<ManifestEditor packet={{...packet,choices}} manifest={null} onSave={vi.fn()}/>);
  fireEvent.click(screen.getByLabelText("Upload"));
  fill("required","4","6");
  fill("submitted","5","4");
  expect(save()).toBeDisabled();
});
it("keeps the literal unfinished quantity through a controller recheck of this mapping only",()=>{
  const draftRef:{current:ManifestDraft|null} = {current:null};
  const props = {packet,manifest:null,onSave:vi.fn(),draftRef};
  const first = render(<ManifestEditor {...props}/>);
  fill("required","4","6.");
  first.unmount();
  const next = render(<ManifestEditor {...props}/>);
  expect(form("required").getByLabelText("Quantity")).toHaveValue("6.");
  next.rerender(<ManifestEditor {...props} packet={{...packet,receipt:"other"}}/>);
  expect(form("required").queryByLabelText("Quantity")).not.toBeInTheDocument();
});
