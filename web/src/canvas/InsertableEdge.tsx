import {
  BaseEdge,
  EdgeLabelRenderer,
  getSmoothStepPath,
  type EdgeProps,
} from "@xyflow/react";
import type { Layer } from "../domain/types";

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
  const [path, labelX, labelY] = getSmoothStepPath({
    sourceX,
    sourceY,
    targetX,
    targetY,
    sourcePosition,
    targetPosition,
  });
  const route = (data ?? {}) as RouteEdgeData;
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
      <EdgeLabelRenderer>
        <div
          className={`route-edge-label${route.layer ? ` route-edge-label--${route.layer}` : ""}`}
          data-edge-label={id}
          style={{
            transform: `translate(-50%, -50%) translate(${labelX}px, ${labelY}px)`,
          }}
        >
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
              type="button"
              className="route-edge-label__count"
              aria-label={`${count} cases on the ${route.arm} arm. Show the contributing case set.`}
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
