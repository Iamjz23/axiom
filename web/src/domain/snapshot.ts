import type { BoardEdge, BoardNode, CardData, ContextLabel, Relation } from "../domain/types";

/** The wire shape shared with `api/axiom/graph.py`. */
export type GraphPayload = {
  schema_version: 1 | 2 | 3 | 4;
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

export function toGraphPayload(
  nodes: BoardNode[], edges: BoardEdge[], storedVersion: GraphPayload["schema_version"] = 1,
): GraphPayload {
  return {
    // Preserve Studio's serial v2 graphs too. A legacy v1 graph upgrades only for a split.
    schema_version: storedVersion >= 3 ? storedVersion : storedVersion === 2 || nodes.some((node) => node.data.family === "decision") ? 2 : 1,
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

/** Legacy comparison, live proposals and export cannot consume a plan as a single split. */
export function fromGraphPayload(graph: GraphPayload) {
  if (graph.schema_version >= 3) throw new Error("Open this two-decision plan in its own workspace.");
  return fromBoardPayload(graph);
}

/** Only version-aware consumers may hydrate graph v3. */
export function fromBoardPayload(graph: GraphPayload): {
  nodes: BoardNode[];
  edges: BoardEdge[];
  requestedUnits: number;
} {
  if (![1,2,3,4].includes(graph.schema_version)) throw new Error("Unsupported graph version.");
  if (graph.schema_version !== 4 && graph.nodes.some(n => "extraResources" in n.data || "retryEvents" in n.data))
    throw new Error("Joint work and retry events require a schema 4 child.");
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
