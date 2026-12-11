import { decisionDriver, projectGraph, type Projection } from "./project";
import { pluralUnit, unitNoun } from "./format";
import type { BoardEdge, BoardNode } from "./types";

/**
 * A prediction question with a frozen, case-specific answer key.
 *
 * The old item asked a shelf-label question ("individual or pooled serves ten")
 * of every project, so a bookkeeping case was graded on a print shop's answer.
 * This one is computed from the saved case at the moment the question opens:
 * the key, the denominator and the binding pool are fixed, and a project whose
 * inputs are incomplete gets "cannot be determined" rather than a guess.
 */

export type PredictionKey = "serves" | "short" | "undetermined";

export type PredictionCase = {
  units: number;
  unitLabel: string;
  question: string;
  key: PredictionKey;
  feasible: number | null;
  binding: string | null;
  driver: string;
};

function bindingPool(projection: Projection): string | null {
  const pools = projection.result?.requested.pools ?? [];
  if (pools.length === 0) return null;
  const blocked = pools.filter((pool) => pool.state === "blocked");
  const considered = blocked.length > 0 ? blocked : pools;
  const utilisation = (pool: (typeof pools)[number]) =>
    Number(pool.usedTicks ?? pool.minimumTicks ?? "0") / (pool.availableSeconds ?? 1);
  return [...considered].sort((left, right) => utilisation(right) - utilisation(left))[0]?.id ?? null;
}

export function freezePrediction(input: {
  nodes: BoardNode[];
  edges: BoardEdge[];
  units: number;
  unitLabel: string | null | undefined;
}): PredictionCase {
  const units = Math.max(0, Math.trunc(input.units));
  const noun = pluralUnit(input.unitLabel);
  const label = unitNoun(input.unitLabel);
  const projection = projectGraph(input.nodes, input.edges, units);
  const driver = decisionDriver(input.nodes, projection);
  const result = projection.result;
  const feasible = result?.feasible?.units ?? null;
  const binding = bindingPool(projection);
  const question = `At ${units} ${noun}, can this saved route serve them?`;
  let key: PredictionKey = "undetermined";
  if (result && result.requested.status !== "unknown" && feasible !== null) {
    key = feasible >= units ? "serves" : "short";
  }
  return { units, unitLabel: label, question, key, feasible, binding, driver };
}

export function predictionChoices(caseFile: PredictionCase): Array<{ key: PredictionKey; label: string }> {
  const noun = pluralUnit(caseFile.unitLabel);
  return [
    { key: "serves", label: `Yes — the saved route serves ${caseFile.units} ${noun}` },
    { key: "short", label: `No — fewer than ${caseFile.units} ${noun} fit` },
    { key: "undetermined", label: "Cannot be determined from the saved inputs" },
  ];
}

export function predictionVerdict(
  caseFile: PredictionCase,
  answer: PredictionKey | null,
): { correct: boolean | null; text: string } {
  const noun = pluralUnit(caseFile.unitLabel);
  const binding = caseFile.binding ? `The binding pool is ${caseFile.binding}.` : "";
  if (answer === null) return { correct: null, text: "" };
  const actual =
    caseFile.key === "serves"
      ? `The saved route serves all ${caseFile.units} ${noun}. ${binding}`
      : caseFile.key === "short"
        ? `Only ${caseFile.feasible ?? 0} of ${caseFile.units} ${noun} fit. ${binding}`
        : `The result is open: ${caseFile.driver}`;
  const correct = answer === caseFile.key;
  return {
    correct,
    text: `${correct ? "Correct." : "Not this time."} ${actual}`,
  };
}
