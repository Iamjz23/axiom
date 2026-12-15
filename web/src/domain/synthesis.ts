import { ENGINE_VERSION, verificationTax } from "../engine/simulate.mjs";
import { ROUTED_ENGINE_VERSION } from "../engine/routed.mjs";
import { breakpointProblem, searchBoundary, type Breakpoint } from "./breakpointSearch";
import { issuerForbidsMachineRelease } from "./mechanisms";
import { projectProbe, type ProbeBoard } from "./probe";
import { poolLoads } from "./telemetry";
import type { BoardEdge, BoardNode } from "./types";

/** Only the raw hypothesis travels to the server. No verdict, private source,
 * case ID or claimed savings are persisted as proof of a successful outcome. */
export type GhostInput = {
  version: 1;
  engine_version: "serial-week/1" | "routed-week/1";
  kind: "standardize" | "prefill" | "assist";
  node_id: string;
  active_seconds: number;
  review_seconds: number | null;
  auto_pass_bps: number | null;
  escape_bps: number | null;
  escaped_error_cents: number | null;
  gross_savings_cents: number | null;
  review_rate_cents_per_hour: number | null;
  automation_fee_cents: number | null;
  fallback_owner: string | null;
};
type Metrics = { served: number | null; contributionCents: string | null };
export type GhostPreview = {
  input: GhostInput; preview: ProbeBoard;
  title: string; detail: string;
  before: Metrics; after: Metrics; currency: "CAD" | "USD";
  lift: number | null; guard: "lift" | "local_only" | "no_lift" | "regression" | "unknown";
  tax: ReturnType<typeof verificationTax> | null;
  reviewSeconds: number;
  replacedNodeIds: string[]; addedNodeIds: string[];
  removedEdgeIds: string[]; addedEdgeIds: string[];
};
export type ChainStep = {
  nodeId: string; poolId: string; title: string; load: string;
  status: "fixed" | "active" | "at_capacity" | "unknown";
};
export type SolveResult = {
  status: "met" | "already" | "none_tested" | "unknown" | "invalid";
  activeSeconds: number | null; served: number | null; trials: number; exhaustive: boolean;
  boundary?: Breakpoint;
};

const titles = { standardize: "Standardize inputs", prefill: "Prefill and check", assist: "Assist with draft review" };
const rawKeys = new Set<keyof GhostInput>([
  "version", "engine_version", "kind", "node_id", "active_seconds", "review_seconds", "auto_pass_bps",
  "escape_bps", "escaped_error_cents", "gross_savings_cents", "review_rate_cents_per_hour",
  "automation_fee_cents", "fallback_owner",
]);
const inBounds = ({ x, y }: { x: number; y: number }) => Math.abs(x) <= 1e9 && Math.abs(y) <= 1e9;
const whole = (v: unknown, min: number, max: number): v is number =>
  typeof v === "number" && Number.isSafeInteger(v) && v >= min && v <= max;

function source(board: ProbeBoard, id: string) {
  const { nodes, edges, derived: { projection, routed, routedRun } } = board;
  const engine = routed ? routedRun?.result : projection.result;
  if (!engine || !engine.requested.units) return null;
  const target = nodes.find((n) => n.id === id && n.data.family === "process");
  const prior = target?.data.activeSeconds;
  const limit = routed ? 86_400 : 10_000_000;
  if (!target || !inBounds(target.position) || !whole(prior, 2, limit) ||
      target.data.provenance?.activeSeconds === "disputed") return null;
  const outgoing = edges.filter((e) => e.source === id && e.relation === "flows_to");
  if (outgoing.length !== 1) return null;
  const to = nodes.find((n) => n.id === outgoing[0].target);
  if (!to) return null;
  const links = edges.filter((e) => e.target === id && e.relation === "uses_resource");
  const pools = nodes.filter((n) => n.data.family === "constraint");
  const pool = pools.find((n) => links.length ? links[0].source === n.id : (n.data.resourceId ?? n.id) === target.data.resourceId);
  const resource = pool?.data.resourceId ?? pool?.id;
  if (links.length > 1 || !pool || !resource ||
      pools.filter((p) => (p.data.resourceId ?? p.id) === resource).length !== 1 ||
      (target.data.resourceId && resource !== target.data.resourceId)) return null;
  return { target, prior, limit, pool, resource, next: outgoing[0], intake: to.data.family === "decision", engine };
}

