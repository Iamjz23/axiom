import type { FieldLog } from "../api/client";
import { convertQuantity, type Currency, type Conversion } from "./units";

export { canonicalUnit, convertQuantity, isQuantity, unitOptions } from "./units";
export type { Conversion, Currency, Quantity, UnitOption } from "./units";

/**
 * A Field Log stores a value and a unit chosen by a person. The graph stores
 * seconds, cents and whole units. Conversion happens here, once, so "12
 * minutes" cannot become 12 seconds, "2 CAD cents" cannot become 200 cents, and
 * "2 days" cannot silently stand in for occupied work.
 */
export function convertLogValue(
  log: Pick<FieldLog, "input_key" | "value_text" | "unit">,
  currency: Currency = "CAD",
): number | null {
  const result = convertQuantity({
    key: log.input_key,
    text: log.value_text,
    unit: log.unit,
    currency,
  });
  return result.status === "ok" ? result.value : null;
}

/** The reason a recorded quantity cannot be applied, for the preview and the log. */
export function logConversion(
  log: Pick<FieldLog, "input_key" | "value_text" | "unit">,
  currency: Currency = "CAD",
): Conversion {
  return convertQuantity({
    key: log.input_key,
    text: log.value_text,
    unit: log.unit,
    currency,
  });
}
