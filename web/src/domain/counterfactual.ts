import { compareEligibility, dominance, type CompareSide, type Dominance } from "./compare";
import type { BoardNode } from "./types";

export function flipSplitCases(
  total: number,
  missing: number,
  exceptions: number,
): { standardCases: number; exceptionCases: number } {
  return {
    standardCases: Math.max(0, total - missing - exceptions),
    exceptionCases: exceptions,
  };
}

/**
 * The verdict state of a "try on a branch" comparison (UX-05). A comparison can
 * fail to give an answer in several different ways, and each one needs its own
 * truthful sentence and its own next measurement. This module derives the state
 * from the existing compare types; it computes nothing the compare module does
 * not already say, except which side wins or loses each measure.
 *
 * `left` is the baseline and `right` is the alternative being tried.
 */

export type VerdictStateName =
  | "paused"
  | "tie"
  | "disputed_evidence"
  | "incomplete_graph"
  | "unknown_buyer_threshold"
  | "comparable";

export type VerdictInput = {
  left: CompareSide;
  right: CompareSide;
  /** A branch whose candidate is parked or paused is not compared. */
  paused?: { left?: boolean; right?: boolean };
  /**
   * Evidence card ids whose reviewer decision gates the verdict. When given and
   * not empty, only these claims can make the evidence disputed.
   */
  decisiveClaimIds?: string[];
  /** The dominance result, when the caller already has it. */
  dominance?: Dominance;
};

export type DisputedItem = {
  side: "left" | "right";
  nodeId: string;
  title: string;
  /** Set when a field, not a claim card, is marked disputed. */
  field?: string;
};

export type VerdictState = {
  state: VerdictStateName;
  /** One sentence that says what is and is not known. */
  message: string;
  /** The one measurement that would move this state forward, when there is one. */
  smallestMissingMeasurement: string | null;
  /** Who can supply it, when the graph says. */
  owner: string | null;
  reasons: string[];
  /** Sides named by a `paused` state. */
  pausedSides?: Array<"left" | "right">;
  disputed?: DisputedItem[];
  /** Measures where the alternative is better, when the state is `comparable`. */
  wins?: string[];
  /** Measures where the alternative is worse, when the state is `comparable`. */
  loses?: string[];
  /** Who leads, when the state is `comparable`. */
  leader?: "left" | "right" | "tradeoff" | "undetermined";
};

const BRANCH_AUTHOR = "the branch author";

function titleOf(node: BoardNode): string {
  const title = node.data.title;
  return typeof title === "string" && title.trim() ? title : node.id;
}

