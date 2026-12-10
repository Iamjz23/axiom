import type { SweepResult } from "../domain/sweep";
import {
  runSweepRequest,
  type SweepJobRequest,
  type SweepWorkerRequest,
  type SweepWorkerResponse,
} from "../workers/sweep.protocol";

/**
 * The comparison sweep is asynchronous on purpose: a 400-point sweep projects
 * the whole route at every value, and doing that on the render thread made the
 * canvas stall (D-33, W5c.2). This module owns the contract around that
 * asynchrony:
 *
 * - every request has a generation ID;
 * - every result is guarded by the semantic digest of the graphs it described;
 * - a newer request cancels (or, at worst, ignores) the older one;
 * - the owner of the job can cancel it;
 * - the last confirmed result keeps the revision it was confirmed at, so the
 *   Freeze control can require "confirmed and current", not merely "arrived".
 *
 * The worker does no network access. In jsdom and in unit tests the executor
 * falls back to computing the same request synchronously.
 */

export type SweepExecutor = {
  run: (request: SweepJobRequest) => Promise<SweepResult>;
  cancel: () => void;
  dispose: () => void;
};

/** The fallback: the same computation, on the caller's thread. */
export function createSyncSweepExecutor(): SweepExecutor {
  let cancelled = false;
  return {
    run(request) {
      if (cancelled) return Promise.reject(new Error("The sweep was cancelled."));
      try {
        return Promise.resolve(runSweepRequest(request));
      } catch (error) {
        return Promise.reject(error instanceof Error ? error : new Error("The sweep failed."));
      }
    },
    cancel() {
      cancelled = true;
    },
    dispose() {
      cancelled = true;
    },
  };
}

type Pending = { resolve: (result: SweepResult) => void; reject: (error: Error) => void };

/**
 * The module worker. The URL form is the one Vite rewrites into a separate
 * worker bundle; it must stay a literal for the build. Cancellation terminates
 * the worker, which is the only way to stop a synchronous sweep already
 * running inside it; the next run starts a fresh one.
 */
export function createWorkerSweepExecutor(): SweepExecutor {
  let worker: Worker | null = new Worker(new URL("../workers/sweep.worker.ts", import.meta.url), { type: "module" });
  let sequence = 0;
  const pending = new Map<number, Pending>();

  const failAll = (message: string) => {
    for (const entry of pending.values()) entry.reject(new Error(message));
    pending.clear();
  };

  const wire = (target: Worker) => {
    target.onmessage = (event: MessageEvent<SweepWorkerResponse>) => {
      const message = event.data;
      if (!message || typeof message.id !== "number") return;
      const entry = pending.get(message.id);
      if (!entry) return;
      pending.delete(message.id);
      if (message.type === "result") entry.resolve(message.result);
      else entry.reject(new Error(message.message));
    };
    target.onerror = () => {
      failAll("The sweep worker failed before answering.");
      // A worker that failed to load cannot answer the next request either; the
      // next run starts a fresh one.
      if (worker === target) {
        target.terminate();
        worker = null;
      }
    };
  };
  wire(worker);

  const ensure = (): Worker => {
    if (!worker) {
      worker = new Worker(new URL("../workers/sweep.worker.ts", import.meta.url), {
        type: "module",
      });
      wire(worker);
    }
    return worker;
  };

  return {
    run(request) {
      const id = sequence + 1;
      sequence = id;
      return new Promise<SweepResult>((resolve, reject) => {
        pending.set(id, { resolve, reject });
        try {
          const message: SweepWorkerRequest = { type: "sweep", id, request };
          ensure().postMessage(message);
        } catch (error) {
          pending.delete(id);
          reject(error instanceof Error ? error : new Error("The sweep worker did not start."));
        }
      });
    },
    cancel() {
      failAll("The sweep was cancelled.");
      if (worker) {
        worker.terminate();
        worker = null;
      }
    },
    dispose() {
      failAll("The sweep job was closed.");
      if (worker) {
        worker.terminate();
        worker = null;
      }
    },
  };
}

/**
 * Prefer a real module worker. jsdom has no Worker, and a construction failure
 * must not leave the picker unusable, so both paths fall back to the synchronous
 * implementation of the same request.
 */
export function createSweepExecutor(): SweepExecutor {
  if (typeof Worker === "undefined") return createSyncSweepExecutor();
  try {
    return createWorkerSweepExecutor();
  } catch {
    return createSyncSweepExecutor();
  }
}

export type SweepJobStatus =
  | "idle"
  | "running"
  | "confirmed"
  | "stale"
  | "cancelled"
  | "error";