/** Illustrative starting points, not live AI outputs, measurements or market
 * benchmarks. Every projected effort and every cost is editable before fork. */
export function ghostOptions(board: ProbeBoard, nodeId: string): GhostInput[] {
  const src = source(board, nodeId);
  if (!src) return [];
  const { prior } = src;
  const portion = (pct: number) => Math.max(1, Math.floor(prior * pct / 100));
  const base: GhostInput = {
    version: 1, engine_version: board.derived.routed ? "routed-week/1" : "serial-week/1",
    node_id: nodeId, kind: "standardize", active_seconds: portion(75),
    review_seconds: null, auto_pass_bps: null, escape_bps: null, escaped_error_cents: null,
    gross_savings_cents: null, review_rate_cents_per_hour: null, automation_fee_cents: null, fallback_owner: null,
  };
  const options: GhostInput[] = [
    base,
    { ...base, kind: "prefill", active_seconds: portion(60), review_seconds: portion(10) },
    { ...base, kind: "assist", active_seconds: portion(50), review_seconds: portion(25),
      auto_pass_bps: issuerForbidsMachineRelease(board.nodes).length ? 0 : 7500 },
  ];
  return options.filter((option) => !src.intake || option.active_seconds +
    (option.kind === "assist" ? verificationTax(option).reviewSeconds : option.review_seconds ?? 0) !== prior);
}

function valid(input: GhostInput, src: NonNullable<ReturnType<typeof source>>, board: ProbeBoard) {
  if (Object.keys(input).length !== rawKeys.size || ![...rawKeys].every((key) => Object.hasOwn(input, key))) return false;
  const owner = input.fallback_owner;
  if (input.version !== 1 || input.engine_version !== src.engine.engineVersion ||
      input.engine_version !== (board.derived.routed ? ROUTED_ENGINE_VERSION : ENGINE_VERSION) ||
      !whole(input.active_seconds, 1, src.prior - 1) ||
      (owner !== null && (typeof owner !== "string" || owner !== owner.trim() || !owner ||
        [...owner].length > 120 || /[\p{C}\p{Zl}\p{Zp}]/u.test(owner)))) return false;
  const review = input.review_seconds;
  const money = [input.escaped_error_cents, input.gross_savings_cents,
    input.review_rate_cents_per_hour, input.automation_fee_cents];
  if (input.kind !== "assist") {
    return input.auto_pass_bps === null && input.escape_bps === null && money.every((m) => m === null) &&
      ((input.kind === "standardize" && review === null) || (input.kind === "prefill" && whole(review, 1, src.limit)));
  }
  return whole(input.auto_pass_bps, 0, 10_000) && whole(review, input.auto_pass_bps === 10_000 ? 0 : 1, src.limit)
    && (input.escape_bps === null || whole(input.escape_bps, 0, 10_000))
    && money.every((m) => m === null || whole(m, 0, 1e12))
    && (input.auto_pass_bps === 0 || !issuerForbidsMachineRelease(board.nodes).length);
}

function metrics({ derived: { routed, routedRun, projection } }: ProbeBoard): Metrics {
  if (routed) {
    const ledger = routedRun?.result.ledger;
    return { served: ledger?.completedKnown ? ledger.completed : null, contributionCents: ledger?.contributionCents ?? null };
  }
  const row = projection.result?.feasible;
  return { served: row?.units ?? null, contributionCents: row?.profitCents ?? null };
}

/** The added step is a draft check, not an approval or ownership transfer.
 * Its only incoming process is the selected one; all traffic still reaches
 * the old successor and every original gate remains exactly where it was. */
