import { useEffect, useMemo, useRef, useState } from "react";
import { Background, ReactFlow } from "@xyflow/react";
import { ReadOnlyCard } from "../canvas/ReadOnlyCard";
import { branchCurrency } from "../domain/format";
import { flipSplitCases } from "../domain/counterfactual";
import {
  assumptionText,
  buildCounterfactual,
  type CounterfactualModel,
  type FlipInputKind,
  type FlipPoint,
} from "../domain/counterfactualCard";
import { hasDecisionCard, projectRouted, routedSpecCounts } from "../domain/routedProjection";
import { compareRouted } from "../domain/routedComparison";
import { evaluateRoutedRun } from "../domain/routedRun";
import { summariseRouted } from "../domain/routedSummary";
import { simulateRouted } from "../engine/routed.mjs";
import type { BoardEdge, BoardNode } from "../domain/types";
import { useBlueprint } from "../state/blueprint";
import { useWorkspace } from "../state/workspace";

/**
 * W5c.1 / W5c.3 — "Try on a branch" (UX-05).
 *
 * A non-modal dock, so the candidate stays visible beside it: the canvas keeps
 * the trial branch with the baseline ghosted in place, and this card states the
 * verdict beside the decisive pool, the work the trial displaces, the
 * denominator and the first reversal. Every flip point is a button; choosing one
 * shows the two neighbouring values and applying either is one undoable edit.
 * "Back to baseline" is the reversible exit: the trial branch stays saved.
 *
 * The model is computed off the render path under a generation id. While a newer
 * board is being read the last trusted totals stay on screen, labelled with the
 * revision they were computed at; a late result for an older generation is
 * dropped rather than drawn over the newer board.
 */

const baselineNodeTypes = { card: ReadOnlyCard };

/**
 * A run of rapid edits must not compute the model once per keystroke: the newest
 * board cancels the pending run and only the settled one is computed. The last
 * trusted totals stay on screen while it waits.
 */
const RECOMPUTE_DELAY_MS = 90;

const STATE_TITLE: Record<string, string> = {
  paused: "Parked",
  tie: "Exact tie",
  disputed_evidence: "Disputed evidence",
  incomplete_graph: "Incomplete graph",
  unpaired: "Separate scenarios",
  unknown_buyer_threshold: "Unknown buyer threshold",
  comparable: "Comparable",
};

function winnerText(flip: FlipPoint, which: "before" | "after", routed: boolean): string {
  const winner = which === "before" ? flip.before : flip.after;
  if (winner === "baseline") return routed ? "the pinned route wins" : "the baseline wins";
  if (winner === "candidate") return "the trial wins";
  if (winner === "equal") return "a tie";
  return "no winner established";
}

export type CounterfactualPanelProps = {
  baselineId: string;
  baselineName: string;
  baseline: { nodes: BoardNode[]; edges: BoardEdge[] } | null;
  baselineReading: boolean;
  baselineError: string | null;
  /** The branch cannot be saved (a conflict or a failed write): a parked branch. */
  branchParked?: boolean;
  candidateName: string;
  nodes: BoardNode[];
  edges: BoardEdge[];
  requestedUnits: number;
  revision: number;
  digest: string;
  onClose: () => void;
  onBackToBaseline: () => void;
};

