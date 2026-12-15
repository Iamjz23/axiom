import { simulateRouted, ROUTED_ENGINE_VERSION } from "../engine/routed.mjs";
import { ENGINE_VERSION } from "../engine/simulate.mjs";
import type { useDerived } from "../state/derived";
import { flipSplitCases } from "./counterfactual";
import { projectGraph } from "./project";
import { hasDecisionCard, projectRouted, routedSpecCounts } from "./routedProjection";
import { summariseRouted } from "./routedSummary";
import { semanticDigest } from "./semantic";
import { contentHash, stressPatchById, STRESS_LIBRARY_VERSION } from "./stress";
import { primaryPool } from "./telemetry";
import { lastHop, routedPath } from "./tracePath";
import type { BoardEdge, BoardNode, CardData } from "./types";

export const FAULT_LABELS = {
  load_40: "Load +40%",
  coupled_mix: "2 extra exceptions",
  shift_exception: "1 more exception",
  half_capacity: "Half capacity",
  reviewer_absent: "Team absent",
  missing_capacity: "Missing capacity",
  delayed_approval: "Approval delayed",
  malformed_capacity: "Invalid capacity",
} as const;
export type FaultKind = keyof typeof FAULT_LABELS;
export type ProbeFault = { kind: FaultKind; node_id: string };
export type ProbeRecipe = {
  base_rev: number;
  version: 1;
  engine_version: string;
  library_version: string;
  faults: ProbeFault[];
  result_digest: string;
};
export type ProbePin = ProbeRecipe & { id: string; branch_id: string };
export type ProbeBoard = { nodes: BoardNode[]; edges: BoardEdge[]; derived: ReturnType<typeof useDerived> };
export type ProbeHighlight = {
  rootIds: string[]; nodeIds: string[]; edgeIds: string[]; jamId: string | null; lossId: string | null;
};

type Change = { edits: Map<string, Partial<CardData>>; detail: string };
type Readout = {
  requested: number; served: number | null; bounds: [number, number] | null;
  held: number | null; rejected: number | null; deferred: number | null; contribution: string | null;
};
export type ProbeResult = {
  faults: ProbeFault[];
  details: string[];
  before: Readout;
  after: Readout | null;
  digest: string;
  engine: string;
  status: "known" | "unknown" | "refused";
  preview: ProbeBoard | null;
  highlight: ProbeHighlight | null;
};

function cohort(kind: FaultKind) {
  return kind === "load_40" || kind === "coupled_mix" || kind === "shift_exception";
}

/** Stacks are ordered, never sorted or implicitly combined. A second write to
 * the same capacity, gate or cohort would hide the first stimulus. */
export function compatibleFaults(faults: readonly ProbeFault[]) {
  if (!faults.length || faults.length > 3) return false;
  const seen = new Set<string>();
  for (const { kind, node_id } of faults) {
    if (!Object.hasOwn(FAULT_LABELS, kind) || !node_id) return false;
    if (kind === "malformed_capacity" && faults.length !== 1) return false;
    const key = cohort(kind) ? "cohort" : kind === "delayed_approval" ? "gate" : "pool:" + node_id;
    if (seen.has(key)) return false;
    seen.add(key);
  }
  return true;
}

/** Compile a temporary board only on explicit Probe interaction. Do not run
 * the separate baseline sweep, populate a store, write a gate or save edits. */
export function projectProbe(nodes: BoardNode[], edges: BoardEdge[], requested: number): ProbeBoard {
  const routed = hasDecisionCard(nodes) ? projectRouted(nodes, edges) : null;
  const result = routed?.spec ? simulateRouted(routed.spec) : null;
  const routedSummary = routed?.spec && result ? summariseRouted(result, routed.spec) : null;
  const routedRun = result && routedSummary ? { result, summary: routedSummary, comparison: null } : null;
  const poolTitles = new Map(nodes.filter((n) => n.data.family === "constraint")
    .map((n) => [n.data.resourceId ?? n.id, n.data.title] as const));
  return { nodes, edges, derived: {
    digest: semanticDigest(nodes, edges, { titles: true }), routed, routedSummary, routedRun, poolTitles,
    projection: projectGraph(nodes, edges, requested),
  } };
}

