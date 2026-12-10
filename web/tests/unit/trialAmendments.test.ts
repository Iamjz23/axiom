import { describe, expect, it } from "vitest";
import type { TrialAmendment } from "../../src/api/client";
import {
  AMENDABLE_FIELDS,
  amendableLabel,
  amendedAfterDataNote,
  amendedFieldLabels,
  amendmentLine,
  amendmentProblem,
  amendmentWarning,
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
    const by = "Ops lead";
    expect(amendmentProblem({ field: "approver", value: "  ", reason: "away", amendedBy: by })).toMatch(/blanked/);
    expect(amendmentProblem({ field: "approver", value: "Deputy", reason: " ", amendedBy: by })).toMatch(/why/);
    expect(amendmentProblem({ field: "owner_role", value: "x", reason: "y", amendedBy: by })).toMatch(/Choose/);
    expect(amendmentProblem({ field: "approver", value: "Deputy", reason: "away", amendedBy: by })).toBeNull();
  });

  it("requires a name for the amendment (R3-2)", () => {
    const base = { field: "approver", value: "Deputy", reason: "away" };
    expect(amendmentProblem({ ...base, amendedBy: "" })).toMatch(/Name who/);
    expect(amendmentProblem({ ...base, amendedBy: "   " })).toMatch(/Name who/);
    expect(amendmentProblem({ ...base, amendedBy: "Ops lead" })).toBeNull();
  });

  it("marks an amendment made after data, in the history line and the controls note (R3-2)", () => {
    const amendment: TrialAmendment = {
      id: "amd_2",
      field: "threshold",
      previous_value: "80%",
      new_value: "60%",
      reason: "Lower bar",
      amended_by: "Ops lead",
      amended_at: "2026-12-09T10:00:00.000Z",
      after_data: true,
    };
    expect(amendmentLine(amendment)).toBe(
      "2026-12-09 · Threshold: 80% → 60% by Ops lead · reason: Lower bar · amended after data",
    );
    expect(amendmentLine({ ...amendment, after_data: false })).not.toMatch(/amended after data/);
    expect(amendedAfterDataNote({ amended_after_data: ["approver", "threshold"] })).toBe(
      "Approver, Threshold: amended after data.",
    );
    expect(amendedAfterDataNote({ amended_after_data: [] })).toBeNull();
    expect(amendedAfterDataNote({})).toBeNull();
  });

  it("warns before sending, and says what the server will refuse (R3-2)", () => {
    const fresh = { operator_verdict: "pending" as const, observations: [] };
    expect(amendmentWarning(fresh, "threshold")).toBeNull();
    const observed = { operator_verdict: "pending" as const, observations: [{}] as never };
    expect(amendmentWarning(observed, "approver")).toMatch(/amended after data/);
    expect(amendmentWarning(observed, "threshold")).toMatch(/amended after data/);
    expect(amendmentWarning(observed, "next_review")).toBeNull();
    const decided = { operator_verdict: "retain" as const, observations: [] };
    expect(amendmentWarning(decided, "threshold")).toMatch(/cannot be amended after the verdict/);
    expect(amendmentWarning(decided, "comparison_method")).toMatch(/cannot be amended after the verdict/);
    expect(amendmentWarning(decided, "baseline")).toMatch(/amended after data/);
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
