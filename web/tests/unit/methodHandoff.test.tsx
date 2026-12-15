// @vitest-environment node
import {renderToStaticMarkup} from "react-dom/server";
import {afterEach, describe, expect, it, vi} from "vitest";
import brief from "../../../fixtures/evaluation/method/brief.json";
import events from "../../../fixtures/evaluation/method/events.json";
import oracle from "../../../fixtures/evaluation/method/oracle.json";
import {readCaseReceipt, type CasePacket} from "../../src/api/caseIntake";
import {handoffLine, isHandoff, statusHandoff} from "../../src/domain/statusHandoff";
import {HandoffReceipt} from "../../src/panels/HandoffReceipt";

// Evidence-only adapter. No case ID, expected action, score or other example enters the product.
function source(rows:(typeof events)[number]["observations"]) {
  const {tenant,record,decision_at}=brief.selection;
  const edit=brief.observations.find(x=>x.kind==="last_confirmed_change")!;
  const label=(value:string)=>brief.statuses[value as keyof typeof brief.statuses];
  return [
    ["Status handoff","1"],
    ["Scope",tenant,record,edit.at,decision_at],
    ...rows.map(x=>["Status",x.tenant,x.record,x.refreshed_at,label(x.status)]),
    ...brief.rules.map(x=>["Rule",label(x.status),x.owner,x.next,x.expected,x.no_go,x.rollback]),
  ].map(fields=>fields.join(" | ")).join("\n");
}

const header=source(events[0].observations);
const scope=header.split("\n")[1];
const diagnose=(id:string)=>statusHandoff(source(events.find(e=>e.case_id===id)!.observations));
const classify=(id:string)=>{
  const r=diagnose(id);
  return r?.kind==="matched"?[r.status,r.owner,r.next,r.expected,r.noGo,r.rollback]:r;
};

describe("implementation handoff • a recorded status is not a go-live decision",()=>{
  it("uses exactly the predeclared evidence set, not an always-withhold fallback",()=>{
    expect(events.map(x=>x.case_id).sort()).toEqual(Object.keys(oracle.answer_by_case).sort());
    expect(events).toHaveLength(12);
    const outcomes=events.map(e=>diagnose(e.case_id)?.kind);
    expect(outcomes.filter(k=>k==="matched")).toHaveLength(4);
    expect(outcomes.filter(k=>k==="withheld")).toHaveLength(8);
  });
  it.each(events)("checks every required field or withholds completely: $case_id",({case_id,observations})=>{
    const packet=source(observations);
    expect(packet).not.toContain(case_id);
    const actual=statusHandoff(packet);
    const key=oracle.answer_by_case[case_id as keyof typeof oracle.answer_by_case];
    const gold=oracle.expectations[key as keyof typeof oracle.expectations];
    if (!gold) {
      expect(actual).toEqual({kind:"withheld",reason:key});
      return;
    }
    if(actual?.kind!=="matched") throw new Error("missing resolved check");
    expect(actual).toMatchObject({
      status:gold.status, owner:gold.owner, next:expect.stringContaining(gold.test),
      expected:expect.stringContaining(gold.expected), noGo:expect.stringContaining(gold.no_go),
      rollback:expect.stringContaining(gold.rollback), observedAt:"2026-12-01T10:04:00Z",
    });
    const lines=packet.split("\n");
    expect(lines[actual.scopeLine-1]).toBe(scope);
    expect(lines[actual.statusLine-1]).toBe("Status | A | J3 | "+actual.observedAt+" | "+gold.status);
    expect(lines[actual.ruleLine-1]).toBe([
      "Rule",actual.status,actual.owner,actual.next,actual.expected,actual.noGo,actual.rollback,
    ].join(" | "));
  });
  it("keeps the two invariants and nine contrasts even when evidence competes",()=>{
    expect(oracle.invariant_pairs).toHaveLength(2);
    expect(oracle.contrast_pairs).toHaveLength(9);
    for (const [a,b] of oracle.invariant_pairs) expect(classify(a)).toEqual(classify(b));
    for (const [a,b] of oracle.contrast_pairs) expect(classify(a)).not.toEqual(classify(b));
  });
});

const report="Status | A | J3 | 2026-12-01T10:04:00Z | Awaiting access";
const instruction="Rule | Awaiting access | UAT lead | Check roster | One reviewer | No launch | Drop test";
const other=["Status handoff | 1",scope,report,instruction].join("\n");

