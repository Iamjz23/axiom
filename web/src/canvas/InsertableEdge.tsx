import {
  BaseEdge,
  EdgeLabelRenderer,
  getSmoothStepPath,
  getBezierPath,
  type EdgeProps,
} from "@xyflow/react";
import type { Layer } from "../domain/types";
import type { TraceHighlight } from "../domain/traceTour";

/**
 * W5a/W5b: every wire is one custom edge so the label can carry controls that a
 * text label cannot: the "+" insertion affordance, the routed arm count that
 * opens its case set, and the layer-specific reading. The path itself and the
 * pointer target stay React Flow's.
 */
export type RouteEdgeArm = "standard" | "exception";

export type RouteEdgeData = {
  /** Static reading for this layer: "minutes", "annotation: material", ... */
  label?: string;
  description?: string;
  curved?: boolean;
  reading?: string;
  probing?: boolean;
  flagged?: boolean;
  private?: boolean;
  step?: TraceHighlight | null;
  /** The layer-specific sentence shown on a selected decision wire. */
  decision?: string;
  layer?: Layer;
  /** The split arm this wire carries, when its source is a decision. */
  arm?: RouteEdgeArm | null;
  /** The routed count for that arm, when the Work layer has one. */
  count?: number | null;
  /** A volume wire can take a step in its middle. */
  insertable?: boolean;
  /** W5c.1: this wire was added, changed or removed by the trial. */
  diff?: "added" | "changed" | "removed";
  onInsert?: (edgeId: string) => void;
  onOpenCases?: (edgeId: string, arm: RouteEdgeArm) => void;
};

export function InsertableEdge({
  id,
  sourceX,
  sourceY,
  targetX,
  targetY,
  sourcePosition,
  targetPosition,
  markerEnd,
  style,
  interactionWidth,
  data,
}: EdgeProps) {
  const route = (data ?? {}) as RouteEdgeData;
  const geometry = route.curved ? getBezierPath : getSmoothStepPath;
  const [path, labelX, labelY] = geometry({
    sourceX,
    sourceY,
    targetX,
    targetY,
    sourcePosition,
    targetPosition,
  });
  const count = typeof route.count === "number" ? route.count : null;
  return (
    <>
      <BaseEdge
        id={id}
        path={path}
        markerEnd={markerEnd}
        style={style}
        interactionWidth={interactionWidth}
      />
      {route.reading && !route.private && !route.step && (
        <path className="wire-response" key={route.reading} d={path} fill="none"
          stroke={style?.stroke} strokeWidth="6" pointerEvents="none" aria-hidden="true" />
      )}
      {route.step && route.step.motionMs > 0 && (
        <circle className="trace-token" key={route.step.stepKey} r={5.5} fill="#b9dbff" stroke="#438dff"
          strokeWidth={2} pointerEvents="none" aria-hidden="true" data-token-edge={id}>
          <animateMotion path={path} dur={route.step.motionMs + "ms"} fill="freeze" />
        </circle>
      )}
      <EdgeLabelRenderer>
        <div
          className={`route-edge-label${route.layer ? ` route-edge-label--${route.layer}` : ""}`}
          data-edge-label={id}
          data-xray={route.flagged || undefined}
          title={route.description || undefined}
          style={{
            transform: `translate(-50%, -50%) translate(${labelX}px, ${labelY}px)`,
          }}
        >
          {route.private && <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="#edc565" strokeWidth="1.6" role="img" aria-label="Private boundary">
            <rect x="3" y="7" width="10" height="7" rx="2" /><path d="M5 7V5a3 3 0 0 1 6 0v2"/>
          </svg>}
          {route.label ? (
            <span className="route-edge-label__text">{route.label}</span>
          ) : null}
          {route.decision ? (
            <span className="route-edge-label__decision">{route.decision}</span>
          ) : null}
          {route.diff ? (
            <span
              className={`route-edge-label__diff route-edge-label__diff--${route.diff}`}
              data-edge-diff={id}
            >
              {route.diff}
            </span>
          ) : null}
          {route.arm && count !== null ? (
            <button
              id={`route-count-${id}`}
              disabled={route.probing}
              type="button"
              className="route-edge-label__count"
              aria-label={`${count} cases on the ${route.arm} arm.${route.probing ? "" : " Show the contributing case set."}`}
              onClick={(event) => {
                event.stopPropagation();
                route.onOpenCases?.(id, route.arm as RouteEdgeArm);
              }}
            >
              {count} {count === 1 ? "case" : "cases"}
            </button>
          ) : null}
          {route.insertable ? (
            <button
              id={`insert-edge-${id}`}
              type="button"
              className="route-edge-label__add"
              aria-label="Insert a step or split on this volume wire"
              title="Insert on this wire"
              onClick={(event) => {
                event.stopPropagation();
                route.onInsert?.(id);
              }}
            >
              +
            </button>
          ) : null}
        </div>
      </EdgeLabelRenderer>
    </>
  );
}
