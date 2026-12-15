import { routedTraceToll, type RoutedDisposition } from "../engine/routed.mjs";
import { simulate, type ResultRow, type Status } from "../engine/simulate.mjs";
import { claimStory, claimedPool, dispositionReason } from "./jointWitness";
import { formatCentsExact } from "./format";
import type { StudioMeta } from "./studio";
import { formatWorkSeconds, primaryPool } from "./telemetry";
import { capacityAtStop, lastHop, routedPath, type CapacityWitness, type TraceInput } from "./tracePath";
import type { BoardEdge, BoardNode } from "./types";

/** All identifiers point into the active board, not the engine's synthetic arm IDs. */
export type TraceHighlight = {
  nodeId: string;
  edgeId: string | null;
  poolNodeId: string | null;
  poolNodeIds?: readonly string[];
  dependentNodeIds?: readonly string[];
  attempt?: 1 | 2;
  visitedNodeIds: readonly string[];
  visitedEdgeIds: readonly string[];
  stepKey: string;
  motionMs: number;
};

export type PlaybackInput = {
  derived: TraceInput;
  nodes: BoardNode[];
  edges: BoardEdge[];
  meta?: StudioMeta | null;
};

type Frame = Pick<TraceHighlight, "nodeId" | "edgeId" | "poolNodeId" | "poolNodeIds" | "attempt" | "dependentNodeIds"> & {
  title: string;
  story: string;
  time?: string;
  cost?: string;
  disposition?: RoutedDisposition | Status;
  capacity?: CapacityWitness;
};

export type Playback = {
  mode: "trace" | "tour";
  basis: "Observed route" | "Ordered cases" | "Joint scenario" | "Scenario" | "First-unit estimate" | "Tour";
  ordinal: number;
  caseCount: number;
  frames: Frame[];
};

function poolCard(nodes: BoardNode[], id?: string) {
  return nodes.find((n) => n.data.family === "constraint" && (n.data.resourceId ?? n.id) === id);
}

function money(cents: string | null, currency: string) {
  return cents === null ? "Unknown" : formatCentsExact(BigInt(cents), currency);
}

// Durations remain exact. Never round away the second that flips a result.
export function displayDuration(seconds: number): string {
  if (seconds > 0 && seconds % 3600 === 0) return seconds / 3600 + " h";
  if (seconds > 0 && seconds % 60 === 0) return seconds / 60 + " min";
  return seconds.toLocaleString("en-CA") + " s";
}

export function capacitySummary({ required, remaining }: CapacityWitness) {
  return displayDuration(required) + " needed · " + displayDuration(remaining) + " left";
}

const terminal: Record<RoutedDisposition, string> = {
  completed: "Completed in this model. Real-world approval is separate.",
  held: "Held for evidence. Nothing released.",
  rejected: "Rejected. A required release check failed.",
  deferred: "Deferred. This step needs more capacity than remains.",
  capacity_unknown: "Capacity is uncertain. No further work is confirmed.",
};

/** Traces for two decisions are already ordered, clipped to the stop and
 * debited by the engine. Do not reconstruct a path from the two marginals. */
