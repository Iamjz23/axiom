// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { TransferAttestation } from "../../src/panels/TransferAttestation";
import { attestTransfer } from "../../src/api/transferQualification";
import type { FieldEnrolment, FieldTransfer } from "../../src/domain/fieldRecords";

vi.mock("../../src/api/transferQualification", () => ({attestTransfer: vi.fn()}));
const person = {
  id:"private-person",cohort_id:"c",role:"learner",participant_label:"private-learner",
  synthetic:false,consent:"granted",eligibility:"eligible",events:[],learning_id:"private-learner",
} as unknown as FieldEnrolment;
const transfer:FieldTransfer = {
  id:"private-row",enrolment_id:person.id,current:true,attempted_at:"2026-11-11",
  transfer_case_key:"private-key",result:"passed",counts_as_transfer:true,
  qualification:{version:"transfer/2",first_day_id:"private-day",assessment_id:"private-grade",attested:false,assessed:false,
    passed:false,reasons:[],status:"unqualified"},
};
const overview = {transfers:[transfer],enrolments:[person]};
const grade = transfer.qualification!;
const byId = (id:string)=>document.getElementById("transfer-"+id)!;
const field = (id:string,value:string)=>fireEvent.change(byId(id),{target:{value}});
const fields = ["unseen","blind_to_method","independent","real_evidence"];
function fill() {
  field("attest-record","1");
  field("assessor-ref","observer-79");
  for (const id of fields) field(id,"yes");
}
afterEach(()=>{cleanup();vi.resetAllMocks();});

it("requires an explicit answer to every question, never transforms unknown into a yes or a no",async()=>{
  const refresh=vi.fn();
  vi.mocked(attestTransfer).mockResolvedValue({...grade,attested:true});
  render(<TransferAttestation overview={overview} recorder="recorder-2" onChange={refresh}/>);
  expect(document.querySelector("#transfer-assessor-ref")).toBeNull();
  field("attest-record","1");
  expect(byId("assessor-ref").getAttribute("type")).toBe("password");
  expect(document.body.textContent).not.toContain("private-");
  for (const id of fields) expect((byId(id) as HTMLSelectElement).value).toBe("");
  field("assessor-ref","observer-79");
  field("unseen","yes");
  field("independent","no");
  field("blind_to_method","unknown");
  fireEvent.click(byId("attest-submit"));
  expect(attestTransfer).not.toHaveBeenCalled();
  field("real_evidence","yes");
  fireEvent.click(byId("attest-submit"));
  await waitFor(()=>expect(refresh).toHaveBeenCalledOnce());
  expect(attestTransfer).toHaveBeenCalledExactlyOnceWith(transfer.id,{
    first_day_id:grade.first_day_id,assessment_id:grade.assessment_id,assessor_ref:"observer-79",unseen:true,
    independent:false,blind_to_method:null,real_evidence:true,
  });
  expect(JSON.stringify(refresh.mock.calls)).not.toMatch(/observer-79|private-|passed/i);
  expect(document.body.textContent).not.toMatch(/observer-79|private-/);
});

it("omits withdrawn, synthetic, ungraded, already attested and replaced returns",()=>{
  const show=(p:FieldEnrolment,t:FieldTransfer)=><TransferAttestation
    overview={{enrolments:[p],transfers:[t]}} recorder="field-agent" onChange={vi.fn()}/>;
  const {rerender}=render(show(person,transfer));
  for(const t of [{...transfer,current:false},{...transfer,qualification:undefined},
    {...transfer,qualification:{...grade,first_day_id:null}},
    {...transfer,qualification:{...grade,assessment_id:null}},{...transfer,qualification:{...grade,attested:true}}]) {
    rerender(show(person,t));
    expect(document.querySelector("#transfer-attest-record")).toBeNull();
  }
  for(const p of [{...person,synthetic:true},{...person,consent:"declined" as const},
    {...person,events:[{id:"a",kind:"withdrew",note:"",recorded_at:""}]}]) {
    rerender(show(p,transfer));
    expect(document.querySelector("#transfer-attest-record")).toBeNull();
  }
});

it("drops earlier answers when the current grade changes; masks failure text and blocks accidental repeats",async()=>{
  const refresh=vi.fn();
  const {rerender}=render(<TransferAttestation overview={overview} recorder="recorder" onChange={refresh}/>);
  fill();
  for (const invalid of ["ab","a b","field@example.test","a".repeat(65)]) {
    field("assessor-ref",invalid);
    fireEvent.click(byId("attest-submit"));
  }
  expect(attestTransfer).not.toHaveBeenCalled();
  const replacement={...transfer,qualification:{...grade,assessment_id:"current-grade"}};
  rerender(<TransferAttestation overview={{...overview,transfers:[replacement]}} recorder="recorder" onChange={refresh}/>);
  expect(document.querySelector("#transfer-attest-submit")).toBeNull();
  fill();
  vi.mocked(attestTransfer).mockRejectedValue(new Error("private-grader-79"));
  fireEvent.click(byId("attest-submit"));
  fireEvent.click(byId("attest-submit"));
  expect((await screen.findByRole("alert")).textContent).not.toContain("private-");
  expect(attestTransfer).toHaveBeenCalledOnce();
  expect(refresh).not.toHaveBeenCalled();
  expect((byId("assessor-ref") as HTMLInputElement).value).toBe("");
});
