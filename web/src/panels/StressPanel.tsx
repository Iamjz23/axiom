import { useState } from "react";
import { hasDecisionCard, projectRouted } from "../domain/routedProjection";
import {
  originText,
  runStressSuite,
  type StressCards,
  type StressReport,
} from "../domain/stress";
import type { BoardEdge, BoardNode } from "../domain/types";

/**
 * M5.1 / D-40: the stress library on the routed week this inspector shows.
 *
 * The panel runs every patch against the frozen baseline compiled from THIS
 * branch and its revision, and shows what a reader needs to judge each row: the
 * typed unit, the affected cards, the origin (a design assumption, never an
 * interview that did not happen), the maximum breadth, the fixed order and the
 * reversal observation. A design that ignores a stress it should feel shows as
 * failed; a malformed case the engine refuses shows as refused.
 */
function cardsOf(nodes: BoardNode[]): StressCards {
  const pools: Record<string, string> = {};
  const gates: Record<string, string> = {};
  for (const node of nodes) {
    if (node.data.family === "constraint") {
      pools[node.data.resourceId ?? node.id] = node.id;
    }
    for (const gate of node.data.gates ?? []) gates[gate.id] = node.id;
  }
  return {
    split: nodes.find((node) => node.data.family === "decision")?.id ?? null,
    demand: nodes.find((node) => node.data.family === "demand")?.id ?? null,
    pools,
    gates,
  };
}

export function StressPanel({
  nodes,
  edges,
  baselineId,
}: {
  nodes: BoardNode[];
  edges: BoardEdge[];
  baselineId: string;
}) {
  const [report, setReport] = useState<StressReport | null>(null);
  const [error, setError] = useState<string | null>(null);
  if (!hasDecisionCard(nodes)) return null;

  const run = () => {
    const compiled = projectRouted(nodes, edges);
    if (!compiled.spec) {
      setReport(null);
      setError("This board has no routed week to stress; add the split and both arms first.");
      return;
    }
    setError(null);
    setReport(runStressSuite({ baselineId, spec: compiled.spec, cards: cardsOf(nodes) }));
  };

  return (
    <section id="stress">
      <p className="inspector__detail">Stress the routed week</p>
      <p className="hint">
        Bad data, a heavier mix, an absent reviewer, a delayed gate, a refused fee and an
        incumbent's rival offer, plus two controls — against this frozen baseline and its library
        version. A patch says what unit it moves and which cards it touches; a design that ignores
        a stress it should feel fails here.
      </p>
      <button id="run-stress" type="button" className="button button--quiet" onClick={run}>
        Run the stress suite
      </button>
      {error && (
        <p id="stress-error" role="alert" className="error-text">
          {error}
        </p>
      )}
      {report && (
        <div
          id="stress-report"
          data-library={report.libraryVersion}
          data-engine={report.engineVersion}
          data-baseline-digest={report.baselineDigest}
        >
          <p id="stress-statement">{report.statement}</p>
          <p id="stress-counts" className="small muted">
            {report.counts.passed} passed · {report.counts.failed} failed · {report.counts.refused}{" "}
            refused · {report.counts.skipped} skipped · {report.counts.inapplicable} inapplicable ·{" "}
            {report.counts.blocked} blocked pending evidence · library {report.libraryVersion} · baseline {report.baselineId}
          </p>
          <ul>
            {report.outcomes.map((outcome) => (
              <li
                key={outcome.patchId}
                id={"stress-" + outcome.patchId}
                data-status={outcome.status}
                data-unit={outcome.unit}
                data-order={outcome.order}
                data-breadth={outcome.breadth}
                data-origin={outcome.origin.kind}
              >
                <strong>{outcome.title}</strong> — {outcome.status}: {outcome.reason}
                <span className="small muted">
                  {" "}
                  · unit: {outcome.unit} · order {outcome.order + 1} · breadth{" "}
                  {outcome.breadth} case(s)
                </span>
                <div className="small muted">
                  Change: {outcome.change} · Affected cards:{" "}
                  {outcome.affectedCardIds.length > 0 ? outcome.affectedCardIds.join(", ") : "none"}
                </div>
                <div className="small muted">Origin: {originText(outcome.origin)}</div>
                <div className="small muted">Reversal observation: {outcome.reversal}</div>
                {outcome.counterexample && (
                  <div className="small muted" data-counterexample={outcome.counterexample.scenario}>
                    Exact input:{" "}
                    {outcome.counterexample.inputs
                      .map((input) => input.path + " " + JSON.stringify(input.before) + " → " + JSON.stringify(input.after))
                      .join("; ")}{" "}
                    → {outcome.counterexample.metrics.completed} released,{" "}
                    {outcome.counterexample.metrics.rejected} rejected,{" "}
                    {outcome.counterexample.metrics.held} held
                  </div>
                )}
                {outcome.caseIds.length > 0 && (
                  <div className="small muted">Cases in breadth: {outcome.caseIds.join(", ")}</div>
                )}
              </li>
            ))}
          </ul>
        </div>
      )}
    </section>
  );
}
