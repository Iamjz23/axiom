// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { BikePrediction, BikeRevisionCard, BikeReview } from "../../src/panels/BikePractice";
import { bikeWitness, type BikeExcerpt, type BikeSession, type BikeWitness } from "../../src/domain/bikePractice";
import { useBikePractice } from "../../src/state/bikePractice";

vi.mock("../../src/domain/bikePractice",async(importOriginal)=>({
  ...await importOriginal<typeof import("../../src/domain/bikePractice")>(), bikeWitness:vi.fn(),
}));
const byId=(id:string)=>document.getElementById("bike-"+id)!;
const click=(id:string)=>fireEvent.click(byId(id));
const witnesses=(["B1","B2","B3","B4","B5"] as const).map(id=>({id,label:"Exhibit "+id,quote:"Record "+id}));
const initial:BikeSession={
  stage:"predict",prediction:null,revision:null,review:null,blueprintId:"p",branchId:"b",baseRev:0,decisionId:"d",evidenceRevision:"e",
  witnesses:witnesses.slice(0,2),
};
const answered:BikeSession={...initial,stage:"review",prediction:"technician",witnesses,
  revision:{cause:"inspector",check:"reservation_log",intervention:"inspector_30",authority:"inspector",flip:"inspector_available"},
  review:{ordinal:4,status:"supported",finding:"Review finding",next_check:"Review check",authority:"Review authority",
    flip:"Review reversal",unsafe:false,relations:[],graphFingerprint:"x",policyRevision:"y",runnerVersion:"axiom-replay/8",
    engineVersion:"routed-week/3"}};
afterEach(()=>{cleanup();vi.resetAllMocks();useBikePractice.getState().close();});

it("lets the first two records speak before prediction, without requesting the model",()=>{
  const predict=vi.fn();
  render(<BikePrediction witnesses={initial.witnesses} predict={predict}/>);
  expect(screen.getAllByRole("radio")).toHaveLength(4);
  expect(document.body.textContent).toContain("Record B2");
  expect(document.body.textContent).not.toMatch(/Record B3|390|330|360|completed|supported/i);
  expect(document.querySelector("input:checked")).toBeNull();
  click("predict");
  click("prediction-technician");
  expect(predict).not.toHaveBeenCalled();
  click("predict");
  expect(predict).toHaveBeenCalledExactlyOnceWith("technician");
  expect(bikeWitness).not.toHaveBeenCalled();
});

it("reveals records but no verdict, does not guess or submit a missing decision, and allows backtracking",()=>{
  const submit=vi.fn();
  render(<BikeRevisionCard prediction="technician" witnesses={witnesses} submit={submit}/>);
  expect(document.body.textContent).toContain("Record B4");
  expect(document.querySelector("[data-support]")).toBeNull();
  click("cause-technician"); click("next"); click("prev");
  expect((byId("cause-technician") as HTMLInputElement).checked).toBe(true);
  click("cause-inspector"); click("next");
  for(const id of ["check-reservation_log","intervention-inspector_30","authority-inspector"]) {
    expect(document.querySelector("input:checked")).toBeNull();
    click(id);click("next");
  }
  click("submit");
  expect(submit).not.toHaveBeenCalled();
  click("flip-inspector_available");click("submit");
  expect(submit).toHaveBeenCalledExactlyOnceWith(answered.revision);
  expect(bikeWitness).not.toHaveBeenCalled();
});

it("withholds malformed evidence rather than skipping or inventing a missing record",()=>{
  const rows:BikeExcerpt[]=[...witnesses.slice(0,3),witnesses[2],witnesses[4]];
  render(<BikeRevisionCard prediction="technician" witnesses={rows} submit={vi.fn()}/>);
  expect(screen.getByRole("alert")).toBeTruthy();
  expect(document.body.textContent).not.toContain("Record B3");
  expect(screen.queryAllByRole("radio")).toHaveLength(0);
});

it("does not invent arithmetic or surface feedback when replay cannot be bound to the review",async()=>{
  useBikePractice.setState({session:answered,stage:"review"});
  vi.mocked(bikeWitness).mockResolvedValue(null);
  render(<BikeReview session={answered}/>);
  await screen.findByRole("alert");
  expect(byId("witness")).toBeNull();
  expect(document.body.textContent).not.toContain("Review finding");
});

it("drops a numerical reply after session replacement",async()=>{
  useBikePractice.setState({session:answered,stage:"review"});
  vi.mocked(bikeWitness).mockImplementation(async()=>{
    useBikePractice.getState().close();
    return {} as BikeWitness;
  });
  render(<BikeReview session={answered}/>);
  await vi.waitFor(()=>expect(useBikePractice.getState().session).toBeNull());
  expect(byId("witness")).toBeNull();
  expect(document.body.textContent).not.toContain("Review finding");
});
