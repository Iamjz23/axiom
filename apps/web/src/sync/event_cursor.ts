/**
 * Cursor arithmetic for durable replay.
 *
 * A cursor is the last sequence that has been **applied** to the model — never a
 * sequence merely seen on a socket. The rules are deliberately small and live in
 * one place so the transport cannot invent a second, slightly different one:
 *
 *  - `seq <= cursor` is a duplicate; ignore it, even if its payload differs.
 *  - `seq == cursor + 1` is the only frame allowed to advance the cursor.
 *  - `seq > cursor + 1` is a gap. Stop; the missing range must be fetched from
 *    the server rather than guessed at.
 *  - a frame with no valid id (heartbeat, transient progress) cannot advance
 *    anything, no matter what name it arrives under.
 *
 * Reordering is therefore harmless: a late frame is a duplicate and an early
 * frame is a gap, and both converge on the same refetch from `cursor`.
 */
import type { Event as NotebookEvent } from "../api/generated";

export const DURABLE_EVENT_NAME = "notebook_event";
/** Older servers used this name; keep reading it so a deploy cannot blank a page. */
export const LEGACY_DURABLE_EVENT_NAME = "notebook";
export const PROGRESS_EVENT_NAME = "progress";

export type ReplayPage = { head_seq: number; events: NotebookEvent[] };

export type CatchUpPlan = {
  /** Last sequence that may be applied. */
  cursor: number;
  /** Contiguous events to apply, in sequence order. */
  apply: NotebookEvent[];
  /** Frames at or below the cursor, ignored. */
  duplicates: number;
  /** First missing sequence, if the page is not contiguous from the cursor. */
  gap: { expected: number; saw: number } | null;
  /** Sequence the server says is current; never below `cursor`. */
  head: number;
  /** The cursor reached the head and nothing was missing. */
  atHead: boolean;
};

export function planCatchUp(cursor: number, page: ReplayPage): CatchUpPlan {
  let next = cursor;
  const apply: NotebookEvent[] = [];
  let duplicates = 0;
  let gap: CatchUpPlan["gap"] = null;
  for (const event of page.events) {
    if (event.seq <= next) {
      duplicates += 1;
      continue;
    }
    if (event.seq !== next + 1) {
      gap = { expected: next + 1, saw: event.seq };
      break;
    }
    apply.push(event);
    next = event.seq;
  }
  const head = Math.max(page.head_seq, next);
  return { cursor: next, apply, duplicates, gap, head, atHead: gap === null && next >= head };
}

/**
 * Why the caller must take a snapshot instead of another page.
 *
 * An empty page with a head ahead of the cursor is the shape of an expired
 * cursor: the server has sequences the client cannot be given. A gap is the
 * same repair, and a page that does not reach the head but did apply events is
 * *not* a reason to snapshot — the caller keeps paging.
 */
export function needsSnapshot(plan: CatchUpPlan): boolean {
  if (plan.gap) return true;
  return plan.apply.length === 0 && plan.cursor < plan.head;
}

export function shouldFetchAnotherPage(plan: CatchUpPlan): boolean {
  return plan.gap === null && plan.apply.length > 0 && plan.cursor < plan.head;
}

export type SnapshotRecovery = {
  kind: "snapshot";
  reason: string;
  currentSeq: number | null;
};

/**
 * Recognize a terminal cursor refusal (410 / `cursor_expired`).
 *
 * Duck-typed on purpose: this module must stay free of runtime imports so it can
 * be unit-tested in a plain node environment and reused by a fetch-based reader.
 */
export function snapshotRecovery(error: unknown): SnapshotRecovery | null {
  if (!error || typeof error !== "object") return null;
  const candidate = error as {
    status?: unknown;
    code?: unknown;
    message?: unknown;
    payload?: { current_seq?: unknown };
    currentSeq?: unknown;
  };
  const expired = candidate.status === 410 || candidate.code === "cursor_expired";
  if (!expired) return null;
  const raw = candidate.payload?.current_seq ?? candidate.currentSeq;
  return {
    kind: "snapshot",
    reason: typeof candidate.code === "string" ? candidate.code : "cursor_expired",
    currentSeq: typeof raw === "number" && Number.isSafeInteger(raw) ? raw : null,
  };
}

/** A sequence id is durable. Heartbeats and progress frames have none. */
export function frameSeq(id: string | null | undefined): number | null {
  if (id === null || id === undefined) return null;
  if (!/^(0|[1-9][0-9]*)$/.test(id)) return null;
  const seq = Number(id);
  return Number.isSafeInteger(seq) ? seq : null;
}

/** Transient run progress. Never an Event and never allowed to advance a cursor. */
export type RunProgress = {
  schema_version: 1;
  notebook_id: string;
  kind: "run_progress";
  runs: Array<{
    run_id: string;
    state: string;
    steps_done: number;
    steps_total: number;
  }>;
};
