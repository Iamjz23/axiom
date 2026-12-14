import {
  MISSING_CLASSIFICATION, ROUTED_ENGINE_VERSION, routedTraceToll,
  type RoutedCaseTrace, type RoutedResult, type RoutedSpec,
} from "../engine/routed.mjs";
import { compareEligibility, contractTermsOf, normalizeTerm } from "./compare";
import { semanticDigest } from "./semantic";
import { capacityAtStop, lastHop, routedPath } from "./tracePath";
import type { PlaybackInput } from "./traceTour";
import type { BoardNode } from "./types";

/** A UI binding, never proof of server authorization, verification or payment.
 * The trusted practice session and persisted run receipts stay separate. */
export type WitnessContext = {
  ordinal?: number;
  branchId?: string | null;
  rev?: number | null;
  layer?: "saved" | "draft" | "what_if" | "practice";
  evidenceRevision?: string | null;
};
export type WitnessInput = {
  nodeId: string;
  field: string;
  status: "observed" | "quoted" | "assumed" | "disputed" | "missing" | "unverified";
  /** Local lookup handles only. Never embed this object in outward reports. */
  sourceId?: string;
  claimId?: string;
};

export type DecisionWitness = Pick<RoutedCaseTrace, "basis" | "classification" | "route" | "disposition"> & {
  ordinal: number;
  nodeId: string;
  poolNodeId: string | null;
  requiredSeconds: number | null;
  remainingSeconds: number | null;
  chargedAtStepSeconds: number | null;
  chargedSeconds: number;
  marginalCents: string | null;
  currency: string;
  gateId: string | null;
  reviewer: string | null;
  decisionOwner: string | null;
  inputs: WitnessInput[];
  receipt: {
    branchId: string | null;
    rev: number | null;
    layer: NonNullable<WitnessContext["layer"]>;
    engineVersion: string;
    computeKey: string;
    evidenceRevision: string | null;
  };
};

type Reading = { spec: RoutedSpec; result: RoutedResult; computeKey: string };
function reading({ nodes, edges, derived }: PlaybackInput): Reading | null {
  const spec = derived.routed?.spec;
  const result = derived.routedRun?.result;
  if (!spec || !result || result.engineVersion !== ROUTED_ENGINE_VERSION ||
      result.currency !== spec.currency || result.trace.length !== result.ledger.arrived ||
      result.ledger.arrived !== spec.requestedUnits) return null;
  const computeKey = semanticDigest(nodes, edges, { titles: true });
  if (!derived.digest || computeKey !== derived.digest) return null;
  return { spec, result, computeKey };
}

export function fieldInput(board: Pick<PlaybackInput,"meta">, node: BoardNode, field: string): WitnessInput {
  const value = node.data[field];
  const ref = { nodeId: node.id, field };
  const tag = board.meta?.confidence[node.id]?.[field];
  const basis = node.data.provenance?.[field];
  const claimId = node.data.fieldMeta?.[field]?.claimId;
  if (value == null) return { ...ref, status: "missing" };
  if (basis === "disputed") return { ...ref, status: "disputed" };
  if (basis === "assumed" || tag?.kind === "base_rate") return { ...ref, status: "assumed" };
  if (tag?.kind === "quoted" && tag.source_id) return { ...ref, status: "quoted", sourceId: tag.source_id };
  if (basis === "observed") return { ...ref, status: "observed", ...(claimId ? { claimId } : {}) };
  return { ...ref, status: "unverified" };
}

function inputsFor(board: PlaybackInput, visited: BoardNode[], pools: Set<string>, window: boolean) {
  const inputs: WitnessInput[] = [];
  const add = (node: BoardNode, fields: string[]) => {
    for (const field of fields) inputs.push(fieldInput(board, node, field));
  };
  for (const node of visited) {
    const d = node.data;
    if (d.family === "demand") {
      add(node, ["requestedUnits", "unitPriceCents"]);
      if (window) add(node, ["promisedDays", "buyerMaxDays"]);
    }
    if (d.family === "process") add(node, ["activeSeconds", "rateCentsPerHour"]);
    if (d.family === "decision") add(node, d.observedCases?.length
      ? ["observedCases"] : ["standardCases", "exceptionCases", "missingCases", "order"]);
  }
  for (const n of board.nodes) {
    if (n.data.family === "constraint" && pools.has(n.data.resourceId ?? n.id)) add(n, ["availableSeconds"]);
  }
  return inputs;
}

/** Read the actual trace. Do not rerun a single arrival in an empty week, infer
 * approval from a PO, or promote a generic decision owner into a gate reviewer. */
