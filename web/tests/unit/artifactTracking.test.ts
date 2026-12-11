import { describe, expect, it } from "vitest";
import type { Engagement, Measurement, OfferRecord } from "../../src/api/artifacts";
import type { FieldProof } from "../../src/domain/fieldRecords";
import { trackingFor } from "../../src/domain/artifactTracking";

/**
 * W7b / D-69: the post-artifact log. The fixtures are hand-built records, so the
 * expected states are written as literals rather than recomputed by the code
 * under test. A no-response and a decline are as much of the log as a payment.
 */

type RecordInput = {
  /** Built by the helper; a hand-written record needs no id. */
  id?: string;
  kind: Engagement["history"][number]["kind"];
  scope?: string;
  trial_id?: string | null;
  amount_minor?: string | null;
  currency?: string | null;
  evidence_title?: string | null;
  created_at?: string;
};

function engagement(
  id: string,
  track: "buyer" | "career",
  records: RecordInput[],
  synthetic = false,
): Engagement {
  const history = records.map((entry, index) => ({
    id: `${id}-r${index + 1}`,
    engagement_id: id,
    seq: index + 1,
    track,
    kind: entry.kind,
    scope: entry.scope ?? `${entry.kind} scope`,
    trial_id: entry.trial_id ?? null,
    evidence_source: entry.evidence_title
      ? { id: "src-1", title: entry.evidence_title, version: 1, sha256: "a".repeat(64), share_scope: "shareable" }
      : null,
    evidence_label: entry.evidence_title ? null : "Call notes",
    permitted_excerpt: null,
    excerpt_permitted_by: null,
    amount_minor: entry.amount_minor ?? null,
    currency: entry.currency ?? null,
    synthetic,
    created_by: "Ana",
    created_at: entry.created_at ?? "2026-12-08T10:00:00.000Z",
  }));
  const money = (kind: "cash_receipt" | "refund") =>
    history
      .filter((row) => row.kind === kind)
      .reduce((total, row) => total + Number(row.amount_minor ?? 0), 0);
  return {
    id,
    blueprint_id: "bp",
    track,
    state: history[history.length - 1].kind,
    supports: "recorded",
    allowed_next: [],
    synthetic,
    history,
    money: {
      currency: history.find((row) => row.currency)?.currency ?? null,
      invoiced_minor: String(
        history
          .filter((row) => row.kind === "invoice")
          .reduce((total, row) => total + Number(row.amount_minor ?? 0), 0),
      ),
      settled_minor: String(money("cash_receipt")),
      refunded_minor: String(money("refund")),
      net_minor: String(money("cash_receipt") - money("refund")),
      lines: [],
    },
    reviews: [],
  };
}

function offer(engagement_id: string, purchase_authority: string): OfferRecord {
  return {
    id: "ofr-1",
    experiment_id: "bex-1",
    shape: "diagnostic",
    payer: "Shop owner",
    paid_unit: "one replay of the exception queue",
    buyer_alternative: "keep the spreadsheet",
    switching_cost: "a week of setup",
    purchase_authority,
    quoted_scope: "one two-hour replay",
    kill_question: "Would you pay again?",
    fee_minor: "6000",
    currency: "CAD",
    engagement_id,
    current: true,
    created_at: "2026-12-08T10:00:00.000Z",
  };
}

function measurement(trial_id: string, kind = "handling_time", value = "9.5"): Measurement {
  return {
    id: "tm-1",
    trial_id,
    definition: { kind, unit: "minutes", aggregation: "mean" },
    role: "intervention",
    period_start: "2026-12-01",
    period_end: "2026-12-07",
    status: "observed",
    quantity: value,
    value,
    unknown_reason: null,
    attribution_limits: "Single site",
  };
}

function proof(overrides: Partial<FieldProof>): FieldProof {
  return {
    id: "fdp-1",
    enrolment_id: "enr-1",
    destination: "pilot",
    outcome: "paid",
    support_kind: "buyer_receipt",
    commercial_artifact_id: "eng-1-r3",
    trial_measurement_id: null,
    amount_minor: "240000",
    currency: "CAD",
    observed_on: "2026-12-09",
    note: null,
    approved_scope: null,
    retention_basis: null,
    archive_location: null,
    current: true,
    recorded_by: "Ana",
    ...overrides,
  };
}

