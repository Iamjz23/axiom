// @vitest-environment node
import {afterEach, beforeEach, expect, it, vi} from "vitest";
import {createPrivateCase, readCaseReceipt, saveCaseReceipt} from "../../src/api/caseIntake";

const text=" Test \u{1f4c4} \r\n09:31 | received\n";
const sha="91b492ab672f1ae838281a667d843299c38c90c0b9d6e48f02a5362586cd4993";
const form={title:"Example",text,command_id:"a".repeat(32)};
const identity={
  blueprint:{id:"private",title:"Example",mode:"workflow"}, branch_id:"branch",rev:0,
  target_id:"case-handoff",source_id:"record",source_sha256:sha,
};
const packet={
  version:1,branch_id:identity.branch_id,base_rev:0,target_id:identity.target_id,source_id:"record",
  source_sha256:sha,receipt:"c".repeat(64), choices:null,
  source:{id:"record",source_type:"case_record",version:1,share_scope:"private",text,sha256:sha},
};
let send: ReturnType<typeof vi.fn>;
beforeEach(()=>{
  send=vi.fn();
  vi.stubGlobal("fetch",send);
});
afterEach(()=>vi.unstubAllGlobals());
const reply=(x:unknown)=>send.mockResolvedValueOnce(new Response(JSON.stringify(x)));

it("uses a single idempotent command, with every original byte",async()=>{
  reply(identity);
  expect(await createPrivateCase(form)).toEqual(identity);
  expect(send).toHaveBeenCalledTimes(1);
  expect(send.mock.calls[0][0]).toBe("/api/case-intake");
  expect(JSON.parse(send.mock.calls[0][1].body)).toEqual(form);
});
it("refuses a stale receipt, foreign project, wrong permission or altered source bytes",async()=>{
  for(const patch of [
    {branch_id:"other"},{base_rev:1},{version:true},{receipt:"a".repeat(64)},
    {source:{...packet.source,id:"foreign"}},{source:{...packet.source,text:text.trim()}},
    {source:{...packet.source,share_scope:"shareable"}},{source_sha256:"d".repeat(64)},
  ]) {
    reply({...packet,...patch});
    await expect(readCaseReceipt("branch",0,packet.receipt)).rejects.toThrow();
  }
  reply({...identity,source_sha256:"0".repeat(64)});
  await expect(createPrivateCase(form)).rejects.toThrow();
});
it("upserts only mapping choices, never source text, with the exact receipt from the preceding read",async()=>{
  reply(packet);
  const state=await readCaseReceipt("branch",0);
  reply(packet);
  await saveCaseReceipt(state,null);
  const [url,options]=send.mock.calls[1];
  expect(url).toBe("/api/branches/branch/case-receipt");
  expect(options.method).toBe("PUT");
  expect(JSON.parse(options.body)).toEqual({
    version:1,base_rev:0,source_id:"record",source_sha256:sha,expected_receipt:packet.receipt,choices:null,
  });
});
