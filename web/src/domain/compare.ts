import { formatCentsExact, formatMinutes, formatMoney, statusLabel } from "./format";
import { projectGraph, type Projection } from "./project";
import { toGraphPayload } from "./snapshot";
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
  /** Handbook 6.5 contract terms: a shared unit, period, load and quality floor. */
  unitOfWork: string | null;
  period: string | null;
  committedLoad: string | null;
  qualityFloor: string | null;
  outcomeDefinition: string | null;
  owners: string[];
  openAssumptions: number;
  /**
   * Which pool the "operator minutes" measure reads. Handbook 6.5 compares one
   * named measure; reading pools[0] meant the answer depended on the order the
   * cards happened to be drawn in, so two runs of the same comparison could
   * disagree. The binding pool is named, and dominance refuses when the two
   * sides bind on different pools.
   */
  bindingPool: string | null;
  pools: Array<{ id: string; state: string; used: string; available: string; usedMinutes: number | null }>;
  /**
   * One entry per pool, numeric, so a branch is never summarised by its first
   * pool. Handbook 6.5: a route is feasible only if it can release work; an
   * overloaded pool is the ordinary reason it cannot.
   */
  poolLoads: Array<{
    id: string;
    usedMinutes: number | null;
    availableMinutes: number | null;
    state: string;
    exceeds: boolean;
  }>;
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

export type DominanceVerdict = "left" | "right" | "tie" | "tradeoff" | "undetermined";

export type Dominance = {
  verdict: DominanceVerdict;
  /** True when one route dominates the other; read `verdict` for which. */
  dominates: boolean;
  basis: string[];
  /** Required measures that are unknown on one side, which blocks a verdict. */
  missing: string[];
  reason: string;
};

/**
 * The contract terms two sides must share for a comparison to mean anything
 * (handbook 6.5). Read from the board's cards, so the serial projection and the
 * routed compiler describe one comparison the same way.
 */
export type ContractTerms = Pick<
  CompareSide,
  | "currency"
  | "perspective"
  | "buyerMaxDays"
  | "cohort"
  | "unitOfWork"
  | "period"
  | "committedLoad"
  | "qualityFloor"
  | "outcomeDefinition"
>;

/**
 * What `compareEligibility` reads from a side. A serial `CompareSide` satisfies
 * it; a routed side supplies `projection.result` from its own compiler, because
 * the serial projection cannot read a split (R1-1).
 */
export type EligibilitySide = ContractTerms &
  Pick<CompareSide, "name" | "requestedUnits"> & { projection: { result: unknown } };

/**
 * One definition of "blank" for free-text contract terms, shared with the API
 * (`api/axiom/store.py: TERM_WHITESPACE`). `String.prototype.trim` and Python's
 * `str.strip` disagree about U+001C..U+001F and U+0085 (Python only) and U+FEFF
 * (JavaScript only), so a cohort of U+001C alone was a blank term on one side and a
 * named one on the other. Both sides strip exactly this set (R1-17).
 */
export const TERM_WHITESPACE =
  "\t\n\u000b\u000c\r\u001c-\u0020\u0085\u00a0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000\ufeff";
const TERM_EDGE = new RegExp("^[" + TERM_WHITESPACE + "]+|[" + TERM_WHITESPACE + "]+$", "g");

/** A free-text term with surrounding whitespace removed; null when nothing is left. */
export function normalizeTerm(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const text = value.replace(TERM_EDGE, "");
  return text === "" ? null : text;
}

/** The contract terms a board's cards record (the same read `sideOf` uses). */
export function contractTermsOf(nodes: BoardNode[], currency: string): ContractTerms {
  const economics = nodes.find((node) => node.data.family === "economics");
  const demand = nodes.find((node) => node.data.family === "demand");
  return {
    currency,
    perspective: economics?.data.perspective ?? "shop",
    buyerMaxDays: typeof demand?.data.buyerMaxDays === "number" ? demand.data.buyerMaxDays : null,
    cohort: normalizeTerm(demand?.data.cohort),
    unitOfWork: normalizeTerm(demand?.data.unitOfWork),
    period: normalizeTerm(demand?.data.period),
    committedLoad: normalizeTerm(demand?.data.committedLoad),
    qualityFloor: normalizeTerm(demand?.data.qualityFloor),
    outcomeDefinition: normalizeTerm(demand?.data.outcomeDefinition),
  };
}

