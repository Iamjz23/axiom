import {
  compareSides,
  compareEligibility,
  deltaCents,
  sideOf,
  type CompareSide,
} from "./compare";
import {
  verdictState,
  type DisputedItem,
  type VerdictState,
} from "./counterfactual";
import { exactInteger } from "./comparisonBoundary";
import { graphDiff, type AssumptionChange, type GraphDiff } from "./diff";
import { formatMinutes, formatMoney, pluralUnit, unitNoun } from "./format";
import { hasDecisionCard } from "./routedProjection";
import type { RoutedRunOutput } from "./routedRun";
import { countCrossing, type RoutedComparison } from "./routedComparison";
import type { RoutedSummary } from "./routedSummary";
import {
  sweepOf,
  type Preference,
  type SweepInput,
  type SweepPoint,
  type SweepResult,
} from "./sweep";
import type { BoardEdge, BoardNode } from "./types";

/**
 * W5c.1 / W5c.3 — the counterfactual card (UX-05).
 *
 * One trial, one model: the verdict state and everything the card has to state
 * beside it (the decisive pool, the work the trial displaces, the denominator it
 * is counted over and the first value where the answer reverses), the clickable
 * flip points with the two neighbouring values, and the assumptions the trial
 * changed. Nothing here saves anything; the panel applies a flip through the
 * graph store's own undoable actions.
 *
 * The serial path reuses `verdictState` and `compareSides`; a routed week is
 * evaluated through the same `evaluateRoutedRun` the freeze uses, so the card
 * cannot report a verdict the recorded run would not.
 */

export type SideInput = {
  name: string;
  nodes: BoardNode[];
  edges: BoardEdge[];
  requestedUnits: number;
};

export type FlipWinner = "baseline" | "candidate" | "equal" | "unknown";

export type FlipPoint = {
  /** The value where the answer changes. */
  value: number;
  /** The last decided value on the other side of the flip. */
  previous: number;
  before: FlipWinner;
  after: FlipWinner;
  /** Values between the two neighbours that had no answer. */
  gap: number[];
  /** One sentence naming the input and both neighbours. */
  sentence: string;
  previousText: string;
  valueText: string;
};

export type FlipInputKind =
  | "requestedUnits"
  | "exceptions"
  | "availableMinutes"
  | "activeMinutes";

export type FlipInput = {
  kind: FlipInputKind;
  /** "Requested units on Shelf-label orders". */
  label: string;
  unit: string;
  nodeId: string | null;
  nodeTitle: string | null;
  /** For an exception flip: the split whose two arms the value moves. */
  splitId: string | null;
  /** For an exception flip: standard + exception must add up to this. */
  totalUnits: number | null;
};

export type TotalsRow = {
  label: string;
  baseline: string;
  candidate: string;
  delta: string | null;
};

export type CounterfactualModel = {
  baselineName: string;
  candidateName: string;
  state: VerdictState;
  /** The pool the comparison actually binds on, or an empty string. */
  decisivePool: string;
  decisivePoolText: string;
  /** What the trial moves: step times, routes and pool loads. */
  displaced: string[];
  /** What the numbers are counted over. */
  denominator: string;
  firstReversal: string;
  /** A surviving verdict whose first reversal is known: a conditional answer. */
  conditional: string | null;
  flips: FlipPoint[];
  flipInput: FlipInput;
  assumptions: AssumptionChange[];
  diff: GraphDiff;
  totals: TotalsRow[];
  overflow: string | null;
  /** The comparison basis ("minutes at the same completions", "throughput"). */
  basis: string | null;
  revision: number;
  generation: string;
  routed: boolean;
  tested: { from: number; to: number; unit: string } | null;
};

export type CounterfactualInput = {
  baseline: SideInput;
  candidate: SideInput;
  revision: number;
  generation: string;
  /** The routed evaluation, when the candidate has a split. */
  routed?: RoutedRunOutput | null;
  routedSummary?: RoutedSummary | null;
  /** Explicit what-if for the flip buttons only. Never substitute it for observed totals. */
  routedScenario?: RoutedComparison | null;
  paused?: { left?: boolean; right?: boolean };
  /** The input the flip points sweep. Default: exceptions on a routed week, else requested units. */
  sweepKind?: FlipInputKind;
  /** The process card an active-minutes sweep means, when one was chosen. */
  sweepNodeId?: string;
  sweepFrom?: number;
  sweepTo?: number;
  diff?: GraphDiff;
};

