import type { ArtifactKind, ArtifactRecord, Engagement } from "../api/artifacts";
import { currencyExponent, formatMoney, isIsoCurrency } from "./format";
import type { FieldProof, FirstDayInput, ProofOutcome } from "./fieldRecords";
import type { Measurement, ReviewRow } from "../api/artifacts";

/**
 * W9: the field forms for the gaps the first field notes found (G1-G8). Pure rules only; the
 * server stays the authority. Each rule here is the same refusal the server makes, so a button
 * is disabled for the reason the server would give.
 */

// ------------------------------------------------------------------ clock times
const CLOCK = /^([01]\d|2[0-3]):[0-5]\d$/;
const TASK_OFFSET = /^\d{1,3}:[0-5]\d$/;

/** A session's clock start and end (HH:MM on the record's own date): both or neither, not backwards. */
export function clockProblem(start: string, end: string): string | null {
  const a = start.trim();
  const b = end.trim();
  if (!a && !b) return null;
  if (!a || !b) return "Give both the clock start and the clock end, or leave both blank.";
  if (!CLOCK.test(a) || !CLOCK.test(b)) return "A clock time is HH:MM on a 24 hour clock.";
  if (b < a) return "The session ends before it starts; a session across midnight is two records.";
  return null;
}

/** The clock pair as the server stores it; blank stays a date-only record (null). */
export function clockFields(start: string, end: string): { started_clock: string | null; ended_clock: string | null } {
  return { started_clock: start.trim() || null, ended_clock: end.trim() || null };
}

function taskSeconds(value: string): number {
  if (TASK_OFFSET.test(value)) {
    const [minutes, seconds] = value.split(":").map(Number);
    return minutes * 60 + seconds;
  }
  return Date.parse(value);
}

/** A usability task's start and end: mm:ss into the session, or a timestamp; both of one kind. */
export function taskTimeProblem(start: string, end: string): string | null {
  const a = start.trim();
  const b = end.trim();
  if (!a && !b) return null;
  if (!a || !b) return "Give both the task start and the task end, or leave both blank.";
  const offsets = [a, b].map((value) => TASK_OFFSET.test(value));
  if (offsets[0] !== offsets[1]) return "A task's start and end are both mm:ss or both timestamps.";
  if (!offsets[0] && [a, b].some((value) => Number.isNaN(Date.parse(value)))) {
    return "A task time is mm:ss (for example 04:30) or a timestamp.";
  }
  if (taskSeconds(b) < taskSeconds(a)) return "The task ends before it starts.";
  return null;
}

/** How a record shows when it happened: the date, then the clock times when both were taken. */
export function whenLine(day: string, start?: string | null, end?: string | null): string {
  const date = day.slice(0, 10);
  return start && end ? `${date} ${start}-${end}` : date;
}

// ------------------------------------------------------------------ confidence
/** The learner's own confidence before the example was opened: a whole number from 0 to 100, or blank. */
export function confidenceProblem(value: string): string | null {
  const text = value.trim();
  if (!text) return null;
  if (!/^\d{1,3}$/.test(text) || Number(text) > 100) return "Confidence is a whole number from 0 to 100.";
  return null;
}

// ------------------------------------------------------------------ first day
export type FirstDayDraft = {
  enrolmentId: string;
  caseKey: string;
  startedOn: string;
  startClock: string;
  endClock: string;
  wholeMinutes: string;
  explainMinutes: string;
  confidence: string;
  /** The finalized protocol assessment of this case that grades the day; blank leaves it not graded. */
  assessmentId: string;
  /** The recorded pretest of this case; blank records none. */
  pretestId: string;
  practitioner: boolean;
  help: string;
  omissions: string;
  recorder: string;
};

/** The first-day record the form sends. The pass is never typed: only the links are. */
export function firstDayInput(draft: FirstDayDraft): FirstDayInput {
  return {
    enrolment_id: draft.enrolmentId,
    case_key: draft.caseKey.trim(),
    started_at: draft.startedOn,
    ...clockFields(draft.startClock, draft.endClock),
    learner_confidence: draft.confidence.trim() ? Number(draft.confidence) : null,
    whole_session_minutes: draft.wholeMinutes ? Number(draft.wholeMinutes) : null,
    explanation_minutes: draft.explainMinutes ? Number(draft.explainMinutes) : null,
    protocol_assessment_id: draft.assessmentId || null,
    pretest_assessment_id: draft.pretestId || null,
    practitioner_exception: draft.practitioner,
    help_used: draft.help.split(",").map((item) => item.trim()).filter(Boolean),
    omissions: draft.omissions.trim(),
    recorded_by: draft.recorder,
  };
}

