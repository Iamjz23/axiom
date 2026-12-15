import { studyCapacity } from "./studyCapacity";
import type { PlanSide } from "./planComparison";
import { projectPlan, projectVectorPlan } from "./planProjection";
import { fromBoardPayload, type GraphPayload } from "./snapshot";
import type { RoutedDisposition } from "../engine/routed.mjs";
import { PLAN_ENGINE_VERSION, simulatePlan, simulateVectorPlan, type PlanRoute, type PlanSpec,
  type VectorClaim, type VectorSpec, type VectorWork } from "../engine/routedPlan.mjs";

export type PlanAxis = { kind: "capacity"; poolId: string } |
  { kind: "seconds"; nodeId: string; poolId: string };
export type PlanLimitsInput = { axis: PlanAxis; target: number };
export type PlanStop = {
  ordinal: number; first: PlanRoute; second: PlanRoute; disposition: RoutedDisposition;
  attempt: 1 | 2 | null; chargedSeconds: number; claims: VectorClaim[];
  reason: string | null; retryStop: "exhausted" | "unconfirmed" | null;
};
export type PlanTrial = {
  value: number | null; arrived: number; completed: number; served: number | null;
  held: number; rejected: number; deferred: number; capacityUnknown: number; retryAttempts: number;
  labourCents: string | null; contributionCents: string | null;
  demandSeconds: number; usedSeconds: number; availableSeconds: number | null;
  changed: number; gained: number | null; lost: number | null; witness: PlanStop | null;
};
export type PlanLimits = {
  axis: PlanAxis; target: number; proof: "certified" | "adjacent" | "sampled" | "unknown" | "blocked";
  reason: string; tested: number[]; omitted: number; current: PlanTrial; met: PlanTrial | null; miss: PlanTrial | null;
  load: { visits: number; fixedSeconds: number; capacity: number } | null;
  reduced: PlanTrial | null; alternative: { axis: PlanAxis; trial: PlanTrial } | null;
};
export type PlanProbeAxis = { kind: "capacity" | "primary" | "secondary"; node_id: string; secondary_index: number | null };

type Model = PlanSpec | VectorSpec;
function run(spec: Model): PlanSide {
  if (spec.engineVersion === PLAN_ENGINE_VERSION) return { spec, result: simulatePlan(spec) };
  return { spec, result: simulateVectorPlan(spec) };
}

function compile(graph: GraphPayload) {
  const { nodes, edges, requestedUnits } = fromBoardPayload(graph);
  if (graph.schema_version === 3) return projectPlan(nodes, edges, requestedUnits).spec;
  if (graph.schema_version === 4) return projectVectorPlan(nodes, edges, requestedUnits).spec;
  return null;
}

function jobs(s: Model) {
  // Reunited arms may name a single physical step twice.
  const rows: VectorWork[] = [...s.prefix];
  for (const d of s.decisions) rows.push(...d.arms.standard.steps, ...d.arms.exception.steps);
  return [...new Map(rows.map(w => [w.id, w])).values()];
}
const uses = (w: VectorWork, pool: string) => w.poolId === pool ||
  w.extraResources?.some(e => e.resourceId === pool);
function valueOf(s: Model, a: PlanAxis) {
  if (a.kind === "capacity") return s.pools.find(p => p.id === a.poolId)?.availableSeconds;
  if (a.kind !== "seconds") return undefined;
  const step = jobs(s).find(w => w.id === a.nodeId);
  return step?.poolId === a.poolId ? step?.seconds :
    step?.extraResources?.find(c => c.resourceId === a.poolId)?.activeSeconds;
}

/** Resolve the server's scalar recipe against the same executable contract.
 * The server repeats this check and re-runs its own versioned engine. */
export function toPlanProbeAxis(graph: GraphPayload, axis: PlanAxis): PlanProbeAxis | null {
  try {
    const s = compile(graph);
    if (!s || valueOf(s, axis) == null) return null;
    if (axis.kind === "capacity") {
      const node = graph.nodes.find(n => n.data.family === "constraint" && (n.data.resourceId ?? n.id) === axis.poolId);
      return node ? { kind: "capacity", node_id: node.id, secondary_index: null } : null;
    }
    const w = jobs(s).find(item => item.id === axis.nodeId);
    if (!w) return null;
    if (w.poolId === axis.poolId) return { kind: "primary", node_id: w.id, secondary_index: null };
    const i = w.extraResources?.findIndex(c => c.resourceId === axis.poolId);
    return i != null && i >= 0 ? { kind: "secondary", node_id: w.id, secondary_index: i } : null;
  } catch { return null; }
}