const BRANCH_AUTHOR = "the branch author";

const minutesOf = (seconds: number): number => Math.round((seconds / 60) * 10) / 10;

function minuteText(seconds: number | null | undefined): string {
  return typeof seconds === "number" && Number.isFinite(seconds)
    ? `${minutesOf(seconds)} min`
    : "unknown";
}

function titleOf(node: BoardNode | undefined, fallback: string): string {
  const title = node?.data.title;
  return typeof title === "string" && title.trim() ? title : fallback;
}

function winnerOf(preference: Preference): FlipWinner {
  if (preference === "left") return "baseline";
  if (preference === "right") return "candidate";
  if (preference === "equal") return "equal";
  return "unknown";
}

function winnerWord(winner: FlipWinner, names: { baseline: string; candidate: string }): string {
  if (winner === "baseline") return `${names.baseline} wins`;
  if (winner === "candidate") return `${names.candidate} wins`;
  if (winner === "equal") return "a tie";
  return "no answer";
}

function makeFlip(input: {
  value: number;
  previous: number;
  before: FlipWinner;
  after: FlipWinner;
  gap: number[];
  label: string;
  unit: string;
  names: { baseline: string; candidate: string };
}): FlipPoint {
  const valueText = `${input.value} ${input.unit}`;
  const previousText = `${input.previous} ${input.unit}`;
  const gap =
    input.gap.length === 0
      ? ""
      : ` (values ${input.gap[0]}–${input.gap[input.gap.length - 1]} are unknown, so the precise flip is unknown)`;
  return {
    value: input.value,
    previous: input.previous,
    before: input.before,
    after: input.after,
    gap: input.gap,
    previousText,
    valueText,
    sentence:
      `${input.label}: ${winnerWord(input.before, input.names)} at ${previousText}; ` +
      `${winnerWord(input.after, input.names)} at ${valueText}${gap}.`,
  };
}

type DecidedPoint = { value: number; preference: "left" | "right" | "equal" };

/**
 * Every value where the answer changed, including a change to or from a tie. A
 * tie is an answer ("this redesign ties at four"); only unknown and ineligible
 * values are gaps, and a flip across a gap names both decided neighbours.
 */
export function flipPointsFromPoints(input: {
  points: Array<{ value: number; preference: Preference }>;
  label: string;
  unit: string;
  names: { baseline: string; candidate: string };
}): FlipPoint[] {
  const flips: FlipPoint[] = [];
  let previous: DecidedPoint | null = null;
  let gap: number[] = [];
  for (const point of input.points) {
    if (point.preference === "unknown" || point.preference === "ineligible") {
      gap.push(point.value);
      continue;
    }
    const decided: "left" | "right" | "equal" =
      point.preference === "left" ? "left" : point.preference === "right" ? "right" : "equal";
    if (previous && decided !== previous.preference) {
      flips.push(
        makeFlip({
          value: point.value,
          previous: previous.value,
          before: winnerOf(previous.preference),
          after: winnerOf(decided),
          gap: [...gap],
          label: input.label,
          unit: input.unit,
          names: input.names,
        }),
      );
    }
    previous = { value: point.value, preference: decided };
    gap = [];
  }
  return flips;
}

/** The flips in one serial sweep. */
export function flipPointsForSweep(
  result: SweepResult,
  input: FlipInput,
  names: { baseline: string; candidate: string },
): FlipPoint[] {
  return flipPointsFromPoints({
    points: result.points.map((point: SweepPoint) => ({
      value: point.value,
      preference: point.preference,
    })),
    label: input.label,
    unit: input.unit,
    names,
  });
}

/**
 * The flips in a routed sweep: each exception count the solver ran, read in the
 * comparison's own vocabulary (ahead / tie / behind / unknown).
 */
export function routedFlipPoints(
  rows: Array<{ exceptions: number; verdict: string }>,
  input: FlipInput,
  names: { baseline: string; candidate: string },
): FlipPoint[] {
  const preference = (verdict: string): Preference =>
    verdict === "ahead"
      ? "right"
      : verdict === "behind"
        ? "left"
        : verdict === "tie"
          ? "equal"
          : "unknown";
  return flipPointsFromPoints({
    points: rows.map((row) => ({ value: row.exceptions, preference: preference(row.verdict) })),
    label: input.label,
    unit: input.unit,
    names,
  });
}

