import { useEffect, useRef, useState } from "react";
import { listPlanPins, postPlanPin, type PlanPin, type PlanPinList, type PlanRecipe } from "../api/planProbe";
import type { PlanProbeAxis, PlanTrial } from "../domain/planLimits";

type Scope = { branch: string; revision: number; version: 3 | 4 };
const engine = (v: 3 | 4) => v === 3 ? "routed-week/2" as const : "routed-week/3" as const;
function same(a: PlanPin["before"], b: PlanTrial) {
  return a.arrived === b.arrived && a.completed === b.completed && a.held === b.held &&
    a.rejected === b.rejected && a.deferred === b.deferred && a.capacityUnknown === b.capacityUnknown &&
    a.retryAttempts === b.retryAttempts;
}

function useRequest() {
  const pending = useRef<AbortController | null>(null);
  const [status, setStatus] = useState<"idle" | "busy" | "done" | "failed">("idle");
  useEffect(() => () => { pending.current?.abort(); }, []);
  async function run(job: (signal: AbortSignal) => Promise<() => void>) {
    if (pending.current) return;
    const controller = new AbortController();
    pending.current = controller;
    setStatus("busy");
    try {
      const publish = await job(controller.signal);
      if (!controller.signal.aborted) {
        publish();
        setStatus("done");
      }
    } catch {
      if (!controller.signal.aborted) setStatus("failed");
    } finally { pending.current = null; }
  }
  return { run, status };
}

export function PinScenario({ branch, version, revision, axis, target, before, after }: Scope & {
  axis: PlanProbeAxis; target: number; before: PlanTrial; after: PlanTrial;
}) {
  const { run, status } = useRequest();
  function pin() {
    if (after.value == null) return;
    const recipe: PlanRecipe = { version: 1, engine_version: engine(version), base_rev: revision,
      axis, target, value_seconds: after.value };
    void run(async signal => {
      const saved = await postPlanPin(branch, recipe, signal);
      if (!same(saved.before, before) || !same(saved.after, after)) throw new Error();
      return () => {};
    });
  }
  return <span role="status">
    <button type="button" id="plan-limit-pin" disabled={status === "busy" || status === "done"} onClick={pin}>
      {status === "done" ? "Pinned" : status === "busy" ? "Checking…" : "Pin scenario"}
    </button>
    {status === "failed" && <> Not confirmed. Check saved scenarios before retrying.</>}
  </span>;
}

/** Listing is deliberately not verification. A selected recipe must pass a
 * fresh, expected-receipt recheck before any stored quantities are displayed. */
export function PlanHistory({ branch, version, revision, label }: Scope & { label: (axis: PlanProbeAxis) => string | null }) {
  const { run, status } = useRequest();
  const [list, setList] = useState<PlanPinList | null>(null);
  const [checked, setChecked] = useState<PlanPin | null>(null);
  const [index, setIndex] = useState(0);
  const busy = status === "busy";
  function load() {
    setList(null);
    setChecked(null);
    setIndex(0);
    void run(async signal => {
      const result = await listPlanPins(branch, revision, signal);
      if (result.pins.some(p => p.engine_version !== engine(version) || !label(p.axis))) throw new Error();
      return () => setList(result);
    });
  }
  const row = list?.pins[index];
  function verify() {
    if (!row) return;
    setChecked(null);
    void run(async signal => {
      const pin = await postPlanPin(branch, row, signal, row.receipt);
      if (JSON.stringify(pin) !== JSON.stringify(row)) throw new Error();
      return () => setChecked(pin);
    });
  }
  return <div className="plan-limit-history">
    <button type="button" id="plan-limit-pins" disabled={busy} onClick={load}>{busy ? "Checking…" : "Saved scenarios"}</button>
    {status !== "failed" && list && (row ? <>
      <select id="plan-limit-select" aria-label="Saved scenario to recheck" value={index} disabled={busy}
        onChange={e => {setChecked(null);setIndex(Number(e.currentTarget.value));}}>
        {list.pins.map((pin,i) => <option key={i} value={i}>
          {i + 1}. {label(pin.axis)}
        </option>)}
      </select>
      <button type="button" id="plan-limit-review" disabled={busy} onClick={verify}>Recheck</button>
    </> : <span>None on this revision.</span>)}
    {status !== "failed" && list && list.stale_count > 0 && <span>{list.stale_count} older scenarios unavailable.</span>}
    <span role="status">
      {status === "failed" && "Could not verify. Reload the saved route."}
      {checked && <>Verified replay · {checked.value_seconds} s · {checked.before.completed} → {checked.after.completed} of {checked.after.arrived} completed.
        {" "}Target {checked.target} {checked.after.completed >= checked.target ? "met" : "missed"} in the model only.</>}
    </span>
  </div>;
}
