import type { BoardEdge, BoardNode, CardData, ContextLabel, Relation } from "../domain/types";

/** The wire shape shared with `api/axiom/graph.py`. */
export type GraphPayload = {
  schema_version: 1 | 2;
  nodes: Array<{
    id: string;
    type: "card";
    position: { x: number; y: number };
    data: CardData;
  }>;
  edges: Array<{
    id: string;
    source: string;
    target: string;
    sourceHandle?: string | null;
    targetHandle?: string | null;
    relation: Relation;
    contextLabel?: ContextLabel | null;
  }>;
};

export function toGraphPayload(nodes: BoardNode[], edges: BoardEdge[]): GraphPayload {
  return {
    // A split needs schema 2; a graph without one keeps the serial version so an
    // existing project never changes shape just by being saved.
    schema_version: nodes.some((node) => node.data.family === "decision") ? 2 : 1,
    nodes: nodes.map((node) => ({
      id: node.id,
      type: "card",
      position: { x: node.position.x, y: node.position.y },
      data: node.data,
    })),
    edges: edges.map((edge) => ({
      id: edge.id,
      source: edge.source,
      target: edge.target,
      sourceHandle: edge.sourceHandle ?? null,
      targetHandle: edge.targetHandle ?? null,
      relation: edge.relation,
      ...(edge.contextLabel ? { contextLabel: edge.contextLabel } : {}),
    })),
  };
}

export function fromGraphPayload(graph: GraphPayload): {
  nodes: BoardNode[];
  edges: BoardEdge[];
  requestedUnits: number;
} {
  const nodes: BoardNode[] = graph.nodes.map((node) => ({
    id: node.id,
    type: "card",
    position: node.position,
    data: node.data,
  }));
  const edges: BoardEdge[] = graph.edges.map((edge) => ({
    id: edge.id,
    source: edge.source,
    target: edge.target,
    sourceHandle: edge.sourceHandle ?? undefined,
    targetHandle: edge.targetHandle ?? undefined,
    relation: edge.relation,
    ...(edge.contextLabel ? { contextLabel: edge.contextLabel } : {}),
  }));
  const demand = nodes.find((node) => node.data.family === "demand");
  return {
    nodes,
    edges,
    requestedUnits: typeof demand?.data.requestedUnits === "number" ? demand.data.requestedUnits : 0,
  };
}
