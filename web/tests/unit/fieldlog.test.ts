import { describe, expect, it } from "vitest";
import { canonicalUnit, convertLogValue } from "../../src/domain/fieldlog";

describe("field log unit conversion", () => {
  it("converts time to canonical seconds", () => {
    expect(convertLogValue({ input_key: "activeSeconds", value_text: "12", unit: "minutes" })).toBe(720);
    expect(convertLogValue({ input_key: "activeSeconds", value_text: "2", unit: "hours" })).toBe(7200);
    expect(convertLogValue({ input_key: "activeSeconds", value_text: "720", unit: "seconds" })).toBe(720);
  });

  it("converts money to canonical cents", () => {
    expect(convertLogValue({ input_key: "unitPriceCents", value_text: "48", unit: "dollars" })).toBe(4800);
    expect(convertLogValue({ input_key: "unitPriceCents", value_text: "48", unit: "CAD" })).toBe(4800);
    expect(convertLogValue({ input_key: "unitPriceCents", value_text: "4800", unit: "cents" })).toBe(4800);
  });

  it("keeps order counts and refuses unknown keys", () => {
    expect(convertLogValue({ input_key: "requestedUnits", value_text: "10", unit: "orders" })).toBe(10);
    expect(convertLogValue({ input_key: "notes", value_text: "10", unit: "orders" })).toBeNull();
    expect(convertLogValue({ input_key: "activeSeconds", value_text: "nope", unit: "minutes" })).toBeNull();
    expect(canonicalUnit("activeSeconds")).toBe("seconds");
    expect(canonicalUnit("unitPriceCents")).toBe("cents");
  });
});