export function decisionWitness(board: PlaybackInput, options: WitnessContext = {}): DecisionWitness | null {
  const active = reading(board);
  if (!active) return null;
  const { spec, result, computeKey } = active;
  const index = options.ordinal == null
    ? Math.max(0, result.trace.findIndex(r => r.disposition !== "completed")) : options.ordinal - 1;
  const row = result.trace[index];
  if (!row || !Number.isInteger(index)) return null;
  const path = routedPath(spec, row.route, board.nodes, board.edges);
  if (!path) return null;
  const last = lastHop(spec, path, row);
  if (last == null) return null;
  const hop = path.hops[last];
  const stopped = row.disposition === "deferred" || row.disposition === "capacity_unknown";
  const toll = routedTraceToll(spec, row);
  if (!hop || !toll) return null;
  const visited = path.hops.slice(0, last + 1);
  const pools = new Set<string>();
  const debits = new Map<string, number>();
  for (const h of visited) {
    if (!h.poolId || h.seconds == null) continue;
    pools.add(h.poolId);
    if (stopped && h === hop) continue;
    debits.set(h.poolId, (debits.get(h.poolId) ?? 0) + h.seconds);
  }
  if (debits.size !== Object.keys(row.charged).length ||
      [...debits].some(([pool, n]) => !Object.hasOwn(row.charged, pool) || row.charged[pool] !== n)) return null;
  const pool = board.nodes.find(n => n.data.family === "constraint" && (n.data.resourceId ?? n.id) === hop.poolId);
  const capacity = row.disposition === "deferred" && hop.poolId && hop.seconds != null
    ? capacityAtStop(result, index, hop.poolId, hop.seconds) : undefined;
  const blocked = row.heldAt ?? row.rejectedAt;
  const gateId = blocked === MISSING_CLASSIFICATION ? null : blocked;
  const reviewers = gateId ? board.nodes.flatMap(n => (n.data.gates ?? [])
    .filter(g => g.id === gateId).map(g => g.reviewer?.trim() ?? "")) : [];
  const reviewer = reviewers[0] && reviewers.every(r => r === reviewers[0]) ? reviewers[0] : null;
  return {
    ordinal: index + 1, basis: row.basis, classification: row.classification, route: row.route,
    disposition: row.disposition, nodeId: hop.node.id, poolNodeId: pool?.id ?? null,
    requiredSeconds: hop.seconds ?? null, remainingSeconds: capacity?.remaining ?? null,
    chargedAtStepSeconds: row.disposition === "capacity_unknown" || hop.seconds == null ? null
      : row.disposition === "deferred" ? 0 : hop.seconds,
    chargedSeconds: toll.seconds, marginalCents: toll.marginalCents, currency: result.currency,
    gateId, reviewer, decisionOwner: path.hops[0].node.data.decisionOwner?.trim() || null,
    inputs: inputsFor(board, visited.map(h => h.node), pools, !!spec.gates?.some(g => g.id === "delivery_window")),
    receipt: { branchId: options.branchId ?? null, rev: options.rev ?? null, layer: options.layer ?? "draft",
      engineVersion: result.engineVersion, computeKey, evidenceRevision: options.evidenceRevision ?? null },
  };
}

/** A changed revision, revealed evidence packet or unsaved layer invalidates an
 * explanation even when its rounded, rendered number happens to be identical. */
export function isCurrentWitness(witness: DecisionWitness, board: PlaybackInput, context: WitnessContext): boolean {
  const current = decisionWitness(board, { ...context, ordinal: context.ordinal ?? witness.ordinal });
  return !!current && JSON.stringify(current) === JSON.stringify(witness);
}

type Totals = Pick<RoutedResult["ledger"], "completed" | "held" | "rejected" | "deferred" | "capacityUnknown">;
type Change = { ordinal: number; previousOrdinal: number; classification: RoutedCaseTrace["classification"] };
/** Parent binding from a loaded branch, not the split's pinned baseline time. */
export type WitnessLineage = {
  parent: DecisionWitness["receipt"];
  child: DecisionWitness["receipt"];
  parentId: string | null;
  parentRev: number | null;
};

function savedPair(lineage: WitnessLineage, a: Reading, b: Reading) {
  const { parent, child, parentId, parentRev } = lineage;
  const matches = (receipt: DecisionWitness["receipt"], side: Reading) =>
    !!receipt.branchId && receipt.layer === "saved" && receipt.rev != null && receipt.rev >= 0 &&
    Number.isSafeInteger(receipt.rev) && receipt.computeKey === side.computeKey &&
    receipt.engineVersion === side.result.engineVersion;
  return matches(parent, a) && matches(child, b) && parent.branchId !== child.branchId &&
    parent.branchId === parentId && parent.rev === parentRev;
}
export type WitnessComparison = {
  mode: "saved_parent" | "priority_test" | "variant";
  status: "comparable" | "unpaired" | "unknown";
  reasons: string[];
  before: Totals | null;
  after: Totals | null;
  sameCompletions: boolean | null;
  gained: Change[];
  lost: Change[];
};

