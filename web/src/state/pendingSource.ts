/**
 * A failed paste may be retried only while its exact project scope remains
 * visible. Old browser keys are quarantined: never read or remove them.
 */

export type PendingSource = {
  blueprintId: string;
  branchId: string;
  baseRev: number;
  /** Chosen before the first attempt; every retry sends the same id. */
  sourceId: string;
  sourceKey: string;
  title: string;
  text: string;
  shareScope: "private" | "shareable";
  sourceType: "pasted" | "public_document";
  author: string | null;
  url: string | null;
  truncated: boolean;
};

export const PENDING_SOURCE_NOTICE = "Project saved. Retry saving the source.";

const PREFIX = "axiom:pending-source:";

export function pendingSourceKey(blueprintId: string): string {
  return PREFIX + blueprintId;
}

export function newSourceIdentity(): { sourceId: string; sourceKey: string } {
  const bytes = new Uint8Array(8);
  if (typeof crypto !== "undefined" && typeof crypto.getRandomValues === "function") {
    crypto.getRandomValues(bytes);
  } else {
    for (let i = 0; i < bytes.length; i += 1) bytes[i] = Math.floor(Math.random() * 256);
  }
  const hex = Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
  return { sourceId: `src_${hex}`, sourceKey: `key_${hex}` };
}

/** A reload or project open always starts without a pending command. */
export function pendingStateFor(_blueprintId: string): {
  pendingSource: PendingSource | null;
  sourceNotice: string | null;
} {
  return { pendingSource: null, sourceNotice: null };
}
