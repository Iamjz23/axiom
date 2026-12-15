import { afterEach, describe, expect, it, vi } from "vitest";
import { prepareWalk, releaseWalk } from "../../src/api/export";
import ap from "../../../fixtures/studio/ap.axiom.json";

const mock = vi.fn();
afterEach(() => { vi.unstubAllGlobals(); mock.mockReset(); });

function prepare(changes = {}) {
  const packet = {
    format: "bundle", base_rev: 5, token: "only-use-this-once", generation_id: "generation-one",
    expires_at: new Date(Date.now() + 250_000).toISOString(),
    snapshot: { version: 1, current: { graph: ap.graph, meta: null }, before: null,
      comparison: "unpaired", synthetic: true },
    ...changes,
  };
  vi.stubGlobal("fetch", mock);
  mock.mockResolvedValueOnce(Response.json(packet));
  return prepareWalk("branch-a", 5, "bundle");
}

describe("single-use export authorization", () => {
  it("binds both artifacts to one immutable snapshot + release, never submits graph or source data", async () => {
    const prepared = await prepare();
    expect(mock.mock.calls[0][0]).toBe("/api/branches/branch-a/studio-export/prepare");
    expect(mock.mock.calls[0][1]).toMatchObject({ method: "POST", cache: "no-store", redirect: "error",
      credentials: "same-origin", body: JSON.stringify({ base_rev: 5, format: "bundle" }) });
    expect(Object.isFrozen(prepared.snapshot.current.graph.nodes[0].data)).toBe(true);
    mock.mockResolvedValueOnce(Response.json({ released: true, format: "bundle", base_rev: 5 }));
    const release = () => releaseWalk("branch-a", 5, "bundle", prepared);
    const first = release();
    await expect(release()).rejects.toThrow();
    await expect(first).resolves.toMatchObject({ released: true });
    expect(mock.mock.calls[1][0]).toBe("/api/branches/branch-a/studio-export/release");
    expect(JSON.parse(mock.mock.calls[1][1].body)).toEqual({
      base_rev: 5, format: "bundle", token: prepared.token, generation_id: prepared.generation_id,
    });
    expect(mock).toHaveBeenCalledTimes(2);
  });
  it("cannot cross branches, revisions, formats or substitute a prepared object", async () => {
    const prepared = await prepare();
    await expect(releaseWalk("branch-b", 5, "bundle", prepared)).rejects.toThrow();
    await expect(releaseWalk("branch-a", 6, "bundle", prepared)).rejects.toThrow();
    await expect(releaseWalk("branch-a", 5, "simulator", prepared)).rejects.toThrow();
    await expect(releaseWalk("branch-a", 5, "bundle", { ...prepared })).rejects.toThrow();
    expect(mock).toHaveBeenCalledTimes(1);
  });
  it("refuses malformed, expired or mismatched packets and invalid release receipts", async () => {
    for (const bad of [{ token: "" }, { generation_id: null }, { expires_at: "invalid" },
      { expires_at: "2000-01-01T00:00:00Z" }, { snapshot: {} }, { base_rev: 6 }, { format: "simulator" }]) {
      await expect(prepare(bad)).rejects.toThrow();
    }
    for (const response of [{}, { released: 1 }, { released: true, format: "simulator", base_rev: 5 },
      { released: true, format: "bundle", base_rev: 6 }]) {
      const prepared = await prepare();
      mock.mockResolvedValueOnce(Response.json(response));
      await expect(releaseWalk("branch-a", 5, "bundle", prepared)).rejects.toThrow();
    }
  });
  it("returns only known blocker codes and panel anchors, never raw server messages", async () => {
    vi.stubGlobal("fetch", mock);
    mock.mockResolvedValueOnce(Response.json({ code: "export_blocked", message: "private note",
      details: { targets: ["sources", "field", "claims", "review", "secret"] } }, { status: 409 }));
    await expect(prepareWalk("branch-a", 5, "simulator")).rejects.toMatchObject({
      code: "export_blocked", status: 409, message: expect.not.stringContaining("private note"),
      body: { details: { targets: ["sources", "field", "claims", "review"] } },
    });
  });
});