/** Change only one scalar, at every reference to this physical operation.
 * No fork, save, reclassification, relative retry or authorization change. */
function patch(s: Model, a: PlanAxis, value: number): Model {
  if (a.kind === "capacity") return { ...s, pools: s.pools.map(p =>
    p.id === a.poolId ? { ...p, availableSeconds: value } : p) };
  const update = (w: VectorWork): VectorWork => {
    if (w.id !== a.nodeId) return w;
    if (w.poolId === a.poolId) return { ...w, seconds: value };
    return { ...w, extraResources: w.extraResources?.map(x =>
      x.resourceId === a.poolId ? { ...x, activeSeconds: value } : x) };
  };
  const arm = (part: { steps: VectorWork[]; exit: string }) => ({ ...part, steps: part.steps.map(update) });
  const split = (d: VectorSpec["decisions"][number]) => ({
    ...d, arms: { standard: arm(d.arms.standard), exception: arm(d.arms.exception) },
  });
  return { ...s, prefix: s.prefix.map(update), decisions: [split(s.decisions[0]), split(s.decisions[1])] };
}

type Trace = PlanSide["result"]["trace"][number];
function witness(t: Trace, axis: PlanAxis): PlanStop {
  const blocked = t.disposition === "deferred" || t.disposition === "capacity_unknown";
  const completed = t.disposition === "completed";
  const retryStop = "retryStop" in t ? t.retryStop : null;
  const relevant = (a: VectorClaim) => a.poolId === axis.poolId &&
    (axis.kind === "capacity" || axis.nodeId === a.nodeId);
  let attempt: 1 | 2 | null = null;
  let claims: VectorClaim[] = [];
  if ("visits" in t) {
    const selected = blocked || retryStop ? t.visits.at(-1) :
      completed ? [...t.visits].reverse().find(v => v.claims.some(relevant)) : null;
    if (selected) { attempt = selected.attempt; claims = selected.claims; }
  } else {
    const selected = blocked ? t.attempts.at(-1) : completed ? [...t.attempts].reverse().find(relevant) : null;
    if (selected) { attempt = 1; claims = [selected]; }
  }
  return { ordinal: t.ordinal, first: t.first, second: t.second, disposition: t.disposition,
    attempt, claims, reason: t.reason, retryStop, chargedSeconds: t.attempts.reduce((n, c) => n + c.chargedSeconds, 0) };
}

function summarize(reference: PlanSide, side: PlanSide, axis: PlanAxis): PlanTrial {
  const { ledger: l, trace } = side.result;
  const p = l.pools.find(pool => pool.id === axis.poolId);
  const value = valueOf(side.spec, axis);
  if (!p || value === undefined) throw new Error("No matching scalar.");
  let changed = 0, lost = 0, gained = 0;
  let stopped: Trace | undefined, moved: Trace | undefined;
  for (const [i, t] of trace.entries()) {
    const b = reference.result.trace[i];
    if (!stopped && t.disposition !== "completed") stopped = t;
    if (b.disposition === t.disposition) continue;
    if (!moved) moved = t;
    changed++;
    if (t.disposition === "completed") gained++;
    if (b.disposition === "completed") lost++;
  }
  const known = reference.result.ledger.completedKnown && l.completedKnown;
  const selected = stopped ?? moved ?? trace.at(-1);
  return {
    value, arrived: l.arrived, completed: l.completed, served: l.completedKnown ? l.completed : null,
    held: l.held, rejected: l.rejected, deferred: l.deferred, capacityUnknown: l.capacityUnknown,
    retryAttempts: "retryAttempts" in l ? l.retryAttempts : 0, labourCents: l.labourCents,
    contributionCents: l.contributionCents, demandSeconds: p.demandSeconds,
    usedSeconds: p.usedSeconds, availableSeconds: p.availableSeconds,
    changed, gained: known ? gained : null, lost: known ? lost : null,
    witness: selected ? witness(selected, axis) : null,
  };
}

/** Local stress only. A deliberately faulted permission is NOT a matched
 * export or approval. Bind ordered rows before looking at any outcomes. */
export function assessPlanPair(before: PlanSide, after: PlanSide, axis: PlanAxis) {
  try {
    const a = before.spec, b = after.spec;
    if (a.engineVersion !== b.engineVersion || a.currency !== b.currency || a.basis !== b.basis ||
      a.cases.length !== b.cases.length || a.cases.some((r, i) => r.id !== b.cases[i].id ||
        r.first !== b.cases[i].first || r.second !== b.cases[i].second)) return null;
    // No caller-supplied outcome, badge or totals can substitute for replay.
    const reference = run(a);
    return { current: summarize(reference, reference, axis), changed: summarize(reference, run(b), axis) };
  } catch { return null; }
}

