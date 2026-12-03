// @vitest-environment node
import { describe, expect, it } from "vitest";
import type { Event as NotebookEvent } from "../../src/api/generated";
import {
  frameSeq,
  needsSnapshot,
  planCatchUp,
  shouldFetchAnotherPage,
  snapshotRecovery,
  type RunProgress,
} from "../../src/sync/event_cursor";

function event(seq: number, title = `n${seq}`): NotebookEvent {
  return {
    schema_version: 1,
    notebook_id: "nb-1",
    branch_id: "br-main",
    seq,
    event_kind: "command_committed",
    command_id: null,
    run_id: null,
    actor_kind: "owner",
    actor_id: "00000000-0000-4000-8000-000000000001",
    recorded_at: "2026-12-01T00:00:00Z",
    changes: [{
      kind: "node_upsert",
      value: {
        node_id: `node-${seq}`,
        revision: 1,
        node_type: "concept",
        title,
        body: "",
        epistemic_status: "unknown",
        citations: [],
        actor_kind: "owner",
        actor_id: "00000000-0000-4000-8000-000000000001",
        recorded_at: "2026-12-01T00:00:00Z",
      },
    }],
  };
}

describe("cursor catch-up planning", () => {
  it("applies a contiguous page and stops exactly at the head", () => {
    const plan = planCatchUp(3, { head_seq: 6, events: [event(4), event(5), event(6)] });
    expect(plan.apply.map((e) => e.seq)).toEqual([4, 5, 6]);
    expect(plan.cursor).toBe(6);
    expect(plan.duplicates).toBe(0);
    expect(plan.gap).toBeNull();
    expect(plan.atHead).toBe(true);
    expect(needsSnapshot(plan)).toBe(false);
  });

  it("ignores duplicates even when replaying after a reconnect", () => {
    const plan = planCatchUp(4, { head_seq: 6, events: [event(4), event(5), event(4), event(6)] });
    expect(plan.apply.map((e) => e.seq)).toEqual([5, 6]);
    expect(plan.duplicates).toBe(2);
    expect(plan.cursor).toBe(6);
    expect(plan.gap).toBeNull();
  });

  it("stops at a reordered frame instead of applying ahead of the cursor", () => {
    // Frames 5 and 4 arrive before 3: 5 is a gap, so nothing from the page is
    // applied and the caller refetches from 2. Applying 5 first would overwrite
    // the state that event 3 and 4 are about to change.
    const plan = planCatchUp(2, { head_seq: 5, events: [event(5), event(4), event(3)] });
    expect(plan.apply).toEqual([]);
    expect(plan.cursor).toBe(2);
    expect(plan.gap).toEqual({ expected: 3, saw: 5 });
    expect(needsSnapshot(plan)).toBe(true);
  });

  it("treats a dropped frame as a gap, not a silent skip", () => {
    const plan = planCatchUp(2, { head_seq: 6, events: [event(3), event(5)] });
    expect(plan.apply.map((e) => e.seq)).toEqual([3]);
    expect(plan.gap).toEqual({ expected: 4, saw: 5 });
    expect(plan.cursor).toBe(3);
    expect(needsSnapshot(plan)).toBe(true);
  });

  it("keeps paging when a bounded page does not reach the head", () => {
    const plan = planCatchUp(1, { head_seq: 9, events: [event(2), event(3)] });
    expect(plan.cursor).toBe(3);
    expect(plan.gap).toBeNull();
    expect(plan.atHead).toBe(false);
    expect(needsSnapshot(plan)).toBe(false);
    expect(shouldFetchAnotherPage(plan)).toBe(true);
  });

  it("asks for a snapshot when the server admits events exist but returns none", () => {
    // This is the shape of a cursor below replay retention: head is ahead,
    // nothing can be served, and continuing would silently lose the range.
    const plan = planCatchUp(2, { head_seq: 9, events: [] });
    expect(plan.cursor).toBe(2);
    expect(plan.apply).toEqual([]);
    expect(needsSnapshot(plan)).toBe(true);
    expect(shouldFetchAnotherPage(plan)).toBe(false);

    const atHead = planCatchUp(9, { head_seq: 9, events: [] });
    expect(atHead.atHead).toBe(true);
    expect(needsSnapshot(atHead)).toBe(false);
  });
});

describe("durable frame identity", () => {
  it("accepts only canonical decimal sequence ids", () => {
    expect(frameSeq(null)).toBeNull();
    expect(frameSeq(undefined)).toBeNull();
    expect(frameSeq("")).toBeNull();
    expect(frameSeq("01")).toBeNull();
    expect(frameSeq("-1")).toBeNull();
    expect(frameSeq("1.0")).toBeNull();
    expect(frameSeq("0")).toBe(0);
    expect(frameSeq("12")).toBe(12);
  });

  it("has no place for progress in the cursor", () => {
    const progress: RunProgress = {
      schema_version: 1,
      notebook_id: "nb-1",
      kind: "run_progress",
      runs: [{ run_id: "r1", state: "running", steps_done: 1, steps_total: 3 }],
    };
    // A progress payload is not an Event and carries no seq; the only honest
    // cursor for it is "unchanged".
    expect("seq" in progress).toBe(false);
    expect(frameSeq(null)).toBeNull();
  });
});

describe("expired cursor recovery", () => {
  it("recognizes a 410 cursor_expired and names the snapshot", () => {
    const recovery = snapshotRecovery({
      status: 410,
      code: "cursor_expired",
      message: "gone",
      payload: { current_seq: 12 },
    });
    expect(recovery).toEqual({ kind: "snapshot", reason: "cursor_expired", currentSeq: 12 });
  });

  it("does not turn an ordinary failure into a snapshot", () => {
    expect(snapshotRecovery({ status: 503, code: "unavailable" })).toBeNull();
    expect(snapshotRecovery(new Error("network"))).toBeNull();
    expect(snapshotRecovery(null)).toBeNull();
  });
});