/**
 * The value a picker may submit: the current choice only while it is still one of the options on
 * offer, else blank. A choice made under an earlier outcome, participant, learner or date is dropped.
 */
export function effectiveChoice(value: string, options: Array<{ id: string }>): string {
  return options.some((option) => option.id === value) ? value : "";
}

/**
 * The pretests a first day may link: this learner's own (by name), recorded on or before the day the
 * first day starts, and not already another learner's pretest. The server enforces the same rules.
 */
export function pretestChoices<
  T extends { id: string; learner?: string | null; created_at: string; observed_at?: string | null },
>(
  assessments: T[],
  learnerLabel: string,
  startedOn: string,
  firstDays: Array<{ enrolment_id: string; pretest?: { assessment_id: string } | null }>,
  enrolmentId: string,
): T[] {
  const name = learnerLabel.trim().toLowerCase();
  if (!name) return [];
  const taken = new Set(
    firstDays.filter((day) => day.enrolment_id !== enrolmentId && day.pretest).map((day) => day.pretest?.assessment_id),
  );
  return assessments.filter(
    (item) =>
      (item.learner ?? "").trim().toLowerCase() === name &&
      (!startedOn || (item.observed_at ?? item.created_at).slice(0, 10) <= startedOn) &&
      !taken.has(item.id),
  );
}

// ------------------------------------------------------------------ commercial artifacts
export type ArtifactChoice = { kind: ArtifactKind; label: string; track: "buyer" | "career"; money: boolean };

/**
 * The commercial records the form takes, with the track each belongs to. The first group are the
 * records named for destination proof; the leading steps let a chain be started in the browser, since
 * the server only lets a signed order follow an offer and a receipt follow an invoice.
 */
export const ARTIFACT_CHOICES: ArtifactChoice[] = [
  { kind: "signed_order", label: "Signed order", track: "buyer", money: false },
  { kind: "invoice", label: "Invoice", track: "buyer", money: true },
  { kind: "cash_receipt", label: "Cash receipt", track: "buyer", money: true },
  { kind: "refund", label: "Refund", track: "buyer", money: true },
  { kind: "declined", label: "Declined", track: "buyer", money: false },
  { kind: "no_response", label: "No response", track: "buyer", money: false },
  { kind: "interview_feedback", label: "Interview feedback", track: "career", money: false },
  { kind: "customer_problem", label: "Customer problem (starts a buyer chain)", track: "buyer", money: false },
  { kind: "sample_shared", label: "Sample shared", track: "buyer", money: false },
  { kind: "scoped_offer", label: "Scoped offer", track: "buyer", money: false },
  { kind: "submission", label: "Submission (starts a career chain)", track: "career", money: false },
  { kind: "sample_reviewed", label: "Sample reviewed", track: "career", money: false },
];

/** What may open a new chain: the server's first allowed step on each track. */
export const CHAIN_STARTS: ArtifactKind[] = ["customer_problem", "submission", "sample_reviewed"];

/** The kinds that must state an amount and the day their event happened. */
export const MONEY_RECORDS: ArtifactKind[] = ["invoice", "cash_receipt", "refund"];
/** The kinds that claim an outcome and so need a source version, not just a label. */
export const NEEDS_SOURCE: ArtifactKind[] = ["signed_order", "invoice", "cash_receipt", "refund", "interview_feedback"];

/**
 * Exact whole minor units from a typed amount (no floats), in the currency's own ISO 4217 exponent:
 * "2400" CAD -> "240000", "2400" JPY -> "2400", "2.5" KWD -> "2500". Zero is not an amount.
 */
export function toMinorUnits(text: string, currency = "CAD"): string | null {
  const exponent = currencyExponent(currency);
  const match = /^(\d{1,12})(?:\.(\d+))?$/.exec(text.trim());
  if (!match) return null;
  const fraction = match[2] ?? "";
  if (fraction.length > exponent) return null;
  const minor = BigInt(match[1]) * 10n ** BigInt(exponent) + BigInt(fraction.padEnd(exponent, "0") || "0");
  return minor > 0n ? minor.toString() : null;
}

