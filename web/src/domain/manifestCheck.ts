import { conflictingIdentity, type ReceiptChoices, type ReceiptSource } from "./caseReceipt";
import { reviewedLines, type ReviewView } from "./knowledgeWindow";

export type ManifestRow = {
  line_key:string; variant:string; unit:string; quantity:string|null; scale:number;
  zero_permitted:boolean; start:number; end:number;
};
export type ManifestList = {
  record:string; revision:string; package_ref:string; complete:boolean; rows:ManifestRow[];
};
export type ReviewManifest = {
  required:ManifestList; submitted:ManifestList; upload_slot:"submitted"|"receipt";
};
type Finding = Pick<ManifestRow,"line_key"|"variant"|"unit"> & {
  required:ManifestRow|null; submitted:ManifestRow|null;
  status:"equal"|"short"|"excess"|"missing"|"unexpected"|"incomparable";
  difference:string|null;
};
export type ManifestResult = {
  state:"matched"|"mismatch"|"conflict"|"unknown"|"unsupported";
  rows:Finding[]; unresolved:number; issues:string[];
  matches:(view:ReviewView)=>boolean;
};

const code = (s:unknown):s is string => typeof s==="string" && /^[A-Za-z0-9_./:-]{1,64}$/.test(s);
const token = (text:string, id:string) => text.split(/[^\p{L}\p{N}_./:-]+/u).includes(id);
const item = (row:ManifestRow) => JSON.stringify([row.line_key,row.variant]);
const key = (row:ManifestRow) => JSON.stringify([row.line_key,row.variant,row.unit]);

// Exact billionths cover all allowed scales without division or rounding.
// null = absent evidence; undefined = a supplied but unsupported declaration.
function quantity(row:ManifestRow) {
  const {quantity:q,scale,zero_permitted:zero} = row;
  if (typeof zero!=="boolean" || !Number.isInteger(scale) || scale<0 || scale>9) return undefined;
  if (q===null) return null;
  if (typeof q!=="string" || !/^(?:0|[1-9][0-9]{0,29})(?:\.[0-9]{1,9})?$/.test(q)) return undefined;
  const [whole,fraction=""] = q.split(".");
  if (fraction.length>scale) return undefined;
  const n = BigInt(whole+fraction.padEnd(9,"0"));
  return n===0n && !zero ? undefined : n;
}
function decimal(n:bigint) {
  const digits = n.toString().padStart(10,"0");
  return (digits.slice(0,-9)+"."+digits.slice(-9)).replace(/\.?0+$/,"");
}

/** Compare operator-reviewed declarations, not text inferred from a line.
 * First slice: one private source, no split lines, conversions, substitutions
 * or permission for extras. A closure claim belongs to its own list witness. */
export function reconcileManifest(source:ReceiptSource, choices:ReceiptChoices,
    manifest:ReviewManifest|null, view:ReviewView):ManifestResult {
  const rows:Finding[] = [];
  function finish(state:ManifestResult["state"], issue?:string):ManifestResult {
    const unresolved = rows.filter(row=>row.status==="incomparable").length;
    return Object.defineProperty({state,rows,unresolved,issues:issue?[issue]:[]},"matches",{
      value:(v:ReviewView)=>v===view,
    }) as ManifestResult;
  }
  const conflict = ()=>finish("conflict","Check the revision, distinct list lines and exact package references.");
  const unknown = ()=>finish("unknown","Check both lists and the current upload or acknowledgement.");
  if (!view.valid || !manifest) return unknown();
  if (!view.matches(source,choices)) return conflict();
  const {required,submitted,upload_slot:upload} = manifest;
  if (upload!=="submitted" && upload!=="receipt") return conflict();
  // No diagnostics or contents from a list that was unavailable in this view.
  if (!view.visible.includes("requirements") || !view.visible.includes("contents") ||
      !view.visible.includes(upload)) return unknown();
  if (view.report.coverage!=="attested") return conflict();
  if (!(upload==="submitted" ? view.report.submittedAt : view.report.receiptAt)) return unknown();

  const read = reviewedLines(source);
  if (!read || !required || !submitted || required.package_ref===submitted.package_ref) return conflict();
  const headers = [choices.picks.requirements!,choices.picks.contents!,choices.picks[upload]!];
  const used = new Set(headers.map(h=>h.start));
  if (used.size!==3 || !token(read(headers[2])??"",submitted.package_ref)) return conflict();
  // A line with its own availability cannot be relabelled as an earlier list item.
  for (const pick of Object.values(choices.picks)) if (pick) used.add(pick.start);
  const maps = [new Map<string,ManifestRow>(),new Map<string,ManifestRow>()];
  const items = [new Set<string>(),new Set<string>()];
  for (const [i,list] of [required,submitted].entries()) {
    if (![list.record,list.revision,list.package_ref].every(code) || list.record!==choices.record ||
        list.revision!==choices.revision || typeof list.complete!=="boolean" ||
        !token(read(headers[i])??"",list.package_ref)) return conflict();
    if (!Array.isArray(list.rows) || list.rows.length>100) return finish("unsupported","Use up to 100 lines per list.");
    for (const row of list.rows) {
      if (!row || ![row.line_key,row.variant,row.unit].every(code)) return conflict();
      const line = read(row);
      if (line && !view.includesRow(i===0 ? "requirements":"contents",line)) return unknown();
      if (!line || used.has(row.start) || maps[i].has(key(row)) ||
          conflictingIdentity(line,choices.record,choices.revision)) return conflict();
      used.add(row.start);
      maps[i].set(key(row),row);
      items[i].add(item(row));
    }
  }

  const [need,sent] = maps;
  let unsupported = false, adverse = false;
  // Insertion order: requirements first, then unexpected contents in source list order.
  for (const id of new Set([...need.keys(),...sent.keys()])) {
    const a = need.get(id)??null, b = sent.get(id)??null;
    const row = (a??b)!;
    const {line_key,variant,unit} = row;
    const x = a && quantity(a), y = b && quantity(b);
    let status:Finding["status"] = "incomparable", difference:string|null = null;
    if (x===undefined || y===undefined || !b && items[1].has(item(row)) || !a && items[0].has(item(row))) {
      unsupported = true;
    } else if (!b && submitted.complete && x!==null) {
      status = "missing";
    } else if (!a && required.complete && y!==null) {
      status = "unexpected";
    } else if (x!==null && y!==null) {
      status = x===y ? "equal" : x>y ? "short" : "excess";
      difference = decimal(x>y ? x-y : y-x);
    }
    if (status!=="equal" && status!=="incomparable") adverse = true;
    rows.push({line_key,variant,unit,required:a,submitted:b,status,difference});
  }
  if (adverse) return finish("mismatch","Check each discrepancy against the identified package.");
  if (unsupported) return finish("unsupported","Verify units, scale and explicit permission for zero. No conversions.");
  if (!rows.length || !required.complete || !submitted.complete || rows.some(r=>r.status!=="equal")) {
    return finish("unknown","Verify the complete lists and every unresolved line.");
  }
  return finish("matched");
}
