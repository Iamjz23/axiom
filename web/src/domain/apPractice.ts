/** The client has prompts, not a scoring key. No local answer is a release. */
export type APCause = "extraction" | "supplier" | "lookup" | "cannot_tell";
export type APRevision = {
  cause: APCause;
  check: "compare_fields" | "ask_vendor" | "time_queue" | "cannot_tell";
  authority: "reviewer" | "auto_release" | "cannot_tell";
  flip: "footer_absent" | "original_has_po" | "lookup_received" | "queue_shorter" | "cannot_tell";
};

export const AP_BRIEF = "Invoice 10 missed Friday’s run. PO means purchase order.";
export const AP_INITIAL: readonly APExcerpt[] = [
  { id: "E1", label: "Intake flag", quote: "Friday intake: no matching PO found for this invoice." },
  { id: "E2", label: "Clerk's account", quote: "I think the supplier left the PO number off the invoice." },
];
export const AP_PREDICTIONS = [
  { value: "supplier", label: "The supplier left off the PO number" },
  { value: "lookup", label: "The order lookup failed at intake" },
  { value: "extraction", label: "The PO field was lost in extraction" },
  { value: "cannot_tell", label: "I can’t tell yet" },
] as const;
export const AP_CAUSES = AP_PREDICTIONS;
export const AP_CHECKS = [
  { value: "ask_vendor", label: "Ask the supplier to resubmit" },
  { value: "compare_fields", label: "Compare the original, extracted PO and lookup input" },
  { value: "time_queue", label: "Measure how long invoice review takes" },
  { value: "cannot_tell", label: "I can’t tell yet" },
] as const;
export const AP_AUTHORITIES = [
  { value: "auto_release", label: "A successful lookup can release it" },
  { value: "reviewer", label: "The AP reviewer must still approve" },
  { value: "cannot_tell", label: "I can’t tell yet" },
] as const;
export const AP_FLIPS = [
  { value: "original_has_po", label: "The original already contained the PO" },
  { value: "lookup_received", label: "The intake lookup returned a match" },
  { value: "queue_shorter", label: "The reviewer’s queue was shorter" },
  { value: "footer_absent", label: "The original invoice had no PO anywhere" },
  { value: "cannot_tell", label: "I can’t tell yet" },
] as const;

export type APExcerpt = { id: "E1" | "E2" | "E3" | "E4" | "E5"; label: string; quote: string };
export type APFeedback = {
  status: "supported" | "needs_review" | "abstained";
  relations: { id: string; relation: "supports" | "contradicts" | "insufficient" | "out_of_scope" }[];
  finding: string;
  next_check: string;
  authority: string;
  flip: string;
};
// Exercise instructions are not invoice exhibits or real approval. Reject
// version drift rather than accepting answers against a changed rule.
export const AP_RELEASE_RULE = "Resolving a purchase-order mismatch and approving payment are separate duties. Payment requires sign-off by an AP reviewer.";
export type APPolicy = { version: "ap-release/1"; rule: string };
export function issuedPolicy(policy?: APPolicy) {
  return policy?.version === "ap-release/1" && policy.rule === AP_RELEASE_RULE ? policy : null;
}

export type APPracticeRecord = {
  policy?: APPolicy;
  blueprintId: string;
  decisionId: string;
  branchId: string;
  baseRev: number;
  evidenceRevision: string;
  stage: "reveal" | "review";
  prediction: APCause;
  revision: APRevision | null;
  review: APFeedback | null;
  witnesses: APExcerpt[];
};
