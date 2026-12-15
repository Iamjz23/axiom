import { describe, expect, it } from "vitest";
import { boundedOverlap, editOverlap, formForPlan, readPlanForm } from "../../src/shell/planInputs";
import type { PlanSettings } from "../../src/domain/planUpgrade";

const settings: PlanSettings = {
  jointCounts: null, firstExceptionSeconds: 360, signerSeconds: 60,
  filingSeconds: 15, signerCapacity: null, signerRateCentsPerHour: null, reviewer: "",
  approval: "unknown", secondOrder: "standard_first",
};
const totals = { standard: 8, exception: 2, rows: [] };

describe("plan settings are explicit, reversible hypotheses", () => {
  it("does not infer the second classification or authority on a real model", () => {
    const form = formForPlan(settings, false);
    expect([form.ss, form.se, form.es, form.ee, form.reviewer]).toEqual(["", "", "", "", ""]);
    expect(form.firstExceptionSeconds).toBe("360");
    expect(readPlanForm(form, totals, settings).value).toBeNull();
    expect(boundedOverlap(form, totals)).toBeNull();
  });

  it("exposes the two feasible extremes with identical totals, including explicit zero", () => {
    const form = formForPlan(settings, true);
    expect(boundedOverlap(form, totals)).toEqual({ min: 0, max: 2 });
    for (const [n, expected] of [
      [0, { ss: 6, se: 2, es: 2, ee: 0 }], [1, { ss: 7, se: 1, es: 1, ee: 1 }],
      [2, { ss: 8, se: 0, es: 0, ee: 2 }],
    ] as const) {
      expect(readPlanForm(editOverlap(form, totals, n), totals, settings).value).toEqual({
        ...settings, jointCounts: expected, firstExceptionSeconds: 330, signerCapacity: 60,
        signerRateCentsPerHour: 4200, reviewer: "AP reviewer",
      });
    }
    expect(editOverlap(form, totals, -1)).toBe(form);
    expect(editOverlap(form, totals, 3)).toBe(form);
    expect(editOverlap(form, totals, 0.1)).toBe(form);
    expect(form.ee).toEqual("1");
  });

  it("bounds overlap when both groups exceed half the cohort", () => {
    const form = { ...formForPlan(settings, true), ss: "1", se: "1", es: "2", ee: "6" };
    const group = { ...totals, standard: 2, exception: 8 };
    expect(boundedOverlap(form, group)).toEqual({ min: 5, max: 7 });
    expect(editOverlap(form, group, 5)).toMatchObject({ ss: "0", se: "2", es: "3", ee: "5" });
  });

  it("withholds malformed, incomplete and mismatched values instead of borrowing old results", () => {
    const form = formForPlan(settings, true);
    for (const ss of ["", " ", "09", "+7", "6", "7.0", "7e0", "100000000000000000"]) {
      expect(readPlanForm({ ...form, ss }, totals, settings).value).toBeNull();
      expect(boundedOverlap({ ...form, ss }, totals)).toBeNull();
    }
    for (const key of ["firstExceptionSeconds", "signerSeconds", "signerCapacity", "reviewer"]) {
      expect(readPlanForm({ ...form, [key]: "" }, totals, settings).value).toBeNull();
    }
    expect(readPlanForm({ ...form, signerCapacity: null }, totals, settings).value?.signerCapacity).toBeNull();
    expect(readPlanForm({ ...form, signerCapacity: "0" }, totals, settings).value?.signerCapacity).toBe(0);
  });

  it("requires every ordered classification, keeps row ids and does not inherit unrelated sources", () => {
    const observed = { ...settings, reviewer: "Approver", secondOrder: "observed" as const, secondObserved: [] };
    const group = { standard: 1, exception: 1, rows: [
      { id: "case-8", route: "standard" as const, source: "original" },
      { id: "case-2", route: "exception" as const },
    ] };
    const form = formForPlan(observed, false);
    expect(readPlanForm({ ...form, assignments: ["exception"] }, group, observed).value).toBeNull();
    const assignments = ["unknown", "standard"] as const;
    const actual = readPlanForm({ ...form, assignments: [...assignments] }, group, observed).value;
    expect(actual?.jointCounts).toBeNull();
    expect(actual?.secondObserved).toEqual([{ id: "case-8", route: "unknown" }, { id: "case-2", route: "standard" }]);
    const frozen = { ...observed, secondObserved: actual!.secondObserved!.map(row => ({...row, source:"existing"})) };
    expect(readPlanForm(formForPlan(frozen, false), group, frozen).value?.secondObserved).toEqual(frozen.secondObserved);
    expect(readPlanForm({...form, assignments:["exception", "standard"]}, group, frozen).value).toBeNull();
  });
});
