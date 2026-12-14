import { createContext, useMemo, useRef } from "react";
import { getInlineControl, type InlineControl } from "../domain/inlineControl";
import { poolLoads, routeVolumes, type PoolTelemetry } from "../domain/telemetry";
import type { StudioMeta } from "../domain/studio";
import type { TraceHighlight } from "../domain/traceTour";
import type { BoardEdge, BoardNode } from "../domain/types";
import type { OutwardEnvelope } from "../domain/outwardEnvelope";
import type { useDerived } from "../state/derived";
import type { useDiagnosis } from "../panels/DiagnosticLedger";
import type { useProbe } from "../panels/Probe";
import type { ProposalLane } from "../panels/Synthesis";

/** Ephemeral view actions never enter the board graph, branch or undo history. */
export type CanvasTools = {
  diagnosis: ReturnType<typeof useDiagnosis>;
  inspected: string | null;
  inspectPlan?: (id:string) => void;
  reviewing: boolean;
  lane: ProposalLane | null;
  synthesizing: boolean;
  synthesize: (id: string) => void;
  canSynthesize: boolean;
  target: string | null;
  path: ReturnType<typeof useProbe>["highlight"];
  discover: (nodeId: string, opener: string) => void;
  probe: (nodeId: string) => void;
  canProbe: (nodeId: string) => boolean;
};

export type LiveNode = {
  control: InlineControl | null;
  pool: PoolTelemetry | null;
  metric: string | null;
  resourceBreakdown?: boolean;
  modified: boolean;
  private: boolean;
  why?: string;
  tax?: string;
};
export type LiveEdge = {
  count?: number;
  countLabel?: string;
  load?: PoolTelemetry;
  private: boolean;
  width?: number;
};
export type LiveBoard = {
  tools: CanvasTools;
  nodes: ReadonlyMap<string, LiveNode>;
  edges: ReadonlyMap<string, LiveEdge>;
  masked: boolean;
  disabled: boolean;
  sandbox: boolean;
  routed: boolean;
  trace: TraceHighlight | null;
};
export const LiveContext = createContext<LiveBoard | null>(null);

type Input = {
  tools: CanvasTools;
  enabled: boolean;
  derived: ReturnType<typeof useDerived>;
  nodes: BoardNode[];
  edges: BoardEdge[];
  meta: StudioMeta | null;
  envelope: OutwardEnvelope | null;
  masked: boolean;
  disabled: boolean;
  modified?: readonly string[];
  trace: TraceHighlight | null;
};

/**
 * One visual read of the same engine generation as the HUD. These maps are
 * never merged into card.data, persisted as observations, or passed to exports.
 */
