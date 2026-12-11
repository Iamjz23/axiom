import type { Engagement, Measurement, OfferRecord } from "../api/artifacts";
import type { FieldProof } from "./fieldRecords";
import { formatMoney } from "./format";
import {
  CLAIM_CLASSES,
  DECLINE_IS_AN_ANSWER,
  NO_ATTRIBUTION_RULE,
} from "./destinationBriefs";

/**
 * W7b / D-69: what happened after the artifact left the desk.
 *
 * The log reads the records the server already keeps: the buyer or career
 * engagement chain, the offer's purchase authority, the operator's trial
 * measurements and the destination proof a person recorded. It computes no
 * total and invents no outcome. Three states are kept apart on purpose:
 *
 *  - recorded: a named person recorded the event, with its evidence and date;
 *  - declined / no_response: a silence or a refusal is its own row, never a
 *    missing success and never a pilot that started;
 *  - unobserved: nothing was recorded. It stays in the denominator and supports
 *    no claim.
 *
 * A job outcome is never attributed to the app: the career slots are separate
 * events and their order is not evidence of cause.
 */

export type TrackingAudience = "pilot" | "product_transfer" | "interview";

export type TrackingState = "recorded" | "declined" | "no_response" | "unobserved";

export type TrackingSlot = {
  key: string;
  label: string;
  state: TrackingState;
  detail: string;
};

export type ArtifactTracking = {
  audience: TrackingAudience;
  headline: string;
  slots: TrackingSlot[];
  counts: { recorded: number; declined: number; no_response: number; unobserved: number };
  claimClasses: string[];
  attribution: string;
};

export type TrackingInput = {
  engagements: Engagement[];
  proofs: FieldProof[];
  offers: OfferRecord[];
  measurements: Measurement[];
  enrolments: Array<{ id: string; participant_label: string; role: string; synthetic: boolean }>;
};

const LABELS: Record<TrackingAudience, Array<[string, string]>> = {
  pilot: [
    ["offer", "The offer"],
    ["decision_maker", "The decision maker"],
    ["decline_or_no_response", "Decline or no response"],
    ["signed_scope", "Signed scope"],
    ["fee_invoiced", "Fee invoiced"],
    ["collection_or_refund", "Dated collection or refund"],
    ["delivery_effort", "Delivery effort"],
    ["buyer_confirmed_outcome", "Buyer-confirmed outcome"],
  ],
  product_transfer: [
    ["independent_deployments", "Independent deployments"],
    ["acceptance", "Acceptance"],
    ["retention_after_window", "Retention after the agreed window"],
    ["implementation_support_effort", "Implementation and support effort"],
    ["buyer_declines", "What each buyer declined"],
  ],
  interview: [
    ["submission", "Submission"],
    ["invitation", "Invitation"],
    ["interview", "Interview"],
    ["follow_up_or_offer", "Follow-up or offer"],
    ["interviewer_feedback", "Interviewer feedback (where supplied)"],
  ],
};

const day = (value: string | null | undefined): string => (value ?? "").slice(0, 10);

function money(amount: string | null, currency: string | null): string {
  if (amount === null) return "no amount recorded";
  const value = Number(amount);
  return Number.isFinite(value) ? formatMoney(value, currency ?? "CAD") : `${currency ?? ""} ${amount}`;
}

function recordDate(record: { created_at: string }): string {
  return day(record.created_at) || "an unrecorded date";
}

function kinds(engagement: Engagement) {
  return engagement.history.map((record) => record.kind);
}

function recordsOf(engagement: Engagement, ...wanted: string[]) {
  return engagement.history.filter((record) => wanted.includes(record.kind));
}

function slot(key: string, label: string, state: TrackingState, detail: string): TrackingSlot {
  return { key, label, state, detail };
}

function unobserved(key: string, label: string, why: string): TrackingSlot {
  return slot(key, label, "unobserved", why);
}

function join(parts: string[]): string {
  return parts.join(" · ");
}

