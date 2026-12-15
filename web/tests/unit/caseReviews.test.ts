// @vitest-environment node
import {it, expect, vi, afterEach} from "vitest";
import type { CasePacket } from "../../src/api/caseIntake";
import {readReview} from "../../src/api/caseReviews";
// Independent digest of ["case-review-receipt/1","local_review",policy,mapping,null,fields].
const packet={version:1,base_rev:0,branch_id:"br",target_id:"case-handoff",source_id:"s",source_sha256:"a".repeat(64),
  receipt:"b".repeat(64), source:{text:"private"},choices:{picks:{receipt:{start:0,end:7}}}} as CasePacket;
const body={version:1,purpose:"local_review",blueprint_id:"bp",branch_id:"br",target_id:"case-handoff",base_rev:0,
  source_id:"s",source_sha256:packet.source_sha256,policy_binding:"c".repeat(64),mapping_receipt:packet.receipt,
  review_head:null,window:null,prediction:null,revision:null,manifest:null,receipt:"ccdf0a55107f89fb930e84aff6773c17dec1786a27a990b3a59f41a92fecef8c"};
function respond(patch:object,status=200){
  vi.stubGlobal("fetch",vi.fn().mockResolvedValue(new Response(JSON.stringify({...body,...patch}),{status})));
}
afterEach(()=>vi.unstubAllGlobals());
it("checks the composite receipt and no-cache parent precondition",async()=>{
  respond({});
  expect(await readReview("bp",packet,null)).toEqual(body);
  expect(fetch).toHaveBeenCalledWith(expect.stringContaining("expected_parent="),expect.objectContaining({cache:"no-store"}));
});
it.each([{purpose:"print"},{base_rev:1},{target_id:"diff"},{branch_id:"diff"},{source_id:"diff"},
  {source_sha256:"f".repeat(64)},{mapping_receipt:"f".repeat(64)},{review_head:"f".repeat(64)},{blueprint_id:"wrong"},
  {version:2},{policy_binding:"a".repeat(64)},{receipt:"d".repeat(64)},{window:{as_of:"15:00"}},{extra:"secret"}])
("refuses a mixed review scope or unexpected fields: %j",async patch=>{
  respond(patch); await expect(readReview("bp",packet)).rejects.toThrow(/review/i);
});
it("never reflects sensitive errors",async()=>{
  respond({message:"DO NOT ECHO"},409);
  await expect(readReview("bp",packet)).rejects.not.toThrow(/DO NOT ECHO/);
});