export type SweepConfirmation = {
  generation: number;
  digest: string;
  /** The branch revision the result was confirmed at, when one was supplied. */
  revision: number | null;
  /** The exact request that produced the result, so the label can name its settings. */
  request: SweepJobRequest;
  result: SweepResult;
};

export type SweepJobSnapshot = {
  generation: number;
  status: SweepJobStatus;
  /** The digest of the request that owns this generation. */
  digest: string | null;
  /** The revision supplied with the request that owns this generation. */
  revision: number | null;
  /** The request that owns this generation. */
  request: SweepJobRequest | null;
  /** The current generation's confirmed result; null while it runs or after a stale/cancel. */
  result: SweepResult | null;
  /** The last result accepted against the digest current at that moment. */
  confirmed: SweepConfirmation | null;
  error: string | null;
};

export function initialSweepJobSnapshot(): SweepJobSnapshot {
  return {
    generation: 0,
    status: "idle",
    digest: null,
    revision: null,
    request: null,
    result: null,
    confirmed: null,
    error: null,
  };
}

export type SweepJobOptions = {
  run: (request: SweepJobRequest) => Promise<SweepResult>;
  cancel: () => void;
  /** The digest of the graph on screen right now. */
  currentDigest: () => string;
  /** The revision of the branch on screen right now, when the caller has one. */
  currentRevision?: () => number | null;
  onChange?: (snapshot: SweepJobSnapshot) => void;
};

/**
 * One owner for one picker. Starting a request supersedes whatever ran before;
 * cancelling withdraws the current sweep. A late reply from either is dropped by
 * the generation and digest checks before it can become a confirmed result.
 */
export class SweepJob {
  private generation = 0;
  private state: SweepJobSnapshot = initialSweepJobSnapshot();
  private disposed = false;
  private readonly options: SweepJobOptions;

  constructor(options: SweepJobOptions) {
    this.options = options;
  }

  start(
    request: SweepJobRequest,
    digest: string = this.options.currentDigest(),
    revision: number | null = this.options.currentRevision?.() ?? null,
  ): number {
    if (this.disposed) return this.generation;
    const generation = this.generation + 1;
    const wasRunning = this.state.status === "running";
    this.generation = generation;
    if (wasRunning) this.options.cancel();
    this.state = {
      generation,
      status: "running",
      digest,
      revision,
      request,
      result: null,
      confirmed: this.state.confirmed,
      error: null,
    };
    this.emit();
    let promise: Promise<SweepResult>;
    try {
      promise = this.options.run(request);
    } catch (error) {
      this.fail(generation, error);
      return generation;
    }
    promise.then(
      (result) => this.accept(generation, digest, revision, request, result),
      (error: unknown) => this.fail(generation, error),
    );
    return generation;
  }

  /** The owner's cancel. It invalidates the in-flight generation and the confirmation gate. */
  cancel(): void {
    if (this.disposed) return;
    if (this.state.status === "idle") return;
    const wasRunning = this.state.status === "running";
    this.generation += 1;
    this.state = {
      ...this.state,
      generation: this.generation,
      status: "cancelled",
      result: null,
      error: null,
    };
    if (wasRunning) this.options.cancel();
    this.emit();
  }

  snapshot(): SweepJobSnapshot {
    return this.state;
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.generation += 1;
    if (this.state.status === "running") this.options.cancel();
    this.state = { ...this.state, status: "cancelled", result: null };
  }

  private emit(): void {
    this.options.onChange?.({ ...this.state });
  }

  private accept(
    generation: number,
    digest: string,
    revision: number | null,
    request: SweepJobRequest,
    result: SweepResult,
  ): void {
    if (this.disposed) return;
    // A newer request owns the slot: this reply describes a graph that is no
    // longer the one on screen.
    if (generation !== this.generation) return;
    // The digest guard is the second line: the generation still matches, but the
    // cards underneath it changed while the worker was busy.
    if (digest !== this.options.currentDigest()) {
      this.state = {
        ...this.state,
        status: "stale",
        result: null,
        error: null,
      };
      this.emit();
      return;
    }
    this.state = {
      generation,
      status: "confirmed",
      digest,
      revision,
      request,
      result,
      confirmed: { generation, digest, revision, request, result },
      error: null,
    };
    this.emit();
  }

  private fail(generation: number, error: unknown): void {
    if (this.disposed || generation !== this.generation) return;
    this.state = {
      ...this.state,
      status: "error",
      result: null,
      error: error instanceof Error ? error.message : "The sweep failed.",
    };
    this.emit();
  }
}
