import type { ReceiptSlot } from "./caseReceipt";
import type { ReviewLayer, ReviewView } from "./knowledgeWindow";
import type { ManifestResult } from "./manifestCheck";

/** Controller-owned local correlation tuple. Never a permission grant, export,
 * provider payload or saved result. input is the immutable request snapshot. */
export type Binding = Readonly<{
  blueprintId:string; branchId:string; baseRev:number; targetId:string;
  session:string; layerId:ReviewLayer; requestSeq:number;
  evidenceReceipt:string; policyBinding:string; sourceId:string; sourceSha256:string;
  mappingReceipt:string; reviewHead:string; semanticDigest:string; input:Readonly<{
    view:ReviewView; manifest:ManifestResult; revision?:TimelineBasis["revision"];
  }>;
}>;
export type ReviewChoice = "entry"|"assignment"|"approval"|"dependency"|"transmission"|"contents"|"unknown";
export type TimelineBasis = Readonly<{
  kind:"timeline"; at:Binding; view:ReviewView; manifest:ManifestResult;
  revision?:{contrary:ReceiptSlot; choice:ReviewChoice}|null;
}>;
export type Frame = Readonly<{
  at:Binding; basis:TimelineBasis; evidence:"missing"|"disputed"|"reviewed";
  authority:"unknown"; summary:string; nextCheck:string;
  change:"none"|"hypothesis"; limitations:readonly string[];
}>;

const identities = ["blueprintId","branchId","targetId","session","evidenceReceipt","policyBinding",
  "sourceId","sourceSha256","mappingReceipt","reviewHead","semanticDigest"] as const;

export function isCurrent(expected:Binding, observed:Binding|null):boolean {
  if (!expected || !observed) return false;
  return identities.every(k=>typeof expected[k]==="string" && !!expected[k].trim() && expected[k]===observed[k]) &&
    (expected.layerId==="as_known" || expected.layerId==="retrospective") && expected.layerId===observed.layerId &&
    Number.isSafeInteger(expected.baseRev) && expected.baseRev>=0 && expected.baseRev===observed.baseRev &&
    Number.isSafeInteger(expected.requestSeq) && expected.requestSeq>=0 && expected.requestSeq===observed.requestSeq &&
    !!expected.input && Object.isFrozen(expected.input) && expected.input===observed.input;
}

const checks:Record<ReviewChoice,string> = {
  entry:"Check whether the entry actually changed when the work became eligible for assignment.",
  assignment:"Compare the eligibility record with the routing history before changing assignment.",
  approval:"Ask the reviewer for the applicable rule and the approval trail for this revision.",
  dependency:"Verify the upstream handoff time and whether it was required before assignment.",
  transmission:"Compare the upload acknowledgement and the external receipt for the same package.",
  contents:"Compare the sent list with the current requirements, line by line.",
  unknown:"Check when this revision became eligible for assignment and who received it.",
};

function contents(result:ManifestResult):string {
  if (result.state==="matched") return "All listed items match.";
  if (result.state==="conflict") return "Package evidence conflicts.";
  if (result.state==="unsupported") return "Package quantities or units need review.";
  if (result.state==="mismatch") {
    const row = result.rows.find(r=>r.status!=="equal" && r.status!=="incomparable");
    if (!row) return "Listed items differ.";
    const delta = row.difference===null ? "" : " "+row.difference+" "+row.unit;
    return row.line_key+" / "+row.variant+": "+row.status+delta+".";
  }
  return "Contents unverified.";
}

/** Only an authorized timeline can enter this adapter. A measured duration
 * is not a capacity input. Existing modeled witnesses stay on their own path. */
export function buildDecisionFrame(expected:Binding, basis:TimelineBasis, current:Binding|null):Frame|null {
  if (!isCurrent(expected,current) || basis?.kind!=="timeline" || !isCurrent(expected,basis.at)) return null;
  const {view,manifest} = basis;
  if (expected.input.view!==view || expected.input.manifest!==manifest || expected.input.revision!==basis.revision ||
      !view.valid || view.layer!==expected.layerId || !view.belongsTo(expected.sourceId,expected.sourceSha256) ||
      !manifest.matches(view)) return null;
  const r = view.report;
  const timing = r.outcome==="late" ? (r.minutesLate ? r.minutesLate+" min late." : "Late at strict cutoff.") :
    r.outcome==="on_time" ? "Within the cutoff." :
    r.outcome==="conflict" ? "Timing records conflict." :
    !r.receiptAt ? "External receipt not established by this evidence." : "Cutoff comparison not established.";
  const disputed = r.outcome==="conflict" || r.approval==="conflict" || r.coverage==="conflict" ||
    manifest.state==="conflict";
  const revision = basis.revision && view.visible.includes(basis.revision.contrary) &&
    Object.hasOwn(checks,basis.revision.choice)
      ? {contrary:basis.revision.contrary,choice:basis.revision.choice} : null;
  const nextCheck = disputed ? "Stop and resolve conflicting records for this revision." :
    revision ? checks[revision.choice] :
    manifest.state==="mismatch" || manifest.state==="unsupported" ? checks.contents :
    r.outcome==="unknown" ? "Check the external receipt, controlling cutoff and shared clock." :
    r.approval!=="confirmed" ? checks.approval : checks.unknown;
  return {
    at:expected,basis:{kind:"timeline",at:expected,view,manifest,revision},
    evidence:disputed ? "disputed" : r.outcome==="unknown" ? "missing" : "reviewed",
    authority:"unknown",summary:timing+" "+contents(manifest),nextCheck,
    change:revision ? "hypothesis" : "none",
    limitations:["Elapsed time does not establish labor, capacity or cause.",
      "Timing and contents do not establish release authority, buyer acceptance or a sale."],
  };
}
