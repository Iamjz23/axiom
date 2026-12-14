import { checkEvidence, type EvidenceCheck } from "../api/evidenceCheck";
import { studioJob } from "../workers/studioJob";
import { stressBreakpoints, type BreakReport, type Trial } from "./breakpoints";
import { issuerForbidsMachineRelease } from "./mechanisms";
import type { ProbeBoard } from "./probe";
import { semanticDigest } from "./semantic";
import { ghostOptions } from "./synthesis";

export type Selection = {
  board: ProbeBoard; branchId: string; revision: number;
  targetId: string; claimId: string; evidence: EvidenceCheck;
};
export type Inspection = {
  version: "decision-check/1";
  status: "disputed" | "blocked" | "unsupported" | "unknown" | "reversal" | "no_reversal";
  finding: string;
  comparison: string;
  witness: string;
  next: EvidenceCheck["next_check"];
};
export const INSPECTION_MS = 15_000;

function sameReferences(a: EvidenceCheck, b: EvidenceCheck) {
  return a.receipt === b.receipt && a.status === b.status && a.items.length === b.items.length &&
    a.items.every((x, i) => {
      const y = b.items[i];
      return x.claim_id === y.claim_id && x.anchor === y.anchor && x.basis === y.basis &&
        x.relation === y.relation && x.reason_code === y.reason_code;
    });
}

function attached({ board, claimId, targetId, evidence }: Selection) {
  const family = new Map(board.nodes.map(n => [n.id, n.data.family]));
  return family.get(targetId) === "process" && evidence.items[0]?.claim_id === claimId &&
    evidence.items.every(item => family.get(item.claim_id) === "evidence" &&
      board.edges.some(e => e.relation === "attaches_evidence" && e.source === item.claim_id && e.target === targetId));
}

/** Local invalidation key only. The API, not the semantic digest, checks permission. */
export function inspectionKey(s: Selection) {
  return JSON.stringify([s.branchId, s.revision, s.targetId, s.claimId, s.evidence.receipt,
    s.board.derived.digest, attached(s), issuerForbidsMachineRelease(s.board.nodes).length > 0]);
}

const served = (t: Trial) => t.served == null ? "unknown" : t.served + "/" + t.requested;
function counterexample(r: BreakReport) {
  const { proof, met, miss } = r.core;
  if (proof === "blocked") return "Speed cannot replace approval.";
  if (proof === "unknown") return "No reliable limit. Check capacity and workload.";
  const w = miss?.witness;
  if (met && miss && proof === "certified" && miss.value === met.value + 1 &&
      met.served === met.requested && miss.served != null && miss.served < met.requested &&
      w?.disposition === "deferred" && w.remainingSeconds != null && w.requiredSeconds != null) {
    return met.value + " s serves all. At " + miss.value + " s, #" + w.ordinal +
      " needs " + w.requiredSeconds + " s with " + w.remainingSeconds + " s left.";
  }
  const coverage = "Tested " + r.core.tested.length + " values; " + r.core.omitted + " untested.";
  if (miss && miss.served != null && miss.served < miss.requested)
    return miss.value + " s serves " + served(miss) + ". " + coverage;
  if (r.reduced?.served != null && r.reduced.served < r.reduced.requested)
    return "At " + r.reduced.value + " s with ~95% capacity: " + served(r.reduced) + ". " + coverage;
  if (r.extra?.served != null && r.extra.served < r.extra.requested)
    return "Changed mix (+1 exception, same total): " + served(r.extra) + ". " + coverage;
  return coverage;
}

/** Reviews are opinions about the claim, never inferred from a quote or used
 * to change a numeric input. The comparator is an illustrative manual option. */