/** The buyer chains that reached a scoped offer: only those are pilot offers. */
export function pilotEngagements(engagements: Engagement[]): Engagement[] {
  return engagements.filter((entry) => entry.track === "buyer" && kinds(entry).includes("scoped_offer"));
}

export function careerEngagements(engagements: Engagement[]): Engagement[] {
  return engagements.filter((entry) => entry.track === "career");
}

function offerFor(offers: OfferRecord[], engagementId: string): OfferRecord | null {
  const matches = offers.filter((offer) => offer.engagement_id === engagementId);
  return matches.find((offer) => offer.current) ?? matches[matches.length - 1] ?? null;
}

function linkedMeasurements(engagements: Engagement[], measurements: Measurement[]): Measurement[] {
  const trials = new Set<string>();
  for (const entry of engagements) {
    for (const record of entry.history) if (record.trial_id) trials.add(record.trial_id);
  }
  return measurements.filter((entry) => trials.has(entry.trial_id));
}

function effortDetail(entries: Measurement[]): string {
  if (entries.length === 0) {
    return "No delivery measurement is linked to this engagement. Effort stays unobserved; it is not set to zero.";
  }
  return join(
    entries.map(
      (entry) =>
        `${entry.definition.kind.replaceAll("_", " ")} ${entry.value ?? entry.quantity ?? "unknown"}` +
        ` ${entry.definition.unit} (${entry.role}, ${entry.period_start}–${entry.period_end})`,
    ),
  );
}

function countStates(slots: TrackingSlot[]): ArtifactTracking["counts"] {
  return {
    recorded: slots.filter((entry) => entry.state === "recorded").length,
    declined: slots.filter((entry) => entry.state === "declined").length,
    no_response: slots.filter((entry) => entry.state === "no_response").length,
    unobserved: slots.filter((entry) => entry.state === "unobserved").length,
  };
}

function claimClasses(): string[] {
  return [
    `${CLAIM_CLASSES.observed}: a named person recorded the event, with its evidence and date.`,
    `${CLAIM_CLASSES.declined}: a refusal is a recorded answer, not a failed sale to hide.`,
    `${CLAIM_CLASSES.noResponse}: silence keeps its own row; it is not a decline and not a success.`,
    `${CLAIM_CLASSES.unobserved}: nothing was recorded; the slot stays empty and supports no claim.`,
    DECLINE_IS_AN_ANSWER,
  ];
}

function build(audience: TrackingAudience, slots: TrackingSlot[], headline: string): ArtifactTracking {
  const ordered = LABELS[audience].map(([key, label]) => {
    const found = slots.find((entry) => entry.key === key);
    return found ?? unobserved(key, label, "No record was found for this field.");
  });
  return {
    audience,
    headline,
    slots: ordered,
    counts: countStates(ordered),
    claimClasses: claimClasses(),
    attribution: audience === "interview" ? NO_ATTRIBUTION_RULE : DECLINE_IS_AN_ANSWER,
  };
}

