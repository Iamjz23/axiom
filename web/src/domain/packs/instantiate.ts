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

export function instantiatePack(pack: ScenarioPack, options: { title?: string } = {}): Instantiation {
  const prefix = pack.idPrefix;
  const nodes = pack.graph.nodes.map((node) => ({
    ...node,
    id: remapId(prefix, node.id),
    position: { ...node.position },
    data: { ...node.data },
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
