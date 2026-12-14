import { describe, expect, it } from "vitest";
import { Q47 } from "../../../tests/e2e/q47";
import { deriveReceipt, shiftReceipt, type ReceiptChoices, type ReceiptSlot } from "../../src/domain/caseReceipt";

const source = {text: Q47, sourceId:"case-1", sourceSha256:"e5530a77ed8134d0ab16152df80c9f5a946b5b4a4fa73f9cf14df94f9dc20dda"};
const lines = Q47.split("\n");
function pick(n:number, revision="R2") {
  const start=Q47.indexOf(lines[n]);
  return { start, end:start+lines[n].length, revision };
}
const picks = {requirements:pick(4),terms:pick(6),requested:pick(8),assigned:pick(9),approval:pick(10),
  submitted:pick(11),receipt:pick(12),deadline:pick(13),rule:pick(14)};
const terms = {price:1_900_000,net:1_600_000,freight:30_000,currency:"CAD" as const,floor_bps:1500};
const original:ReceiptChoices={record:"Q47",revision:"R2",clock:"same_day",cutoff:"16:00",inclusive:true,picks,terms};
const get=(diff:Partial<ReceiptChoices>={})=>deriveReceipt(source,{...original,...diff});

describe("explicit same-day handoff evidence",()=>{
  it("requires operator mapping, binds entire Unicode lines, and preserves dot and newline forms",()=>{
    const txt="\u{1F9FE}\r\n  \r11:20 | Dispatch | Opened\n\nEnd.";
    const r=deriveReceipt({...source,text:txt});
    expect(r.lines.map(x=>[x.start,x.end,x.time])).toEqual([[0,1,null],[6,31,"11:20"],[33,37,null]]);
    expect(r.outcome).toBe("unknown");
    expect(deriveReceipt({...source,sourceSha256:"no"},original)).toMatchObject({outcome:"unknown",lines:[]});
    expect(get({picks:{...picks,receipt:{...pick(12),end:pick(12).end-1}}}).minutesLate).toBeNull();
  });
  it("computes the current receipt without promoting requirements to sent contents, permission or cash",()=>{
    const r=get();
    expect(r).toMatchObject({outcome:"late",minutesLate:2,coverage:"unknown",approval:"confirmed",
      assignmentGap:82,reviewMinutes:9,handoffMinutes:2,transmissionMinutes:4,requiredAt:"15:54"});
    expect(get({picks:{...picks,contents:pick(4)}}).coverage).toBe("conflict");
    expect(get({picks:{...picks,approval:pick(3)}}).approval).not.toBe("confirmed");
    expect(get({picks:{...picks,approval:pick(7)}}).approval).not.toBe("confirmed");
    expect(get({picks:{...picks,receipt:pick(11)}}).outcome).toBe("conflict");
    expect(get({revision:"R1"}).outcome).toBe("unknown");
    expect(get({cutoff:"16:30"}).outcome).not.toBe("on_time");
    expect(get({clock:"unknown"})).toMatchObject({minutesLate:null,assignmentGap:null});
  });
  it("a later receipt or later-recorded evidence cannot be used in an earlier decision",()=>{
    const at=(asOf:string,recordedAt:Partial<Record<ReceiptSlot,string|null>>={deadline:"09:00"})=>
      deriveReceipt(source,original,{asOf,recordedAt});
    expect(at("15:55")).toMatchObject({approvalAt:null,receiptAt:null,outcome:"unknown"});
    expect(at("16:02").outcome).toBe("late");
    expect(at("16:02",{deadline:"09:00",receipt:"16:04"}).outcome).toBe("unknown");
    expect(at("16:02",{deadline:null}).outcome).toBe("unknown");
    expect(at("16:02",{deadline:"09:00",receipt:"15:55"}).outcome).not.toBe("late");
  });
  it("does not shift an unsupported entry across midnight and rejects conflicting clocks",()=>{
    const entryBeforeMidnight=14*60+21;
    expect(shiftReceipt(get(),"entry",entryBeforeMidnight+1)).toBeNull();
    const {terms:_, ...rest}=picks;
    expect(shiftReceipt(get({picks:rest}),"entry",2)).toBeNull();
    expect(shiftReceipt(get({picks:{...rest,edited:pick(5)}}),"entry",2)?.receiptAt).toBe("16:02");
    for (const suffix of [" UTC", " +0200", " or 16:00:05", " EDT", " / 01:15Z", ":35"]) {
      const text="16:01 | Receiver | Arrived\nDeadline | by 16:00"+suffix;
      const result=deriveReceipt({...source,text},{...original,picks:{
        receipt:{start:0,end:text.indexOf("\n"),revision:"R2"},
        deadline:{start:text.indexOf("\n")+1,end:text.length,revision:"R2"},
      }});
      expect(result.minutesLate,suffix).toBeNull();
    }
  });
  it("integer comparison happens before display rounding, requires a positive price and linked rule",()=>{
    const margin=(freight:number)=>get({terms:{...terms,freight}}).margin;
    expect(margin(30000)).toMatchObject({cents:270000,bps:1421,needsLead:true});
    expect(margin(15000)).toMatchObject({bps:1500,needsLead:false});
    expect(margin(15001)).toMatchObject({bps:1500,needsLead:true});
    expect(get({terms:{...terms,price:0}}).margin).toBeNull();
    expect(get({picks:{...picks,rule:pick(14,"R1")}}).margin).toBeNull();
    expect(get({terms:{...terms,price:1_000_000_000_000,net:850_000_000_000,freight:1}}).margin)
      .toMatchObject({bps:1500,needsLead:true});
  });
  it("keeps approval and transmission assumptions separate; never crosses assignment or rewrites evidence",()=>{
    const r=get();
    expect(shiftReceipt(r,"approval",2)).toMatchObject({approvalAt:"15:54",submittedAt:"15:56",receiptAt:"16:00",outcome:"on_time"});
    expect(shiftReceipt(r,"approval",1)?.outcome).toBe("late");
    expect(shiftReceipt(r,"entry",13)).toMatchObject({outcome:"late",receiptAt:"16:02"});
    expect(shiftReceipt(r,"approval",10)).toBeNull();
    expect(shiftReceipt(get({clock:"unknown"}),"approval",2)).toBeNull();
    expect(shiftReceipt(get({picks:{...picks,approval:pick(12)}}),"approval",2)).toBeNull();
    expect(get()).toEqual(r);
  });
});
