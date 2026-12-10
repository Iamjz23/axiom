/**
 * UX-06: a recoverable pasted source.
 *
 * A project can be saved while its source write fails. The pasted text is the
 * person's own material, so it is kept only on this device, in localStorage
 * under the project id, until the write succeeds. Nothing here is sent anywhere.
 * The source id is chosen before the first attempt so a retry that follows a
 * lost response cannot store the same text twice.
 */

export type PendingSource = {
  blueprintId: string;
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

export function savePendingSource(pending: PendingSource): void {
  if (typeof localStorage === "undefined") return;
  try {
    localStorage.setItem(pendingSourceKey(pending.blueprintId), JSON.stringify(pending));
  } catch {
    // Storage may be full or blocked; the in-memory copy still serves a retry.
  }
}

export function clearPendingSource(blueprintId: string): void {
  if (typeof localStorage === "undefined") return;
  try {
    localStorage.removeItem(pendingSourceKey(blueprintId));
  } catch {
    // Nothing to clear.
  }
}

export function readPendingSource(blueprintId: string): PendingSource | null {
  if (typeof localStorage === "undefined") return null;
  try {
    const raw = localStorage.getItem(pendingSourceKey(blueprintId));
    if (!raw) return null;
    const value = JSON.parse(raw) as Partial<PendingSource>;
    if (
      value.blueprintId !== blueprintId ||
      typeof value.sourceId !== "string" ||
      typeof value.sourceKey !== "string" ||
      typeof value.title !== "string" ||
      typeof value.text !== "string"
    ) {
      return null;
    }
    return {
      blueprintId,
      sourceId: value.sourceId,
      sourceKey: value.sourceKey,
      title: value.title,
      text: value.text,
      shareScope: value.shareScope === "shareable" ? "shareable" : "private",
      sourceType: value.sourceType === "public_document" ? "public_document" : "pasted",
      author: typeof value.author === "string" ? value.author : null,
      url: typeof value.url === "string" ? value.url : null,
      truncated: value.truncated === true,
    };
  } catch {
    return null;
  }
}

/** What the open board shows for a project that has a source waiting. */
export function pendingStateFor(blueprintId: string): {
  pendingSource: PendingSource | null;
  sourceNotice: string | null;
} {
  const pending = readPendingSource(blueprintId);
  return {
    pendingSource: pending,
    sourceNotice: pending ? PENDING_SOURCE_NOTICE : null,
  };
}

/** The library form's own draft, kept across a reload or a lost connection. */
export type LibraryDraft = {
  word: string;
  sourceTitle: string;
  sourceText: string;
  sourceScope: "private" | "shareable";
  origin: "own" | "public";
  author: string;
  url: string;
};

const DRAFT_KEY = "axiom:library-draft";

export function saveLibraryDraft(draft: LibraryDraft): void {
  if (typeof localStorage === "undefined") return;
  try {
    const empty = !draft.word && !draft.sourceTitle && !draft.sourceText;
    if (empty) localStorage.removeItem(DRAFT_KEY);
    else localStorage.setItem(DRAFT_KEY, JSON.stringify(draft));
  } catch {
    // Optional convenience only.
  }
}

export function readLibraryDraft(): LibraryDraft | null {
  if (typeof localStorage === "undefined") return null;
  try {
    const raw = localStorage.getItem(DRAFT_KEY);
    if (!raw) return null;
    const value = JSON.parse(raw) as Partial<LibraryDraft>;
    return {
      word: typeof value.word === "string" ? value.word : "",
      sourceTitle: typeof value.sourceTitle === "string" ? value.sourceTitle : "",
      sourceText: typeof value.sourceText === "string" ? value.sourceText : "",
      sourceScope: value.sourceScope === "shareable" ? "shareable" : "private",
      origin: value.origin === "public" ? "public" : "own",
      author: typeof value.author === "string" ? value.author : "",
      url: typeof value.url === "string" ? value.url : "",
    };
  } catch {
    return null;
  }
}

export function clearLibraryDraft(): void {
  if (typeof localStorage === "undefined") return;
  try {
    localStorage.removeItem(DRAFT_KEY);
  } catch {
    // Nothing to clear.
  }
}