function readout({ derived }: ProbeBoard): Readout | null {
  if (derived.routed) {
    const ledger = derived.routedRun?.result.ledger;
    return ledger ? {
      requested: ledger.arrived, served: ledger.completedKnown ? ledger.completed : null,
      bounds: ledger.completedKnown ? null : [ledger.completedBounds.min, ledger.completedBounds.max],
      held: ledger.held, rejected: ledger.rejected, deferred: ledger.deferred, contribution: ledger.contributionCents,
    } : null;
  }
  const result = derived.projection.result;
  if (!result) return null;
  const { requested, feasible } = result;
  return {
    requested: requested.units, served: feasible?.units ?? null, bounds: null, held: null, rejected: null,
    deferred: feasible && !requested.failedGates.length && !requested.unknownGates.length ? requested.units - feasible.units : null,
    contribution: feasible?.profitCents ?? null,
  };
}

const number = (n: number) => n.toLocaleString("en-CA");
const poolId = (node: BoardNode) => node.data.resourceId ?? node.id;

/** Integer allocation by largest remainder. Ties follow the class order,
 * and no observed row is ever inserted, discarded or reclassified. */
function surge(classes: number[], total: number, target: number) {
  const counts = classes.map((n) => Math.floor(n * target / total));
  const order = classes.map((n, index) => ({ index, remainder: n * target % total }))
    .sort((a, b) => b.remainder - a.remainder || a.index - b.index);
  const extra = target - counts.reduce((sum, n) => sum + n, 0);
  for (let i = 0; i < extra; i++) counts[order[i].index] += 1;
  return counts;
}

function change(board: ProbeBoard, fault: ProbeFault, baseline: Readout): Change | null {
  const { nodes, derived } = board;
  const target = nodes.find((node) => node.id === fault.node_id);
  if (!target) return null;
  const { kind } = fault;
  const spec = derived.routed?.spec;
  const edits = new Map<string, Partial<CardData>>();
  const data = target.data;
  if (cohort(kind)) {
    const demand = nodes.find((n) => n.data.family === "demand");
    const split = nodes.find((n) => n.data.family === "decision");
    if (!demand || Array.isArray(spec?.cases)) return null;
    const initial = baseline.requested;
    const counts = spec && routedSpecCounts(spec.cases);
    if (kind === "load_40") {
      if (target !== demand || !initial) return null;
      const requestedUnits = Math.ceil(initial * 7 / 5);
      if (requestedUnits > 10000) return null;
      edits.set(demand.id, { requestedUnits });
      if (split && counts) {
        const [standardCases, exceptionCases, missingCases] = surge(
          [counts.standard, counts.exception, counts.missing], initial, requestedUnits,
        );
        edits.set(split.id, { standardCases, exceptionCases, missingCases });
      }
      return { edits, detail: number(initial) + " → " + number(requestedUnits) + " arrivals" };
    }
    if (!split || target !== split || !counts || !spec) return null;
    if (kind === "shift_exception") {
      if (!counts.standard) return null;
      edits.set(split.id, flipSplitCases(initial, counts.missing, counts.exception + 1));
      return { edits, detail: number(counts.exception) + " → " + number(counts.exception + 1) + " exceptions" };
    }
    const patch = stressPatchById("coupled_mix");
    if (!patch?.applies({ spec, baselineId: derived.digest }).ok || initial > 9998) return null;
    const next = patch.apply(spec);
    edits.set(split.id, { exceptionCases: routedSpecCounts(next.cases).exception });
    edits.set(demand.id, { requestedUnits: next.requestedUnits });
    return { edits, detail: number(initial) + " → " + number(next.requestedUnits) + " arrivals" };
  }

  if (kind === "delayed_approval") {
    const gates = spec?.gates ?? derived.projection.scenario?.gates;
    const candidates = data.family === "decision" ? [data.holdGate]
      : ["process", "demand", "economics"].includes(data.family)
        ? (data.gates ?? []).map((g) => g.id).sort() : [];
    const id = candidates.find((key) => gates?.some((g) => g.id === key && g.state === "pass"));
    if (!id) return null;
    // A gate can appear on multiple cards. Delay the same approval consistently,
    // preserving placement and never treating a source as evidence for the fault.
    for (const node of nodes) {
      if (node.data.gates?.some((g) => g.id === id)) {
        edits.set(node.id, { gates: node.data.gates.map((g) => g.id === id ? { id, state: "unknown" } : g) });
      }
    }
    return edits.size ? { edits, detail: data.title + " · pass → unknown" } : null;
  }

  if (data.family !== "constraint") return null;
  const seconds = data.availableSeconds;
  if (kind !== "malformed_capacity" && (seconds == null || (seconds === 0 && kind !== "missing_capacity"))) return null;
  let availableSeconds: number | null;
  if (kind === "half_capacity") {
    if (seconds == null) return null;
    availableSeconds = Math.floor(seconds / 2);
  } else {
    // The v4 library targets the first non-intake pool. Reuse its scenario
    // where it names THIS pool; a different selected pool must never drift.
    const patch = stressPatchById(kind);
    const frozen = spec && { spec, baselineId: derived.digest };
    const action = frozen && patch?.target(frozen);
    if (spec && patch && action?.kind === "pool" && action.poolId === poolId(target) && !Array.isArray(spec.cases)) {
      const result = patch.apply(spec).pools.find((p) => p.id === action.poolId);
      if (!result) return null;
      availableSeconds = result.availableSeconds;
    } else availableSeconds = kind === "missing_capacity" ? null : kind === "reviewer_absent" ? 0 : -60;
  }
  edits.set(target.id, { availableSeconds });
  const fmt = (n: number | null | undefined) => n == null ? "unknown" : number(n) + " s";
  return { edits, detail: data.title + " · " + fmt(seconds) + " → " + fmt(availableSeconds) };
}

