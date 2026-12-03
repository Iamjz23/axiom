/**
 * Connects the client to the service: snapshot, then a durable cursor.
 *
 * The cursor moves only when an event has been applied to the model. A dropped,
 * duplicated or reordered frame cannot corrupt it: duplicates are ignored, a gap
 * stops application, and both end in a refetch from the last applied sequence —
 * or a fresh snapshot when the server says the cursor is older than its
 * retention window. Heartbeats and run-progress frames never move it.
 */
import type { Event as NotebookEvent, Snapshot } from "../api/generated";
import {
  DURABLE_EVENT_NAME,
  LEGACY_DURABLE_EVENT_NAME,
  PROGRESS_EVENT_NAME,
  frameSeq,
  needsSnapshot,
  planCatchUp,
  shouldFetchAnotherPage,
  snapshotRecovery,
  type RunProgress,
} from "./event_cursor";
import { applyEvents, modelFromSnapshot, type NotebookModel } from "./model";

export type SyncStatus =
  | { state: "idle" }
  | { state: "loading" }
  | { state: "live"; seq: number }
  | { state: "reconnecting"; seq: number; attempt: number }
  | { state: "recovered"; seq: number }
  | { state: "denied"; reason: string };

export interface NotebookTransport {
  snapshot(notebookId: string): Promise<Snapshot>;
  events(notebookId: string, after: number): Promise<{ head_seq: number; events: NotebookEvent[] }>;
  stream(notebookId: string, after: number): EventSource;
}

/** A bounded loop: 200 pages of 500 events is 100k commits, far past retention. */
const MAX_CATCH_UP_PAGES = 200;
const RECONNECT_DELAY_MS = 1_000;

export class NotebookSync {
  private model: NotebookModel | null = null;
  private source: EventSource | null = null;
  private attempt = 0;
  private disposed = false;
  private catchUpRun: Promise<void> | null = null;
  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;

  constructor(
    private readonly transport: NotebookTransport,
    private readonly notebookId: string,
    private readonly onModel: (model: NotebookModel) => void,
    private readonly onStatus: (status: SyncStatus) => void,
    private readonly onProgress?: (progress: RunProgress) => void,
  ) {}

  get current(): NotebookModel | null {
    return this.model;
  }

  async start(): Promise<void> {
    this.onStatus({ state: "loading" });
    try {
      await this.resync();
      this.openStream();
    } catch (error) {
      this.onStatus({
        state: "denied",
        reason: error instanceof Error ? error.message : "notebook unavailable",
      });
    }
  }

  async resync(): Promise<void> {
    const snapshot = await this.transport.snapshot(this.notebookId);
    this.model = modelFromSnapshot(snapshot);
    this.onModel(this.model);
    this.attempt = 0;
    this.onStatus({ state: "live", seq: this.model.seq });
  }

  private openStream(): void {
    if (this.disposed || !this.model) return;
    this.closeStream();
    const source = this.transport.stream(this.notebookId, this.model.seq);
    this.source = source;

    const onDurable = (raw: Event) => {
      const message = raw as MessageEvent<string>;
      const idSeq = frameSeq(message.lastEventId);
      if (!this.model) return;
      let event: NotebookEvent;
      try {
        event = JSON.parse(message.data) as NotebookEvent;
      } catch {
        return; // a malformed durable frame will be refetched from the cursor
      }
      if (!Number.isSafeInteger(event.seq)) return;
      // A frame with an id must agree with its payload. A frame without one can
      // still be durable (some EventSource implementations omit lastEventId),
      // but its payload sequence is the only thing that may advance the cursor.
      if (idSeq !== null && event.seq !== idSeq) return;
      if (event.seq <= this.model.seq) return; // a duplicate after a reconnect
      void this.receive(event);
    };
    source.addEventListener(DURABLE_EVENT_NAME, onDurable);
    source.addEventListener(LEGACY_DURABLE_EVENT_NAME, onDurable);
    source.addEventListener(PROGRESS_EVENT_NAME, (raw) => {
      if (!this.onProgress) return;
      try {
        this.onProgress(JSON.parse((raw as MessageEvent<string>).data) as RunProgress);
      } catch {
        // Progress is transient by definition; a bad frame is not a sync failure.
      }
    });

    source.onerror = () => {
      if (this.disposed) return;
      this.attempt += 1;
      this.onStatus({
        state: "reconnecting", seq: this.model?.seq ?? 0, attempt: this.attempt,
      });
      // Own the reconnection. Close before EventSource's native retry can resend a
      // Last-Event-ID that reflects receipt rather than application, then catch up
      // over HTTP from the cursor the model actually holds.
      this.closeStream();
      void this.catchUp()
        .then(() => this.openStream())
        .catch(() => this.scheduleReconnect());
    };
  }

  private scheduleReconnect(): void {
    if (this.disposed || this.reconnectTimer !== null) return;
    this.onStatus({
      state: "reconnecting", seq: this.model?.seq ?? 0, attempt: this.attempt,
    });
    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;
      if (this.disposed) return;
      void this.catchUp()
        .then(() => this.openStream())
        .catch(() => this.scheduleReconnect());
    }, RECONNECT_DELAY_MS);
  }

  /** Coalesce concurrent reconnect and catch-up attempts into one replay. */
  private catchUp(): Promise<void> {
    if (this.catchUpRun) return this.catchUpRun;
    this.catchUpRun = this.runCatchUp().finally(() => {
      this.catchUpRun = null;
    });
    return this.catchUpRun;
  }

  private async runCatchUp(): Promise<void> {
    if (!this.model) return;
    for (let pages = 0; pages < MAX_CATCH_UP_PAGES; pages += 1) {
      let page: { head_seq: number; events: NotebookEvent[] };
      try {
        page = await this.transport.events(this.notebookId, this.model.seq);
      } catch (error) {
        // 410 cursor_expired is terminal for this cursor: the snapshot is the
        // only honest continuation, and the error names that recovery.
        if (snapshotRecovery(error)) {
          await this.resync();
          return;
        }
        throw error;
      }
      const plan = planCatchUp(this.model.seq, page);
      if (plan.apply.length > 0) {
        const { model, stop } = applyEvents(this.model, plan.apply);
        this.model = model;
        this.onModel(model);
        if (stop === "refresh" || stop === "gap") {
          await this.resync();
          return;
        }
      }
      if (needsSnapshot(plan)) {
        await this.resync();
        return;
      }
      if (!shouldFetchAnotherPage(plan)) break;
    }
    this.onStatus({ state: "recovered", seq: this.model?.seq ?? 0 });
  }

  async receive(event: NotebookEvent): Promise<void> {
    if (!this.model) return;
    const plan = planCatchUp(this.model.seq, { head_seq: event.seq, events: [event] });
    if (plan.gap) {
      // A live frame that skips a sequence means frames were lost in flight:
      // ask for the missing range rather than applying out of order.
      try {
        await this.catchUp();
        this.openStream();
      } catch {
        this.scheduleReconnect();
      }
      return;
    }
    if (plan.apply.length === 0) return;
    const { model, stop } = applyEvents(this.model, plan.apply);
    this.model = model;
    this.onModel(model);
    if (stop) {
      await this.resync();
      this.openStream();
      return;
    }
    if (!model.stale) this.onStatus({ state: "live", seq: model.seq });
  }

  service(limit: number): void {
    void limit;
  }

  closeStream(): void {
    this.source?.close();
    this.source = null;
  }

  dispose(): void {
    this.disposed = true;
    if (this.reconnectTimer !== null) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
    this.closeStream();
  }
}
