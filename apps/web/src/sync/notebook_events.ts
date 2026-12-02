/**
 * Connects the client to the service: snapshot, then SSE replay from the same
 * cursor. A gap or refresh request re-fetches a snapshot instead of guessing.
 */
import type { Event as NotebookEvent, Snapshot } from "../api/generated";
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

export class NotebookSync {
  private model: NotebookModel | null = null;
  private source: EventSource | null = null;
  private attempt = 0;
  private disposed = false;

  constructor(
    private readonly transport: NotebookTransport,
    private readonly notebookId: string,
    private readonly onModel: (model: NotebookModel) => void,
    private readonly onStatus: (status: SyncStatus) => void,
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
    this.onStatus({ state: "live", seq: this.model.seq });
  }

  private openStream(): void {
    if (this.disposed || !this.model) return;
    this.closeStream();
    const cursor = this.model.seq;
    const source = this.transport.stream(this.notebookId, cursor);
    this.source = source;
    source.addEventListener("notebook", (raw) => {
      const event = JSON.parse((raw as MessageEvent<string>).data) as NotebookEvent;
      void this.receive(event);
    });
    source.onerror = () => {
      if (this.disposed) return;
      this.attempt += 1;
      this.onStatus({ state: "reconnecting", seq: this.model?.seq ?? cursor, attempt: this.attempt });
      // Replay by HTTP rather than trusting a resumed stream after uncertainty.
      void this.catchUp().then(() => this.openStream());
    };
  }

  private async catchUp(): Promise<void> {
    if (!this.model) return;
    const { events, head_seq } = await this.transport.events(this.notebookId, this.model.seq);
    this.applyIncoming(events);
    if (this.model && this.model.seq < head_seq && events.length === 0) {
      await this.resync();
    }
    this.onStatus({ state: "recovered", seq: this.model?.seq ?? 0 });
  }

  async receive(event: NotebookEvent): Promise<void> {
    this.applyIncoming([event]);
  }

  private applyIncoming(events: NotebookEvent[]): void {
    if (!this.model) return;
    const { model, stop } = applyEvents(this.model, events);
    this.model = model;
    this.onModel(model);
    if (stop === "gap" || stop === "refresh") {
      this.onStatus({ state: "reconnecting", seq: model.seq, attempt: 0 });
      void this.resync().then(() => this.openStream());
    } else if (!model.stale) {
      this.onStatus({ state: "live", seq: model.seq });
    }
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
    this.closeStream();
  }
}
