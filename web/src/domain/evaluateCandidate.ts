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

/**
 * Handbook 9 item 5: "Add confidence of inputs as a separate axis from outcome
 * sign." A modeled gain built on asserted, unmeasured inputs is not the same
 * claim as the same gain built on reviewed evidence, even when the arithmetic is
 * identical. The axis is deliberately not folded into `verdict`: a confident
 * input set can still lose, and an unmeasured one can still win.
 */
export type InputConfidence = "measured" | "mixed" | "assumed";

export type ConfidenceBasis = {
  /** Fields the engine used that carry a reviewed claim. */
  supported: number;
  /** Fields the engine used that are typed, assumed or unreviewed. */
  assumed: number;
  /** Named gaps, in the operator's words. */
  gaps: string[];
};

export type CandidateEvaluation = {
  verdict: "ready" | "check_first" | "parked";
  reasons: string[];
  rows: Array<{ units: number; baseline: number | null; candidate: number | null; delta: number | null }>;
  /** The one observation that would change the verdict, when there is one. */
  question: string | null;
  metric: CandidateMetric;
  /** How well the inputs themselves are supported — never the sign of the result. */
  inputConfidence: InputConfidence;
  confidenceBasis: ConfidenceBasis;
  /**
   * Handbook M1.1: "Preserve incomplete-load bounds separately from exact
   * minutes." A pool whose load is incomplete (a step time is unknown) still has
   * a known minimum. It is reported here, never in `rows`, so a floor cannot be
   * read as the measured figure.
   */
  lowerBounds: LowerBound[];
};

export type LowerBound = {
  /** The requested volume the bound was computed at. */
  units: number;
  side: "baseline" | "candidate";
  pool: string;
  /** At least this many occupied minutes; the true load is unknown. */
  minutes: number;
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
  /**
   * The input fields the two sides actually used, with the review state of the
   * claim behind each. Omitted means the caller cannot say, which reads as
   * "assumed" rather than as a pass.
   */
  inputFields?: Array<{ label: string; supported: boolean }>;
};

type PoolEntry = { id: string; usedTicks?: string | null; minimumTicks?: string | null };

/**
 * The pool a minutes measure reads: the one the contract names, or the side's
 * binding pool when none is named. An absent named pool is `undefined`, never
 * another pool's figures.
 */
function poolOf(side: CompareSide, pool?: string | null, source: "answer" | "requested" = "answer") {
  const result = side.projection.result;
  if (!result) return undefined;
  const wanted = pool || side.bindingPool;
  if (!wanted) return undefined;
  const feasible = (result.feasible?.pools ?? []) as PoolEntry[];
  const requested = (result.requested.pools ?? []) as PoolEntry[];
  if (source === "requested") return requested.find((candidate) => candidate.id === wanted);
  return feasible.find((candidate) => candidate.id === wanted) ?? requested.find((candidate) => candidate.id === wanted);
}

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
  // Review minutes belong to a named pool. Reading "the first pool", or falling
  // back to a side's overall minutes, would let a different constraint answer
  // for the reviewer. An absent named pool is unknown, never substituted. Only
  // an EXACT load counts: `minimumTicks` is a floor for an incomplete load and
  // is reported separately as a lower bound.
  const named = poolOf(side, pool);
  if (!named) return null;
  const ticks = named.usedTicks;
  if (ticks === null || ticks === undefined) return null;
  return Number(ticks) / 600_000;
}

/** The floor of an incomplete load at the side's own requested volume, or null. */
function lowerBoundOf(side: CompareSide, pool?: string | null): { pool: string; minutes: number } | null {
  const named = poolOf(side, pool, "requested");
  if (!named) return null;
  if (named.usedTicks !== null && named.usedTicks !== undefined) return null;
  if (named.minimumTicks === null || named.minimumTicks === undefined) return null;
  return { pool: named.id, minutes: Number(named.minimumTicks) / 600_000 };
}

function metricLabel(metric: CandidateMetric): string {
  if (metric === "weekly_contribution_delta") return "weekly contribution";
  if (metric === "throughput") return "completed units per week (higher is better)";
  return "operator minutes (lower is better)";
}

/**
 * Contribution cents are decimal strings that can exceed 2^53, where `Number()`
 * rounds: two amounts one cent apart read as equal and the candidate "ties" its
 * baseline (R1-11). The difference is taken as BigInt, as `sweep.ts` does, and
 * only that difference (small whenever the sign matters) becomes a number.
 */
function exactContributionDelta(
  baseline: CompareSide,
  candidate: CompareSide,
): number | null | undefined {
  const left = baseline.contributionCents;
  const right = candidate.contributionCents;
  if (left === null || right === null) return null;
  try {
    return Number(BigInt(right) - BigInt(left));
  } catch {
    // Not an integer string: leave it to the inexact path rather than invent one.
    return undefined;
  }
}