function pilotTracking(input: TrackingInput): ArtifactTracking {
  const pilots = pilotEngagements(input.engagements);
  const real = pilots.filter((entry) => !entry.synthetic);
  const offers = real.flatMap((entry) =>
    recordsOf(entry, "scoped_offer").map((record) => `${record.scope} (${recordDate(record)})`),
  );
  const authors = real
    .map((entry) => offerFor(input.offers, entry.id))
    .filter((offer): offer is OfferRecord => Boolean(offer))
    .map((offer) => `${offer.purchase_authority} (${offer.payer})`);
  const budgetOwner = real.flatMap((entry) =>
    recordsOf(entry, "budget_owner_interview").map((record) => `${record.scope} (${recordDate(record)})`),
  );
  const declines = real.flatMap((entry) =>
    recordsOf(entry, "declined").map((record) => `${record.scope} (${recordDate(record)})`),
  );
  const noResponse = real.flatMap((entry) =>
    recordsOf(entry, "no_response").map((record) => `${record.scope} (${recordDate(record)})`),
  );
  const signed = real.flatMap((entry) =>
    recordsOf(entry, "signed_order").map((record) => `${record.scope} (${recordDate(record)})`),
  );
  const invoices = real.flatMap((entry) =>
    recordsOf(entry, "invoice").map(
      (record) => `${money(record.amount_minor, record.currency)} (${recordDate(record)})`,
    ),
  );
  const cash = real.flatMap((entry) =>
    recordsOf(entry, "cash_receipt", "refund").map(
      (record) =>
        `${record.kind.replaceAll("_", " ")} ${money(record.amount_minor, record.currency)} (${recordDate(record)})`,
    ),
  );
  const effort = linkedMeasurements(real, input.measurements);
  const artifactIds = new Set(real.flatMap((entry) => entry.history.map((record) => record.id)));
  // The proof is read from its linked receipt when one exists; a proof that
  // names another engagement's receipt is not this pilot's outcome.
  const buyerProofs = input.proofs.filter(
    (proof) =>
      proof.destination === "pilot" &&
      proof.current &&
      Boolean(proof.commercial_artifact_id) &&
      artifactIds.has(proof.commercial_artifact_id ?? ""),
  );
  const unlinkedPilotProofs = input.proofs.filter(
    (proof) =>
      proof.destination === "pilot" &&
      proof.current &&
      !proof.commercial_artifact_id &&
      (proof.outcome === "declined" || proof.outcome === "no_response" || proof.outcome === "missing"),
  );
  const confirmed = buyerProofs.length > 0 ? buyerProofs : unlinkedPilotProofs;
  const confirmedStates = confirmed.map((proof) => proof.outcome);
  const confirmedState: TrackingState = confirmedStates.includes("paid")
    ? "recorded"
    : confirmedStates.includes("declined")
      ? "declined"
      : confirmedStates.includes("no_response")
        ? "no_response"
        : "unobserved";
  const answerState: TrackingState = declines.length
    ? "declined"
    : noResponse.length
      ? "no_response"
      : signed.length
        ? "recorded"
        : "unobserved";
  const answerDetail =
    declines.length || noResponse.length
      ? join([...declines, ...noResponse])
      : signed.length
        ? `Answered with a signed scope: ${join(signed)}.`
        : "The offer is open: no answer is recorded. Silence is not a decline, and it is not an acceptance.";
  const slots: TrackingSlot[] = [
    offers.length
      ? slot("offer", "The offer", "recorded", join(offers))
      : unobserved("offer", "The offer", "No scoped offer is recorded; there is nothing to answer yet."),
    authors.length || budgetOwner.length
      ? slot("decision_maker", "The decision maker", "recorded", join([...authors, ...budgetOwner]))
      : unobserved(
          "decision_maker",
          "The decision maker",
          "No purchase authority or budget-owner interview is recorded, so no one is named as able to approve the fee.",
        ),
    slot("decline_or_no_response", "Decline or no response", answerState, answerDetail),
    signed.length
      ? slot("signed_scope", "Signed scope", "recorded", join(signed))
      : unobserved("signed_scope", "Signed scope", "No signed scope is recorded; an offer is not an agreement."),
    invoices.length
      ? slot("fee_invoiced", "Fee invoiced", "recorded", join(invoices))
      : unobserved("fee_invoiced", "Fee invoiced", "No invoice is recorded; the fee is still a proposal."),
    cash.length
      ? slot("collection_or_refund", "Dated collection or refund", "recorded", join(cash))
      : unobserved(
          "collection_or_refund",
          "Dated collection or refund",
          "No dated receipt or refund is recorded. An invoice is not cash.",
        ),
    effort.length
      ? slot("delivery_effort", "Delivery effort", "recorded", effortDetail(effort))
      : unobserved(
          "delivery_effort",
          "Delivery effort",
          "No delivery measurement is linked; effort stays unobserved and is not set to zero.",
        ),
    confirmed.length
      ? slot(
          "buyer_confirmed_outcome",
          "Buyer-confirmed outcome",
          confirmedState,
          join(confirmed.map((proof) => `${proof.outcome} (${day(proof.observed_on) || "undated"}; ${(proof.support_kind ?? "no support kind").replaceAll("_", " ")})`)),
        )
      : unobserved(
          "buyer_confirmed_outcome",
          "Buyer-confirmed outcome",
          "No buyer's own receipt, refusal or silence supports this outcome yet.",
        ),
  ];
  const headline = `${real.length} pilot offer(s): ${declines.length} declined, ${noResponse.length} no response, ${signed.length} signed.`;
  return build("pilot", slots, headline);
}

