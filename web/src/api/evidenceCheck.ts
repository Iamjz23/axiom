import { request } from "./client";

type Selection = {
  branchId: string;
  baseRev: number;
  targetId: string;
  claimId: string;
  expectedReceipt?: string;
};

// Fixed language only. API text never becomes an open channel for a raw
// source, reviewer name or injected instructions on the Studio canvas.
const checks = {
  counterevidence: ["Which original record led the reviewer to dispute this claim?",
    "If the same cases and period are involved, recheck the claim. Otherwise narrow its scope."],
  reviewed_only: ["Can you show one eligible case from this period where the claim failed?",
    "A contrary record for the same scope would reopen the claim."],
  insufficient: ["Which recorded case would distinguish the claim from its opposite?",
    "A named review of that record with matching scope would change the assessment."],
  out_of_scope: ["Can you find a record for the same period, units and eligible cases?",
    "A matching record would permit a comparison."],
  missing: ["Can you attach the original passage that describes this step?",
    "A located passage enables review. It does not prove the claim."],
} as const;
const limits = "Reviews are recorded opinions. Up to three permitted references, not proof or authorization.";
const reasons = {
  review_supports: "supports", review_contradicts: "contradicts",
  unreviewed: "insufficient", scope_missing: "insufficient", scope_differs: "out_of_scope",
  anchor_missing: "insufficient", review_conflict: "insufficient",
} as const;

export type EvidenceReference = {
  claim_id: string;
  anchor: "located" | "missing";
  basis: "recorded_review" | "unreviewed";
  relation: typeof reasons[keyof typeof reasons];
  reason_code: keyof typeof reasons;
};
export type EvidenceCheck = {
  version: "evidence-check/1";
  receipt: string;
  status: keyof typeof checks;
  items: EvidenceReference[];
  next_check: { question: string; answerable_by: string; answer_that_changes: string };
  limits: string[];
};

function shape(value: unknown, keys: string[]) {
  return !!value && typeof value === "object" && !Array.isArray(value) &&
    Object.keys(value).length === keys.length && keys.every(k => Object.hasOwn(value, k));
}

function reference(row: EvidenceReference): boolean {
  if (!shape(row, ["claim_id", "anchor", "basis", "relation", "reason_code"]) ||
      typeof row.claim_id !== "string" || !/^[A-Za-z0-9_-]{1,64}$/.test(row.claim_id) ||
      typeof row.reason_code !== "string" || !Object.hasOwn(reasons, row.reason_code) ||
      row.relation !== reasons[row.reason_code] ||
      row.anchor !== (row.reason_code === "anchor_missing" ? "missing" : "located") ||
      !["recorded_review", "unreviewed"].includes(row.basis)) return false;
  if (row.reason_code === "anchor_missing" || row.reason_code === "unreviewed") return row.basis === "unreviewed";
  return !["supports", "contradicts"].includes(row.relation) || row.basis === "recorded_review";
}

function valid(data: EvidenceCheck, selection: Selection) {
  if (!shape(data, ["version", "receipt", "status", "items", "next_check", "limits"]) ||
      data.version !== "evidence-check/1" || typeof data.receipt !== "string" || !/^[a-f0-9]{64}$/.test(data.receipt) ||
      (selection.expectedReceipt !== undefined && data.receipt !== selection.expectedReceipt) ||
      typeof data.status !== "string" || !Object.hasOwn(checks, data.status) ||
      !Array.isArray(data.items) || !data.items.length || data.items.length > 3 || !data.items.every(reference) ||
      data.items[0].claim_id !== selection.claimId || new Set(data.items.map(i => i.claim_id)).size !== data.items.length ||
      !Array.isArray(data.limits) || data.limits.length !== 1 || data.limits[0] !== limits ||
      !shape(data.next_check, ["question", "answerable_by", "answer_that_changes"])) return false;
  const [question, reversal] = checks[data.status];
  const first = data.items[0];
  const status = first.anchor === "missing" ? "missing" : data.items.some(i => i.relation === "contradicts")
    ? "counterevidence" : first.relation === "out_of_scope" ? "out_of_scope"
    : data.items.some(i => i.reason_code === "review_conflict") ? "insufficient"
    : first.relation === "supports" ? "reviewed_only" : first.relation;
  return status === data.status && (status !== "missing" || data.items.length === 1) &&
    data.items.slice(1).every(i => i.anchor === "located") &&
    data.next_check.question === question && data.next_check.answerable_by === "Process owner" &&
    data.next_check.answer_that_changes === reversal;
}

export async function checkEvidence(selection: Selection, signal?: AbortSignal): Promise<EvidenceCheck> {
  const { branchId, targetId, claimId, baseRev, expectedReceipt } = selection;
  const response = await request<EvidenceCheck>("/api/branches/" + encodeURIComponent(branchId) + "/evidence-check", {
    method: "POST", signal,
    body: JSON.stringify({
      base_rev: baseRev, target_id: targetId, claim_id: claimId, expected_receipt: expectedReceipt,
    }),
  });
  if (signal?.aborted || !valid(response, selection)) throw new Error("Evidence check unavailable");
  return response;
}
