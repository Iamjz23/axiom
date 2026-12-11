/**
 * Units are a boundary concept. The graph stores seconds, cents and whole units;
 * a person records what they actually measured, in the words they used. This
 * module owns the only conversion between the two, so a quantity whose dimension
 * cannot be resolved is refused instead of becoming a plausible-looking number.
 *
 * Handbook 2 (P1): "2 days" applied to occupied time is not 172800 seconds and
 * "2 CAD cents" is not 200 cents. A calendar day is elapsed time, not occupied
 * work; a cent is already a cent. Both stay in the log with Apply disabled.
 */

export type Quantity =
  | "activeSeconds"
  | "setupSeconds"
  | "availableSeconds"
  | "unitPriceCents"
  | "fixedWeeklyCents"
  | "requestedUnits"
  /** Calendar days from request to release: elapsed, never occupied work. */
  | "elapsedDays";

export type Currency = "CAD" | "USD";

export type Dimension = "duration" | "money" | "count" | "elapsed";

export type UnitOption = { id: string; label: string; unit: string };

export type Conversion =
  | { status: "ok"; value: number; unit: string; canonical: string; note: string | null }
  | { status: "unresolved"; reason: string }
  | { status: "invalid"; reason: string }
  | { status: "mismatch"; reason: string };

export const QUANTITY_DIMENSION: Record<Quantity, Dimension> = {
  activeSeconds: "duration",
  setupSeconds: "duration",
  availableSeconds: "duration",
  unitPriceCents: "money",
  fixedWeeklyCents: "money",
  requestedUnits: "count",
  elapsedDays: "elapsed",
};

const DURATION_FIELDS = new Set<Quantity>(["activeSeconds", "setupSeconds", "availableSeconds"]);

export function isQuantity(key: string | null | undefined): key is Quantity {
  if (!key) return false;
  return Object.prototype.hasOwnProperty.call(QUANTITY_DIMENSION, key);
}

/** The stored unit, for a hint that never pretends the graph holds the input. */
export function canonicalUnit(key: string | null): string {
  if (!isQuantity(key)) return "native unit";
  const dimension = QUANTITY_DIMENSION[key];
  if (dimension === "duration") return "seconds";
  if (dimension === "money") return "cents";
  if (dimension === "elapsed") return "days";
  return "units";
}

export function quantityLabel(key: Quantity): string {
  switch (key) {
    case "activeSeconds":
      return "occupied work";
    case "setupSeconds":
      return "setup work";
    case "availableSeconds":
      return "capacity";
    case "unitPriceCents":
    case "fixedWeeklyCents":
      return "money";
    case "requestedUnits":
      return "a count";
    case "elapsedDays":
      return "elapsed time";
  }
}

/** Units a person may pick for this field. Days are never offered for work. */
export function unitOptions(key: Quantity, currency: Currency = "CAD"): UnitOption[] {
  const dimension = QUANTITY_DIMENSION[key];
  if (dimension === "duration") {
    return [
      { id: "seconds", label: "seconds (occupied)", unit: "seconds" },
      { id: "minutes", label: "minutes (occupied)", unit: "minutes" },
      { id: "hours", label: "hours (occupied)", unit: "hours" },
      { id: "elapsed_days", label: "days elapsed (needs a separate elapsed record)", unit: "days" },
    ];
  }
  if (dimension === "elapsed") {
    return [
      { id: "days", label: "days elapsed (request to release)", unit: "days" },
      { id: "hours_elapsed", label: "hours elapsed", unit: "hours" },
    ];
  }
  if (dimension === "money") {
    return [
      { id: "dollars", label: `${currency} dollars`, unit: currency },
      { id: "cents", label: `${currency} cents`, unit: "cents" },
      { id: "other_currency", label: "dollars in the other currency", unit: currency === "CAD" ? "USD" : "CAD" },
    ];
  }
  return [
    { id: "units", label: "whole units", unit: "units" },
    { id: "orders", label: "orders", unit: "orders" },
  ];
}

type ParsedUnit =
  | { kind: "duration"; seconds: number; label: string }
  | { kind: "elapsed_days"; label: string }
  | { kind: "money"; cents: number; currency: Currency | null; label: string }
  /** Money per period: a different dimension from both money and duration. */
  | { kind: "rate"; label: string }
  | { kind: "count"; label: string }
  | { kind: "unknown"; label: string };

