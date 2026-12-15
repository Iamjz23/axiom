import {
  conflictingIdentity, deriveReceipt, receiptSlots, type ReceiptChoices, type ReceiptPick,
  type ReceiptReport, type ReceiptSlot, type ReceiptSource, type ReceiptWindow,
} from "./caseReceipt";

export type ReviewStamp = {
  known_at: string | null;
  basis: "same_day_minute" | "unknown";
  applies?: "event" | "decision" | "unknown";
  effective_from?: string | null;
  effective_until?: string | null;
};
export type ReviewWindow = { as_of:string; slots:Partial<Record<ReceiptSlot,ReviewStamp>> };
export type ReviewLayer = "as_known" | "retrospective";
export type ReviewView = {
  layer:ReviewLayer; valid:boolean; report:ReceiptReport; visible:ReceiptSlot[]; issues:string[];
  // A local correlation check, never an authorization token or output field.
  includesRow:(slot:"requirements"|"contents",line:string)=>boolean;
  belongsTo:(sourceId:string,sha:string)=>boolean;
  matches:(source:ReceiptSource, choices:ReceiptChoices)=>boolean;
};
const clock = (s:unknown):s is string =>
  typeof s==="string" && s.length===5 && /^(?:[01]\d|2[0-3]):[0-5]\d$/.test(s);
const record = (x:unknown) => !!x && typeof x==="object" && !Array.isArray(x);
const keys = (x:object, fields:readonly string[]) => record(x) &&
  Object.keys(x).length===fields.length && fields.every(k=>Object.hasOwn(x,k));

function stampOK(role:ReceiptSlot, stamp:ReviewStamp | undefined) {
  if (!stamp || !keys(stamp,role==="rule"
    ? ["known_at","basis","applies","effective_from","effective_until"] : ["known_at","basis"])) return false;
  if (!(stamp.basis==="unknown" && stamp.known_at===null ||
        stamp.basis==="same_day_minute" && clock(stamp.known_at))) return false;
  if (role!=="rule") return true;
  const {applies,effective_from:from,effective_until:until} = stamp;
  return (applies==="event" || applies==="decision" || applies==="unknown") &&
    (from===null || clock(from)) && (until===null || clock(until)) && (!from || !until || from<until);
}

// The legacy adapter recognizes a leading event clock. Never use that
// event to infer availability; reject a time later than the reviewed stamp
// before handing the rest of a contradictory line to the identity parser.
function fits(line:string, known:string|null|undefined, deadline=false) {
  if (!known || /\b(?:\d{4}[-/]\d{1,2}[-/]\d{1,2}|\d{1,2}[-/]\d{1,2}[-/]\d{4})\b/.test(line) ||
      /\b(?:UTC|GMT|Z|[ECMP][SD]T|[ECMP]T|[AP]\.?M\.?)\b|[+\u2212-]\s*\d{2}:?\d{2}\b/i.test(line) ||
      /\b(?:Africa|America|Antarctica|Arctic|Asia|Atlantic|Australia|Europe|Indian|Pacific|Etc)\//i.test(line)) return false;
  // Start at a digit run boundary: retrying every suffix is quadratic on a long identifier.
  const stamps = line.match(/(?<!\d)\d+:\d+/g);
  if (!stamps) return true;
  if (stamps.length!==1 || !clock(stamps[0])) return false;
  // A policy cutoff ("by 16:00") may be in the future. It is not an event.
  if (deadline) return /(?<![\w:+-])\d\d:\d\d(?![\w:+-])/.test(line);
  return /^\s*\d\d:\d\d\s*\|/.test(line) && stamps[0]<=known;
}

/** A code-point index over one verified source. Only a complete selected
 * line can be read, never the surrounding text or a second occurrence. */
export function reviewedLines(source:ReceiptSource) {
  if (typeof source?.text!=="string" || !source.text.trim() || source.text.length>400000 ||
      source.text.includes("\0") || !/^[A-Za-z0-9_-]{1,64}$/.test(source.sourceId) ||
      !/^[a-f0-9]{64}$/.test(source.sourceSha256)) return null;
  const chars = Array.from(source.text);
  if (chars.length>200000) return null;
  const separator = (i:number)=>chars[i]==="\r" || chars[i]==="\n";
  return ({start,end}:Pick<ReceiptPick,"start"|"end">) => {
    if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start<0 || start>=end ||
        end>chars.length || start && !separator(start-1) || end<chars.length && !separator(end)) return null;
    const line = chars.slice(start,end).join("");
    return line.trim() && !/[\r\n]/.test(line) ? line : null;
  };
}