const base = {
  proofs: [] as FieldProof[],
  offers: [] as OfferRecord[],
  measurements: [] as Measurement[],
  enrolments: [{ id: "enr-1", participant_label: "BU", role: "buyer", synthetic: false }],
};

describe("the post-artifact log", () => {
  it("keeps an open offer's silence as unobserved, not as a decline", () => {
    const chain = engagement("eng-1", "buyer", [
      { kind: "customer_problem" },
      { kind: "sample_shared" },
      { kind: "scoped_offer" },
    ]);
    const view = trackingFor("pilot", { ...base, engagements: [chain], offers: [offer("eng-1", "Financial controller")] });
    const answer = view.slots.find((entry) => entry.key === "decline_or_no_response");
    expect(answer?.state).toBe("unobserved");
    expect(answer?.detail).toContain("Silence is not a decline");
    expect(view.counts.unobserved).toBeGreaterThan(0);
    expect(view.slots.find((entry) => entry.key === "decision_maker")?.detail).toContain(
      "Financial controller",
    );
  });

  it("records a decline and a no-response as their own states", () => {
    const declined = engagement("eng-1", "buyer", [
      { kind: "customer_problem" },
      { kind: "scoped_offer" },
      { kind: "declined", scope: "Not this quarter" },
    ]);
    const silent = engagement("eng-2", "buyer", [
      { kind: "customer_problem" },
      { kind: "scoped_offer" },
      { kind: "no_response", scope: "Two emails unanswered" },
    ]);
    const view = trackingFor("pilot", { ...base, engagements: [declined, silent], offers: [] });
    expect(view.slots.find((entry) => entry.key === "decline_or_no_response")?.state).toBe("declined");
    expect(view.slots.find((entry) => entry.key === "decline_or_no_response")?.detail).toContain(
      "Not this quarter",
    );
    expect(view.counts.declined).toBe(1);
    expect(view.headline).toContain("1 declined");
    expect(view.headline).toContain("1 no response");

    const onlySilent = trackingFor("pilot", { ...base, engagements: [silent] });
    expect(onlySilent.slots.find((entry) => entry.key === "decline_or_no_response")?.state).toBe(
      "no_response",
    );
  });

  it("separates an invoice from cash and keeps the dated receipt", () => {
    const chain = engagement("eng-1", "buyer", [
      { kind: "customer_problem" },
      { kind: "scoped_offer" },
      { kind: "signed_order", scope: "Signed scope, two cases" },
      { kind: "invoice", amount_minor: "240000", currency: "CAD" },
      { kind: "cash_receipt", amount_minor: "210000", currency: "CAD", created_at: "2026-12-10T09:00:00.000Z" },
      { kind: "refund", amount_minor: "30000", currency: "CAD", created_at: "2026-12-11T09:00:00.000Z" },
    ]);
    const view = trackingFor("pilot", {
      ...base,
      engagements: [chain],
      offers: [offer("eng-1", "Financial controller")],
    });
    expect(view.slots.find((entry) => entry.key === "signed_scope")?.state).toBe("recorded");
    const invoiced = view.slots.find((entry) => entry.key === "fee_invoiced");
    expect(invoiced?.state).toBe("recorded");
    expect(invoiced?.detail).toContain("CAD 2,400");
    const cash = view.slots.find((entry) => entry.key === "collection_or_refund");
    expect(cash?.detail).toContain("cash receipt CAD 2,100");
    expect(cash?.detail).toContain("2026-12-10");
  });

  it("reads effort from the linked trial measurement and never sets it to zero", () => {
    const chain = engagement("eng-1", "buyer", [
      { kind: "customer_problem" },
      { kind: "scoped_offer" },
      { kind: "signed_order", trial_id: "tr-1" },
    ]);
    const withEffort = trackingFor("pilot", {
      ...base,
      engagements: [chain],
      measurements: [measurement("tr-1")],
    });
    expect(withEffort.slots.find((entry) => entry.key === "delivery_effort")?.detail).toContain(
      "handling time 9.5 minutes",
    );
    const without = trackingFor("pilot", { ...base, engagements: [chain], measurements: [] });
    expect(without.slots.find((entry) => entry.key === "delivery_effort")?.state).toBe("unobserved");
    expect(without.slots.find((entry) => entry.key === "delivery_effort")?.detail).toContain(
      "not set to zero",
    );
  });

  it("reads the buyer's own receipt as the confirmed outcome", () => {
    const chain = engagement("eng-1", "buyer", [
      { kind: "customer_problem" },
      { kind: "scoped_offer" },
      { kind: "signed_order" },
    ]);
    const view = trackingFor("pilot", {
      ...base,
      engagements: [chain],
      offers: [offer("eng-1", "Financial controller")],
      proofs: [proof({ commercial_artifact_id: "eng-1-r3" })],
    });
    const confirmed = view.slots.find((entry) => entry.key === "buyer_confirmed_outcome");
    expect(confirmed?.state).toBe("recorded");
    expect(confirmed?.detail).toContain("paid");
    expect(confirmed?.detail).toContain("buyer receipt");
  });

  it("counts an independent deployment and lists a rehearsal apart", () => {
    const view = trackingFor("product_transfer", {
      ...base,
      engagements: [],
      enrolments: [
        { id: "enr-1", participant_label: "OP", role: "operator", synthetic: false },
        { id: "enr-2", participant_label: "REH", role: "operator", synthetic: true },
      ],
      proofs: [
        proof({ id: "fdp-1", destination: "product_transfer", outcome: "measured", commercial_artifact_id: null, enrolment_id: "enr-1" }),
        proof({ id: "fdp-2", destination: "product_transfer", outcome: "measured", commercial_artifact_id: null, enrolment_id: "enr-2" }),
      ],
    });
    const deployments = view.slots.find((entry) => entry.key === "independent_deployments");
    expect(deployments?.state).toBe("recorded");
    expect(deployments?.detail).toContain("operator measurement");
    expect(deployments?.detail).toContain("1 rehearsal(s) listed apart");
    expect(view.headline).toContain("1 independent deployment(s)");
    expect(view.slots.find((entry) => entry.key === "retention_after_window")?.state).toBe(
      "unobserved",
    );
  });

  it("tracks the career stages separately and never attributes the outcome", () => {
    const chain = engagement("car-1", "career", [
      { kind: "submission", scope: "AP analyst, dated 2026-12-01" },
      { kind: "no_response", scope: "No reply after two weeks" },
    ]);
    const view = trackingFor("interview", { ...base, engagements: [chain], enrolments: [] });
    expect(view.slots.find((entry) => entry.key === "submission")?.state).toBe("recorded");
    expect(view.slots.find((entry) => entry.key === "invitation")?.state).toBe("no_response");
    expect(view.slots.find((entry) => entry.key === "interview")?.state).toBe("unobserved");
    expect(view.slots.find((entry) => entry.key === "interviewer_feedback")?.state).toBe(
      "unobserved",
    );
    expect(view.attribution).toContain("Never attribute a job outcome to this app");
    expect(view.attribution).toContain("their order is not evidence");
  });

  it("records interviewer feedback as supplied and keeps a decline as a decline", () => {
    const chain = engagement("car-2", "career", [
      { kind: "submission" },
      { kind: "sample_reviewed" },
      { kind: "interview_feedback", scope: "Interview on 2026-12-09", evidence_title: "Reviewer note" },
      { kind: "declined" },
    ]);
    const view = trackingFor("interview", { ...base, engagements: [chain] });
    expect(view.slots.find((entry) => entry.key === "interview")?.state).toBe("recorded");
    expect(view.slots.find((entry) => entry.key === "interviewer_feedback")?.detail).toContain(
      "Reviewer note",
    );
    expect(view.slots.find((entry) => entry.key === "follow_up_or_offer")?.state).toBe("declined");
  });
});