/** The one eligibility test. Compare, dominance, the shortlist and the routed run call it. */
export function compareEligibility(
  left: EligibilitySide,
  right: EligibilitySide,
): { comparable: boolean; reasons: string[] } {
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
  // Handbook 6.5: unit of work, observation period, committed load and the
  // quality/service floor are part of the contract, not commentary. A fork that
  // renames the unit and then "wins" is not the same comparison.
  if ((left.unitOfWork ?? "") !== (right.unitOfWork ?? "")) {
    reasons.push(
      `The units of work differ (${left.unitOfWork ?? "unnamed"} vs ${right.unitOfWork ?? "unnamed"}).`,
    );
  }
  if ((left.period ?? "") !== (right.period ?? "")) {
    reasons.push(
      `The observation periods differ (${left.period ?? "unnamed"} vs ${right.period ?? "unnamed"}).`,
    );
  }
  if ((left.committedLoad ?? "") !== (right.committedLoad ?? "")) {
    reasons.push("The committed load differs.");
  }
  if ((left.qualityFloor ?? "") !== (right.qualityFloor ?? "")) {
    reasons.push(
      `The quality or service floors differ (${left.qualityFloor ?? "unnamed"} vs ${right.qualityFloor ?? "unnamed"}).`,
    );
  }
  if ((left.outcomeDefinition ?? "") !== (right.outcomeDefinition ?? "")) {
    reasons.push(
      `The outcome definitions differ (${left.outcomeDefinition ?? "unnamed"} vs ${right.outcomeDefinition ?? "unnamed"}).`,
    );
  }

  return { comparable: reasons.length === 0, reasons };
}

/**
 * "Feasible" here means the route can release work at all: it computes, no
 * mandatory gate fails, and the outcome is not unknown. Whether it can serve the
 * *requested* volume stays one of the compared measures, so a request above
 * capacity is still a measurable difference rather than a blocked comparison.
 */
function feasibleSide(side: CompareSide): boolean {
  const result = side.projection.result;
  if (!result || side.served === null) return false;
  if (result.requested.failedGates.length > 0) return false;
  return result.requested.status !== "unknown";
}

/**
 * Handbook 6.5: "A dominates B only when A is feasible". A route that loads a
 * pool past its own available minutes is not feasible for a dominance claim,
 * even though it still serves some units — the AP case at 48 reviewer minutes
 * serves 16 with the reviewer pool at 60 of 48, and the old code read only the
 * first pool and called that a win.
 */
function overloadedPools(side: CompareSide): string[] {
  return side.poolLoads.filter((pool) => pool.exceeds).map((pool) => pool.id);
}

/**
 * The comparison measure reads one pool. When the two sides bind on different
 * pools, "operator minutes" is not the same measure on each side and a verdict
 * would depend on which card happened to be drawn first.
 */
function differingBindingPool(left: CompareSide, right: CompareSide): string | null {
  if (!left.bindingPool || !right.bindingPool) return null;
  if (left.bindingPool === right.bindingPool) return null;
  return `the two routes bind on different pools (${left.bindingPool} and ${right.bindingPool}), so "operator minutes" is not the same measure on each side`;
}

/**
 * Handbook 715: a route dominates only when it is feasible, at least as good on
 * every chosen measure and strictly better on at least one. A missing mandatory
 * measure is "undetermined", never a win: skipping the measure with the missing
 * value was how an incomparable pair acquired a dominance verdict.
 */
