/**
 * Unsaved editor text, kept per account so a reload cannot destroy it.
 *
 * Scope and limits, stated so nobody assumes more:
 * - A draft belongs to one (account, notebook, object). Two tabs of the same
 *   account therefore share one entry: a reload in either tab can resurrect the
 *   other tab's text. That is accepted; cross-tab sync is out of scope.
 * - A draft is **not** a pending write. It never reaches the server on its own;
 *   submitting the form is still the only way to commit, and the outbox is a
 *   separate concern.
 * - Clearing happens on an acknowledged commit only. A failed or offline save
 *   keeps the text, because that is the only copy.
 * - Storage denial or quota exhaustion degrades to an in-memory map for the
 *   session: typing still works, and the person is told the draft will not
 *   survive a reload.
 */

export const DRAFT_PREFIX = "axiom:draft";

export type StorageLike = Pick<Storage, "getItem" | "setItem" | "removeItem" | "key" | "length">;

export type DraftScope = {
  userId: string;
  notebookId: string;
  nodeId: string;
};

export function draftKey(scope: DraftScope): string {
  return `${DRAFT_PREFIX}:${scope.userId}:${scope.notebookId}:${scope.nodeId}`;
}

/** Account prefix, so signing out can purge everything that account typed. */
export function accountPrefix(userId: string): string {
  return `${DRAFT_PREFIX}:${userId}:`;
}

function defaultStorage(): StorageLike | null {
  try {
    // Absent in a node test environment; denied in some browsers.
    return globalThis.localStorage ?? null;
  } catch {
    return null;
  }
}

// Per-store fallback, created inside createDraftStore so one store's text can
// never surface in another (or leak between tests).
export type DraftStore = {
  read(scope: DraftScope): string | null;
  write(scope: DraftScope, text: string): { persisted: boolean };
  clear(scope: DraftScope): void;
  clearAccount(userId: string): number;
  isPersistent(): boolean;
};

export function createDraftStore(storage: StorageLike | null = defaultStorage()): DraftStore {
  const persistent = storage !== null;
  const memory = new Map<string, string>();

  return {
    isPersistent: () => persistent,

    read(scope) {
      const key = draftKey(scope);
      if (storage) {
        try {
          const stored = storage.getItem(key);
          // Only trust the store when it actually has the key: after a denied or
          // quota-limited write, the in-memory copy is the only one that exists.
          if (stored !== null) return stored;
        } catch {
          // fall through to the in-memory copy
        }
      }
      return memory.get(key) ?? null;
    },

    write(scope, text) {
      const key = draftKey(scope);
      // Empty text is not a draft; storing "" would resurrect a blank form.
      if (text === "") {
        this.clear(scope);
        return { persisted: true };
      }
      memory.set(key, text);
      if (!storage) return { persisted: false };
      try {
        storage.setItem(key, text);
        return { persisted: true };
      } catch {
        // Quota or denial: the text is still safe in memory for this session.
        return { persisted: false };
      }
    },

    clear(scope) {
      const key = draftKey(scope);
      memory.delete(key);
      if (!storage) return;
      try {
        storage.removeItem(key);
      } catch {
        // Nothing to do: a stale entry is corrected on the next write.
      }
    },

    clearAccount(userId) {
      const prefix = accountPrefix(userId);
      // One set across both stores: a key present in both must count once, or the
      // returned number would overstate what was removed.
      const doomed = new Set<string>();
      for (const key of memory.keys()) {
        if (key.startsWith(prefix)) doomed.add(key);
      }
      if (storage) {
        try {
          for (let i = 0; i < storage.length; i += 1) {
            const key = storage.key(i);
            if (key && key.startsWith(prefix)) doomed.add(key);
          }
        } catch {
          // Best effort; a denied store holds nothing of ours anyway.
        }
      }
      for (const key of doomed) {
        memory.delete(key);
        if (!storage) continue;
        try {
          storage.removeItem(key);
        } catch {
          // Already unreachable.
        }
      }
      return doomed.size;
    },
  };
}

/** The app-wide store. Tests construct their own with a fake storage. */
export const drafts = createDraftStore();
