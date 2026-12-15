import { ROUTED_ENGINE_VERSION, simulateRouted } from "../engine/routed.mjs";
import type { RoutedResult, RoutedSpec } from "../engine/routed.mjs";
import { ENGINE_VERSION } from "../engine/simulate.mjs";
import { compareEligibility, contractTermsOf, sideOf, comparisonMoney } from "./compare";
import type { ComparisonPolicy } from "./comparisonBoundary";
import { branchCurrency } from "./format";
import type { Diagnostic } from "./project";
import { compareRouted, pinnedRouteText, type RoutedComparison } from "./routedComparison";
import { hasDecisionCard, projectRouted, routedSpecCounts } from "./routedProjection";
import type { BoardEdge, BoardNode } from "./types";

/**
 * A routed freeze (handbook M1.3 applied to `routed-week/1`, drift D-01 and D-08).
 *
 * The serial freeze records one table and a verdict. A routed week has more that
 * can be wrong while the headline looks right: the case ledger (completed, held,
 * rejected, deferred, capacity-unknown), whether the two sides may be compared at
 * all, and what the compiler said about the board. All three travel in the
 * output, so the verified digest covers them and an edit to any one of them is a
 * mismatch rather than a silent difference.
 *
 * This module is the ONE implementation. The panel calls it to show the numbers
 * and `replay/entry.ts` calls it to replay them, so "verified" still means two
 * processes ran the same code over the same canonical snapshots.
 */
export { ROUTED_ENGINE_VERSION };
export const SERIAL_ENGINE_VERSION = ENGINE_VERSION;

/** The engine a board freezes under: a board with a split is a routed week. */
export function engineForBoard(nodes: BoardNode[]): string {
  return hasDecisionCard(nodes) ? ROUTED_ENGINE_VERSION : SERIAL_ENGINE_VERSION;
}

export type RoutedSideInput = {
  name?: string;
  schema_version?: number;
  nodes: BoardNode[];
  edges: BoardEdge[];
};

/** The aggregate ledger of one routed evaluation. The per-case trace is not recorded. */
export type RoutedLedgerRecord = {
  requested: RoutedResult["requested"];
  feasible: RoutedResult["feasible"];
  ledger: RoutedResult["ledger"];
};

export type RoutedRunRow = { label: string; left: string; right: string; delta: string | null };

export type RoutedRunOutput = {
  engine_version: string;
  comparable: boolean;
  reasons: string[];
  /** Same vocabulary as the serial dominance verdict: left, right, tie, tradeoff, undetermined. */
  verdict: "left" | "right" | "tie" | "tradeoff" | "undetermined";
  verdict_reason: string;
  rows: RoutedRunRow[];
  currency: string;
  requested_units: number;
  ledgers: {
    /** The old route run through the same solver at the same capacity. */
    old_route: RoutedLedgerRecord["ledger"] | null;
    /** The baseline branch, only when it is itself a routed board. */
    baseline: RoutedLedgerRecord | null;
    candidate: RoutedLedgerRecord | null;
  };
  eligibility: {
    comparable: boolean;
    reasons: string[];
    baseline_kind: "routed" | "serial";
    candidate_kind: "routed" | "serial";
  };
  diagnostics: {
    baseline: Diagnostic[];
    candidate: Diagnostic[];
  };
  comparison: {
    pool: string;
    basis: RoutedComparison["basis"];
    old_units: number;
    new_units: number;
    old_minutes: number;
    new_minutes: number;
    released_minutes: number | null;
    throughput_delta: number | null;
    basis_text: string;
    /**
     * R5-9: the per-case time the old route was pinned at (recorded on the split), the
     * time the baseline snapshot's own step on the compared pool takes (null when the
     * baseline is routed or has no such step), and the sentence that states both.
     */
    old_route_seconds: number;
    baseline_step_seconds: number | null;
    pinned_note: string;
    reversal: string;
    coverage: RoutedComparison["coverage"];
    sweep: Array<{
      exceptions: number;
      verdict: string;
      new_completed: number;
      new_seconds: number;
      /** Old minus routed minutes, only at the same completions. */
      released_minutes: number | null;
    }>;
  } | null;
};

