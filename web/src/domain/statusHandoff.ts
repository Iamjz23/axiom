/**
 * A declared, versioned status table, not natural-language interpretation.
 * Its single Scope governs all Rule rows; Status rows carry their own identity.
 * References are 1-based source lines in the original private case. No I/O.
 */
type Reason = "format" | "identity" | "missing" | "precision" | "stale" | "future" |
  "contradictory" | "rule";
type Match = {
  kind: "matched"; status: string; observedAt: string; cutoff: string;
  owner: string; next: string; expected: string; noGo: string; rollback: string;
  scopeLine: number; statusLine: number; ruleLine: number;
};
type Handoff = Match | {kind: "withheld"; reason: Reason};

export function isHandoff(text: string) {
  return /^Status handoff \| 1(?:\r?\n|$)/.test(text);
}

/** Resolve only on a local source jump; offsets are Unicode code points, not
 * DOM UTF-16 units or normalized LF. Never search for a repeated line's text. */
export function handoffLine(text: string, line: number) {
  if (!Number.isSafeInteger(line) || line<1) return null;
  const lines = text.split("\n",line);
  const body = lines[line-1]?.replace(/\r$/,"");
  if (!body) return null;
  const start = lines.slice(0,-1).reduce((n,part)=>n+Array.from(part).length+1,0);
  return {start,end:start+Array.from(body).length};
}

function instant(s: string) {
  // UTC to a second only. No timezone guesses or rollover of impossible dates.
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/.test(s)) return false;
  const time = Date.parse(s);
  return Number.isFinite(time) && new Date(time).toISOString() === s.slice(0,-1)+".000Z";
}

const withheld = (reason: Reason): Handoff => ({kind:"withheld", reason});
const missing = (s: string) => /^(?:|\?|[-–—]|unknown|none|n\/a|tbd)$/i.test(s);
const identifier = (s: string) => /^[\p{L}\p{N}_.:-]{1,64}$/u.test(s) && !missing(s);

export function statusHandoff(text: string): Handoff | null {
  if (!isHandoff(text)) return null;
  const lines = text.split(/\r?\n/);
  if (text.length > 400_000 || lines.length > 512) return withheld("format");
  const rows: {line:number; fields:string[]}[] = [];
  for (let i=1; i<lines.length; i++) {
    const line = lines[i];
    if (!line) continue;
    if (/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(line) || line.length > 4096) return withheld("format");
    const fields = line.split("|").map(x=>x.trim());
    const [tag] = fields;
    if (!((tag==="Scope" || tag==="Status") && fields.length===5 || tag==="Rule" && fields.length===7)
        || fields.some(x=>x.length>512)) return withheld("format");
    rows.push({line:i+1,fields});
  }
  const scopes = rows.filter(row=>row.fields[0]==="Scope");
  if (scopes.length!==1) return withheld("format");
  const [,account,record,changed,cutoff] = scopes[0].fields;
  if (!identifier(account) || !identifier(record)) return withheld("format");
  if (!instant(changed) || !instant(cutoff) || changed>cutoff) return withheld("precision");

  const observations = rows.filter(row=>row.fields[0]==="Status");
  if (!observations.length) return withheld("missing");
  const relevant = observations.filter(({fields:f})=>f[1]===account && f[2]===record);
  if (!relevant.length) return withheld("identity");
  if (relevant.some(row=>!instant(row.fields[3]))) return withheld("precision");
  // Canonical UTC instants can be compared directly. Never pick the newest
  // when *different* reports are in scope, even if their timestamps differ.
  const current = relevant.filter(({fields:f})=>f[3]>changed && f[3]<=cutoff);
  if (!current.length) {
    if (relevant.every(row=>row.fields[3]<=changed)) return withheld("stale");
    if (relevant.every(row=>row.fields[3]>cutoff)) return withheld("future");
    return withheld("missing");
  }
  const status = current[0].fields[4];
  if (current.some(row=>missing(row.fields[4]))) return withheld("missing");
  if (current.some(row=>row.fields[4]!==status)) return withheld("contradictory");
  const observation = current.reduce((a,b)=>a.fields[3]>=b.fields[3]?a:b);

  const rules = rows.filter(({fields:f})=>f[0]==="Rule" && f[1]===status);
  if (rules.length!==1 || rules[0].fields.slice(2).some(missing)) return withheld("rule");
  const [,,owner,next,expected,noGo,rollback] = rules[0].fields;
  return {
    kind:"matched", status, observedAt:observation.fields[3], cutoff,
    owner, next, expected, noGo, rollback,
    scopeLine:scopes[0].line, statusLine:observation.line, ruleLine:rules[0].line,
  };
}