/** Bind each chip to its real graph target, including a process's shared pool.
 * Missing gates, oversized loads and immutable cohorts are not fake choices. */
export function faultChoices(board: ProbeBoard, nodeId: string): ProbeFault[] {
  const { nodes, edges, derived } = board;
  const selected = nodes.find((n) => n.id === nodeId);
  const base = readout(board);
  if (!selected || !base) return [];
  const family = selected.data.family;
  const demand = nodes.find((n) => n.data.family === "demand");
  const split = nodes.find((n) => n.data.family === "decision");
  const wire = edges.find((e) => e.relation === "uses_resource" && e.target === nodeId);
  const wired = nodes.find((n) => n.id === wire?.source);
  const peak = primaryPool(derived)?.id;
  const resource = family === "constraint" ? selected : family === "process"
    ? nodes.find((n) => n.data.family === "constraint" && poolId(n) === selected.data.resourceId) ?? wired
    : nodes.find((n) => n.data.family === "constraint" && poolId(n) === peak);
  const options: ProbeFault[] = [];
  const add = (kind: FaultKind, node?: BoardNode) => {
    if (!node || options.length >= 3 || options.some((o) => o.kind === kind)) return;
    const item = { kind, node_id: node.id };
    if (change(board, item, base)) options.push(item);
  };
  if (family === "constraint") {
    add("half_capacity", resource);
    add("reviewer_absent", resource);
    add("malformed_capacity", resource);
  } else if (family === "decision") {
    add("shift_exception", split);
    add("coupled_mix", split);
    add("delayed_approval", selected);
  } else if (family === "demand" || family === "economics") {
    add("load_40", demand);
    add("delayed_approval", selected);
    add("coupled_mix", split);
  } else if (family === "process") {
    add("half_capacity", resource);
    add("delayed_approval", selected);
    add("missing_capacity", resource);
  } else return [];
  add("half_capacity", resource);
  add("missing_capacity", resource);
  add("reviewer_absent", resource);
  add("load_40", demand);
  return options;
}

/** A red path is evidence of an actual new stop. If no case is proved lost,
 * or either throughput is unknown, do not paint a path from a mere high load. */
