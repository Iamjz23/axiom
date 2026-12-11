/**
 * Cross-notebook outcome search (handbook M6.3 / PROOF-3), client side.
 *
 * Pure: it builds the query, names the empty state, and writes the sample as the
 * numerator over the denominator the server returned. It never computes a rate
 * from percentages and never averages two of them; a rate is shown beside the
 * counts it came from, and a pooled group is the server's summed counts.
 */

/** The state shown when no field outcome matches. The wording is the handbook's. */
export const NO_MATCHING_OUTCOMES = "no matching field outcomes";

export type OutcomeName = "failed" | "inconclusive" | "favorable";

export type OutcomeSample = {
  numerator: number | null;
  denominator: number | null;
  measure_key: string;
  period: string;
  note: string;
};

export type OutcomeMatch = {
  id: string;
  own_notebook: boolean;
  title: string;
  outcome: OutcomeName;
  proof_level: string;
  review_status: "draft" | "reviewed";
  context: {
    mechanism: string;
    sector: string;
    cohort: string;
    unit: string;
    scale: string;
    constraint: string;
  };
  sample: OutcomeSample;
  adverse_cases: string;
  /**
   * R3-2: the trial behind this result had an authority, its threshold, baseline
   * or comparison method amended after data existed. Said plainly, with no names.
   */
  trial_controls_amended_after_data?: boolean;
  portability: { transferable: boolean; limitations: string };
  pattern: string;
  applicability_questions: string[];
};

export type PooledGroup = {
  measure_key: string;
  unit: string;
  period: string;
  cohort: string;
  ids: string[];
  numerator: number;
  denominator: number;
};

export type OutcomeSearchResult = {
  /** The rendered page: at most 200 results. */
  items: OutcomeMatch[];
  /** Every visible result, which is what counts and pooled groups cover. */
  total: number;
  /** True when more results matched than the page shows. */
  truncated: boolean;
  counts: Record<OutcomeName, number>;
  pooled: { groups: PooledGroup[]; not_pooled: Array<{ id: string; reason: string }> };
  empty: boolean;
  message: string | null;
  withdrawn_excluded: number;
  note: string;
};

export type OutcomeFilters = {
  q: string;
  mechanism: string;
  sector: string;
  cohort: string;
  scale: string;
  constraint: string;
  proof_level: string;
  outcome: string;
  reviewed_only: boolean;
};

export const EMPTY_FILTERS: OutcomeFilters = {
  q: "",
  mechanism: "",
  sector: "",
  cohort: "",
  scale: "",
  constraint: "",
  proof_level: "",
  outcome: "",
  reviewed_only: false,
};

/** Only the filters the person filled in; an empty field never narrows a search. */
export function searchQuery(filters: OutcomeFilters, blueprintId: string | null): string {
  const query = new URLSearchParams();
  for (const [key, value] of Object.entries(filters)) {
    if (key === "reviewed_only") continue;
    const text = String(value).trim();
    if (text) query.set(key, text);
  }
  if (filters.reviewed_only) query.set("reviewed_only", "1");
  if (blueprintId) query.set("blueprint_id", blueprintId);
  return query.toString();
}

/**
 * A sample as it was counted: "7 of 40". The percentage, when shown, is derived
 * from these two numbers for this one result and never from another result's.
 */
export function sampleLabel(sample: OutcomeSample): string {
  const { numerator, denominator } = sample;
  if (numerator === null || denominator === null || denominator <= 0) return "no sample recorded";
  const share = Math.round((numerator / denominator) * 1000) / 10;
  return `${numerator} of ${denominator} (${share}%)`;
}

export function pooledLabel(group: PooledGroup): string {
  const share = group.denominator > 0 ? Math.round((group.numerator / group.denominator) * 1000) / 10 : 0;
  return `${group.numerator} of ${group.denominator} (${share}%) across ${group.ids.length} results counted as “${group.measure_key}” over ${group.period}`;
}

/** The text the empty state shows: the server's, and the handbook's if it sent none. */
export function emptyMessage(result: Pick<OutcomeSearchResult, "empty" | "message">): string | null {
  if (!result.empty) return null;
  return result.message ?? NO_MATCHING_OUTCOMES;
}

export type PatternDraft = {
  title: string;
  mechanism: string;
  sector: string;
  cohort: string;
  unit: string;
  scale: string;
  constraint: string;
  proof_level: "reviewed" | "observed" | "assumed" | "inferred";
  outcome: OutcomeName;
  pattern: string;
  limitations: string;
  numerator: string;
  denominator: string;
  measure_key: string;
  period: string;
  sample_note: string;
  adverse_cases: string;
  transferable: boolean;
};

export const EMPTY_DRAFT: PatternDraft = {
  title: "",
  mechanism: "",
  sector: "",
  cohort: "",
  unit: "",
  scale: "",
  constraint: "",
  proof_level: "observed",
  outcome: "failed",
  pattern: "",
  limitations: "",
  numerator: "",
  denominator: "",
  measure_key: "",
  period: "",
  sample_note: "",
  adverse_cases: "",
  transferable: false,
};

/** Why a draft cannot be saved yet, or null. The server checks the same rules again. */
export function draftProblem(draft: PatternDraft): string | null {
  for (const field of ["title", "mechanism", "sector", "cohort", "unit", "scale", "constraint", "pattern"] as const) {
    if (!draft[field].trim()) return `State the ${field}.`;
  }
  const numerator = draft.numerator.trim();
  const denominator = draft.denominator.trim();
  if ((numerator === "") !== (denominator === "")) {
    return "A sample is a numerator over a denominator: give both or neither.";
  }
  if (numerator !== "") {
    if (!/^\d+$/.test(numerator) || !/^\d+$/.test(denominator)) return "A sample is two whole numbers.";
    if (Number(denominator) < 1 || Number(numerator) > Number(denominator)) {
      return "The denominator is at least one and the numerator does not exceed it.";
    }
    if (!draft.measure_key.trim() || !draft.period.trim()) {
      return "Name the definition and the period the sample was counted under, or leave the sample empty.";
    }
  }
  return null;
}

/** The request body for a draft. Blank optional text is left out, not sent as "". */
export function draftBody(draft: PatternDraft): Record<string, unknown> {
  const body: Record<string, unknown> = {
    title: draft.title.trim(),
    mechanism: draft.mechanism.trim(),
    sector: draft.sector.trim(),
    cohort: draft.cohort.trim(),
    unit: draft.unit.trim(),
    scale: draft.scale.trim(),
    constraint: draft.constraint.trim(),
    proof_level: draft.proof_level,
    outcome: draft.outcome,
    pattern: draft.pattern.trim(),
    transferable: draft.transferable,
  };
  for (const key of ["limitations", "measure_key", "period", "sample_note", "adverse_cases"] as const) {
    if (draft[key].trim()) body[key] = draft[key].trim();
  }
  if (draft.numerator.trim() !== "") {
    body.numerator = Number(draft.numerator);
    body.denominator = Number(draft.denominator);
  }
  return body;
}

/** The caution an outcome carries when its trial's controls moved after data (R3-2). */
export function controlsAmendedNote(item: Pick<OutcomeMatch, "trial_controls_amended_after_data">): string | null {
  return item.trial_controls_amended_after_data
    ? "Trial controls (authority, threshold, baseline or method) were amended after data existed."
    : null;
}