/** "48 CAD/hour", "USD per hour", "CAD / h", "$45 an hour". */
export function isRatePhrase(text: string): boolean {
  return (
    /\b(cad|usd|c\$|us\$|\$)\s*(\/|per|an?)\s*(hour|hr|h|minute|min|month|week|day)\b/.test(text) ||
    /\b(dollars?|cents?)\s*(\/|per|an?)\s*(hour|hr|h|minute|min|month|week|day)\b/.test(text) ||
    /\bhourly\b|\bper[- ]hour\b/.test(text)
  );
}

const CURRENCY_TOKEN = /\b(cad|c\$|ca\$|canadian)\b/;
const USD_TOKEN = /\b(usd|us\$|u\$|american)\b|\bus dollars?\b/;
const CENT_TOKEN = /\bcent(s)?\b/;
const DOLLAR_TOKEN = /\bdollars?\b|\$|\bbucks\b/;

function detectCurrency(text: string): Currency | null {
  if (USD_TOKEN.test(text)) return "USD";
  if (CURRENCY_TOKEN.test(text)) return "CAD";
  if (text.includes("$") && !text.includes("us$")) return null;
  return null;
}

/**
 * Scan the unit text instead of matching it exactly: a person may write
 * "minutes per completed job" or "CAD / hour", and both still carry one
 * dimension and, for money, one currency.
 */
export function parseUnit(unit: string, fallbackCurrency: Currency = "CAD"): ParsedUnit {
  const text = (unit ?? "").toLowerCase().trim();
  if (!text) return { kind: "unknown", label: "" };

  // A rate is money per period, which is neither money nor a duration. The
  // scan below would otherwise read "48 CAD/hour" as an hour and hand back
  // 172800 occupied seconds, so it is named as its own kind and refused by
  // every quantity that is not a rate.
  if (isRatePhrase(text)) return { kind: "rate", label: text };

  const currency = detectCurrency(text);

  if (/\bcent(s)?\b/.test(text) || CENT_TOKEN.test(text)) {
    const named = currency ?? (USD_TOKEN.test(text) ? "USD" : CURRENCY_TOKEN.test(text) ? "CAD" : null);
    return { kind: "money", cents: 1, currency: named, label: text };
  }
  if (DOLLAR_TOKEN.test(text)) {
    return { kind: "money", cents: 100, currency, label: text };
  }
  if (/(^|\b)(cad|usd)(\b|$)/.test(text) && !/\b(hour|minute|second|day)/.test(text)) {
    // A bare currency code ("2 CAD") means major units of that currency.
    return { kind: "money", cents: 100, currency: currency ?? fallbackCurrency, label: text };
  }
  if (/\bday(s)?\b|\bd\b/.test(text)) return { kind: "elapsed_days", label: text };
  if (/\bhour(s)?\b|\bhrs?\b|\bh\b/.test(text)) {
    return { kind: "duration", seconds: 3600, label: text };
  }
  if (/\bminute(s)?\b|\bmins?\b|\bm\b/.test(text)) {
    return { kind: "duration", seconds: 60, label: text };
  }
  if (/\bsecond(s)?\b|\bsecs?\b|\bs\b/.test(text)) {
    return { kind: "duration", seconds: 1, label: text };
  }
  if (
    /\b(unit|units|order|orders|item|items|job|jobs|case|cases|packet|packets|line|lines|invoice|invoices|load|loads|ticket|tickets|week|weeks)\b/.test(
      text,
    )
  ) {
    return { kind: "count", label: text };
  }
  return { kind: "unknown", label: text };
}

function numberText(text: string): number | null {
  const trimmed = (text ?? "").trim().replace(/\s+/g, "");
  if (trimmed === "") return null;
  const value = Number(trimmed);
  return Number.isFinite(value) ? value : null;
}

export type ConvertInput = {
  key: string | null | undefined;
  text: string | null | undefined;
  unit: string | null | undefined;
  currency?: Currency;
};

/**
 * The one conversion. A caller renders the reason rather than a number when the
 * status is not "ok", so an unresolved dimension cannot be applied or exported.
 */
