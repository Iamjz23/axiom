import {
  PLAN_ENGINE_VERSION, VECTOR_ENGINE_VERSION, simulatePlan, simulateVectorPlan,
  type PlanResult, type VectorResult,
} from "../engine/routedPlan.mjs";
import { projectPlan, projectVectorPlan } from "./planProjection";
import { hashText, isEngineEdge, semanticDigest } from "./semantic";
import { timeStage } from "./solverTiming";
import type { BoardEdge, BoardNode } from "./types";

type Reach = {
  /** Visits actually reached in this run, never joint-table assignments. */
  arrivals: ReadonlyMap<string, number>;
  volumes: ReadonlyMap<string, number>;
  uncertainArrivals: ReadonlySet<string>;
};

export type SequentialView = ReturnType<typeof projectPlan> & Reach & { result: PlanResult | null };
export type AtomicView = ReturnType<typeof projectVectorPlan> & Reach & { result: VectorResult | null };

/** The original digest intentionally ignores wire IDs and normalizes missing
 * handles. Plan traces name the actual inbound wire, including at a stop.
 * Positions, selection, annotations and display order still do not invalidate it. */
export function planDigest(nodes: BoardNode[], edges: BoardEdge[], units: number, version: 3 | 4 = 3) {
  const wires = edges.filter(isEngineEdge).map((edge) => JSON.stringify([
    edge.id, edge.source, edge.target, edge.relation, edge.sourceHandle, edge.targetHandle,
  ])).sort();
  // Even an annotation can invalidate a draft at the size or unique-ID boundary.
  const invalidIds = new Set(edges.map((e) => e.id)).size !== edges.length;
  // Evidence detail can change the issuer's instruction without editing a
  // numeric field. Include it in the new generation key, not in the trace.
  const inputs: unknown[] = [units, wires, invalidIds, edges.length > 400];
  if (version === 4) inputs.push(nodes.filter(n => n.data.family === "evidence")
    .map(n => JSON.stringify([n.id, n.data.detail])).sort());
  return (version === 4 ? "v4:" + VECTOR_ENGINE_VERSION : "v3:" + PLAN_ENGINE_VERSION) +
    ":" + semanticDigest(nodes, edges, { titles: true }) + ":" + hashText(JSON.stringify(inputs));
}

function emptyReach(): Reach {
  return { arrivals: new Map(), volumes: new Map(), uncertainArrivals: new Set() };
}

function unavailable() {
  return {
    spec: null, result: null, ...emptyReach(),
    issues: [{ code: "plan_unavailable", detail: "Check both decisions, their joint cases and the capacity inputs." }],
  };
}

// One physical wire arrival per case. An internal retry is an extra visit on
// the same process, not another arrival at either decision or along a wire.
function reach(result: PlanResult | VectorResult, version: string, demandId: string,
    edges: BoardEdge[], units: number): Reach {
  const { ledger, trace } = result;
  if (result.engineVersion !== version || result.requested.units !== units ||
      ledger.arrived !== units || trace.length !== units ||
      ledger.completed + ledger.held + ledger.rejected + ledger.deferred + ledger.capacityUnknown !== units) {
    throw new Error("Invalid plan result.");
  }

  // Only count witnessed prefixes. A known stop proves zero visits farther
  // down that path. An uncertain stop does not prove a downstream zero.
  const arrivals = new Map<string, number>();
  const volumes = new Map<string, number>();
  const pending = new Set<string>();
  for (const edge of edges) if (edge.relation === "flows_to") volumes.set(edge.id, 0);
  for (const [index, row] of trace.entries()) {
    if (row.ordinal !== index + 1 || row.nodeIds.length !== row.edgeIds.length + 1 ||
        row.nodeIds[0] !== demandId) throw new Error("Invalid plan result.");
    if (row.disposition === "capacity_unknown" && row.stopNodeId) pending.add(row.stopNodeId);
    for (const id of row.nodeIds) arrivals.set(id, (arrivals.get(id) ?? 0) + 1);
    for (const id of row.edgeIds) volumes.set(id, (volumes.get(id) ?? 0) + 1);
  }
  // An edge badge is an exact count, never a lower bound. Hide badges
  // downstream of unresolved work without fabricating a continuation.
  const uncertainArrivals = new Set<string>();
  if (pending.size) {
    const outgoing = new Map<string, BoardEdge[]>();
    for (const edge of edges) if (edge.relation === "flows_to") {
      const links = outgoing.get(edge.source) ?? [];
      links.push(edge);
      outgoing.set(edge.source, links);
    }
    // Set iteration also visits newly added nodes, once per node.
    for (const id of pending) for (const edge of outgoing.get(id) ?? []) {
      volumes.delete(edge.id);
      uncertainArrivals.add(edge.target);
      pending.add(edge.target);
    }
  }
  return { arrivals, volumes, uncertainArrivals };
}

/** Project once per generation. Never retry a refusal under another engine. */
export function sequentialView(nodes: BoardNode[], edges: BoardEdge[], units: number): SequentialView {
  try {
    const compiled = timeStage("compile", () => projectPlan(nodes, edges, units));
    const { spec } = compiled;
    if (!spec || compiled.issues.length) return { ...compiled, result: null, ...emptyReach() };
    const result = timeStage("solve", () => simulatePlan(spec));
    return { ...compiled, result, ...reach(result, PLAN_ENGINE_VERSION, spec.demandId, edges, units) };
  } catch {
    return unavailable();
  }
}

export function atomicView(nodes: BoardNode[], edges: BoardEdge[], units: number): AtomicView {
  try {
    const compiled = timeStage("compile", () => projectVectorPlan(nodes, edges, units));
    const { spec } = compiled;
    if (!spec || compiled.issues.length) return { ...compiled, result: null, ...emptyReach() };
    const result = timeStage("solve", () => simulateVectorPlan(spec));
    return { ...compiled, result, ...reach(result, VECTOR_ENGINE_VERSION, spec.demandId, edges, units) };
  } catch {
    return unavailable();
  }
}
