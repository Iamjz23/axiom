import { routedFullLoadCut, type RoutedSpec } from "../engine/routed.mjs";
import { verificationTax } from "../engine/simulate.mjs";
import { decisionWitness, type DecisionWitness } from "./decisionWitness";
import { issuerForbidsMachineRelease } from "./mechanisms";
import type { ProbeBoard } from "./probe";
import { semanticDigest } from "./semantic";
import type { GhostInput, GhostPreview } from "./synthesis";
import { routedPath } from "./tracePath";

/** A small, anonymous display record, not a saved decision or approval. */
export type Trial = {
  value: number; served: number | null; held: number; rejected: number; deferred: number; requested: number;
  poolDemandSeconds: number; poolAvailableSeconds: number | null; poolUsedSeconds: number; reviewSeconds: number;
  witness: Pick<DecisionWitness, "ordinal" | "classification" | "disposition" | "requiredSeconds" |
    "remainingSeconds" | "chargedSeconds"> | null;
};
export type Breakpoint = {
  axis: "active_seconds" | "auto_pass_bps"; proof: "certified" | "tested" | "unknown" | "blocked";
  met: Trial | null; miss: Trial | null; tested: number[]; omitted: number; reason: string;
};
type Problem = {
  spec: RoutedSpec; poolId: string; prior: number; compiled: "intake" | string[];
  disputed: boolean; authority: boolean;
};
type Preview = (board: ProbeBoard, input: GhostInput) => GhostPreview | null;

/** Resolve actual compiled step identities, including shared tails. Never guess
 * a graph node by splitting its id at an underscore or matching a pool name. */
export function breakpointProblem(board: ProbeBoard, nodeId: string): Problem | null {
  const { nodes, edges, derived } = board;
  const spec = derived.routed?.spec, run = derived.routedRun?.result;
  if (!spec || !run || run.ledger.arrived !== spec.requestedUnits || !spec.requestedUnits ||
      derived.digest !== semanticDigest(nodes, edges, { titles: true })) return null;
  const prior = nodes.find(n => n.id === nodeId && n.data.family === "process")?.data.activeSeconds;
  if (prior == null || prior < 2) return null;
  const ids: string[] = [];
  let poolId: string | undefined, intake = false;
  for (const arm of ["standard", "exception"] as const) {
    const path = routedPath(spec, arm, nodes, edges);
    if (!path) return null;
    const at = path.hops.findIndex(h => h.node.id === nodeId);
    if (at === -1) continue;
    const hop = path.hops[at];
    if (!hop.poolId || (poolId && hop.poolId !== poolId) || hop.seconds !== prior) return null;
    poolId = hop.poolId;
    if (at < path.split) intake = true;
    else {
      const match = [...path.armIndex].find(([, index]) => index === at);
      if (!match) return null;
      ids.push(match[0]);
    }
  }
  if (!poolId || (intake ? ids.length !== 0 : ids.length === 0)) return null;
  const disputed = !!derived.routed?.diagnostics.some(d => d.code === "resource_mismatch") ||
    nodes.some(n => Object.entries(n.data.provenance ?? {}).some(([key, status]) =>
      status === "disputed" && ["requestedUnits", "activeSeconds", "availableSeconds", "standardCases",
        "exceptionCases", "missingCases", "order", "observedCases", "promisedDays", "buyerMaxDays", "gates"].includes(key)));
  const cases = run.requested.cases;
  const authority = !!spec.gates?.some(g => g.state !== "pass" &&
    (spec.requiredGates?.includes(g.id) || (spec.hold?.gateId === g.id &&
      (cases.exception > 0 || (cases.missing > 0 && spec.missing?.disposition === "exception")))));
  return { spec, poolId, prior, compiled: intake ? "intake" : ids, disputed, authority };
}

export function readTrial(board: ProbeBoard, poolId: string, value: number, reviewSeconds: number): Trial | null {
  const run = board.derived.routedRun?.result;
  const pool = run?.ledger.pools.find(p => p.id === poolId);
  if (!run || !pool) return null;
  const { arrived, completed, completedKnown, held, rejected, deferred } = run.ledger;
  const row = decisionWitness(board, { ordinal: arrived === completed ? arrived : undefined });
  return { value, requested: arrived, served: completedKnown ? completed : null, held, rejected, deferred, reviewSeconds,
    poolDemandSeconds: pool.demandSeconds, poolAvailableSeconds: pool.availableSeconds, poolUsedSeconds: pool.usedSeconds,
    witness: row && { ordinal: row.ordinal, classification: row.classification, disposition: row.disposition,
      requiredSeconds: row.requiredSeconds, remainingSeconds: row.remainingSeconds, chargedSeconds: row.chargedSeconds } };
}

export function fullLoadProposal(problem: Problem, input: GhostInput) {
  if (problem.disputed) return null;
  const assist = input.kind === "assist";
  return routedFullLoadCut(problem.spec, problem.compiled, {
    coreSeconds: input.active_seconds,
    checkSeconds: assist ? verificationTax(input).reviewSeconds : input.review_seconds ?? 0,
    fullCheckSeconds: assist ? input.review_seconds! : 0,
  });
}

