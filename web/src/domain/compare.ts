import { formatMinutes, formatMoney, statusLabel } from "./format";
import { projectGraph, type Projection } from "./project";
import type { BoardEdge, BoardNode } from "./types";

export type CompareSide = {
  name: string;
  nodes: BoardNode[];
  edges: BoardEdge[];
  requestedUnits: number;
  projection: Projection;
  served: number | null;
  contributionCents: string | null;
  minutesTicks: string | null;
  status: "pass" | "blocked" | "unknown" | null;
  currency: string;
  perspective: string;
  buyerMaxDays: number | null;
  promisedDays: number | null;
  cohort: string | null;
  owners: string[];
  openAssumptions: number;
  pools: Array<{ id: string; state: string; used: string; available: string }>;
};

export type CompareRow = {
  label: string;
  left: string;
  right: string;
  delta: string | null;
};

export type FieldChange = {
  nodeId: string;
  title: string;
  field: string;
  left: string;
  right: string;
};

export type CompareResult = {
  rows: CompareRow[];
  comparable: boolean;
  reasons: string[];
  nodeChanges: FieldChange[];
};

export type ScenarioRow = {
  label: "Low" | "Base" | "High";
  units: number;
  leftServed: string;
  rightServed: string;
  leftContribution: string;
  rightContribution: string;
};

export type Dominance = {
  dominates: boolean;
  basis: string[];
  reason: string;
};

/**
 * Handbook 715: a route is dominated only when a feasible competitor is at
 * least as good on every chosen measure and strictly better on at least one.
 * The caller displays which measures established it.
 */
export function dominance(left: CompareSide, right: CompareSide): Dominance {
  if (!left.projection.result || !right.projection.result) {
    return { dominates: false, basis: [], reason: "One side has no computed result." };
  }
  const measures: Array<{ name: string; left: number; right: number; higher: boolean }> = [];
  const push = (name: string, a: number | null, b: number | null, higher: boolean) => {
    if (a !== null && b !== null) measures.push({ name, left: a, right: b, higher });
  };
  push("served units", left.served, right.served, true);
  push(
    "contribution",
    left.contributionCents === null ? null : Number(left.contributionCents),
    right.contributionCents === null ? null : Number(right.contributionCents),
    true,
  );
  push(
    "operator minutes",
    left.minutesTicks === null ? null : Number(left.minutesTicks),
    right.minutesTicks === null ? null : Number(right.minutesTicks),
    false,
  );
  push("promise days", left.promisedDays, right.promisedDays, false);
  if (measures.length === 0) {
    return { dominates: false, basis: [], reason: "No comparable measure on both routes." };
  }
  const better: string[] = [];
  const worse: string[] = [];
  for (const measure of measures) {
    const leftValue = measure.higher ? measure.left : -measure.left;
    const rightValue = measure.higher ? measure.right : -measure.right;
    if (leftValue > rightValue) better.push(measure.name);
    else if (leftValue < rightValue) worse.push(measure.name);
  }
  if (worse.length > 0) {
    return {
      dominates: false,
      basis: better,
      reason: `${right.name} is better on ${worse.join(", ")}; neither route dominates.`,
    };
  }
  if (better.length === 0) {
    return { dominates: false, basis: [], reason: "The routes tie on every comparable measure." };
  }
  return {
    dominates: true,
    basis: better,
    reason: `${left.name} dominates ${right.name}: at least as good on every comparable measure and better on ${better.join(", ")}.`,
  };
}

