import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { bikeApi } from "../../src/api/bikePractice";
import type { BikeSession } from "../../src/domain/bikePractice";
import { useBikePractice as bike } from "../../src/state/bikePractice";

const scope = vi.hoisted(() => ({
  board: {blueprintId:"work", branchId:"first", practiceBranchId:"first", rev:0, studioMeta:{practice:"ap-practice/1"}},
  ap: {blueprintId:"work", branchId:"first", stage:"review"},
}));
vi.mock("../../src/state/blueprint", () => ({useBlueprint:{getState:()=>scope.board}}));
vi.mock("../../src/state/apPractice", () => ({useAPPractice:{getState:()=>scope.ap}}));

const witnesses = (["B1","B2","B3","B4","B5"] as const).map(id=>({id,label:id,quote:id}));
const start: BikeSession = {
  stage:"predict",prediction:null,review:null,revision:null,witnesses:witnesses.slice(0,2),
  blueprintId:"work",branchId:"first",baseRev:0,decisionId:"e".repeat(64),evidenceRevision:"a".repeat(64),
};
const reveal: BikeSession = {...start,stage:"reveal",prediction:"technician",witnesses};
beforeEach(()=>{scope.board.branchId="first"; scope.ap.stage="review";});
afterEach(()=>{bike.getState().close();vi.restoreAllMocks();});

it("never requests a case on a child or before the invoice review",async()=>{
  const server=vi.spyOn(bikeApi,"resume").mockResolvedValue(start);
  scope.ap.stage="predict";
  await bike.getState().resume("work");
  scope.ap.stage="review";scope.board.branchId="child";
  await bike.getState().resume("work");
  expect(server).not.toHaveBeenCalled();
  expect(bike.getState().stage).toBe("idle");
});

it.each(["close","branch","reload"])("drops a late answer after %s",async(kind)=>{
  let release!:(s:BikeSession)=>void;
  vi.spyOn(bikeApi,"resume").mockResolvedValue(start);
  await bike.getState().resume("work");
  vi.spyOn(bikeApi,"predict").mockImplementation(()=>new Promise(resolve=>{release=resolve;}));
  const pending=bike.getState().predict("technician");
  expect(bike.getState().session).toBeNull();
  if(kind==="branch") scope.board.branchId="child";
  if(kind==="close") bike.getState().close();
  if(kind==="reload") await bike.getState().resume("work");
  release(reveal);await pending;
  expect(bike.getState().session).toEqual(kind==="reload"?start:null);
});

it.each([
  {...reveal,evidenceRevision:"f".repeat(64)}, {...reveal,decisionId:"f".repeat(64)},
  {...reveal,prediction:"inspector" as const}, {...reveal,witnesses:[{...witnesses[0],quote:"changed"},...witnesses.slice(1)]},
])("drops an inconsistent reveal instead of showing its witnesses",async(response)=>{
  vi.spyOn(bikeApi,"resume").mockResolvedValue(start);
  await bike.getState().resume("work");
  vi.spyOn(bikeApi,"predict").mockResolvedValue(response);
  await bike.getState().predict("technician");
  expect(bike.getState()).toMatchObject({stage:"error",session:null});
});
