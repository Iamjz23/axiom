import { describe, expect, it } from "vitest";
import {
  RUBRIC_ELEMENTS,
  RUBRIC_THRESHOLD,
  rubricSummary,
  scoreRubric,
  type RubricMark,
} from "../../src/domain/rubric";

const allUnaided = (except: string[] = []): RubricMark[] =>
  RUBRIC_ELEMENTS.map((element) => ({
    element: element.id,
    unaided: !except.includes(element.id),
    note: "named it unaided",
  }));

describe("the field explanation rubric", () => {
  // Handbook 8: "at least 4/5 unaided with the binding constraint correct."
  it("has the five elements the handbook names", () => {
    expect(RUBRIC_ELEMENTS.map((element) => element.label)).toEqual([
      "Payer or output",
      "Accountable handoff",
      "Binding constraint",
      "Alternative trade-off",
      "Reversing observation",
    ]);
    expect(RUBRIC_THRESHOLD).toBe(4);
  });

  it("passes at five of five with the constraint named", () => {
    const record = scoreRubric({ marks: allUnaided() });
    expect(record.unaidedCount).toBe(5);
    expect(record.bindingConstraintCorrect).toBe(true);
    expect(record.passed).toBe(true);
    expect(rubricSummary(record)).toContain("Passed");
  });

  it("passes at exactly four when the constraint is one of them", () => {
    const record = scoreRubric({ marks: allUnaided(["alternative_tradeoff"]) });
    expect(record.unaidedCount).toBe(4);
    expect(record.passed).toBe(true);
  });

  it("fails at four without the binding constraint, however fluent the rest", () => {
    const record = scoreRubric({ marks: allUnaided(["binding_constraint"]) });
    expect(record.unaidedCount).toBe(4);
    expect(record.bindingConstraintCorrect).toBe(false);
    expect(record.passed).toBe(false);
    expect(rubricSummary(record)).toMatch(/not a pass/);
  });

  it("fails at three even with the constraint named", () => {
    const record = scoreRubric({
      marks: allUnaided(["payer_or_output", "reversing_observation"]),
    });
    expect(record.unaidedCount).toBe(3);
    expect(record.passed).toBe(false);
    expect(rubricSummary(record)).toContain("4/5 unaided");
  });

  it("does not count an assisted answer as unaided", () => {
    const marks = allUnaided().map((mark) =>
      mark.element === "binding_constraint" ? { ...mark, unaided: false, note: "prompted" } : mark,
    );
    expect(scoreRubric({ marks }).passed).toBe(false);
  });

  it("records what the learner could not answer and what would settle it", () => {
    const record = scoreRubric({
      marks: allUnaided(),
      unanswered: "Why the cutoff is Wednesday, not Thursday.",
      nextEvidence: "The operator's cutoff memo, or the person who set it.",
    });
    expect(record.unanswered).toContain("Wednesday");
    expect(record.nextEvidence).toContain("cutoff memo");
  });

  it("treats an unrecorded element as not unaided", () => {
    const record = scoreRubric({
      marks: allUnaided().filter((mark) => mark.element !== "binding_constraint"),
    });
    expect(record.bindingConstraintCorrect).toBe(false);
    expect(record.passed).toBe(false);
    expect(record.marks.find((mark) => mark.element === "binding_constraint")?.note).toBe(
      "not recorded",
    );
  });
});
