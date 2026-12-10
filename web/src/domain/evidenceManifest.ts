import type { EvidenceEntryIn, SourceSummary } from "../api/client";
import type { BoardNode } from "./types";

/**
 * The evidence manifest a freeze submits (handbook M1.3): the references the screen
 * is showing, each pinned to the version it saw. The server resolves every one
 * against its own records and stores its own list, so this is a claim about what was
 * displayed, never the record. A card bound to a source is pinned together with that
 * source's version and content hash; a source the panel has not loaded is left to the
 * server, which resolves the card's own binding.
 */
export function buildEvidenceManifest(
  nodes: readonly BoardNode[],
  sources: readonly SourceSummary[],
): EvidenceEntryIn[] {
  const entries: EvidenceEntryIn[] = [];
  const pinned = new Set<string>();
  for (const node of nodes) {
    if (node.data.family !== "evidence") continue;
    entries.push({ kind: "evidence_card", id: node.id });
    const sourceId = node.data.sourceId;
    if (!sourceId || pinned.has(sourceId)) continue;
    const source = sources.find((entry) => entry.id === sourceId);
    if (!source) continue;
    pinned.add(sourceId);
    entries.push({ kind: "source", id: source.id, version: source.version, sha256: source.sha256 });
  }
  return entries;
}
