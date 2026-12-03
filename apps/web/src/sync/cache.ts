/**
 * Which browser storage belongs to one signed-in person, and how to remove it.
 *
 * Signing out removed the *session* and left everything the person typed behind:
 * drafts, queued writes, and the view state of the notebooks they had opened.
 * The settings page promised "signing out clears this browser's cached notebook
 * state", which was not true. This module is the single place that knows the
 * answer, so the promise can be tested rather than re-implemented per screen.
 *
 * Only two namespaces hold text a person wrote: `axiom:draft:<user>:…` and
 * `axiom:outbox:<user>:…`. They are the private ones, and they are purged by
 * account prefix. `axiom.device_id` / `axiom.view_id` are deliberately kept:
 * they are *device* identity, the server's `layouts` rows are keyed by them, and
 * rotating them on sign-out would orphan a person's pinned objects. Camera keys
 * (`axiom.camera.…`) are device+view state rather than account content, so they
 * get their own purge that a caller may run when a shared machine is handed on.
 */

export const PRIVATE_NAMESPACES = ["axiom:draft", "axiom:outbox"] as const;
export const VIEW_STATE_PREFIX = "axiom.camera.";

export type StorageLike = Pick<Storage, "getItem" | "setItem" | "removeItem" | "key" | "length">;

export type StorageProblem = {
  reason: "denied" | "quota";
  /** A sentence a screen can show without knowing about DOMException. */
  message: string;
};

/**
 * Name the two ways a write to localStorage fails.
 *
 * They matter because the advice differs: a full store can be cleared by the
 * person, a blocked one cannot. Neither may be reported as "saved".
 */
export function describeStorageFailure(error: unknown): StorageProblem {
  const name = (error as { name?: string } | null)?.name ?? "";
  const message = (error as { message?: string } | null)?.message ?? "";
  const quota =
    name === "QuotaExceededError" ||
    name === "NS_ERROR_DOM_QUOTA_REACHED" ||
    /quota|exceeded the quota|storage is full/i.test(message);
  if (quota) {
    return {
      reason: "quota",
      message: "Browser storage is full, so this cannot be kept after a reload.",
    };
  }
  return {
    reason: "denied",
    message: "Browser storage is blocked, so this cannot be kept after a reload.",
  };
}

export type PurgeReport = {
  /** How many keys were removed. Zero is a valid, honest answer. */
  removed: number;
  /** The keys themselves, so a caller can log or assert on them. */
  keys: string[];
};

function defaultStorage(): StorageLike | null {
  try {
    return globalThis.localStorage ?? null;
  } catch {
    // Denied in some browsers; a denied store holds nothing of ours anyway.
    return null;
  }
}

/** Every stored key that belongs to `userId`, in either private namespace. */
export function privateKeys(userId: string, storage: StorageLike | null = defaultStorage()): string[] {
  if (!userId || !storage) return [];
  // The trailing colon matters: purging "u1" must not touch "u10".
  const prefixes = PRIVATE_NAMESPACES.map((namespace) => `${namespace}:${userId}:`);
  const found: string[] = [];
  try {
    for (let index = 0; index < storage.length; index += 1) {
      const key = storage.key(index);
      if (key && prefixes.some((prefix) => key.startsWith(prefix))) found.push(key);
    }
  } catch {
    // A store that cannot be enumerated holds nothing we can prove is there.
  }
  return found;
}

export function purgeAccount(
  userId: string,
  storage: StorageLike | null = defaultStorage(),
): PurgeReport {
  const keys = privateKeys(userId, storage);
  if (!storage) return { removed: 0, keys: [] };
  let removed = 0;
  for (const key of keys) {
    try {
      storage.removeItem(key);
      removed += 1;
    } catch {
      // Already unreachable; the report must not claim it was removed.
    }
  }
  return { removed, keys };
}

/**
 * Drop the camera/group rows this device remembered for every notebook.
 *
 * Separate from `purgeAccount` because these keys carry no account id: they
 * cannot be attributed to the person signing out, only to the device. A caller
 * that wants a signed-out shared device to forget which notebooks were opened
 * asks for this explicitly.
 */
export function purgeDeviceViewState(
  storage: StorageLike | null = defaultStorage(),
): PurgeReport {
  if (!storage) return { removed: 0, keys: [] };
  const doomed: string[] = [];
  try {
    for (let index = 0; index < storage.length; index += 1) {
      const key = storage.key(index);
      if (key && key.startsWith(VIEW_STATE_PREFIX)) doomed.push(key);
    }
  } catch {
    return { removed: 0, keys: [] };
  }
  let removed = 0;
  for (const key of doomed) {
    try {
      storage.removeItem(key);
      removed += 1;
    } catch {
      // Best effort.
    }
  }
  return { removed, keys: doomed };
}
