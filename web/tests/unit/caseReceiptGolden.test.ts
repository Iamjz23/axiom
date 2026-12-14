import { describe, expect, it } from "vitest";
import { Q47 } from "../../../tests/e2e/q47";
import { readSelection } from "../../src/panels/useQuoteAttachment";
import { statusHandoff } from "../../src/domain/statusHandoff";
import { deriveReceipt, shiftReceipt, type ReceiptChoices } from "../../src/domain/caseReceipt";
import notices from "../../../fixtures/public/canadabuys-notices-v1.json";
import { canadaBuysNotice } from "../../src/domain/noticeClock";

describe("a source, not a title or an inferred workload",()=>{
  it("keeps the original first paste byte for byte, including punctuation and the actual receipt",()=>{
    expect(Q47).toHaveLength(1534);
    expect(new Blob([Q47]).size).toBe(1543); // E2E independently asserts the SHA-256 digest.
    expect(Q47.slice(857,1040)).toBe([
      "15:47 | Pricing queue | R2 assigned to lead.",
      "15:56 | Pricing lead | R2 approved.",
      "15:58 | Portal | R2 upload initiated.",
      "16:02 | Portal | R2 receipt #8732. Recorded late, not evaluated.",
    ].join("\n"));
  });

  it("returns code points from the source, even with CRLF, emoji, and a repeated group of lines",()=>{
    const copy=Q47.slice(857,1040);
    const source=("🧾 Copy: "+copy+"\n"+Q47).replaceAll("\n","\r\n");
    const area=document.createElement("textarea");
    area.value=source; // Native LF and UTF-16 offsets.
    const start=area.value.lastIndexOf(copy);
    area.setSelectionRange(start,start+copy.length);
    // 3 CRLFs within the prefix copy + its following CRLF, 9 before the
    // real assignment, one astral code point in place of two UTF-16 units.
    const sourceStart=start+4+9-1;
    expect(readSelection(source,area)).toEqual({
      start:sourceStart,end:sourceStart+copy.length+3,quote:copy.replaceAll("\n","\r\n"),
    });
    expect(readSelection(source+"changed",area)).toBeNull();
    area.setSelectionRange(1,8);
    expect(readSelection(source,area)).toBeNull(); // starts inside the astral glyph
  });
});

describe("synthetic implementation handoff, not proof of business approval",()=>{
  const scope="Scope | A | J3 | 2026-12-01T10:00:00Z | 2026-12-01T10:06:00Z";
  const pending="Status | A | J3 | 2026-12-01T10:06:00Z | Pending Sync Approval";
  const policy="Rule | Pending Sync Approval | Finance approver | Inspect hold | Confirm linked decision | No change | Discard draft";
  const check=(line=pending,rule=policy,identity=scope)=>statusHandoff(
    ["Status handoff | 1",identity,line,rule].join("\n"),
  );

  it("accepts refresh at decision time but not at the last edit, or after the decision",()=>{
    expect(check()).toMatchObject({kind:"matched",status:"Pending Sync Approval",
      owner:"Finance approver",next:"Inspect hold",expected:"Confirm linked decision",noGo:"No change",rollback:"Discard draft"});
    for(const at of ["09:59:59","10:00:00","10:06:01"]) {
      expect(check(pending.replace("10:06:00",at))).toMatchObject({kind:"withheld"});
    }
    expect(check(pending.replace("10:06:00","10:00:01"))).toMatchObject({kind:"matched"});
  });

  it("cannot guess authority from status alone or port it across an account or edit",()=>{
    expect(check(pending,policy.replace("Finance approver",""))).toMatchObject({kind:"withheld"});
    expect(check(pending,"")).toMatchObject({kind:"withheld"});
    expect(check(pending,policy.replace("Pending Sync Approval","Sync Conflict"))).toMatchObject({kind:"withheld"});
    expect(check(pending.replace("A | J3","B | J3"))).toMatchObject({kind:"withheld"});
    expect(check(pending.replace("J3","J30"))).toMatchObject({kind:"withheld"});
    const refreshed=pending.replace("10:06:00","10:04:00");
    expect(check(refreshed)).toMatchObject({kind:"matched"});
    expect(check(refreshed,policy,scope.replace("10:00:00","10:04:01"))).toMatchObject({kind:"withheld"});
    expect(statusHandoff(Q47)).toBeNull();
  });
});

// External, precomputed oracles. Only the operator's selections identify an
// event; the dependency graph must not supply missing timestamps or authority.
const record={text:Q47,sourceId:"synthetic-review",sourceSha256:"e5530a77ed8134d0ab16152df80c9f5a946b5b4a4fa73f9cf14df94f9dc20dda"};
const pick=(start:number,end:number,revision="R2")=>({start,end,revision});
const selected={
  requirements:pick(395,566), terms:pick(593,733), rule:pick(1204,1409),
  requested:pick(794,856), assigned:pick(857,901), approval:pick(902,937),
  submitted:pick(938,975), receipt:pick(976,1040), deadline:pick(1041,1203),
};
const inputs:ReceiptChoices={
  record:"Q47",revision:"R2",clock:"same_day",picks:selected,cutoff:"16:00",inclusive:true,
  terms:{price:1_900_000,net:1_600_000,freight:30_000,floor_bps:1500,currency:"CAD"},
};
const derive=(diff:Partial<ReceiptChoices>={})=>deriveReceipt(record,{...inputs,...diff});
const unknownOrConflict=["unknown","conflict"];