function planOrder({ derived, nodes, edges }: PlaybackInput, ordinal?: number): Playback | null {
  const { spec, result } = derived.sequential!;
  if (!spec || !result?.trace.length || (ordinal != null && !Number.isInteger(ordinal))) return null;
  const rows = result.trace;
  const index = ordinal == null ? Math.max(0, rows.findIndex((row) => row.disposition !== "completed")) : ordinal - 1;
  const row = rows[index];
  if (!row || row.ordinal !== index + 1) return null;
  const frames: Frame[] = [];
  let charged = 0n;
  let attempt = 0;
  for (const [i, nodeId] of row.nodeIds.entries()) {
    const node = nodes.find((n) => n.id === nodeId);
    const edgeId = i ? row.edgeIds[i - 1] : null;
    if (!node || (i && !edges.some((e) => e.id === edgeId && e.relation === "flows_to" &&
        e.source === row.nodeIds[i - 1] && e.target === nodeId))) return null;
    const disposition = i === row.nodeIds.length - 1 ? row.disposition : undefined;
    let poolNodeId: string | null = null;
    let capacity: CapacityWitness | undefined;
    let story = row.basis === "observed" ? "Enter in the recorded order." : "Enter in the modeled order.";
    if (node.data.family === "decision") {
      const decision = spec.decisions.findIndex((d) => d.id === nodeId);
      if (decision < 0) return null;
      const route = decision === 0 ? row.first : row.second;
      story = "Decision " + (decision + 1) + ": " + (route === "unknown"
        ? "missing classification. Follow the exception rule." : route + " path.");
    } else if (node.data.family === "process") {
      const work = row.attempts[attempt++];
      if (!work || work.nodeId !== nodeId) return null;
      const pool = poolCard(nodes, work.poolId);
      poolNodeId = pool?.id ?? null;
      charged += BigInt(work.chargedSeconds);
      story = (pool?.data.title ?? "Team") + " charged " + displayDuration(work.chargedSeconds) + ".";
      if (disposition === "deferred" && work.status === "deferred" &&
          work.remainingSeconds != null && work.remainingSeconds < work.requiredSeconds) {
        capacity = { required: work.requiredSeconds, remaining: work.remainingSeconds };
      }
    }
    if (disposition) {
      story = capacity ? "Deferred. " + capacitySummary(capacity) + ". No charge here."
        : disposition === "held" && !row.gateId ? "Held. Classification is missing."
        : disposition === "held" ? "Held. Check not confirmed."
        : terminal[disposition];
      if ((disposition === "held" || disposition === "rejected") && row.gateId && row.reviewer) {
        story += " Reviewer: " + row.reviewer + ".";
      }
    }
    frames.push({ nodeId, edgeId, poolNodeId, title: node.data.title, story, disposition, capacity,
      time: formatWorkSeconds(charged * 10_000n) });
  }
  if (attempt !== row.attempts.length) return null;
  return { mode: "trace", ordinal: row.ordinal, caseCount: rows.length, frames,
    basis: row.basis === "observed" ? "Ordered cases" : "Joint scenario" };
}

/** Each retry is an internal visit, never another case or incoming wire.
 * Cumulative work adds resource-seconds and cannot establish elapsed time. */
function atomicOrder({ derived, nodes, edges }: PlaybackInput, ordinal?: number): Playback | null {
  const { spec, result } = derived.atomic!;
  if (!spec || !result?.trace.length || (ordinal != null && !Number.isInteger(ordinal))) return null;
  const rows = result.trace;
  const index = ordinal == null ? Math.max(0, rows.findIndex(r => r.disposition !== "completed")) : ordinal - 1;
  const row = rows[index];
  if (!row || row.ordinal !== index + 1 || !row.visits.length) return null;
  let charged = 0n;
  const frames: Frame[] = [];
  for (const [i, visit] of row.visits.entries()) {
    const { nodeId, edgeId, claims, attempt } = visit;
    const node = nodes.find(n => n.id === nodeId);
    const previous = row.visits[i - 1];
    if (!node) return null;
    if (attempt === 2) {
      if (edgeId !== null || previous?.nodeId !== nodeId || previous.trigger !== "verification_failed") return null;
    } else if (i && !edges.some(e => e.id === edgeId && e.relation === "flows_to" &&
        e.source === previous.nodeId && e.target === nodeId)) return null;

    const disposition = i === row.visits.length - 1 ? row.disposition : undefined;
    const poolNodeIds: string[] = [];
    let story = row.basis === "observed" ? "Enter in the recorded order." : "Enter in the modeled order.";
    if (node.data.family === "process") {
      if (!claims.length) return null;
      for (const claim of claims) {
        const pool = claimedPool(nodes, claim);
        if (!pool || claim.nodeId !== nodeId) return null;
        poolNodeIds.push(pool.id);
        charged += BigInt(claim.chargedSeconds);
      }
      story = claimStory(visit, nodes);
    } else if (node.data.family === "decision") {
      const slot = spec.decisions.findIndex(d => d.id === nodeId);
      if (slot < 0) return null;
      const route = slot === 0 ? row.first : row.second;
      story = "Decision " + (slot + 1) + ": " + (route === "unknown"
        ? "missing classification. Follow the exception rule." : route + " path.");
    }
    if (disposition === "completed") story = dispositionReason(row);
    if (disposition && (disposition === "held" || disposition === "rejected") && !row.retryStop) {
      // A successful second verification is distinct from any later authority check.
      story = (attempt === 2 ? "Retry passed. " : "") + (disposition === "held" ? "Held. " : "Rejected. ") +
        dispositionReason(row);
    }
    frames.push({
      nodeId, edgeId, poolNodeIds, poolNodeId: poolNodeIds.length === 1 ? poolNodeIds[0] : null,
      attempt: claims.length ? attempt : undefined, title: node.data.title, story, disposition,
      time: formatWorkSeconds(charged * 10_000n),
    });
  }
  return { mode: "trace", ordinal: row.ordinal, caseCount: rows.length, frames,
    basis: row.basis === "observed" ? "Ordered cases" : "Joint scenario" };
}

