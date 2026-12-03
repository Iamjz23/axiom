/**
 * Draft store contract: persistence, per-account isolation, and the two ways
 * storage fails without costing the person their text.
 */
import { describe, expect, it } from "vitest";
import { createDraftStore, draftKey, type StorageLike } from "../../src/sync/draft_cache";

function fakeStorage(behaviour: "ok" | "deny" | "quota" = "ok"): StorageLike & {
  map: Map<string, string>;
} {
  const map = new Map<string, string>();
  return {
    map,
    get length() {
      return map.size;
    },
    key: (i: number) => [...map.keys()][i] ?? null,
    getItem: (k: string) => map.get(k) ?? null,
    setItem: (k: string, v: string) => {
      if (behaviour === "deny") throw new DOMException("denied", "SecurityError");
      if (behaviour === "quota") throw new DOMException("full", "QuotaExceededError");
      map.set(k, v);
    },
    removeItem: (k: string) => {
      map.delete(k);
    },
  };
}

const scope = { userId: "u1", notebookId: "nb1", nodeId: "n1" };

describe("draft store", () => {
  it("round-trips text and reports that it persisted", () => {
    const store = createDraftStore(fakeStorage());
    expect(store.write(scope, "half typed").persisted).toBe(true);
    expect(store.read(scope)).toBe("half typed");
    expect(store.isPersistent()).toBe(true);
  });

  it("keys by account so one account never sees another's text", () => {
    const storage = fakeStorage();
    const store = createDraftStore(storage);
    store.write(scope, "alice text");
    expect(store.read({ ...scope, userId: "u2" })).toBeNull();
    expect(store.read(scope)).toBe("alice text");
  });

  it("clearing removes the entry", () => {
    const store = createDraftStore(fakeStorage());
    store.write(scope, "text");
    store.clear(scope);
    expect(store.read(scope)).toBeNull();
  });

  it("writing empty text is a clear, not a blank draft", () => {
    const store = createDraftStore(fakeStorage());
    store.write(scope, "text");
    store.write(scope, "");
    // A blank draft would otherwise resurrect an empty form on every reload.
    expect(store.read(scope)).toBeNull();
  });

  it("keeps text in memory when storage is denied, and says so", () => {
    const store = createDraftStore(fakeStorage("deny"));
    const result = store.write(scope, "denied but typed");
    expect(result.persisted).toBe(false);
    // The text is still readable for this session — a denial must not lose it.
    expect(store.read(scope)).toBe("denied but typed");
  });

  it("keeps text in memory when the quota is exhausted", () => {
    const store = createDraftStore(fakeStorage("quota"));
    expect(store.write(scope, "too big").persisted).toBe(false);
    expect(store.read(scope)).toBe("too big");
  });

  it("purges one account without touching another", () => {
    const storage = fakeStorage();
    const store = createDraftStore(storage);
    store.write(scope, "mine");
    store.write({ ...scope, userId: "u2" }, "theirs");

    const removed = store.clearAccount("u1");
    expect(removed).toBe(1);
    expect(store.read(scope)).toBeNull();
    expect(store.read({ ...scope, userId: "u2" })).toBe("theirs");
  });

  it("reports non-persistence when there is no storage at all", () => {
    const store = createDraftStore(null);
    expect(store.isPersistent()).toBe(false);
    store.write(scope, "node env");
    expect(store.read(scope)).toBe("node env");
  });

  it("stops claiming persistence once a write is refused, and says why", () => {
    const store = createDraftStore(fakeStorage("quota"));
    // Before any write the store is assumed usable: nothing has disproved it.
    expect(store.isPersistent()).toBe(true);
    const result = store.write(scope, "too big");
    expect(result.persisted).toBe(false);
    // Claiming durability here is the lie this milestone removes: the storage
    // object exists, and nothing was stored.
    expect(store.isPersistent()).toBe(false);
    expect(store.persistence().problem?.reason).toBe("quota");
    expect(store.persistence().problem?.message).toMatch(/full/i);
    // The words themselves are not lost.
    expect(store.read(scope)).toBe("too big");
  });

  it("notifies subscribers when durability changes, and stays quiet on repeats", () => {
    const store = createDraftStore(fakeStorage("deny"));
    const seen: boolean[] = [];
    store.onPersistenceChange((state) => seen.push(state.durable));
    store.write(scope, "one");
    store.write(scope, "two");
    // One transition, not one call per write: a banner should not flicker.
    expect(seen).toEqual([false]);
  });

  it("survives a storage that throws on read", () => {
    const storage = fakeStorage();
    const store = createDraftStore({ ...storage, getItem: () => { throw new Error("boom"); } });
    store.write(scope, "kept in memory");
    expect(store.read(scope)).toBe("kept in memory");
  });

  it("draft keys are namespaced and stable", () => {
    expect(draftKey(scope)).toBe("axiom:draft:u1:nb1:n1");
  });
});