export function dominance(left: CompareSide, right: CompareSide): Dominance {
  const eligibility = compareEligibility(left, right);
  if (!eligibility.comparable) {
    return {
      verdict: "undetermined",
      dominates: false,
      basis: [],
      missing: [],
      reason: `No dominance claim: ${eligibility.reasons.join(" ")}`,
    };
  }
  const poolMismatch = differingBindingPool(left, right);
  if (poolMismatch) {
    return {
      verdict: "undetermined",
      dominates: false,
      basis: [],
      missing: [],
      reason: `No dominance claim: ${poolMismatch}.`,
    };
  }
  if (!left.projection.result || !right.projection.result) {
    return {
      verdict: "undetermined",
      dominates: false,
      basis: [],
      missing: [],
      reason: "No dominance claim: one side has no computed result.",
    };
  }
  const asNumber = (value: string | null): number | null => {
    if (value === null) return null;
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : null;
  };
  const anyPromise =
    left.promisedDays !== null ||
    right.promisedDays !== null ||
    left.buyerMaxDays !== null ||
    right.buyerMaxDays !== null;
  const anyMoney = left.contributionCents !== null || right.contributionCents !== null;
  const measures: Array<{
    name: string;
    left: number | null;
    right: number | null;
    higher: boolean;
    required: boolean;
  }> = [
    { name: "served units", left: left.served, right: right.served, higher: true, required: true },
    {
      name: "weekly contribution",
      left: asNumber(left.contributionCents),
      right: asNumber(right.contributionCents),
      higher: true,
      required: anyMoney,
    },
    {
      name: "operator minutes",
      left: asNumber(left.minutesTicks),
      right: asNumber(right.minutesTicks),
      higher: false,
      required: true,
    },
    {
      name: "promise days",
      left: left.promisedDays,
      right: right.promisedDays,
      higher: false,
      required: anyPromise,
    },
  ];
  const missing = measures
    .filter((measure) => measure.required)
    .flatMap((measure) => {
      const gaps: string[] = [];
      if (measure.left === null) gaps.push(`${left.name} ${measure.name}`);
      if (measure.right === null) gaps.push(`${right.name} ${measure.name}`);
      return gaps;
    });
  if (missing.length > 0) {
    return {
      verdict: "undetermined",
      dominates: false,
      basis: [],
      missing,
      reason:
        `Dominance is undetermined: ${missing.join(", ")} ` +
        `${missing.length === 1 ? "is" : "are"} unknown, and a missing mandatory measure cannot ` +
        "count as at least as good.",
    };
  }
  const better: string[] = [];
  const worse: string[] = [];
  for (const measure of measures) {
    if (measure.left === null || measure.right === null) continue;
    const leftValue = measure.higher ? measure.left : -measure.left;
    const rightValue = measure.higher ? measure.right : -measure.right;
    if (leftValue > rightValue) better.push(measure.name);
    else if (leftValue < rightValue) worse.push(measure.name);
  }
  if (better.length === 0 && worse.length === 0) {
    return {
      verdict: "tie",
      dominates: false,
      basis: [],
      missing: [],
      reason: "The routes tie on every chosen measure; a tie is a valid answer.",
    };
  }
  if (better.length > 0 && worse.length === 0) {
    if (!feasibleSide(left) || overloadedPools(left).length > 0) {
      const overloaded = overloadedPools(left);
      return {
        verdict: "undetermined",
        dominates: false,
        basis: better,
        missing: [],
        reason:
          `${left.name} is better on ${better.join(", ")} but cannot serve the requested ` +
          `${left.requestedUnits} units` +
          (overloaded.length > 0 ? ` (over capacity: ${overloaded.join(", ")})` : "") +
          ", so it cannot dominate a feasible route.",
      };
    }
    return {
      verdict: "left",
      dominates: true,
      basis: better,
      missing: [],
      reason: `${left.name} dominates ${right.name}: feasible, at least as good on every chosen measure and better on ${better.join(", ")}.`,
    };
  }
  if (worse.length > 0 && better.length === 0) {
    if (!feasibleSide(right) || overloadedPools(right).length > 0) {
      const overloaded = overloadedPools(right);
      return {
        verdict: "undetermined",
        dominates: false,
        basis: worse,
        missing: [],
        reason:
          `${right.name} is better on ${worse.join(", ")} but cannot serve the requested ` +
          `${right.requestedUnits} units` +
          (overloaded.length > 0 ? ` (over capacity: ${overloaded.join(", ")})` : "") +
          ", so it cannot dominate a feasible route.",
      };
    }
    return {
      verdict: "right",
      dominates: true,
      basis: worse,
      missing: [],
      reason: `${right.name} dominates ${left.name}: feasible, at least as good on every chosen measure and better on ${worse.join(", ")}.`,
    };
  }
  return {
    verdict: "tradeoff",
    dominates: false,
    basis: [...better, ...worse],
    missing: [],
    reason:
      `${left.name} is better on ${better.join(", ")}; ` +
      `${right.name} is better on ${worse.join(", ")}. Neither route dominates; ` +
      "the trade-off is the decision.",
  };
}

