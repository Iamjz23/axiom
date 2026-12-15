import { describe, expect, it, vi } from "vitest";
import exponents from "../../src/domain/currencyExponents.json";
import { formatMinutes, formatMoney, statusLabel } from "../../src/domain/format";

describe("money and time formatting", () => {
  it("reuses decimal formatters without changing any supported currency or legacy scale", () => {
    const rows = Object.entries(exponents).map(([code, scale], i) => {
      const amount = (i % 2 ? -1 : 1) * (123456789 + i);
      const text = (Math.abs(amount) / 10 ** scale).toLocaleString("en-CA", {
        minimumFractionDigits: 0, maximumFractionDigits: scale,
      });
      return { code, amount, expected: (amount < 0 ? "-" : "") + code + " " + text };
    });
    const individual = vi.spyOn(Number.prototype, "toLocaleString");
    try {
      for (const { code, amount, expected } of rows) expect(formatMoney(amount, code)).toBe(expected);
      expect(formatMoney("12345", "JPY", 2)).toBe("JPY 123.45");
      expect(individual).not.toHaveBeenCalled();
      expect(formatMoney(-12345, "CAD", 5)).toBe("-CAD 0.12345");
      expect(() => formatMoney(10, "CAD", -1)).toThrow(RangeError);
    } finally {
      individual.mockRestore();
    }
  });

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