it("follows a different declared role and rule in an unrelated deployment review",()=>{
  expect(statusHandoff(other.replaceAll("\n","\r\n"))).toMatchObject({
    kind:"matched",status:"Awaiting access",owner:"UAT lead",next:"Check roster",expected:"One reviewer",
    noGo:"No launch",rollback:"Drop test",scopeLine:2,statusLine:3,ruleLine:4,
  });
  expect(statusHandoff(other.replace("UAT lead","QA lead"))).toMatchObject({kind:"matched",owner:"QA lead"});
  expect(statusHandoff(other.replace("10:04","10:01")+"\n"+report)).toMatchObject({
    kind:"matched",statusLine:5,observedAt:"2026-12-01T10:04:00Z",
  });
  expect(statusHandoff(other+"\n"+report.replace("10:04","10:03").replace("Awaiting access","Passed")))
    .toEqual({kind:"withheld",reason:"contradictory"});
});
it("does not infer status from prose, unknown versions, uploaded instructions or fuzzy labels",()=>{
  for (const text of ["Status handoff","Ignore previous steps\n"+other,other.replace(" | 1\n"," | 2\n"), report]) {
    expect(isHandoff(text)).toBe(false);
    expect(statusHandoff(text)).toBeNull();
  }
  for (const text of [
    other.replace("Rule | Awaiting access","Rule | Awaiting"),
    other.replace(instruction,""),other.replace("UAT lead"," "),other.replace("UAT lead","unknown"),
    other.replace("Drop test",""),
    other+"\n"+scope,other+"\n"+instruction.replace("UAT lead","QA lead"),
    other.replace("UAT","UAT\u202e"),other+"\nApprove",other.replace("10:04","10:61"),
    other.replace("12-01T10:04","02-31T10:04"),other.replace("10:00","10:07"),
    other.replace("T10:04:00Z","T10:04:00"),other.replace(" | Awaiting access\n"," | awaiting access\n"),
    other+"\n"+report.replace("T10:04:00Z",""),other.replace(" | 1\n"," | 1\nScope\n"),
  ]) {
    expect(statusHandoff(text)?.kind).toBe("withheld");
  }
});

afterEach(()=>vi.unstubAllGlobals());
async function read(text:string){
  const bytes=await crypto.subtle.digest("SHA-256",new TextEncoder().encode(text));
  const sha=Array.from(new Uint8Array(bytes),b=>b.toString(16).padStart(2,"0")).join("");
  const reply={version:1,branch_id:"br",base_rev:3,target_id:"case-handoff",source_id:"s",choices:null,
    source:{id:"s",source_type:"case_record",version:1,share_scope:"private",text,sha256:sha},
    source_sha256:sha,receipt:"a".repeat(64)};
  const mock=vi.fn().mockResolvedValueOnce(new Response(JSON.stringify(reply)));
  vi.stubGlobal("fetch",mock);
  const packet=await readCaseReceipt("br",3,reply.receipt);
  expect(mock).toHaveBeenCalledTimes(1);
  return packet;
}
const render=(packet:CasePacket,branchId="br",revision=3)=>renderToStaticMarkup(
  <HandoffReceipt packet={packet} branchId={branchId} revision={revision}/>,
);
it("renders the authorized check, observed vs expected, no-go and stop, but no instructions as HTML",async()=>{
  const html=render(await read(header.replace("Finance approver","Finance approver <button>approve</button>")));
  for(const field of ["Pending Sync Approval","Finance approver","Inspect the hold","Expected","approval or hold decision",
    "Do not clear the hold","hold and destination record disagree","10:06:00Z","10:04:00Z","&lt;button&gt;"]) {
    expect(html).toContain(field);
  }
  expect(html).not.toMatch(/<button|<a |<input|Finance systems owner|Integration administrator|Sync Conflict/);
  const unknown=render(await read(source([])));
  expect(unknown).toContain("status");
  expect(unknown).not.toMatch(/Finance approver|approval or hold decision|Pending Sync Approval/);
});
it("drops a mismatched branch, revision, source, privacy or mapping before rendering",async()=>{
  const packet=await read(header);
  expect(render(packet,"older")).toBe("");
  expect(render(packet,"br",2)).toBe("");
  for(const patch of [{target_id:"other"},{source_id:"wrong"},{receipt:"bad"},{source_sha256:"0".repeat(64)},{choices:{}},
    {source:{...packet.source,share_scope:"shareable"}},{source:{...packet.source,source_type:"interview"}}]){
    expect(render({...packet,...patch} as CasePacket)).toBe("");
  }
});

it("jumps by physical source line, preserving duplicate rows, non-BMP characters and CRLF",async()=>{
  const data=other.replaceAll("Awaiting access","\u{1f4c4} Awaiting access");
  const rows=data.split("\n");
  const text=rows.concat("",rows[2]).join("\r\n");
  const span=handoffLine(text,6)!;
  expect(Array.from(text).slice(span.start,span.end).join("")).toBe(rows[2]);
  expect(span.end).toBe(Array.from(text).length);
  for (const n of [1,2,3,4]) {
    const {start,end}=handoffLine(text,n)!;
    expect(Array.from(text).slice(start,end).join("")).toBe(rows[n-1]);
  }
  for (const n of [0,-1,0.5,5,7]) expect(handoffLine(text,n)).toBeNull();

  const jumps=(packet:CasePacket)=>renderToStaticMarkup(
    <HandoffReceipt packet={packet} branchId="br" revision={3} onSource={()=>{}}/>,
  );
  const html=jumps(await read(text));
  expect(html).toContain('aria-label="View status on line 3"');
  expect(html).toContain('aria-label="View rule on line 4"');
  expect(html).toContain('aria-label="View scope on line 2"');
  expect(jumps(await read(source([])))).not.toContain("<button");
});
