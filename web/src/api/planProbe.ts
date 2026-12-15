import type { PlanProbeAxis } from "../domain/planLimits";

export type PlanRecipe = {
  version: 1; base_rev: number; engine_version: "routed-week/2" | "routed-week/3";
  target: number; axis: PlanProbeAxis; value_seconds: number;
};
type Summary = {
  arrived: number; completed: number; held: number; rejected: number; deferred: number;
  capacityUnknown: number; retryAttempts: number;
};
export type PlanPin = PlanRecipe & { branch_id: string; receipt: string; before: Summary; after: Summary };
export type PlanPinList = { branch_id: string; base_rev: number; stale_count: number; pins: PlanPin[] };
const invalid = () => new Error("Replay could not be verified for this saved revision.");
const whole = (n: number, min = 0, max = Number.MAX_SAFE_INTEGER) => Number.isSafeInteger(n) && n >= min && n <= max;
const token = (s: string) => typeof s === "string" && /^[0-9a-f]{64}$/.test(s);
const key = (s: string) => typeof s === "string" && /^[A-Za-z0-9_-]{1,128}$/.test(s);

function clean(r: PlanRecipe): PlanRecipe {
  if (r?.version !== 1 || !whole(r.base_rev) || !whole(r.target, 1, 10000) ||
      !["routed-week/2", "routed-week/3"].includes(r.engine_version) || !key(r.axis?.node_id) || r.axis.node_id.length > 64) throw invalid();
  const { kind, node_id, secondary_index } = r.axis;
  if (!["capacity", "primary", "secondary"].includes(kind) ||
      (kind === "secondary" ? r.engine_version !== "routed-week/3" ||
        secondary_index === null || !whole(secondary_index, 0, 2) : secondary_index !== null) ||
      !(kind === "capacity" ? whole(r.value_seconds, 0, 1e9) : whole(r.value_seconds, 1, 86400))) throw invalid();
  // Never serialize a trace, case, source, graph or an unused object field.
  return { version:1, base_rev:r.base_rev, engine_version:r.engine_version, target:r.target,
    axis:{kind,node_id,secondary_index}, value_seconds:r.value_seconds };
}

function summary(s: Summary, recipe: PlanRecipe): Summary {
  const { arrived, completed, held, rejected, deferred, capacityUnknown, retryAttempts } = s;
  if (!whole(arrived, recipe.target, 10000) || held !== 0 || rejected !== 0 || capacityUnknown !== 0 ||
      !whole(completed, 0, arrived) || !whole(deferred, 0, arrived) || completed + deferred !== arrived ||
      !whole(retryAttempts, 0, recipe.engine_version === "routed-week/2" ? 0 : arrived)) throw invalid();
  return { arrived, completed, held, rejected, deferred, capacityUnknown, retryAttempts };
}

function checked(data: PlanPin, branch: string, revision: number) {
  const recipe = clean(data);
  if (data.branch_id !== branch || recipe.base_rev !== revision || !token(data.receipt)) throw invalid();
  const before = summary(data.before, recipe), after = summary(data.after, recipe);
  if (before.arrived !== after.arrived) throw invalid();
  return { ...recipe, branch_id: branch, receipt: data.receipt, before, after };
}

async function request(branch: string, revision: number, signal: AbortSignal, body?: object) {
  if (!key(branch) || !whole(revision) || signal.aborted) throw invalid();
  const current = new AbortController();
  const stop = () => current.abort();
  const timer = setTimeout(stop, 15000);
  signal.addEventListener("abort", stop, { once: true });
  try {
    const path = "/api/branches/" + branch + "/plan-probes" + (body ? "" : "?base_rev=" + revision);
    const response = await fetch(path, {
      method: body ? "POST" : "GET", cache: "no-store", redirect: "error", credentials: "same-origin",
      signal: current.signal, headers: body ? { "Content-Type": "application/json" } : undefined,
      body: body ? JSON.stringify(body) : undefined,
    });
    if (!response.ok) throw invalid();
    const data = await response.json();
    if (current.signal.aborted) throw invalid();
    return data;
  } finally {
    clearTimeout(timer);
    signal.removeEventListener("abort", stop);
  }
}

export async function postPlanPin(branch: string, input: PlanRecipe, signal: AbortSignal,
  expected?: string): Promise<PlanPin> {
  const recipe = clean(input);
  if (expected !== undefined && !token(expected)) throw invalid();
  const out = await request(branch, recipe.base_rev, signal, expected ? { ...recipe, expected_receipt: expected } : recipe);
  const pin = checked(out, branch, recipe.base_rev);
  if ((expected && pin.receipt !== expected) || JSON.stringify(clean(pin)) !== JSON.stringify(recipe)) throw invalid();
  return pin;
}

export async function listPlanPins(branch: string, revision: number, signal: AbortSignal): Promise<PlanPinList> {
  const data: PlanPinList = await request(branch, revision, signal);
  if (data?.branch_id !== branch || data.base_rev !== revision || !whole(data.stale_count) ||
      !Array.isArray(data.pins) || data.pins.length > 32) throw invalid();
  return { branch_id:branch, base_rev:revision, stale_count:data.stale_count,
    pins:data.pins.map(pin => checked(pin, branch, revision)) };
}
