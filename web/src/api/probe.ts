import { compatibleFaults, type ProbePin, type ProbeRecipe } from "../domain/probe";
import { STRESS_LIBRARY_VERSION } from "../domain/stress";
import { ROUTED_ENGINE_VERSION } from "../engine/routed.mjs";
import { ENGINE_VERSION } from "../engine/simulate.mjs";

export type PinList = { base_rev: number; branch_id: string; pins: ProbePin[]; stale_count: number };
const invalid = () => new Error("This scenario could not be verified. Refresh the branch.");

function clean(recipe: ProbeRecipe, rev: number): ProbeRecipe {
  if (!recipe || recipe.version !== 1 || !Number.isSafeInteger(rev) || rev < 0 || recipe.base_rev !== rev ||
    ![ROUTED_ENGINE_VERSION, ENGINE_VERSION].includes(recipe.engine_version) ||
    recipe.library_version !== STRESS_LIBRARY_VERSION ||
    typeof recipe.result_digest !== "string" || !/^[a-f0-9]{16}$/.test(recipe.result_digest) ||
    !Array.isArray(recipe.faults) || !recipe.faults.every((f) =>
      f && typeof f.kind === "string" && typeof f.node_id === "string" && /^[A-Za-z0-9_-]{1,64}$/.test(f.node_id)) ||
    !compatibleFaults(recipe.faults)) throw invalid();
  // A run contains the entire working graph. Project only the recipe, even
  // if a caller supplies additional runtime fields not present on the type.
  return {
    base_rev: rev, version: 1, engine_version: recipe.engine_version, library_version: STRESS_LIBRARY_VERSION,
    faults: recipe.faults.map(({ kind, node_id }) => ({ kind, node_id })), result_digest: recipe.result_digest,
  };
}

function checkedPin(data: ProbePin, branch: string, rev: number): ProbePin {
  if (!data || data.branch_id !== branch || typeof data.id !== "string" || !data.id) throw invalid();
  return { ...clean(data, rev), id: data.id, branch_id: branch };
}

async function request(branch: string, rev: number, body?: ProbeRecipe, signal?: AbortSignal) {
  if (!branch || !Number.isSafeInteger(rev) || rev < 0 || signal?.aborted) throw invalid();
  const controller = new AbortController();
  const stop = () => controller.abort();
  const timer = setTimeout(stop, 10000);
  signal?.addEventListener("abort", stop, { once: true });
  try {
    const path = "/api/branches/" + encodeURIComponent(branch) + "/probes" + (body ? "" : "?base_rev=" + rev);
    const response = await fetch(path, {
      method: body ? "POST" : "GET", cache: "no-store", credentials: "same-origin", signal: controller.signal,
      headers: body ? { "Content-Type": "application/json" } : undefined,
      body: body ? JSON.stringify(body) : undefined,
    });
    const value = await response.json();
    if (controller.signal.aborted) throw invalid();
    if (!response.ok) {
      if (value?.code === "probe_limit") throw new Error("This revision already has 32 scenarios.");
      throw invalid();
    }
    return value;
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener("abort", stop);
  }
}

export async function readProbePins(branch: string, rev: number, signal?: AbortSignal): Promise<PinList> {
  const data: PinList = await request(branch, rev, undefined, signal);
  if (!data || data.branch_id !== branch || data.base_rev !== rev || !Array.isArray(data.pins) || data.pins.length > 32 ||
    !Number.isSafeInteger(data.stale_count) || data.stale_count < 0) throw invalid();
  return { branch_id: branch, base_rev: rev, pins: data.pins.map((p) => checkedPin(p, branch, rev)),
    stale_count: data.stale_count };
}

export async function saveProbePin(branch: string, recipe: ProbeRecipe, signal?: AbortSignal): Promise<ProbePin> {
  const body = clean(recipe, recipe.base_rev);
  const result = checkedPin(await request(branch, body.base_rev, body, signal), branch, body.base_rev);
  if (JSON.stringify(clean(result, body.base_rev)) !== JSON.stringify(body)) throw invalid();
  return result;
}
