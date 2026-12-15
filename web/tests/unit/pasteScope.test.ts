import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { api } from "../../src/api/client";
import { useBlueprint } from "../../src/state/blueprint";

/**
 * Handbook M1.4 / F06: a pasted company record entered shareable through the
 * scenario library while the Sources drawer defaulted to private, and a failed
 * source write left a project that looked saved with no way to recover the text.
 */
function stubCreation() {
  vi.spyOn(api, "createBlueprint").mockResolvedValue({
    blueprint: { id: "bp_test", title: "Invoice — one week", mode: "business" },
    branch_id: "br_test",
    rev: 0,
  } as never);
  vi.spyOn(api, "listBlueprints").mockResolvedValue({ items: [] } as never);
  vi.spyOn(api, "listSources").mockResolvedValue({ items: [] } as never);
}

function resetStore() {
  useBlueprint.setState({
    hydrated: false,
    blueprintId: null,
    branchId: null,
    saveState: "saved",
    saveError: null,
    pendingSource: null,
    sourceNotice: null,
    sources: [],
    rev: 0,
  });
}

describe("a pasted source keeps its scope and survives a failed write", () => {
  beforeEach(() => {
    resetStore();
    stubCreation();
  });
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("stores company material as private unless the author chooses otherwise", async () => {
    const addSource = vi.spyOn(api, "addSource").mockImplementation(async (_id,input) => ({ ...input,id:input.source_id,version:1 }) as never);
    await useBlueprint.getState().startCustomCase({
      word: "Invoice",
      sourceTitle: "Vendor note",
      text: "Synthetic record PRIVATE-1",
      shareScope: "private",
    });
    expect(addSource).toHaveBeenCalledWith(
      "bp_test",
      expect.objectContaining({ share_scope: "private" }),
    );
    expect(useBlueprint.getState().blueprintId).toBe("bp_test");
  });

  it("passes an explicit shareable choice through", async () => {
    const addSource = vi.spyOn(api, "addSource").mockImplementation(async (_id,input) => ({ ...input,id:input.source_id,version:1 }) as never);
    await useBlueprint.getState().startCustomCase({
      word: "Invoice",
      sourceTitle: "Public posting",
      text: "Public record",
      shareScope: "shareable",
    });
    expect(addSource).toHaveBeenCalledWith(
      "bp_test",
      expect.objectContaining({ share_scope: "shareable" }),
    );
  });

  it("keeps the project and the text when the source write fails, then retries", async () => {
    const addSource = vi
      .spyOn(api, "addSource")
      .mockRejectedValueOnce(new Error("disk full"))
      .mockImplementationOnce(async (_id,input) => ({ ...input,id:input.source_id,version:1 }) as never);
    await useBlueprint.getState().startCustomCase({
      word: "Invoice",
      sourceTitle: "Vendor note",
      text: "Synthetic record RECOVER-1",
      shareScope: "private",
    });
    const failed = useBlueprint.getState();
    expect(failed.blueprintId).toBe("bp_test");
    expect(failed.pendingSource).toMatchObject({
      blueprintId: "bp_test",
      text: "Synthetic record RECOVER-1",
      shareScope: "private",
    });
    expect(failed.sourceNotice).toContain("Project saved");

    const recovered = await useBlueprint.getState().retryPendingSource();
    expect(recovered).toBe(true);
    expect(useBlueprint.getState().pendingSource).toBeNull();
    expect(useBlueprint.getState().sourceNotice).toContain("Source saved");
    expect(addSource).toHaveBeenCalledTimes(2);
  });

  it("keeps the pending text when the retry also fails", async () => {
    const addSource = vi
      .spyOn(api, "addSource")
      .mockRejectedValueOnce(new Error("disk full"))
      .mockRejectedValueOnce(new Error("still broken"));
    await useBlueprint.getState().startCustomCase({
      word: "Invoice",
      sourceTitle: "Vendor note",
      text: "Synthetic record RECOVER-2",
      shareScope: "private",
    });
    expect(await useBlueprint.getState().retryPendingSource()).toBe(false);
    expect(useBlueprint.getState().pendingSource?.text).toContain("RECOVER-2");
    expect(useBlueprint.getState().sourceNotice).toContain("still could not be saved");
    expect(addSource).toHaveBeenCalledTimes(2);
  });

  it("discloses the storage limit instead of truncating silently", async () => {
    const addSource = vi.spyOn(api, "addSource").mockImplementation(async (_id,input) => ({ ...input,id:input.source_id,version:1 }) as never);
    const text = "x".repeat(200_001);
    await useBlueprint.getState().startCustomCase({
      word: "Invoice",
      sourceTitle: "Long note",
      text,
      shareScope: "private",
    });
    const sent = addSource.mock.calls[0][1] as { text: string };
    expect(sent.text.length).toBe(200_000);
    expect(useBlueprint.getState().sourceNotice).toContain("200,000");
  });
});