function checkStep(board: ProbeBoard, src: NonNullable<ReturnType<typeof source>>, input: GhostInput, seconds: number) {
  const { target, pool, resource, next } = src;
  const ids = new Set([...board.nodes, ...board.edges].map((item) => item.id));
  let n = 1;
  while (["sx-review-", "sx-in-", "sx-pool-"].some((prefix) => ids.has(prefix + n))) n++;
  const id = "sx-review-" + n;
  const position = { x: target.position.x + 130, y: target.position.y + 210 };
  let placed = false;
  // Finite legacy coordinates need not be small enough for y + 210 to advance.
  // Each card can rule out at most two rows at this spacing.
  for (let attempt = 0; attempt <= board.nodes.length * 2 && inBounds(position); attempt++) {
    if (!board.nodes.some((node) => Math.abs(node.position.x - position.x) < 292 &&
      Math.abs(node.position.y - position.y) < 196)) { placed = true; break; }
    position.y += 210;
  }
  if (!placed) return null;
  const fields = { activeSeconds: seconds, setupSeconds: 0, batchSize: 1, reworkBps: 0,
    unitCents: 0, repeatCents: 0, setupCents: 0, rateCentsPerHour: target.data.rateCentsPerHour ?? null };
  const node: BoardNode = { id, type: "card", position, data: {
    family: "process", title: input.kind === "prefill" ? "Verify prepared inputs" : "Human draft review",
    tag: "Assumed", resourceId: resource, ...fields,
    provenance: Object.fromEntries(Object.entries(fields).map(([key, value]) =>
      [key, value === null ? "unknown" as const : "assumed" as const])),
  } };
  const edges: BoardEdge[] = [
    ...board.edges.map((e) => e.id === next.id ? { ...e, source: id } : e),
    { id: "sx-in-" + n, source: target.id, target: id, relation: "flows_to",
      sourceHandle: "volume_out", targetHandle: "volume_in" },
    { id: "sx-pool-" + n, source: pool.id, target: id, relation: "uses_resource",
      sourceHandle: "resource_out", targetHandle: "resource_in" },
  ];
  return { node, edges };
}

/** Compare requested work on this pool, not the cost of a different number
 * of completions. This includes the added check and serial repeat burden. */
function requestedWork(board: ProbeBoard, pool: string): bigint | null {
  const { projection, routed, routedRun } = board.derived;
  if (routed) {
    const demand = routedRun?.result.requested.pools.find((p) => p.id === pool)?.demandSeconds;
    return demand == null ? null : BigInt(demand) * 10_000n;
  }
  const ticks = projection.result?.requested.pools.find((p) => p.id === pool)?.usedTicks;
  return ticks == null ? null : BigInt(ticks);
}

export function previewGhost(board: ProbeBoard, input: GhostInput): GhostPreview | null {
  const src = source(board, input.node_id);
  if (!src || !valid(input, src, board)) return null;
  const { target, intake, engine } = src;
  const tax = input.kind === "assist" ? verificationTax(input) : null;
  const reviewSeconds = tax?.reviewSeconds ?? input.review_seconds ?? 0;
  const activeSeconds = input.active_seconds + (intake ? reviewSeconds : 0);
  if (activeSeconds === src.prior || activeSeconds > src.limit) return null;
  const fieldMeta = { ...target.data.fieldMeta };
  delete fieldMeta.activeSeconds;
  const nodes = board.nodes.map((n) => n.id !== target.id ? n : { ...n, data: {
    ...n.data, activeSeconds, fieldMeta, provenance: { ...n.data.provenance, activeSeconds: "assumed" as const },
  } });
  const extra = !intake && reviewSeconds ? checkStep(board, src, input, reviewSeconds) : null;
  if (!intake && reviewSeconds && !extra) return null;
  if (extra) nodes.push(extra.node);
  const preview = projectProbe(nodes, extra?.edges ?? board.edges, engine.requested.units);
  const result = board.derived.routed ? preview.derived.routedRun?.result : preview.derived.projection.result;
  if (!result || result.engineVersion !== engine.engineVersion || result.currency !== engine.currency ||
      result.requested.units !== engine.requested.units) return null;
  const before = metrics(board);
  const after = metrics(preview);
  const lift = before.served === null || after.served === null ? null : after.served - before.served;
  const priorWork = requestedWork(board, src.resource);
  const nextWork = requestedWork(preview, src.resource);
  const wires = extra ? [src.next.id, ...extra.edges.slice(-2).map((e) => e.id)] : [];
  return { input, preview, title: titles[input.kind], currency: engine.currency, before, after, lift, tax, reviewSeconds,
    guard: lift === null ? "unknown" : lift > 0 ? "lift" : lift < 0 ? "regression"
      : priorWork == null || nextWork == null ? "unknown" : nextWork < priorWork ? "local_only" : "no_lift",
    detail: "Assumed: " + src.prior + " → " + input.active_seconds + " s core work per case." +
      (reviewSeconds ? " Add " + reviewSeconds + " s of checking in the same pool." : "") +
      (tax ? " Draft only. Existing approvals still apply. Verification costs are separate from contribution." : ""),
    replacedNodeIds: [target.id], addedNodeIds: extra ? [extra.node.id] : [],
    removedEdgeIds: extra ? [src.next.id] : [], addedEdgeIds: wires };
}

