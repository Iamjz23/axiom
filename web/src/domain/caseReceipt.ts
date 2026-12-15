/**
 * Private case timeline. The API checks SHA-256, grant, branch, revision and
 * receipt generation before this pure projection. Picks are operator testimony
 * about one source line, NOT NLP, approval rights, a workload, or a forecast.
 */
export const receiptSlots = [
  "requirements", "contents", "terms", "rule", "approval", "submitted",
  "receipt", "deadline", "requested", "assigned", "status", "edited",
] as const;
export type ReceiptSlot = typeof receiptSlots[number];
export type ReceiptPick = { start: number; end: number; revision: string };
export type ReceiptTerms = {
  price: number; net: number; freight: number; floor_bps: number; currency: "CAD" | "USD";
};
export type ReceiptChoices = {
  record: string; revision: string; clock: "same_day" | "unknown";
  picks: Partial<Record<ReceiptSlot, ReceiptPick>>;
  cutoff: string | null; inclusive: boolean | null; terms: ReceiptTerms | null;
};
export type ReceiptLine = {
  start: number; end: number; text: string;
  time: string | null; actor: string | null; fact: string;
};
export type ReceiptSource = { text: string; sourceId: string; sourceSha256: string };
export type ReceiptWindow = {
  asOf?: string;
  // Omitted on an event means contemporaneous, null means not known.
  recordedAt?: Partial<Record<ReceiptSlot, string | null>>;
};
type Outcome = "late" | "on_time" | "unknown" | "conflict";
export type ReceiptReport = {
  lines: ReceiptLine[]; issues: string[];
  outcome: Outcome; minutesLate: number | null;
  approval: "confirmed" | "unknown" | "conflict" | "after_submission";
  coverage: "unknown" | "attested" | "conflict";
  margin: { cents: number; bps: number; needsLead: boolean } | null;
  assignmentGap: number | null; reviewMinutes: number | null;
  handoffMinutes: number | null; transmissionMinutes: number | null;
  entryAt: string | null; assignedAt: string | null; approvalAt: string | null; submittedAt: string | null;
  receiptAt: string | null; requiredAt: string | null;
  cutoff: string | null; inclusive: boolean | null;
};

const clock = /^(?:[01][0-9]|2[0-3]):[0-5][0-9]$/;
const isClock = (s: unknown): s is string => typeof s === "string" && s.length === 5 && clock.test(s);
const minute = (s: string) => Number(s.slice(0,2))*60 + Number(s.slice(3));
const hhmm = (n: number) => String(Math.floor(n/60)).padStart(2,"0")+":"+String(n%60).padStart(2,"0");
const label = (s: unknown): s is string => typeof s === "string" && !!s.trim() && !s.includes("\0") && [...s].length <= 64;

// The same-day adapter accepts a single unzoned 24-hour minute clock.
// Reject competing clocks (including seconds/offsets), rather than silently
// truncating to the first HH:MM. The notice adapter is a separate contract.
function singleClock(text: string, expected: string) {
  const stamps = text.match(/\d{1,2}:\d{2}/g);
  return stamps?.length === 1 && stamps[0] === expected &&
    /(?<![\w:+-])\d{2}:\d{2}(?![\w:+-])/.test(text) &&
    !/\b(?:UTC|GMT|Z|[ECMP][SD]T|[ECMP]T|[AP]\.?M\.?)\b|[+\u2212-]\s*\d{2}:?\d{2}\b|\b[A-Za-z_]+\/[A-Za-z_]+\b/i.test(text);
}

function sourceLines(source: ReceiptSource): ReceiptLine[] | null {
  if (!source || typeof source.text !== "string" || !source.text.trim() || source.text.includes("\0") ||
      !/^[A-Za-z0-9_-]{1,64}$/.test(source.sourceId) || !/^[a-f0-9]{64}$/.test(source.sourceSha256) ||
      source.text.length > 400_000 || [...source.text].length > 200_000) return null;
  const lines: ReceiptLine[] = [];
  let cursor = 0;
  for (const [part] of source.text.matchAll(/[^\r\n]+|\r\n?|\n/g)) {
    const start = cursor;
    cursor += [...part].length; // Python's code points; preserve CRLF and repeated occurrences.
    if (!part.trim()) continue;
    const fields = part.split("|");
    const header = fields[0].trim();
    const event = fields.length >= 3 && !!fields[1].trim() && !!fields.slice(2).join("|").trim() && isClock(header);
    const actor = event ? fields[1].trim() : fields.length === 2 ? header : null;
    const fact = (event ? fields.slice(2).join("|") : fields.length === 2 ? fields[1] : part).trim();
    lines.push({start, end:cursor, text:part, time:event ? header : null, actor, fact});
  }
  return lines;
}