describe("revision-specific portal receipt, not promised delivery or work time",()=>{
  it("does not invent a finding, margin, or authority when the user only pasted text",()=>{
    expect(deriveReceipt(record)).toMatchObject({
      outcome:"unknown",minutesLate:null,assignmentGap:null,approval:"unknown",coverage:"unknown",margin:null,
    });
  });

  it("keeps requirements distinct from submitted contents; elapsed intervals are 82, 9, 2, 4 min",()=>{
    const actual=derive();
    expect(actual).toMatchObject({
      outcome:"late",minutesLate:2,approval:"confirmed",coverage:"unknown",approvalAt:"15:56",
      submittedAt:"15:58",receiptAt:"16:02",assignmentGap:82,reviewMinutes:9,handoffMinutes:2,
      transmissionMinutes:4,requiredAt:"15:54",margin:{cents:270_000,bps:1421,needsLead:true},
    });
    for(const [role,{start,end}] of Object.entries(selected)){
      expect(actual.lines,role).toContainEqual(expect.objectContaining({start,end,text:Q47.slice(start,end)}));
    }
    for(const absent of ["activeSeconds","savedSeconds","revenueCents","earnedCents","paid","awarded"]) {
      expect(actual).not.toHaveProperty(absent);
    }
    expect(derive({terms:null}).margin).toBeNull();
  });

  it("moves the clock only under explicit assumptions, without rewriting the receipt",()=>{
    const actual=derive();
    const original=structuredClone(actual);
    expect(shiftReceipt(actual,"approval",1)).toMatchObject({
      approvalAt:"15:55",submittedAt:"15:57",receiptAt:"16:01",outcome:"late",
    });
    expect(shiftReceipt(actual,"approval",2)).toMatchObject({
      approvalAt:"15:54",submittedAt:"15:56",receiptAt:"16:00",outcome:"on_time",
    });
    expect(shiftReceipt(actual,"entry",10)).toMatchObject({
      approvalAt:"15:56",submittedAt:"15:58",receiptAt:"16:02",outcome:"late",
    });
    expect(shiftReceipt(actual,"entry",862)).toBeNull(); // 14:21 minus 862 crosses midnight
    const {terms:_,...noEntry}=selected;
    expect(shiftReceipt(derive({picks:noEntry,terms:null}),"entry",10)).toBeNull();
    expect(actual).toEqual(original);
  });

  it("rejects the old green tick, R1 approval, mismatched release revision and missing permission",()=>{
    for(const approval of [pick(359,394,"R1"),pick(734,793,"R1"),pick(902,937,"R1")]){
      const result=derive({picks:{...selected,approval}});
      expect(unknownOrConflict).toContain(result.approval);
      expect(shiftReceipt(result,"approval",2)).toBeNull();
    }
    const {approval:_, ...rest}=selected;
    expect(derive({picks:rest}).approval).toBe("unknown");
    expect(unknownOrConflict).toContain(derive({picks:{...selected,receipt:pick(976,1040,"R1")}}).outcome);
  });

  it("will not backdate a later arrival or a late correction into the evidence available at decision time",()=>{
    const recordedAt={rule:"09:00",deadline:"09:00",receipt:"16:05"};
    for (const asOf of ["16:00","16:02","16:04"]) {
      const actual=deriveReceipt(record,inputs,{asOf,recordedAt});
      expect(unknownOrConflict).toContain(actual.outcome);
      expect(actual.minutesLate).toBeNull();
      expect(shiftReceipt(actual,"approval",2)).toBeNull();
    }
    expect(deriveReceipt(record,inputs,{asOf:"16:05",recordedAt})).toMatchObject({outcome:"late",minutesLate:2});
  });

  it("cannot substitute upload start for receipt; missing clock or deadline gives no tested deadline",()=>{
    const {receipt:_,...withoutReceipt}=selected;
    const {deadline:__,...withoutDeadline}=selected;
    for(const changed of [{picks:withoutReceipt},{picks:withoutDeadline},{clock:"unknown" as const},
      {cutoff:null},{cutoff:"16:00Z"},{cutoff:"24:00"},{picks:{...selected,receipt:pick(977,1040)}}]){
      const actual=derive(changed);
      expect(unknownOrConflict).toContain(actual.outcome);
      expect(actual.minutesLate).toBeNull();
      expect(shiftReceipt(actual,"approval",2)).toBeNull();
    }
    expect(derive({clock:"unknown"}).assignmentGap).toBeNull();
  });
});

