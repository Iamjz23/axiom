import type { RoutedCaseTrace, RoutedResult, RoutedSpec } from "../engine/routed.mjs";
import type { AtomicView, SequentialView } from "./sequentialView";
import type { Projection } from "./project";
import type { BoardEdge, BoardNode } from "./types";

export type TraceInput = {
  /** Bound to the projection by useDerived/projectProbe. Not a signed receipt. */
  digest?: string;
  sequential?: SequentialView;
  atomic?: AtomicView;
  routed: { spec: RoutedSpec | null } | null;
  routedRun: { result: RoutedResult } | null;
  projection: Projection;
  poolTitles?: ReadonlyMap<string, string>;
};

export type CapacityWitness = { required: number; remaining: number };

/** A deferred step is not charged. Read prior charges on this pool, including
 * this invoice's earlier hops, never the balance after later orders ran.
 * With unresolved earlier work, the recorded balance may only be an upper
 * bound. Suppress the explanation instead of asserting an exact remainder. */
export function capacityAtStop(result: RoutedResult, index: number, id: string, required: number): CapacityWitness | undefined {
  const pool = result.ledger.pools.find((item) => item.id === id);
  const rows = result.trace;
  if (rows[index]?.disposition !== "deferred" || !rows[index].deferredAt || !pool ||
    pool.availableSeconds == null || rows.length !== result.ledger.arrived ||
    !Number.isSafeInteger(required) || required <= 0 || !Number.isSafeInteger(pool.availableSeconds)) return;
  let charged = 0;
  let remaining = 0;
  for (let i = 0; i < rows.length; i++) {
    const row = rows[i];
    if (i < index && row.disposition === "capacity_unknown") return;
    const used = Object.hasOwn(row.charged, id) ? row.charged[id] : 0;
    if (!Number.isSafeInteger(used) || used < 0) return;
    charged += used;
    if (charged > pool.availableSeconds) return;
    if (i === index) remaining = pool.availableSeconds - charged;
  }
  if (charged !== pool.usedSeconds || remaining >= required) return;
  return { required, remaining };
}

type Route = RoutedCaseTrace["route"];
type Hop = { node: BoardNode; edgeId: string | null; poolId?: string; seconds?: number };
type Path = {
  hops: Hop[];
  split: number;
  armIndex: Map<string, number>;
};

/** Follow the compiler's selected wire handles. Never guess a real node ID by
 * stripping a suffix: both arms can reunite on a shared downstream process. */
export function routedPath(spec: RoutedSpec, route: Route, nodes: BoardNode[], edges: BoardEdge[]): Path | null {
  const byId = new Map(nodes.map((node) => [node.id, node]));
  const first = nodes.find((node) => node.data.family === "demand");
  if (!first) return null;
  const hops: Hop[] = [{ node: first, edgeId: null }];
  const advance = (handle: string, family: string, step?: { poolId: string; seconds: number }) => {
    const current = hops[hops.length - 1].node;
    const wires = edges.filter((e) => e.source === current.id && e.relation === "flows_to" && e.sourceHandle === handle);
    const target = wires.length === 1 ? byId.get(wires[0].target) : undefined;
    if (!target || target.data.family !== family) return null;
    hops.push({ node: target, edgeId: wires[0].id, poolId: step?.poolId, seconds: step?.seconds });
    return target;
  };
  if (spec.intake && !advance("volume_out", "process", spec.intake)) return null;
  if (!advance("volume_out", "decision")) return null;
  const split = hops.length - 1;
  const armIndex = new Map<string, number>();
  if (route !== "hold") {
    let handle = route + "_out";
    for (const step of spec.arms[route]) {
      const node = advance(handle, "process", step);
      if (!node || (step.id !== node.id && step.id !== node.id + "__" + route)) return null;
      armIndex.set(step.id, hops.length - 1);
      handle = "volume_out";
    }
    if (!advance(handle, "economics")) return null;
  }
  return { hops, split, armIndex };
}

/** The stop was decided by the engine. Include arrival at a deferred step,
 * but never imply that step was charged or the next one was reached. */
export function lastHop(spec: RoutedSpec, path: Path, row: RoutedCaseTrace): number | null {
  const stopped = row.deferredAt ?? row.capacityUnknownAt;
  if (stopped !== null) {
    // The engine calls its first step "intake"; an arm may independently own that ID.
    if (stopped === "intake" && spec.intake && !row.charged[spec.intake.poolId]) return 1;
    return path.armIndex.get(stopped) ?? null;
  }
  if (row.route === "hold") return path.split;
  if (row.route === "exception" && spec.hold && (row.heldAt ?? row.rejectedAt) === spec.hold.gateId) {
    return spec.hold.placement === "after_exception" ? path.hops.length - 2 : path.split;
  }
  return path.hops.length - 1;
}

/** Count arrivals per wire, not declared mix. Aggregate by stop index, then
 * walk each arm backwards once instead of expanding every case into a path.
 * Serial-week only establishes completed passes, not per-step queues. */
export function routeVolumes(input: TraceInput, nodes: BoardNode[], edges: BoardEdge[]): ReadonlyMap<string, number> {
  if (input.atomic) return input.atomic.volumes;
  if (input.sequential) return input.sequential.volumes;
  const volumes = new Map<string, number>();
  if (!input.routed) {
    const served = input.projection.result?.feasible?.units;
    if (served != null) for (const edge of edges) if (edge.relation === "flows_to") volumes.set(edge.id, served);
    return volumes;
  }
  const spec = input.routed.spec;
  if (!spec || !input.routedRun) return volumes;
  const unknown = new Set<string>();
  const routes = new Map<Route, { path: Path; stops: number[]; knownUntil: number }>();
  for (const route of ["standard", "exception", "hold"] as const) {
    const path = routedPath(spec, route, nodes, edges);
    if (!path) return volumes;
    routes.set(route, { path, stops: Array(path.hops.length).fill(0), knownUntil: path.hops.length - 1 });
  }
  for (const row of input.routedRun.result.trace) {
    const lane = routes.get(row.route)!;
    const stop = lastHop(spec, lane.path, row);
    if (stop === null) return volumes;
    lane.stops[stop] += 1;
    if (row.disposition === "capacity_unknown") lane.knownUntil = Math.min(lane.knownUntil, stop);
  }
  for (const { path, stops, knownUntil } of routes.values()) {
    let arrivals = 0;
    for (let i = stops.length - 1; i > 0; i--) {
      arrivals += stops[i];
      const edge = path.hops[i].edgeId!;
      if (i > knownUntil) unknown.add(edge);
      volumes.set(edge, (volumes.get(edge) ?? 0) + arrivals);
    }
  }
  for (const edge of unknown) volumes.delete(edge);
  return volumes;
}