function poolNodeId(node: BoardNode): string {
  return node.data.resourceId ?? node.id;
}

function constraintFor(nodes: BoardNode[], poolId: string): BoardNode | undefined {
  return nodes.find(
    (node) => node.data.family === "constraint" && poolNodeId(node) === poolId,
  );
}

function demandFor(nodes: BoardNode[]): BoardNode | undefined {
  return nodes.find((node) => node.data.family === "demand");
}

/**
 * The input the panel's flip list sweeps. `options.nodeId` names the process
 * card or pool card the operator chose; the default is the decisive pool or the
 * longest step.
 */
export function flipInputFor(
  kind: FlipInputKind,
  input: {
    baseline: SideInput;
    candidate: SideInput;
    decisivePool: string;
  },
  options: { nodeId?: string } = {},
): FlipInput {
  const candidate = input.candidate;
  const demand = demandFor(candidate.nodes);
  const unit = pluralUnit(unitNoun(demand?.data.unitLabel));
  if (kind === "exceptions") {
    const split = candidate.nodes.find((node) => node.data.family === "decision");
    return {
      kind,
      label: `Exception mix on “${titleOf(split, "the split")}”`,
      unit: "exceptions",
      nodeId: split?.id ?? null,
      nodeTitle: split ? titleOf(split, split.id) : null,
      splitId: split?.id ?? null,
      totalUnits: candidate.requestedUnits,
    };
  }
  if (kind === "availableMinutes") {
    const pool =
      constraintFor(candidate.nodes, input.decisivePool) ??
      candidate.nodes.find((node) => node.data.family === "constraint");
    return {
      kind,
      label: `Available minutes on “${titleOf(pool, "the pool")}”`,
      unit: "minutes available",
      nodeId: pool?.id ?? null,
      nodeTitle: pool ? titleOf(pool, pool.id) : null,
      splitId: null,
      totalUnits: null,
    };
  }
  if (kind === "activeMinutes") {
    const process =
      candidate.nodes.find((node) => node.id === options.nodeId && node.data.family === "process") ??
      candidate.nodes.find(
        (node) =>
          node.data.family === "process" &&
          typeof node.data.activeSeconds === "number",
      ) ??
      candidate.nodes.find((node) => node.data.family === "process");
    return {
      kind,
      label: `Active minutes per case on “${titleOf(process, "the step")}”`,
      unit: "minutes per case",
      nodeId: process?.id ?? null,
      nodeTitle: process ? titleOf(process, process.id) : null,
      splitId: null,
      totalUnits: null,
    };
  }
  return {
    kind: "requestedUnits",
    label: `Requested units on “${titleOf(demand, "the demand card")}”`,
    unit,
    nodeId: demand?.id ?? null,
    nodeTitle: demand ? titleOf(demand, demand.id) : null,
    splitId: null,
    totalUnits: null,
  };
}

/** The default serial sweep range: ten either side of the value on screen. */
export function sweepBoundsFor(
  input: FlipInput,
  candidate: SideInput,
): { from: number; to: number } {
  if (input.kind === "exceptions") {
    return { from: 0, to: input.totalUnits ?? candidate.requestedUnits };
  }
  const node = input.nodeId
    ? candidate.nodes.find((candidateNode) => candidateNode.id === input.nodeId)
    : undefined;
  const current =
    input.kind === "requestedUnits"
      ? candidate.requestedUnits
      : input.kind === "availableMinutes"
        ? typeof node?.data.availableSeconds === "number"
          ? minutesOf(node.data.availableSeconds)
          : 60
        : typeof node?.data.activeSeconds === "number"
          ? minutesOf(node.data.activeSeconds)
          : 10;
  const value = Math.max(0, Math.round(current));
  return {
    from: Math.max(0, value - 10),
    to: Math.min(input.kind === "requestedUnits" ? 10_000 : 1_000_000, value + 10),
  };
}

function disputedOn(
  side: CompareSide,
  which: "left" | "right",
): DisputedItem[] {
  const out: DisputedItem[] = [];
  for (const node of side.nodes) {
    if (node.data.family === "evidence" && node.data.review === "contradicted") {
      out.push({ side: which, nodeId: node.id, title: titleOf(node, node.id) });
    }
    for (const [field, provenance] of Object.entries(node.data.provenance ?? {})) {
      if (provenance === "disputed") {
        out.push({ side: which, nodeId: node.id, title: titleOf(node, node.id), field });
      }
    }
  }
  return out;
}

