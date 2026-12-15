import { compareSides, dominance, sideOf, type CompareResult } from "../domain/compare";
import {
  ROUTED_ENGINE_VERSION,
  SERIAL_ENGINE_VERSION,
  evaluateRoutedRun,
  type RoutedRunOutput,
} from "../domain/routedRun";
import { archivedWindowProjection, hasDecisionCard } from "../domain/routedProjection";
import { evaluatePlanRun, evaluateVectorPlanRun } from "../domain/planProjection";
import { serialPoolAmbiguity } from "../domain/project";
import { fromGraphPayload, type GraphPayload } from "../domain/snapshot";
import { comparisonSweep, sweepRecord } from "../domain/sweep";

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
/**
 * R3-1: the version of this bundle's output. `api/axiom/replay.py` pins the same
 * string and refuses a built artifact that reports another (503), so a stale
 * `replay.mjs` can never record a `mismatch` for a run it could not reproduce.
 * Bump both together whenever the replayed output changes shape.
 */
export const REPLAY_RUNNER_VERSION = "axiom-replay/8";
/** Runner /8 output key sets did not change. A pre-/5 bundle must not silently
 * ignore the extra comparison semantics or the stored-run archive switch. */
export const REPLAY_COMPARISON_POLICY = "axiom-run-policy/5";

/**
 * R4-7: the shape of the replayed output, kept next to the version it belongs to.
 * `infra/replay/replay.test.mjs` runs a real pair through each engine and fails when
 * the keys it gets differ from these, and pins this table per version; changing the
 * output without bumping the version above therefore fails the gate instead of
 * relying on someone remembering to edit a string. The API also records a short hash
 * of the built bundle (`run.mjs --version`) with every verification.
 *
 * Sorted. `routed.comparison` is the nested object the routed digest covers.
 */
export const REPLAY_OUTPUT_KEYS = {
  serial: [
    "comparable",
    "currency",
    "reasons",
    "requested_units",
    "rows",
    "sweep",
    "verdict",
    "verdict_reason",
  ],
  routed: [
    "comparable",
    "comparison",
    "currency",
    "diagnostics",
    "eligibility",
    "engine_version",
    "ledgers",
    "reasons",
    "requested_units",
    "rows",
    "verdict",
    "verdict_reason",
  ],
  plan: [
    "comparable", "currency", "engine_version", "ledgers", "plan", "reasons",
    "requested_units", "rows", "verdict", "verdict_reason",
  ],
  vector: [
    "comparable", "currency", "engine_version", "ledgers", "plan", "reasons",
    "requested_units", "rows", "verdict", "verdict_reason",
  ],
  "routed.comparison": [
    "baseline_step_seconds",
    "basis",
    "basis_text",
    "coverage",
    "new_minutes",
    "new_units",
    "old_minutes",
    "old_route_seconds",
    "old_units",
    "pinned_note",
    "pool",
    "released_minutes",
    "reversal",
    "sweep",
    "throughput_delta",
  ],
} as const;

export type ReplayRequest = {
  baseline: GraphPayload;
  candidate: GraphPayload;
  /**
   * The engine the run was frozen under. Absent means `serial-week/1`, so a
   * request written before the routed engine existed still replays unchanged.
   */
  engine_version?: string;
  /** The names the displayed comparison used; the verdict text quotes them. */
  baseline_name?: string;
  candidate_name?: string;
  /** Private shadow evaluation for mismatching historical receipts only. */
  archive_window_v5?: boolean;
  /** Internal only. Selected by the API from an existing ordinary run. */
  comparison_policy?: "archive_v4";
};

export type ReplayOutput = {
  comparable: boolean;
  reasons: string[];
  verdict: string;
  verdict_reason: string;
  rows: CompareResult["rows"];
  currency: string;
  requested_units: number;
  /**
   * R2-1: the volume sweep, computed here from the two snapshots with the same
   * `comparisonSweep` the panel shows. Runs frozen under `axiom-run-policy/4` and
   * later digest it, so "verified" covers the summary, limits and coverage shown
   * under it. A run from an earlier policy never digested it.
   */
  sweep: ReturnType<typeof sweepRecord>;
};

/**
 * The request cannot be replayed by this entry (an engine it does not know, or a
 * board that does not belong to the named engine). `infra/replay/run.mjs` turns
 * it into exit 2, which the API reports as 422 `replay_unsupported_format`,
 * distinct from a crash (exit 1, 503 `replay_unavailable`).
 */
export class ReplayRequestError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ReplayRequestError";
  }
}

export type ReplayResult = ReplayOutput | RoutedRunOutput |
  ReturnType<typeof evaluatePlanRun> | ReturnType<typeof evaluateVectorPlanRun>;