function chargeStable(side: PlanSide, events: number) {
  if (!events) return true;
  let passed = 0;
  for (const t of side.result.trace) if ("visits" in t) {
    for (const v of t.visits) if (v.attempt === 2 && v.outcome === "pass") passed++;
  }
  return passed === events;
}

const reason = "Partial and constrained targets can be non-monotonic. Tested values only; not a global threshold.";
const fits = (row: PlanTrial, target: number) => row.served != null && row.served >= target;
const cutPool = (capacity: number) => studyCapacity(capacity, 500, "retained_floor_v1").realized;

/** An explicitly requested analysis, suitable for a disposable worker. Keep
 * only one reference trace and compact trial summaries, never a grid of ledgers. */
export function planLimits(graph: GraphPayload, input: PlanLimitsInput): PlanLimits | null {
  try {
    const s = compile(graph), { axis, target } = input;
    if (!s || !Number.isSafeInteger(target) || target < 1 || target > s.requestedUnits) return null;
    const start = valueOf(s, axis);
    if (start === undefined) return null;
    const change = axis.kind === "capacity" ? { kind: "capacity" as const, poolId: axis.poolId } :
      { kind: "seconds" as const, nodeId: axis.nodeId, poolId: axis.poolId };
    return search(run(s), change, target, graph.nodes.some(n =>
      Object.values(n.data.provenance ?? {}).includes("disputed")));
  } catch { return null; }
}

