/**
 * Layout worker: deterministic bucketed layout for a visible subgraph.
 *
 * Runs off the main thread so a large projection never blocks typing or
 * selection. It is pure: same input, same positions, so a replay reproduces the
 * canvas. The caller discards results whose generation token is stale.
 */
type LayoutNode = { id: string; parent: string | null; title: string; type: string };
type LayoutEdge = { from: string; to: string };

export type LayoutRequest = {
  generation: number;
  bucket: number;
  nodes: LayoutNode[];
  edges: LayoutEdge[];
};

export type LayoutResponse = {
  generation: number;
  positions: Record<string, { x: number; y: number }>;
};

const COLUMN = 230;
const ROW = 96;

export function computeLayout(request: LayoutRequest): LayoutResponse {
  const { nodes, bucket } = request;
  const children = new Map<string | null, LayoutNode[]>();
  for (const node of nodes) {
    const key = node.parent;
    const list = children.get(key) ?? [];
    list.push(node);
    children.set(key, list);
  }
  for (const list of children.values()) {
    list.sort((a, b) => a.title.localeCompare(b.title) || a.id.localeCompare(b.id));
  }
  const positions: Record<string, { x: number; y: number }> = {};
  const columns = new Map<number, number>(); // depth -> next row index

  const place = (node: LayoutNode, depth: number): number => {
    const row = columns.get(depth) ?? 0;
    columns.set(depth, row + 1);
    let y = row * ROW;
    const kids = children.get(node.id) ?? [];
    for (const kid of kids) {
      y = Math.max(y, place(kid, depth + 1));
    }
    const x = Math.round((depth * COLUMN) / bucket) * bucket;
    positions[node.id] = { x, y: Math.round(y / bucket) * bucket };
    return y + ROW;
  };

  for (const root of children.get(null) ?? []) place(root, 0);
  // Anything whose parent is not in the visible set still needs a slot.
  for (const node of nodes) {
    if (!positions[node.id]) {
      const column = Object.keys(positions).length;
      positions[node.id] = { x: (column % 4) * COLUMN, y: ((column / 4) | 0) * ROW };
    }
  }
  return { generation: request.generation, positions };
}

const scope = self as unknown as {
  onmessage: ((event: MessageEvent<LayoutRequest>) => void) | null;
  postMessage: (message: LayoutResponse) => void;
};

scope.onmessage = (event) => {
  scope.postMessage(computeLayout(event.data));
};
