import { compareEligibility, sideOf, type CompareSide } from "./compare";

/**
 * One selector for "is this candidate ready for a bounded test?" (handbook 6.5).
 *
 * Compare and the shortlist call it. It reads two saved sides and an evidence
 * review state, never a typed sign: three favourable estimates are an input to
 * "check first", not a result. A failed required condition parks the candidate;
 * a missing mandatory measure, an unreviewed decisive claim or an absent owner
 * asks for the one observation that would settle it.
 */

/**
 * The one selector ranks whichever primary metric the case contract chose
 * (handbook 6.5). Money, a named pool's minutes and completed units are the
 * three the engine can answer; a case whose contract is throughput cannot be
 * forced into a contribution comparison it has no price for.
 */
export type CandidateMetric =
  | "weekly_contribution_delta"
  | "review_minutes_released"
  | "throughput";

export type CandidateContract = {
  metric: CandidateMetric;
  owner: string;
  stopRule: string;
  sampleAccess: "available" | "requested" | "unknown";
  requiredConditions: string[];
  /** The pool whose occupied minutes the metric reads (defaults to the first). */
  pool?: string | null;
};

export type ClaimReview = { decisive: boolean; reviewed: boolean; label?: string };

export type CandidateEvaluation = {
  verdict: "ready" | "check_first" | "parked";
  reasons: string[];
  rows: Array<{ units: number; baseline: number | null; candidate: number | null; delta: number | null }>;
  /** The one observation that would change the verdict, when there is one. */
  question: string | null;
  metric: CandidateMetric;
};

export type EvaluationInput = {
  contract: CandidateContract;
  baseline: CompareSide | null;
  candidate: CompareSide | null;
  /** Scenario volumes the comparison is run at. */
  cases: number[];
  claims: ClaimReview[];
  baselineRev?: number | null;
  candidateRev?: number | null;
};

function metricValue(side: CompareSide, metric: CandidateMetric, pool?: string | null): number | null {
  const result = side.projection.result;
  if (!result) return null;
  if (metric === "weekly_contribution_delta") {
    return side.contributionCents === null ? null : Number(side.contributionCents);
  }
  // Completed units are the engine's own feasible answer. A required condition
  // that is unknown leaves it null, so "suppresses Ready" is structural.
  if (metric === "throughput") {
    return side.served;
  }
  // Review minutes belong to a named pool. Reading "the first pool" would let a
  // different constraint answer for the reviewer.
  const named = pool
    ? result.feasible?.pools.find((candidate) => candidate.id === pool) ??
      result.requested.pools.find((candidate) => candidate.id === pool)
    : undefined;
  const ticks = named?.usedTicks ?? side.minutesTicks;
  if (ticks === null || ticks === undefined) return null;
  return Number(ticks) / 600_000;
}

function metricLabel(metric: CandidateMetric): string {
  if (metric === "weekly_contribution_delta") return "weekly contribution";
  if (metric === "throughput") return "completed units per week (higher is better)";
  return "operator minutes (lower is better)";
}

function deltaOf(metric: CandidateMetric, baseline: number | null, candidate: number | null) {
  if (baseline === null || candidate === null) return null;
  // Only the minutes metric is reversed: less is better. Money and throughput
  // both read as "the candidate's value minus the baseline's".
  return metric === "review_minutes_released" ? baseline - candidate : candidate - baseline;
}

export function candidateCases(cases: { low: string | null; base: string | null; high: string | null } | undefined): number[] {
  if (!cases) return [];
  const parsed = [cases.low, cases.base, cases.high]
    .map((value) => (value === null || value === undefined || value.trim() === "" ? null : Number(value)))
    .filter((value): value is number => value !== null && Number.isFinite(value) && value >= 0);
  return [...new Set(parsed.map((value) => Math.round(value)))];
}