/**
 * The pool a comparison actually binds on: the highest utilisation, where the
 * utilisation is computed the same way for every pool. A tie is reported as a
 * tie (equal utilisation) rather than broken by array order, because the order
 * cards happen to be drawn in is not a fact about the route.
 */
function poolUtilisation(pool: {
  usedTicks?: string | null;
  minimumTicks?: string | null;
  availableSeconds?: number | null;
}): number {
  const used = Number(pool.usedTicks ?? pool.minimumTicks ?? 0);
  if (pool.availableSeconds === null || pool.availableSeconds === undefined) return 0;
  const available = Number(pool.availableSeconds);
  if (!Number.isFinite(available) || available <= 0) return used > 0 ? Number.POSITIVE_INFINITY : 0;
  return used / available;
}

/**
 * The binding pool of one side. An exact utilisation tie is broken by the pool's
 * OWN ID, not by the order its card happened to be drawn in: comparing a graph
 * with itself refused a verdict because the two sides named different pools from
 * identical data.
 */
function bindingPoolOf(result: unknown) {
  const typed = result as
    | {
        feasible?: { pools?: unknown[] } | null;
        requested?: { pools?: unknown[] };
      }
    | null;
  const pools = ((typed?.feasible?.pools ?? typed?.requested?.pools ?? []) as Array<{
    id?: string;
    usedTicks?: string | null;
    minimumTicks?: string | null;
    availableSeconds?: number | null;
  }>);
  if (pools.length === 0) return null;
  return pools.reduce((best, pool) => {
    const delta = poolUtilisation(pool) - poolUtilisation(best);
    if (Math.abs(delta) > 1e-12) return delta > 0 ? pool : best;
    // Equal utilisation: the id decides, so the same graph always names the same
    // pool whatever the draw order.
    return String(pool.id ?? "") < String(best.id ?? "") ? pool : best;
  });
}

