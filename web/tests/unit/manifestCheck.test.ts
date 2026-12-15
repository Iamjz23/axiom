import { describe, expect, it } from "vitest";
import { deriveReceipt, type ReceiptChoices, type ReceiptSlot } from "../../src/domain/caseReceipt";
import { windowForReview, type ReviewWindow } from "../../src/domain/knowledgeWindow";
import type { ManifestRow, ReviewManifest } from "../../src/domain/manifestCheck";

import { reconcileManifest } from "../../src/domain/manifestCheck";

function fixture() {
  const source = {sourceId:"s",sourceSha256:"a".repeat(64),
    text:["🌐 Q47/R2 requirements REQUEST","Q47/R2 20 L","Q47/R2 6 C2","Q47/R2 contents SENT",
      "Q47/R2 20 L","Q47/R2 4 C2","15:58 | desk | Q47/R2 uploaded SENT"].join("\r\n")};
  const lines = deriveReceipt(source).lines;
  const span = (i:number)=>({start:lines[i].start,end:lines[i].end});
  const choices:ReceiptChoices = {record:"Q47",revision:"R2",clock:"same_day",cutoff:null,inclusive:null,
    picks:{},terms:null};
  const window:ReviewWindow = {as_of:"16:00",slots:{}};
  for (const [key,n] of Object.entries({requirements:0,contents:3,submitted:6})) {
    const slot = key as ReceiptSlot;
    choices.picks[slot] = {...span(n),revision:"R2"};
    window.slots[slot] = {known_at:"15:58",basis:"same_day_minute"};
  }
  const row = (n:number,line_key:string,variant:string,quantity:string):ManifestRow =>
    ({...span(n),line_key,variant,quantity,scale:0,unit:"ea",zero_permitted:false});
  const scope = {record:"Q47",revision:"R2",complete:true};
  const manifest:ReviewManifest = {upload_slot:"submitted",
    required:{...scope,package_ref:"REQUEST",rows:[row(1,"light","L","20"),row(2,"controller","C2","6")]},
    submitted:{...scope,package_ref:"SENT",rows:[row(4,"light","L","20"),row(5,"controller","C2","4")]}};
  const view = ()=>windowForReview(source,choices,window,"as_known");
  const compare = ()=>reconcileManifest(source,choices,manifest,view());
  return {source,choices,window,manifest,view,compare,req:manifest.required.rows,sent:manifest.submitted.rows};
}
describe("C14 • item reconciliation, not document linkage",()=>{
  it("keeps the exact two-controller shortfall next to its actual obligation and submitted line",()=>{
    const f = fixture();
    expect(f.view().report.coverage).toBe("attested");
    expect(f.compare()).toMatchObject({state:"mismatch",unresolved:0,rows:[
      {status:"equal"},{required:f.req[1],submitted:f.sent[1],status:"short",difference:"2"}]});
    f.sent[0].quantity = null;
    expect(f.compare()).toMatchObject({state:"mismatch",unresolved:1});
    f.sent[1].quantity = "6";
    expect(f.compare().state).toBe("unknown");
    f.sent[0].quantity = "20";
    f.sent.reverse();
    expect(f.compare().state).toBe("matched");
    f.manifest.required.complete = false;
    expect(f.compare().state).toBe("unknown");
  });
  it("distinguishes closed-list absence, an incomplete extract, wrong variants and empty evidence",()=>{
    const f = fixture();
    f.sent[1].quantity = "6";
    f.sent[1].variant = "C1";
    expect(f.compare()).toMatchObject({state:"mismatch",rows:[
      {status:"equal"},{status:"missing",variant:"C2"},{status:"unexpected",variant:"C1"}]});
    f.sent.pop();
    f.manifest.submitted.complete = false;
    expect(f.compare()).toMatchObject({state:"unknown",unresolved:1,rows:[{status:"equal"},{status:"incomparable"}]});
    f.req.length = f.sent.length = 0;
    f.manifest.submitted.complete = true;
    expect(f.compare().state).not.toBe("matched");
  });
  it("will not compare mixed units or merge unreviewed split lines",()=>{
    const f = fixture();
    f.sent[1].unit = "box";
    expect(f.compare().state).toBe("unsupported");
    f.sent[1] = {...f.sent[1],line_key:"light",variant:"L",unit:"ea"};
    expect(f.compare().state).toBe("conflict");
  });
  it("refuses stale revision, wrong upload tokens, hidden headers, duplicate spans and partial lines",()=>{
    const f = fixture();
    f.manifest.submitted.revision = "R1";
    expect(f.compare().state).toBe("conflict");
    f.manifest.submitted.revision = "R2";
    f.source.text += "extra";
    expect(f.compare().state).not.toBe("matched");
    f.choices.picks.submitted!.end += 5;
    expect(f.compare().state).toBe("conflict");
    f.source.text = f.source.text.slice(0,-5);
    f.choices.picks.submitted!.end -= 5;
    f.sent[1] = {...f.req[1]};
    expect(f.compare().state).toBe("conflict");
    f.sent[1].end--;
    expect(f.compare().state).toBe("conflict");
    f.window.slots.contents!.known_at = "16:01";
    const unknown = f.compare();
    expect(unknown).toMatchObject({state:"unknown",rows:[]});
    f.manifest.submitted.revision = "X77";
    f.sent[0].quantity = "oops";
    expect(f.compare()).toEqual(unknown);
  });
  it("does not reuse a physical line with a different known-at time",()=>{
    const f = fixture();
    const {start,end} = f.sent[1];
    f.sent[1].quantity = "6";
    f.choices.picks.status = {start,end,revision:"R2"};
    f.window.slots.status = {known_at:"16:05",basis:"same_day_minute"};
    expect(f.compare().state).toBe("conflict");
    expect(f.compare().rows).toEqual([]);
  });
  it.each(["16:03","16:03:00","16:03Z","2026-12-16T16:03:00Z","15:58 UTC","16:03-05:00",
      "15:58 | desk | UTC","15:58 | 11:00","24:75","3:14","15:58 | desk | America/Toronto"])
    ("withholds a future or unsupported item clock %j before identity checks",stamp=>{
    const f = fixture();
    const line = stamp+" | desk | Q47/R2 6 C2";
    const old = "Q47/R2 4 C2";
    const delta = line.length-old.length;
    f.source.text = f.source.text.replace(old,line);
    f.sent[1].end += delta;
    f.sent[1].quantity = "6";
    f.choices.picks.submitted!.start += delta;
    f.choices.picks.submitted!.end += delta;
    expect(f.compare()).toMatchObject({state:"unknown",rows:[]});
    f.source.text = f.source.text.replace(stamp+" | desk | Q47",stamp+" | desk | Q99");
    expect(f.compare()).toMatchObject({state:"unknown",rows:[]});
  });
  it("compares scaled BigInts across declared precision; zero requires permission",()=>{
    const f = fixture();
    Object.assign(f.req[1],{scale:9,quantity:"999999999999999999999999999999.000000001"});
    Object.assign(f.sent[1],{scale:0,quantity:"999999999999999999999999999999"});
    expect(f.compare().rows[1]).toMatchObject({status:"short",difference:"0.000000001"});
    f.sent[1].quantity = "0";
    expect(f.compare().state).toBe("unsupported");
    f.sent[1].zero_permitted = true;
    expect(f.compare().state).toBe("mismatch");
    f.req[1].quantity = "0.000";
    f.req[1].zero_permitted = true;
    expect(f.compare().state).toBe("matched");
  });
  it.each(["0","-0","-1","01","1.1","2e2","6 ","Infinity"," 1","1".repeat(31)])
    ("refuses invalid or unpermitted whole quantity %j",quantity=>{
      const f = fixture();
      f.sent[1].quantity = quantity;
      expect(f.compare().state).toBe("unsupported");
    });
  it("does not combine checked lines from one source with a second source",()=>{
    const f = fixture();
    expect(reconcileManifest({...f.source,sourceId:"s2"},f.choices,f.manifest,f.view()).state).toBe("conflict");
  });
});
