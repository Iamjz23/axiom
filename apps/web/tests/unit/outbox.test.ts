/**
 * Outbox contract: the queue must survive a reload with its command_id intact,
 * because replaying under a fresh id would apply the write twice.
 */
import { describe, expect, it, vi } from "vitest";
import {
  classifyFailure,
  createOutbox,
  type StorageLike,
} from "../../src/sync/outbox";

function fakeStorage(): StorageLike & { map: Map<string, string> } {
  const map = new Map<string, string>();
  return {
    map,
    get length() {
      return map.size;
    },
    key: (i: number) => [...map.keys()][i] ?? null,
    getItem: (k: string) => map.get(k) ?? null,
    setItem: (k: string, v: string) => void map.set(k, v),
    removeItem: (k: string) => void map.delete(k),
  };
}

const base = {
  command_id: "cmd-1",
  notebook_id: "nb1",
  branch_id: "br1",
  node_id: "n1",
  expected_revision: 2,
  operations: [{ kind: "edit_node", node_id: "n1", expected_revision: 2, patch: { body: "x" } }],
  label: "Check completeness",
  text: "queued text",
};

describe("outbox", () => {
  it("keeps the command_id it was enqueued with", () => {
    const box = createOutbox("u1", "nb1", fakeStorage());
    const queued = box.enqueue(base);
    expect(queued.command_id).toBe("cmd-1");
    expect(box.next()?.command_id).toBe("cmd-1");
  });

  it("survives a reload with the same id, so replay is idempotent", () => {
    const storage = fakeStorage();
    const first = createOutbox("u1", "nb1", storage);
    first.enqueue(base);

    // A new page: fresh instance over the same storage.
    const afterReload = createOutbox("u1", "nb1", storage);
    const entry = afterReload.next();
    expect(entry?.command_id).toBe("cmd-1");
    expect(entry?.text).toBe("queued text");
  });

  it("is isolated per account and per notebook", () => {
    const storage = fakeStorage();
    createOutbox("u1", "nb1", storage).enqueue(base);
    expect(createOutbox("u2", "nb1", storage).list()).toHaveLength(0);
    expect(createOutbox("u1", "nb2", storage).list()).toHaveLength(0);
  });

  it("blocked entries are kept but never retried", () => {
    const box = createOutbox("u1", "nb1", fakeStorage());
    box.enqueue(base);
    box.enqueue({ ...base, command_id: "cmd-2" });
    box.markBlocked("cmd-1", "revision_conflict");

    // The text is still available to give back to the person…
    const blocked = box.list().find((e) => e.command_id === "cmd-1")!;
    expect(blocked.state).toBe("blocked");
    expect(blocked.text).toBe("queued text");
    expect(blocked.blocked_reason).toBe("revision_conflict");
    // …but the drain moves on rather than retrying a refused write forever.
    expect(box.next()?.command_id).toBe("cmd-2");
  });

  it("removing an entry drops it from the durable queue", () => {
    const storage = fakeStorage();
    const box = createOutbox("u1", "nb1", storage);
    box.enqueue(base);
    box.enqueue({ ...base, command_id: "cmd-2" });
    box.remove("cmd-1");
    expect(box.list().map((e) => e.command_id)).toEqual(["cmd-2"]);
    expect(createOutbox("u1", "nb1", storage).list().map((e) => e.command_id)).toEqual(["cmd-2"]);
  });

  it("ignores a corrupt stored queue instead of crashing the drain", () => {
    const storage = fakeStorage();
    storage.map.set("axiom:outbox:u1:nb1", "{not json");
    const box = createOutbox("u1", "nb1", storage);
    expect(box.list()).toEqual([]);
    // And it still accepts new work.
    box.enqueue(base);
    expect(box.list()).toHaveLength(1);
  });

  it("drops stored entries that cannot be replayed", () => {
    const storage = fakeStorage();
    storage.map.set(
      "axiom:outbox:u1:nb1",
      JSON.stringify([{ command_id: "ok", operations: [] }, { nope: true }]),
    );
    expect(createOutbox("u1", "nb1", storage).list().map((e) => e.command_id)).toEqual(["ok"]);
  });

  it("works without storage, reporting that it is not durable", () => {
    const box = createOutbox("u1", "nb1", null);
    expect(box.isPersistent()).toBe(false);
    box.enqueue(base);
    expect(box.next()?.command_id).toBe("cmd-1");
  });

  it("reports a full quota instead of pretending the queue was stored", () => {
    const storage = fullStorage();
    const box = createOutbox("u1", "nb1", storage);
    const listener = vi.fn();
    box.onPersistenceChange(listener);
    box.enqueue(base);

    expect(box.persistence()).toEqual({
      durable: false,
      problem: expect.objectContaining({ reason: "quota" }),
    });
    expect(box.persistence().problem?.message).toMatch(/full/i);
    // `isPersistent` is the same claim in one word, so it must agree: a store
    // that accepts nothing is not durable, however present the object is.
    expect(box.isPersistent()).toBe(false);
    // The queue itself still works for this page; only durability is lost.
    expect(box.next()?.command_id).toBe("cmd-1");
    expect(listener).toHaveBeenCalled();
  });

  it("reports a denied store as blocked, not as full", () => {
    const storage = deniedStorage();
    const box = createOutbox("u1", "nb1", storage);
    box.enqueue(base);
    expect(box.persistence().problem?.reason).toBe("denied");
    expect(box.persistence().problem?.message).toMatch(/blocked/i);
  });

  it("recovers durability once a later write lands", () => {
    const storage = flakyStorage();
    const box = createOutbox("u1", "nb1", storage);
    box.enqueue(base);
    expect(box.persistence().durable).toBe(false);
    box.enqueue({ ...base, command_id: "cmd-2" });
    expect(box.persistence()).toEqual({ durable: true, problem: null });
  });

  it("keeps a conflicted entry, marked as a conflict, and stops retrying it", () => {
    const box = createOutbox("u1", "nb1", fakeStorage());
    box.enqueue(base);
    box.enqueue({ ...base, command_id: "cmd-2" });
    box.block("cmd-1", "revision_conflict", "conflict");

    const blocked = box.list().find((entry) => entry.command_id === "cmd-1")!;
    // Kept with its text, so the person can choose keep/merge/fork.
    expect(blocked.state).toBe("blocked");
    expect(blocked.blocked_kind).toBe("conflict");
    expect(blocked.text).toBe("queued text");
    // The next entry is still retried: one conflict does not block the queue.
    expect(box.next()?.command_id).toBe("cmd-2");
  });

  it("keeps a refused entry too, so a payload refusal is never a silent drop", () => {
    const box = createOutbox("u1", "nb1", fakeStorage());
    box.enqueue(base);
    box.block("cmd-1", "invalid_operation", "refused");
    const blocked = box.list()[0]!;
    expect(blocked.blocked_kind).toBe("refused");
    expect(blocked.text).toBe("queued text");
    expect(box.next()).toBeNull();
  });

  it("counts a deferred retry without changing the entry's state", () => {
    const box = createOutbox("u1", "nb1", fakeStorage());
    box.enqueue(base);
    box.defer("cmd-1", "offline");
    const entry = box.list()[0]!;
    expect(entry.state).toBe("pending");
    expect(entry.attempts).toBe(1);
    expect(entry.last_error).toBe("offline");
    expect(box.next()?.command_id).toBe("cmd-1");
  });
});

