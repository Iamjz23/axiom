import { afterEach, describe, expect, it, vi } from "vitest";
import { readComparedBaseline, withTimeout } from "../../src/api/comparedBaseline";
import type { Branch } from "../../src/api/client";

afterEach(() => vi.useRealTimers());

const branch = {
  id: "br_root",
  name: "Baseline",
  graph: { schema_version: 1, nodes: [], edges: [] },
} as unknown as Branch;

describe("R4-6: the compared baseline read is bounded", () => {
  it("reads the branch when it answers in time", async () => {
    const read = readComparedBaseline("br_root", { read: async () => branch, timeoutMs: 50 });
    const result = await read;
    expect(result.unavailable).toBeNull();
    expect(result.side?.name).toBe("Baseline");
  });

  it("becomes unavailable, and returns, when the read never answers", async () => {
    vi.useFakeTimers();
    const pending = readComparedBaseline("br_root", {
      read: () => new Promise<Branch>(() => undefined),
      timeoutMs: 10_000,
    });
    await vi.advanceTimersByTimeAsync(9_999);
    let settled = false;
    void pending.then(() => {
      settled = true;
    });
    await Promise.resolve();
    expect(settled).toBe(false);
    await vi.advanceTimersByTimeAsync(2);
    const result = await pending;
    expect(result.side).toBeNull();
    expect(result.unavailable).toMatch(/could not be read/);
  });

  it("treats a failed read the same way, and clears its timer", async () => {
    vi.useFakeTimers();
    const result = await readComparedBaseline("br_root", {
      read: async () => {
        throw new Error("500");
      },
    });
    expect(result.unavailable).not.toBeNull();
    expect(vi.getTimerCount()).toBe(0);
    await expect(withTimeout(Promise.resolve(1), 5)).resolves.toBe(1);
    expect(vi.getTimerCount()).toBe(0);
  });
});