function recordOf(result: RoutedResult): RoutedLedgerRecord {
  return { requested: result.requested, feasible: result.feasible, ledger: result.ledger };
}

function errorsOf(diagnostics: Diagnostic[]): Diagnostic[] {
  return diagnostics.filter((item) => item.severity === "error");
}

function totalOf(spec: RoutedSpec): number {
  const counts = routedSpecCounts(spec.cases);
  return counts.standard + counts.exception + counts.missing;
}

function signed(value: number): string {
  return (value > 0 ? "+" : "") + value;
}

type Outcome = "better" | "worse" | "equal" | "unknown";

/**
 * R2-3: the routed week's verdict in the serial `dominance()` vocabulary. The
 * candidate (right) dominates only when it is at least as good on every measure
 * this comparison states and better on one; better on one and worse on another is
 * a trade-off, not a winner; an unknown mandatory measure is "undetermined".
 *
 * The measures follow the M3.4 basis rule: released cases always; every pool's
 * occupied minutes only when both sides complete the same number of cases (minutes
 * at different completions are never compared, so the compared pool and the
 * other pools are treated alike); the weekly contribution whenever either side
 * states one, and one known contribution against an unknown one is undetermined.
 * The throughput-first ordering of the sweep is unchanged: it decides the
 * direction when only cases and the compared pool differ.
 */
export function routedDominance(input: {
  comparison: Pick<RoutedComparison, "basis" | "reversal">;
  old: RoutedResult["ledger"];
  now: RoutedResult["ledger"];
}): { verdict: RoutedRunOutput["verdict"]; reason: string } {
  const { comparison, old, now } = input;
  const measures: Array<{ name: string; outcome: Outcome }> = [];
  const order = (candidate: number, baseline: number, higherIsBetter: boolean): Outcome => {
    if (candidate === baseline) return "equal";
    return candidate > baseline === higherIsBetter ? "better" : "worse";
  };

  if (comparison.basis === "unknown") {
    measures.push({ name: "released cases", outcome: "unknown" });
  } else {
    measures.push({ name: "released cases", outcome: order(now.completed, old.completed, true) });
  }
  if (comparison.basis === "minutes_at_same_completions") {
    const ids = [...new Set([...old.pools.map((pool) => pool.id), ...now.pools.map((pool) => pool.id)])].sort();
    for (const id of ids) {
      const before = old.pools.find((pool) => pool.id === id)?.usedSeconds ?? 0;
      const after = now.pools.find((pool) => pool.id === id)?.usedSeconds ?? 0;
      measures.push({ name: id + " minutes", outcome: order(after, before, false) });
    }
  }
  if (old.contributionKnown || now.contributionKnown) {
    if (old.contributionKnown && now.contributionKnown && old.contributionCents !== null && now.contributionCents !== null) {
      const delta = BigInt(now.contributionCents) - BigInt(old.contributionCents);
      measures.push({
        name: "weekly contribution",
        outcome: delta === 0n ? "equal" : delta > 0n ? "better" : "worse",
      });
    } else {
      measures.push({ name: "weekly contribution", outcome: "unknown" });
    }
  }

  const better = measures.filter((measure) => measure.outcome === "better").map((measure) => measure.name);
  const worse = measures.filter((measure) => measure.outcome === "worse").map((measure) => measure.name);
  const unknown = measures.filter((measure) => measure.outcome === "unknown").map((measure) => measure.name);
  if (unknown.length > 0) {
    // Capacity that is not recorded keeps the sentence the comparison always gave;
    // an unknown money figure is named, because that is what is missing.
    const onlyCapacity = unknown.length === 1 && unknown[0] === "released cases";
    return {
      verdict: "undetermined",
      reason: onlyCapacity
        ? comparison.reversal
        : "No dominance claim: " + unknown.join(", ") + " " + (unknown.length === 1 ? "is" : "are") +
          " unknown on at least one side, and a missing measure cannot count as at least as good. " +
          comparison.reversal,
    };
  }
  if (better.length > 0 && worse.length > 0) {
    return {
      verdict: "tradeoff",
      reason:
        "Trade-off, no winner: the routed week is better on " + better.join(", ") + " and worse on " +
        worse.join(", ") + ". " + comparison.reversal,
    };
  }
  if (better.length === 0 && worse.length === 0) {
    // R3-8: level on every measure the verdict reads can still hide cases that
    // changed where they ended up (held, rejected, deferred, capacity unknown).
    // Those are not part of the dominance, so a tie says that they moved.
    const shift = caseShiftSentence(old, now, measures.map((measure) => measure.name));
    return { verdict: "tie", reason: shift ? shift + " " + comparison.reversal : comparison.reversal };
  }
  return { verdict: better.length > 0 ? "right" : "left", reason: comparison.reversal };
}