describe("classifyFailure", () => {
  it("separates a revision conflict from every other refusal", () => {
    expect(classifyFailure({ status: 409, code: "revision_conflict" })).toBe("conflict");
    expect(classifyFailure({ status: 409, code: "idempotency_mismatch" })).toBe("refused");
    expect(classifyFailure({ status: 422, code: "invalid_operation" })).toBe("refused");
  });

  it("treats an unanswered request as deferred, because a retry can still work", () => {
    expect(classifyFailure(new TypeError("Failed to fetch"))).toBe("deferred");
    expect(classifyFailure({ status: 503, code: "unavailable" })).toBe("deferred");
    expect(classifyFailure({ status: 429, code: "budget_limit" })).toBe("deferred");
    expect(classifyFailure({ status: 401, code: "unauthenticated" })).toBe("deferred");
  });
});

/** A store that always reports a full quota, like a browser at its limit. */
function fullStorage(): StorageLike & { map: Map<string, string> } {
  const storage = fakeStorage();
  return {
    ...storage,
    setItem: () => {
      throw new DOMException("full", "QuotaExceededError");
    },
  };
}

function deniedStorage(): StorageLike & { map: Map<string, string> } {
  const storage = fakeStorage();
  return {
    ...storage,
    setItem: () => {
      throw new DOMException("denied", "SecurityError");
    },
  };
}

/** Fails once, then accepts: the shape of a store that was briefly full. */
function flakyStorage(): StorageLike & { map: Map<string, string> } {
  const storage = fakeStorage();
  let failed = false;
  return {
    ...storage,
    setItem: (key: string, value: string) => {
      if (!failed) {
        failed = true;
        throw new DOMException("full", "QuotaExceededError");
      }
      storage.setItem(key, value);
    },
  };
}