/** Dispatch on the engine the run names; never on the shape of the answer. */
export function evaluateRun(request: ReplayRequest): ReplayResult {
  const engine = request.engine_version ?? SERIAL_ENGINE_VERSION;
  if (request.comparison_policy !== undefined && request.comparison_policy !== "archive_v4") {
    throw new ReplayRequestError("unsupported comparison policy");
  }
  const readable = (graph: GraphPayload) => {
    if (!Array.isArray(graph?.nodes) || !Array.isArray(graph.edges) ||
        !graph.nodes.every((n) => n?.data) || !graph.edges.every((e) => e)) {
      throw new ReplayRequestError("a stored snapshot is not a readable graph");
    }
    const version = graph.schema_version === undefined ? 1 : graph.schema_version;
    if (![1,2,3,4].includes(version) || graph.nodes.some(n =>
        typeof n.data !== "object" ||
        (version < 3 && Object.hasOwn(n.data, "jointCounts")) ||
        (version !== 4 && (Object.hasOwn(n.data, "extraResources") || Object.hasOwn(n.data, "retryEvents"))))) {
      throw new ReplayRequestError("the graph version cannot carry these inputs");
    }
    return graph.schema_version === undefined ? { ...graph, schema_version: version } : graph;
  };
  request = { ...request, baseline: readable(request.baseline), candidate: readable(request.candidate) };
  if (engine === "routed-week/2" || engine === "routed-week/3") {
    const schema = engine === "routed-week/2" ? 3 : 4;
    if (request.candidate.schema_version !== schema || request.archive_window_v5 !== undefined ||
        request.comparison_policy !== undefined ||
        ![schema-1,schema].includes(request.baseline.schema_version)) {
      throw new ReplayRequestError("a plan requires its matching candidate and compatible parent schema");
    }
    try {
      return schema === 4 ? evaluateVectorPlanRun(request) : evaluatePlanRun(request);
    } catch {
      // Never forward a private case identifier, label or draft to stderr.
      throw new ReplayRequestError("the two-decision plan is not executable");
    }
  }
  if (request.baseline.schema_version >= 3 || request.candidate.schema_version >= 3) {
    throw new ReplayRequestError("advanced graphs require their matching plan engine");
  }
  // /6 refuses ambiguous serial snapshots (including a serial baseline
  // beside a routed candidate). No replay of an old first/last-wins value.
  for (const graph of [request.baseline, request.candidate]) {
    if (hasDecisionCard(graph.nodes)) continue;
    const issue = serialPoolAmbiguity(graph.nodes, graph.edges);
    if (issue) throw new ReplayRequestError(issue.message);
  }
  if (engine === SERIAL_ENGINE_VERSION) return evaluateSerialRun(request);
  if (engine === ROUTED_ENGINE_VERSION) return evaluateRoutedReplay(request);
  throw new ReplayRequestError("engine_version " + JSON.stringify(engine) + " has no replay in this build");
}

function evaluateRoutedReplay(request: ReplayRequest): RoutedRunOutput {
  let baseline: ReturnType<typeof fromGraphPayload>;
  let candidate: ReturnType<typeof fromGraphPayload>;
  try {
    baseline = fromGraphPayload(request.baseline);
    candidate = fromGraphPayload(request.candidate);
  } catch {
    // A stored snapshot that is not a graph is a fact about the input; retrying
    // cannot change it (D-11: 422, never 503).
    throw new ReplayRequestError("a stored snapshot is not a readable graph");
  }
  if (!hasDecisionCard(candidate.nodes)) {
    throw new ReplayRequestError(
      "routed-week/1 replays a board with a split; the candidate has none",
    );
  }
  return evaluateRoutedRun({
    baseline: { name: request.baseline_name, nodes: baseline.nodes, edges: baseline.edges,
      schema_version: request.baseline.schema_version },
    candidate: { name: request.candidate_name, nodes: candidate.nodes, edges: candidate.edges,
      schema_version: request.candidate.schema_version },
  }, request.archive_window_v5 === true ? archivedWindowProjection : undefined, request.comparison_policy);
}

export function evaluateSerialRun(request: ReplayRequest): ReplayOutput {
  const leftGraph = fromGraphPayload(request.baseline);
  const rightGraph = fromGraphPayload(request.candidate);
  const left = sideOf({
    name: request.baseline_name || "baseline",
    nodes: leftGraph.nodes,
    schema_version: request.baseline.schema_version,
    edges: leftGraph.edges,
    requestedUnits: leftGraph.requestedUnits,
  }, request.comparison_policy);
  const right = sideOf({
    name: request.candidate_name || "candidate",
    nodes: rightGraph.nodes,
    schema_version: request.candidate.schema_version,
    edges: rightGraph.edges,
    requestedUnits: rightGraph.requestedUnits,
  }, request.comparison_policy);
  const comparison = compareSides(left, right, request.comparison_policy);
  const verdict = dominance(left, right, request.comparison_policy);
  const sweep = comparisonSweep(
    { name: left.name, nodes: left.nodes, edges: left.edges, requestedUnits: rightGraph.requestedUnits,
      schema_version: request.baseline.schema_version },
    { name: right.name, nodes: right.nodes, edges: right.edges, requestedUnits: rightGraph.requestedUnits,
      schema_version: request.candidate.schema_version },
    rightGraph.requestedUnits,
    request.comparison_policy,
  );
  return {
    comparable: comparison.comparable,
    reasons: comparison.reasons,
    verdict: verdict.verdict,
    verdict_reason: verdict.reason,
    rows: comparison.rows,
    currency: right.currency,
    requested_units: rightGraph.requestedUnits,
    sweep: sweepRecord(sweep),
  };
}
