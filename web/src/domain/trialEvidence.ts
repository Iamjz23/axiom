import type { Trial } from "../api/client";

/**
 * PROOF-2: a legacy free-text observation ("saved $2,000") reopens verbatim as a historical
 * report whose amount is unresolved. It is shown with this label, never as an observed or
 * verified figure, until a typed measurement and a review exist.
 */
export const HISTORICAL_LABEL = "Historical report, amount unresolved";

type Entry = NonNullable<Trial["observations"]>[number];

export function isHistoricalEntry(entry: Pick<Entry, "historical_report">): boolean {
  return entry.historical_report === true;
}

/** True when every recorded observation is an untyped historical text (and one exists). */
export function historicalOnly(trial: Pick<Trial, "observations">): boolean {
  const entries = trial.observations ?? [];
  return entries.length > 0 && entries.every(isHistoricalEntry);
}

export function observationHeading(trial: Pick<Trial, "observations">): string {
  return historicalOnly(trial) ? "Historical report" : "Observed";
}
