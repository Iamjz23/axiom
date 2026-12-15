import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { practiceApi } from "../../src/api/apPractice";
import { AP_INITIAL, type APPracticeRecord, type APRevision } from "../../src/domain/apPractice";
import type { StudioMeta } from "../../src/domain/studio";
import { useAPPractice as practice, isAPPractice, startAPPractice } from "../../src/state/apPractice";
import { useBlueprint } from "../../src/state/blueprint";

const revision = { cause: "extraction", check: "compare_fields", authority: "reviewer", flip: "footer_absent" } as const;
const marker = { practice: "ap-practice/1" } as StudioMeta;
const record: APPracticeRecord = {
  stage: "reveal", blueprintId: "practice", decisionId: "a".repeat(64), branchId: "baseline", baseRev: 0,
  policy: { version: "ap-release/1", rule: "Resolving a purchase-order mismatch and approving payment are separate duties. Payment requires sign-off by an AP reviewer." },
  evidenceRevision: "b".repeat(64), prediction: "supplier", revision: null, review: null,
  witnesses: [...AP_INITIAL, ...(["E3", "E4", "E5"] as const).map((id) => ({ id, label: id, quote: id }))],
};
const reviewed: APPracticeRecord = {
  ...record, stage: "review", revision,
  review: { status: "supported", relations: [], finding: "check", next_check: "input", authority: "human", flip: "PO" },
};
const original = useBlueprint.getState();
function open(id: string) {
  useBlueprint.setState({ blueprintId: id, studioMeta: id === "practice" ? marker : null,
    practiceBranchId: id === "practice" ? "baseline" : null });
}

describe("synthetic AP rehearsal", () => {
  beforeEach(async () => {
    open("previous");
    await practice.getState().resume(null);
    useBlueprint.setState({
      flushSave: vi.fn(async () => undefined),
      openBlueprint: vi.fn(async (id: string) => { open(id); return true; }),
      saveState: "saved", whatIf: null,
    });
  });
  afterEach(() => {
    useBlueprint.setState(original);
    vi.restoreAllMocks();
  });

  it("stores the prediction before opening and exposes feedback only on explicit revision", async () => {
    const started = vi.spyOn(practiceApi, "start").mockResolvedValue(record);
    const revised = vi.spyOn(practiceApi, "revise").mockResolvedValue(reviewed);
    const pending = startAPPractice("supplier");
    expect(practice.getState()).toMatchObject({ stage: "loading", review: null, witnesses: [] });
    expect(isAPPractice("previous")).toBe(false);
    await pending;
    expect(started).toHaveBeenCalledWith("supplier", expect.stringMatching(/^[0-9a-f]{32}$/));
    expect(practice.getState()).toMatchObject({ ...record, previousId: "previous" });
    expect(isAPPractice("practice")).toBe(true);
    await Promise.all([practice.getState().submit(revision), practice.getState().submit(revision)]);
    expect(revised).toHaveBeenCalledTimes(1);
    expect(revised).toHaveBeenCalledWith("practice", record.decisionId, revision);
    expect(practice.getState()).toMatchObject(reviewed);
    await practice.getState().submit({ ...revision, authority: "auto_release" } as APRevision);
    expect(revised).toHaveBeenCalledTimes(1);
  });

  it("never grades a new answer without the exact exercise policy and preserves a historical review", async () => {
    open("practice");
    vi.spyOn(practiceApi, "resume")
      .mockResolvedValueOnce({ ...record, policy: undefined })
      .mockResolvedValueOnce({ ...record, policy: { version: "ap-release/1", rule: "Unrecognized policy" } })
      .mockResolvedValueOnce({ ...reviewed, policy: undefined });
    const revised = vi.spyOn(practiceApi, "revise");
    for (let i = 0; i < 2; i++) {
      await practice.getState().resume("practice");
      expect(practice.getState()).toMatchObject({ stage: "error", witnesses: [], policy: undefined });
      await practice.getState().submit(revision);
      expect(revised).not.toHaveBeenCalled();
    }
    await practice.getState().resume("practice");
    expect(practice.getState()).toMatchObject({ stage: "review", policy: undefined, review: reviewed.review });
  });

  it("does not assign late replies to the next project or fetch for an ordinary board", async () => {
    let finish!: (data: APPracticeRecord) => void;
    const resume = vi.spyOn(practiceApi, "resume").mockImplementation(() => new Promise((done) => { finish = done; }));
    await practice.getState().resume("previous");
    expect(resume).not.toHaveBeenCalled();
    open("practice");
    const pending = practice.getState().resume("practice");
    open("other");
    await practice.getState().resume("other");
    finish(reviewed);
    await pending;
    expect(practice.getState()).toMatchObject({ stage: "off", blueprintId: null, review: null, witnesses: [] });
  });

  it("clears old evidence on a stale permission or scope response", async () => {
    open("practice");
    vi.spyOn(practiceApi, "resume").mockResolvedValueOnce(reviewed)
      .mockRejectedValueOnce(new Error("Practice stale")).mockResolvedValueOnce({ ...record, review: reviewed.review });
    await practice.getState().resume("practice");
    expect(practice.getState().review).toBeTruthy();
    await practice.getState().resume("practice");
    expect(practice.getState()).toMatchObject({ stage: "error", witnesses: [], review: null });
    await practice.getState().resume("practice");
    expect(practice.getState()).toMatchObject({ stage: "error", witnesses: [], review: null });
  });

  it("refuses to create a project while a previous board has an unresolved save conflict", async () => {
    useBlueprint.setState({ saveState: "conflict" });
    const start = vi.spyOn(practiceApi, "start").mockResolvedValue(record);
    await expect(startAPPractice("supplier")).rejects.toThrow("pending changes");
    expect(start).not.toHaveBeenCalled();
    expect(useBlueprint.getState().blueprintId).toEqual("previous");
  });

  it("refuses a different root or an initial brief that changed before reveal", async () => {
    open("practice");
    vi.spyOn(practiceApi, "resume").mockResolvedValueOnce({ ...record, branchId: "child" })
      .mockResolvedValueOnce({ ...record, witnesses: record.witnesses.map((e) =>
        e.id === "E2" ? { ...e, quote: "The initial account changed." } : e) });
    for (let i = 0; i < 2; i++) {
      await practice.getState().resume("practice");
      expect(practice.getState()).toMatchObject({ stage: "error", review: null, witnesses: [] });
    }
  });

  it("retries a lost start with the same idempotency key and no duplicate board switch", async () => {
    const start = vi.spyOn(practiceApi, "start").mockRejectedValueOnce(new Error("Network")).mockResolvedValueOnce(record);
    await expect(startAPPractice("supplier")).rejects.toThrow("Network");
    expect(useBlueprint.getState().blueprintId).toBe("previous");
    await startAPPractice("supplier");
    expect(start.mock.calls[0]).toEqual(start.mock.calls[1]);
    expect(useBlueprint.getState().openBlueprint).toHaveBeenCalledTimes(1);
  });
});