/**
 * R3-8: the cases that ended up somewhere else between the two weeks, in the order
 * the table shows them, or null when every one of those counts is the same. A
 * count a ledger does not state reads as zero.
 */
export function caseShiftSentence(
  old: Partial<RoutedResult["ledger"]>,
  now: Partial<RoutedResult["ledger"]>,
  compared: string[] = ["released cases"],
): string | null {
  const kinds: Array<[string, keyof RoutedResult["ledger"]]> = [
    ["rejected", "rejected"],
    ["held", "held"],
    ["deferred", "deferred"],
    ["capacity unknown", "capacityUnknown"],
  ];
  const moved = kinds
    .map(([name, key]) => ({ name, before: Number(old[key] ?? 0), after: Number(now[key] ?? 0) }))
    .filter((entry) => entry.before !== entry.after)
    .map((entry) => entry.name + " " + entry.before + " to " + entry.after);
  if (moved.length === 0) return null;
  // R4-4: only the measures the verdict actually compared are named as level. A
  // week whose completions differ compares no minutes, and one with no stated
  // contribution compares no money, so claiming either level would be false.
  const level =
    compared.length === 0
      ? "the compared measures"
      : compared.length === 1
        ? compared[0]
        : compared.slice(0, -1).join(", ") + " and " + compared[compared.length - 1];
  return "Level on " + level + ", but cases moved between outcomes: " + moved.join(", ") + ".";
}

/**
 * R5-9: the time the plain baseline board spends per case on `pool`: the summed
 * `activeSeconds` of its steps on that pool. Null when the baseline is itself a
 * routed board (it has no single old route) or has no step on the pool.
 */
export function baselineStepSeconds(nodes: BoardNode[], pool: string): number | null {
  if (hasDecisionCard(nodes)) return null;
  let total = 0;
  let found = false;
  for (const node of nodes) {
    if (node.data.family !== "process") continue;
    if ((node.data.resourceId ?? "") !== pool) continue;
    if (typeof node.data.activeSeconds !== "number") continue;
    total += node.data.activeSeconds;
    found = true;
  }
  return found ? total : null;
}

/** States the pin, and warns when the baseline snapshot's own step time is different. */
export function pinnedNoteOf(pinned: number, baselineStep: number | null, pool: string): string {
  const base = pinnedRouteText(pinned, pool);
  if (baselineStep === null || baselineStep === pinned) return base;
  return (
    base + " Warning: the baseline snapshot's own step on " + pool + " takes " + baselineStep +
    " seconds per case, not " + pinned + "; the comparison uses " + pinned + "."
  );
}

function demandUnits(nodes: BoardNode[]): number | null {
  const demand = nodes.find((node) => node.data.family === "demand");
  return typeof demand?.data.requestedUnits === "number" ? demand.data.requestedUnits : null;
}

/**
 * Evaluate a routed comparison. The candidate is the board with the split; the
 * baseline may be the plain serial board it was forked from or another routed
 * board. The comparison itself is the old route against the routed week on the
 * candidate (`compareRouted`, one solver); the baseline contributes its own
 * ledger when routed and an eligibility check either way.
 */