export function useLiveBoard(input: Input): LiveBoard | null {
  const { enabled, derived, edges, meta, masked, disabled, modified, trace, envelope, tools } = input;
  const { digest, projection, routed, routedRun, poolTitles, atomic } = derived;
  const sequential = atomic ?? derived.sequential;
  const latest = useRef(input);
  latest.current = input;
  const signals = useMemo(() => {
    if (!enabled) return null;
    const { nodes, derived } = latest.current;
    const byId = new Map(nodes.map((node) => [node.id, node]));
    const pools = masked ? new Map<string, PoolTelemetry>() : poolLoads(derived);
    const counts = masked ? new Map<string, number>() : routeVolumes(derived, nodes, edges);
    const peak = Math.max(1, ...counts.values());
    const changed = new Set(modified);
    const privateSources = new Set(envelope?.sources.filter((s) => s.scope === "private").map((s) => s.id));
    const restricted = new Set(envelope?.logs.filter((l) => l.scope === "private").map((l) => l.node_id));
    const withdrawn = new Set(envelope?.blocked);
    const resource = new Map<string, string>();
    for (const edge of edges) {
      if (edge.relation !== "uses_resource") continue;
      const pool = byId.get(edge.source);
      if (pool?.data.family === "constraint") {
        resource.set(edge.target, pool.data.resourceId ?? pool.id);
      }
    }
    const liveNodes = new Map<string, LiveNode>();
    for (const { id, data } of nodes) {
      const control = sequential ? null : getInlineControl(nodes, edges, id);
      const poolId = data.family === "constraint" ? data.resourceId ?? id
        : data.family === "process" ? routed ? data.resourceId || resource.get(id) : resource.get(id) ?? data.resourceId : null;
      const joint = atomic && data.family === "process" && !!data.extraResources?.length;
      // A single-pool gauge would falsely describe the entire joint step.
      const pool = !joint && poolId ? pools.get(poolId) ?? null : null;
      const context = meta?.node_context[id];
      // The plan has no verified outbound envelope. Mark linked material as
      // restricted by default, including a source attached to an ordered row.
      const linked = sequential && (data.sourceId || data.gates?.some((g) => g.sourceId) ||
        data.observedCases?.some((row) => row.source) ||
        Object.values(meta?.confidence[id] ?? {}).some((v) => v.kind === "quoted"));
      const isPrivate = !!linked || restricted.has(id) || withdrawn.has(id) ||
        !!(data.sourceId && privateSources.has(data.sourceId)) ||
        data.gates?.some((g) => !!g.sourceId && privateSources.has(g.sourceId)) ||
        Object.values(meta?.confidence[id] ?? {}).some((v) => v.kind === "quoted" && privateSources.has(v.source_id));
      if (isPrivate) restricted.add(id);
      let metric: string | null = null;
      if (!masked && sequential) {
        const ledger = sequential.result?.ledger;
        const bound = ledger?.completedKnown ? "" : "≥";
        const number = (n: number) => n.toLocaleString("en-CA");
        if (!ledger) metric = "Plan incomplete";
        else if (data.family === "demand") metric = number(ledger.arrived) + " arrivals";
        else if (data.family === "decision") {
          const reached = sequential.arrivals.get(id) ?? 0;
          const uncertain = sequential.uncertainArrivals.has(id);
          metric = uncertain && !reached ? "Arrivals unknown" : (uncertain ? "≥" : "") + number(reached) + " reached";
        } else if (joint && poolId && data.activeSeconds != null) {
          const lines = [{ resourceId: poolId, activeSeconds: data.activeSeconds }, ...data.extraResources!];
          metric = "Together per attempt" + lines.map(({ resourceId, activeSeconds }) =>
            "\n" + (poolTitles.get(resourceId) || "Resource") + " · " + number(activeSeconds) + " s").join("");
        } else if (atomic && data.family === "constraint") {
          const p = ledger.pools.find(p => p.id === poolId);
          metric = p ? number(p.demandSeconds) + " s planned\n" +
            number(p.usedSeconds) + (ledger.completedKnown ? " s charged" : " s confirmed") + "\n" +
            (p.availableSeconds == null ? "Capacity unknown" : number(p.availableSeconds) + " s available") : "No data";
        } else if (data.family === "process") metric = data.activeSeconds == null
          ? "Time unknown" : number(data.activeSeconds) + (atomic ? " s per attempt" : " s per case");
        else if (data.family === "constraint") metric = data.availableSeconds == null
          ? "Capacity unknown" : number(data.availableSeconds) + " s available";
        else if (data.family === "economics") metric = bound + number(ledger.completed) + " completed";
      } else if (!masked && data.family === "economics") {
        const ledger = routedRun?.result.ledger;
        const feasible = projection.result?.feasible;
        metric = routed
          ? ledger ? (ledger.completedKnown ? "" : "At least ") + ledger.completed + " completed in model" : "Completion unknown"
          : feasible ? feasible.units + " completed in model" : "Throughput unknown";
      }
      liveNodes.set(id, { control, pool, metric,
        resourceBreakdown: !masked && !!atomic && (joint || data.family === "constraint"),
        modified: changed.has(id), private: isPrivate,
        why: context?.why_insiders_keep_it, tax: context?.hidden_tax });
    }
    const liveEdges = new Map<string, LiveEdge>();
    for (const edge of edges) {
      // A resource or proof link is never counted as a case. Weight encodes
      // only measured arrivals (routed) or completed passes (serial).
      const count = edge.relation === "flows_to" ? counts.get(edge.id) : undefined;
      const source = liveNodes.get(edge.source);
      const target = liveNodes.get(edge.target);
      const load = edge.relation === "uses_resource" ? source?.pool
        : edge.relation === "flows_to" ? target?.pool : null;
      liveEdges.set(edge.id, {
        private: restricted.has(edge.source) || restricted.has(edge.target),
        count,
        countLabel: count === undefined ? undefined :
          count + (routed ? count === 1 ? " arrival" : " arrivals" : " served"),
        width: count === undefined ? undefined : 1.35 + 2.6 * Math.sqrt(count / peak),
        load: load ?? undefined,
      });
    }
    return { nodes: liveNodes, edges: liveEdges };
  }, [enabled, digest, projection, routed, routedRun, poolTitles, sequential, atomic, edges, meta, masked, modified, envelope]);
  return useMemo(() => signals ? {
    ...signals, masked, disabled, routed: !!routed, sandbox: modified !== undefined || tools.reviewing,
    tools, trace: masked || (tools.reviewing && !sequential) ? null : trace,
  } : null, [signals, masked, disabled, routed, modified, trace, tools, sequential]);
}
