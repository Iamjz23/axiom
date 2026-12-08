/**
 * Handbook section 8, field-experience step 6:
 *
 *   "Score the three-minute explanation against the v3 rubric: payer/output,
 *    accountable handoff, binding constraint, alternative trade-off and a
 *    reversing observation. Retain the handbook's at least 4/5 unaided with the
 *    binding constraint correct criterion. Save one thing the learner could not
 *    answer and the artifact or person needed next."
 *
 * The product already had a practice mastery rule (two unaided 2/2 attempts),
 * which answers a different question: can the learner recall this case? The
 * field rubric asks whether a person can explain one real decision out loud, to
 * somebody who was not there. This module is that rubric, kept separate so the
 * two rules cannot be confused for one another.
 */

export type RubricElement =
  | "payer_or_output"
  | "accountable_handoff"
  | "binding_constraint"
  | "alternative_tradeoff"
  | "reversing_observation";

export const RUBRIC_ELEMENTS: Array<{ id: RubricElement; label: string; asks: string }> = [
  {
    id: "payer_or_output",
    label: "Payer or output",
    asks: "Who pays for this, or what does it produce, in one sentence?",
  },
  {
    id: "accountable_handoff",
    label: "Accountable handoff",
    asks: "Who can release the work, and what exactly do they receive?",
  },
  {
    id: "binding_constraint",
    label: "Binding constraint",
    asks: "What actually limits the outcome today?",
  },
  {
    id: "alternative_tradeoff",
    label: "Alternative trade-off",
    asks: "What does the proposed change cost, and who carries it?",
  },
  {
    id: "reversing_observation",
    label: "Reversing observation",
    asks: "What would you have to see to change this recommendation?",
  },
];

export type RubricMark = {
  element: RubricElement;
  /** The learner named it without help. */
  unaided: boolean;
  /** The operator's note, in their own words. */
  note: string;
};

export type RubricRecord = {
  marks: RubricMark[];
  /** True only when the binding constraint was marked unaided. */
  bindingConstraintCorrect: boolean;
  unaidedCount: number;
  /** At least four of five, unaided, with the binding constraint right. */
  passed: boolean;
  /** Handbook 8: "Save one thing the learner could not answer." */
  unanswered: string;
  /** "...and the artifact or person needed next." */
  nextEvidence: string;
};

export const RUBRIC_THRESHOLD = 4;

/**
 * Score the explanation. The threshold is 4/5 unaided AND the binding constraint
 * correct: a learner who names four elements but not the constraint has not shown
 * they understand what limits the work, which is the thing the field visit exists
 * to establish.
 */
export function scoreRubric(input: {
  marks: RubricMark[];
  unanswered?: string | null;
  nextEvidence?: string | null;
}): RubricRecord {
  const byElement = new Map(input.marks.map((mark) => [mark.element, mark]));
  const marks = RUBRIC_ELEMENTS.map((element) => {
    const recorded = byElement.get(element.id);
    return (
      recorded ?? { element: element.id, unaided: false, note: "not recorded" }
    );
  });
  const unaidedCount = marks.filter((mark) => mark.unaided).length;
  const bindingConstraintCorrect = byElement.get("binding_constraint")?.unaided === true;
  return {
    marks,
    bindingConstraintCorrect,
    unaidedCount,
    passed: unaidedCount >= RUBRIC_THRESHOLD && bindingConstraintCorrect,
    unanswered: (input.unanswered ?? "").trim(),
    nextEvidence: (input.nextEvidence ?? "").trim(),
  };
}

/** The one sentence a reviewer reads first, so a pass is never ambiguous. */
export function rubricSummary(record: RubricRecord): string {
  if (record.passed) {
    return `Passed: ${record.unaidedCount}/5 unaided with the binding constraint correct.`;
  }
  if (record.unaidedCount >= RUBRIC_THRESHOLD && !record.bindingConstraintCorrect) {
    return `${record.unaidedCount}/5 unaided, but the binding constraint was not identified unaided, so this is not a pass.`;
  }
  return `${record.unaidedCount}/5 unaided: ${RUBRIC_THRESHOLD}/5 unaided and the binding constraint correct is required.`;
}