function buyerThresholdUnknown(side: CompareSide): boolean {
  if (side.buyerMaxDays !== null) return false;
  const gateOnCard = side.nodes.some((node) =>
    (node.data.gates ?? []).some((gate) => gate.id === "delivery_window"),
  );
  return side.promisedDays !== null || gateOnCard;
}

function unpaired(reasons: string[], routed: boolean): VerdictState {
  return {
    state: "unpaired", leader: "undetermined", wins: [], loses: [],
    message: "The revisions answer different questions. No winner or change is claimed." +
      (routed ? " The pinned route is a control for the trial, not the saved parent." : ""),
    smallestMissingMeasurement: null, owner: null, reasons,
  };
}

/**
 * The routed verdict in the same case vocabulary. The serial projection
 * cannot read a split, so `verdictState` would call a routed week "incomplete";
 * this reads the routed run instead, and keeps the same precedence: paused,
 * disputed evidence, unknown buyer threshold, incomparable, tie, comparable.
 */
function routedVerdictState(input: {
  baseline: CompareSide;
  candidate: CompareSide;
  routed: RoutedRunOutput;
  paused?: { left?: boolean; right?: boolean };
}): VerdictState {
  const { baseline, candidate, routed } = input;
  const paused = verdictState({
    left: baseline,
    right: candidate,
    paused: input.paused,
  });
  if (paused.state === "paused") return paused;

  const disputed = [...disputedOn(baseline, "left"), ...disputedOn(candidate, "right")];
  if (disputed.length > 0) {
    const first = disputed[0];
    const side = first.side === "left" ? baseline : candidate;
    const node = side.nodes.find((entry) => entry.id === first.nodeId);
    const demand = side.nodes.find((entry) => entry.data.family === "demand");
    return {
      state: "disputed_evidence",
      message: `${disputed.length} disputed ${disputed.length === 1 ? "item blocks" : "items block"} a verdict, starting with “${first.title}” on ${side.name}.`,
      smallestMissingMeasurement: first.field
        ? `A measured value for ${first.field} on “${first.title}” (${side.name})`
        : `A reviewer decision on the claim “${first.title}” (${side.name})`,
      owner:
        (typeof node?.data.reviewer === "string" && node.data.reviewer.trim()) ||
        (typeof node?.data.owner === "string" && node.data.owner.trim()) ||
        (typeof demand?.data.decisionOwner === "string" && demand.data.decisionOwner.trim()) ||
        "the claim reviewer",
      reasons: disputed.map(
        (item) =>
          `“${item.title}”${item.field ? ` (${item.field})` : ""} is disputed on ${item.side === "left" ? baseline.name : candidate.name}.`,
      ),
      disputed,
    };
  }

  const unknownBuyer = ([baseline, candidate] as CompareSide[]).filter(buyerThresholdUnknown);
  if (unknownBuyer.length > 0) {
    const side = unknownBuyer[0];
    const demand = side.nodes.find((node) => node.data.family === "demand");
    return {
      state: "unknown_buyer_threshold",
      message: `The buyer's latest acceptable delivery is not recorded on ${unknownBuyer.map((item) => item.name).join(" and ")}, so the delivery gate cannot pass or fail.`,
      smallestMissingMeasurement: `The buyer's maximum acceptable delivery days on ${side.name}`,
      owner:
        (typeof demand?.data.decisionOwner === "string" && demand.data.decisionOwner.trim()) ||
        "the decision owner",
      reasons: unknownBuyer.map(
        (item) =>
          `${item.name} promises ${item.promisedDays ?? "an unrecorded number of"} days against no buyer deadline.`,
      ),
    };
  }

  if (!routed.comparable) {
    const baselineComputed = routed.eligibility.baseline_kind === "routed"
      ? routed.ledgers.baseline : baseline.projection.result;
    if (baselineComputed && routed.ledgers.candidate && routed.comparison) {
      return unpaired(routed.reasons, true);
    }
    const reason = routed.reasons[0] ?? "the routed week cannot be compared.";
    return {
      state: "incomplete_graph",
      message: `${candidate.name} and ${baseline.name} cannot be compared yet: ${routed.reasons.join(" ") || reason}`,
      smallestMissingMeasurement: routed.comparison
        ? reason
        : `A split on “${candidate.name}” with a recorded old-route time per case`,
      owner: BRANCH_AUTHOR,
      reasons: routed.reasons.length > 0 ? routed.reasons : [reason],
    };
  }

  const message = "Trial vs pinned route, not the saved parent. " + routed.verdict_reason;
  if (routed.verdict === "tie") {
    return {
      state: "tie",
      message,
      smallestMissingMeasurement: null,
      owner: null,
      reasons: [],
    };
  }

  const wins: string[] = [];
  const loses: string[] = [];
  // Measure signs in engine units. A difference of one second may display as
  // zero minutes; formatted rows are not evidence for a verdict.
  const old = routed.ledgers.old_route, now = routed.ledgers.candidate?.ledger;
  if (old && now && routed.comparison) {
    if (routed.comparison.basis !== "unknown" && now.completed !== old.completed) {
      (now.completed > old.completed ? wins : loses).push("released cases");
    }
    if (routed.comparison.basis === "minutes_at_same_completions") {
      const before = new Map(old.pools.map(pool => [pool.id, pool.usedSeconds]));
      const after = new Map(now.pools.map(pool => [pool.id, pool.usedSeconds]));
      for (const id of new Set([...before.keys(), ...after.keys()])) {
        const change = (after.get(id) ?? 0) - (before.get(id) ?? 0);
        if (change) (change < 0 ? wins : loses).push(id + " minutes");
      }
    }
    const a = exactInteger(old.contributionCents), b = exactInteger(now.contributionCents);
    if (old.contributionKnown && now.contributionKnown && a !== null && b !== null && a !== b) {
      (b > a ? wins : loses).push("weekly contribution");
    }
  }
  return {
    state: "comparable",
    message,
    smallestMissingMeasurement: null,
    owner: null,
    reasons: routed.comparison ? [routed.comparison.basis_text] : [],
    wins,
    loses,
    leader:
      routed.verdict === "left"
        ? "left"
        : routed.verdict === "right"
          ? "right"
          : routed.verdict === "tradeoff"
            ? "tradeoff"
            : "undetermined",
  };
}

