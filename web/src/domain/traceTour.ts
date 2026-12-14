import { routedTraceToll, type RoutedDisposition, type RoutedResult } from "../engine/routed.mjs";
import { simulate, type ResultRow, type Status } from "../engine/simulate.mjs";
import { formatCentsExact } from "./format";
import type { StudioMeta } from "./studio";
import { formatWorkSeconds, primaryPool } from "./telemetry";
import { lastHop, routedPath, type TraceInput } from "./tracePath";
import type { BoardEdge, BoardNode } from "./types";

/** All identifiers point into the active board, not the engine's synthetic arm IDs. */
export type TraceHighlight = {
  nodeId: string;
  edgeId: string | null;
  poolNodeId: string | null;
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

type Frame = Pick<TraceHighlight, "nodeId" | "edgeId" | "poolNodeId"> & {
  title: string;
  story: string;
  time?: string;
  cost?: string;
  disposition?: RoutedDisposition | Status;
  capacity?: CapacityWitness;
};

export type Playback = {
  mode: "trace" | "tour";
  basis: "Observed route" | "Scenario" | "First-unit estimate" | "Tour";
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

type CapacityWitness = { required: number; remaining: number };

/** A deferred step is not charged. Read prior charges on this pool, including
 * this invoice's earlier hops, never the balance after later orders ran.
 * With unresolved earlier work, the recorded balance may only be an upper
 * bound. Suppress the explanation instead of asserting an exact remainder. */
function capacityAtStop(result: RoutedResult, index: number, id: string, required: number): CapacityWitness | undefined {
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

export function capacitySummary({ required, remaining }: CapacityWitness) {
  return displayDuration(required) + " needed · " + displayDuration(remaining) + " left";
}

const terminal: Record<RoutedDisposition, string> = {
  completed: "Released. All required checks passed.",
  held: "Held for evidence. Nothing released.",
  rejected: "Rejected. A required release check failed.",
  deferred: "Deferred. This step needs more capacity than remains.",
  capacity_unknown: "Capacity is uncertain. No further work is confirmed.",
};

/** Read a single existing ledger row. Never resimulate a routed case alone:
 * doing so would erase the capacity used by the orders ahead of it. */
export function traceOrder(input: PlaybackInput, ordinal?: number): Playback | null {
  const { derived, nodes, edges } = input;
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
    story: released ? "One order fits and passes the release checks."
      : last.failedGates.length ? "Release is blocked by a failed check." : "Release still needs evidence.",
    time: activeTime(end), cost: money(end.costCents, single.currency), disposition: end.status,
  });
  return playback;
}

/** A guided inspection, not three guaranteed problems. A split is not a retry,
 * and an unknown price does not prove a margin loss. */
export function tourStops({ derived, nodes, meta }: PlaybackInput): Playback | null {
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
  return {
    mode: "tour", basis: "Tour", ordinal: 1, caseCount: 0,
    frames: [
      stop(resource, "Top jam", resource.data.title + " · " + peak.load + " · " + peak.state),
      stop(second, "Rework loop", rework),
      stop(price == null ? demand : outcome, "Margin leak", price == null
        ? "Add a price before assessing margin."
        : margin === null ? "Contribution is unknown. Check capacity and cost inputs."
        : "Modeled contribution: " + money(margin, currency) + (BigInt(margin) < 0n ? ". Costs exceed revenue." : ".")),
    ],
  };
}
