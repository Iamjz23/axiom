import { describe, expect, it } from "vitest";
import {
  EMPTY_DRAFT,
  EMPTY_FILTERS,
  NO_MATCHING_OUTCOMES,
  controlsAmendedNote,
  draftBody,
  draftProblem,
  emptyMessage,
  pooledLabel,
  sampleLabel,
  searchQuery,
} from "../../src/domain/outcomeSearch";

const filled = {
  ...EMPTY_DRAFT,
  title: "Earlier receipt check",
  mechanism: "collect_earlier",
  sector: "finance operations",
  cohort: "duplicate-flag exceptions",
  unit: "invoice exception",
  scale: "ten cases per week",
  constraint: "reviewer minutes",
  pattern: "Moving the check earlier helped only when the receipt existed.",
};

describe("outcome search (M6.3 / PROOF-3)", () => {
  it("names the empty state exactly as the handbook words it", () => {
    expect(NO_MATCHING_OUTCOMES).toBe("no matching field outcomes");
    expect(emptyMessage({ empty: true, message: null })).toBe("no matching field outcomes");
    expect(emptyMessage({ empty: true, message: "no matching field outcomes" })).toBe(
      "no matching field outcomes",
    );
    expect(emptyMessage({ empty: false, message: null })).toBeNull();
  });

  it("sends only the filters that were filled in and never narrows by outcome by default", () => {
    expect(searchQuery(EMPTY_FILTERS, null)).toBe("");
    const query = new URLSearchParams(
      searchQuery({ ...EMPTY_FILTERS, mechanism: " collect_earlier ", reviewed_only: true }, "bp_1"),
    );
    expect(query.get("mechanism")).toBe("collect_earlier");
    expect(query.get("reviewed_only")).toBe("1");
    expect(query.get("blueprint_id")).toBe("bp_1");
    expect(query.has("outcome")).toBe(false);
    expect(query.has("sector")).toBe(false);
  });

  it("writes a sample as the counts it came from, and says when there is none", () => {
    const base = { measure_key: "", period: "", note: "" };
    expect(sampleLabel({ ...base, numerator: 7, denominator: 40 })).toBe("7 of 40 (17.5%)");
    expect(sampleLabel({ ...base, numerator: 0, denominator: 12 })).toBe("0 of 12 (0%)");
    expect(sampleLabel({ ...base, numerator: null, denominator: null })).toBe("no sample recorded");
  });

  it("states a pooled group from summed counts, not from an average of rates", () => {
    const label = pooledLabel({
      measure_key: "reopened_within_14_days",
      unit: "invoice exception",
      period: "2026-Q3",
      cohort: "duplicate-flag exceptions",
      ids: ["a", "b"],
      numerator: 11,
      denominator: 92,
    });
    expect(label).toContain("11 of 92 (12%)");
    // The average of 1/2 (50%) and 10/90 (11.1%) would be 30.6%.
    expect(label).not.toContain("30");
  });

  it("refuses a draft with half a sample, a bad ratio or a sample with no definition", () => {
    expect(draftProblem(filled)).toBeNull();
    expect(draftProblem({ ...filled, numerator: "3" })).toMatch(/both or neither/);
    expect(draftProblem({ ...filled, numerator: "6", denominator: "5", measure_key: "m", period: "p" })).toMatch(
      /does not exceed/,
    );
    expect(draftProblem({ ...filled, numerator: "1.5", denominator: "5", measure_key: "m", period: "p" })).toMatch(
      /whole numbers/,
    );
    expect(draftProblem({ ...filled, numerator: "3", denominator: "5" })).toMatch(/definition/);
    expect(draftProblem({ ...filled, title: " " })).toMatch(/title/);
  });

  it("sends blank optional text as absent and the sample as numbers", () => {
    const body = draftBody({
      ...filled,
      numerator: "3",
      denominator: "5",
      measure_key: "reopened",
      period: "2026-Q3",
    });
    expect(body.numerator).toBe(3);
    expect(body.denominator).toBe(5);
    expect("adverse_cases" in body).toBe(false);
    expect("limitations" in body).toBe(false);
    expect("numerator" in draftBody(filled)).toBe(false);
  });
});

describe("trial controls amended after data (R3-2)", () => {
  it("states it for a flagged result and stays silent otherwise", () => {
    expect(controlsAmendedNote({ trial_controls_amended_after_data: true })).toMatch(/amended after data existed/);
    expect(controlsAmendedNote({ trial_controls_amended_after_data: false })).toBeNull();
    expect(controlsAmendedNote({})).toBeNull();
  });
});
