/**
 * A gate's source: a structured `sourceId`, or, on a board written before that field
 * existed, the `source <id> · <title>` text the gate editor used to put in `measured`.
 * One reader for the editor, the stress library and the projections, so a legacy board is
 * recognised the same way everywhere.
 */
export function legacySourceId(measured: string | undefined | null): string {
  const match = /^source (\S+) · /.exec(measured ?? "");
  return match ? match[1] : "";
}

export function gateSourceId(gate: { sourceId?: string | null; measured?: string | null }): string {
  return (gate.sourceId ?? "").trim() || legacySourceId(gate.measured);
}
