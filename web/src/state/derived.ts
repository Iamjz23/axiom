import { useMemo, useRef } from "react";
import { compareRouted } from "../domain/routedComparison";
import { hasDecisionCard, projectRouted } from "../domain/routedProjection";
import { summariseRouted } from "../domain/routedSummary";
import { projectGraph } from "../domain/project";
import { semanticDigest } from "../domain/semantic";
import { timeStage } from "../domain/solverTiming";
import { simulateRouted } from "../engine/routed.mjs";
import type { BoardEdge, BoardNode } from "../domain/types";

/**
 * What the board computes, memoised on what it computes (UX-02).
 *
 * `nodes` and `edges` change identity on every drag frame, but a move changes
 * no answer. The memos below are keyed on the semantic digest, with titles kept
 * because diagnostic and driver sentences quote them, so a drag, a selection or
 * an annotation wire reuses the last projection instead of recompiling it.
 */
export function useDerived(nodes: BoardNode[], edges: BoardEdge[], requestedUnits: number) {
  const digest = useMemo(() => semanticDigest(nodes, edges, { titles: true }), [nodes, edges]);
  // The memos read the board through a ref: the digest, not the arrays'
  // identity, decides when they run again.
  const board = useRef({ nodes, edges });
  board.current = { nodes, edges };

  // A board with a split is a routed week: it compiles to routed-week/1 rather
  // than the serial path. The strip below renders that result, not a serial
  // approximation with the split erased.
  const routed = useMemo(
    () => (hasDecisionCard(board.current.nodes) ? timeStage("compile", () => projectRouted(board.current.nodes, board.current.edges)) : null),
    [digest],
  );
  const routedRun = useMemo(() => {
    const spec = routed?.spec;
    if (!spec) return null;
    try {
      const result = timeStage("solve", () => simulateRouted(spec));
      return {
        result,
        summary: summariseRouted(result, spec),
        // The old route is only drawn when the split records its baseline.
        comparison: timeStage("compare", () => compareRouted(spec, result, routed.baselineSeconds)),
      };
    } catch {
      return null;
    }
  }, [routed]);
  const routedSummary = routedRun?.summary ?? null;
  const projection = useMemo(
    () => timeStage("serial", () => projectGraph(board.current.nodes, board.current.edges, requestedUnits)),
    [digest, requestedUnits],
  );
  const poolTitles = useMemo(() => new Map(
    board.current.nodes.filter((node) => node.data.family === "constraint")
      .map((node) => [node.data.resourceId ?? node.id, node.data.title] as const),
  ), [digest]);
  return { digest, routed, routedRun, routedSummary, projection, poolTitles };
}
