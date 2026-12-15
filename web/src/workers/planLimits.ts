import type { PlanRequest, Output } from "./planTask";

let sequence = 0;
export function runPlanTask(source: Omit<PlanRequest, "id">, signal: AbortSignal): Promise<Output> {
  return new Promise((resolve, reject) => {
    if (signal.aborted || typeof Worker === "undefined") return reject(new Error("No active worker."));
    const worker = new Worker(new URL("./planLimits.worker.ts", import.meta.url), {
      type: "module", name: "axiom-plan-limits",
    });
    const id = ++sequence;
    let finished = false;
    const cancel = () => done(null);
    function done(value: Output | null) {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      worker.terminate();
      signal.removeEventListener("abort", cancel);
      if (value && !signal.aborted) resolve(value);
      else reject(new Error("No current replay."));
    }
    const timer = setTimeout(cancel, 15000);
    signal.addEventListener("abort", cancel, { once: true });
    worker.onerror = cancel;
    worker.onmessageerror = cancel;
    worker.onmessage = ({ data }) => {
      const task = source.task;
      const r = data?.result;
      if (data?.id !== id || !r || (task.type === "limits"
        ? r.target !== task.input.target || r.axis?.kind !== task.input.axis.kind ||
          r.axis.poolId !== task.input.axis.poolId ||
          (task.input.axis.kind === "seconds" && r.axis.nodeId !== task.input.axis.nodeId)
        : JSON.stringify(r.fault) !== JSON.stringify(task.fault))) return cancel();
      done(r);
    };
    try { worker.postMessage({ ...source, id }); } catch { cancel(); }
  });
}