/** Diagnose the actual shift. Exactly full is not blocked; unknown is not
 * repaired. New overloads appear after genuine fixes, never inferred by rank. */
export function constraintChain(before: ProbeBoard, after: ProbeBoard): ChainStep[] {
  const old = poolLoads(before.derived);
  const next = poolLoads(after.derived);
  const rows: ChainStep[] = [];
  for (const node of after.nodes.filter((n) => n.data.family === "constraint")) {
    const poolId = node.data.resourceId ?? node.id;
    const prev = old.get(poolId), now = next.get(poolId);
    if (!prev || !now) continue;
    const status = now.state === "Blocked" ? "active" : now.state === "At capacity" ? "at_capacity"
      : now.state === "Unknown" ? "unknown" : prev.state === "Blocked" ? "fixed" : null;
    if (status) rows.push({ nodeId: node.id, poolId, title: node.data.title, load: now.load, status });
  }
  const rank = { fixed: 0, active: 1, at_capacity: 2, unknown: 3 };
  return rows.sort((a,b) => rank[a.status] - rank[b.status] || (a.poolId < b.poolId ? -1 : 1));
}

/** Optimize only this step's core seconds with all the other costs, review
 * policy, release gates, pool limits, arrivals and ordering held constant.
 * Whole-case serial feasibility is monotone in this one input. In contrast,
 * a routed partial charge can displace a later case. Only certify a full-load
 * crossing from fixed visits and two successful replays of adjacent inputs. */
export function solveTarget(board: ProbeBoard, input: GhostInput, target: number): SolveResult {
  const src = source(board, input.node_id);
  let trials = 0;
  const done = (status: SolveResult["status"], activeSeconds: number | null = null,
    served: number | null = null, exhaustive = false): SolveResult =>
    ({ status, activeSeconds, served, trials, exhaustive });
  if (!src || !valid(input, src, board) || !whole(target, 1, src.engine.requested.units)) return done("invalid");
  const problem = board.derived.routed ? breakpointProblem(board, input.node_id) : null;
  if (board.derived.routed && !problem) return done("invalid");
  const baseline = metrics(board).served;
  if (baseline === null) return done("unknown");
  if (baseline >= target) return done("already", src.prior, baseline, true);
  if (problem) {
    const boundary = searchBoundary(board, problem, input, target, "active_seconds", previewGhost);
    trials = boundary.tested.length;
    const hit = boundary.met;
    const status = hit ? "met" : boundary.proof === "unknown" ? "unknown" : "none_tested";
    return { ...done(status, hit?.value, hit?.served, boundary.omitted === 0 && boundary.proof === "tested"), boundary };
  }
  const evaluate = (seconds: number) => {
    trials++;
    return previewGhost(board, { ...input, active_seconds: seconds })?.after.served;
  };
  const max = src.prior - 1;
  let low = 1, high = max, best = 0, achieved = 0;
  while (low <= high) {
    const seconds = Math.floor((low + high) / 2);
    const served = evaluate(seconds);
    if (served == null) return done("unknown");
    if (served >= target) { best = seconds; achieved = served; low = seconds + 1; }
    else high = seconds - 1;
  }
  return best ? done("met", best, achieved, true) : done("none_tested", null, null, true);
}