const depotLines=[
  "11:30 | Duty supervisor | H8 V5 authorized.",
  "11:44 | Dispatcher | H8 V5 departure request.",
  "11:45 | Depot | H8 V5 received.",
  "Rule | H8 V5 must be received by 11:45 inclusive.",
  "11:46 | Duty supervisor | H8 V5 authorized.",
  "11:45:59 | Depot | H8 V5 received.",
  "11:45-03:00 | Depot | H8 V5 received.",
  "11:45Z | Depot | H8 V5 received.",
  "24:00 | Depot | H8 V5 received.",
  "12:60 | Depot | H8 V5 received.",
  "11:45 | Depot | H8 V4 received.",
  "11:45 | Depot | H80 V5 received.",
  "23:59 | Dispatcher | H8 V5 requested.",
  "00:02 | Dispatcher | H8 V5 assigned.",
  "Rule | H8 V5 must be received by 11:45 or at 12:05:00.",
  "Rule | H8 V5 must be received by 11:45 or at 12:05Z.",
  "Rule | H8 V5 must be received by 11:45 UTC.",
  "Rule | H8 V5 must be received by 11:45 +02:00.",
];
const depot=depotLines.join("\n");
const row=(n:number)=>{
  const start=depot.indexOf(depotLines[n]);
  return pick(start,start+depotLines[n].length,"V5");
};
const issued={text:depot,sourceId:"synthetic-depot",sourceSha256:"345f6fde25122ae1b1a6dd76edfe951f8203e1a0644b8c6d4d9c34d2f57430f5"};
const depotPicks={approval:row(0),submitted:row(1),receipt:row(2),deadline:row(3)};
const depotInput:ReceiptChoices={
  record:"H8",revision:"V5",clock:"same_day",cutoff:"11:45",inclusive:true,terms:null,picks:depotPicks,
};
const dispatch=(diff:Partial<ReceiptChoices>)=>deriveReceipt(issued,{...depotInput,...diff});

describe("different synthetic workflow and precision boundary",()=>{
  it.each([10,11])("refuses a relabeled older version or near-match ID at source index %i",n=>{
    expect(unknownOrConflict).toContain(dispatch({picks:{...depotPicks,receipt:row(n)}}).outcome);
  });

  it.each([14,15,16,17])("cannot cherry-pick one local HH:MM from an ambiguous deadline at index %i",n=>{
    const result=dispatch({picks:{...depotPicks,deadline:row(n)}});
    expect(unknownOrConflict,depotLines[n]).toContain(result.outcome);
    expect(result.requiredAt).toBeNull();
  });

  it("treats a tied receipt as on time only with an inclusive cutoff and keeps an after-action review separate",()=>{
    expect(dispatch({})).toMatchObject({outcome:"on_time",minutesLate:0});
    expect(unknownOrConflict).toContain(dispatch({inclusive:null}).outcome);
    expect(dispatch({inclusive:false}).outcome).not.toBe("on_time");
    const late=dispatch({picks:{...depotPicks,approval:row(4)}});
    expect(["after_submission","conflict"]).toContain(late.approval);
  });

  it("never rounds away seconds, a zone, or an invalid clock just because HH:MM looks right",()=>{
    for(const n of [5,6,7,8,9]){
      const receipt=dispatch({picks:{...depotPicks,receipt:row(n)}});
      expect(unknownOrConflict,depotLines[n]).toContain(receipt.outcome);
      expect(receipt.minutesLate).toBeNull();
    }
    expect(dispatch({picks:{...depotPicks,requested:row(12),assigned:row(13)}}).assignmentGap).toBeNull();
  });
});

describe("CanadaBuys metadata: deadlines only, never supplier performance",()=>{
  it("distinguishes a fixed-offset field from Ottawa daylight time without inventing a receipt or approval",()=>{
    expect(notices.licence.id).toBe("ca-ogl-lgo");
    expect(notices.rows).toHaveLength(8);
    const daylight:string[]=[];
    const labelledZero:string[]=[];
    for(const {fields} of notices.rows) {
      const result=canadaBuysNotice(fields);
      expect(result).toMatchObject({receipt:null,approval:null,price:null,jobs:null,label:fields.amendment_label});
      // Derive UTC independently of the fixture's expected answers.
      expect(result?.utc).toBe(new Date(fields.closes+"-05:00").toISOString().replace(".000Z","Z"));
      if(result?.secondsEarly===3600) daylight.push(result.ottawa);
      else expect(result?.secondsEarly).toBe(0);
      if(fields.amended && result?.label==="000") labelledZero.push(fields.notice_ref);
    }
    expect(daylight).toEqual(["2029-04-23T15:00:00-04:00","2046-04-16T16:00:00-04:00"]);
    expect(labelledZero).toHaveLength(3);
  });
  it("refuses a different clock convention or invalid calendar instead of applying a second offset",()=>{
    const {fields}=notices.rows[0];
    for(const closes of [fields.closes+"Z",fields.closes+"-05:00","2026-02-30T15:00:00","2026-12-29"]) {
      expect(canadaBuysNotice({...fields,closes})).toBeNull();
    }
  });
});
