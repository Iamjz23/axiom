import { describe, expect, it } from "vitest";
import { deriveReceipt, type ReceiptChoices, type ReceiptSlot } from "../../src/domain/caseReceipt";
import type { ReviewLayer, ReviewWindow } from "../../src/domain/knowledgeWindow";

import { windowForReview } from "../../src/domain/knowledgeWindow";

function fixture(future = "16:02 | portal | Q47/R2 received", approval = "15:56 | lead | Q47/R2 approved") {
  const source = {sourceId:"source",sourceSha256:"a".repeat(64),
    text:[approval,future,"15:58 | desk | Q47/R2 uploaded","By 16:00","Price terms","Policy","15:00 | desk | edited"].join("\r\n")};
  const lines = deriveReceipt(source).lines;
  const choices:ReceiptChoices = {record:"Q47", revision:"R2",clock:"same_day",picks:{},
    cutoff:"16:00",inclusive:true,terms:{price:1900000,net:1600000,freight:30000,currency:"CAD",floor_bps:1500}};
  const window:ReviewWindow = {as_of:"16:00",slots:{}};
  const slots:ReceiptSlot[] = ["approval","receipt","submitted","deadline","terms","rule","edited"];
  slots.forEach((slot,i) => {
    const {start,end} = lines[i];
    choices.picks[slot] = {start,end,revision:"R2"};
    const known_at = ["16:05","16:02","15:58","13:00","13:00","14:00","15:00"][i];
    window.slots[slot] = {known_at,basis:"same_day_minute",...(slot==="rule"
      ? {applies:"decision" as const,effective_from:"14:00",effective_until:null} : {})};
  });
  return {source,choices,window};
}