/** Only full cohort feasibility can use the fixed-load argument. All other
 * searches keep both sides of every gap: a partial debit upstream can reduce
 * downstream completions when the first step gets faster. */
export function searchBoundary(board: ProbeBoard, p: Problem, input: GhostInput, target: number,
  axis: Breakpoint["axis"], preview: Preview): Breakpoint {
  const active = axis === "active_seconds";
  const start = active ? input.active_seconds : input.auto_pass_bps!;
  const low = active ? 1 : 0, high = active ? p.prior - 1 : 10000;
  const size = high - low + 1, limit = Math.min(size, 24);
  const full = target === p.spec.requestedUnits;
  const direction = active ? 1 : -1; // toward less intervention
  const cache = new Map<number,Trial | null>();
  const evaluate = (value: number) => {
    if (cache.has(value)) return cache.get(value);
    if (value < low || value > high || cache.size >= limit) return null;
    const option = preview(board, { ...input, [axis]: value });
    const row = option && readTrial(option.preview, p.poolId, value, option.reviewSeconds);
    cache.set(value, row);
    return row;
  };
  const summary = (proof: Breakpoint["proof"], reason: string, met: Trial | null = null, miss: Trial | null = null): Breakpoint => {
    const tested = [...cache.keys()].filter(k => cache.get(k) != null);
    return { axis, proof, reason, met, miss, tested, omitted: size - tested.length };
  };
  if (!active && issuerForbidsMachineRelease(board.nodes).length)
    return summary("blocked", "Issuer policy requires human review. No draft exemption tested.");
  if (full && p.authority)
    return summary("blocked", "Required approval is missing or refused. Speed does not grant permission.", null, evaluate(start));
  if (!board.derived.routedRun?.result.ledger.completedKnown)
    return summary("unknown", "Capacity is unresolved. Record it before relying on a threshold.");
  const cut = full ? fullLoadProposal(p, input) : null;
  const edge = active ? cut?.maxCoreSeconds : cut?.minPassBps;
  const isMet = (row: Trial | null | undefined): row is Trial => row?.served != null && row.served >= target;
  if (edge != null && edge >= low && edge <= high && edge + direction >= low && edge + direction <= high) {
    const good = evaluate(edge), bad = evaluate(edge + direction);
    if (good?.served === target && good.witness && bad?.served != null && bad.served < target &&
        bad.deferred > 0 && bad.witness?.disposition === "deferred" && bad.witness.remainingSeconds != null)
      return summary("certified", "All arrivals, fixed paths, current gates and capacities. Both adjacent values replayed.", good, bad);
  } else if (cut) {
    // An interior crossing wasn't proposed. Replay the endpoints and stop
    // only if they agree. Do not advertise an exact boundary at a slider end.
    const least = evaluate(active ? high : low);
    const most = evaluate(active ? low : high);
    if (least?.served != null && most?.served != null && isMet(least) === isMet(most))
      return isMet(least)
        ? summary("tested", "Both endpoints met the full target. No crossing to show.", least)
        : summary("tested", "Neither endpoint met the full target. No crossing to show.", null, least);
  }

  // Probe the current draft, both extrema, neighbors and an integer grid.
  // Then prefer transitions and wide gaps. Never discard an untested interval.
  const best = () => [...cache.values()].filter(isMet).sort((a,b) => direction * (b.value - a.value))[0];
  for (const value of [start, low, high, start - 1, start + 1]) evaluate(value);
  for (let i = 1; i < 8; i++) evaluate(low + Math.floor((high - low) * i / 8));
  while (cache.size < limit) {
    const hits = [...cache.keys()].sort((a,b) => a - b);
    let next = -1, priority = -1;
    for (let i = 1; i < hits.length; i++) {
      const a = hits[i-1], b = hits[i];
      if (b - a < 2) continue;
      const score = b - a + (isMet(cache.get(a)) !== isMet(cache.get(b)) ? size : 0);
      if (score > priority) { next = Math.floor((a+b)/2); priority = score; }
    }
    if (next < 0) break;
    const hit = best();
    if (cache.size === limit - 1 && hit) {
      const adjacent = hit.value + direction;
      if (adjacent >= low && adjacent <= high && !cache.has(adjacent)) next = adjacent;
    }
    evaluate(next);
  }
  const met = best() ?? null;
  const byDistance = (x: Trial) => Math.abs(x.value - (met?.value ?? start));
  const miss = [...cache.values()].filter((row): row is Trial => row?.served != null && row.served < target)
    .sort((a,b) => byDistance(a) - byDistance(b))[0] ?? null;
  if (!met && [...cache.values()].some(row => row?.served == null))
    return summary("unknown", "Some trials could not be evaluated. No verified crossing.", null, miss);
  const coverage = p.disputed ? "Disputed input. Sample only."
    : cache.size === size && ![...cache.values()].includes(null) ? "Checked the integer range." : "Stopped at the bounded sample.";
  return summary("tested", coverage + (met ? " Showing the least change tested that met the target."
    : " No tested value met the target."), met, miss);
}
