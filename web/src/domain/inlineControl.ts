import { ROUTED_MAX_STEP_SECONDS } from "./routedProjection";
import { quickBarLocks } from "./studio";
import type { BoardEdge, BoardNode, CardData } from "./types";

export type InlineControl = {
  kind: "volume" | "processSeconds" | "capacitySeconds" | "exceptionCases";
  label: string;
  unit: "cases" | "seconds";
  value: number | null;
  min: number;
  max: number;
  step: number;
  lockReason?: string;
};

const whole = (n: unknown): n is number => typeof n === "number" && Number.isSafeInteger(n) && n >= 0;

/** Select a single real engine input. No simulated number for a missing observation. */
export function getInlineControl(
  nodes: BoardNode[], _edges: BoardEdge[], nodeId: string,
): InlineControl | null {
  const data = nodes.find((node) => node.id === nodeId)?.data;
  if (!data) return null;
  const base = { min: 0, step: 1 };
  switch (data.family) {
    case "demand":
      return { ...base, kind: "volume", label: "Weekly volume", unit: "cases",
        value: data.requestedUnits ?? null, max: 10_000, lockReason: quickBarLocks(nodes, null).volume };
    case "process":
      return { ...base, kind: "processSeconds", label: "Active time", unit: "seconds",
        value: data.activeSeconds ?? null,
        max: nodes.some((n) => n.data.family === "decision") ? ROUTED_MAX_STEP_SECONDS : 10_000_000 };
    case "constraint":
      return { ...base, kind: "capacitySeconds", label: "Available time", unit: "seconds",
        value: data.availableSeconds ?? null, max: 1e9 };
    case "decision": {
      const a = data.standardCases, b = data.exceptionCases, missing = data.missingCases ?? 0;
      const count = whole(a) && whole(b) ? a + b : null;
      const demand = nodes.filter((node) => node.data.family === "demand");
      const observed = data.observedCases?.length || data.order === "observed";
      const coherent = demand.length === 1 && nodes.filter((n) => n.data.family === "decision").length === 1 &&
        count !== null && whole(missing) && count + missing === demand[0].data.requestedUnits && count <= 10_000;
      return {
        ...base, kind: "exceptionCases", label: "Exception cases", unit: "cases",
        value: observed ? data.observedCases?.filter((row) => row.route === "exception").length ?? null : b ?? null,
        max: count ?? 0,
        lockReason: observed ? "The observed case list fixes the mix and order."
          : !coherent ? "Complete the route counts in the inspector first."
          : !count ? "No classified cases to redistribute." : undefined,
      };
    }
    default: return null;
  }
}

/** A slider can only change its named integer input. No topology, gates, evidence or cohort rewrites. */
export function editInline(nodes: BoardNode[], edges: BoardEdge[], nodeId: string, value: number) {
  const control = getInlineControl(nodes, edges, nodeId);
  if (!control || control.lockReason) throw new Error(control?.lockReason ?? "This card has no editable control.");
  if (!whole(value) || value > control.max) throw new Error("Enter a whole number from 0 to " + control.max + ".");
  if (value === control.value) return nodes;
  const patch: Partial<CardData> = control.kind === "volume" ? { requestedUnits: value }
    : control.kind === "capacitySeconds" ? { availableSeconds: value }
    : control.kind === "processSeconds" ? { activeSeconds: value }
    : { exceptionCases: value, standardCases: control.max - value };
  return nodes.map((node) => {
    if (node.id !== nodeId) return node;
    const fieldMeta = { ...node.data.fieldMeta };
    const provenance = { ...node.data.provenance };
    for (const key of Object.keys(patch)) {
      provenance[key] = "assumed";
      const unit = fieldMeta[key]?.unit;
      if (unit) fieldMeta[key] = { unit };
      else delete fieldMeta[key];
    }
    return { ...node, data: { ...node.data, ...patch, fieldMeta, provenance } };
  });
}
