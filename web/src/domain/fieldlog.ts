import type { FieldLog } from "../api/client";

const TIME_KEYS = new Set(["activeSeconds", "setupSeconds", "availableSeconds"]);
const MONEY_KEYS = new Set(["unitPriceCents", "fixedWeeklyCents"]);

export function canonicalUnit(key: string | null): string {
  if (!key) return "native unit";
  if (TIME_KEYS.has(key)) return "seconds";
  if (MONEY_KEYS.has(key)) return "cents";
  if (key === "requestedUnits") return "orders / week";
  return "native unit";
}

/**
 * A Field Log stores a value and a unit chosen by a person. The graph stores
 * seconds and cents. Converting at the boundary prevents "12 minutes" from
 * becoming 12 seconds (a 60x capacity error) or 48 dollars from becoming 48
 * cents.
 */
export function convertLogValue(
  log: Pick<FieldLog, "input_key" | "value_text" | "unit">,
): number | null {
  if (!log.input_key || log.value_text === null || log.value_text.trim() === "") return null;
  const value = Number(log.value_text);
  if (!Number.isFinite(value) || value < 0) return null;
  const unit = (log.unit ?? "").toLowerCase();

  if (TIME_KEYS.has(log.input_key)) {
    if (unit.includes("hour") || unit.includes("hr")) return Math.round(value * 3600);
    if (unit.includes("min")) return Math.round(value * 60);
    return Math.round(value);
  }
  if (MONEY_KEYS.has(log.input_key)) {
    if (
      unit.includes("dollar") ||
      unit.includes("cad") ||
      unit.includes("usd") ||
      unit.includes("$")
    ) {
      return Math.round(value * 100);
    }
    return Math.round(value);
  }
  if (log.input_key === "requestedUnits") return Math.round(value);
  return null;
}
