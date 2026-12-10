import { useMemo } from "react";
import {
  Background,
  Controls,
  MarkerType,
  ReactFlow,
  type NodeTypes,
} from "@xyflow/react";
import "@xyflow/react/dist/style.css";
import { CardNode } from "./Card";
import { neighborIds } from "../domain/focus";
import type { BoardEdge, BoardNode } from "../domain/types";
import type { Relation } from "../domain/types";
import { useBlueprint } from "../state/blueprint";
import { useWorkspace } from "../state/workspace";

/** A wire is a thin target; this is the width of the invisible hit area around it. */
const EDGE_INTERACTION_WIDTH = 28;

const nodeTypes = { card: CardNode } satisfies NodeTypes;

const EDGE_LOOK: Record<Relation, { stroke: string; dash?: string; label?: string }> = {
  flows_to: { stroke: "#454a45" },
  uses_resource: { stroke: "#6f8468", dash: "4 4", label: "minutes" },
  attaches_evidence: { stroke: "#a8862f", dash: "2 5", label: "claim" },
  targets: { stroke: "#6d5b8c", dash: "7 4" },
  context: { stroke: "#8a6f4d", dash: "1 4" },
};

function styledEdges(edges: BoardEdge[], nodes: BoardNode[], selectedEdgeId: string | null): BoardEdge[] {
  const titleOf = (id: string): string => {
    const node = nodes.find((candidate) => candidate.id === id);
    return node?.data.title?.trim() ? node.data.title : id;
  };
  return edges.map((edge) => {
    const look = EDGE_LOOK[edge.relation] ?? EDGE_LOOK.flows_to;
    const kind =
      edge.relation === "context" ? edge.contextLabel ?? "annotation" : look.label ?? edge.relation;
    return {
      ...edge,
      type: "smoothstep",
      selected: edge.id === selectedEdgeId,
      interactionWidth: EDGE_INTERACTION_WIDTH,
      // Screen readers get the ends and the relation, not two raw ids.
      ariaLabel: `${titleOf(edge.source)} to ${titleOf(edge.target)} (${kind})`,
      label: edge.relation === "context" ? edge.contextLabel ?? "context" : look.label,
      labelStyle: { fill: look.stroke, fontSize: 11 },
      labelBgStyle: { fill: "#f7f4ed", fillOpacity: 0.9 },
      style: {
        stroke: look.stroke,
        strokeWidth: edge.id === selectedEdgeId ? 3 : 1.6,
        strokeDasharray: look.dash,
      },
      markerEnd: {
        type: MarkerType.ArrowClosed,
        color: look.stroke,
        width: 16,
        height: 16,
      },
    };
  });
}

export function Board() {
  const nodes = useBlueprint((state) => state.nodes);
  const edges = useBlueprint((state) => state.edges);
  const onNodesChange = useBlueprint((state) => state.onNodesChange);
  const onEdgesChange = useBlueprint((state) => state.onEdgesChange);
  const onConnect = useBlueprint((state) => state.connectFromConnection);
  const select = useBlueprint((state) => state.select);
  const selectEdge = useBlueprint((state) => state.selectEdge);
  const selectedEdgeId = useWorkspace((state) => state.selectedEdgeId);
  const selectedId = useBlueprint((state) => state.selectedId);
  const focusMode = useBlueprint((state) => state.focusMode);

  const drawnEdges = useMemo(() => styledEdges(edges, nodes, selectedEdgeId), [edges, nodes, selectedEdgeId]);
  const visible = useMemo(
    () => (focusMode ? neighborIds(edges, selectedId) : null),
    [focusMode, edges, selectedId],
  );
  const drawnNodes = useMemo(
    () =>
      nodes.map((node) => {
        const dimmed = visible !== null && !visible.has(node.id);
        return {
          ...node,
          selected: node.id === selectedId,
          className: dimmed ? "is-dimmed" : undefined,
          style: { ...node.style, opacity: dimmed ? 0.22 : 1 },
        };
      }),
    [nodes, selectedId, visible],
  );

  return (
    <div className="board" id="board" tabIndex={-1} aria-label="Blueprint canvas">
      <ReactFlow
        nodes={drawnNodes}
        edges={drawnEdges}
        nodeTypes={nodeTypes}
        onNodesChange={onNodesChange}
        onEdgesChange={onEdgesChange}
        onNodeClick={(_event, node) => select(node.id)}
        onEdgeClick={(_event, edge) => selectEdge(edge.id)}
        onPaneClick={() => select(null)}
        onConnect={onConnect}
        nodesConnectable
        deleteKeyCode={null}
        zoomOnScroll={false}
        preventScrolling={false}
        onInit={(instance) => {
          // React Flow measures node boxes after the first paint; fit once more
          // so the widest card is not clipped under the inspector.
          window.requestAnimationFrame(() => instance.fitView({ padding: 0.18 }));
        }}
        connectionLineStyle={{ stroke: "#454a45", strokeWidth: 1.6 }}
        fitView
        fitViewOptions={{ padding: 0.18 }}
        minZoom={0.3}
        maxZoom={1.6}
        proOptions={{ hideAttribution: true }}
      >
        <Background gap={22} size={1} color="#d8d2c4" />
        <Controls showInteractive={false} />
      </ReactFlow>
    </div>
  );
}