export function evaluateRoutedRun(input: {
  baseline: RoutedSideInput;
  candidate: RoutedSideInput;
}, compile = projectRouted, policy: ComparisonPolicy = "current"): RoutedRunOutput {
  const { baseline, candidate } = input;
  const baselineName = baseline.name || "baseline";
  const candidateName = candidate.name || "candidate";

  const candidatePlan = compile(candidate.nodes, candidate.edges);
  const baselineRouted = hasDecisionCard(baseline.nodes);
  const baselinePlan = baselineRouted ? compile(baseline.nodes, baseline.edges) : null;

  // The engine refuses a plan it cannot take, and the compiler has already named
  // every such board (R1-2). A throw here would still be a screen crash and a
  // replay exit 1 (503) for an input no retry can fix, so it becomes a named
  // reason in the output instead.
  const guarded = (spec: RoutedSpec | null): { result: RoutedResult | null; reason: string | null } => {
    if (!spec) return { result: null, reason: null };
    try {
      return { result: simulateRouted(spec), reason: null };
    } catch (problem) {
      return {
        result: null,
        reason:
          "The routed engine cannot run this board: " +
          (problem instanceof Error ? problem.message : String(problem)) +
          ".",
      };
    }
  };
  const candidateRun = guarded(candidatePlan.spec);
  const baselineRun = guarded(baselinePlan?.spec ?? null);
  const candidateResult = candidateRun.result;
  const baselineResult = baselineRun.result;

  const currency = candidatePlan.spec?.currency ?? branchCurrency(candidate.nodes);
  const candidateUnits = candidatePlan.spec ? totalOf(candidatePlan.spec) : demandUnits(candidate.nodes);
  const baselineUnits = baselinePlan?.spec ? totalOf(baselinePlan.spec) : demandUnits(baseline.nodes);

  // R1-1: the SAME eligibility test the serial comparison uses (`compareEligibility`):
  // perspective, buyer deadline, cohort, unit of work, period, committed load,
  // quality floor and outcome definition, as well as currency and volume.
  // R2-11: each side answers for itself. A baseline with no demand card has no
  // requested volume of its own (0, as the serial side reads it), so it cannot
  // borrow the candidate's and slip past "volumes differ"; and a serial baseline
  // counts as computable only when its own route projects, exactly as the serial
  // comparison asks. A routed side counts only when it compiled and ran.
  const baselineCurrency = baselinePlan?.spec?.currency ?? branchCurrency(baseline.nodes);
  const baselineRequested = baselineUnits ?? 0;
  const baselineProjection = baselineRouted
    ? { result: baselineResult }
    : sideOf({
        name: baselineName,
        nodes: baseline.nodes,
        edges: baseline.edges,
        requestedUnits: baselineRequested,
      }, policy).projection;
  const eligibility = compareEligibility(
    {
      name: baselineName,
      requestedUnits: baselineRequested,
      projection: baselineProjection,
      schema_version: baseline.schema_version,
      nodes: baseline.nodes, edges: baseline.edges,
      ...contractTermsOf(baseline.nodes, baselineCurrency),
    },
    {
      name: candidateName,
      requestedUnits: candidateUnits ?? 0,
      projection: { result: candidateResult },
      schema_version: candidate.schema_version,
      nodes: candidate.nodes, edges: candidate.edges,
      ...contractTermsOf(candidate.nodes, currency),
    },
    policy, baselineRouted ? "local" : "pinned",
  );
  const reasons: string[] = [...eligibility.reasons];
  for (const reason of [candidateRun.reason, baselineRun.reason]) if (reason) reasons.push(reason);
  if (!candidatePlan.spec) {
    for (const item of errorsOf(candidatePlan.diagnostics)) reasons.push(item.message);
  }
  if (baselinePlan && !baselinePlan.spec) {
    for (const item of errorsOf(baselinePlan.diagnostics)) reasons.push(item.message);
  }

  let comparison: RoutedComparison | null = null;
  if (candidatePlan.spec && candidateResult) {
    comparison = compareRouted(candidatePlan.spec, candidateResult, candidatePlan.baselineSeconds);
    if (!comparison) {
      reasons.push(
        candidatePlan.baselineSeconds === null
          ? "The split records no old-route time per case, so the old route cannot be run through the solver."
          : "The old-route time per case (" +
              candidatePlan.baselineSeconds +
              " seconds) is not one the solver can run: it takes a whole number from 1 to 86400 seconds, " +
              "on a pool the week uses.",
      );
    }
  }

  const comparable = reasons.length === 0 && comparison !== null;
  const rows: RoutedRunRow[] = [];
  let verdict: RoutedRunOutput["verdict"] = "undetermined";
  let verdictReason =
    "No verdict: " + (reasons.length > 0 ? reasons.join(" ") : "the routed week cannot be compared.");
  if (comparison && candidateResult && candidatePlan.spec) {
    const money = (result: RoutedResult["ledger"]) =>
      result.contributionKnown ? comparisonMoney(result.contributionCents, currency, policy) : "unknown";
    const old = comparison.oldLedger;
    const now = candidateResult.ledger;
    const completed = (ledger: RoutedResult["ledger"]) =>
      (ledger.completedKnown ? "" : "at least ") + ledger.completed;
    rows.push(
      {
        label: "Released cases",
        left: completed(old),
        right: completed(now),
        delta: comparison.throughputDelta === null ? null : signed(comparison.throughputDelta),
      },
      {
        label: comparison.pool + " minutes",
        left: String(comparison.oldMinutes),
        right: String(comparison.newMinutes),
        // Minutes move only at the same completions; otherwise throughput is the answer.
        delta:
          comparison.basis === "minutes_at_same_completions" && comparison.releasedMinutes !== null
            ? signed(Math.round(-comparison.releasedMinutes * 10) / 10)
            : null,
      },
      { label: "Held", left: String(old.held), right: String(now.held), delta: null },
      { label: "Rejected", left: String(old.rejected), right: String(now.rejected), delta: null },
      { label: "Deferred", left: String(old.deferred), right: String(now.deferred), delta: null },
      {
        label: "Capacity unknown",
        left: String(old.capacityUnknown),
        right: String(now.capacityUnknown),
        delta: null,
      },
      { label: "Weekly contribution", left: money(old), right: money(now), delta: null },
    );
    // A verdict is a claim that the two sides answer one question. With any reason
    // against that, the table still shows both columns but no delta and no winner,
    // exactly as the serial `dominance()` does.
    if (comparable) {
      const judged = routedDominance({ comparison, old, now });
      verdict = judged.verdict;
      verdictReason = judged.reason;
    } else {
      for (const row of rows) row.delta = null;
      verdictReason = "No verdict: " + reasons.join(" ");
    }
  }

  return {
    engine_version: ROUTED_ENGINE_VERSION,
    comparable,
    reasons,
    verdict,
    verdict_reason: verdictReason,
    rows,
    currency,
    requested_units: candidateUnits ?? 0,
    ledgers: {
      old_route: comparison ? comparison.oldLedger : null,
      baseline: baselineResult ? recordOf(baselineResult) : null,
      candidate: candidateResult ? recordOf(candidateResult) : null,
    },
    eligibility: {
      comparable,
      reasons: [...reasons],
      baseline_kind: baselineRouted ? "routed" : "serial",
      candidate_kind: "routed",
    },
    diagnostics: {
      baseline: baselinePlan?.diagnostics ?? [],
      candidate: candidatePlan.diagnostics,
    },
    comparison: comparison
      ? {
          pool: comparison.pool,
          basis: comparison.basis,
          old_units: comparison.oldUnits,
          new_units: comparison.newUnits,
          old_minutes: comparison.oldMinutes,
          new_minutes: comparison.newMinutes,
          released_minutes: comparison.releasedMinutes,
          throughput_delta: comparison.throughputDelta,
          basis_text: comparison.basisText,
          old_route_seconds: comparison.oldRouteSeconds,
          baseline_step_seconds: baselineStepSeconds(baseline.nodes, comparison.pool),
          pinned_note: pinnedNoteOf(
            comparison.oldRouteSeconds,
            baselineStepSeconds(baseline.nodes, comparison.pool),
            comparison.pool,
          ),
          reversal: comparison.reversal,
          coverage: comparison.coverage,
          sweep: comparison.sweep.map((row) => ({
            exceptions: row.exceptions,
            verdict: row.verdict,
            new_completed: row.newCompleted,
            new_seconds: row.newSeconds,
            released_minutes: row.releasedMinutes,
          })),
        }
      : null,
  };
}
