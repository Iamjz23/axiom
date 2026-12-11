import type { BoardEdge } from "./types";

/**
 * One-hop focus is a view, not an edit: it returns the ids to keep legible and
 * never rewrites the graph or its coordinates.
 */
export function neighborIds(edges: BoardEdge[], id: string | null): Set<string> | null {
  if (!id) return null;
  const visible = new Set<string>([id]);
  for (const edge of edges) {
    if (edge.source === id) visible.add(edge.target);
    if (edge.target === id) visible.add(edge.source);
  }
  return visible;
}
