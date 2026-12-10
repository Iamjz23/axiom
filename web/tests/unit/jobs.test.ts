import { describe, expect, it } from "vitest";
import type { SweepResult } from "../../src/domain/sweep";
import { seedEdges, seedNodes } from "../../src/domain/seed";
import {
  SweepJob,
  createSyncSweepExecutor,
  initialSweepJobSnapshot,
} from "../../src/state/jobs";
import type { SweepJobRequest } from "../../src/workers/sweep.protocol";

/**
 * W5c.2 / D-33: the sweep is asynchronous, so the thing that decides whether a
 * result may be shown is not "it arrived" but "it belongs to the generation and
 * the graph on screen". These tests use a deferred executor so the order of
 * replies is explicit; no timers and no workers.
 */

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function request(name = "Faster"): SweepJobRequest {
  return {
    left: { name: "Baseline", nodes: seedNodes, edges: seedEdges, requestedUnits: 6 },
    right: { name, nodes: seedNodes, edges: seedEdges, requestedUnits: 6 },
    sweep: { kind: "requestedUnits" },
    from: 4,
    to: 6,
    metric: "served",
    scope: "both",
  };
}

function emptyResult(tag: string): SweepResult {
  return {
    input: { kind: "requestedUnits" },
    from: 4,
    to: 4,
    requestedFrom: 4,
    requestedTo: 4,
    unit: "requested units",
    points: [],
    crossings: [],
    jumps: [],
    usable: 0,
    unknown: 0,
    ineligible: 0,
    limits: [tag],
  };
}

class DeferredExecutor {
  calls: Array<ReturnType<typeof deferred<SweepResult>>> = [];
  cancelled = 0;

  run = (): Promise<SweepResult> => {
    const call = deferred<SweepResult>();
    this.calls.push(call);
    return call.promise;
  };

  cancel = (): void => {
    this.cancelled += 1;
  };
}

async function flush(): Promise<void> {
  await Promise.resolve();
  await Promise.resolve();
}

describe("the sweep job generation guard", () => {
  it("ignores the older generation when a newer request supersedes it", async () => {
    const executor = new DeferredExecutor();
    let digest = "digest-one";
    let revision = 3;
    const job = new SweepJob({
      run: executor.run,
      cancel: executor.cancel,
      currentDigest: () => digest,
      currentRevision: () => revision,
    });

    const first = job.start(request("First"), "digest-one", 3);
    expect(first).toBe(1);
    expect(job.snapshot().status).toBe("running");
    expect(job.snapshot().generation).toBe(1);

    revision = 4;
    const second = job.start(request("Second"), "digest-one", 4);
    expect(second).toBe(2);
    // The newer request cancels the older one; it does not merely wait for it.
    expect(executor.cancelled).toBe(1);

    // The old worker finishes last. Its reply describes cards that are no longer
    // the question, so it must not become the displayed result.
    executor.calls[0].resolve(emptyResult("first"));
    await flush();
    expect(job.snapshot().status).toBe("running");
    expect(job.snapshot().generation).toBe(2);
    expect(job.snapshot().result).toBeNull();

    executor.calls[1].resolve(emptyResult("second"));
    await flush();
    expect(job.snapshot().status).toBe("confirmed");
    expect(job.snapshot().confirmed?.generation).toBe(2);
    expect(job.snapshot().confirmed?.revision).toBe(4);
    expect(job.snapshot().confirmed?.result.limits).toEqual(["second"]);
  });

  it("refuses a late result whose semantic digest no longer matches the graph", async () => {
    const executor = new DeferredExecutor();
    let digest = "digest-before";
    const job = new SweepJob({
      run: executor.run,
      cancel: executor.cancel,
      currentDigest: () => digest,
      currentRevision: () => 2,
    });

    job.start(request(), "digest-before", 2);
    // A card changed while the worker was busy; the digest guard is the second
    // line of defence after the generation check.
    digest = "digest-after";
    executor.calls[0].resolve(emptyResult("stale"));
    await flush();

    const snapshot = job.snapshot();
    expect(snapshot.status).toBe("stale");
    expect(snapshot.result).toBeNull();
    expect(snapshot.confirmed).toBeNull();
    expect(snapshot.digest).toBe("digest-before");

    // Re-running against the current digest confirms normally.
    job.start(request(), "digest-after", 3);
    executor.calls[1].resolve(emptyResult("current"));
    await flush();
    expect(job.snapshot().status).toBe("confirmed");
    expect(job.snapshot().confirmed?.digest).toBe("digest-after");
  });

  it("lets the owner cancel, ignores the late reply and keeps the last confirmed label", async () => {
    const executor = new DeferredExecutor();
    const job = new SweepJob({
      run: executor.run,
      cancel: executor.cancel,
      currentDigest: () => "digest-one",
      currentRevision: () => 2,
    });

    job.start(request(), "digest-one", 2);
    executor.calls[0].resolve(emptyResult("confirmed"));
    await flush();
    expect(job.snapshot().status).toBe("confirmed");
    expect(job.snapshot().confirmed?.revision).toBe(2);

    // A new attempt is running; the owner withdraws it.
    job.start(request("Second"), "digest-one", 3);
    expect(job.snapshot().status).toBe("running");
    job.cancel();
    expect(job.snapshot().status).toBe("cancelled");
    expect(executor.cancelled).toBe(1);
    // The confirmation gate is now closed even though an older result exists.
    expect(job.snapshot().result).toBeNull();
    expect(job.snapshot().confirmed?.revision).toBe(2);

    // The cancelled worker finishing must not reopen it.
    executor.calls[1].resolve(emptyResult("late"));
    await flush();
    expect(job.snapshot().status).toBe("cancelled");
    expect(job.snapshot().result).toBeNull();
    expect(job.snapshot().confirmed?.result.limits).toEqual(["confirmed"]);
  });

  it("starts from an idle snapshot, so Freeze can require a confirmation", () => {
    expect(initialSweepJobSnapshot()).toMatchObject({
      generation: 0,
      status: "idle",
      result: null,
      confirmed: null,
    });
  });

  it("computes the same request synchronously when no worker exists", async () => {
    // The jsdom fallback: same request, same domain function, no network.
    const executor = createSyncSweepExecutor();
    const result = await executor.run(request());
    expect(result.points.map((point) => point.value)).toEqual([4, 5, 6]);
    expect(result.points.every((point) => point.preference === "equal")).toBe(true);
    expect(result.usable).toBe(3);
  });
});
