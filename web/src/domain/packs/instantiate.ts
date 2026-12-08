import type { Seed } from "../seeds";
import { packRef, type PackRef, type ScenarioPack } from "./manifest";

/**
 * Pack-local ids become editable graph ids here, once. Every card and wire gets
 * the pack prefix, so two instantiations never share an identifier and a later
 * pack release can add a card without reusing an old one. A fork keeps the
 * instantiated identifiers, as the handbook requires.
 */

export type Instantiation = Seed & { pack: PackRef };

export function remapId(prefix: string, localId: string): string {
  return `${prefix}-${localId}`;
}

/**
 * A pack is module-level data shared by every instantiation. Copying one level
 * of `data` is not enough: `gates`, `fieldMeta`, `provenance` and a register
 * are all objects a caller can edit, so two copies would edit each other and the
 * catalog itself would drift. Handbook 9 item 2 requires independent state.
 */
function deepCopy<T>(value: T): T {
  if (Array.isArray(value)) return value.map((item) => deepCopy(item)) as unknown as T;
  if (value && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value as Record<string, unknown>).map(([key, item]) => [key, deepCopy(item)]),
    ) as T;
  }
  return value;
}

export function instantiatePack(pack: ScenarioPack, options: { title?: string } = {}): Instantiation {
  const prefix = pack.idPrefix;
  const nodes = pack.graph.nodes.map((node) => ({
    ...node,
    id: remapId(prefix, node.id),
    position: { ...node.position },
    data: deepCopy(node.data),
  }));
  const edges = pack.graph.edges.map((edge) => ({
    id: remapId(prefix, edge.id),
    source: remapId(prefix, edge.source),
    target: remapId(prefix, edge.target),
    sourceHandle: edge.sourceHandle ?? undefined,
    targetHandle: edge.targetHandle ?? undefined,
    relation: edge.relation,
    ...(edge.contextLabel ? { contextLabel: edge.contextLabel } : {}),
  }));
  return {
    title: options.title?.trim() || pack.title,
    mode: "business",
    nodes,
    edges,
    pack: packRef(pack),
  };
}

/** The card id inside the source graph that an instantiated id came from. */
export function localIdOf(prefix: string, instantiatedId: string): string {
  return instantiatedId.startsWith(`${prefix}-`)
    ? instantiatedId.slice(prefix.length + 1)
    : instantiatedId;
}