export function evaluateCandidate(input: EvaluationInput): CandidateEvaluation {
  const { contract, baseline, candidate, claims } = input;
  const base: CandidateEvaluation = {
    verdict: "check_first",
    reasons: [],
    rows: [],
    question: null,
    metric: contract.metric,
  };
  if (!baseline || !candidate) {
    return {
      ...base,
      reasons: [
        "No saved baseline and candidate comparison yet. Fork the design, edit the fork, then recompute against its parent.",
      ],
      question: "Which single field does this design change, and what does the engine say it does to the metric?",
    };
  }
  if (input.baselineRev === null || input.baselineRev === undefined || input.candidateRev === null || input.candidateRev === undefined) {
    return {
      ...base,
      reasons: ["The revisions behind this candidate are not recorded, so the comparison cannot be reproduced."],
      question: "Which saved revisions were compared?",
    };
  }
  const eligibility = compareEligibility(baseline, candidate);
  if (!eligibility.comparable) {
    return {
      ...base,
      reasons: [
        `The two revisions are not comparable: ${eligibility.reasons.join(" ")}`,
        "Show the two results separately until a common contract exists.",
      ],
      question: "Which contract term — unit, cohort, perspective, deadline or currency — should both revisions share?",
    };
  }
  const failed = (candidate.projection.result?.requested.failedGates ?? []).filter((id) =>
    contract.requiredConditions.includes(id),
  );
  if (failed.length > 0) {
    return {
      ...base,
      verdict: "parked",
      reasons: [`A required condition already fails on this revision: ${failed.join(", ")}.`],
      question: "Who can clear that condition, and what artifact would let them?",
    };
  }
  const cases = input.cases.length > 0 ? input.cases : [baseline.requestedUnits];
  const sideAt = (which: CompareSide, units: number) =>
    sideOf({ name: which.name, nodes: which.nodes, edges: which.edges, requestedUnits: units });
  const rows = cases.map((units) => {
    const left = sideAt(baseline, units);
    const right = sideAt(candidate, units);
    if (contract.metric !== "review_minutes_released") {
      const a = metricValue(left, contract.metric, contract.pool);
      const b = metricValue(right, contract.metric, contract.pool);
      return { units, baseline: a, candidate: b, delta: deltaOf(contract.metric, a, b) };
    }
    // Review minutes are compared for a *common number of completions*: at the
    // larger route's own output, doing less work per case would look like using
    // more minutes in total.
    const served = Math.min(left.served ?? 0, right.served ?? 0);
    if (served <= 0) {
      return { units, baseline: null, candidate: null, delta: null };
    }
    const a = metricValue(sideAt(baseline, served), contract.metric, contract.pool);
    const b = metricValue(sideAt(candidate, served), contract.metric, contract.pool);
    return { units, baseline: a, candidate: b, delta: deltaOf(contract.metric, a, b) };
  });
  const missing = rows.filter((row) => row.delta === null);
  if (missing.length > 0) {
    return {
      ...base,
      rows,
      reasons: [
        `${metricLabel(contract.metric)} is unknown on at least one revision at ${missing
          .map((row) => row.units)
          .join(", ")} unit(s), so no delta can be claimed.`,
      ],
      question:
        contract.metric === "weekly_contribution_delta"
          ? "What price and unit cost make the contribution comparable on both revisions?"
          : contract.metric === "throughput"
            ? "Which required condition or time input is still unknown on one revision, and who can settle it?"
            : "Which saved branch records the operator minutes on both revisions?",
    };
  }
  const deltas = rows.map((row) => row.delta as number);
  if (deltas.every((delta) => delta <= 0)) {
    return {
      ...base,
      verdict: "parked",
      rows,
      reasons: ["No upside in the tested conditions: the candidate is no better on any case."],
      question: null,
    };
  }
  if (deltas.some((delta) => delta <= 0)) {
    const losing = rows.find((row) => (row.delta as number) <= 0);
    return {
      ...base,
      rows,
      reasons: [
        `The candidate loses at ${losing?.units} unit(s) and wins elsewhere; that reversal is the decision.`,
      ],
      question: `What observation distinguishes the case at ${losing?.units} unit(s) from the rest?`,
    };
  }
  const unreviewed = claims.filter((claim) => claim.decisive && !claim.reviewed);
  if (unreviewed.length > 0) {
    return {
      ...base,
      rows,
      reasons: [
        `${unreviewed.length} decisive claim(s) have no reviewer decision yet, so the arithmetic is not evidence.`,
      ],
      question: "Which exact passage or row would let a reviewer support the decisive claim?",
    };
  }
  if (!contract.owner || !contract.stopRule || contract.sampleAccess !== "available") {
    return {
      ...base,
      rows,
      reasons: [
        "The comparison wins, but nobody has agreed who runs it, who stops it, or when the sample is available.",
      ],
      question: "Who can run and stop this test, and on which cohort?",
    };
  }
  const claimClause =
    claims.filter((claim) => claim.decisive).length > 0
      ? "the decisive claims are reviewed"
      : "no decisive claim is at stake";
  return {
    verdict: "ready",
    reasons: [
      `Every tested case improves on ${metricLabel(contract.metric)}; ${claimClause} and an owner can stop the test.`,
    ],
    rows,
    question: null,
    metric: contract.metric,
  };
}
