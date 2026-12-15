// @vitest-environment node
import {afterEach,expect,it,vi} from "vitest";
import samples from "../../../fixtures/evaluation/decision-inspection-v1.json";
import {inspectLocal, type InspectionRequest} from "../../src/api/decisionInspection";
const now=Date.parse("2030-01-01T00:01:00Z");
const call=(input:InspectionRequest)=>inspectLocal("br_fixture",input,new AbortController().signal,now);
function respond(value:unknown,status=200){
  vi.stubGlobal("fetch",vi.fn().mockResolvedValue(new Response(JSON.stringify(value),{status})));
}
afterEach(()=>vi.unstubAllGlobals());
for(const [kind,pair] of Object.entries(samples)){
  const req=pair.request as InspectionRequest;
  it("validates shared fixture and first receipt: "+kind,async()=>{
    respond(pair.response); expect(await call(req)).toEqual(pair.response);
    expect(fetch).toHaveBeenCalledWith("/api/branches/br_fixture/inspect-decision",
      expect.objectContaining({method:"POST",cache:"no-store",body:JSON.stringify(req)}));
  });
  it.each([{version:2},{layer:"retrospective"},{question_code:"wrong"},{scope_digest:"secret"},
    {base_rev:0},{branch_id:"stale"},{target_id:"stale"},{expected_receipt:"0".repeat(64)},
    {purpose:"provider"},{check:"release"},{missing_fields:["free text"]},{limit:"additional"},
    {refs:[{...pair.response.refs[0],start:-1}]},{refs:[{...pair.response.refs[0],quote:"secret"}]},
    {refs:[{...pair.response.refs[0],role:"unknown"}]},{expires_at:"2030-01-01T00:01:00Z"}])(
      kind+" refuses %j",async patch=>{
        respond({...pair.response,...patch});
        await expect(call(req)).rejects.toThrow(/inspection/i);
  });
  it("never renews an expiry "+kind,async()=>{
    const {inspection_receipt,expires_at}=pair.response;
    respond({...pair.response,expires_at:"2030-01-01T00:05:10Z"});
    await expect(call({...req,prior:{inspection_receipt,expires_at}})).rejects.toThrow(/inspection/i);
  });
}
it("does not reflect a private error message",async()=>{
  respond({message:"DO NOT ECHO"},409);
  await expect(call(samples.private_case.request as InspectionRequest)).rejects.not.toThrow(/DO NOT ECHO/);
});

it("signals a stale parent without echoing its error, but keeps independent legacy checks when disabled",async()=>{
  const req=samples.private_case.request as InspectionRequest;
  respond({code:"inspection_unavailable",message:"SECRET"},409);
  await expect(call(req)).rejects.toMatchObject({status:409,code:"inspection_unavailable",body:{}});
  respond({code:"inspection_disabled",message:"SECRET"},409);
  await expect(call(req)).rejects.not.toHaveProperty("status");
});