function causalPath(base: ProbeBoard, overlay: ProbeBoard, faults: readonly ProbeFault[],
  before: Readout, after: Readout): ProbeHighlight | null {
  if (before.served === null || after.served === null) return null;
  const lost = after.served < before.served;
  const shortfall = after.requested - after.served > before.requested - before.served;
  if (!lost && !shortfall) return null;
  const { nodes, edges, derived } = overlay;
  const rootIds = faults.map((f) => f.node_id);
  const lossId = nodes.find((n) => n.data.family === "economics")?.id ?? null;
  const mark = (jamId: string, pathNodes: string[], pathEdges: string[], pool?: string): ProbeHighlight => {
    const constraint = nodes.find((n) => n.data.family === "constraint" && poolId(n) === pool);
    const wire = edges.find((e) => e.relation === "uses_resource" && e.source === constraint?.id && e.target === jamId);
    if (constraint) pathNodes.push(constraint.id);
    if (wire) pathEdges.push(wire.id);
    return { rootIds, jamId, nodeIds: [...new Set([...pathNodes, jamId])], edgeIds: pathEdges, lossId };
  };

  const result = derived.routedRun?.result;
  const prior = base.derived.routedRun?.result;
  const spec = derived.routed?.spec;
  if (result && prior && spec) {
    const sameCohort = !faults.some((f) => cohort(f.kind));
    const witness = result.trace.find((r, i) => {
      if (r.disposition === "completed" || r.disposition === "capacity_unknown") return false;
      if (sameCohort) return prior.trace[i]?.id === r.id && prior.trace[i].disposition === "completed";
      if (r.deferredAt !== null) return result.ledger.deferredByStep[r.deferredAt] >
        (prior.ledger.deferredByStep[r.deferredAt] ?? 0);
      if (r.heldAt !== null) return result.ledger.heldByReason[r.heldAt] > (prior.ledger.heldByReason[r.heldAt] ?? 0);
      if (r.rejectedAt !== null) return result.ledger.rejectedByReason[r.rejectedAt] > (prior.ledger.rejectedByReason[r.rejectedAt] ?? 0);
      return false;
    });
    if (!witness) return null;
    const path = routedPath(spec, witness.route, nodes, edges);
    if (!path) return null;
    const stop = lastHop(spec, path, witness);
    if (stop === null) return null;
    const hops = path.hops.slice(0, stop + 1);
    const jam = hops[stop];
    return mark(jam.node.id, hops.map((h) => h.node.id), hops.flatMap((h) => h.edgeId ? [h.edgeId] : []),
      witness.deferredAt ? jam.poolId : undefined);
  }

  // Serial has no case ledger. Show the changed resource assignment only, not
  // an invented chronological order or downstream traversal.
  const row = derived.projection.result?.requested;
  if (!row) return null;
  const blocked = row.pools.find((p) => p.state === "blocked" && (
    faults.some((f) => cohort(f.kind)) || nodes.some((n) =>
      n.data.family === "constraint" && poolId(n) === p.id && rootIds.includes(n.id))));
  if (!blocked) return null;
  const work = derived.projection.scenario?.steps.filter((s) => s.resourceId === blocked.id) ?? [];
  const constraint = nodes.find((n) => n.data.family === "constraint" && poolId(n) === blocked.id);
  if (!constraint || !work.length) return null;
  const ids = work.map((s) => s.id);
  return mark(constraint.id, ids, edges.filter((e) => e.relation === "uses_resource" &&
    e.source === constraint.id && ids.includes(e.target)).map((e) => e.id));
}

export function runProbe(board: ProbeBoard, stack: readonly ProbeFault[]): ProbeResult | null {
  if (!compatibleFaults(stack)) return null;
  const before = readout(board);
  if (!before) return null;
  const faults = stack.map(({ kind, node_id }) => ({ kind, node_id }));
  const details: string[] = [];
  let nodes = board.nodes;
  let requested = before.requested;
  for (const fault of faults) {
    const next = change(board, fault, before);
    if (!next) return null;
    details.push(next.detail);
    nodes = nodes.map((node) => {
      const patch = next.edits.get(node.id);
      if (!patch) return node;
      if (patch.requestedUnits != null) requested = patch.requestedUnits;
      return { ...node, data: { ...node.data, ...patch } };
    });
  }
  const overlay = projectProbe(nodes, board.edges, requested);
  const after = readout(overlay);
  const invalid = faults[0].kind === "malformed_capacity";
  if (invalid) {
    const refused = overlay.derived.routed
      ? overlay.derived.routed.diagnostics.some((d) => d.code === "engine_rejected")
      : overlay.derived.projection.diagnostics.some((d) => d.code === "simulation");
    if (after || !refused) return null;
  } else if (!after) return null;

  const engine = board.derived.routed ? ROUTED_ENGINE_VERSION : ENGINE_VERSION;
  const status = !after ? "refused" : before.served === null || after.served === null ? "unknown" : "known";
  // Local repeatability fingerprint only. Never send the graph, observations,
  // human labels, source IDs, payment amounts or a purported pass certificate.
  const digest = contentHash({
    version: 1, engine, library: STRESS_LIBRARY_VERSION, faults,
    baseline: board.derived.digest, candidate: overlay.derived.digest, before, after, status,
  });
  return {
    faults, details, engine, digest, status, before, after, preview: after ? overlay : null,
    highlight: after ? causalPath(board, overlay, faults, before, after) : null,
  };
}

export function pinRecipe(result: ProbeResult, revision: number): ProbeRecipe {
  return {
    version: 1, base_rev: revision, engine_version: result.engine, library_version: STRESS_LIBRARY_VERSION,
    faults: result.faults.map(({ kind, node_id }) => ({ kind, node_id })), result_digest: result.digest,
  };
}

export function verifyPin(board: ProbeBoard, pin: ProbePin, branch: string, rev: number) {
  if (pin.version !== 1 || pin.branch_id !== branch || pin.base_rev !== rev ||
    pin.library_version !== STRESS_LIBRARY_VERSION) return null;
  const result = runProbe(board, pin.faults);
  return result?.digest === pin.result_digest && result.engine === pin.engine_version ? result : null;
}