// Reject a conflicting ID in a known series, or a record/revision pair
// sharing only one half of the chosen identity. No name is inferred from
// an isolated word. Match actual IDs exactly, including case.
export function conflictingIdentity(text: string, record: string, revision: string): boolean {
  for (const identity of [record, revision]) {
    const family = /^([a-zA-Z]+)\d+$/.exec(identity)?.[1].toLowerCase();
    if (!family) continue;
    for (const [id,prefix] of text.matchAll(/(?<![\p{L}\p{N}_])([a-zA-Z]+)\d+(?![\p{L}\p{N}_])/gu)) {
      if (prefix.toLowerCase() === family && id !== identity) return true;
    }
  }
  // Anchor at token starts to avoid rescanning a long unbroken word.
  for (const [,left,right] of text.matchAll(/(?<![\p{L}\p{N}_-])([\p{L}\p{N}_-]+)\/([\p{L}\p{N}_-]+)/gu)) {
    if ((right === revision && left !== record) || (left === record && right !== revision)) return true;
  }
  return false;
}

function margin(terms: ReceiptTerms) {
  const {price, net, freight, floor_bps: floor, currency} = terms;
  if (![price,net,freight].every(n=>Number.isSafeInteger(n) && n>=0 && n<=1e12) ||
      !price || !Number.isInteger(floor) || floor<0 || floor>10_000 ||
      (currency!=="CAD" && currency!=="USD")) return null;
  const cents = price-net-freight;
  const scaled = BigInt(cents)*10_000n;
  const base = BigInt(price);
  // Compare exactly; the displayed basis points are rounded only afterwards.
  const rounded = (scaled + (scaled<0n ? -base : base)/2n)/base;
  const bps = Number(rounded);
  return Number.isSafeInteger(bps) ? {cents,bps,needsLead:scaled < base*BigInt(floor)} : null;
}

function empty(lines: ReceiptLine[]): ReceiptReport {
  return {
    lines, issues:[], outcome:"unknown", minutesLate:null, approval:"unknown", coverage:"unknown",
    margin:null, assignmentGap:null, reviewMinutes:null, handoffMinutes:null, transmissionMinutes:null,
    entryAt:null, assignedAt:null, approvalAt:null, submittedAt:null, receiptAt:null, requiredAt:null,
    cutoff:null, inclusive:null,
  };
}
const timedSlots: readonly ReceiptSlot[] = ["requested","assigned","approval","submitted","receipt","edited"];

