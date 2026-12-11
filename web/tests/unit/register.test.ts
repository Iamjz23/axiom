import { describe, expect, it } from "vitest";
import { registerSummary, validRow, type ExceptionRow } from "../../src/domain/register";

function row(overrides: Partial<ExceptionRow> = {}): ExceptionRow {
  return {
    id: "row-1",
    caseKey: "EXC-2055",
    duplicateCandidate: false,
    receiptReference: "GRN-1180",
    amountMinor: 42_000,
    currency: "CAD",
    path: "standard",
    verifier: "AP clerk",
    decidedAt: "2026-12-01",
    outcome: "released",
    note: "",
    ...overrides,
  };
}

describe("exception register", () => {
  it("counts outcomes, duplicates and money by currency", () => {
    const summary = registerSummary(
      [
        row(),
        row({ id: "row-2", caseKey: "EXC-2056", outcome: "held", decidedAt: "2026-11-20" }),
        row({
          id: "row-3",
          caseKey: "EXC-2057",
          duplicateCandidate: true,
          currency: "USD",
          amountMinor: 1_000,
          outcome: "escalated",
        }),
      ],
      "2026-12-07",
    );
    expect(summary.released).toBe(1);
    expect(summary.held).toBe(1);
    expect(summary.escalated).toBe(1);
    expect(summary.duplicates).toBe(1);
    // Both CAD rows carry the same synthetic amount; currencies never mix.
    expect(summary.totals).toEqual([
      { currency: "CAD", amountMinor: 84_000 },
      { currency: "USD", amountMinor: 1_000 },
    ]);
    expect(summary.oldestUnresolvedDays).toBe(17);
  });

  it("flags a duplicate that was released as the stop condition", () => {
    const summary = registerSummary(
      [row({ duplicateCandidate: true, outcome: "released" })],
      "2026-12-07",
    );
    expect(summary.inappropriateReleases).toHaveLength(1);
    expect(summary.inappropriateReleases[0].caseKey).toBe("EXC-2055");
    // A released duplicate is never the ordinary example.
    expect(summary.ordinary).toBeNull();
  });

  it("finds the ambiguous pair: two cases matched to one receipt", () => {
    const summary = registerSummary(
      [
        row({ id: "a", caseKey: "EXC-2055", receiptReference: "GRN-1180" }),
        row({ id: "b", caseKey: "EXC-2056", receiptReference: "GRN-1180", outcome: "held" }),
      ],
      "2026-12-07",
    );
    expect(summary.ambiguousPair?.map((entry) => entry.caseKey)).toEqual(["EXC-2055", "EXC-2056"]);
  });

  it("names what the register cannot answer yet", () => {
    const summary = registerSummary(
      [
        row({ receiptReference: "", amountMinor: null, decidedAt: "", verifier: "" }),
        row({ id: "row-2", caseKey: "EXC-2056", outcome: "held", decidedAt: "2026-12-05" }),
      ],
      "2026-12-07",
    );
    expect(summary.unverified).toEqual(
      expect.arrayContaining([
        "1 case(s) without a receipt reference",
        "1 case(s) without an amount",
        "1 case(s) without a decision date",
        "1 case(s) without a named verifier",
      ]),
    );
  });

  it("keeps a clean register silent about gaps", () => {
    const summary = registerSummary([row()], "2026-12-07");
    expect(summary.unverified).toEqual([]);
    expect(summary.ordinary?.caseKey).toBe("EXC-2055");
  });

  it("normalizes a typed row and refuses one without a case key", () => {
    expect(validRow({ caseKey: "  " })).toBeNull();
    expect(validRow({ caseKey: " EXC-9 ", amountMinor: 12.6, outcome: "released" })).toMatchObject({
      caseKey: "EXC-9",
      amountMinor: 13,
      outcome: "released",
      currency: "CAD",
      path: "standard",
    });
  });
});