function text(value: unknown): string | null {
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

const isNumber = (value: unknown): value is number =>
  typeof value === "number" && Number.isFinite(value);

/** The first unresolved input, in the order the decision driver names them. */
function firstUnknownInput(side: CompareSide): { measurement: string; owner: string | null } | null {
  const nodes = side.nodes;
  const demand = nodes.find((node) => node.data.family === "demand");
  for (const node of nodes) {
    if (node.data.family === "process" && !isNumber(node.data.activeSeconds)) {
      return {
        measurement: `Active time per case for “${titleOf(node)}” on ${side.name}`,
        owner: text(node.data.owner) ?? text(node.data.actor),
      };
    }
  }
  for (const node of nodes) {
    if (node.data.family === "constraint" && !isNumber(node.data.availableSeconds)) {
      const pool = node.data.resourceId ?? node.id;
      const user = nodes.find((candidate) => candidate.data.family === "process" && candidate.data.resourceId === pool);
      return {
        measurement: `Available minutes in the ${pool} pool on ${side.name}`,
        owner: text(user?.data.owner) ?? text(user?.data.actor),
      };
    }
  }
  for (const node of nodes) {
    for (const gate of node.data.gates ?? []) {
      if (gate.state === "unknown") {
        return {
          measurement: `The ${gate.id} approval on ${side.name}`,
          owner: text(gate.reviewer) ?? text(node.data.owner),
        };
      }
    }
  }
  if (demand && !isNumber(demand.data.unitPriceCents)) {
    return {
      measurement: `Selling price per unit on ${side.name}`,
      owner: text(demand.data.decisionOwner),
    };
  }
  return null;
}

/** What a structural diagnostic needs, in the words of the smallest fix. */
function structuralNeed(side: CompareSide): { measurement: string; reason: string } {
  const diagnostic = side.projection.diagnostics.find((item) => item.severity === "error");
  const reason = diagnostic?.message ?? `${side.name} has no computable route.`;
  switch (diagnostic?.code) {
    case "missing_demand":
      return { measurement: `A demand card with a requested volume on ${side.name}`, reason };
    case "missing_economics":
      return { measurement: `An outcome card naming who pays on ${side.name}`, reason };
    case "missing_resource":
      return { measurement: `A capacity card with the pool's available minutes on ${side.name}`, reason };
    case "topology":
      return { measurement: `One unbroken volume path from demand to outcome on ${side.name}`, reason };
    case "batch_size":
      return { measurement: `A whole batch size above zero on ${side.name}`, reason };
    case "unassigned_pool":
    case "resource_mismatch":
      return { measurement: `Which capacity pool the step draws from on ${side.name}`, reason };
    default:
      return { measurement: `A computable route on ${side.name}`, reason };
  }
}

function buyerThresholdUnknown(side: CompareSide): boolean {
  if (side.buyerMaxDays !== null) return false;
  const gateOnCard = side.nodes.some((node) =>
    (node.data.gates ?? []).some((gate) => gate.id === "delivery_window"),
  );
  return side.promisedDays !== null || gateOnCard;
}

function disputedOn(
  side: CompareSide,
  which: "left" | "right",
  decisive: Set<string> | null,
): DisputedItem[] {
  const out: DisputedItem[] = [];
  for (const node of side.nodes) {
    if (node.data.family === "evidence" && node.data.review === "contradicted") {
      if (decisive === null || decisive.has(node.id)) {
        out.push({ side: which, nodeId: node.id, title: titleOf(node) });
      }
    }
    for (const [field, provenance] of Object.entries(node.data.provenance ?? {})) {
      if (provenance === "disputed") out.push({ side: which, nodeId: node.id, title: titleOf(node), field });
    }
  }
  return out;
}

function measuresOf(left: CompareSide, right: CompareSide) {
  const number = (value: string | null): number | null => {
    if (value === null) return null;
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : null;
  };
  const anyPromise =
    left.promisedDays !== null || right.promisedDays !== null || left.buyerMaxDays !== null || right.buyerMaxDays !== null;
  return [
    { name: "served units", left: left.served, right: right.served, higher: true },
    { name: "weekly contribution", left: number(left.contributionCents), right: number(right.contributionCents), higher: true },
    { name: "operator minutes", left: number(left.minutesTicks), right: number(right.minutesTicks), higher: false },
    ...(anyPromise
      ? [{ name: "promise days", left: left.promisedDays, right: right.promisedDays, higher: false }]
      : []),
  ];
}

export function verdictState(input: VerdictInput): VerdictState {
  const { left, right } = input;

  // 1. A paused branch is not compared at all.
  const pausedSides: Array<"left" | "right"> = [];
  if (input.paused?.left) pausedSides.push("left");
  if (input.paused?.right) pausedSides.push("right");
  if (pausedSides.length > 0) {
    const names = pausedSides.map((side) => (side === "left" ? left.name : right.name));
    return {
      state: "paused",
      message: `${names.join(" and ")} ${names.length === 1 ? "is" : "are"} paused; a paused branch is not compared.`,
      smallestMissingMeasurement: null,
      owner: null,
      reasons: [],
      pausedSides,
    };
  }

  // 2. A side that cannot compute has no numbers to compare.
  const broken = ([left, right] as CompareSide[]).filter((side) => !side.projection.result);
  if (broken.length > 0) {
    const needs = broken.map(structuralNeed);
    return {
      state: "incomplete_graph",
      message: `${broken.map((side) => side.name).join(" and ")} cannot compute a result yet, so there is nothing to compare.`,
      smallestMissingMeasurement: needs[0].measurement,
      owner: BRANCH_AUTHOR,
      reasons: needs.map((need) => need.reason),
    };
  }

  // 3. Evidence that contradicts the case blocks a verdict built on it.
  const decisive = input.decisiveClaimIds && input.decisiveClaimIds.length > 0 ? new Set(input.decisiveClaimIds) : null;
  const disputed = [...disputedOn(left, "left", decisive), ...disputedOn(right, "right", decisive)];
  if (disputed.length > 0) {
    const first = disputed[0];
    const sideName = first.side === "left" ? left.name : right.name;
    const node = (first.side === "left" ? left : right).nodes.find((candidate) => candidate.id === first.nodeId);
    const demand = (first.side === "left" ? left : right).nodes.find((candidate) => candidate.data.family === "demand");
    return {
      state: "disputed_evidence",
      message: `${disputed.length} disputed ${disputed.length === 1 ? "item blocks" : "items block"} a verdict, starting with “${first.title}” on ${sideName}.`,
      smallestMissingMeasurement: first.field
        ? `A measured value for ${first.field} on “${first.title}” (${sideName})`
        : `A reviewer decision on the claim “${first.title}” (${sideName})`,
      owner:
        text(node?.data.reviewer) ?? text(node?.data.owner) ?? text(demand?.data.decisionOwner) ?? "the claim reviewer",
      reasons: disputed.map((item) => `“${item.title}”${item.field ? ` (${item.field})` : ""} is disputed on ${item.side === "left" ? left.name : right.name}.`),
      disputed,
    };
  }

  // 4. A promise with no buyer deadline cannot pass or fail its gate.
  const unknownBuyer = ([left, right] as CompareSide[]).filter(buyerThresholdUnknown);
  if (unknownBuyer.length > 0) {
    const side = unknownBuyer[0];
    const demand = side.nodes.find((node) => node.data.family === "demand");
    return {
      state: "unknown_buyer_threshold",
      message: `The buyer's latest acceptable delivery is not recorded on ${unknownBuyer.map((item) => item.name).join(" and ")}, so the delivery gate cannot pass or fail.`,
      smallestMissingMeasurement: `The buyer's maximum acceptable delivery days on ${side.name}`,
      owner: text(demand?.data.decisionOwner) ?? "the decision owner",
      reasons: unknownBuyer.map((item) => `${item.name} promises ${item.promisedDays ?? "an unrecorded number of"} days against no buyer deadline.`),
    };
  }

  // 5. The two branches must describe the same case before they are compared.
  const eligibility = compareEligibility(left, right);
  if (!eligibility.comparable) {
    return {
      state: "incomplete_graph",
      message: `${left.name} and ${right.name} do not describe the same case, so no verdict is claimed.`,
      smallestMissingMeasurement: `Make both branches state the same case terms: ${eligibility.reasons[0]}`,
      owner: BRANCH_AUTHOR,
      reasons: eligibility.reasons,
    };
  }

  const verdict = input.dominance ?? dominance(left, right);

  // 6. A mandatory measure with no value.
  if (verdict.missing.length > 0) {
    const side = verdict.missing[0].startsWith(left.name) ? left : right;
    const unknown = firstUnknownInput(side);
    return {
      state: "incomplete_graph",
      message: `${verdict.missing.join(", ")} ${verdict.missing.length === 1 ? "is" : "are"} unknown, so a verdict would be a guess.`,
      smallestMissingMeasurement: unknown?.measurement ?? verdict.missing[0],
      owner: unknown?.owner ?? null,
      reasons: verdict.missing,
    };
  }

  if (verdict.verdict === "tie") {
    return {
      state: "tie",
      message: verdict.reason,
      smallestMissingMeasurement: null,
      owner: null,
      reasons: [],
    };
  }

  // 7. Comparable: say where the alternative wins and loses.
  const wins: string[] = [];
  const loses: string[] = [];
  for (const measure of measuresOf(left, right)) {
    if (measure.left === null || measure.right === null || measure.left === measure.right) continue;
    const better = measure.higher ? measure.right > measure.left : measure.right < measure.left;
    (better ? wins : loses).push(measure.name);
  }
  const overRight = right.poolLoads.filter((pool) => pool.exceeds).map((pool) => pool.id);
  const overLeft = left.poolLoads.filter((pool) => pool.exceeds).map((pool) => pool.id);
  for (const pool of overRight) if (!overLeft.includes(pool)) loses.push(`${pool} over capacity`);
  for (const pool of overLeft) if (!overRight.includes(pool)) wins.push(`${pool} no longer over capacity`);
  return {
    state: "comparable",
    message: verdict.reason,
    smallestMissingMeasurement: null,
    owner: null,
    reasons: verdict.basis,
    wins,
    loses,
    leader:
      verdict.verdict === "left"
        ? "left"
        : verdict.verdict === "right"
          ? "right"
          : verdict.verdict === "tradeoff"
            ? "tradeoff"
            : "undetermined",
  };
}
