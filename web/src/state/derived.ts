import { useMemo, useRef } from "react";
import { compareRouted } from "../domain/routedComparison";
import { hasDecisionCard, projectRouted } from "../domain/routedProjection";
import { summariseRouted } from "../domain/routedSummary";
import { projectGraph } from "../domain/project";
import { atomicView, planDigest, sequentialView } from "../domain/sequentialView";
import { isEngineEdge, semanticDigest } from "../domain/semantic";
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
export function useDerived(nodes: BoardNode[], edges: BoardEdge[], requestedUnits: number, graphVersion: 1 | 2 | 3 | 4 = 1) {
  const digest = useMemo(() => graphVersion === 3 || graphVersion === 4
    ? planDigest(nodes, edges, requestedUnits, graphVersion)
    : semanticDigest(nodes, edges, { titles: true }), [nodes, edges, graphVersion, requestedUnits]);
  // Legacy compilers name the first invalid executable connection in a saved
  // draft. The public digest is intentionally order-independent; local memo
  // reuse must also bind the ordered inputs that select that repair message.
  // A drag changes nodes, not edges, so it adds no work here.
  const legacyWireOrder = useMemo(() => graphVersion <= 2
    ? JSON.stringify(edges.filter(isEngineEdge).map(({ relation, source, target, sourceHandle, targetHandle }) =>
      [relation, source, target, sourceHandle, targetHandle]))
    : "", [edges, graphVersion]);
  // Memos read through a ref and run only when their computation inputs change.
  const board = useRef({ nodes, edges });
  board.current = { nodes, edges };

  const sequential = useMemo(() => graphVersion === 3
    ? sequentialView(board.current.nodes, board.current.edges, requestedUnits) : undefined,
    [graphVersion, digest, requestedUnits]);

  const atomic = useMemo(() => graphVersion === 4
    ? atomicView(board.current.nodes, board.current.edges, requestedUnits) : undefined,
    [graphVersion, digest, requestedUnits]);

  // Seed a refusal for older consumers that choose the serial result when
  // routed is null. Neither legacy compiler runs on a two-decision board.
  const unsupported = useMemo(() => sequential || atomic ? [{
    severity: "error" as const, code: "sequential_only",
    message: "Use the two-decision view. This feature supports single-split boards only.",
  }] : null, [sequential, atomic]);

  // A board with a split is a routed week: it compiles to routed-week/1 rather
  // than the serial path. The strip below renders that result, not a serial
  // approximation with the split erased.
  const routed = useMemo(
    () => unsupported ? { spec: null, diagnostics: unsupported, baselineSeconds: null }
      : (hasDecisionCard(board.current.nodes) ? timeStage("compile", () => projectRouted(board.current.nodes, board.current.edges)) : null),
    [digest, legacyWireOrder, unsupported],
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
  // Serial loads retain pool order, and the live HUD uses that order for an
  // exact tie. Bind only that order, not positions, evidence or case rows.
  const serial = routed === null;
  const serialPoolOrder = useMemo(() => serial
    ? JSON.stringify(nodes.filter(node => node.data.family === "constraint").map(node => node.id))
    : "", [nodes, serial]);
  const projection = useMemo(
    () => unsupported ? { scenario: null, result: null, diagnostics: unsupported, processIds: [] }
      : timeStage("serial", () => projectGraph(board.current.nodes, board.current.edges, requestedUnits)),
    [digest, legacyWireOrder, serialPoolOrder, requestedUnits, unsupported],
  );
  const poolTitles = useMemo(() => new Map(
    board.current.nodes.filter((node) => node.data.family === "constraint")
      .map((node) => [node.data.resourceId ?? node.id, node.data.title] as const),
  ), [digest]);
  return { ...(sequential ? { sequential } : {}), ...(atomic ? { atomic } : {}),
    digest, routed, routedRun, routedSummary, projection, poolTitles };
}
