import type { CaseExample } from "./packs/manifest";

/**
 * Handbook section 3, first 15 minutes (line 92):
 *
 *   "Mark a normal example and an exception. Predict where work will wait or
 *    fail. -> A frozen prediction, visible denominator and a side-by-side case
 *    comparison."
 *
 * The packs already carry the cases (ordinary, exception, held-out) and the
 * workbench already validates them, but nothing read them: a learner could not
 * see the ordinary case beside the exception. This selector builds that
 * comparison, with the denominator stated rather than implied.
 */

export type CaseSide = {
  key: string;
  kind: CaseExample["kind"];
  unit: string;
  outcome: string;
  note: string | null;
};

export type CaseTrail = {
  /** The case the comparison is anchored on: the ordinary one when present. */
  ordinary: CaseSide | null;
  /** The case that strains the ordinary route. */
  exception: CaseSide | null;
  /** Held-out cases are named but never shown, so an evaluation stays blind. */
  heldOut: number;
  /**
   * The visible denominator: how many cases of each kind the pack declares. A
   * comparison without this invites "one case proved it".
   */
  denominator: { total: number; shown: number; heldOut: number };
  /** What the trail cannot answer, said plainly. */
  limits: string[];
};

function sideOf(example: CaseExample): CaseSide {
  return {
    key: example.key,
    kind: example.kind,
    unit: example.unit,
    outcome: example.outcome,
    note: example.note?.trim() ? example.note.trim() : null,
  };
}

export function caseTrailOf(examples: CaseExample[] | undefined): CaseTrail {
  const all = examples ?? [];
  const ordinary = all.find((example) => example.kind === "ordinary");
  const exception = all.find((example) => example.kind === "exception");
  const heldOut = all.filter((example) => example.kind === "held-out").length;
  const limits: string[] = [];
  if (!ordinary) limits.push("The pack declares no ordinary case, so there is no baseline to compare against.");
  if (!exception) limits.push("The pack declares no exception, so no case strains the ordinary route.");
  if (all.length < 3) {
    limits.push(
      "Three samples are enough to show a reversal; they are not a probability, and this pack declares fewer.",
    );
  }
  return {
    ordinary: ordinary ? sideOf(ordinary) : null,
    exception: exception ? sideOf(exception) : null,
    heldOut,
    denominator: { total: all.length, shown: all.length - heldOut, heldOut },
    limits,
  };
}

/** True when a comparison is meaningful enough to show side by side. */
export function comparable(trail: CaseTrail): boolean {
  return Boolean(trail.ordinary && trail.exception);
}

/** The line a reader sees first, so the denominator travels with the comparison. */
export function denominatorSentence(trail: CaseTrail): string {
  const { total, shown, heldOut } = trail.denominator;
  return heldOut > 0
    ? `${shown} case(s) shown of ${total} declared; ${heldOut} held out and not displayed.`
    : `${shown} case(s) shown of ${total} declared; no held-out case is recorded.`;
}