export function convertQuantity(input: ConvertInput): Conversion {
  const { key } = input;
  if (!isQuantity(key)) {
    return { status: "invalid", reason: "This observation does not name a numeric card field." };
  }
  const rawUnit = (input.unit ?? "").trim();
  const dimension = QUANTITY_DIMENSION[key];
  const currency = input.currency ?? "CAD";
  if (!rawUnit) {
    return { status: "invalid", reason: "A recorded number needs a unit." };
  }
  const value = numberText(input.text ?? "");
  if (value === null) {
    return { status: "invalid", reason: "That is not a number." };
  }
  if (value < 0) {
    return { status: "invalid", reason: "A quantity cannot be negative." };
  }
  const parsed = parseUnit(rawUnit, currency);

  if (parsed.kind === "unknown") {
    const allowed = unitOptions(key, currency)
      .map((option) => option.unit)
      .join(", ");
    return {
      status: "unresolved",
      reason: `“${rawUnit}” is not a unit this field understands. Use one of: ${allowed}.`,
    };
  }
  if (dimension === "elapsed") {
    if (parsed.kind === "elapsed_days") {
      return {
        status: "ok",
        value,
        unit: "days",
        canonical: "days",
        note: "Elapsed time from request to release, not occupied work.",
      };
    }
    if (parsed.kind === "duration") {
      // "2 hours" is a duration; an elapsed window is measured in days.
      return {
        status: "invalid",
        reason:
          "Elapsed time is recorded in days (or hours elapsed). Use the worker's time on the step " +
          "that does the work, not on this field.",
      };
    }
    return {
      status: "invalid",
      reason: `“${rawUnit}” is not a way to measure elapsed time. Use days.`,
    };
  }
  if (parsed.kind === "elapsed_days") {
    return {
      status: "unresolved",
      reason:
        "A calendar day is elapsed time, not occupied work. Record the worker's minutes or hours on " +
        "this card and keep the elapsed interval as a separate dated observation.",
    };
  }
  if (parsed.kind === "rate") {
    // Money per period is its own dimension. There is no field that stores a
    // rate yet, so it is never silently folded into money or into seconds.
    return {
      status: "unresolved",
      reason:
        `“${rawUnit}” is a money rate (money per period), not ${quantityLabel(key)}. Record the ` +
        "charge as an amount and the time as its own quantity, or keep the rate as text on the " +
        "source.",
    };
  }
  if (parsed.kind === "duration" && dimension !== "duration") {
    return {
      status: "invalid",
      reason: `“${rawUnit}” is a time unit, but ${quantityLabel(key)} is not time.`,
    };
  }
  if (parsed.kind === "money" && dimension !== "money") {
    return {
      status: "invalid",
      reason: `“${rawUnit}” is money, but ${quantityLabel(key)} is not money.`,
    };
  }
  if (parsed.kind === "count" && dimension !== "count") {
    return {
      status: "invalid",
      reason: `“${rawUnit}” is a count, but ${quantityLabel(key)} is not a count.`,
    };
  }
  if (parsed.kind === "money") {
    if (parsed.currency && parsed.currency !== currency) {
      return {
        status: "mismatch",
        reason:
          `This branch models ${currency}; the observation is in ${parsed.currency}. ` +
          "Record it in the branch currency or convert it with a dated rate, and never relabel it.",
      };
    }
    return {
      status: "ok",
      value: Math.round(value * parsed.cents),
      unit: rawUnit,
      canonical: "cents",
      note:
        parsed.cents === 1
          ? "cents stay cents; only a dollar amount is multiplied by 100"
          : null,
    };
  }
  if (parsed.kind === "duration") {
    const note =
      key === "activeSeconds" || key === "setupSeconds"
        ? "occupied work, not elapsed time"
        : "available capacity, not elapsed time";
    return {
      status: "ok",
      value: Math.round(value * parsed.seconds),
      unit: rawUnit,
      canonical: "seconds",
      note,
    };
  }
  if (!Number.isInteger(value)) {
    return { status: "invalid", reason: `${quantityLabel(key)} must be a whole number.` };
  }
  return { status: "ok", value: Math.round(value), unit: rawUnit, canonical: "units", note: null };
}

export function durationFields(): Set<Quantity> {
  return DURATION_FIELDS;
}
