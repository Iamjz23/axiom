/**
 * Writes that have not reached the server yet.
 *
 * The one rule that matters: a queue entry owns the `command_id` it was created
 * with. The writer's idempotency key is that id, so replaying with a fresh one
 * applies the same edit twice. Everything else here exists to keep that promise
 * across a reload, a dropped connection and a refused replay.
 *
 * Scope, stated so nobody assumes more:
 * - One owner per notebook: a queued write belongs to one account and is never
 *   replayed under another.
 * - This is not a merge engine. If the target moved past the queued revision the
 *   replay is refused and the entry becomes `blocked`, holding the text for the
 *   person to reapply. Nothing is silently discarded.
 */

export const OUTBOX_PREFIX = "axiom:outbox";

export type QueuedWrite = {
  /** Caller-supplied idempotency key; never regenerated on retry. */
  command_id: string;
  notebook_id: string;
  branch_id: string;
  node_id: string;
  /** Revision the person was looking at when they pressed save. */
  expected_revision: number;
  operations: unknown[];
  /** Kept so a blocked entry can offer the person their own text back. */
  label: string;
  text: string;
  queued_at: string;
  attempts: number;
  state: "pending" | "blocked";
  /** Populated when the server refused it, for the person to read. */
  blocked_reason?: string;
};

export type StorageLike = Pick<Storage, "getItem" | "setItem" | "removeItem" | "key" | "length">;

function outboxKey(userId: string, notebookId: string): string {
  return `${OUTBOX_PREFIX}:${userId}:${notebookId}`;
}

function defaultStorage(): StorageLike | null {
  try {
    return globalThis.localStorage ?? null;
  } catch {
    return null;
  }
}

export type Outbox = {
  list(): QueuedWrite[];
  enqueue(entry: Omit<QueuedWrite, "queued_at" | "attempts" | "state">): QueuedWrite;
  /** Entry to retry next, oldest first; blocked entries are never returned. */
  next(): QueuedWrite | null;
  markBlocked(commandId: string, reason: string): void;
  remove(commandId: string): void;
  clear(): void;
  /** True when this queue can outlive the page. */
  isPersistent(): boolean;
};

export function createOutbox(
  userId: string,
  notebookId: string,
  storage: StorageLike | null = defaultStorage(),
): Outbox {
  const key = outboxKey(userId, notebookId);
  // The in-memory copy is authoritative for this page's lifetime; storage is the
  // durable mirror. A denied store costs durability, never the queue.
  let entries: QueuedWrite[] = [];

  function load(): QueuedWrite[] {
    if (!storage) return [];
    try {
      const raw = storage.getItem(key);
      if (!raw) return [];
      const parsed = JSON.parse(raw);
      if (!Array.isArray(parsed)) return [];
      // Drop anything that cannot be replayed rather than crashing the drain.
      return parsed.filter(
        (item): item is QueuedWrite =>
          item && typeof item.command_id === "string" && Array.isArray(item.operations),
      );
    } catch {
      // Corrupt entry: an unreadable queue is worse than an empty one, and the
      // person's text lives in the draft store too.
      return [];
    }
  }

  function persist(): void {
    if (!storage) return;
    try {
      storage.setItem(key, JSON.stringify(entries));
    } catch {
      // Quota: the queue still works for this page.
    }
  }

  entries = load();

  const api: Outbox = {
    isPersistent: () => storage !== null,

    list: () => [...entries],

    enqueue(entry) {
      const queued: QueuedWrite = {
        ...entry,
        queued_at: new Date().toISOString(),
        attempts: 0,
        state: "pending",
      };
      entries.push(queued);
      persist();
      return queued;
    },

    next() {
      return entries.find((e) => e.state === "pending") ?? null;
    },

    markBlocked(commandId, reason) {
      entries = entries.map((e) =>
        e.command_id === commandId ? { ...e, state: "blocked", blocked_reason: reason } : e,
      );
      persist();
    },

    remove(commandId) {
      entries = entries.filter((e) => e.command_id !== commandId);
      persist();
    },

    clear() {
      entries = [];
      if (!storage) return;
      try {
        storage.removeItem(key);
      } catch {
        // Already unreachable.
      }
    },
  };

  return api;
}