function review({source,choices,window}=fixture(),layer:ReviewLayer="as_known") {
  return windowForReview(source,choices,window,layer);
}
describe("C13 • evidence available to the original decision",()=>{
  it("withholds late records before parsing, including identity, clocks and diagnostic side effects",()=>{
    const now = review();
    expect(now.valid).toBe(true);
    expect(now.report).toMatchObject({approvalAt:null,receiptAt:null,
      submittedAt:"15:58",outcome:"unknown",minutesLate:null,requiredAt:null,lines:[]});
    expect(now.visible).not.toContain("approval");
    expect(now.visible).not.toContain("receipt");
    const wrong = fixture("nonsense Q99/R1 | 01:01:04 UTC","15:56 | Q99 | R9 bad");
    wrong.choices.picks.receipt!.revision = "R9";
    expect(review(wrong)).toEqual(now);
    expect(review(fixture(),"retrospective").report).toMatchObject({
      approvalAt:"15:56",receiptAt:"16:02",outcome:"late",minutesLate:2,requiredAt:"15:54"});
  });

  it("does not leak a contradictory future event through identity warnings or visible revision choices",()=>{
    const f = fixture();
    f.window.slots.receipt!.known_at = "15:59";
    const other = fixture("16:02 | portal | Q92/R5 conflicting IDs");
    other.window.slots.receipt!.known_at = "15:59";
    expect(review(other)).toEqual(review(f));
    const malformed = fixture(undefined,"15:56 | lead | Q92/R5 approval");
    expect(review(malformed,"retrospective").visible).not.toContain("approval");
  });
  it("future edits do not change a visible timed terms entry",()=>{
    const withEdit = fixture();
    withEdit.source.text = withEdit.source.text.replace("Price terms","14:00|d|fee");
    withEdit.window.slots.terms!.known_at = "14:30";
    withEdit.window.slots.edited!.known_at = "16:05";
    const without = structuredClone(withEdit);
    delete without.window.slots.edited;
    delete without.choices.picks.edited;
    expect(review(withEdit)).toEqual(review(without));
    expect(review(withEdit).report.entryAt).toBe("14:00");
  });
  it.each(["16:03:00","16:03Z","2026-12-16T16:03:00Z","15:58 | desk | UTC","24:55","15:58 | desk | 15:59"])
    ("excludes an unsupported status observation %j from the contrary choices",stamp=>{
      const f = fixture();
      const start = f.source.text.length+1;
      f.source.text += "\n"+stamp+" | desk | status";
      f.choices.picks.status = {start,end:f.source.text.length,revision:"R2"};
      f.window.slots.status = {known_at:"15:59",basis:"same_day_minute"};
      expect(review(f).visible).not.toContain("status");
      expect(review(f).report.cutoff).toBe("16:00");
      expect(review(f).report.margin?.needsLead).toBe(true);
    });
  it("handles a maximum-length numeric status line without inventing a clock",()=>{
    const f = fixture();
    f.source.text = "9".repeat(200000);
    f.choices.picks = {status:{start:0,end:200000,revision:"R2"}};
    f.window.slots = {status:{known_at:"13:00",basis:"same_day_minute"}};
    expect(review(f).visible).toEqual(["status"]);
    expect(review(f).report.outcome).toBe("unknown");
  });
  it("refuses a historical mapping that relabels later approval as an earlier status on the same line",()=>{
    const f = fixture();
    f.choices.picks.status = {...f.choices.picks.approval!};
    f.window.slots.status = {known_at:"15:56",basis:"same_day_minute"};
    expect(review(f)).toMatchObject({valid:false,visible:[],report:{approvalAt:null,lines:[]}});
    f.window.slots.status.known_at = "16:05";
    expect(review(f,"retrospective").valid).toBe(false);
  });
  it("accepts exact cutoff acquisition; unknown remains distinct from a contemporaneous stamp",()=>{
    const f = fixture();
    f.window.slots.approval!.known_at = "16:00";
    expect(review(f).report.approval).toBe("confirmed");
    f.window.slots.approval = {known_at:null,basis:"unknown"};
    expect(review(f,"retrospective").report.approvalAt).toBeNull();
    expect(review(f).report.approvalAt).toBeNull();
    f.window.slots.receipt!.known_at = "15:58";
    expect(review(f).report.receiptAt).toBeNull();
  });

  it("requires exactly the selected slots, including rule evidence and explicit nulls",()=>{
    const f = fixture();
    delete f.window.slots.rule;
    expect(review(f).valid).toBe(false);
    const stale = fixture();
    stale.window.slots.status = {known_at:null,basis:"unknown"};
    expect(review(stale).valid).toBe(false);
    const implicit = fixture();
    Reflect.deleteProperty(implicit.window.slots.terms!,"known_at");
    expect(review(implicit).valid).toBe(false);
  });
  it.each(["24:00","16:00:00","3:15","2026-12-15","16:00Z","16:00\n",""])
    ("refuses unsupported acquisition %j",stamp=>{
      const f = fixture();
      f.window.slots.deadline!.known_at = stamp;
      expect(review(f).valid).toBe(false);
      expect(review(f).report.cutoff).toBeNull();
    });
  it("refuses a missing shared day and a zoned or multi-day comparison",()=>{
    const f = fixture();
    f.choices.clock = "unknown";
    expect(review(f).valid).toBe(false);
    expect(review(fixture("16:02 | portal | UTC Q47/R2"),"retrospective").report.receiptAt).toBeNull();
    expect(review(fixture("16:02 | portal | 2026-12-16 Q47/R2"),"retrospective").report.receiptAt).toBeNull();
    expect(review(fixture("00:02 | portal | Q47/R2"),"retrospective").report.outcome).not.toBe("on_time");
  });
  it("does not treat early announcement as effective authority; uses [from, until)",()=>{
    const f = fixture();
    const rule = f.window.slots.rule!;
    expect(review(f).report.margin?.needsLead).toBe(true);
    rule.effective_from = "16:01";
    expect(review(f).report.margin).toBeNull();
    rule.effective_from = "16:00";
    expect(review(f).report.margin?.needsLead).toBe(true);
    rule.effective_until = "16:01";
    rule.applies = "event";
    expect(review(f,"retrospective").report.margin).toBeNull();
    rule.effective_from = "15:56";
    expect(review(f,"retrospective").report.margin?.needsLead).toBe(true);
    rule.effective_until = "15:56";
    expect(review(f,"retrospective").report.margin).toBeNull();
    rule.effective_until = null;
    rule.applies = "unknown";
    expect(review(f).report.margin).toBeNull();
  });
});
