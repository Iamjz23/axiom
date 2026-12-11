import type { CardData, VariableBasis } from "./types";

/**
 * The one reading of a per-unit cost (handbook M1.1).
 *
 * The engine already distinguishes an absent charge from an unknown one, but the
 * projection collapsed both into `undefined`, and the API serialized an absent
 * field as `null`. Four intents therefore shared one slot. This resolver names
 * them, infers the only unambiguous legacy case (a number), and leaves an old
 * null as `legacy_unspecified` instead of reinterpreting it as either "excluded"
 * or "unknown".
 */

export const LEGACY_COST_NOTE =
  "This record never stated a per-unit cost. Contribution and break-even stay withheld " +
  "until someone declares it excluded (no charge), zero, a known amount, or unknown.";

export type VariableCostReading = {
  /** What the record says after legacy inference. */
  basis: VariableBasis;
  /** The known amount, when there is one. */
  cents: number | null;
  /**
   * What the engine receives: `undefined` means no charge applies, `null` means
   * the cost is unknown (so money must not be claimed), a number is a charge.
   */
  engineValue: number | null | undefined;
  /** A sentence for the operator when the record is legacy or contradictory. */
  diagnostic: string | null;
};

function amountOf(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

export function resolveVariableCost(
  data: Pick<CardData, "variableCentsPerUnit" | "variableBasis">,
): VariableCostReading {
  const cents = amountOf(data.variableCentsPerUnit);
  const declared = data.variableBasis ?? null;

  if (declared === "known") {
    if (cents === null) {
      return {
        basis: "unknown",
        cents: null,
        engineValue: null,
        diagnostic:
          "This card says the per-unit cost is known but records no amount, so the cost stays unknown.",
      };
    }
    return { basis: "known", cents, engineValue: cents, diagnostic: null };
  }
  if (declared === "excluded") {
    if (cents !== null) {
      return {
        basis: "unknown",
        cents: null,
        engineValue: null,
        diagnostic:
          "This card excludes the per-unit cost but still records an amount; the amount is ignored and the cost stays unknown.",
      };
    }
    return { basis: "excluded", cents: null, engineValue: undefined, diagnostic: null };
  }
  if (declared === "unknown") {
    if (cents !== null) {
      return {
        basis: "unknown",
        cents: null,
        engineValue: null,
        diagnostic:
          "This card marks the per-unit cost unknown but still records an amount; the amount is ignored.",
      };
    }
    return { basis: "unknown", cents: null, engineValue: null, diagnostic: null };
  }
  if (declared === "legacy_unspecified") {
    return { basis: "legacy_unspecified", cents: null, engineValue: null, diagnostic: LEGACY_COST_NOTE };
  }
  // No basis on the record. A number is the one unambiguous legacy reading: the
  // operator typed a charge. Anything else is the old serializer's default and
  // cannot be read as "excluded" or "unknown" without inventing intent.
  if (cents !== null) return { basis: "known", cents, engineValue: cents, diagnostic: null };
  return {
    basis: "legacy_unspecified",
    cents: null,
    engineValue: null,
    diagnostic: LEGACY_COST_NOTE,
  };
}
