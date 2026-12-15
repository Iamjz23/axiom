import type { ProbeBoard, ProbePin } from "../domain/probe";
import { toGraphPayload, type GraphPayload } from "../domain/snapshot";
import type { GhostInput } from "../domain/synthesis";

type Task =
  | { type: "solve"; input: GhostInput; target: number }
  | { type: "breakpoints"; input: GhostInput; target: number }
  | { type: "liability"; branch: string; revision: number; pins: ProbePin[]; owner: string };
export type StudioRequest = { graph: GraphPayload; volume: number; digest: string; task: Task };

/** Tiny fixtures finish faster locally. For heavy cohorts, ship the working
 * graph once, never a 10k-case ledger or a UI handler. One job per worker
 * allows an abandoned solve or replay to stop even mid-trial. */
export async function studioJob<T>(board: ProbeBoard, task: Task, signal: AbortSignal, local: () => T): Promise<T> {
  if (signal.aborted) throw new Error("Cancelled");
  const { derived } = board;
  const volume = derived.routed?.spec?.requestedUnits ?? derived.projection.result?.requested.units ?? 0;
  const small = volume <= 200 && board.nodes.length < 60 && (task.type !== "liability" || task.pins.length <= 8);
  // A limits run may replay several bounded searches, even for ten arrivals.
  if (typeof Worker === "undefined") {
    if (!small && task.type === "breakpoints") throw new Error("Worker required");
    return local();
  }
  if (small && task.type !== "breakpoints") return local();
  const worker = new Worker(new URL("./studioJob.worker.ts", import.meta.url), { type: "module" });
  let stop: () => void;
  try {
    return await new Promise<T>((resolve, reject) => {
      stop = () => reject(new Error("Studio calculation interrupted"));
      signal.addEventListener("abort", stop, { once: true });
      worker.onerror = stop;
      worker.onmessageerror = stop;
      worker.onmessage = ({ data }) => data?.result ? resolve(data.result) : stop();
      const request: StudioRequest = { graph: toGraphPayload(board.nodes, board.edges), volume,
        digest: derived.digest, task };
      worker.postMessage(request);
    });
  } finally {
    worker.terminate();
    signal.removeEventListener("abort", stop!);
  }
}
