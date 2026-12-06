/** Display formatting. Minor units become money only at the edge. */

export function formatMoney(
  cents: string | number | null | undefined,
  currency = "CAD",
): string {
  if (cents === null || cents === undefined || cents === "") return "unknown";
  const value = typeof cents === "string" ? Number(cents) : cents;
  if (!Number.isFinite(value)) return "unknown";
  const amount = Math.abs(value) / 100;
  const text = amount.toLocaleString("en-CA", {
    minimumFractionDigits: 0,
    maximumFractionDigits: 2,
  });
  return `${value < 0 ? "-" : ""}${currency} ${text}`;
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

export function statusLabel(status: "pass" | "blocked" | "unknown"): string {
  if (status === "blocked") return "Blocked";
  if (status === "unknown") return "Unknown";
  return "Fits";
}

export function secondsToMinutesInput(seconds: number | null | undefined): string {
  if (seconds === null || seconds === undefined) return "";
  return String(seconds / 60);
}