export function deriveReceipt(source: ReceiptSource, choices?: ReceiptChoices | null, window: ReceiptWindow = {}): ReceiptReport {
  const lines = sourceLines(source);
  const report = empty(lines ?? []);
  if (!lines) {
    report.issues.push("Reopen the verified source before mapping this record.");
    return report;
  }
  if (!choices) return report;
  const {record, revision, picks, cutoff, inclusive, terms} = choices;
  if (!label(record) || !label(revision) || !picks || typeof picks !== "object" ||
      Array.isArray(picks) || Object.keys(picks).some(k=>!receiptSlots.includes(k as ReceiptSlot))) {
    report.issues.push("Choose one record and current revision before checking evidence.");
    return report;
  }
  const sameDay = choices.clock === "same_day";
  if (!sameDay) report.issues.push("Confirm one synchronized day before comparing times.");
  const asOf = window.asOf;
  if (asOf !== undefined && (!sameDay || !isClock(asOf))) {
    report.issues.push("The as-of time needs a shared day and HH:MM precision.");
    return report;
  }

  const bound: Partial<Record<ReceiptSlot,ReceiptLine>> = {};
  const conflicts = new Set<ReceiptSlot>();
  const dispute = (slot: ReceiptSlot, message: string) => {
    conflicts.add(slot);
    delete bound[slot];
    report.issues.push(message);
  };
  const byStart = new Map(lines.map(line=>[line.start,line]));
  for (const role of receiptSlots) {
    const pick = picks[role];
    if (!pick) continue;
    const line = byStart.get(pick.start);
    if (!line || pick.end !== line.end) {
      dispute(role, "Select a complete source line for " + role + ".");
      continue;
    }
    if (pick.revision !== revision) {
      report.issues.push("The " + role + " line is not linked to the current revision.");
      continue;
    }
    if (conflictingIdentity(line.text, record, revision)) {
      dispute(role, "Check a different record or revision on the " + role + " line.");
      continue;
    }
    if (timedSlots.includes(role) && !line.time) {
      report.issues.push("Choose an HH:MM | actor | event line for " + role + ".");
      continue;
    }
    if (line.time && !singleClock(line.text,line.time)) {
      dispute(role, "Check competing clocks or precision on the " + role + " line.");
      continue;
    }
    const recorded = window.recordedAt?.[role];
    if (recorded === null) {
      report.issues.push("The recording time for " + role + " is unknown.");
      continue;
    }
    if (recorded !== undefined && (!isClock(recorded) || (line.time && line.time > recorded))) {
      dispute(role, "Check the time this " + role + " evidence was recorded.");
      continue;
    }
    const knownAt = recorded ?? line.time;
    if (asOf && (!knownAt || knownAt > asOf)) {
      report.issues.push("No " + role + " evidence confirmed by the selected time.");
      continue;
    }
    bound[role] = line;
  }

  // A single stamp cannot prove two independent events, or both the
  // specification and its fulfilment. Never infer a missing counterpart.
  const distinct: ReceiptSlot[][] = [
    ["requested","assigned","approval","submitted","receipt","deadline"],
    ["contents","requirements"], ["contents","receipt"], ["terms","rule"],
  ];
  for (const roles of distinct) {
    const repeated = roles.filter(k=>bound[k] && roles.some(other=>k!==other && bound[k]===bound[other]));
    for (const k of repeated) dispute(k, "Link separate evidence for " + k + ".");
  }
  if (conflicts.has("requirements") || conflicts.has("contents")) report.coverage = "conflict";
  else if (bound.requirements && bound.contents) report.coverage = "attested";
  if (terms) {
    report.margin = bound.terms && bound.rule ? margin(terms) : null;
    if (!report.margin) report.issues.push("Link the price terms and threshold rule, and check the amounts.");
  }
  if (!sameDay) return report;

  const time = (slot: ReceiptSlot) => bound[slot]?.time ?? null;
  const gap = (a: ReceiptSlot, b: ReceiptSlot) => {
    const start = time(a), end = time(b);
    if (!start || !end) return null;
    if (start <= end) return minute(end)-minute(start);
    report.issues.push("Check event order and clock basis for " + a + " and " + b + ".");
    return null;
  };
  // A timed amounts row may be the linked terms entry. Never recover a
  // disputed explicit entry from an unrelated or more convenient timestamp.
  report.entryAt = picks.edited ? time("edited") : time("terms");
  report.assignedAt = time("assigned");
  report.approvalAt = time("approval");
  report.submittedAt = time("submitted");
  report.receiptAt = time("receipt");
  report.assignmentGap = gap("requested","assigned");
  report.reviewMinutes = gap("assigned","approval");
  report.handoffMinutes = gap("approval","submitted");
  report.transmissionMinutes = gap("submitted","receipt");

  const {approvalAt,submittedAt,receiptAt,handoffMinutes,transmissionMinutes} = report;
  if (conflicts.has("approval") || conflicts.has("submitted")) report.approval = "conflict";
  else if (approvalAt && submittedAt) {
    if (approvalAt > submittedAt) report.approval = "after_submission";
    else if (report.entryAt && report.entryAt > approvalAt) report.approval = "conflict";
    else if (approvalAt < submittedAt) report.approval = "confirmed";
    else report.issues.push("The same minute does not prove approval before submission.");
  }

  if (bound.deadline && isClock(cutoff)) {
    // Confirmed cutoff must be visible at minute precision in the chosen
    // evidence, not one of several clocks or a truncated zone/seconds value.
    if (!singleClock(bound.deadline.text,cutoff)) {
      dispute("deadline","Select an unambiguous cutoff matching the deadline line.");
    } else if (typeof inclusive === "boolean") {
      report.cutoff = cutoff;
      report.inclusive = inclusive;
    }
  }

  if (conflicts.has("receipt") || conflicts.has("deadline") ||
      (submittedAt && receiptAt && submittedAt > receiptAt)) {
    report.outcome = "conflict";
  } else if (receiptAt && report.cutoff !== null && report.inclusive !== null) {
    const delta = minute(receiptAt)-minute(report.cutoff);
    report.minutesLate = Math.max(0,delta);
    report.outcome = delta>0 || (delta===0 && !report.inclusive) ? "late" : "on_time";
    if (report.approval === "confirmed" && handoffMinutes !== null && transmissionMinutes !== null) {
      const latest = minute(report.cutoff)-(report.inclusive ? 0 : 1)-handoffMinutes-transmissionMinutes;
      if (latest >= 0) report.requiredAt = hhmm(latest);
    }
  }
  return report;
}

/** Only change clock readings, never lift a gate or infer a labor saving.
 * Entry-only changes leave the fixed assignment and downstream events alone.
 * Approval shifts assume observed handoff/transfer intervals do not change.
 */
export function shiftReceipt(report: ReceiptReport, axis: "approval" | "entry", earlierMinutes: number) {
  const {approvalAt,submittedAt,receiptAt,assignedAt,entryAt,cutoff,inclusive} = report;
  if (report.approval !== "confirmed" || report.requiredAt === null ||
      report.outcome === "unknown" || report.outcome === "conflict" ||
      !approvalAt || !submittedAt || !receiptAt || !cutoff || inclusive===null ||
      (axis!=="entry" && axis!=="approval") || !Number.isInteger(earlierMinutes) ||
      earlierMinutes < 0 || earlierMinutes >= 1440) return null;
  const shift = axis==="entry" ? 0 : earlierMinutes;
  const approval = minute(approvalAt)-shift;
  if (approval < 0 || (assignedAt && approval < minute(assignedAt)) ||
      (entryAt && approval < minute(entryAt)) ||
      (axis==="entry" && (!assignedAt || !entryAt || entryAt>assignedAt || earlierMinutes>minute(entryAt)))) return null;
  const received = minute(receiptAt)-shift;
  const outcome: Outcome = received < minute(cutoff) || (inclusive && received===minute(cutoff))
    ? "on_time" : "late";
  return {approvalAt:hhmm(approval),submittedAt:hhmm(minute(submittedAt)-shift),receiptAt:hhmm(received),outcome};
}