/** The pool a serial projection binds on: a blocked pool, else the fullest. */
export function bindingPoolOf(
  side: CompareSide,
  summary: RoutedSummary | null,
): { id: string; text: string } {
  if (summary) {
    const id = summary.bottleneck.split(" ")[0] ?? "";
    const pool = summary.pools.find((entry) => entry.id === id);
    return {
      id,
      text: pool
        ? `${pool.id} · ${pool.state} · ${pool.usedMinutes} of ${pool.availableMinutes ?? "unknown"} min`
        : summary.bottleneck,
    };
  }
  // sideOf already compared the exact utilization ratios before presentation.
  const binding = side.poolLoads.find(pool => pool.id === side.bindingPool);
  if (!binding) return { id: "", text: "No pool is on this route yet." };
  return {
    id: binding.id,
    text: `${binding.id} · ${binding.state} · ${binding.usedMinutes ?? "unknown"} of ${binding.availableMinutes ?? "unknown"} min`,
  };
}

function displacedWork(
  before: CompareSide,
  after: CompareSide,
  diff: GraphDiff,
  summary: RoutedSummary | null,
): string[] {
  const lines: string[] = [];
  const beforeById = new Map(before.nodes.map((node) => [node.id, node]));
  const afterById = new Map(after.nodes.map((node) => [node.id, node]));
  for (const change of diff.nodes.changed) {
    const from = beforeById.get(change.id);
    const to = afterById.get(change.id);
    if (!from || !to) continue;
    const title = titleOf(to, change.id);
    if (
      typeof from.data.activeSeconds === "number" &&
      typeof to.data.activeSeconds === "number" &&
      from.data.activeSeconds !== to.data.activeSeconds
    ) {
      lines.push(`${title}: ${minuteText(from.data.activeSeconds)} → ${minuteText(to.data.activeSeconds)} per case`);
    }
    if ((from.data.resourceId ?? "") !== (to.data.resourceId ?? "")) {
      lines.push(
        `${title} moves from ${from.data.resourceId ?? "no pool"} to ${to.data.resourceId ?? "no pool"}`,
      );
    }
    if (
      typeof from.data.standardCases === "number" &&
      typeof to.data.standardCases === "number" &&
      (from.data.standardCases !== to.data.standardCases ||
        from.data.exceptionCases !== to.data.exceptionCases)
    ) {
      lines.push(
        `${title}: ${from.data.standardCases} standard + ${from.data.exceptionCases ?? "unknown"} exception → ` +
          `${to.data.standardCases} standard + ${to.data.exceptionCases ?? "unknown"} exception`,
      );
    }
  }
  for (const ref of diff.nodes.added) {
    const node = afterById.get(ref.id);
    if (node?.data.family === "process" && typeof node.data.activeSeconds === "number") {
      lines.push(
        `${ref.title} adds ${minuteText(node.data.activeSeconds)} per case on ${node.data.resourceId ?? "no pool"}`,
      );
    }
  }
  for (const ref of diff.nodes.removed) {
    const node = beforeById.get(ref.id);
    if (node?.data.family === "process" && typeof node.data.activeSeconds === "number") {
      lines.push(
        `${ref.title} leaves the route (${minuteText(node.data.activeSeconds)} per case on ${node.data.resourceId ?? "no pool"})`,
      );
    }
  }
  for (const pool of after.poolLoads) {
    const other = before.poolLoads.find((entry) => entry.id === pool.id);
    if (!other) {
      lines.push(
        `${pool.id} is a new pool: ${pool.usedMinutes ?? "unknown"} of ${pool.availableMinutes ?? "unknown"} min`,
      );
      continue;
    }
    if (pool.usedMinutes !== other.usedMinutes) {
      const changedCapacity =
        other.exceeds !== pool.exceeds
          ? pool.exceeds
            ? " (over capacity)"
            : " (fits now)"
          : "";
      lines.push(
        `${pool.id}: ${other.usedMinutes ?? "unknown"} → ${pool.usedMinutes ?? "unknown"} min / week${changedCapacity}`,
      );
    }
  }
  if (summary) {
    for (const pool of summary.pools) {
      if (pool.state === "pass") continue;
      lines.push(
        `${pool.id}: ${pool.demandMinutes} min asked of ${pool.availableMinutes ?? "unknown"} (${pool.state})`,
      );
    }
  }
  return lines.length > 0
    ? lines
    : ["No work moved: the trial changes no step time, route or pool load."];
}