export function sideOf(input: {
  name: string;
  nodes: BoardNode[];
  edges: BoardEdge[];
  requestedUnits: number;
}): CompareSide {
  const projection = projectGraph(input.nodes, input.edges, input.requestedUnits);
  const result = projection.result;
  const economics = input.nodes.find((node) => node.data.family === "economics");
  const demand = input.nodes.find((node) => node.data.family === "demand");
  return {
    name: input.name,
    nodes: input.nodes,
    edges: input.edges,
    requestedUnits: input.requestedUnits,
    projection,
    served: result?.feasible?.units ?? null,
    contributionCents: result?.feasible?.profitCents ?? null,
    minutesTicks:
      result?.feasible?.pools[0]?.usedTicks ?? result?.requested.pools[0]?.usedTicks ?? null,
    status: result?.requested.status ?? null,
    currency: result?.currency ?? "CAD",
    perspective: economics?.data.perspective ?? "shop",
    buyerMaxDays:
      typeof demand?.data.buyerMaxDays === "number" ? demand.data.buyerMaxDays : null,
    promisedDays:
      typeof demand?.data.promisedDays === "number" ? demand.data.promisedDays : null,
    cohort: demand?.data.cohort?.trim() ? demand.data.cohort.trim() : null,
    owners: Array.from(
      new Set(
        input.nodes
          .filter((node) => node.data.family === "process")
          .map((node) => node.data.owner || node.data.actor || "unassigned"),
      ),
    ),
    openAssumptions: input.nodes.reduce((count, node) => {
      let missing = 0;
      if (node.data.family === "process" && typeof node.data.activeSeconds !== "number") missing += 1;
      if (node.data.family === "constraint" && typeof node.data.availableSeconds !== "number") missing += 1;
      if (node.data.family === "demand" && typeof node.data.unitPriceCents !== "number") missing += 1;
      for (const gate of node.data.gates ?? []) if (gate.state === "unknown") missing += 1;
      return count + missing;
    }, 0),
    pools: (result?.requested.pools ?? []).map((pool) => ({
      id: pool.id,
      state: pool.state,
      used: formatMinutes(pool.usedTicks ?? pool.minimumTicks),
      available:
        pool.availableSeconds === null ? "unknown" : formatMinutes(pool.availableSeconds * 10_000),
    })),
  };
}

function deltaNumber(left: number | null, right: number | null): string | null {
  if (left === null || right === null) return null;
  const value = right - left;
  return `${value > 0 ? "+" : ""}${value}`;
}

function deltaCents(left: string | null, right: string | null, currency: string): string | null {
  if (left === null || right === null) return null;
  const value = Number(right) - Number(left);
  if (!Number.isFinite(value)) return null;
  return `${value > 0 ? "+" : ""}${formatMoney(value, currency)}`;
}

/**
 * A headline delta is only honest when both sides describe the same cohort,
 * currency, perspective and mandatory service floor. Everything else still
 * appears, but as two conditions rather than one number.
 */
