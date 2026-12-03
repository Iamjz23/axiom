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
import { describeStorageFailure, type StorageProblem } from "./cache";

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

export type WriteResult = {
  /** True only when the text is on disk, not merely in memory. */
  persisted: boolean;
  /** Why not, when it is not; a screen shows this rather than guessing. */
  problem: StorageProblem | null;
};

// Per-store fallback, created inside createDraftStore so one store's text can
// never surface in another (or leak between tests).
export type DraftStore = {
  read(scope: DraftScope): string | null;
  write(scope: DraftScope, text: string): WriteResult;
  clear(scope: DraftScope): void;
  clearAccount(userId: string): number;
  /**
   * True when a draft written now would survive a reload. Not "a storage object
   * exists": a denied or full store exists and keeps nothing.
   */
  isPersistent(): boolean;
  /** Whether the last write reached disk, and why not when it did not. */
  persistence(): { durable: boolean; problem: StorageProblem | null };
  /** Notified when durability changes, so a warning can appear and clear. */
  onPersistenceChange(listener: (state: {
    durable: boolean; problem: StorageProblem | null;
  }) => void): () => void;
};

export function createDraftStore(storage: StorageLike | null = defaultStorage()): DraftStore {
  // The first-write answer is optimistic only because there is no evidence yet:
  // a store that exists is assumed usable until a write proves otherwise.
  const assumedUsable = storage !== null;
  const memory = new Map<string, string>();
  const listeners = new Set<(state: {
    durable: boolean; problem: StorageProblem | null;
  }) => void>();
  let state: { durable: boolean; problem: StorageProblem | null } = assumedUsable
    ? { durable: true, problem: null }
    : {
        durable: false,
        problem: {
          reason: "denied",
          message: "This browser has no local storage, so drafts last only for this page.",
        },
      };

  function setState(next: { durable: boolean; problem: StorageProblem | null }): void {
    const changed = next.durable !== state.durable
      || next.problem?.reason !== state.problem?.reason;
    state = next;
    if (!changed) return;
    for (const listener of listeners) listener(state);
  }

  return {
    isPersistent: () => state.durable,

    persistence: () => state,

    onPersistenceChange(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },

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
        return { persisted: true, problem: null };
      }
      memory.set(key, text);
      if (!storage) {
        setState({
          durable: false,
          problem: {
            reason: "denied",
            message: "This browser has no local storage, so drafts last only for this page.",
          },
        });
        return { persisted: false, problem: state.problem };
      }
      try {
        storage.setItem(key, text);
        setState({ durable: true, problem: null });
        return { persisted: true, problem: null };
      } catch (error) {
        // Quota or denial: the text is still safe in memory for this session, and
        // the caller is told so it can say that instead of implying it is stored.
        const problem = describeStorageFailure(error);
        setState({ durable: false, problem });
        return { persisted: false, problem };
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