function deltaOf(
  metric: CandidateMetric,
  baseline: number | null,
  candidate: number | null,
  sides?: { baseline: CompareSide; candidate: CompareSide },
) {
  if (metric === "weekly_contribution_delta" && sides) {
    const exact = exactContributionDelta(sides.baseline, sides.candidate);
    if (exact !== undefined) return exact;
  }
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

/**
 * Confidence of the inputs, computed once and attached to every verdict. The
 * handbook asks for it as its own axis: it answers "how well do we know the
 * numbers?" while `verdict` answers "does the change win?".
 */
function confidenceOf(input: EvaluationInput): {
  inputConfidence: InputConfidence;
  confidenceBasis: ConfidenceBasis;
} {
  const fields = input.inputFields ?? [];
  const supported = fields.filter((field) => field.supported).length;
  const assumed = fields.length - supported;
  const gaps = fields.filter((field) => !field.supported).map((field) => field.label);
  if (fields.length === 0) {
    return {
      inputConfidence: "assumed",
      confidenceBasis: {
        supported: 0,
        assumed: 0,
        gaps: ["No input field was named, so nothing behind this comparison is evidenced."],
      },
    };
  }
  const inputConfidence: InputConfidence =
    assumed === 0 ? "measured" : supported === 0 ? "assumed" : "mixed";
  return { inputConfidence, confidenceBasis: { supported, assumed, gaps } };
}

export function evaluateCandidate(input: EvaluationInput): CandidateEvaluation {
  const { contract, baseline, candidate, claims } = input;
  const confidence = confidenceOf(input);
  const base: CandidateEvaluation = {
    verdict: "check_first",
    reasons: [],
    rows: [],
    question: null,
    metric: contract.metric,
    lowerBounds: [],
    ...confidence,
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
  // A required condition that is not recorded at all is not a pass: intersecting
  // failed ids let an absent mandatory gate escape the check entirely.
  const gateStates = new Map(
    (candidate.projection.scenario?.gates ?? []).map((gate) => [gate.id, gate.state]),
  );
  const absentConditions = contract.requiredConditions.filter((id) => !gateStates.has(id));
  if (absentConditions.length > 0) {
    return {
      ...base,
      reasons: [
        `The required condition ${absentConditions.join(", ")} is not recorded on this revision, so it cannot pass. See the process card's gates.`,
      ],
      question: "Who can record that condition on this revision, and what artifact would support it?",
    };
  }
  const namedPool = contract.pool ?? null;
  // A requested named pool must resolve on BOTH sides. When it does not, the
  // metric row still exists, with an unknown value and a reason that names the
  // pool; no other pool's minutes stand in for it.
  const poolMissingOn =
    contract.metric === "review_minutes_released" && namedPool
      ? [baseline, candidate].filter(
          (which) =>
            !(which.projection.result?.requested.pools ?? []).some((entry) => entry.id === namedPool),
        )
      : [];
  const cases = input.cases.length > 0 ? input.cases : [baseline.requestedUnits];
  const sideAt = (which: CompareSide, units: number) =>
    sideOf({ name: which.name, nodes: which.nodes, edges: which.edges, requestedUnits: units });
  const rows = cases.map((units) => {
    const left = sideAt(baseline, units);
    const right = sideAt(candidate, units);
    if (contract.metric !== "review_minutes_released") {
      const a = metricValue(left, contract.metric, contract.pool);
      const b = metricValue(right, contract.metric, contract.pool);
      return {
        units,
        baseline: a,
        candidate: b,
        delta: deltaOf(contract.metric, a, b, { baseline: left, candidate: right }),
      };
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
    const reasons = [
      `${metricLabel(contract.metric)} is unknown on at least one revision at ${missing
        .map((row) => row.units)
        .join(", ")} unit(s), so no delta can be claimed.`,
    ];
    if (poolMissingOn.length > 0) {
      reasons.unshift(
        `The named pool “${namedPool}” does not exist on ${poolMissingOn
          .map((which) => which.name)
          .join(" and ")}, so its minutes are unknown. Minutes from another pool are not substituted for it.`,
      );
    }
    // Incomplete loads keep their floor, apart from the exact rows above.
    const lowerBounds: LowerBound[] = [];
    if (contract.metric === "review_minutes_released") {
      for (const row of missing) {
        for (const [label, which] of [
          ["baseline", baseline],
          ["candidate", candidate],
        ] as const) {
          const bound = lowerBoundOf(sideAt(which, row.units), namedPool);
          if (bound) lowerBounds.push({ units: row.units, side: label, ...bound });
        }
      }
      if (lowerBounds.length > 0) {
        reasons.push(
          `Lower bound only, not an exact figure: ${lowerBounds
            .map(
              (bound) =>
                `${bound.side} at least ${Math.round(bound.minutes * 10) / 10} min on ${bound.pool} at ${bound.units} unit(s)`,
            )
            .join("; ")}. The load is incomplete, so the true minutes are unknown.`,
        );
      }
    }
    return {
      ...base,
      rows,
      lowerBounds,
      reasons,
      question:
        contract.metric === "weekly_contribution_delta"
          ? "What price and unit cost make the contribution comparable on both revisions?"
          : contract.metric === "throughput"
            ? "Which required condition or time input is still unknown on one revision, and who can settle it?"
            : poolMissingOn.length > 0
              ? "Which pool holds this work on both revisions, or who can record its capacity?"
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
  // Handbook 9 item 5: confidence is its own axis. The verdict line stays about
  // the outcome; the question asks for the input that is asserted, not measured.
  return {
    verdict: "ready",
    reasons: [
      `Every tested case improves on ${metricLabel(contract.metric)}; ${claimClause} and an owner can stop the test.`,
    ],
    rows,
    question: null,
    metric: contract.metric,
    lowerBounds: [],
    ...confidence,
  };
}
