/**
 * Sign-out purge: what belongs to the person, and what belongs to the device.
 *
 * The claim being protected is a settings-page sentence that used to be false:
 * "signing out clears this browser's cached notebook state". A purge that takes
 * `axiom:draft:u1:…` must not take `axiom:draft:u10:…` (prefix collision), must
 * not take device identity (server layouts are keyed by it), and must report what
 * it actually removed rather than assuming success.
 *
 * @vitest-environment jsdom
 */
import { describe, expect, it } from "vitest";
import {
  privateKeys,
  purgeAccount,
  purgeDeviceViewState,
  describeStorageFailure,
  type StorageLike,
} from "../../src/sync/cache";

function fakeStorage(entries: Record<string, string> = {}): StorageLike & {
  map: Map<string, string>;
} {
  const map = new Map(Object.entries(entries));
  return {
    map,
    get length() {
      return map.size;
    },
    key: (index: number) => [...map.keys()][index] ?? null,
    getItem: (key: string) => map.get(key) ?? null,
    setItem: (key: string, value: string) => void map.set(key, value),
    removeItem: (key: string) => void map.delete(key),
  };
}

describe("purgeAccount", () => {
  it("removes drafts and queued writes for one account", () => {
    const storage = fakeStorage({
      "axiom:draft:u1:nb1:n1": "typed",
      "axiom:outbox:u1:nb1": "[]",
      "axiom:device_id": "device-1",
    });
    const report = purgeAccount("u1", storage);
    expect(report.removed).toBe(2);
    expect(report.keys.sort()).toEqual(["axiom:draft:u1:nb1:n1", "axiom:outbox:u1:nb1"]);
    expect(storage.map.has("axiom:device_id")).toBe(true);
  });

  it("does not touch a different account whose id starts with the same text", () => {
    const storage = fakeStorage({
      "axiom:draft:u1:nb1:n1": "mine",
      "axiom:draft:u10:nb1:n1": "theirs",
      "axiom:outbox:u10:nb1": "[]",
    });
    const report = purgeAccount("u1", storage);
    expect(report.removed).toBe(1);
    expect(storage.map.has("axiom:draft:u10:nb1:n1")).toBe(true);
    expect(storage.map.has("axiom:outbox:u10:nb1")).toBe(true);
  });

  it("reports zero honestly when nothing was cached", () => {
    const storage = fakeStorage({ "axiom:device_id": "x" });
    expect(purgeAccount("u1", storage)).toEqual({ removed: 0, keys: [] });
  });

  it("returns nothing rather than throwing when storage is absent", () => {
    expect(purgeAccount("u1", null)).toEqual({ removed: 0, keys: [] });
  });

  it("keeps going when one key cannot be removed, and counts only removals", () => {
    const storage = fakeStorage({
      "axiom:draft:u1:nb1:n1": "a",
      "axiom:outbox:u1:nb1": "[]",
    });
    const stubborn: StorageLike = {
      ...storage,
      removeItem: (key: string) => {
        if (key.endsWith("n1")) throw new Error("denied");
        storage.removeItem(key);
      },
    };
    const report = purgeAccount("u1", stubborn);
    expect(report.removed).toBe(1);
    // The key that refused is still listed as attempted, not claimed as removed.
    expect(report.keys).toHaveLength(2);
    expect(storage.map.has("axiom:draft:u1:nb1:n1")).toBe(true);
  });

  it("lists keys without removing them, for a preview", () => {
    const storage = fakeStorage({
      "axiom:draft:u1:nb1:n1": "a",
      "axiom:draft:u2:nb1:n1": "b",
    });
    expect(privateKeys("u1", storage)).toEqual(["axiom:draft:u1:nb1:n1"]);
    expect(storage.map.size).toBe(2);
  });
});

describe("purgeDeviceViewState", () => {
  it("drops remembered camera state but keeps device identity", () => {
    const storage = fakeStorage({
      "axiom.camera.nb1.dev.view": "{}",
      "axiom.device_id": "keep",
      "axiom:outbox:u1:nb1": "[]",
    });
    const report = purgeDeviceViewState(storage);
    expect(report.removed).toBe(1);
    expect(storage.map.has("axiom.device_id")).toBe(true);
    expect(storage.map.has("axiom:outbox:u1:nb1")).toBe(true);
  });
});

describe("describeStorageFailure", () => {
  it("names a full quota as full, because clearing is the advice", () => {
    const error = new DOMException("full", "QuotaExceededError");
    expect(describeStorageFailure(error).reason).toBe("quota");
  });

  it("names a security denial as blocked, because clearing will not help", () => {
    const error = new DOMException("denied", "SecurityError");
    expect(describeStorageFailure(error).reason).toBe("denied");
  });

  it("detects a quota failure reported only by message", () => {
    expect(describeStorageFailure(new Error("The quota has been exceeded.")).reason).toBe("quota");
  });
});
