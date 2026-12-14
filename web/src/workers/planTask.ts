import { planLimits, type PlanLimits, type PlanLimitsInput, type PlanAxis } from "../domain/planLimits";
import { planSetback, type PlanFault, type PlanSetback } from "../domain/planProbe";
import { planDigest } from "../domain/sequentialView";
import { fromBoardPayload, type GraphPayload } from "../domain/snapshot";

export type PlanTask = { type: "limits"; input: PlanLimitsInput } |
  { type: "probe"; axis: PlanAxis; fault: PlanFault };
export type PlanRequest = {
  id: number; digest: string; version: 3 | 4; graph: GraphPayload; task: PlanTask;
};
export type Output = PlanLimits | PlanSetback;

/** No legacy hydration, alternate schema, or calculation on the main thread. */
export function executePlanTask(req: PlanRequest): Output | null {
  try {
    const { version, graph, digest, task } = req;
    if ((version !== 3 && version !== 4) || graph.schema_version !== version) return null;
    const { nodes, edges, requestedUnits } = fromBoardPayload(graph);
    if (planDigest(nodes, edges, requestedUnits, version) !== digest) return null;
    if (task.type === "limits") return planLimits(graph, task.input);
    return task.type === "probe" ? planSetback(graph, task.axis, task.fault) : null;
  } catch { return null; }
}
