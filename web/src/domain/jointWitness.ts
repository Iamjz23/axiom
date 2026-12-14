import type { VectorClaim, VectorTrace, VectorVisit } from "../engine/routedPlan.mjs";
import type { BoardNode } from "./types";

export function claimedPool(nodes: BoardNode[], claim: VectorClaim) {
  return nodes.find(n => n.data.family === "constraint" && (n.data.resourceId ?? n.id) === claim.poolId);
}

/** A configured retry is not evidence that either attempt ran. Only the
 * reference engine's actual visit establishes a trigger, debit or outcome. */
export function retryLabel(visit: VectorVisit) {
  if (visit.attempt !== 2) return null;
  if (visit.outcome === "pass") return "Retry passed";
  if (visit.outcome === "fail") return "Retry exhausted";
  if (visit.outcome === "unknown") return "Retry unconfirmed";
  return visit.claims.some(c => c.status === "deferred") ? "Retry deferred" : "Retry capacity unknown";
}

export function dispositionReason(row: VectorTrace) {
  if (row.retryStop === "exhausted") return "Verification failed twice. No further attempt.";
  if (row.retryStop === "unconfirmed") return "Second verification not confirmed.";
  if (row.disposition === "deferred") return "No charge at the blocked step.";
  if (row.disposition === "capacity_unknown") return "Capacity unresolved. Only confirmed work is shown.";
  if (row.disposition === "completed") return "Modeled completion, not approval.";
  if (!row.gateId) return "Classification missing.";
  const status = row.disposition === "rejected" ? "Check refused." : "Check not confirmed.";
  return row.reviewer ? status + " Reviewer: " + row.reviewer + "." : status;
}

/** Use pre-attempt balances, not the final week's balance. Even on a certain
 * block the exact remainder may be unknown because of an earlier open claim. */
export function claimStory(visit: VectorVisit, nodes: BoardNode[]) {
  const blocker = visit.claims.find(c => c.status === "deferred")
    ?? visit.claims.find(c => c.status === "capacity_unknown");
  const retry = retryLabel(visit);
  if (blocker) {
    const name = claimedPool(nodes, blocker)?.data.title || "Pool";
    const state = retry ?? (blocker.status === "deferred" ? "Deferred" : "Capacity unknown");
    const left = blocker.remainingSeconds == null ? "balance unknown" : blocker.remainingSeconds + " s left";
    return state + ". " + name + ": " + blocker.requiredSeconds + " s needed · " + left + ". No charge here.";
  }
  if (visit.trigger === "verification_failed") return "Verification failed. One retry allowed.";
  if (retry) return retry + (visit.outcome === "pass" ? "." : ". Held. No further attempt.");
  return visit.claims.map(c => (claimedPool(nodes, c)?.data.title || "Pool") + " " + c.chargedSeconds + " s").join(" + ");
}
