import { compareSides, dominance, sideOf, type CompareResult } from "../domain/compare";
import { fromGraphPayload, type GraphPayload } from "../domain/snapshot";

/**
 * The local authoritative replay (handbook M1.3, "delivery boundary").
 *
 * This is the SAME domain code the browser runs: the panel computes the numbers
 * with `compareSides`/`dominance`, and this entry computes them again from the
 * canonical snapshots the server stored. It is bundled by
 * `vite.replay.config.ts` into `web/replay-dist/replay.mjs` and invoked by
 * `infra/replay/run.mjs`, so "verified" means two independent processes ran one
 * implementation over the same input, not that a client labelled its own output.
 */
export type ReplayRequest = {
  baseline: GraphPayload;
  candidate: GraphPayload;
  /** The names the displayed comparison used; the verdict text quotes them. */
  baseline_name?: string;
  candidate_name?: string;
};

export type ReplayOutput = {
  comparable: boolean;
  reasons: string[];
  verdict: string;
  verdict_reason: string;
  rows: CompareResult["rows"];
  currency: string;
  requested_units: number;
};

export function evaluateRun(request: ReplayRequest): ReplayOutput {
  const leftGraph = fromGraphPayload(request.baseline);
  const rightGraph = fromGraphPayload(request.candidate);
  const left = sideOf({
    name: request.baseline_name || "baseline",
    nodes: leftGraph.nodes,
    edges: leftGraph.edges,
    requestedUnits: leftGraph.requestedUnits,
  });
  const right = sideOf({
    name: request.candidate_name || "candidate",
    nodes: rightGraph.nodes,
    edges: rightGraph.edges,
    requestedUnits: rightGraph.requestedUnits,
  });
  const comparison = compareSides(left, right);
  const verdict = dominance(left, right);
  return {
    comparable: comparison.comparable,
    reasons: comparison.reasons,
    verdict: verdict.verdict,
    verdict_reason: verdict.reason,
    rows: comparison.rows,
    currency: right.currency,
    requested_units: rightGraph.requestedUnits,
  };
}
