/**
 * Outbox contract: the queue must survive a reload with its command_id intact,
 * because replaying under a fresh id would apply the write twice.
 */
import { describe, expect, it } from "vitest";
import { createOutbox, type StorageLike } from "../../src/sync/outbox";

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
});