export function sideOf(input: {
  name: string;
  nodes: BoardNode[];
  edges: BoardEdge[];
  requestedUnits: number;
}): CompareSide {
  const projection = projectGraph(input.nodes, input.edges, input.requestedUnits);
  const result = projection.result;
  const demand = input.nodes.find((node) => node.data.family === "demand");
  return {
    name: input.name,
    nodes: input.nodes,
    edges: input.edges,
    requestedUnits: input.requestedUnits,
    projection,
    served: result?.feasible?.units ?? null,
    contributionCents: result?.feasible?.profitCents ?? null,
    // A lower-bound load is not exact: the table must read "unknown", never the
    // floor as if it were the answer. Per-pool rows already follow this rule.
    minutesTicks: bindingPoolOf(result)?.usedTicks ?? null,
    bindingPool: bindingPoolOf(result)?.id ?? null,
    status: result?.requested.status ?? null,
    ...contractTermsOf(input.nodes, result?.currency ?? "CAD"),
    promisedDays:
      typeof demand?.data.promisedDays === "number" ? demand.data.promisedDays : null,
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
      if (
        node.data.family === "evidence" &&
        (node.data.review ?? "assumed") !== "supported"
      ) {
        missing += 1;
      }
      for (const provenance of Object.values(node.data.provenance ?? {})) {
        if (provenance === "unknown" || provenance === "disputed") missing += 1;
      }
      for (const gate of node.data.gates ?? []) if (gate.state === "unknown") missing += 1;
      return count + missing;
    }, 0),
    pools: (result?.requested.pools ?? []).map((pool) => ({
      id: pool.id,
      state: pool.state,
      // A minimum is a lower bound, not the load; the label must agree with
      // `usedMinutes` and the state, which already say unknown.
      used: formatMinutes(pool.usedTicks ?? null),
      available:
        pool.availableSeconds === null ? "unknown" : formatMinutes(pool.availableSeconds * 10_000),
      // The numeric load is what makes a per-pool delta possible; the label
      // alone cannot say how much throughput was exchanged for time where.
      usedMinutes:
        pool.usedTicks === null || pool.usedTicks === undefined
          ? null
          : Number(pool.usedTicks) / 600_000,
    })),
    // Handbook 6.5: a route is feasible only when it can release work. The
    // first pool cannot stand for the branch — the AP case at 48 reviewer
    // minutes has a comfortable clerk pool and an overloaded reviewer pool, and
    // the overloaded one is the decision.
    poolLoads: (result?.requested.pools ?? []).map((pool) => {
      const usedTicks = pool.usedTicks ?? pool.minimumTicks;
      const usedMinutes = usedTicks === null || usedTicks === undefined ? null : Number(usedTicks) / 600_000;
      const availableMinutes =
        pool.availableSeconds === null ? null : Number(pool.availableSeconds) / 60;
      return {
        id: pool.id,
        usedMinutes,
        availableMinutes,
        state: pool.state,
        exceeds:
          pool.state === "blocked" ||
          (usedMinutes !== null && availableMinutes !== null && usedMinutes > availableMinutes),
      };
    }),
  };
}

function deltaNumber(left: number | null, right: number | null): string | null {
  if (left === null || right === null) return null;
  const value = right - left;
  return `${value > 0 ? "+" : ""}${value}`;
}

const WHOLE_CENTS = /^-?\d+$/;

/**
 * Exact for the whole-cent strings the engine writes (R2-9): `Number` cannot tell
 * 9007199254740993 from 9007199254740992, so a one-cent change above 2^53 came
 * out as no change at all. Anything that is not a whole number of cents keeps the
 * old approximate path.
 */
