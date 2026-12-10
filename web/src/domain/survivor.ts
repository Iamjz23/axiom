/**
 * Nearest-survivor focus (UX-02): when the selected object disappears (a delete,
 * an undo, a refresh), focus moves to the closest card that is still there and a
 * live message says what changed. Pure, so it can be tested without a browser.
 */

export type SurvivorNode = { id: string; data?: { title?: unknown } };
export type SurvivorEdge = {
  id?: string;
  source: string;
  target: string;
  relation?: string;
};

export type SurvivorGraph = { nodes: SurvivorNode[]; edges: SurvivorEdge[] };

export type SurvivorPrev = SurvivorGraph & {
  /** A card id, or an edge id when a wire was the selected object. */
  selectedId: string | null;
};

function idOrder(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

/**
 * The id to focus after `removedIds` are gone, or null when nothing survives.
 *
 * Distance is the number of wires between two cards in the *previous* graph,
 * following any wire in either direction and passing through removed cards (the
 * removed card's own neighbours are still near it). Among equally near cards the
 * one reached by a first hop upstream wins, then the lower id. A card that has
 * no path at all to the selection is a last resort: the lowest surviving id.
 * If the selected card itself survived, it is returned unchanged.
 */
export function nearestSurvivor(
  prev: SurvivorPrev,
  removedIds: string[],
  next: { nodes: SurvivorNode[]; edges?: SurvivorEdge[] },
): string | null {
  const removed = new Set(removedIds);
  const alive = new Set(next.nodes.map((node) => node.id));
  const survives = (id: string) => alive.has(id) && !removed.has(id);
  const survivors = [...alive].filter(survives).sort(idOrder);
  if (survivors.length === 0) return null;
  const selected = prev.selectedId;
  if (selected === null) return null;
  if (survives(selected)) return selected;

  // Seeds: the card itself, or both ends of the selected wire (source = upstream).
  const seeds: Array<{ id: string; side: 0 | 1 }> = [];
  const selectedNode = prev.nodes.some((node) => node.id === selected);
  const selectedEdge = prev.edges.find((edge) => edge.id === selected);
  if (selectedNode) seeds.push({ id: selected, side: 0 });
  else if (selectedEdge) {
    seeds.push({ id: selectedEdge.source, side: 0 });
    seeds.push({ id: selectedEdge.target, side: 1 });
  } else {
    // Selection unknown to the previous graph; nothing to measure from.
    return survivors[0];
  }

  const incoming = new Map<string, string[]>();
  const outgoing = new Map<string, string[]>();
  for (const edge of prev.edges) {
    incoming.set(edge.target, [...(incoming.get(edge.target) ?? []), edge.source]);
    outgoing.set(edge.source, [...(outgoing.get(edge.source) ?? []), edge.target]);
  }

  // Breadth-first; `side` is the direction of the first hop (0 upstream, 1
  // downstream), and the best side seen at the shortest distance is kept.
  const distance = new Map<string, number>();
  const side = new Map<string, 0 | 1>();
  let frontier: string[] = [];
  for (const seed of seeds) {
    if (!distance.has(seed.id)) {
      distance.set(seed.id, 0);
      side.set(seed.id, seed.side);
      frontier.push(seed.id);
    } else if (seed.side < (side.get(seed.id) as number)) {
      side.set(seed.id, seed.side);
    }
  }
  let depth = 0;
  while (frontier.length > 0) {
    const reached = new Map<string, 0 | 1>();
    for (const id of frontier) {
      const inheritedSide = side.get(id) as 0 | 1;
      const visit = (other: string, hop: 0 | 1) => {
        if (distance.has(other)) return;
        // At the selection itself the first hop decides the side; afterwards the
        // side is inherited so a whole upstream branch ranks as upstream.
        const nextSide = depth === 0 && selectedNode ? hop : inheritedSide;
        const best = reached.get(other);
        if (best === undefined || nextSide < best) reached.set(other, nextSide);
      };
      for (const other of incoming.get(id) ?? []) visit(other, 0);
      for (const other of outgoing.get(id) ?? []) visit(other, 1);
    }
    depth += 1;
    frontier = [];
    for (const [id, nextSide] of reached) {
      distance.set(id, depth);
      side.set(id, nextSide);
      frontier.push(id);
    }
  }

  const candidates = survivors
    .filter((id) => distance.has(id))
    .sort(
      (left, right) =>
        (distance.get(left) as number) - (distance.get(right) as number) ||
        (side.get(left) as number) - (side.get(right) as number) ||
        idOrder(left, right),
    );
  return candidates[0] ?? survivors[0];
}

function titleOf(node: SurvivorNode | undefined, fallback: string): string {
  const title = node?.data?.title;
  return typeof title === "string" && title.trim() ? title : fallback;
}

/**
 * "X was removed; focus moved to Y". Titles shared by another card carry the id,
 * and several removals are summarised by the one that was selected.
 */
export function survivorMessage(input: {
  prev: SurvivorPrev;
  removedIds: string[];
  survivorId: string | null;
  next: { nodes: SurvivorNode[] };
  /** "refresh" when the saved graph came back without the object, not a delete. */
  cause?: "removed" | "refresh";
}): string {
  const { prev, removedIds, survivorId, next, cause = "removed" } = input;
  const selected = prev.selectedId;
  const titleCounts = (nodes: SurvivorNode[]) => {
    const counts = new Map<string, number>();
    for (const node of nodes) {
      const title = titleOf(node, node.id);
      counts.set(title, (counts.get(title) ?? 0) + 1);
    }
    return counts;
  };
  const labelIn = (nodes: SurvivorNode[], id: string): string => {
    const node = nodes.find((candidate) => candidate.id === id);
    const title = titleOf(node, id);
    return (titleCounts(nodes).get(title) ?? 0) > 1 ? `${title} (${id})` : title;
  };

  let subject: string;
  const edge = selected ? prev.edges.find((candidate) => candidate.id === selected) : undefined;
  if (selected && !prev.nodes.some((node) => node.id === selected) && edge) {
    subject = `The wire from ${labelIn(prev.nodes, edge.source)} to ${labelIn(prev.nodes, edge.target)}`;
  } else if (selected && prev.nodes.some((node) => node.id === selected)) {
    subject = labelIn(prev.nodes, selected);
  } else {
    const first = removedIds[0];
    subject = first ? labelIn(prev.nodes, first) : "The selection";
  }
  const others = Math.max(0, removedIds.length - 1);
  const lead = others > 0 ? `${subject} and ${others} other${others === 1 ? "" : "s"}` : subject;
  if (cause === "refresh") {
    const verb = others > 0 ? "are" : "is";
    if (survivorId === null) return `${lead} ${verb} no longer in the saved graph; nothing is left to focus`;
    return `${lead} ${verb} no longer in the saved graph; focus moved to ${labelIn(next.nodes, survivorId)}`;
  }
  const verb = others > 0 ? "were" : "was";
  if (survivorId === null) return `${lead} ${verb} removed; nothing is left to focus`;
  return `${lead} ${verb} removed; focus moved to ${labelIn(next.nodes, survivorId)}`;
}