function search(reference: PlanSide, axis: PlanAxis, target: number, disputed: boolean): PlanLimits {
  const s = reference.spec, capacity = axis.kind === "capacity", full = target === s.requestedUnits;
  const lo = capacity ? 0 : 1, hi = capacity ? 1_000_000_000 : 86_400;
  const size = hi - lo + 1;
  // Leave two slots for independent adverse/alternative controls. Never
  // evaluate more than 24 real runs, even on a non-monotonic objective.
  const limit = 22;
  const cache = new Map<number, PlanTrial>(), stable = new Set<number>();
  const jobsHere = jobs(s);
  const retries = jobsHere.reduce((n, w) => n + (w.retryEvents?.length ?? 0), 0);
  const current = summarize(reference, reference, axis);
  const start = current.value;
  const result = (proof: PlanLimits["proof"], text: string, met: PlanTrial | null = null,
    miss: PlanTrial | null = null, load: PlanLimits["load"] = null,
    reduced: PlanTrial | null = null, alternative: PlanLimits["alternative"] = null): PlanLimits => {
    const tested = [...cache.keys()].sort((a, b) => a - b);
    return { axis, target, proof, reason: text, tested, omitted: size - tested.length,
      current, met, miss, load, reduced, alternative };
  };
  if (start !== null) {
    cache.set(start, current);
    if (chargeStable(reference, retries)) stable.add(start);
  }
  if (start == null || current.served == null || current.availableSeconds == null)
    return result("unknown", "Record the unresolved capacity before testing this lever.");
  if (full && (current.held || current.rejected))
    return result("blocked", "A hold, refusal or verification stop prevents full release. Speed cannot grant permission.", null, current);

  function at(value: number): PlanTrial | null {
    if (!Number.isSafeInteger(value) || value < lo || value > hi) return null;
    const cached = cache.get(value);
    if (cached) return cached;
    if (cache.size >= limit) return null;
    const side = run(patch(s, axis, value));
    const row = summarize(reference, side, axis);
    cache.set(value, row);
    if (chargeStable(side, retries)) stable.add(value);
    return row;
  }

  // Full service fixes every visit, including each explicit successful
  // repeat. Demand is affine in ONE whole-second claim. Derive its slope
  // from the engine's gross load, not occupied time on a blocked path.
  const one = !capacity && full ? at(1) : null;
  const two = !capacity && full ? at(2) : null;
  const visits = one && two ? two.demandSeconds - one.demandSeconds : 0;
  const fixedSeconds = current.demandSeconds - visits * start;
  const edge = capacity ? current.demandSeconds : visits > 0 ?
    Math.floor((current.availableSeconds - fixedSeconds) / visits) : null;
  if (full && edge != null) {
    const outside = edge + (capacity ? -1 : 1);
    const met = at(edge), miss = at(outside);
    const allKnown = s.pools.every(p => p.availableSeconds != null) && s.gates.every(g => g.state === "pass");
    const shortages = miss?.witness?.claims.filter(c => c.status === "deferred") ?? [];
    const load = { visits, fixedSeconds, capacity: capacity ? edge : current.availableSeconds };
    const verifies = (t: PlanTrial) => t.value != null && stable.has(t.value) &&
      t.demandSeconds === fixedSeconds + visits * t.value;
    if (!disputed && allKnown && stable.has(start) && fixedSeconds >= 0 &&
        met?.served === target && miss?.served != null && miss.served < target &&
        verifies(met) && verifies(miss) && !miss.held && !miss.rejected &&
        shortages.length === 1 && shortages[0].poolId === axis.poolId &&
        shortages[0].remainingSeconds != null && shortages[0].chargedSeconds === 0 &&
        shortages[0].remainingSeconds < shortages[0].requiredSeconds) {
      const lever: PlanAxis = { kind: "capacity", poolId: axis.poolId };
      const adverse = cutPool(load.capacity);
      const reduced = capacity ? at(adverse) :
        summarize(reference, run(patch(patch(s, axis, edge), lever, adverse)), axis);
      const alternative = benchmark(reference, current, axis, jobsHere);
      return result("certified",
        "Full cohort, fixed paths and confirmed replay of every repeat. Both adjacent values tested. Other assumptions stay fixed.",
        met, miss, load, reduced, alternative);
    }
  }

  // Partial release can *fall* when a budget grows. Include the starting
  // point's actual neighbors, endpoints and a grid, then inspect both sides
  // of transitions. No step discards a half-interval as 'impossible'.
  const scale = Math.min(hi, Math.max(lo, capacity ? current.demandSeconds : start * 2));
  for (const value of [start - 1, start + 1, lo, hi, scale, scale - 1, scale + 1,
    capacity ? cutPool(start) : Math.ceil(start * 105 / 100)]) at(value);
  for (let i = 1; i < 8; i++) at(lo + Math.floor((scale - lo) * i / 8));
  const transitions = (x: PlanTrial, y: PlanTrial) =>
    x.served != null && y.served != null && fits(x, target) !== fits(y, target);
  while (cache.size < limit) {
    const keys = [...cache.keys()].sort((a, b) => a - b);
    let best = -1, next = -1;
    for (let i = 1; i < keys.length; i++) {
      const a = keys[i - 1], b = keys[i], width = b - a;
      if (width < 2) continue;
      const score = (transitions(cache.get(a)!, cache.get(b)!) ? 2 * size : 0) +
        (b <= scale ? size : 0) + width;
      if (score > best) { next = Math.floor((a + b) / 2); best = score; }
    }
    if (next < lo) break;
    at(next);
  }
  const rows = [...cache.values()].sort((a, b) => Math.abs(a.value! - start) - Math.abs(b.value! - start));
  for (const a of rows) {
    const b = cache.get(a.value! + 1);
    if (b && transitions(a, b)) {
      const [met, miss] = fits(a, target) ? [a, b] : [b, a];
      const caveat = disputed ? "A disputed assumption prevents certification. " :
        full && retries ? "Recheck the repeat path. " : "";
      return result("adjacent", caveat + "Adjacent replay only. " + reason, met, miss);
    }
  }
  const met = rows.find(t => fits(t, target)) ?? null;
  const miss = rows.find(t => t.served != null && t.served < target) ?? null;
  if (full && !met && rows.some(t => t.held || t.rejected)) return result("blocked",
    "Full release was not observed. At least one replay stopped on permission, classification or verification.", null,
    rows.find(t => t.held || t.rejected));
  if (!met && rows.some(t => t.served == null))
    return result("unknown", "Some outcomes remain unresolved. No verified crossing.", null, miss);
  return result("sampled", reason, met, miss);
}

/** One complementary control, not a recommendation: a named capacity or
 * the one unambiguous per-visit requirement that consumes it. Never select a
 * person by title or transfer an unrelated step's cost/authority. */
function benchmark(reference: PlanSide, current: PlanTrial, axis: PlanAxis, steps: VectorWork[]): PlanLimits["alternative"] {
  if (current.served === current.arrived || current.availableSeconds == null) return null;
  const { poolId } = axis;
  let alternate: PlanAxis = { kind: "capacity", poolId }, n = current.demandSeconds;
  if (axis.kind === "capacity") {
    const work = steps.filter(w => uses(w, poolId));
    if (work.length !== 1) return null;
    alternate = { kind: "seconds", nodeId: work[0].id, poolId };
    const original = valueOf(reference.spec, alternate);
    if (!original || !n || n % original) return null;
    n = Math.floor(current.availableSeconds / (n / original));
    if (n < 1 || n >= original) return null;
  } else if (n > 1_000_000_000 || n <= current.availableSeconds) return null;
  const side = run(patch(reference.spec, alternate, n));
  const trial = summarize(reference, side, alternate);
  return trial.served === trial.arrived ? { axis: alternate, trial } : null;
}