function overflowOf(
  candidate: CompareSide,
  requestedUnits: number,
  summary: RoutedSummary | null,
): string | null {
  if (summary) {
    const pool =
      summary.pools.find((entry) => entry.state === "blocked") ??
      summary.pools.find((entry) => entry.state === "unknown");
    const stopper = summary.note;
    if (pool) {
      return (
        `${pool.id} asks ${pool.demandMinutes} of ${pool.availableMinutes ?? "unknown"} minutes at this mix; ` +
        `${summary.deferred} case(s) defer and ${summary.held} are held. ${stopper}`
      );
    }
    return null;
  }
  const pool = candidate.poolLoads.find((entry) => entry.exceeds);
  const failed = candidate.projection.result?.requested.failedGates ?? [];
  if (pool) {
    return (
      `${pool.id} asks ${pool.usedMinutes ?? "unknown"} of ${pool.availableMinutes ?? "unknown"} minutes; ` +
      `the engine serves ${candidate.served ?? "unknown"} of ${requestedUnits}.`
    );
  }
  if (failed.length > 0) return `The ${failed.join(", ")} gate fails at this mix; the engine serves 0.`;
  return null;
}

function totalsOf(
  baseline: CompareSide,
  candidate: CompareSide,
): { rows: TotalsRow[]; comparable: boolean } {
  const comparison = compareSides(baseline, candidate);
  return {
    comparable: comparison.comparable,
    rows: comparison.rows.map((row) => ({
      label: row.label,
      baseline: row.left,
      candidate: row.right,
      delta: row.delta,
    })),
  };
}

function routedTotals(routed: RoutedRunOutput): TotalsRow[] {
  return routed.rows.map((row) => ({
    label: row.label,
    baseline: row.left,
    candidate: row.right,
    delta: row.delta,
  }));
}

function winnerLabel(leader: VerdictState["leader"], routed: boolean): string {
  if (leader === "left") return routed ? "The pinned route is ahead." : "The baseline is ahead.";
  if (leader === "right") return "The trial is ahead.";
  if (leader === "tradeoff") return "A trade-off: neither route dominates.";
  return "No winner is claimed.";
}