/** Read a single existing ledger row. Never resimulate a routed case alone:
 * doing so would erase the capacity used by the orders ahead of it. */
export function traceOrder(input: PlaybackInput, ordinal?: number): Playback | null {
  const { derived, nodes, edges } = input;
  if (derived.atomic) return atomicOrder(input, ordinal);
  if (derived.sequential) return planOrder(input, ordinal);
  if (!derived.routed) return ordinal == null || ordinal === 1 ? serialOrder(input) : null;
  const spec = derived.routed.spec;
  const result = derived.routedRun?.result;
  if (!spec || !result?.trace.length) return null;
  const rows = result.trace;
  const index = ordinal == null ? Math.max(0, rows.findIndex((row) => row.disposition !== "completed")) : ordinal - 1;
  const row = rows[index];
  if (!row) return null;
  const path = routedPath(spec, row.route, nodes, edges);
  if (!path) return null;
  const last = lastHop(spec, path, row);
  if (last === null) return null;

  const charged: Record<string, number> = Object.create(null);
  const frames: Frame[] = [];
  for (const [i, hop] of path.hops.entries()) {
    const disposition = i === last ? row.disposition : undefined;
    const stopped = disposition === "deferred" || disposition === "capacity_unknown";
    if (hop.poolId && hop.seconds != null && !stopped) {
      const used = (charged[hop.poolId] ?? 0) + hop.seconds;
      if (!(used <= row.charged[hop.poolId])) return null;
      charged[hop.poolId] = used;
    }
    const toll = routedTraceToll(spec, { charged, disposition: disposition ?? null });
    if (!toll) return null;
    const pool = poolCard(nodes, hop.poolId);
    let story = "Order enters the queue.";
    if (i === path.split) {
      story = row.classification === "missing" ? "No classification. Follow the exception rule."
        : row.route === "standard" ? "Standard case. Take the regular path." : "Exception. Follow the exception path.";
    } else if (hop.seconds != null) {
      story = (pool?.data.title ?? "Team") + " spends " + hop.seconds + " s on this step.";
    }
    if (disposition) story = row.route === "hold" && i === path.split
      ? "Missing classification. Held at the split." : terminal[disposition];
    const capacity = disposition === "deferred" && pool && hop.poolId && hop.seconds != null
      ? capacityAtStop(result, index, hop.poolId, hop.seconds) : undefined;
    if (capacity) story = "Deferred. " + capacitySummary(capacity) + ".";
    frames.push({
      nodeId: hop.node.id, edgeId: hop.edgeId, poolNodeId: pool?.id ?? null, capacity,
      title: hop.node.data.title, story, disposition,
      time: formatWorkSeconds(BigInt(toll.seconds) * 10_000n), cost: money(toll.marginalCents, spec.currency),
    });
    if (i === last) break;
  }
  if (Object.entries(row.charged).some(([id, amount]) => charged[id] !== amount)) return null;
  return { mode: "trace", ordinal: index + 1, caseCount: rows.length,
    basis: row.basis === "observed" ? "Observed route" : "Scenario", frames };
}

