/**
 * The six typed change operators (handbook section 6.4).
 *
 * "Begin with a small set of typed change operators. Each operation names the
 * affected field or step, before/after state, responsible person, implementation
 * burden, affected guard, evidence requirement and rollback. The operator is
 * portable; the inputs, owners and economics are local."
 *
 * Every proposal must name one of these, because a proposal that names none is
 * a shorter label rather than an operational change.
 */

export type OperatorId =
  | "collect_earlier"
  | "standardize_artifact"
  | "batch_compatible"
  | "assist_and_review"
  | "change_ownership"
  | "change_offer";

export type Operator = {
  id: OperatorId;
  label: string;
  /** What the edit does to the baseline case. */
  edit: string;
  /** The countercase the proposal must answer before it earns a delta. */
  countercase: string;
};

export const OPERATORS: Operator[] = [
  {
    id: "collect_earlier",
    label: "Collect information earlier",
    edit:
      "Move validation before queue admission; add requester effort and rejection/retry handling.",
    countercase: "Inputs arrive later, or the form causes abandonment.",
  },
  {
    id: "standardize_artifact",
    label: "Standardize an artifact",
    edit:
      "Replace free text with a reviewed specification or a stable case key; charge setup and exception review.",
    countercase: "A legitimate atypical case is rejected or misclassified.",
  },
  {
    id: "batch_compatible",
    label: "Batch compatible work",
    edit:
      "Set batch size and setup, change the service promise and eligibility; keep a separate rush route on a fork.",
    countercase: "Compatible demand misses the batching cutoff, or the buyer cannot wait.",
  },
  {
    id: "assist_and_review",
    label: "Assist and review",
    edit:
      "Add machine time, repeat costs, human review, approval and a manual recovery path.",
    countercase: "Poor inputs raise reviewer touch time enough to erase the gain.",
  },
  {
    id: "change_ownership",
    label: "Change ownership",
    edit:
      "Reassign a step or authority only when permitted; charge the new pool and check its availability, competence and acceptance.",
    countercase:
      "Transferred work accumulates in a less visible pool, or the permission is missing.",
  },
  {
    id: "change_offer",
    label: "Change the offer",
    edit:
      "Change the paid unit, terms, inclusion or service level; freeze a common cohort or present the two offers separately.",
    countercase:
      "The apparent margin depends on a different buyer accepting a different promise.",
  },
];

export function operatorById(id: string | null | undefined): Operator | null {
  if (!id) return null;
  return OPERATORS.find((operator) => operator.id === id) ?? null;
}

/** A proposal is typed only when it names a known operator. */
export function isOperator(id: string | null | undefined): id is OperatorId {
  return Boolean(operatorById(id));
}

/**
 * The two preset ids that shipped before the presets carried their operator's
 * own id. A saved loop candidate, test or bookmark may still name them; the
 * alias resolves to the same executable preset, never to a second proposal.
 */
export const PRESET_ALIASES: Record<string, OperatorId> = {
  prefill_inputs: "collect_earlier",
  assist_review: "assist_and_review",
};

/** The operator id a preset id or a legacy alias names. */
export function presetIdForAlias(id: string): string {
  return PRESET_ALIASES[id] ?? id;
}
