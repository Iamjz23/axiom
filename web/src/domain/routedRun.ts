import { ROUTED_ENGINE_VERSION, simulateRouted } from "../engine/routed.mjs";
import type { RoutedResult, RoutedSpec } from "../engine/routed.mjs";
import { ENGINE_VERSION } from "../engine/simulate.mjs";
import { compareEligibility, contractTermsOf } from "./compare";
import { branchCurrency, formatMoney } from "./format";
import type { Diagnostic } from "./project";
import { compareRouted, type RoutedComparison } from "./routedComparison";
import { hasDecisionCard, projectRouted } from "./routedProjection";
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
  verdict: "left" | "right" | "tie" | "undetermined";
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
    reversal: string;
    coverage: RoutedComparison["coverage"];
    sweep: Array<{
      exceptions: number;
      verdict: string;
      new_completed: number;
      new_seconds: number;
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
  return spec.cases.standard + spec.cases.exception + (spec.cases.missing ?? 0);
}

function signed(value: number): string {
  return (value > 0 ? "+" : "") + value;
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
}): RoutedRunOutput {
  const { baseline, candidate } = input;
  const baselineName = baseline.name || "baseline";
  const candidateName = candidate.name || "candidate";

  const candidatePlan = projectRouted(candidate.nodes, candidate.edges);
  const baselineRouted = hasDecisionCard(baseline.nodes);
  const baselinePlan = baselineRouted ? projectRouted(baseline.nodes, baseline.edges) : null;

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
  // quality floor and outcome definition, as well as currency and volume. A serial
  // baseline is not projected (the old route is run through the routed solver
  // instead), so it counts as computable; a routed side counts only when it compiled.
  const baselineCurrency = baselinePlan?.spec?.currency ?? branchCurrency(baseline.nodes);
  const eligibility = compareEligibility(
    {
      name: baselineName,
      requestedUnits: baselineUnits ?? candidateUnits ?? 0,
      projection: { result: baselineRouted ? baselineResult : true },
      ...contractTermsOf(baseline.nodes, baselineCurrency),
    },
    {
      name: candidateName,
      requestedUnits: candidateUnits ?? 0,
      projection: { result: candidateResult },
      ...contractTermsOf(candidate.nodes, currency),
    },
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
      result.contributionKnown ? formatMoney(result.contributionCents, currency) : "unknown";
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
    const here = comparison.sweep.find((row) => row.exceptions === candidatePlan.spec!.cases.exception);
    const side = here?.verdict ?? "unknown";
    // A verdict is a claim that the two sides answer one question. With any reason
    // against that, the table still shows both columns but no delta and no winner,
    // exactly as the serial `dominance()` does.
    if (comparable) {
      verdict =
        side === "ahead" ? "right" : side === "behind" ? "left" : side === "tie" ? "tie" : "undetermined";
      verdictReason = comparison.reversal;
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
          reversal: comparison.reversal,
          coverage: comparison.coverage,
          sweep: comparison.sweep.map((row) => ({
            exceptions: row.exceptions,
            verdict: row.verdict,
            new_completed: row.newCompleted,
            new_seconds: row.newSeconds,
          })),
        }
      : null,
  };
}
