import { afterEach, describe, expect, it, vi } from "vitest";
import { readProbePins, saveProbePin } from "../../src/api/probe";
import type { ProbeRecipe } from "../../src/domain/probe";

const recipe: ProbeRecipe = {
  base_rev: 5, version: 1, engine_version: "routed-week/1", library_version: "stress-library/3",
  faults: [{ kind: "half_capacity", node_id: "review" }], result_digest: "ab1234567890cdef",
};
const pin = { ...recipe, id: "pin_1", branch_id: "branch" };
const list = { base_rev: 5, branch_id: "branch", pins: [pin], stale_count: 1 };
const mock = (value: unknown, status = 200) => {
  const fetcher = vi.fn(async (_path: string, _options: RequestInit) => Response.json(value, { status }));
  vi.stubGlobal("fetch", fetcher);
  return fetcher;
};
afterEach(() => vi.unstubAllGlobals());

describe("private pin transport", () => {
  it("whitelists an ordered local recipe and strips stray metadata before sending", async () => {
    const fetcher = mock(pin, 201);
    const raw = { ...recipe, graph: { title: "private" }, faults: [{ ...recipe.faults[0], source: "secret" }] };
    expect(await saveProbePin("branch", raw)).toEqual(pin);
    const [url, init] = fetcher.mock.calls[0];
    expect(url).toBe("/api/branches/branch/probes");
    expect(init).toMatchObject({ method: "POST", cache: "no-store", credentials: "same-origin" });
    expect(JSON.parse(String(init.body))).toEqual(recipe);
  });

  it("refuses a wrong branch, revision, engine, version, order or malformed digest", async () => {
    for (const change of [{ branch_id: "other" }, { base_rev: 6 }, { engine_version: "other" }, { version: 2 },
      { faults: [] }, { faults: [{ kind: "script", node_id: "x" }] }, { result_digest: "malformed" }]) {
      mock({ ...list, pins: [{ ...pin, ...change }] });
      await expect(readProbePins("branch", 5)).rejects.toThrow();
    }
    mock({ ...pin, faults: [{ kind: "reviewer_absent", node_id: "review" }] }, 201);
    await expect(saveProbePin("branch", recipe)).rejects.toThrow();
  });

  it("uses fresh reads, does not echo server text and does not send cancelled requests", async () => {
    const fetcher = mock(list);
    expect(await readProbePins("branch", 5)).toEqual(list);
    expect(fetcher.mock.calls[0][0]).toBe("/api/branches/branch/probes?base_rev=5");
    const aborted = new AbortController();
    aborted.abort();
    await expect(saveProbePin("branch", recipe, aborted.signal)).rejects.toThrow();
    expect(fetcher).toHaveBeenCalledOnce();
    mock({ message: "do not echo private data", code: "revision_conflict" }, 409);
    await expect(saveProbePin("branch", recipe)).rejects.toThrow(/refresh/i);
  });
});
