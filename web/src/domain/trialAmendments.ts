import type { Trial, TrialAmendment } from "../api/client";

/**
 * R2-2 / D-43: the preregistered fields a trial may correct, in the words the
 * screen uses. A correction is appended with its reason; the value the trial was
 * declared with is never overwritten, so the panel shows both.
 */
export const AMENDABLE_FIELDS: ReadonlyArray<{ field: keyof Trial & string; label: string }> = [
  { field: "approver", label: "Approver" },
  { field: "stopper", label: "Stopper" },
  { field: "period", label: "Period" },
  { field: "exception_handling", label: "Exception handling" },
  { field: "rollback", label: "Rollback" },
  { field: "next_review", label: "Next review" },
  { field: "threshold", label: "Threshold" },
  { field: "baseline", label: "Baseline" },
  { field: "comparison_method", label: "Comparison method" },
  { field: "schedule", label: "Schedule" },
  { field: "data_custodian", label: "Data custodian" },
  { field: "shifted_burden", label: "Shifted burden" },
];

export function amendableLabel(field: string): string {
  return AMENDABLE_FIELDS.find((entry) => entry.field === field)?.label ?? field;
}

/**
 * R3-2: who may approve, stop or hold the data of a trial, and the bar it is
 * judged by. The server marks an amendment to one of these "amended after data"
 * when an observation or a verdict already existed; this list only says which
 * fields to warn about before sending.
 */
export const AMENDED_AFTER_DATA_FIELDS: ReadonlyArray<string> = [
  "approver",
  "stopper",
  "data_custodian",
  "threshold",
  "baseline",
  "comparison_method",
];

/** The two fields the server refuses to move once a verdict exists. */
export const FROZEN_AFTER_VERDICT_FIELDS: ReadonlyArray<string> = ["threshold", "comparison_method"];

export const AMENDED_AFTER_DATA = "amended after data";

/** Why an amendment cannot be sent yet, or null when it can. */
export function amendmentProblem(input: {
  field: string;
  value: string;
  reason: string;
  amendedBy: string;
}): string | null {
  if (!AMENDABLE_FIELDS.some((entry) => entry.field === input.field)) {
    return "Choose which preregistered field is changing.";
  }
  if (!input.value.trim()) return "A preregistered field cannot be blanked; give the new value.";
  if (!input.reason.trim()) return "Say why the field is changing; an amendment without a reason is refused.";
  if (!input.amendedBy.trim()) return "Name who is making the amendment; a correction nobody owns is refused.";
  return null;
}

/**
 * What the amend form says about the chosen field before it is sent, or null when
 * it is an ordinary correction. Mirrors the server, which decides.
 */
export function amendmentWarning(
  trial: Pick<Trial, "operator_verdict" | "observations">,
  field: string,
): string | null {
  const verdictGiven = trial.operator_verdict !== "pending";
  const hasData = verdictGiven || (trial.observations?.length ?? 0) > 0;
  if (verdictGiven && FROZEN_AFTER_VERDICT_FIELDS.includes(field)) {
    return (
      `${amendableLabel(field)} cannot be amended after the verdict: a verdict reached under one ` +
      "bar is not re-judged under another. Open a new trial with the new bar."
    );
  }
  if (hasData && AMENDED_AFTER_DATA_FIELDS.includes(field)) {
    return (
      `${amendableLabel(field)} will be recorded as ${AMENDED_AFTER_DATA}: an observation or a ` +
      "verdict already exists."
    );
  }
  return null;
}

/** One dated line of the amendment history. */
export function amendmentLine(amendment: TrialAmendment): string {
  const when = amendment.amended_at.slice(0, 10);
  const who = amendment.amended_by ? ` by ${amendment.amended_by}` : "";
  return (
    `${when} · ${amendableLabel(amendment.field)}: ${amendment.previous_value ?? "not set"} → ` +
    `${amendment.new_value}${who} · reason: ${amendment.reason}` +
    (amendment.after_data ? ` · ${AMENDED_AFTER_DATA}` : "")
  );
}

/** The fields whose value in force differs from the one declared. */
export function amendedFieldLabels(trial: Pick<Trial, "amended_fields">): string[] {
  return (trial.amended_fields ?? []).map(amendableLabel);
}

/** The authority and threshold fields amended once data or a verdict existed. */
export function amendedAfterDataLabels(trial: Pick<Trial, "amended_after_data">): string[] {
  return (trial.amended_after_data ?? []).map(amendableLabel);
}

/**
 * The sentence an outward view of the trial's controls carries when any of them
 * moved after data existed, or null when none did.
 */
export function amendedAfterDataNote(trial: Pick<Trial, "amended_after_data">): string | null {
  const labels = amendedAfterDataLabels(trial);
  if (labels.length === 0) return null;
  return `${labels.join(", ")}: ${AMENDED_AFTER_DATA}.`;
}

/** R5-10: the compared run's verification status, in the words the trial panel uses. */
export function runStatusLabel(status: Trial["decision_run_status"]): string {
  switch (status) {
    case "verified":
      return "replay-verified";
    case "mismatch":
      return "replay DISAGREES with its recorded numbers";
    case "historical_unverified":
      return "not replay-verified";
    default:
      return "run status unknown";
  }
}

/** R5-10: the line shown when a trial is preregistered against a run that was not verified. */
export function preregisteredOnUnverified(status: Trial["decision_run_status"]): string {
  return status === "mismatch"
    ? "This trial is preregistered against a frozen run whose replay disagrees with its recorded numbers. The prediction rests on figures nothing has confirmed."
    : "This trial is preregistered against a frozen run that is not replay-verified. The prediction rests on the displayed figures, not on a confirmed replay.";
}
