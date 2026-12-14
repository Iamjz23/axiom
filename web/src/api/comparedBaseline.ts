import { api, type Branch } from "./client";
import { fromGraphPayload } from "../domain/snapshot";
import type { SweepSide } from "../domain/sweep";

export type ComparedBaseline = { side: SweepSide | null; unavailable: string | null };
export const NO_BASELINE: ComparedBaseline = { side: null, unavailable: null };

/** R4-6: longest the print/download path waits for the compared baseline. */
export const COMPARED_BASELINE_TIMEOUT_MS = 10_000;

/** Reject when `work` has not settled within `timeoutMs`. The timer never outlives it. */
export function withTimeout<T>(work: Promise<T>, timeoutMs: number): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("timed out")), timeoutMs);
    work.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (error) => {
        clearTimeout(timer);
        reject(error);
      },
    );
  });
}

/**
 * Read the baseline branch the export's sensitivity section is compared against.
 * R4-6: bounded, so a baseline read that never answers cannot hold print or download
 * (which await it beside the envelope) for ever; it becomes "unavailable", exactly as
 * a failed read does, and the sensitivity section says so.
 */
export async function readComparedBaseline(
  branchId: string,
  options: {
    timeoutMs?: number;
    read?: (branchId: string) => Promise<Branch>;
  } = {},
): Promise<ComparedBaseline> {
  const read = options.read ?? api.readBranch;
  try {
    const branch = await withTimeout(read(branchId), options.timeoutMs ?? COMPARED_BASELINE_TIMEOUT_MS);
    if (branch.graph.schema_version === 3)
      return { side: null, unavailable: "the comparison requires a single-decision baseline." };
    const graph = fromGraphPayload(branch.graph);
    return {
      side: {
        name: branch.name,
        nodes: graph.nodes,
        edges: graph.edges,
        requestedUnits: graph.requestedUnits,
      },
      unavailable: null,
    };
  } catch {
    return { side: null, unavailable: "the baseline branch could not be read." };
  }
}
