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
 *
 * The boundary a previous milestone got wrong, stated explicitly here:
 *
 * - `deferred` — the server did not answer (offline, 5xx, 429, expired session).
 *   The entry stays `pending` and is retried, because it may still apply verbatim.
 * - `conflict` — the precondition (expected_revision) no longer holds. The entry
 *   is kept as `blocked` and offered to the person as a conflict. Replaying it
 *   unchanged can never succeed, and silently refreshing the revision would
 *   overwrite somebody else's work.
 * - `refused` — the payload itself is unacceptable (invalid, forbidden, gone).
 *   Kept as `blocked` with its text because a refusal is still somebody's words;
 *   never retried on its own.
 *
 * Storage is a durable mirror, not the truth. A denied or full store is reported
 * through `persistence()` so a screen can say "this will not survive a reload"
 * instead of showing a queue that looks saved and is not.
 */

import { describeStorageFailure } from "./cache";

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
  /**
   * The text the object held when this was queued. Without it a later conflict
   * cannot be merged — only "both sides changed everything" — so the sheet would
   * lose the ability to tell the person what they actually changed.
   */
  base_title?: string;
  base_body?: string;
  queued_at: string;
  attempts: number;
  state: "pending" | "blocked";
  /** Populated when the server refused it, for the person to read. */
  blocked_reason?: string;
  /** Whether it stopped on a precondition conflict or on the payload itself. */
  blocked_kind?: "conflict" | "refused";
  /** Last deferred failure (offline, 5xx), so retries are not invisible. */
  last_error?: string;
};

export type StorageLike = Pick<Storage, "getItem" | "setItem" | "removeItem" | "key" | "length">;

export type StorageProblem = {
  reason: "absent" | "denied" | "quota";
  /** A sentence a screen can show without knowing about DOMException. */
  message: string;
};

export type Persistence = {
  /** True only when this queue's contents are actually on disk. */
  durable: boolean;
  problem: StorageProblem | null;
};

/** Why a failed write stopped, from the error alone. */
export type FailureClass = "conflict" | "refused" | "deferred";

/**
 * Classify a failed send.
 *
 * The important distinction is not 4xx versus 5xx, it is "would a retry be a
 * lie?" A revision conflict is its own class because it has a resolution
 * (keep-current / edit-merge / fork) rather than a dead end.
 */
export function classifyFailure(error: unknown): FailureClass {
  const status = (error as { status?: number } | null)?.status;
  const code = (error as { code?: string } | null)?.code;
  if (code === "revision_conflict") return "conflict";
  // No numeric status means the request never got an answer: offline, a fetch
  // rejection, or a socket closed mid-flight. Exactly the case worth retrying.
  if (typeof status !== "number") return "deferred";
  if (status === 401 || status === 408 || status === 429 || status >= 500) return "deferred";
  if (status >= 400 && status < 500) return "refused";
  return "deferred";
}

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
  /** Stop retrying a refused replay but keep the entry and its text. */
  block(commandId: string, reason: string, kind: "conflict" | "refused"): void;
  /** Keep an entry pending after a failure that may still succeed later. */
  defer(commandId: string, reason: string): void;
  remove(commandId: string): void;
  clear(): void;
  /**
   * True when this queue's contents are actually on disk.
   *
   * Deliberately not "a storage object exists": after a quota failure the object
   * is there and nothing is stored, and reporting `true` then told a person with
   * a full browser that their queued write was safe. `persistence()` carries the
   * reason for the caller that wants to explain it.
   */
  isPersistent(): boolean;
  /** Whether the mirror write actually landed, and why not. */
  persistence(): Persistence;
  /** Notified whenever durability changes, so a banner can follow it. */
  onPersistenceChange(listener: (state: Persistence) => void): () => void;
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
  const listeners = new Set<(state: Persistence) => void>();
  let persistence: Persistence = storage
    ? { durable: true, problem: null }
    : {
        durable: false,
        problem: {
          reason: "absent",
          message: "This browser has no local storage, so the queue lasts only for this page.",
        },
      };

  function setPersistence(next: Persistence): void {
    const changed = next.durable !== persistence.durable
      || next.problem?.reason !== persistence.problem?.reason;
    persistence = next;
    if (!changed) return;
    for (const listener of listeners) listener(persistence);
  }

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
      setPersistence({ durable: true, problem: null });
    } catch (error) {
      // Quota or denial: the queue still works for this page, and the caller is
      // told so it can say that out loud instead of implying it is saved.
      setPersistence({ durable: false, problem: describeStorageFailure(error) });
    }
  }

  entries = load();

  const api: Outbox = {
    isPersistent: () => persistence.durable,

    persistence: () => persistence,

    onPersistenceChange(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },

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
      api.block(commandId, reason, "refused");
    },

    block(commandId, reason, kind) {
      entries = entries.map((e) =>
        e.command_id === commandId
          ? { ...e, state: "blocked", blocked_reason: reason, blocked_kind: kind }
          : e,
      );
      persist();
    },

    defer(commandId, reason) {
      entries = entries.map((e) =>
        e.command_id === commandId
          ? { ...e, attempts: e.attempts + 1, last_error: reason }
          : e,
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