export function summarizeInspection(evidence: EvidenceCheck, report: BreakReport | null): Inspection {
  const current = report?.controls.find(c => c.kind === "current")?.trial;
  const proposal = report?.controls.find(c => c.kind === "standardize");
  const simple = proposal?.trial;
  const output = (status: Inspection["status"], finding: string, comparison = "", witness = "",
    next = evidence.next_check): Inspection => ({ version: "decision-check/1", status, finding, comparison, witness, next });
  if (!report || !current || !proposal || !simple || current.requested !== simple.requested)
    return output("unsupported", "No comparable low-tech test for this step.");
  const comparison = "Same arrivals: current " + served(current) + " · standardize at " + simple.value +
    " s → " + served(simple) + " (assumed).";
  const witness = "Step limit: " + counterexample(report);
  if (report.core.proof === "blocked" || simple.held || simple.rejected)
    return output("blocked", "Release conditions still stop cases.", comparison, witness, {
      question: "Which required approval or rule stopped these cases?",
      answerable_by: "Process owner",
      answer_that_changes: "Confirm the applicable rule before comparing speed.",
    });
  if (evidence.status === "counterevidence" || evidence.items.some(i => i.reason_code === "review_conflict"))
    return output("disputed", "Check the disputed claim before relying on the model.", comparison, witness);
  if (evidence.status !== "reviewed_only" || evidence.items[0]?.relation !== "supports")
    return output("unknown", "Evidence does not establish the claim.", comparison, witness);
  if (report.core.proof === "unknown" || current.served == null || simple.served == null)
    return output("unknown", "The service count is unresolved.", comparison, witness, {
      question: "What capacity was actually available for these arrivals?",
      answerable_by: "Process owner",
      answer_that_changes: "Record usable time for that period before testing the limit.",
    });
  // Only a replay of this action can reverse it. A miss at the nearby
  // theoretical limit is useful context, not evidence that the action failed.
  const tests: { trial: Trial; when: string }[] = [];
  const sameAction = (trial?: Trial | null): trial is Trial =>
    trial?.value === simple.value && trial.requested === simple.requested;
  const { reduced, extra } = proposal;
  if (sameAction(reduced) && reduced.poolAvailableSeconds != null && simple.poolAvailableSeconds != null &&
      reduced.poolAvailableSeconds < simple.poolAvailableSeconds)
    tests.push({ trial: reduced, when: "with " + reduced.poolAvailableSeconds + " s available" });
  if (sameAction(extra) && extra.poolAvailableSeconds === simple.poolAvailableSeconds)
    tests.push({ trial: extra, when: "with one more exception at the same total" });
  const miss = tests.find(({ trial }) => trial.served != null && trial.served < trial.requested);
  const met = simple.served === simple.requested;
  if (met && !miss && (!tests.length || tests.some(({ trial }) => trial.served == null)))
    return output("unknown", "No conclusive stress result for this step time.", comparison, witness);
  const status = met && miss ? "reversal" : "no_reversal";
  const finding = !met ? "The low-tech option misses the target." :
    miss ? "At " + simple.value + " s: " + served(miss.trial) + " " + miss.when + "." :
      "At " + simple.value + " s: " + served(simple) + " " + tests.map(t => t.when).join(" and separately ") + ".";
  return output(status, finding, comparison, witness, {
    question: "How long did this step take on a comparable case after standardization?",
    answerable_by: "Process owner",
    answer_that_changes: "Replace the assumed time with a measured one, then retest.",
  });
}

/** One click: permission → one bounded local worker → permission → one question.
 * No provider, export, pin or mutation. Never display a stale partial result. */
export async function inspectDecision(s: Selection, signal: AbortSignal): Promise<Inspection> {
  const { board, branchId, revision, claimId, targetId, evidence } = s;
  const key = inspectionKey(s);
  const deadline = performance.now() + INSPECTION_MS;
  function requireCurrent() {
    if (signal.aborted || performance.now() >= deadline || inspectionKey(s) !== key || !attached(s) ||
        semanticDigest(board.nodes, board.edges, { titles: true }) !== board.derived.digest)
      throw new Error("Inspection unavailable");
  }
  async function confirm() {
    requireCurrent();
    const fresh = await checkEvidence({ branchId, targetId, claimId, baseRev: revision,
      expectedReceipt: evidence.receipt }, signal);
    requireCurrent();
    if (!sameReferences(fresh, evidence)) throw new Error("Inspection unavailable");
    return fresh;
  }
  await confirm();
  const target = board.derived.routed?.spec?.requestedUnits;
  const input = target && ghostOptions(board, targetId).find(o => o.kind === "standardize");
  const report = input && target ? await studioJob(board, { type: "breakpoints", input, target }, signal,
    () => stressBreakpoints(board, input, target)) : null;
  const permitted = await confirm();
  return summarizeInspection(permitted, report);
}
