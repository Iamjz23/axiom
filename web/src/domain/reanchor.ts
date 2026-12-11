/**
 * Re-anchoring a claim to a newer version of its source (M1.3: the user must see
 * recompute/reconfirm). A card pins one immutable version at code-point offsets; when the
 * source gains a newer version, freezing is refused until the card points at the current
 * one. The quote is searched for in the new text; if it is gone the card stays stale and
 * the caller says so. Offsets are code points, as the server stores them.
 */
export type QuoteSpan = { start: number; end: number; occurrences: number };

export function findQuoteSpan(text: string, quote: string, near = 0): QuoteSpan | null {
  if (!quote) return null;
  const points = Array.from(text);
  const needle = Array.from(quote);
  const starts: number[] = [];
  for (let index = 0; index + needle.length <= points.length; index += 1) {
    let same = true;
    for (let offset = 0; offset < needle.length; offset += 1) {
      if (points[index + offset] !== needle[offset]) {
        same = false;
        break;
      }
    }
    if (same) starts.push(index);
  }
  if (starts.length === 0) return null;
  // Several matches: the one nearest the old offset is the same passage if it only shifted.
  const start = starts.reduce((best, candidate) =>
    Math.abs(candidate - near) < Math.abs(best - near) ? candidate : best,
  );
  return { start, end: start + needle.length, occurrences: starts.length };
}

export type SourceMove = {
  kind: string;
  id: string;
  title?: string;
  pinned_version?: number;
  current_version?: number;
  current_id?: string;
};

/** The moved sources a 409 `evidence_stale` names (`details.changes`), nothing else. */
export function staleSourceMoves(body: Record<string, unknown>): SourceMove[] {
  const details = body.details as { changes?: unknown } | undefined;
  const changes = Array.isArray(details?.changes) ? details.changes : [];
  return changes.filter(
    (item): item is SourceMove =>
      Boolean(item) &&
      typeof item === "object" &&
      (item as SourceMove).kind === "source" &&
      typeof (item as SourceMove).id === "string" &&
      typeof (item as SourceMove).current_id === "string",
  );
}

export const EVIDENCE_CHANGED_NOTICE =
  "The evidence changed or could not be resolved, so nothing was frozen. " +
  "The sources were reloaded; check the evidence cards and freeze again.";

/**
 * What the Compare panel does with a refused freeze whose code starts `evidence_`: the banner
 * text, and (for `evidence_stale`) the sources that moved so the stale cards can be re-anchored.
 * Returns null for any other error.
 */
export function evidenceRefusal(
  code: string,
  body: Record<string, unknown>,
): { notice: string; moves: SourceMove[] } | null {
  if (!code.startsWith("evidence_")) return null;
  const moves = code === "evidence_stale" ? staleSourceMoves(body) : [];
  return {
    notice:
      moves.length > 0
        ? "A source has a newer version than the evidence cards on screen, so nothing was frozen. " +
          "Re-anchor each stale card to the current version below, or edit the card, then freeze again."
        : EVIDENCE_CHANGED_NOTICE,
    moves,
  };
}