export function CounterfactualPanel({
  baselineId,
  baselineName,
  baseline,
  baselineReading,
  baselineError,
  branchParked = false,
  candidateName,
  nodes,
  edges,
  requestedUnits,
  revision,
  digest,
  onClose,
  onBackToBaseline,
}: CounterfactualPanelProps) {
  const paused = useWorkspace((state) => state.trialPaused);
  const setTrialPaused = useWorkspace((state) => state.setTrialPaused);
  // A branch whose last save failed is parked by its own state, not by a button.
  const comparisonParked = paused || branchParked;
  const announce = useWorkspace((state) => state.setPendingAnnouncement);
  const updateNodeData = useBlueprint((state) => state.updateNodeData);
  const setRequestedUnits = useBlueprint((state) => state.setRequestedUnits);
  const routedBoard = hasDecisionCard(nodes);
  const processes = useMemo(
    () => nodes.filter((node) => node.data.family === "process"),
    [nodes],
  );
  const [sweepKind, setSweepKind] = useState<FlipInputKind>(
    routedBoard ? "exceptions" : "requestedUnits",
  );
  const [processId, setProcessId] = useState<string>(() => processes[0]?.id ?? "");
  const [model, setModel] = useState<CounterfactualModel | null>(null);
  const [pending, setPending] = useState(false);
  const [computeError, setComputeError] = useState<string | null>(null);
  const [selected, setSelected] = useState<FlipPoint | null>(null);
  const [applied, setApplied] = useState<string | null>(null);

  // The board and the baseline a scheduled computation reads. They are kept in a
  // ref so a drag frame (new arrays, same digest) does not schedule another run.
  const latest = useRef({ nodes, edges, requestedUnits, candidateName, baseline });
  latest.current = { nodes, edges, requestedUnits, candidateName, baseline };
  const generation = useRef(0);

  useEffect(() => {
    if (routedBoard && sweepKind !== "exceptions") setSweepKind("exceptions");
    if (!routedBoard && sweepKind === "exceptions") setSweepKind("requestedUnits");
  }, [routedBoard, sweepKind]);

  useEffect(() => {
    if (!processId && processes.length > 0) setProcessId(processes[0].id);
  }, [processId, processes]);

  useEffect(() => {
    if (!baseline) {
      setModel(null);
      setPending(false);
      return;
    }
    const gen = generation.current + 1;
    generation.current = gen;
    setPending(true);
    const timer = window.setTimeout(() => {
      try {
        const current = latest.current;
        const board = current.baseline;
        if (!board) return;
        const routedPlan = hasDecisionCard(current.nodes)
          ? projectRouted(current.nodes, current.edges)
          : null;
        let routedSummary = null;
        let routedScenario = null;
        if (routedPlan?.spec) {
          try {
            routedSummary = summariseRouted(simulateRouted(routedPlan.spec), routedPlan.spec);
            if (Array.isArray(routedPlan.spec.cases)) {
              // The trial buttons apply a standard-first scenario. Evaluate
              // that same assumption at EVERY point, including the saved mix.
              // Never replace the observed totals or the saved comparison.
              const scenario = {
                ...routedPlan.spec,
                cases: routedSpecCounts(routedPlan.spec.cases),
                order: "standard_first" as const,
              };
              routedScenario = compareRouted(scenario, simulateRouted(scenario), routedPlan.baselineSeconds);
            }
          } catch {
            routedSummary = null;
          }
        }
        const routed = hasDecisionCard(current.nodes)
          ? evaluateRoutedRun({
              baseline: { name: baselineName, nodes: board.nodes, edges: board.edges },
              candidate: {
                name: current.candidateName,
                nodes: current.nodes,
                edges: current.edges,
              },
            })
          : null;
        const next = buildCounterfactual({
          baseline: {
            name: baselineName,
            nodes: board.nodes,
            edges: board.edges,
            requestedUnits: board.nodes.find(node => node.data.family === "demand")?.data.requestedUnits ?? 0,
          },
          candidate: {
            name: current.candidateName,
            nodes: current.nodes,
            edges: current.edges,
            requestedUnits: current.requestedUnits,
          },
          revision,
          generation: digest,
          routed,
          routedSummary,
          routedScenario,
          paused: comparisonParked ? { right: true } : undefined,
          sweepKind,
          sweepNodeId: processId || undefined,
        });
        if (generation.current !== gen) return;
        setModel(next);
        setComputeError(null);
      } catch (problem) {
        if (generation.current !== gen) return;
        setComputeError(
          problem instanceof Error ? problem.message : "The comparison could not be computed.",
        );
      } finally {
        if (generation.current === gen) setPending(false);
      }
    }, RECOMPUTE_DELAY_MS);
    return () => window.clearTimeout(timer);
    // The digest, not the arrays' identity, decides when the board changed.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [baseline, baselineName, digest, revision, comparisonParked, sweepKind, processId]);

  // A flip belongs to the input it was read from; changing the input clears it.
  useEffect(() => {
    setSelected(null);
  }, [sweepKind, processId]);

  const baselineNodes = useMemo(
    () =>
      (baseline?.nodes ?? []).map((node) => ({
        ...node,
        type: "card",
        draggable: false,
        selectable: false,
        connectable: false,
        focusable: false,
      })),
    [baseline],
  );
  const baselineEdges = useMemo(
    () =>
      (baseline?.edges ?? []).map((edge) => ({
        ...edge,
        type: "smoothstep",
        selectable: false,
        focusable: false,
      })),
    [baseline],
  );

  const applyFlip = (flip: FlipPoint, which: "previous" | "value") => {
    if (!model) return;
    const input = model.flipInput;
    const value = which === "previous" ? flip.previous : flip.value;
    if (input.kind === "requestedUnits") {
      setRequestedUnits(value);
    } else if (input.kind === "exceptions" && input.splitId) {
      const splitNode = nodes.find((candidate) => candidate.id === input.splitId);
      const inObserved =
        Array.isArray(splitNode?.data.observedCases) && splitNode.data.observedCases.length > 0;
      const missing = inObserved
        ? splitNode!.data.observedCases!.filter((entry) => entry.route === "unknown").length
        : (splitNode?.data.missingCases ?? 0);
      updateNodeData(input.splitId, {
        ...flipSplitCases(input.totalUnits ?? requestedUnits, missing, value),
        ...(inObserved
          ? { observedCases: null, order: "standard_first" as const, missingCases: missing }
          : {}),
      });
    } else if (input.kind === "availableMinutes" && input.nodeId) {
      updateNodeData(input.nodeId, { availableSeconds: value * 60 });
    } else if (input.kind === "activeMinutes" && input.nodeId) {
      updateNodeData(input.nodeId, { activeSeconds: value * 60 });
    }
    const text =
      `Changed ${input.label}: ${flip.previousText} → ${flip.valueText}, now ${value} ${input.unit}. Undo restores it.`;
    setApplied(text);
    announce(text);
  };

  const stateName = !baseline
    ? baselineError
      ? "baseline_unavailable"
      : "baseline_reading"
    : model?.state.state ?? "computing";
  const generationOfModel = model?.generation ?? "";
  const currency = branchCurrency(nodes);

  return (
    <aside
      id="counterfactual-panel"
      className="counterfactual"
      role="region"
      aria-label="Try on a branch"
      data-state={stateName}
      data-generation={generationOfModel}
      data-baseline-id={baselineId}
    >
      <header className="counterfactual__head">
        <div>
          <h2>Try on a branch</h2>
          <p className="small muted" id="cf-subtitle">
            {candidateName} against {routedBoard ? "the pinned route" : baselineName}
          </p>
        </div>
        <div className="counterfactual__actions">
          <button
            id="cf-pause"
            type="button"
            className="button button--quiet small"
            aria-pressed={paused}
            onClick={() => setTrialPaused(!paused)}
          >
            {paused ? "Resume the comparison" : "Park the comparison"}
          </button>
          <button
            id="cf-back-baseline"
            type="button"
            className="button button--quiet small"
            onClick={onBackToBaseline}
          >
            Back to baseline
          </button>
          <button id="cf-close" type="button" className="button button--quiet small" onClick={onClose}>
            Close
          </button>
        </div>
      </header>

      {comparisonParked ? (
        <p id="cf-paused-note" className="banner small" role="status">
          {branchParked
            ? "The branch is parked: its last save did not complete. Nothing is compared until it saves."
            : "The comparison is parked for this visit. Nothing about the branch changed."}
        </p>
      ) : null}

      {!baseline ? (
        <section className="counterfactual__section" id="cf-baseline-state">
          <h3>{baselineReading ? "Reading the baseline" : "The baseline is unavailable"}</h3>
          <p id="cf-state-message" className="small">
            {baselineReading
              ? `Reading “${baselineName}” so the trial can be compared with it.`
              : baselineError ?? "The baseline branch could not be read."}
          </p>
          {!baselineReading ? (
            <>
              <p id="cf-missing" className="small">
                Smallest missing measurement: a readable baseline branch.
              </p>
              <p id="cf-owner" className="small muted">
                Owner: the branch author.
              </p>
            </>
          ) : null}
        </section>
      ) : (
        <>
          <section
            className="counterfactual__section"
            id="cf-state"
            data-state={stateName}
            data-leader={model?.state.leader ?? ""}
            data-generation={generationOfModel}
            aria-live="polite"
          >
            <h3>{STATE_TITLE[stateName] ?? "Computing"}</h3>
            <p id="cf-state-message">
              {model?.state.message ??
                (computeError
                  ? computeError
                  : "Reading the two boards for a verdict…")}
            </p>
            {model && model.state.reasons.length > 0 ? (
              <ul id="cf-reasons" className="small muted">
                {model.state.reasons.map((reason) => (
                  <li key={reason}>{reason}</li>
                ))}
              </ul>
            ) : null}
            {model?.state.smallestMissingMeasurement ? (
              <p id="cf-missing" className="small">
                Smallest missing measurement: {model.state.smallestMissingMeasurement}
              </p>
            ) : null}
            {model?.state.owner ? (
              <p id="cf-owner" className="small muted">
                Owner: {model.state.owner}
              </p>
            ) : null}
            {model?.state.wins && model.state.wins.length > 0 ? (
              <p id="cf-wins" className="small">
                Better: {model.state.wins.join(", ")}.
              </p>
            ) : null}
            {model?.state.loses && model.state.loses.length > 0 ? (
              <p id="cf-loses" className="small">
                Worse: {model.state.loses.join(", ")}.
              </p>
            ) : null}
            {model?.conditional ? (
              <p id="cf-conditional" className="small">
                {model.conditional}
              </p>
            ) : null}
          </section>

          <section className="counterfactual__section" id="cf-card">
            <h3>The trial beside the baseline</h3>
            <dl className="counterfactual__facts">
              <dt>Decisive pool</dt>
              <dd id="cf-decisive-pool">{model?.decisivePoolText ?? "—"}</dd>
              <dt>Denominator</dt>
              <dd id="cf-denominator">{model?.denominator ?? "—"}</dd>
            </dl>
            <h4>Displaced work</h4>
            {model ? (
              <ul id="cf-displaced">
                {model.displaced.map((line) => (
                  <li key={line}>{line}</li>
                ))}
              </ul>
            ) : (
              <p className="small muted">Computing…</p>
            )}
            <h4>First reversal</h4>
            <p id="cf-reversal">{model?.firstReversal ?? "Computing…"}</p>
            {model?.basis ? (
              <p id="cf-basis" className="small muted">
                Basis: {model.basis.replace(/_/g, " ")}.
              </p>
            ) : null}
            {model?.overflow ? (
              <p id="cf-overflow" className="counterfactual__overflow small" role="status">
                {model.overflow}
              </p>
            ) : null}
          </section>

          <section
            className="counterfactual__section"
            id="cf-totals"
            data-generation={generationOfModel}
            data-revision={model?.revision ?? ""}
            data-pending={pending ? "true" : "false"}
          >
            <h3>Totals</h3>
            <p className="small muted" id="cf-totals-label">
              {pending && model
                ? `Last trusted totals at revision ${model.revision}; recomputing for the board on screen…`
                : model
                  ? `Totals at revision ${model.revision}.`
                  : "No trusted totals yet."}
            </p>
            <table className="compare-table" id="cf-totals-table">
              <thead>
                <tr>
                  <th scope="col">Measure</th>
                  <th scope="col">{model?.routed ? "Pinned route" : baselineName}</th>
                  <th scope="col">{candidateName}</th>
                  <th scope="col">Δ</th>
                </tr>
              </thead>
              <tbody>
                {(model?.totals ?? []).map((row) => (
                  <tr key={row.label} data-row={row.label}>
                    <th scope="row">{row.label}</th>
                    <td>{row.baseline}</td>
                    <td>{row.candidate}</td>
                    <td>{row.delta ?? "—"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            {model ? (
              <p className="hint small">
                A flip changes the trial, never the baseline; every change is one undoable edit.
              </p>
            ) : null}
          </section>

          <section className="counterfactual__section" id="cf-flips-block">
            <h3>Where the answer changes</h3>
            <div className="counterfactual__picker">
              <label className="mini-field" htmlFor="cf-input">
                <span>Input</span>
                <select
                  id="cf-input"
                  value={sweepKind}
                  onChange={(event) => setSweepKind(event.target.value as FlipInputKind)}
                >
                  {routedBoard ? (
                    <option value="exceptions">Exception mix</option>
                  ) : (
                    <>
                      <option value="requestedUnits">Requested units</option>
                      <option value="availableMinutes">Pool available minutes</option>
                      <option value="activeMinutes">Process active minutes</option>
                    </>
                  )}
                </select>
              </label>
              {!routedBoard && sweepKind === "activeMinutes" ? (
                <label className="mini-field" htmlFor="cf-process">
                  <span>Process card</span>
                  <select
                    id="cf-process"
                    value={processId}
                    onChange={(event) => setProcessId(event.target.value)}
                  >
                    {processes.map((node) => (
                      <option key={node.id} value={node.id}>
                        {node.data.title}
                      </option>
                    ))}
                  </select>
                </label>
              ) : null}
            </div>
            <p className="small muted" id="cf-tested">
              {model?.tested
                ? `Tested ${model.tested.from}–${model.tested.to} ${model.tested.unit}.`
                : "No range has been read yet."}
            </p>
            <div id="cf-flips" role="group" aria-label="Flip points">
              {(model?.flips ?? []).map((flip) => (
                <button
                  key={flip.value}
                  id={`cf-flip-${flip.value}`}
                  type="button"
                  className="button button--quiet small"
                  data-flip-value={flip.value}
                  data-flip-previous={flip.previous}
                  aria-pressed={selected?.value === flip.value}
                  onClick={() => setSelected(flip)}
                >
                  {flip.after === "unknown" ? "Count crosses" : "Flip"} at {flip.value} {model?.flipInput.unit}
                </button>
              ))}
            </div>
            {model && model.flips.length === 0 ? (
              <p id="cf-no-flip" className="small muted">
                No reversal established in the tested range.
              </p>
            ) : null}
            {selected && model ? (
              <div id="cf-flip-pair" className="counterfactual__pair" role="group" aria-label={`Flip at ${selected.value}`}>
                <p id="cf-flip-input" className="small">
                  Input: {model.flipInput.label}
                </p>
                <p id="cf-flip-sentence">{selected.sentence}</p>
                <div className="row">
                  <button
                    id="cf-flip-left"
                    type="button"
                    className="button button--quiet small"
                    data-value={selected.previous}
                    onClick={() => applyFlip(selected, "previous")}
                  >
                    At {selected.previousText}: {winnerText(selected, "before", model.routed)}
                  </button>
                  <button
                    id="cf-flip-right"
                    type="button"
                    className="button button--quiet small"
                    data-value={selected.value}
                    onClick={() => applyFlip(selected, "value")}
                  >
                    At {selected.valueText}: {winnerText(selected, "after", model.routed)}
                  </button>
                </div>
              </div>
            ) : null}
            {applied ? (
              <p id="cf-flip-applied" className="small" role="status">
                {applied}
              </p>
            ) : null}
          </section>

          <section
            className="counterfactual__section"
            id="cf-diff"
            data-added={model?.diff.nodes.added.length ?? 0}
            data-removed={model?.diff.nodes.removed.length ?? 0}
            data-changed={model?.diff.nodes.changed.length ?? 0}
            data-generation={generationOfModel}
            data-pending={pending ? "true" : "false"}
          >
            <h3>Changed assumptions</h3>
            {model && model.assumptions.length > 0 ? (
              <ul id="cf-assumptions">
                {model.assumptions.map((change) => (
                  <li key={`${change.nodeId}-${change.kind}-${change.field}`}>
                    {assumptionText(change, currency)}
                  </li>
                ))}
              </ul>
            ) : (
              <p id="cf-assumptions" className="small muted">
                No assumption changed: the trial changes no value that rests on an assumption.
              </p>
            )}
            <h4>Changed wires</h4>
            {model && model.diff.edges.added.length + model.diff.edges.removed.length + model.diff.edges.changed.length > 0 ? (
              <ul id="cf-wires">
                {model.diff.edges.added.map((edge) => (
                  <li key={`add-${edge.key}`} data-wire="added">
                    + {edge.text}
                  </li>
                ))}
                {model.diff.edges.removed.map((edge) => (
                  <li key={`removed-${edge.key}`} data-wire="removed">
                    − {edge.text}
                  </li>
                ))}
                {model.diff.edges.changed.map((edge) => (
                  <li key={`changed-${edge.key}`} data-wire="changed">
                    ~ {edge.text} ({edge.fields.join(", ")})
                  </li>
                ))}
              </ul>
            ) : (
              <p id="cf-wires" className="small muted">
                No wire changed.
              </p>
            )}
            <p className="small muted" id="cf-cards">
              Cards: +{model?.diff.nodes.added.length ?? 0} added, −
              {model?.diff.nodes.removed.length ?? 0} removed,{" "}
              {model?.diff.nodes.changed.length ?? 0} changed.
            </p>
          </section>

          <section className="counterfactual__section" id="cf-baseline">
            <h3>Baseline · {baselineName}</h3>
            <p className="small muted" id="baseline-board-note">
              Read-only. The same removed cards are ghosted on the canvas at the canvas&apos;s
              own zoom and selection; this board is the baseline at its own fit.
            </p>
            <div id="baseline-board" className="baseline-board" aria-label={`${baselineName}, read-only baseline`}>
              <ReactFlow
                nodes={baselineNodes}
                edges={baselineEdges}
                nodeTypes={baselineNodeTypes}
                nodesDraggable={false}
                nodesConnectable={false}
                elementsSelectable={false}
                zoomOnScroll={false}
                zoomOnPinch={false}
                panOnDrag={false}
                panOnScroll={false}
                fitView
                fitViewOptions={{ padding: 0.2 }}
                proOptions={{ hideAttribution: true }}
              >
                <Background gap={22} size={1} color="#d8d2c4" />
              </ReactFlow>
            </div>
            <p className="hint small" id="cf-baseline-path">
              Back to baseline keeps this trial branch saved; the branch selector reopens it.
            </p>
          </section>
        </>
      )}
    </aside>
  );
}
