import { describe, expect, it } from "vitest";
import { canonicalUnit, convertLogValue, convertQuantity, unitOptions } from "../../src/domain/fieldlog";

describe("field log unit conversion", () => {
  it("converts time to canonical seconds", () => {
    expect(convertLogValue({ input_key: "activeSeconds", value_text: "12", unit: "minutes" })).toBe(720);
    expect(convertLogValue({ input_key: "activeSeconds", value_text: "2", unit: "hours" })).toBe(7200);
    expect(convertLogValue({ input_key: "activeSeconds", value_text: "720", unit: "seconds" })).toBe(720);
    expect(convertLogValue({ input_key: "activeSeconds", value_text: "2", unit: "minutes per completed job" })).toBe(120);
  });

  it("converts money to canonical cents without multiplying a cent again", () => {
    expect(convertLogValue({ input_key: "unitPriceCents", value_text: "48", unit: "dollars" })).toBe(4800);
    expect(convertLogValue({ input_key: "unitPriceCents", value_text: "48", unit: "CAD" })).toBe(4800);
    expect(convertLogValue({ input_key: "unitPriceCents", value_text: "4800", unit: "cents" })).toBe(4800);
    // P1: "2 CAD cents" is two cents, not two dollars.
    expect(convertLogValue({ input_key: "unitPriceCents", value_text: "2", unit: "2 CAD cents" })).toBe(2);
    expect(convertLogValue({ input_key: "unitPriceCents", value_text: "48", unit: "CAD / order" })).toBe(4800);
  });

  it("keeps a calendar day out of occupied time", () => {
    const result = convertQuantity({ key: "activeSeconds", text: "2", unit: "days" });
    expect(result.status).toBe("unresolved");
    if (result.status === "unresolved") {
      expect(result.reason).toContain("elapsed");
      expect(result.reason).toContain("occupied work");
    }
    // Nothing is invented for the caller either.
    expect(convertLogValue({ input_key: "activeSeconds", value_text: "2", unit: "days" })).toBeNull();
    expect(convertQuantity({ key: "availableSeconds", text: "2", unit: "days" }).status).toBe("unresolved");
  });

  it("refuses a unit from another currency instead of relabelling it", () => {
    const result = convertQuantity({
      key: "unitPriceCents",
      text: "2",
      unit: "USD cents",
      currency: "CAD",
    });
    expect(result.status).toBe("mismatch");
    if (result.status === "mismatch") expect(result.reason).toContain("CAD");
    expect(
      convertQuantity({ key: "unitPriceCents", text: "2", unit: "USD cents", currency: "USD" }).status,
    ).toBe("ok");
  });

  it("names an unknown abbreviation instead of guessing a dimension", () => {
    const result = convertQuantity({ key: "activeSeconds", text: "2", unit: "fortnights" });
    expect(result.status).toBe("unresolved");
    if (result.status === "unresolved") expect(result.reason).toContain("fortnights");
  });

  it("keeps counts whole and refuses an unknown field", () => {
    expect(convertLogValue({ input_key: "requestedUnits", value_text: "10", unit: "orders" })).toBe(10);
    expect(convertQuantity({ key: "requestedUnits", text: "2.5", unit: "orders" }).status).toBe("invalid");
    expect(convertQuantity({ key: "notes", text: "10", unit: "orders" }).status).toBe("invalid");
    expect(convertQuantity({ key: "activeSeconds", text: "nope", unit: "minutes" }).status).toBe("invalid");
    expect(canonicalUnit("activeSeconds")).toBe("seconds");
    expect(canonicalUnit("unitPriceCents")).toBe("cents");
    expect(canonicalUnit("requestedUnits")).toBe("units");
  });

  it("offers only the units that fit the field", () => {
    const time = unitOptions("activeSeconds", "CAD").map((option) => option.unit);
    expect(time).toContain("minutes");
    expect(time.some((unit) => /dollar|cent/i.test(unit))).toBe(false);
    const money = unitOptions("unitPriceCents", "USD").map((option) => option.unit);
    expect(money).toContain("USD");
    expect(money.some((unit) => /minute|second|hour/i.test(unit))).toBe(false);
  });
});