function productTracking(input: TrackingInput): ArtifactTracking {
  const proofs = input.proofs.filter((proof) => proof.destination === "product_transfer" && proof.current);
  const syntheticIds = new Set(input.enrolments.filter((person) => person.synthetic).map((person) => person.id));
  const realProofs = proofs.filter((proof) => !syntheticIds.has(proof.enrolment_id));
  const deployments = realProofs.filter((proof) => proof.outcome === "measured");
  const label = (proof: FieldProof) =>
    input.enrolments.find((person) => person.id === proof.enrolment_id)?.participant_label ?? proof.enrolment_id;
  const signed = input.engagements
    .filter((entry) => entry.track === "buyer" && !entry.synthetic)
    .flatMap((entry) => recordsOf(entry, "signed_order"));
  const declined = input.engagements
    .filter((entry) => entry.track === "buyer" && kinds(entry).includes("scoped_offer") && entry.state === "declined")
    .flatMap((entry) => recordsOf(entry, "declined"));
  const declinedProofs = realProofs.filter((proof) => proof.outcome === "declined");
  const effort = linkedMeasurements(input.engagements, input.measurements);
  const retention = realProofs.filter((proof) => {
    const observed = day(proof.observed_on);
    return Boolean(proof.retention_basis) && effort.some((entry) => entry.period_start > observed);
  });
  const slots: TrackingSlot[] = [
    deployments.length
      ? slot(
          "independent_deployments",
          "Independent deployments",
          "recorded",
          join(deployments.map((proof) => `${label(proof)} · operator measurement · ${day(proof.observed_on) || "undated"}`)) +
            ` · ${syntheticIds.size} rehearsal(s) listed apart and counted nowhere`,
        )
      : unobserved(
          "independent_deployments",
          "Independent deployments",
          "No operator-measured deployment is recorded. A fork, demo or rehearsal is not a deployment.",
        ),
    signed.length
      ? slot("acceptance", "Acceptance", "recorded", join(signed.map((record) => `${record.scope} (${recordDate(record)})`)))
      : unobserved("acceptance", "Acceptance", "No signed agreement is recorded; interest is not acceptance."),
    retention.length
      ? slot("retention_after_window", "Retention after the agreed window", "recorded", join(retention.map(label)))
      : unobserved(
          "retention_after_window",
          "Retention after the agreed window",
          "No measurement starts after the deployment's observation window, so retention is unobserved.",
        ),
    effort.length
      ? slot("implementation_support_effort", "Implementation and support effort", "recorded", effortDetail(effort))
      : unobserved(
          "implementation_support_effort",
          "Implementation and support effort",
          "No implementation or support measurement is linked; the effort stays unobserved.",
        ),
    declined.length || declinedProofs.length
      ? slot(
          "buyer_declines",
          "What each buyer declined",
          "declined",
          join([
            ...declined.map((record) => `${record.scope} (${recordDate(record)})`),
            ...declinedProofs.map((proof) => `${label(proof)} declined (${day(proof.observed_on) || "undated"})`),
          ]),
        )
      : unobserved(
          "buyer_declines",
          "What each buyer declined",
          "No buyer decline is recorded. That absence is not evidence that every buyer accepted.",
        ),
  ];
  const headline = `${deployments.length} independent deployment(s), ${declined.length + declinedProofs.length} decline(s), ${syntheticIds.size} rehearsal(s) excluded.`;
  return build("product_transfer", slots, headline);
}

