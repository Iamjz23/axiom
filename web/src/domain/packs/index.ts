import { apExceptionPack } from "./data/apException";
import { apRoutedPack } from "./data/apRouted";
import { PLAYBOOK_PACKS } from "./data/playbooks";
import { retailOrderPack } from "./data/retailOrder";
import type { ScenarioPack } from "./manifest";
import { validatePack } from "./manifest";

/**
 * The catalog. One registry, one manifest, one instantiation path: a later
 * industry is data, never a second simulator. `PACKS` is ordered by decision
 * only for display; every lookup is by id so a saved project keeps its pack.
 */
export const PACKS: ScenarioPack[] = [
  retailOrderPack,
  apExceptionPack,
  apRoutedPack,
  ...PLAYBOOK_PACKS,
];

export function listPacks(): ScenarioPack[] {
  return [...PACKS];
}

export function packById(id: string): ScenarioPack | undefined {
  return PACKS.find((pack) => pack.id === id);
}

/**
 * Which catalog case a saved graph came from. Instantiated ids carry the pack
 * prefix, so a reload, a fork or a project switch restores the case contract
 * without a second record on the server.
 */
export function detectPack(nodes: Array<{ id: string }>): ScenarioPack | null {
  if (nodes.length === 0) return null;
  let best: { pack: ScenarioPack; matched: number } | null = null;
  for (const pack of PACKS) {
    const prefix = `${pack.idPrefix}-`;
    const matched = nodes.filter((node) => node.id.startsWith(prefix)).length;
    if (matched * 2 >= nodes.length && (!best || matched > best.matched)) {
      best = { pack, matched };
    }
  }
  return best?.pack ?? null;
}

/**
 * Search reads the fields a newcomer actually knows: the business problem, the
 * industry, the unit and the exception. An empty query lists everything.
 */
export function searchPacks(query: string): ScenarioPack[] {
  const needle = query.trim().toLowerCase();
  if (!needle) return listPacks();
  const words = needle.split(/\s+/).filter(Boolean);
  return PACKS.map((pack) => {
    const haystack = [
      pack.title,
      pack.industry,
      pack.decision,
      pack.unit,
      pack.beneficiary,
      pack.exception,
      pack.artifact,
      pack.mainMetric.kind,
    ]
      .join(" ")
      .toLowerCase();
    const matched = words.filter((word) => haystack.includes(word)).length;
    return { pack, matched };
  })
    .filter((entry) => entry.matched === words.length)
    .sort((left, right) => right.matched - left.matched || left.pack.title.localeCompare(right.pack.title))
    .map((entry) => entry.pack);
}

export type CatalogProblem = { id: string; errors: string[] };

/** The fixture test's input: every pack must be admissible before it ships. */
export function auditCatalog(packs: ScenarioPack[] = PACKS): CatalogProblem[] {
  const problems: CatalogProblem[] = [];
  const seenIds = new Set<string>();
  const seenPrefixes = new Set<string>();
  for (const pack of packs) {
    if (seenIds.has(pack.id)) problems.push({ id: pack.id, errors: ["duplicate pack id"] });
    seenIds.add(pack.id);
    if (seenPrefixes.has(pack.idPrefix)) {
      problems.push({ id: pack.id, errors: ["duplicate id prefix"] });
    }
    seenPrefixes.add(pack.idPrefix);
    const result = validatePack(pack);
    if (!result.ok) problems.push({ id: pack.id, errors: result.errors });
  }
  return problems;
}

export type { Metric, PackRef, PackSource, CaseExample, ProposedChange, ScenarioPack } from "./manifest";
export { PACK_LIMITS, metricProblem, packRef, validatePack } from "./manifest";
export { instantiatePack, localIdOf, remapId } from "./instantiate";
