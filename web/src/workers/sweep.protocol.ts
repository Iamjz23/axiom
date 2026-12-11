import { sweepOf, type SweepInput, type SweepMetric, type SweepResult, type SweepScope } from "../domain/sweep";
import type { BoardEdge, BoardNode } from "../domain/types";

/**
 * The wire between the comparison panel and its sweep worker. Everything here
 * is plain JSON: the request is cloned into the worker, the result is cloned
 * back. No function, DOM handle or API client crosses the boundary, and the
 * worker performs no network access.
 */
export type SweepSideRequest = {
  name: string;
  nodes: BoardNode[];
  edges: BoardEdge[];
  requestedUnits: number;
};

export type SweepJobRequest = {
  left: SweepSideRequest;
  right: SweepSideRequest;
  sweep: SweepInput;
  from: number;
  to: number;
  metric: SweepMetric;
  scope: SweepScope;
  /** The pool whose minutes the minutes objective names, when one is named. */
  poolId?: string;
};

export type SweepWorkerRequest = {
  type: "sweep";
  id: number;
  request: SweepJobRequest;
};

export type SweepWorkerResponse =
  | { type: "result"; id: number; result: SweepResult }
  | { type: "error"; id: number; message: string };

/** One implementation for the worker and the synchronous fallback. */
export function runSweepRequest(request: SweepJobRequest): SweepResult {
  return sweepOf({
    left: request.left,
    right: request.right,
    sweep: request.sweep,
    from: request.from,
    to: request.to,
    metric: request.metric,
    scope: request.scope,
    poolId: request.poolId,
  });
}
