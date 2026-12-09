import { describe, expect, it } from "vitest";
import type { TrialAmendment } from "../../src/api/client";
import {
  AMENDABLE_FIELDS,
  amendableLabel,
  amendedFieldLabels,
  amendmentLine,
  amendmentProblem,
} from "../../src/domain/trialAmendments";

/** R2-2 / D-43: a preregistered field is corrected by appending, with a reason. */
describe("trial amendments", () => {
  it("offers exactly the twelve fields the server accepts", () => {
    expect(AMENDABLE_FIELDS.map((entry) => entry.field).sort()).toEqual(
      [
        "approver",
        "baseline",
        "comparison_method",
        "data_custodian",
        "exception_handling",
        "next_review",
        "period",
        "rollback",
        "schedule",
        "shifted_burden",
        "stopper",
        "threshold",
      ].sort(),
    );
  });

  it("refuses a blank value, a missing reason and an unknown field", () => {
    expect(amendmentProblem({ field: "approver", value: "  ", reason: "away" })).toMatch(/blanked/);
    expect(amendmentProblem({ field: "approver", value: "Deputy", reason: " " })).toMatch(/why/);
    expect(amendmentProblem({ field: "owner_role", value: "x", reason: "y" })).toMatch(/Choose/);
    expect(amendmentProblem({ field: "approver", value: "Deputy", reason: "away" })).toBeNull();
  });

  it("writes a dated line that keeps the value it replaced", () => {
    const amendment: TrialAmendment = {
      id: "amd_1",
      field: "next_review",
      previous_value: "2026-12-20",
      new_value: "2027-01-15",
      reason: "Holiday closure",
      amended_by: "Operations lead",
      amended_at: "2026-12-09T10:00:00.000Z",
    };
    expect(amendmentLine(amendment)).toBe(
      "2026-12-09 · Next review: 2026-12-20 → 2027-01-15 by Operations lead · reason: Holiday closure",
    );
    expect(amendmentLine({ ...amendment, previous_value: null, amended_by: null })).toBe(
      "2026-12-09 · Next review: not set → 2027-01-15 · reason: Holiday closure",
    );
    expect(amendableLabel("unknown_field")).toBe("unknown_field");
    expect(amendedFieldLabels({ amended_fields: ["approver", "next_review"] })).toEqual([
      "Approver",
      "Next review",
    ]);
    expect(amendedFieldLabels({})).toEqual([]);
  });
});
