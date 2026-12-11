import type { EdgeDetail } from "../domain/edgeDetail";
import { decisionReading, layerContract, moneyChain, routedCountFor } from "../domain/layers";
import type { Projection } from "../domain/project";
import type { RoutedSummary } from "../domain/routedSummary";
import type { BoardEdge, BoardNode, ContextLabel, Layer } from "../domain/types";

const CONTEXT_LABELS: ContextLabel[] = ["money", "information", "material", "decision"];

/**
 * The inspector for a selected wire (W4a.5, W5b). Removing goes through the same
 * `deleteEdge` as the Wires list: one `record()`, so one undo restores it. The
 * layer decides which contract is stated; an annotation keeps its own kind and
 * edit path.
 */
export function EdgeInspector({
  detail,
  layer,
  nodes,
  edges,
  summary,
  projection,
  onRemove,
  onSelectEnd,
  onDeselect,
  onSetContext,
  onIsolateCohort,
  onOpenSource,
}: {
  detail: EdgeDetail;
  layer: Layer;
  nodes: BoardNode[];
  edges: BoardEdge[];
  summary: RoutedSummary | null;
  projection: Projection;
  onRemove: () => void;
  onSelectEnd: (nodeId: string) => void;
  onDeselect: () => void;
  onSetContext: (label: ContextLabel) => void;
  /** Show the cases this wire's arm carries on the board. */
  onIsolateCohort: (arm: "standard" | "exception") => void;
  /** Open the claim's source at its anchored span; the drawer offers the way back. */
  onOpenSource: (focus: { id: string; start: number; end: number }, invokerId: string) => void;
}) {
  const edge = edges.find((candidate) => candidate.id === detail.id);
  const reading = edge ? decisionReading(edge, nodes, edges) : null;
  const money = moneyChain(nodes, summary, projection);
  const armCount = edge && detail.cohort.kind === "arm" ? routedCountFor(edge, nodes, summary) : null;
  return (
    <div
      className="edge-inspector"
      id="edge-inspector"
      role="region"
      aria-label="Selected wire"
      tabIndex={-1}
      data-testid="edge-inspector"
      data-edge={detail.id}
      data-relation={detail.relation}
      data-layer={layer}
    >
      <h3 id="edge-title">Wire: {detail.relationLabel}</h3>
      <dl>
        <dt>Relation</dt>
        <dd id="edge-relation">
          {detail.relationLabel}
          {detail.arm ? ` (${detail.arm} arm)` : ""}
        </dd>
        <dt>From</dt>
        <dd>
          <button
            id="edge-source"
            type="button"
            className="quiet small"
            onClick={() => onSelectEnd(detail.source.id)}
          >
            {detail.source.title}
          </button>{" "}
          <span className="small muted">{detail.source.family}</span>
        </dd>
        <dt>To</dt>
        <dd>
          <button
            id="edge-target"
            type="button"
            className="quiet small"
            onClick={() => onSelectEnd(detail.target.id)}
          >
            {detail.target.title}
          </button>{" "}
          <span className="small muted">{detail.target.family}</span>
        </dd>
        <dt>Arithmetic</dt>
        <dd id="edge-arithmetic">
          {detail.carriesVolume
            ? "Enters the arithmetic as volume."
            : detail.annotation
              ? "Annotation only — never enters the arithmetic."
              : "Does not enter the arithmetic."}
        </dd>
        <dt>Contract</dt>
        <dd id="edge-contract">{detail.contract}</dd>
        {detail.annotation ? (
          <div className="annotation-edit">
            <dt>Annotation kind</dt>
            <dd>
              <select
                id="edge-context-label"
                aria-label="Annotation kind"
                value={detail.contextLabel ?? "information"}
                onChange={(event) => onSetContext(event.target.value as ContextLabel)}
              >
                {CONTEXT_LABELS.map((label) => (
                  <option key={label} value={label}>
                    {label}
                  </option>
                ))}
              </select>
              <span className="small muted">
                Changing an annotation leaves the semantic digest unchanged.
              </span>
            </dd>
          </div>
        ) : null}
        <dt>Cohort</dt>
        <dd id="edge-cohort" data-cohort={detail.cohort.kind}>
          {detail.cohort.kind === "arm" ? (
            <>
              <span id="edge-cohort-text">
                The cases on the {detail.cohort.arm} arm
                {armCount ? `: ${armCount.count} ${armCount.count === 1 ? "case" : "cases"}` : ""}.
              </span>{" "}
              <button
                id="edge-isolate-cohort"
                type="button"
                className="button button--quiet"
                onClick={() => onIsolateCohort((detail.cohort as { arm: "standard" | "exception" }).arm)}
              >
                Isolate this cohort
              </button>
            </>
          ) : detail.cohort.kind === "whole-route" ? (
            <span id="edge-cohort-text">
              Every case that reaches “{detail.source.title}”; no split divides it further.
            </span>
          ) : (
            <span id="edge-cohort-text">{detail.cohort.reason}</span>
          )}
        </dd>
        <dt>Evidence</dt>
        <dd id="edge-evidence">
          {detail.evidence.length === 0 ? (
            <span className="muted">No claim is attached to either end.</span>
          ) : (
            <ul className="log-list">
              {detail.evidence.map((item) => (
                <li key={item.id} data-evidence={item.id}>
                  <strong>{item.title}</strong> · {item.review}
                  {item.sourceTitle ? ` · ${item.sourceTitle}` : ""}
                  {item.quote ? <blockquote className="small">{item.quote}</blockquote> : null}
                  {item.sourceId ? (
                    <button
                      id={`edge-open-source-${item.id}`}
                      type="button"
                      className="button button--quiet"
                      onClick={() =>
                        onOpenSource(
                          {
                            id: item.sourceId as string,
                            start: item.sourceStart ?? 0,
                            end: item.sourceEnd ?? 0,
                          },
                          `edge-open-source-${item.id}`,
                        )
                      }
                    >
                      Open source{item.sourceTitle ? `: ${item.sourceTitle}` : ""}
                    </button>
                  ) : (
                    <span className="small muted"> No source is anchored to this claim.</span>
                  )}
                </li>
              ))}
            </ul>
          )}
        </dd>
      </dl>

      <section id="edge-layer-contract" data-layer={layer} aria-label={`${layer} layer contract`}>
        <h4>{layer === "work" ? "Work" : layer === "decision" ? "Decision" : "Money"} layer</h4>
        <p id="edge-layer-text">
          {edge
            ? layerContract(layer, edge, nodes, edges, { summary, projection })
            : detail.contract}
        </p>
        {layer === "decision" && reading ? (
          <>
            <p id="edge-authority">Authority source: {reading.authority}</p>
            <p id="edge-observed-decision">Observed decision: {reading.observed}</p>
            <p id="edge-missing-approval">Missing approval: {reading.missing}</p>
            <p id="edge-reversal">What would reverse this? {reading.reversal}</p>
          </>
        ) : null}
        {layer === "money" ? (
          <>
            <p id="edge-money-projected">Projected contribution: {money.projected}</p>
            <p id="edge-money-observed">Observed cash: {money.observedCash}</p>
            <p id="edge-money-record">Dated collections: the Field outcomes ledger, not this wire.</p>
          </>
        ) : null}
      </section>

      <div className="edge-inspector__actions">
        <button
          id="remove-selected-edge"
          type="button"
          className="button button--quiet"
          aria-label={`Remove wire: ${detail.summary}`}
          onClick={onRemove}
        >
          Remove wire
        </button>
        <button id="edge-deselect" type="button" className="button button--quiet" onClick={onDeselect}>
          Done
        </button>
      </div>
    </div>
  );
}