export function deltaCents(left: string | null, right: string | null, currency: string): string | null {
  if (left === null || right === null) return null;
  if (WHOLE_CENTS.test(left) && WHOLE_CENTS.test(right)) {
    const exact = BigInt(right) - BigInt(left);
    return `${exact > 0n ? "+" : ""}${formatCentsExact(exact, currency)}`;
  }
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
  const { comparable, reasons } = compareEligibility(left, right);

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
    // One row per pool: a design can release clerk minutes and add reviewer
    // minutes, and the single "operator minutes" figure hides that exchange.
    ...left.pools.map((pool) => {
      const counterpart = right.pools.find((candidate) => candidate.id === pool.id) ?? null;
      const a = pool.usedMinutes;
      const b = counterpart?.usedMinutes ?? null;
      return {
        label: `Minutes — ${pool.id}`,
        left: pool.used,
        right: counterpart?.used ?? "unknown",
        delta:
          a === null || b === null
            ? null
            : `${b - a > 0 ? "+" : ""}${(b - a).toFixed(1)}`,
      };
    }),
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
      label: "Unit of work",
      left: left.unitOfWork ?? "unnamed",
      right: right.unitOfWork ?? "unnamed",
      delta: null,
    },
    {
      label: "Observation period",
      left: left.period ?? "unnamed",
      right: right.period ?? "unnamed",
      delta: null,
    },
    {
      label: "Quality floor",
      left: left.qualityFloor ?? "unnamed",
      right: right.qualityFloor ?? "unnamed",
      delta: null,
    },
    {
      label: "Outcome definition",
      left: left.outcomeDefinition ?? "unnamed",
      right: right.outcomeDefinition ?? "unnamed",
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

  // Handbook 6.5: "suppress headline differences until a common one is
  // established". Each side keeps its own numbers, but no delta is printed for a
  // pair whose contract terms differ — that delta was the misleading verdict.
  return {
    rows: comparable ? rows : rows.map((row) => ({ ...row, delta: null })),
    comparable,
    reasons,
    nodeChanges,
  };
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

/**
 * A digest of the *comparison inputs*, not of the branch record.
 *
 * Storing a verdict inside the branch changes the branch, which used to make the
 * verdict stale the moment it was written. The digest therefore ignores the two
 * fields that hold derived records — the candidate list (which contains the
 * evaluation itself) and the pilot offer — so a recomputation cannot invalidate
 * its own result, while a real edit to a time, price, gate or owner still does.
 */
/**
 * The permission state the comparison was computed under.
 *
 * Handbook 9 item 5: "A revised price or permission invalidates the relevant
 * conclusion." Permission lives on sources and field logs rather than inside the
 * graph, so the graph digest alone stayed identical when a scope was withdrawn
 * and a Ready verdict kept standing on evidence it could no longer share.
 */
export function permissionFingerprint(input: {
  sources?: Array<{ id: string; share_scope?: string | null; version?: number | null }>;
  logs?: Array<{ id: string; share_scope?: string | null }>;
  privateSources?: number;
  privateLogs?: number;
}): string {
  // Only the restricted records matter to a verdict: adding an unrelated
  // shareable note cannot change whether the compared numbers may leave, and
  // hashing it discarded a valid verdict for no reason.
  const parts = [
    ...(input.sources ?? [])
      .filter((source) => (source.share_scope ?? "private") !== "shareable")
      .map(
        (source) => `s:${source.id}:${source.share_scope ?? "private"}:${source.version ?? 0}`,
      ),
    ...(input.logs ?? [])
      .filter((log) => (log.share_scope ?? "private") !== "shareable")
      .map((log) => `l:${log.id}:${log.share_scope ?? "private"}`),
    `ps:${input.privateSources ?? 0}`,
    `pl:${input.privateLogs ?? 0}`,
  ].sort();
  const text = parts.join("|");
  let hash = 0;
  for (let index = 0; index < text.length; index += 1) {
    hash = (hash * 31 + text.charCodeAt(index)) | 0;
  }
  return (hash >>> 0).toString(36);
}

/** The digest a stored verdict is bound to: comparison inputs and permissions. */
export function verdictFingerprint(
  nodes: BoardNode[],
  edges: BoardEdge[],
  permissions: Parameters<typeof permissionFingerprint>[0] = {},
): string {
  return `${comparisonInputsFingerprint(nodes, edges)}.${permissionFingerprint(permissions)}`;
}

export function comparisonInputsFingerprint(nodes: BoardNode[], edges: BoardEdge[]): string {
  const payload = toGraphPayload(nodes, edges) as unknown as {
    nodes?: Array<{ data?: Record<string, unknown> }>;
  };
  const stripped = {
    ...payload,
    nodes: (payload.nodes ?? []).map((node) => {
      const data = { ...(node.data ?? {}) };
      delete data.candidates;
      delete data.pilotOffer;
      return { ...node, data };
    }),
  };
  // Key order is not stable across a save: the API round trip reorders object
  // keys, so a raw JSON.stringify hashes the same graph differently on each side.
  const text = stableStringify(stripped);
  let hash = 0;
  for (let index = 0; index < text.length; index += 1) {
    hash = (hash * 31 + text.charCodeAt(index)) | 0;
  }
  return (hash >>> 0).toString(36);
}

/** JSON with sorted object keys, so two equal graphs always hash alike. */
export function stableStringify(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map((item) => stableStringify(item)).join(",")}]`;
  if (value && typeof value === "object") {
    const entries = Object.entries(value as Record<string, unknown>)
      .filter(([, item]) => item !== undefined)
      .sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0))
      .map(([key, item]) => `${JSON.stringify(key)}:${stableStringify(item)}`);
    return `{${entries.join(",")}}`;
  }
  return JSON.stringify(value) ?? "null";
}
