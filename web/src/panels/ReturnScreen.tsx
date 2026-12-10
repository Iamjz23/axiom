import { useMemo, useState } from "react";
import type { DecisionRun } from "../api/client";
import {
  INTENT_PATH_LABEL,
  START_MODE_LABEL,
  nextQuestion,
  returnDelta,
  returnSummary,
} from "../domain/intent";
import type { BoardEdge, BoardNode } from "../domain/types";
import { useBlueprint } from "../state/blueprint";
import { useDerived } from "../state/derived";

/** The frozen run as one sentence: metric, the two revisions and how it was verified. */
function freezeLine(run: DecisionRun | null): string {
  if (!run) return "No frozen run yet";
  const verification = (run.verification_status ?? "unrecorded").replace(/_/g, " ");
  return (
    "Frozen " +
    run.metric.replace(/_/g, " ") +
    " · revisions " +
    run.baseline_rev +
    " → " +
    run.candidate_rev +
    " · " +
    verification
  );
}

/**
 * UX-01: the return screen. It names the case, the last frozen finding, what
 * changed since the last visit and one next unanswered question. Marking the
 * visit seen is an explicit action; opening the panel never marks it.
 */
export function ReturnScreen({
  onClose,
  nodes,
  edges,
  requestedUnits,
}: {
  onClose: () => void;
  nodes: BoardNode[];
  edges: BoardEdge[];
  requestedUnits: number;
}) {
  const intent = useBlueprint((state) => state.intent);
  const branchId = useBlueprint((state) => state.branchId);
  const rev = useBlueprint((state) => state.rev);
  const latestRun = useBlueprint((state) => state.latestRun);
  const markIntentSeen = useBlueprint((state) => state.markIntentSeen);
  const { projection } = useDerived(nodes, edges, requestedUnits);
  const [seen, setSeen] = useState<string | null>(null);

  const delta = useMemo(
    () => returnDelta({ intent, branchId, rev, runId: latestRun?.id ?? null }),
    [intent, branchId, rev, latestRun],
  );

  const marker = async () => {
    const ok = await markIntentSeen();
    setSeen(
      ok
        ? "Marked as seen at revision " + rev + "."
        : "The marker did not save; try again.",
    );
  };

  return (
    <div
      className="drawer"
      role="dialog"
      aria-modal="true"
      aria-label="Return screen"
      id="return-screen"
    >
      <header className="drawer__head">
        <h2>Return screen</h2>
        <button type="button" className="quiet small" onClick={onClose}>
          Close
        </button>
      </header>
      <section className="drawer__body">
        {!intent ? (
          <p id="return-empty" className="hint">
            This board has no stated intent, so there is no return state to invent. State
            the decision with the Intent control.
          </p>
        ) : (
          <>
            <h3>The case</h3>
            <p id="return-case" className="small">
              <strong>{INTENT_PATH_LABEL[intent.path]}</strong> · {intent.decision}
            </p>
            <p className="small muted">
              Owner: {intent.decision_owner} · Artifact: {intent.day_end_artifact} · Start:{" "}
              {START_MODE_LABEL[intent.start_mode]}
            </p>

            <h3>Last frozen finding</h3>
            <p id="return-last-freeze" className="small">
              {freezeLine(latestRun)}
            </p>

            <h3>What changed since your last visit</h3>
            <p id="return-changed" className="small">
              {returnSummary(delta)}
            </p>

            <h3>Next question</h3>
            <p id="return-next" className="small">
              {nextQuestion({
                diagnostics: projection.diagnostics,
                nodes,
                evidence: intent.evidence,
              })}
            </p>

            <button
              id="return-mark-seen"
              type="button"
              className="button"
              disabled={!branchId}
              onClick={() => void marker()}
            >
              Mark this visit as seen
            </button>
            <p id="return-seen" role="status" className="small muted">
              {seen ?? ""}
            </p>
            <p className="hint">
              Opening this panel does not mark the visit. The marker records the
              branch, the revision and the latest frozen run, so the next change can be
              named.
            </p>
          </>
        )}
      </section>
    </div>
  );
}
