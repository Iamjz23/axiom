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

/** Why an amendment cannot be sent yet, or null when it can. */
export function amendmentProblem(input: { field: string; value: string; reason: string }): string | null {
  if (!AMENDABLE_FIELDS.some((entry) => entry.field === input.field)) {
    return "Choose which preregistered field is changing.";
  }
  if (!input.value.trim()) return "A preregistered field cannot be blanked; give the new value.";
  if (!input.reason.trim()) return "Say why the field is changing; an amendment without a reason is refused.";
  return null;
}

/** One dated line of the amendment history. */
export function amendmentLine(amendment: TrialAmendment): string {
  const when = amendment.amended_at.slice(0, 10);
  const who = amendment.amended_by ? ` by ${amendment.amended_by}` : "";
  return (
    `${when} · ${amendableLabel(amendment.field)}: ${amendment.previous_value ?? "not set"} → ` +
    `${amendment.new_value}${who} · reason: ${amendment.reason}`
  );
}

/** The fields whose value in force differs from the one declared. */
export function amendedFieldLabels(trial: Pick<Trial, "amended_fields">): string[] {
  return (trial.amended_fields ?? []).map(amendableLabel);
}