function careerTracking(input: TrackingInput): ArtifactTracking {
  const chains = careerEngagements(input.engagements).filter((entry) => !entry.synthetic);
  const submission = chains.flatMap((entry) => recordsOf(entry, "submission", "sample_reviewed"));
  const invitations = chains.flatMap((entry) => recordsOf(entry, "invitation"));
  const feedback = chains.flatMap((entry) => recordsOf(entry, "interview_feedback"));
  const offers = chains.flatMap((entry) => recordsOf(entry, "offer", "acceptance"));
  const noResponseChains = chains.filter((entry) => entry.state === "no_response");
  const declinedChains = chains.filter((entry) => entry.state === "declined");
  const invitationState: TrackingState = invitations.length
    ? "recorded"
    : noResponseChains.length
      ? "no_response"
      : declinedChains.length
        ? "declined"
        : "unobserved";
  const feedbackTitle = (record: (typeof feedback)[number]) =>
    record.evidence_source?.title ?? record.evidence_label ?? "the reviewer's note";
  const slots: TrackingSlot[] = [
    submission.length
      ? slot("submission", "Submission", "recorded", join(submission.map((record) => `${record.scope} (${recordDate(record)})`)))
      : unobserved("submission", "Submission", "No submission is recorded; nothing was sent to this employer."),
    invitations.length
      ? slot("invitation", "Invitation", "recorded", join(invitations.map((record) => `${record.scope} (${recordDate(record)})`)))
      : slot(
          "invitation",
          "Invitation",
          invitationState,
          noResponseChains.length
            ? "No invitation is recorded; the chain ends in no response. Silence is kept as its own record."
            : declinedChains.length
              ? "No invitation is recorded; the chain ends in a decline."
              : "No invitation is recorded yet. It is unobserved, not a no.",
        ),
    feedback.length
      ? slot(
          "interview",
          "Interview",
          "recorded",
          "An interview is recorded only through the feedback that followed it; the app has no separate interview event.",
        )
      : unobserved(
          "interview",
          "Interview",
          "No interview is recorded. The app has no separate interview event, so an interview is shown only where its feedback was supplied.",
        ),
    offers.length
      ? slot("follow_up_or_offer", "Follow-up or offer", "recorded", join(offers.map((record) => `${record.kind} · ${record.scope} (${recordDate(record)})`)))
      : slot(
          "follow_up_or_offer",
          "Follow-up or offer",
          noResponseChains.length ? "no_response" : declinedChains.length ? "declined" : "unobserved",
          noResponseChains.length
            ? "No follow-up or offer is recorded; the chain ends in no response."
            : declinedChains.length
              ? "No follow-up or offer is recorded; the chain ends in a decline."
              : "No follow-up or offer is recorded yet.",
        ),
    feedback.length
      ? slot(
          "interviewer_feedback",
          "Interviewer feedback (where supplied)",
          "recorded",
          join(feedback.map((record) => `${feedbackTitle(record)} (${recordDate(record)})`)),
        )
      : unobserved(
          "interviewer_feedback",
          "Interviewer feedback (where supplied)",
          "No interviewer feedback was supplied. Without it, no claim is made about what this page contributed.",
        ),
  ];
  const headline = `${chains.length} career record(s): ${submission.length} submitted, ${invitations.length} invited, ${noResponseChains.length} no response, ${declinedChains.length} declined.`;
  return build("interview", slots, headline);
}

/** The one entry point the panel and the tests use. */
export function trackingFor(audience: TrackingAudience, input: TrackingInput): ArtifactTracking {
  if (audience === "product_transfer") return productTracking(input);
  if (audience === "interview") return careerTracking(input);
  return pilotTracking(input);
}