/** The counterparty is named by role, never by a person's name, inside the record's scope text. */
export function scopeWithCounterparty(subject: string, role: string): string {
  return `${subject.trim()} · counterparty: ${role.trim()}`;
}

export type ArtifactDraft = {
  kind: ArtifactKind;
  /** Continue this engagement; blank starts a new one on the kind's track. */
  engagementId: string;
  subject: string;
  counterpartyRole: string;
  occurredOn: string;
  amount: string;
  currency: string;
  sourceId: string;
  locator: string;
  synthetic: boolean;
  recorder: string;
};

/** Why the form cannot be submitted yet, mirroring the server's refusals; null when it can. */
export function artifactProblem(draft: ArtifactDraft): string | null {
  const choice = ARTIFACT_CHOICES.find((entry) => entry.kind === draft.kind);
  if (!choice) return "Choose what kind of record this is.";
  if (!draft.subject.trim()) return "Say what the record is about.";
  if (!draft.counterpartyRole.trim()) return "Name the counterparty by role (for example buyer, budget owner).";
  if (!draft.recorder.trim()) return "Name who is recording.";
  if (MONEY_RECORDS.includes(draft.kind)) {
    if (!draft.occurredOn) return "A money record states the day its event happened.";
    if (!isIsoCurrency(draft.currency)) {
      return `${draft.currency.trim() || "That"} is not an ISO 4217 currency code; use one such as CAD, USD or JPY.`;
    }
    const places = currencyExponent(draft.currency);
    if (toMinorUnits(draft.amount, draft.currency) === null) {
      return `An amount is a number above zero with at most ${places} decimal${places === 1 ? "" : "s"} in ${draft.currency.trim() || "this currency"}, for example ${places ? "2400 or 12.50" : "2400"}.`;
    }
  }
  if (NEEDS_SOURCE.includes(draft.kind) && !draft.sourceId) {
    return "This record claims an outcome: pick the source that shows it.";
  }
  if (!draft.sourceId && !draft.locator.trim()) return "Name where the evidence is held (a source, or a locator).";
  return null;
}

/** The body the form posts. A synthetic record is flagged as one; it never becomes real money. */
export function artifactBody(draft: ArtifactDraft) {
  const choice = ARTIFACT_CHOICES.find((entry) => entry.kind === draft.kind) as ArtifactChoice;
  const money = MONEY_RECORDS.includes(draft.kind);
  return {
    track: draft.engagementId ? undefined : choice.track,
    engagement_id: draft.engagementId || null,
    kind: draft.kind,
    scope: scopeWithCounterparty(draft.subject, draft.counterpartyRole),
    evidence_source_id: draft.sourceId || null,
    evidence_label: draft.locator.trim() || null,
    amount_minor: money ? toMinorUnits(draft.amount, draft.currency.trim()) : null,
    currency: money ? draft.currency.trim() : null,
    occurred_on: draft.occurredOn || null,
    synthetic: draft.synthetic,
    created_by: draft.recorder.trim(),
  };
}

/** What a commercial record states about money. A rehearsal record states none, whatever amount it names. */
export function artifactMoneyLine(record: Pick<ArtifactRecord, "amount_minor" | "currency" | "synthetic">): string {
  // The integer decides: the text "0" is truthy, and a zero amount is no money.
  if (record.amount_minor === null || record.amount_minor === undefined || !/^\d+$/.test(record.amount_minor)) return "no amount";
  if (BigInt(record.amount_minor) <= 0n) return "no amount";
  if (record.synthetic) return "rehearsal: states no real money";
  return formatMoney(record.amount_minor, record.currency ?? "CAD");
}

const WANTED: Partial<Record<ProofOutcome, ArtifactKind>> = {
  paid: "cash_receipt",
  refunded: "refund",
  assessed: "interview_feedback",
};

export type PickableArtifact = { id: string; label: string };

/**
 * The records a destination proof may pick: only the kind its outcome is supported by, and only a
 * rehearsal record for a rehearsal participant (a real person is never backed by a rehearsal).
 */
