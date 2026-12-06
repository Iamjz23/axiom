import { describe, expect, it } from "vitest";
import { formatMinutes, formatMoney, statusLabel } from "../../src/domain/format";

describe("money and time formatting", () => {
  it("formats cents as the handbook's currency strings", () => {
    expect(formatMoney(7200)).toBe("CAD 72");
    expect(formatMoney("4200")).toBe("CAD 42");
    expect(formatMoney(12650)).toBe("CAD 126.5");
    expect(formatMoney(-500)).toBe("-CAD 5");
  });

  it("keeps unknown distinct from zero", () => {
    expect(formatMoney(null)).toBe("unknown");
    expect(formatMoney(0)).toBe("CAD 0");
    expect(formatMinutes(null)).toBe("unknown");
    expect(formatMinutes(0)).toBe("0");
  });

  it("converts engine ticks to minutes without treating one as the other", () => {
    expect(formatMinutes("43200000")).toBe("72");
    expect(formatMinutes("38400000")).toBe("64");
    expect(formatMinutes(600000)).toBe("1");
  });

  it("names the three result states", () => {
    expect(statusLabel("pass")).toBe("Fits");
    expect(statusLabel("blocked")).toBe("Blocked");
    expect(statusLabel("unknown")).toBe("Unknown");
  });
});
