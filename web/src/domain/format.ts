import type { BoardNode } from "./types";
import currencyExponents from "./currencyExponents.json";

/** Display formatting. Minor units become money only at the edge. */

/**
 * ISO 4217 minor-unit exponents. The table is currencyExponents.json, exported from the server's
 * api/axiom/currency.py (a pytest fails if the two differ), so the form, the display and the ledger
 * agree for every code.
 */
const EXPONENTS = currencyExponents as Record<string, number>;

/** Whether a code is an ISO 4217 currency the server accepts. */
export function isIsoCurrency(currency: string | null | undefined): boolean {
  return Object.prototype.hasOwnProperty.call(EXPONENTS, (currency ?? "").trim());
}

export function currencyExponent(currency: string | null | undefined): number {
  const code = (currency ?? "").trim().toUpperCase();
  return Object.prototype.hasOwnProperty.call(EXPONENTS, code) ? EXPONENTS[code] : 2;
}

// Currency is printed separately. All ISO codes with the same exponent use
// the same en-CA decimal options; never retain arbitrary imported scales.
const moneyDecimals = new Map(
  [...new Set(Object.values(EXPONENTS))].map((scale) => [
    scale,
    new Intl.NumberFormat("en-CA", { minimumFractionDigits: 0, maximumFractionDigits: scale }),
  ] as const),
);

export function formatMoney(
  cents: string | number | null | undefined,
  currency = "CAD",
  /** The scale the minor units were stored in, when it is not the currency's own (a legacy import is x100). */
  storedExponent?: number | null,
): string {
  if (cents === null || cents === undefined || cents === "") return "unknown";
  const value = typeof cents === "string" ? Number(cents) : cents;
  if (!Number.isFinite(value)) return "unknown";
  const exponent = storedExponent ?? currencyExponent(currency);
  const amount = Math.abs(value) / 10 ** exponent;
  const text = moneyDecimals.get(exponent)?.format(amount) ?? amount.toLocaleString("en-CA", {
    minimumFractionDigits: 0,
    maximumFractionDigits: exponent,
  });
  return `${value < 0 ? "-" : ""}${currency} ${text}`;
}

/**
 * The same text `formatMoney` writes for a whole number of minor units, from an exact
 * integer. `Number` stops separating units above 2^53; a delta between two such
 * amounts must not be rounded by the display (R2-9).
 */
export function formatCentsExact(cents: bigint, currency = "CAD"): string {
  const negative = cents < 0n;
  const magnitude = negative ? -cents : cents;
  const exponent = currencyExponent(currency);
  const scale = 10n ** BigInt(exponent);
  const whole = magnitude / scale;
  const remainder = magnitude % scale;
  const fraction = exponent === 0 || remainder === 0n ? "" : remainder.toString().padStart(exponent, "0").replace(/0+$/, "");
  const text = `${whole.toLocaleString("en-CA")}${fraction ? `.${fraction}` : ""}`;
  return `${negative ? "-" : ""}${currency} ${text}`;
}

/** The engine reports load in 1/10,000-second ticks. */
export function formatMinutes(
  ticks: string | number | null | undefined,
  places = 1,
): string {
  if (ticks === null || ticks === undefined || ticks === "") return "unknown";
  const value = typeof ticks === "string" ? Number(ticks) : ticks;
  if (!Number.isFinite(value)) return "unknown";
  const minutes = value / 600_000;
  const rounded = Math.abs(minutes - Math.round(minutes)) < 1e-9
    ? String(Math.round(minutes))
    : minutes.toFixed(places);
  return rounded;
}

/**
 * The branch contract owns the currency, not a form control. Every input,
 * card, comparison and export reads it here, so a USD branch can never ask for
 * a price or a wage in CAD.
 */
export function branchCurrency(nodes: BoardNode[]): "CAD" | "USD" {
  const economics = nodes.find((node) => node.data.family === "economics");
  return economics?.data.currency === "USD" ? "USD" : "CAD";
}

export function statusLabel(status: "pass" | "blocked" | "unknown"): string {
  if (status === "blocked") return "Blocked";
  if (status === "unknown") return "Unknown";
  return "Fits";
}

/** A demand unit noun is singular and display-safe; `order` is the fallback. */
export function unitNoun(label: string | null | undefined): string {
  return label?.trim() || "order";
}

export function pluralUnit(label: string | null | undefined): string {
  const noun = unitNoun(label);
  return noun.endsWith("s") ? noun : `${noun}s`;
}

export function secondsToMinutesInput(seconds: number | null | undefined): string {
  if (seconds === null || seconds === undefined) return "";
  return String(seconds / 60);
}