export function pickableArtifacts(
  outcome: ProofOutcome,
  participantSynthetic: boolean,
  engagements: Engagement[],
  proofs: Array<Pick<FieldProof, "enrolment_id" | "commercial_artifact_id" | "current">> = [],
  participantId = "",
): PickableArtifact[] {
  const wanted = WANTED[outcome];
  if (!wanted) return [];
  // A record already backing another participant's current proof is not offered (one record, one proof).
  const taken = new Set(
    proofs
      .filter((proof) => proof.current && proof.commercial_artifact_id && proof.enrolment_id !== participantId)
      .map((proof) => proof.commercial_artifact_id),
  );
  return engagements
    .flatMap((engagement) => engagement.history)
    .filter((record) => record.kind === wanted && record.synthetic === participantSynthetic && !taken.has(record.id))
    .map((record) => ({
      id: record.id,
      label: `${record.kind.replace(/_/g, " ")}, ${record.occurred_on ?? "date unknown"}, ${artifactMoneyLine(record)}${record.synthetic ? " (rehearsal)" : ""} · ${record.scope}`,
    }));
}

/** The synthetic flag a new record must carry: the chain's own when continuing one, else what the user chose. */
export function recordSynthetic(chain: Pick<Engagement, "synthetic"> | undefined, chosen: boolean): boolean {
  return chain ? chain.synthetic : chosen;
}

/**
 * A process result may cite only the after-the-change (intervention) figure that an independent
 * reviewer reproduced and accepted, and which no later correction has replaced.
 */
export function pickableMeasurements(
  measurements: Measurement[],
  reviews: Record<string, ReviewRow[]>,
): Measurement[] {
  return measurements.filter(
    (item) =>
      item.status === "observed" &&
      item.role === "intervention" &&
      item.current !== false &&
      (reviews[item.id] ?? []).some(
        (entry) => entry.current && entry.independent && entry.decision === "accepted" && entry.value_match,
      ),
  );
}

/** The records an engagement may take next; a new chain may only start where the server lets one start. */
export function nextChoices(engagement: Engagement | undefined): ArtifactChoice[] {
  if (!engagement) return ARTIFACT_CHOICES.filter((choice) => CHAIN_STARTS.includes(choice.kind));
  return ARTIFACT_CHOICES.filter((choice) => engagement.allowed_next.includes(choice.kind));
}

// ------------------------------------------------------------------ trial measurements
export type MeasurementDraft = {
  trialId: string;
  definitionId: string;
  role: "baseline" | "intervention";
  numerator: string;
  denominator: string;
  observedOn: string;
  sourceId: string;
  rowLocator: string;
  limits: string;
  recorder: string;
};

const DECIMAL = /^\d{1,15}(\.\d{1,6})?$/;

/** Why the typed measurement cannot be recorded yet; null when it can. */
export function measurementProblem(draft: MeasurementDraft): string | null {
  if (!draft.trialId) return "Choose the trial.";
  if (!draft.definitionId) return "Choose a measurement definition.";
  if (!DECIMAL.test(draft.numerator.trim())) return "The numerator is a non-negative number.";
  if (!DECIMAL.test(draft.denominator.trim()) || Number(draft.denominator) === 0) {
    return "The denominator is a number above zero; an empty denominator has no ratio.";
  }
  if (!draft.observedOn) return "Give the date it was observed.";
  if (!draft.sourceId) return "Pick the source the figure comes from.";
  if (!draft.rowLocator.trim()) return "Name the row or cell in the source (for example row 14).";
  if (!draft.limits.trim()) return "State what the figure cannot be attributed to.";
  return null;
}

/** The measurement body: one observed day, a numerator over a denominator, and the row it comes from. */
export function measurementBody(draft: MeasurementDraft) {
  return {
    definition_id: draft.definitionId,
    role: draft.role,
    period_start: draft.observedOn,
    period_end: draft.observedOn,
    status: "observed" as const,
    numerator: draft.numerator.trim(),
    denominator: draft.denominator.trim(),
    attribution_limits: draft.limits.trim(),
    sources: [{ source_id: draft.sourceId, row_locator: draft.rowLocator.trim() }],
    recorded_by: draft.recorder.trim() || null,
  };
}
