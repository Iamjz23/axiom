import { describe, expect, it } from "vitest";
import { OPERATORS, isOperator, operatorById } from "../../src/domain/operators";
import { listPacks, packById } from "../../src/domain/packs";
import { validatePack } from "../../src/domain/packs/manifest";

/**
 * Handbook section 6.4: six typed operators, each with a candidate edit and a
 * mandatory countercase. A proposal that names none is a shorter label.
 */
describe("change operators", () => {
  it("names exactly the six typed operators, each with an edit and a countercase", () => {
    expect(OPERATORS).toHaveLength(6);
    expect(OPERATORS.map((operator) => operator.id).sort()).toEqual([
      "assist_and_review",
      "batch_compatible",
      "change_offer",
      "change_ownership",
      "collect_earlier",
      "standardize_artifact",
    ]);
    for (const operator of OPERATORS) {
      expect(operator.edit.length).toBeGreaterThan(20);
      expect(operator.countercase.length).toBeGreaterThan(20);
    }
  });

  it("resolves an operator by id and refuses an unknown one", () => {
    expect(operatorById("assist_and_review")?.label).toBe("Assist and review");
    expect(operatorById("shorten_the_label")).toBeNull();
    expect(isOperator("change_offer")).toBe(true);
    expect(isOperator(undefined)).toBe(false);
  });

  it("every pack proposal names a typed operator", () => {
    for (const pack of listPacks()) {
      for (const proposal of pack.alternatives ?? []) {
        expect(isOperator(proposal.operator), `${pack.id}/${proposal.id}`).toBe(true);
        const operator = operatorById(proposal.operator)!;
        // The countercase is the operator's, so a pack cannot invent a softer one.
        expect(operator.countercase.length).toBeGreaterThan(20);
      }
    }
  });
});

describe("a pack change must name a typed operator", () => {
  it("refuses a proposal whose operator is missing or invented", () => {
    const pack = packById("ap-exception")!;
    const broken = {
      ...pack,
      alternatives: [{ ...pack.alternatives![0], operator: "shorten_the_label" as never }],
    };
    const report = validatePack(broken);
    expect(report.ok).toBe(false);
    expect(report.errors.join(" ")).toContain("must name one of the six typed operators");
    // The shipped pack passes.
    expect(validatePack(pack).errors).toEqual([]);
  });
});
