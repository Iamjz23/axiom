import type { BoardEdge, BoardNode, Relation } from "./types";
import { timeStage } from "./solverTiming";

/**
 * The semantic digest (UX-02, UX-04, UX-08).
 *
 * `comparisonInputsFingerprint` hashes the whole payload, so moving a card or
 * drawing a context wire changes it. This digest hashes only what can change a
 * computed answer: which cards exist, what each card's content is, and which
 * wires carry volume or minutes. Cosmetic state, positions, selection, measured
 * sizes and annotation wires are left out, so a drag frame or an annotation edit
 * leaves it unchanged while a route edit or a numeric field changes it.
 *
 * It is a *different* fingerprint from the one a freeze uses and does not
 * replace it; the two answer different questions.
 */

/**
 * Wires the engine executes: `flows_to` carries volume (the serial path and the
 * routed arms) and `uses_resource` assigns a process to its pool
 * (`projectGraph` wiredPool). Evidence, action and context wires do not feed the
 * arithmetic; they annotate it.
 */
const ENGINE_RELATIONS: ReadonlySet<Relation> = new Set<Relation>(["flows_to", "uses_resource"]);

export function isEngineEdge(edge: Pick<BoardEdge, "relation">): boolean {
  return ENGINE_RELATIONS.has(edge.relation);
}

/** A wire that describes something the engine cannot execute (UX-04). */
export function isAnnotationEdge(edge: Pick<BoardEdge, "relation">): boolean {
  return !isEngineEdge(edge);
}

/** Card fields that only change how a card reads, never what it computes. */
const COSMETIC_DATA_FIELDS: ReadonlySet<string> = new Set([
  "subtitle",
  "detail",
  "tag",
  "analogy",
  // Derived records, as in comparisonInputsFingerprint: writing a verdict into
  // the branch must not invalidate the inputs it was computed from.
  "candidates",
  "pilotOffer",
  "offerOptions",
  "scenarios",
]);

const DEFAULT_HANDLES: Record<Relation, { sourceHandle: string; targetHandle: string }> = {
  flows_to: { sourceHandle: "volume_out", targetHandle: "volume_in" },
  uses_resource: { sourceHandle: "resource_out", targetHandle: "resource_in" },
  attaches_evidence: { sourceHandle: "evidence_out", targetHandle: "evidence_in" },
  targets: { sourceHandle: "action_out", targetHandle: "action_in" },
  context: { sourceHandle: "context_out", targetHandle: "context_in" },
};

export type SemanticOptions = {
  /**
   * Keep card titles. Titles do not change arithmetic but they appear inside
   * diagnostic and driver sentences, so a memo that caches such text should pass
   * `titles: true`. Default false: a rename leaves the digest unchanged.
   */
  titles?: boolean;
};

function compare(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

/** JSON with sorted keys; `undefined` members are dropped, like a save round trip. */
function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map((item) => canonical(item)).join(",")}]`;
  if (value && typeof value === "object") {
    const entries = Object.entries(value as Record<string, unknown>)
      .filter(([, item]) => item !== undefined)
      .sort(([left], [right]) => compare(left, right))
      .map(([key, item]) => `${JSON.stringify(key)}:${canonical(item)}`);
    return `{${entries.join(",")}}`;
  }
  return JSON.stringify(value) ?? "null";
}

function semanticNode(node: BoardNode, options: SemanticOptions): unknown {
  const data: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(node.data)) {
    if (value === undefined) continue;
    if (COSMETIC_DATA_FIELDS.has(key)) continue;
    if (key === "title" && !options.titles) continue;
    data[key] = value;
  }
  // The merge of duplicate gate ids is order-independent (project.ts), so the
  // list is a set.
  if (Array.isArray(data.gates)) {
    data.gates = [...(data.gates as unknown[])].sort((left, right) =>
      compare(canonical(left), canonical(right)),
    );
  }
  return { id: node.id, data };
}

function semanticEdge(edge: BoardEdge): string {
  const defaults = DEFAULT_HANDLES[edge.relation];
  return canonical({
    relation: edge.relation,
    source: edge.source,
    target: edge.target,
    sourceHandle: edge.sourceHandle ?? defaults?.sourceHandle ?? null,
    targetHandle: edge.targetHandle ?? defaults?.targetHandle ?? null,
  });
}

/** The canonical text the digest hashes; exposed so a test can read a difference. */
export function semanticCanonical(
  nodes: BoardNode[],
  edges: BoardEdge[],
  options: SemanticOptions = {},
): string {
  const nodeIds = new Set(nodes.map((node) => node.id));
  const semanticNodes = nodes
    .map((node) => semanticNode(node, options))
    .sort((left, right) =>
      compare((left as { id: string }).id, (right as { id: string }).id),
    );
  // A wire that points at a card that is not there computes nothing.
  const semanticEdges = edges
    .filter((edge) => isEngineEdge(edge) && nodeIds.has(edge.source) && nodeIds.has(edge.target))
    .map(semanticEdge)
    .sort(compare);
  return `{"edges":[${semanticEdges.join(",")}],"nodes":${canonical(semanticNodes)}}`;
}

/** cyrb53: a small deterministic 53-bit string hash. Not cryptographic. */
export function hashText(text: string, seed = 0): string {
  let h1 = 0xdeadbeef ^ seed;
  let h2 = 0x41c6ce57 ^ seed;
  for (let index = 0; index < text.length; index += 1) {
    const code = text.charCodeAt(index);
    h1 = Math.imul(h1 ^ code, 2654435761);
    h2 = Math.imul(h2 ^ code, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  const value = 4294967296 * (2097151 & h2) + (h1 >>> 0);
  return value.toString(36);
}

/**
 * A short digest of what the graph computes. Equal for graphs that differ only
 * in position, selection, measured size, array order, wire ids, annotation
 * wires, cosmetic text or derived records; different for any change to a route
 * wire, a card's content or the set of cards.
 */
export function semanticDigest(
  nodes: BoardNode[],
  edges: BoardEdge[],
  options: SemanticOptions = {},
): string {
  return timeStage("semantic", () => hashText(semanticCanonical(nodes, edges, options)));
}
