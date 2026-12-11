import type { DecisionRun, Trial } from "../api/client";
import { dominance, sideOf } from "./compare";
import { ROUTED_ENGINE_VERSION, evaluateRoutedRun } from "./routedRun";
import type { BoardEdge, BoardNode } from "./types";

/**
 * The return visit (handbook section 3, "Return visit").
 *
 * "What changed since your last test?" is answered from two records that
 * already exist: the field trial (prediction, observation, verdict) and the
 * frozen run the trial was declared against. The panel recomputes the same two
 * branches as they are *now* and compares that verdict with the frozen one, so
 * a corrected belief is visible instead of being overwritten.
 */

export type BranchSnapshot = {
  id: string;
  rev: number;
  nodes: BoardNode[];
  edges: BoardEdge[];
  requestedUnits: number;
};

export type VisitEntry = {
  trial: Trial;
  run: DecisionRun | null;
  /** The verdict recorded when the comparison was frozen. */
  frozenVerdict: string | null;
  /** The verdict the same two branches give now, when they can still be read. */
  currentVerdict: string | null;
  /** True when the recommendation itself moved. */
  changed: boolean;
  /** True when either branch has a newer revision than the frozen run used. */
  inputsMoved: boolean;
  question: string;
};

export type ReturnVisit = {
  question: string;
  entries: VisitEntry[];
  changed: number;
  summary: string;
};

function frozenVerdictOf(run: DecisionRun | null): string | null {
  if (!run || !run.output) return null;
  const verdict = run.output.verdict;
  if (typeof verdict === "string") return verdict;
  // An older run may have stored the dominance object itself.
  const nested = (verdict as { verdict?: unknown } | undefined)?.verdict;
  return typeof nested === "string" ? nested : null;
}

function currentVerdictOf(
  run: DecisionRun | null,
  branches: Record<string, BranchSnapshot>,
): string | null {
  if (!run) return null;
  const base = branches[run.baseline_branch_id];
  const candidate = branches[run.candidate_branch_id];
  if (!base || !candidate) return null;
  // A routed run is re-read by the routed evaluator it was frozen under; the
  // serial comparison cannot read a split, and a routed case set is the class
  // counts, not a requested volume.
  if (run.engine_version === ROUTED_ENGINE_VERSION) {
    return evaluateRoutedRun({
      baseline: { name: base.id, nodes: base.nodes, edges: base.edges },
      candidate: { name: candidate.id, nodes: candidate.nodes, edges: candidate.edges },
    }).verdict;
  }
  const units = run.case_set?.[0] ?? base.requestedUnits;
  const left = sideOf({
    name: base.id,
    nodes: base.nodes,
    edges: base.edges,
    requestedUnits: units,
  });
  const right = sideOf({
    name: candidate.id,
    nodes: candidate.nodes,
    edges: candidate.edges,
    requestedUnits: units,
  });
  return dominance(left, right).verdict;
}

export function returnVisitOf(input: {
  trials: Trial[];
  runs: DecisionRun[];
  branches: Record<string, BranchSnapshot>;
}): ReturnVisit {
  const byId = new Map(input.runs.map((run) => [run.id, run]));
  const entries: VisitEntry[] = input.trials
    .map((trial) => {
      const run = trial.decision_run_id ? byId.get(trial.decision_run_id) ?? null : null;
      const frozenVerdict = frozenVerdictOf(run);
      const currentVerdict = currentVerdictOf(run, input.branches);
      const inputsMoved = Boolean(
        run &&
          ((input.branches[run.baseline_branch_id]?.rev ?? run.baseline_rev) !== run.baseline_rev ||
            (input.branches[run.candidate_branch_id]?.rev ?? run.candidate_rev) !== run.candidate_rev),
      );
      return {
        trial,
        run,
        frozenVerdict,
        currentVerdict,
        changed: Boolean(frozenVerdict && currentVerdict && frozenVerdict !== currentVerdict),
        inputsMoved,
        question: trial.question,
      };
    })
    .sort((left, right) => right.trial.created_at.localeCompare(left.trial.created_at));

  const changed = entries.filter((entry) => entry.changed).length;
  const observed = entries.filter((entry) => entry.trial.observed).length;
  const summary =
    entries.length === 0
      ? "No test has been declared on this branch yet."
      : `${entries.length} test${entries.length === 1 ? "" : "s"} · ${observed} with an observation · ${changed} where the recommendation changed.`;

  return { question: "What changed since your last test?", entries, changed, summary };
}
