/**
 * Small-cohort shares (D-32).
 *
 * A pack may state "about 20%". At twenty cases that is four, but the integer
 * count is an assumption: three or five cases are equally compatible with
 * "about 20%" at that cohort size, and each implies a different number of
 * affected cases. The display must therefore show the neighbouring integer
 * counts beside the ratio and label the basis as an assumption — never as an
 * observed mix. An observed mix is counted from rows and says so.
 */

export type AssumedShareInput = {
  label: string;
  numerator: number;
  denominator: number;
  /** The observed mix this assumption is not. */
  observedIn?: string;
  detail?: string;
};

export type NeighbouringCount = {
  numerator: number;
  denominator: number;
  percent: number;
};

export type AssumedShare = {
  label: string;
  numerator: number;
  denominator: number;
  percent: number;
  basis: "assumption";
  neighbouring: NeighbouringCount[];
  observedIn: string;
  note: string;
};

export type ObservedMix = {
  label: string;
  numerator: number;
  denominator: number;
  percent: number | null;
  basis: "observed";
  note: string;
};

function percentOf(numerator: number, denominator: number): number | null {
  if (!Number.isFinite(numerator) || !Number.isFinite(denominator) || denominator <= 0) return null;
  return Math.round((numerator * 100) / denominator);
}

function countText(entity: string, numerator: number, denominator: number): string {
  return numerator + " of " + denominator + " " + entity + " (about " + percentOf(numerator, denominator) + "%)";
}

/**
 * The assumed share with its integer neighbours. The entity names the counted
 * thing (for example "exceptions") so the sentence reads without the caller
 * stitching prose together.
 */
export function assumedShare(input: AssumedShareInput): AssumedShare {
  const numerator = Math.max(0, Math.min(input.denominator, Math.round(input.numerator)));
  const denominator = Math.max(1, Math.round(input.denominator));
  const neighbours: NeighbouringCount[] = [];
  for (const count of [numerator - 1, numerator + 1]) {
    if (count < 0 || count > denominator) continue;
    if (count === numerator) continue;
    neighbours.push({ numerator: count, denominator, percent: percentOf(count, denominator) ?? 0 });
  }
  const observedIn = input.observedIn ?? "no observed mix is recorded";
  const note =
    input.detail ??
    "The numerator and denominator are an assumption for a small cohort, not an observed mix.";
  return {
    label: input.label,
    numerator,
    denominator,
    percent: percentOf(numerator, denominator) ?? 0,
    basis: "assumption",
    neighbouring: neighbours,
    observedIn,
    note,
  };
}

/** One sentence that cannot be mistaken for a count taken from the register. */
export function assumedShareLine(share: AssumedShare, entity = "cases"): string {
  const neighbours = share.neighbouring
    .map((count) => countText(entity, count.numerator, count.denominator))
    .join(" and ");
  return (
    share.label +
    ": assumed " +
    countText(entity, share.numerator, share.denominator) +
    (neighbours ? "; neighbouring whole counts are " + neighbours : "") +
    ". This is an assumption, not an observed mix. " +
    share.note +
    " Observed mix it is not: " +
    share.observedIn +
    "."
  );
}

/** The observed mix from rows, or null when no row exists. */
export function observedMix(
  rows: ReadonlyArray<{ duplicateCandidate: boolean }>,
  label = "duplicate candidates",
  entity = "case(s)",
): ObservedMix | null {
  if (rows.length === 0) return null;
  const numerator = rows.filter((row) => row.duplicateCandidate).length;
  const denominator = rows.length;
  return {
    label,
    numerator,
    denominator,
    percent: percentOf(numerator, denominator),
    basis: "observed",
    note:
      "Counted from the rows on this register: " +
      numerator +
      " of " +
      denominator +
      " " +
      entity +
      " flagged. These rows are illustrative, not a population.",
  };
}

export function observedMixLine(mix: ObservedMix, entity = "case(s)"): string {
  return (
    "Observed on this register: " +
    mix.numerator +
    " of " +
    mix.denominator +
    " " +
    entity +
    " flagged as " +
    mix.label +
    (mix.percent === null ? "" : " (about " + mix.percent + "%)") +
    ". " +
    mix.note
  );
}