export function compareSides(left: CompareSide, right: CompareSide): CompareResult {
  const reasons: string[] = [];
  if (!left.projection.result) reasons.push(`${left.name} has no computable route.`);
  if (!right.projection.result) reasons.push(`${right.name} has no computable route.`);
  if (left.currency !== right.currency) reasons.push("The currencies differ.");
  if (left.requestedUnits !== right.requestedUnits) {
    reasons.push(`The requested volumes differ (${left.requestedUnits} vs ${right.requestedUnits}).`);
  }
  if (left.perspective !== right.perspective) reasons.push("The payer perspectives differ.");
  if (left.buyerMaxDays !== right.buyerMaxDays) {
    reasons.push("The buyer's mandatory deadline differs.");
  }
  if ((left.cohort ?? "") !== (right.cohort ?? "")) {
    reasons.push("The eligible cohorts differ.");
  }
  const comparable = reasons.length === 0;

  // T08: a node/field diff, not just aggregate rows. A fork that changes one
  // card's actor and another's seconds must stay visible.
  const DIFF_FIELDS = [
    "title",
    "actor",
    "owner",
    "activeSeconds",
    "setupSeconds",
    "batchSize",
    "rateCentsPerHour",
    "unitCents",
    "availableSeconds",
    "unitPriceCents",
    "fixedWeeklyCents",
    "promisedDays",
    "buyerMaxDays",
    "resourceId",
    "perspective",
  ];
  const nodeChanges: FieldChange[] = [];
  for (const node of left.nodes) {
    const counterpart = right.nodes.find((candidate) => candidate.id === node.id);
    if (!counterpart) {
      nodeChanges.push({
        nodeId: node.id,
        title: node.data.title,
        field: "card",
        left: "present",
        right: "removed",
      });
      continue;
    }
    for (const field of DIFF_FIELDS) {
      const leftValue = node.data[field];
      const rightValue = counterpart.data[field];
      const asText = (value: unknown) =>
        value === null || value === undefined || value === "" ? "unknown" : String(value);
      if (asText(leftValue) !== asText(rightValue)) {
        nodeChanges.push({
          nodeId: node.id,
          title: node.data.title,
          field,
          left: asText(leftValue),
          right: asText(rightValue),
        });
      }
    }
  }
  for (const node of right.nodes) {
    if (!left.nodes.some((candidate) => candidate.id === node.id)) {
      nodeChanges.push({
        nodeId: node.id,
        title: node.data.title,
        field: "card",
        left: "removed",
        right: "present",
      });
    }
  }

  const rows: CompareRow[] = [
    {
      label: "Served units",
      left: left.served === null ? "unknown" : String(left.served),
      right: right.served === null ? "unknown" : String(right.served),
      delta: deltaNumber(left.served, right.served),
    },
    {
      label: "Weekly contribution",
      left: formatMoney(left.contributionCents, left.currency),
      right: formatMoney(right.contributionCents, right.currency),
      delta: deltaCents(left.contributionCents, right.contributionCents, left.currency),
    },
    {
      label: "Operator minutes",
      left: formatMinutes(left.minutesTicks),
      right: formatMinutes(right.minutesTicks),
      delta:
        left.minutesTicks && right.minutesTicks
          ? `${(Number(right.minutesTicks) - Number(left.minutesTicks)) / 600_000 > 0 ? "+" : ""}${(
              (Number(right.minutesTicks) - Number(left.minutesTicks)) /
              600_000
            ).toFixed(1)}`
          : null,
    },
    {
      label: "Requested",
      left: left.status ? statusLabel(left.status) : "not computed",
      right: right.status ? statusLabel(right.status) : "not computed",
      delta: null,
    },
    {
      label: "Service promise",
      left: left.promisedDays === null ? "unknown" : `${left.promisedDays} days`,
      right: right.promisedDays === null ? "unknown" : `${right.promisedDays} days`,
      delta: null,
    },
    {
      label: "Buyer deadline",
      left: left.buyerMaxDays === null ? "unknown" : `${left.buyerMaxDays} days`,
      right: right.buyerMaxDays === null ? "unknown" : `${right.buyerMaxDays} days`,
      delta: null,
    },
    {
      label: "Owners",
      left: left.owners.length ? left.owners.join(", ") : "unassigned",
      right: right.owners.length ? right.owners.join(", ") : "unassigned",
      delta: null,
    },
    {
      label: "Open assumptions",
      left: String(left.openAssumptions),
      right: String(right.openAssumptions),
      delta: deltaNumber(left.openAssumptions, right.openAssumptions),
    },
    {
      label: "Pools",
      left:
        left.pools.length === 0
          ? "unknown"
          : left.pools
              .map((pool) => `${pool.id}: ${pool.used}/${pool.available} (${pool.state})`)
              .join(" · "),
      right:
        right.pools.length === 0
          ? "unknown"
          : right.pools
              .map((pool) => `${pool.id}: ${pool.used}/${pool.available} (${pool.state})`)
              .join(" · "),
      delta: null,
    },
  ];

  return { rows, comparable, reasons, nodeChanges };
}

/**
 * Three sampled volumes around the saved branch's request. These are scenarios,
 * not probabilities: the point is to show whether the ranking reverses.
 */
export function sensitivity(
  left: CompareSide,
  right: CompareSide,
  requestedUnits: number,
): ScenarioRow[] {
  const cases: Array<{ label: ScenarioRow["label"]; units: number }> = [
    { label: "Low", units: Math.max(0, requestedUnits - 2) },
    { label: "Base", units: requestedUnits },
    { label: "High", units: Math.min(10_000, requestedUnits + 2) },
  ];
  return cases.map(({ label, units }) => {
    const leftSide = sideOf({
      name: left.name,
      nodes: left.nodes,
      edges: left.edges,
      requestedUnits: units,
    });
    const rightSide = sideOf({
      name: right.name,
      nodes: right.nodes,
      edges: right.edges,
      requestedUnits: units,
    });
    return {
      label,
      units,
      leftServed: leftSide.served === null ? "unknown" : String(leftSide.served),
      rightServed: rightSide.served === null ? "unknown" : String(rightSide.served),
      leftContribution: formatMoney(leftSide.contributionCents, leftSide.currency),
      rightContribution: formatMoney(rightSide.contributionCents, rightSide.currency),
    };
  });
}

export type { Projection };
