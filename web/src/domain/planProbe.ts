import { studyCapacity } from "./studyCapacity";
import { simulatePlan, simulateVectorPlan } from "../engine/routedPlan.mjs";
import type { PlanSide } from "./planComparison";
import { assessPlanPair, toPlanProbeAxis, type PlanAxis, type PlanTrial } from "./planLimits";
import { projectPlan, projectVectorPlan } from "./planProjection";
import { fromBoardPayload, type GraphPayload } from "./snapshot";

export type PlanFault = { kind: "capacity" } | { kind: "seconds" } |
  { kind: "unknown" | "refused"; nodeId: string } | { kind: "retry"; nodeId: string; ordinal: number };
export type PlanSetback = {
  fault: PlanFault; current: PlanTrial; changed: PlanTrial;
};

function replay(graph: GraphPayload): PlanSide | null {
  const { nodes, edges, requestedUnits } = fromBoardPayload(graph);
  if (graph.schema_version === 3) {
    const spec = projectPlan(nodes, edges, requestedUnits).spec;
    return spec ? { spec, result: simulatePlan(spec) } : null;
  }
  if (graph.schema_version === 4) {
    const spec = projectVectorPlan(nodes, edges, requestedUnits).spec;
    return spec ? { spec, result: simulateVectorPlan(spec) } : null;
  }
  return null;
}

/** A single, adverse counterfactual. A temporary board never leaves the
 * worker. Changes to authority and retry outcomes are deliberately NOT a
 * matched alternative and cannot become an editable or pinnable recipe. */
export function planSetback(graph: GraphPayload, axis: PlanAxis, fault: PlanFault): PlanSetback | null {
  try {
    const keys = Object.keys(fault).sort().join(",");
    const valid = fault.kind === "retry" ? "kind,nodeId,ordinal" :
      fault.kind === "refused" || fault.kind === "unknown" ? "kind,nodeId" : "kind";
    if (keys !== valid) return null;
    const before = replay(graph);
    if (!before) return null;
    const binding = toPlanProbeAxis(graph, axis);
    if (!binding) return null;
    const nodeId = fault.kind === "capacity" || fault.kind === "seconds" ? binding.node_id : fault.nodeId;
    const node = graph.nodes.find(n => n.id === nodeId);
    if (!node) return null;
    const data = { ...node.data };
    const patch = () => replay({ ...graph, nodes: graph.nodes.map(n => n === node ? { ...node, data } : n) });
    let after: PlanSide | null;
    if (fault.kind === "capacity") {
      if (binding.kind !== "capacity" || !data.availableSeconds) return null;
      data.availableSeconds = studyCapacity(data.availableSeconds, 500, "retained_floor_v1").realized;
      after = patch();
    } else if (fault.kind === "seconds") {
      if (binding.kind === "primary" && data.activeSeconds) {
        data.activeSeconds = Math.ceil(data.activeSeconds * 105 / 100);
      } else if (binding.kind === "secondary" && binding.secondary_index != null && data.extraResources?.[binding.secondary_index]) {
        data.extraResources = data.extraResources.map((e,i) => i !== binding.secondary_index ? e :
          { ...e, activeSeconds: Math.ceil(e.activeSeconds * 105 / 100) });
      } else return null;
      after = patch();
    } else if (fault.kind === "retry") {
      const row = before.result.trace[fault.ordinal - 1];
      if (!Number.isSafeInteger(fault.ordinal) || !row || !("visits" in row) ||
          !row.visits.some(v => v.attempt === 2 && v.nodeId === nodeId && v.outcome === "pass")) return null;
      const event = data.retryEvents?.find(e => e.ordinal === row.ordinal && e.caseId === row.id &&
        e.trigger === "verification_failed" && e.secondOutcome === "pass");
      if (!event || !data.retryEvents) return null;
      data.retryEvents = data.retryEvents.map(e => e === event ? { ...e, secondOutcome: "fail" } : e);
      after = patch();
      if (after?.result.engineVersion !== "routed-week/3" ||
          after.result.trace[row.ordinal - 1].retryStop !== "exhausted") return null;
    } else if (fault.kind === "unknown" || fault.kind === "refused") {
      // Use the effective gate after all carriers have been merged. Never
      // loosen an existing refusal or change a deadline into a local rule.
      const gateId = before.spec.decisions.find(d => d.id === nodeId)?.hold?.gateId;
      if (!gateId || !before.spec.gates.some(g => g.id === gateId && g.state === "pass")) return null;
      const state = fault.kind === "unknown" ? "unknown" as const : "fail" as const;
      const spec = { ...before.spec, gates: before.spec.gates.map(g => g.id === gateId ? { ...g, state } : g) };
      after = spec.engineVersion === "routed-week/3" ? { spec, result: simulateVectorPlan(spec) }
        : { spec, result: simulatePlan(spec) };
      if (!after.result.trace.some(r => r.gateId === gateId)) return null;
    } else return null;
    const pair = after && assessPlanPair(before, after, axis);
    return pair ? { ...pair, fault } : null;
  } catch { return null; }
}
