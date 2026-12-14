import { useEffect, useMemo, useState } from "react";
import { api, type DecisionRun, type Trial } from "../api/client";
import { fromGraphPayload } from "../domain/snapshot";
import { returnVisitOf, type BranchSnapshot } from "../domain/returnVisit";
import { useBlueprint } from "../state/blueprint";

const VERDICT_LABEL: Record<string, string> = {
  left: "the baseline still wins",
  right: "the alternative wins",
  tie: "a tie",
  tradeoff: "a trade-off",
  undetermined: "undetermined",
};

function verdictLabel(verdict: string | null): string {
  if (!verdict) return "not recorded";
  return VERDICT_LABEL[verdict] ?? verdict;
}

/**
 * "What changed since your last test?" — the previous prediction, the actual
 * observation, and whether the recommendation moved. A corrected belief is
 * progress even when the proposal is abandoned, so nothing here rewrites the
 * old prediction.
 */
export function ReturnVisitPanel({ onClose }: { onClose: () => void }) {
  const blueprintId = useBlueprint((state) => state.blueprintId);
  const [trials, setTrials] = useState<Trial[]>([]);
  const [runs, setRuns] = useState<DecisionRun[]>([]);
  const [branches, setBranches] = useState<Record<string, BranchSnapshot>>({});
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let live = true;
    const load = async () => {
      if (!blueprintId) return;
      try {
        const [trialList, runList] = await Promise.all([
          api.listTrials(blueprintId),
          api.listDecisionRuns(blueprintId),
        ]);
        // Only the branches a declared trial actually refers to.
        const wanted = new Set<string>();
        for (const run of runList.items) {
          if (trialList.items.some((trial) => trial.decision_run_id === run.id)) {
            wanted.add(run.baseline_branch_id);
            wanted.add(run.candidate_branch_id);
          }
        }
        const fetched = await Promise.all(
          [...wanted].map(async (id) => {
            const branch = await api.readBranch(id);
            if (branch.graph.schema_version === 3) throw new Error("This trial does not support two-decision variants.");
            const graph = fromGraphPayload(branch.graph);
            return [
              id,
              { id, rev: branch.rev, nodes: graph.nodes, edges: graph.edges, requestedUnits: graph.requestedUnits },
            ] as const;
          }),
        );
        if (!live) return;
        setTrials(trialList.items);
        setRuns(runList.items);
        setBranches(Object.fromEntries(fetched));
      } catch (problem) {
        if (live) setError(problem instanceof Error ? problem.message : "Could not read the record.");
      }
    };
    void load();
    return () => {
      live = false;
    };
  }, [blueprintId]);

  const visit = useMemo(() => returnVisitOf({ trials, runs, branches }), [trials, runs, branches]);

  return (
    <div className="drawer" role="dialog" aria-modal="true" aria-label="Return visit" id="return-panel">
      <header className="drawer__head">
        <h2>Return visit</h2>
        <button type="button" className="quiet small" onClick={onClose}>
          Close
        </button>
      </header>
      <section className="drawer__body">
        <p id="return-question" className="banner">
          {visit.question}
        </p>
        <p className="hint">
          The prediction stays as it was written. What follows compares it with the observation you
          recorded and with what the same two branches say today.
        </p>
        <p id="return-summary" className="small">
          {visit.summary}
        </p>
        {error && (
          <p id="return-error" role="alert" className="error-text">
            {error}
          </p>
        )}

        <ul id="return-visits" className="trace-steps">
          {visit.entries.map((entry) => (
            <li
              key={entry.trial.id}
              id={`return-visit-${entry.trial.id}`}
              data-trial={entry.trial.id}
              data-changed={entry.changed ? "true" : "false"}
              className={`trace-step${entry.changed ? " trace-step--focus" : ""}`}
            >
              <div className="trace-step__head">
                <strong>{entry.trial.question}</strong>
                <span className="badge" data-verdict={entry.trial.operator_verdict}>
                  {entry.trial.operator_verdict}
                </span>
              </div>
              <p className="small">
                <strong>Prediction (frozen):</strong> {entry.trial.prediction}
              </p>
              <p className="small" id={`return-observed-${entry.trial.id}`}>
                <strong>Observed:</strong> {entry.trial.observed ?? "not yet observed"}
              </p>
              <p className="small muted">
                Basis {entry.trial.basis.replace(/_/g, " ")} · owner {entry.trial.owner_role}
                {entry.trial.next_review ? ` · next review ${entry.trial.next_review}` : ""}
              </p>
              {entry.run ? (
                <>
                  <p className="small" id={`return-frozen-${entry.trial.id}`}>
                    <strong>Recommendation then:</strong> {verdictLabel(entry.frozenVerdict)}
                    <span className="muted"> ({entry.run.metric})</span>
                  </p>
                  <p className="small" id={`return-current-${entry.trial.id}`}>
                    <strong>Recomputed now:</strong> {verdictLabel(entry.currentVerdict)}
                  </p>
                  <p
                    className={`small ${entry.changed ? "good-text" : "muted"}`}
                    id={`return-change-${entry.trial.id}`}
                  >
                    {entry.changed
                      ? "The recommendation changed since the test was declared."
                      : entry.currentVerdict
                        ? "The recommendation did not change."
                        : "The branches behind this run can no longer be read."}
                    {entry.inputsMoved ? " The inputs moved since the run was frozen." : ""}
                  </p>
                </>
              ) : (
                <p className="small muted">No frozen comparison is attached to this test.</p>
              )}
            </li>
          ))}
        </ul>
        {visit.entries.length === 0 && (
          <p id="return-empty" className="hint">
            Declare a test in Field trials first; the return visit reads that record.
          </p>
        )}
      </section>
    </div>
  );
}