function activeTime(row: ResultRow) {
  let ticks = 0n;
  for (const pool of row.pools) {
    if (pool.usedTicks === null) return "Unknown";
    ticks += BigInt(pool.usedTicks);
  }
  return formatWorkSeconds(ticks);
}

/** Serial-week has no order ledger. On explicit request only, quote each prefix
 * of the first unit with the reference engine (including setup and expected
 * rework, excluding weekly overhead). This is required work, not observed time. */
function serialOrder({ derived, nodes, edges }: PlaybackInput): Playback | null {
  const { scenario, result } = derived.projection;
  const source = nodes.find((n) => n.data.family === "demand");
  const outcome = nodes.find((n) => n.data.family === "economics");
  if (!scenario || !result?.requested.units || !source || !outcome) return null;
  const frames: Frame[] = [{
    nodeId: source.id, edgeId: null, poolNodeId: null, title: source.data.title,
    story: "Estimate one order, including setup. No wait time is assumed.",
  }];
  const playback: Playback = { mode: "trace", basis: "First-unit estimate", ordinal: 1, caseCount: 1, frames };
  const single = { ...scenario, requestedUnits: 1, fixedWeeklyCents: 0 };
  const wire = (target: string) => edges.find((e) =>
    e.relation === "flows_to" && e.source === frames[frames.length - 1].nodeId && e.target === target);
  let last: ResultRow | undefined;
  for (const [i, step] of single.steps.entries()) {
    const node = nodes.find((n) => n.id === step.id);
    const edge = wire(step.id);
    if (!node || !edge) return null;
    last = simulate({ ...single, steps: single.steps.slice(0, i + 1), variableCentsPerUnit: undefined }).requested;
    const state = last.pools.find((p) => p.id === step.resourceId)?.state;
    if (!state) return null;
    const story = state === "blocked" ? "Even the first order needs more capacity here."
      : state === "unknown" ? "Work or capacity is unknown. The next step is not confirmed."
      : step.reworkBps ? "Includes a " + step.reworkBps / 100 + "% modeled rework allowance."
      : "This step fits the available capacity.";
    frames.push({
      nodeId: node.id, edgeId: edge.id, poolNodeId: poolCard(nodes, step.resourceId)?.id ?? null,
      title: node.data.title, story, time: activeTime(last), cost: money(last.costCents, single.currency),
      disposition: state === "pass" ? undefined : state,
    });
    if (state !== "pass") return playback;
  }
  const edge = wire(outcome.id);
  if (!edge || !last) return null;
  const released = last.status === "pass";
  const end = released && single.variableCentsPerUnit !== undefined ? simulate(single).requested : last;
  frames.push({
    nodeId: outcome.id, edgeId: edge.id, poolNodeId: null, title: outcome.data.title,
    story: released ? "One order fits this model. Real-world approval is separate."
      : last.failedGates.length ? "Release is blocked by a failed check." : "Release still needs evidence.",
    time: activeTime(end), cost: money(end.costCents, single.currency), disposition: end.status,
  });
  return playback;
}

/** This is a dependency overlay, never arrival or playback evidence. Follow
 * executable paths and current, unambiguous resource wires; not card titles. */