function totals(reading: Reading | null): Totals | null {
  if (!reading) return null;
  const { completed, held, rejected, deferred, capacityUnknown } = reading.result.ledger;
  return { completed, held, rejected, deferred, capacityUnknown };
}
function terms(board: PlaybackInput, reading: Reading) {
  return {
    name: "Route", requestedUnits: reading.spec.requestedUnits, projection: { result: reading.result },
    ...contractTermsOf(board.nodes, reading.result.currency),
  };
}
function releaseRules({ spec }: Reading, board: PlaybackInput) {
  // Source labels are not authority. A differing role, condition, active gate
  // or placement precludes a like-for-like lift claim, even at equal counts.
  const declared = board.nodes.flatMap(n => (n.data.gates ?? []).map(g =>
    JSON.stringify([g.id, g.reviewer ?? null, g.condition ?? null]))).sort();
  return JSON.stringify([spec.hold ?? null, spec.requiredGates, spec.gates?.map(g => [g.id, g.state]),
    spec.missing?.disposition ?? null, declared]);
}

/** Compare two actual boards. A pinned old-route counterfactual is never a
 * saved parent. Only an explicit aggregate priority exercise can pair modeled
 * occurrences across orders; observed ID and order remain strictly immutable. */
export function compareWitnesses(
  before: PlaybackInput, after: PlaybackInput, mode: WitnessComparison["mode"] = "variant",
  lineage?: WitnessLineage,
): WitnessComparison {
  const a = reading(before), b = reading(after);
  const base = { mode, before: totals(a), after: totals(b), gained: [], lost: [], sameCompletions: null };
  const stop = (status: "unknown" | "unpaired", reason: string): WitnessComparison =>
    ({ ...base, status, reasons: [reason] });
  if (!a || !b) return stop("unknown", "Both current routed projections are needed.");
  if (mode === "saved_parent" && (!lineage || !savedPair(lineage, a, b)))
    return stop("unpaired", "The saved parent revision is missing or stale. A pinned time is not a saved parent.");
  const label = (board: PlaybackInput) => normalizeTerm(board.nodes.find(n => n.data.family === "demand")?.data.unitLabel);
  if (!compareEligibility(terms(before, a), terms(after, b)).comparable || label(before) !== label(after))
    return stop("unpaired", "Different workload, currency, payer or buyer contract.");
  const observed = Array.isArray(a.spec.cases);
  if (observed !== Array.isArray(b.spec.cases) ||
      (a.spec.order !== b.spec.order && (observed || mode !== "priority_test")))
    return stop("unpaired", "Case basis or arrival order changed.");
  if (releaseRules(a, before) !== releaseRules(b, after))
    return stop("unpaired", "Approval requirements or release eligibility changed.");
  if (!a.result.ledger.completedKnown || !b.result.ledger.completedKnown)
    return stop("unknown", "Capacity or a preceding claim is unresolved.");
  const identity = (rows: RoutedCaseTrace[]) => {
    const counts = { standard: 0, exception: 0, missing: 0 };
    return rows.map(row => observed ? row.id : row.classification + ":" + (++counts[row.classification]));
  };
  const old = a.result.trace, next = b.result.trace;
  const previous = new Map(identity(old).map((key, i) => [key, i]));
  const keys = identity(next);
  const gained: Change[] = [], lost: Change[] = [];
  if (previous.size !== old.length || new Set(keys).size !== next.length)
    return stop("unpaired", "A case identity is ambiguous.");
  for (let i = 0; i < next.length; i++) {
    const j = previous.get(keys[i]);
    const row = next[i];
    if (j == null || (observed && i !== j) || old[j].classification !== row.classification)
      return stop("unpaired", "Case identity, classification or order changed.");
    const prev = old[j].disposition;
    if (prev === row.disposition) continue;
    const change = { ordinal: i + 1, previousOrdinal: j + 1, classification: row.classification };
    if (row.disposition === "completed") gained.push(change);
    if (prev === "completed") lost.push(change);
  }
  const sameCompletions = !gained.length && !lost.length;
  const displaced = !!gained.length && !!lost.length;
  const unresolved = [a, b].some(side => side.result.ledger.held || side.result.ledger.rejected);
  return { ...base, gained, lost, sameCompletions, status: displaced || unresolved ? "unpaired" : "comparable",
    reasons: displaced ? ["Different cases completed. Show displacement, not savings."]
      : unresolved ? ["A release gate stopped cases. Do not claim a winner."] : [] };
}
