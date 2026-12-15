import { afterEach, expect, it, vi } from "vitest";
import { checkEvidence } from "../../src/api/evidenceCheck";

const selection = { branchId: "b/x", targetId: "process", claimId: "e", baseRev: 1 };
const result = {
  version: "evidence-check/1",
  receipt: "a".repeat(64),
  status: "counterevidence",
  items: [{ claim_id: "e", anchor: "located", basis: "recorded_review", relation: "contradicts",
    reason_code: "review_contradicts" }],
  next_check: {
    question: "Which original record led the reviewer to dispute this claim?",
    answerable_by: "Process owner",
    answer_that_changes: "If the same cases and period are involved, recheck the claim. Otherwise narrow its scope.",
  },
  limits: ["Reviews are recorded opinions. Up to three permitted references, not proof or authorization."],
};

afterEach(() => { vi.unstubAllGlobals(); });

it("sends only the explicit claim check, revision, optional receipt and cancellation", async () => {
  const fetch = vi.fn().mockResolvedValue(new Response(JSON.stringify(result)));
  vi.stubGlobal("fetch", fetch);
  const controller = new AbortController();
  expect(await checkEvidence({ ...selection, expectedReceipt: result.receipt }, controller.signal)).toEqual(result);
  expect(fetch).toHaveBeenCalledOnce();
  const [url, init] = fetch.mock.calls[0];
  expect(url).toBe("/api/branches/b%2Fx/evidence-check");
  expect(init).toMatchObject({ method: "POST", cache: "no-store", signal: controller.signal });
  expect(JSON.parse(init.body)).toEqual({
    target_id: "process", claim_id: "e", base_rev: 1, expected_receipt: result.receipt,
  });
});

it("refuses stale, misbound, unsupported or prose-injected checks", async () => {
  for (const patch of [
    { receipt: "b".repeat(64) }, { version: "other" }, { status: "reviewed_only" },
    { items: [] }, { items: [result.items[0], result.items[0]] },
    { items: [{ ...result.items[0], claim_id: "other" }] },
    { items: [{ ...result.items[0], basis: "unreviewed" }] },
    { items: [{ ...result.items[0], reason_code: "PRIVATE" }] },
    { limits: ["PRIVATE"] }, { next_check: { ...result.next_check, question: "PRIVATE" } },
    { quote: "PRIVATE" },
  ]) {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(JSON.stringify({ ...result, ...patch }))));
    await expect(checkEvidence({ ...selection, expectedReceipt: result.receipt })).rejects.toThrow(/unavailable/i);
  }
});

it("requires insufficient evidence when a permitted peer review is conflicted", async () => {
  const packet = {
    ...result, status: "insufficient",
    items: [
      { ...result.items[0], relation: "supports", reason_code: "review_supports" },
      { ...result.items[0], claim_id: "peer", relation: "insufficient", reason_code: "review_conflict" },
    ],
    next_check: {
      question: "Which recorded case would distinguish the claim from its opposite?",
      answerable_by: "Process owner",
      answer_that_changes: "A named review of that record with matching scope would change the assessment.",
    },
  };
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(JSON.stringify(packet))));
  expect(await checkEvidence(selection)).toEqual(packet);
  const optimistic = {
    ...packet, status: "reviewed_only",
    next_check: {
      question: "Can you show one eligible case from this period where the claim failed?",
      answerable_by: "Process owner",
      answer_that_changes: "A contrary record for the same scope would reopen the claim.",
    },
  };
  vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(JSON.stringify(optimistic))));
  await expect(checkEvidence(selection)).rejects.toThrow(/unavailable/i);
});