function tourDependencies({derived,nodes,edges}:PlaybackInput,pool:BoardNode) {
  const key=pool.data.resourceId??pool.id;
  const ids=new Set<string>();
  const steps=new Map(nodes.filter(n=>n.data.family==="process").map(n=>[n.id,n]));
  const links=new Map<string,BoardEdge|null>();
  for(const link of edges) if(link.relation==="uses_resource")
    links.set(link.target,links.has(link.target)?null:link);
  const linked=(id:string)=>{
    const step=steps.get(id);
    const link=links.get(id);
    return !!step && (step.data.resourceId==null || step.data.resourceId===key) &&
      link?.source===pool.id &&
      (link.sourceHandle??"resource_out")==="resource_out" &&
      (link.targetHandle??"resource_in")==="resource_in";
  };
  const spec=derived.routed?.spec;
  let both=false;
  if(spec){
    const arms=(["standard","exception"] as const).map(route=>{
      const path=routedPath(spec,route,nodes,edges);
      const arm=new Set<string>();
      if(path) for(const [i,hop] of path.hops.entries()){
        if(hop.poolId!==key || !linked(hop.node.id)) continue;
        ids.add(hop.node.id);
        if(i>path.split) arm.add(hop.node.id);
      }
      return arm;
    });
    // A reunited tail alone is not two distinct processes.
    both=arms.every((arm,i)=>[...arm].some(id=>!arms[1-i].has(id)));
  } else if(!derived.routed){
    for(const step of derived.projection.scenario?.steps??[])
      if(step.resourceId===key && linked(step.id)) ids.add(step.id);
  }
  return {dependentNodeIds:[...ids],both};
}

/** A guided inspection, not three guaranteed problems. A split is not a retry,
 * and an unknown price does not prove a margin loss. */
export function tourStops(input: PlaybackInput): Playback | null {
  const { derived, nodes, meta } = input;
  if (derived.atomic || derived.sequential) return null;
  const peak = primaryPool(derived);
  const resource = poolCard(nodes, peak?.id);
  const demand = nodes.find((n) => n.data.family === "demand");
  const outcome = nodes.find((n) => n.data.family === "economics");
  if (!peak || !resource || !demand || !outcome) return null;
  const route = derived.routedRun?.result;
  const serial = derived.routed ? null : derived.projection.result;
  const price = derived.routed ? derived.routed.spec?.unitPriceCents : derived.projection.scenario?.unitPriceCents;
  const currency = route?.currency ?? serial?.currency;
  if (!currency) return null;
  const margin = route?.ledger.contributionCents ?? serial?.feasible?.profitCents ?? null;
  const repeat = derived.projection.scenario?.steps.reduce((largest, step) =>
    (step.reworkBps ?? 0) > (largest.reworkBps ?? 0) ? step : largest);
  const split = nodes.find((n) => n.data.family === "decision");
  const repeated = nodes.find((n) => n.id === repeat?.id);
  const assumption = meta?.shadow_work[0];
  const shadow = nodes.find((n) => n.id === assumption?.node_id);
  const second = split ?? (repeat?.reworkBps ? repeated : shadow) ?? repeated ?? resource;
  const rework = route ? route.requested.cases.exception + " exceptions. This is not measured rework."
    : repeat?.reworkBps ? second.data.title + " has a " + repeat.reworkBps / 100 + "% modeled rework rate."
    : assumption && shadow ? "Unmeasured. Check the assumption: " + assumption.label
    : "No positive rework rate is recorded. Check for repeat work.";
  const stop = (node: BoardNode, title: string, story: string): Frame => ({
    nodeId: node.id, edgeId: null, poolNodeId: null, title, story,
  });
  const {dependentNodeIds,both}=tourDependencies(input,resource);
  const poolName=both?"Both routes draw on the same pool: "+resource.data.title:resource.data.title;
  return {
    mode: "tour", basis: "Tour", ordinal: 1, caseCount: 0,
    frames: [
      {...stop(resource, peak.state === "Blocked" ? "Top jam" : peak.state === "Unknown" ? "Check capacity" : "Capacity",
        peak.state === "Unknown" ? poolName + " · Add work time and available capacity before identifying a bottleneck."
          : poolName + " · " + peak.load + " · " + peak.state), dependentNodeIds},
      stop(second, route ? "Exception route" : repeat?.reworkBps ? "Modeled rework" : "Check for repeats", rework),
      stop(price == null ? demand : outcome, price == null ? "Check price" : margin === null ? "Check costs"
        : BigInt(margin) < 0n ? "Negative contribution" : "Modeled contribution", price == null
        ? "Add a price before assessing margin."
        : margin === null ? "Contribution is unknown. Check capacity and cost inputs."
        : "Modeled contribution: " + money(margin, currency) + (BigInt(margin) < 0n ? ". Costs exceed revenue." : ".")),
    ],
  };
}