/** Do not give the legacy parser a later pick. It deliberately checks IDs
 * before recordedAt and normally returns *all* source lines. A temporary,
 * closed set of eligible whole lines avoids both channels. No new clocks,
 * IDs or values are inferred. All arithmetic still belongs to deriveReceipt. */
export function windowForReview(source:ReceiptSource, choices:ReceiptChoices,
    window:ReviewWindow, layer:ReviewLayer):ReviewView {
  const issues:string[] = [];
  function result(valid:boolean, report:ReceiptReport, visible:ReceiptSlot[]):ReviewView {
    const view:Omit<ReviewView,"includesRow"|"matches"|"belongsTo"> = {layer,valid,report:{...report,lines:[]},visible,issues:[...issues,...report.issues]};
    return Object.defineProperties(view,{
      includesRow:{value:(slot:"requirements"|"contents",line:string)=>
        valid && visible.includes(slot) && fits(line,window.slots[slot]?.known_at)},
      matches:{value:(s:ReceiptSource,c:ReceiptChoices)=>valid && source===s && choices===c},
      belongsTo:{value:(id:string,sha:string)=>valid && source.sourceId===id && source.sourceSha256===sha},
    }) as ReviewView;
  }
  const empty = () => deriveReceipt({...source,text:"No eligible observations"});
  const read = reviewedLines(source);
  const selected = receiptSlots.filter(k=>choices?.picks && Object.hasOwn(choices.picks,k));
  if (!read || !selected.length || !keys(choices.picks,selected) || choices.clock!=="same_day" ||
      !keys(window,["as_of","slots"]) || !clock(window.as_of) || !keys(window.slots,selected) ||
      !selected.every(k=>stampOK(k,window.slots[k])) ||
      !(layer==="as_known" || layer==="retrospective")) {
    issues.push("Verify one synchronized day and the availability of every linked line.");
    return result(false,empty(),[]);
  }

  // Legacy mappings may assign the same line two roles. Never allow an
  // earlier availability on one pick to disclose a later observation.
  if (new Set(selected.map(k=>choices.picks[k]?.start)).size!==selected.length) {
    issues.push("Link a separate source line for each reviewed role.");
    return result(false,empty(),[]);
  }
  const asOf = layer==="as_known" ? window.as_of : undefined;
  const recordedAt:NonNullable<ReceiptWindow["recordedAt"]> = {};
  const picks:ReceiptChoices["picks"] = {};
  const local = new Map<number,ReceiptPick>();
  let text = "", cursor = 0;
  for (const slot of selected) {
    const known = window.slots[slot]!.known_at;
    if (!known || asOf && known>asOf) continue;
    const pick = choices.picks[slot];
    const line = pick && read(pick);
    if (!line || !pick || !fits(line,known,slot==="deadline")) {
      issues.push("Check the complete "+slot+" line and its day.");
      continue;
    }
    let mapped = local.get(pick.start);
    if (!mapped) {
      mapped = {start:cursor,end:cursor+pick.end-pick.start,revision:pick.revision};
      local.set(pick.start,mapped);
      cursor = mapped.end+1;
      text += line+"\n";
    }
    picks[slot] = {...mapped,revision:pick.revision};
    recordedAt[slot] = known;
  }
  if (!text) return result(true,empty(),[]);
  const derive = () => deriveReceipt({...source,text:text.slice(0,-1)},{
    ...choices,picks,terms:picks.rule && picks.terms ? choices.terms : null,
    cutoff:picks.deadline ? choices.cutoff : null,inclusive:picks.deadline ? choices.inclusive : null,
  },{asOf,recordedAt});

  if (picks.rule) {
    const {applies,effective_from:from,effective_until:until} = window.slots.rule!;
    const at = applies==="decision" ? window.as_of : applies==="event" ? derive().approvalAt : null;
    if (!at || !from || at<from || until && at>=until) {
      delete picks.rule;
      issues.push("Verify that the rule was in effect at the relevant time.");
    }
  }
  const report = derive();
  const visible = receiptSlots.filter(slot=>{
    const pick = picks[slot];
    if (!pick || pick.revision!==choices.revision) return false;
    const line = report.lines.find(row=>row.start===pick.start);
    if (!line || conflictingIdentity(line.text,choices.record,choices.revision)) return false;
    switch(slot) {
      case "approval": return !!report.approvalAt;
      case "submitted": return !!report.submittedAt;
      case "receipt": return !!report.receiptAt;
      case "assigned": return !!report.assignedAt;
      case "edited": return !!report.entryAt;
      case "deadline": return !!report.cutoff;
      case "requested": return !!line.time;
      default: return true;
    }
  });
  return result(true,report,visible);
}