export function buildCounterfactual(input: CounterfactualInput): CounterfactualModel {
  const requestedUnits = input.candidate.requestedUnits;
  const names = { baseline: input.baseline.name, candidate: input.candidate.name };
  const baseline = sideOf({
    name: input.baseline.name,
    nodes: input.baseline.nodes,
    edges: input.baseline.edges,
    requestedUnits: input.baseline.requestedUnits,
  });
  const candidate = sideOf({
    name: input.candidate.name,
    nodes: input.candidate.nodes,
    edges: input.candidate.edges,
    requestedUnits,
  });
  const routedMode = Boolean(input.routed) && hasDecisionCard(input.candidate.nodes);
  const diff =
    input.diff ??
    graphDiff(
      { nodes: input.baseline.nodes, edges: input.baseline.edges },
      { nodes: input.candidate.nodes, edges: input.candidate.edges },
    );
  const demand = demandFor(input.candidate.nodes) ?? demandFor(input.baseline.nodes);
  const unitPlural = pluralUnit(unitNoun(demand?.data.unitLabel));
  const period = (demand?.data.period ?? "").trim() || "week";
  const denominator = `${requestedUnits} ${unitPlural} / ${period} · ${candidate.currency} · ${candidate.cohort ?? "unnamed cohort"}`;
  const binding = bindingPoolOf(candidate, routedMode ? input.routedSummary ?? null : null);

  const defaultKind: FlipInputKind = routedMode ? "exceptions" : "requestedUnits";
  const flipInput = flipInputFor(
    input.sweepKind ?? defaultKind,
    {
      baseline: input.baseline,
      candidate: input.candidate,
      decisivePool: binding.id,
    },
    { nodeId: input.sweepNodeId },
  );
  const sweepInput: SweepInput =
    flipInput.kind === "availableMinutes"
      ? { kind: "availableMinutes", poolId: binding.id }
      : flipInput.kind === "activeMinutes"
        ? { kind: "activeMinutes", nodeId: flipInput.nodeId ?? "" }
        : { kind: "requestedUnits" };

  let state = routedMode && input.routed
    ? routedVerdictState({ baseline, candidate, routed: input.routed, paused: input.paused })
    : verdictState({ left: baseline, right: candidate, paused: input.paused });
  if (!routedMode && state.state === "incomplete_graph" && baseline.projection.result && candidate.projection.result) {
    const eligibility = compareEligibility(baseline, candidate);
    if (!eligibility.comparable) state = unpaired(eligibility.reasons, false);
  }
  const separate = state.state === "unpaired";
  const canSweep = state.state === "comparable" || state.state === "tie";
  let flips: FlipPoint[] = [];
  let tested: CounterfactualModel["tested"] = null;
  let firstReversal = "No value was swept, so no reversal is claimed.";
  if (routedMode && input.routed?.comparison && (canSweep || separate)) {
    const comparison = input.routedScenario ?? input.routed.comparison;
    const rows = comparison.sweep;
    if (canSweep) flips = routedFlipPoints(rows, flipInput, { ...names, baseline: "Pinned route" });
    // The AP gate can withhold a winner while its raw release count still
    // crosses the control. Keep that pair explorable, without a win label.
    const ledger = input.routed.ledgers.candidate?.ledger;
    // For an observed queue, the buttons apply a separate standard-first
    // scenario. Its crossing and control count must both come from that run.
    const stopped = input.routedScenario ? input.routedScenario.stopper != null : ledger?.held || ledger?.rejected;
    if (!flips.length && (stopped || separate) && ledger?.pools.every((p) => p.availableSeconds != null)) {
      const oldCount = input.routedScenario?.oldUnits ?? input.routed.comparison.old_units;
      const crossing = countCrossing(rows.map((row) => ({
        exceptions: row.exceptions, completed: "newCompleted" in row ? row.newCompleted : row.new_completed,
      })), oldCount);
      if (crossing) {
        const { left, right } = crossing;
        flips.push({
          value: right.exceptions, previous: left.exceptions, before: "unknown", after: "unknown", gap: [],
          valueText: right.exceptions + " exceptions", previousText: left.exceptions + " exceptions",
          sentence: "Counts only: " + left.completed + " → " + right.completed +
            " at " + left.exceptions + " to " + right.exceptions + " exceptions, against " + oldCount +
            " on the pinned route." +
            (stopped ? " Release eligibility prevents a verdict." : "") +
            (separate ? " The saved branches are unpaired." : ""),
        });
      }
    }
    tested = {
      from: comparison.coverage.from,
      to: comparison.coverage.to,
      unit: input.routedScenario
        ? "exceptions in a standard-first scenario. Applying a flip replaces the observed list on this trial; Undo restores it"
        : "exceptions",
    };
    firstReversal = (input.routedScenario ? "Standard-first scenario, not the observed queue. " : "") +
      (separate ? flips[0]?.sentence ?? "Pinned route only. No matched reversal is claimed." :
        flips.length > 0
        ? (flips[0].after === "unknown" ? "" : "First reversal: ") + flips[0].sentence + " " + comparison.reversal
        : `No reversal found between ${tested.from} and ${tested.to} exceptions. ${comparison.reversal}`);
  } else if (!routedMode && canSweep) {
    const bounds = {
      from: input.sweepFrom ?? sweepBoundsFor(flipInput, input.candidate).from,
      to: input.sweepTo ?? sweepBoundsFor(flipInput, input.candidate).to,
    };
    const sweep: SweepResult = sweepOf({
      left: {
        name: input.baseline.name,
        nodes: input.baseline.nodes,
        edges: input.baseline.edges,
        requestedUnits: input.baseline.requestedUnits,
      },
      right: {
        name: input.candidate.name,
        nodes: input.candidate.nodes,
        edges: input.candidate.edges,
        requestedUnits,
      },
      sweep: sweepInput,
      from: bounds.from,
      to: bounds.to,
      metric: "served",
      // A requested-volume sweep reads both sides at the same volume; every other
      // input moves the trial only and leaves the baseline's own value in place.
      scope: sweepInput.kind === "requestedUnits" ? "both" : "right",
    });
    flips = flipPointsForSweep(sweep, flipInput, names);
    tested = { from: sweep.from, to: sweep.to, unit: sweep.unit };
    firstReversal =
      flips.length > 0
        ? `First reversal: ${flips[0].sentence}`
        : sweep.points.length > 0
          ? `No reversal between ${sweep.from} and ${sweep.to} ${sweep.unit}; the verdict holds.`
          : sweep.limits[0] ?? "No value was swept, so no reversal is claimed.";
  } else if (routedMode) {
    firstReversal = "The split records no comparable sweep yet, so no reversal is claimed.";
  }

  const totals = routedMode && input.routed ? routedTotals(input.routed) : totalsOf(baseline, candidate).rows;
  const conditional =
    !input.routedScenario && state.state === "comparable" && state.leader !== "undetermined" &&
    flips.length > 0 && flips[0].after !== "unknown"
      ? `Conditional: ${winnerLabel(state.leader, routedMode)} It holds at the saved mix; the first reversal is ${flips[0].previousText} → ${flips[0].valueText}.`
      : null;

  return {
    baselineName: input.baseline.name,
    candidateName: input.candidate.name,
    state,
    decisivePool: binding.id,
    decisivePoolText: binding.text,
    displaced: displacedWork(baseline, candidate, diff, routedMode ? input.routedSummary ?? null : null),
    denominator,
    firstReversal,
    conditional,
    flips,
    flipInput,
    assumptions: diff.changedAssumptions,
    diff,
    totals,
    overflow: overflowOf(candidate, requestedUnits, routedMode ? input.routedSummary ?? null : null),
    basis: routedMode && input.routed?.comparison ? input.routed.comparison.basis : null,
    revision: input.revision,
    generation: input.generation,
    routed: routedMode,
    tested,
  };
}

/** Format an assumption's before/after for the changed-assumptions list. */
export function assumptionText(change: AssumptionChange, currency: string): string {
  const value = (raw: unknown): string => {
    if (raw === null || raw === undefined || raw === "") return "unknown";
    if (typeof raw === "number") {
      if (change.field === "activeSeconds" || change.field === "setupSeconds" || change.field === "availableSeconds") {
        return `${minutesOf(raw)} min`;
      }
      if (change.field.endsWith("Cents")) return formatMoney(raw, currency);
      return String(raw);
    }
    return String(raw);
  };
  const field = change.field
    .replace("activeSeconds", "active time")
    .replace("setupSeconds", "setup time")
    .replace("availableSeconds", "available minutes")
    .replace("standardCases", "standard cases")
    .replace("exceptionCases", "exception cases")
    .replace("fixedWeeklyCents", "fixed cost")
    .replace("unitPriceCents", "price")
    .replace("unitCents", "materials")
    .replace("rateCentsPerHour", "rate");
  return `${change.title} · ${field}: ${value(change.before)} → ${value(change.after)} (${change.kind})`;
}

export { deltaCents, formatMinutes };
