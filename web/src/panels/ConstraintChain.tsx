import { useEffect, useMemo, useRef, useState } from "react";
import { issuerForbidsMachineRelease } from "../domain/mechanisms";
import { stressBreakpoints, type Breakpoint, type BreakReport, type Trial } from "../domain/breakpoints";
import type { ProbeBoard } from "../domain/probe";
import { constraintChain, solveTarget, type GhostInput, type SolveResult } from "../domain/synthesis";
import { studioJob } from "../workers/studioJob";
import "../styles/constraintChain.css";

type Props = {
  before: ProbeBoard; board: ProbeBoard; input: GhostInput;
  branchId?: string; revision?: number; disabled?: boolean;
  onTryCore?: (value: number) => void;
};
type Check = { key: string; result: BreakReport | "busy" | "failed" };
type Run = { key: string; result: SolveResult | "busy" | "failed" };
const state = { fixed: "Fixed", active: "Active", at_capacity: "At capacity", unknown: "Unknown" };
const note = "Benchmark only. Vary core work time for this step, keeping arrivals, review time and approvals fixed. No changes are applied.";

function describe(result: Run["result"] | null, max: number, valid: boolean) {
  if (!valid) return "Enter a whole number from 1 to " + max;
  if (!result) return "Benchmark only";
  if (result === "busy") return "Testing…";
  if (result === "failed") return "No benchmark · retry";
  const label = result.boundary?.proof === "certified" ? " · certified" : result.exhaustive ? "" : " · sampled";
  switch (result.status) {
    case "already": return "Already met · " + result.served + " served";
    case "met": return result.activeSeconds + " s core → " + result.served + " served" + label;
    case "none_tested": return "No match in " + result.trials + " trials" + label;
    case "unknown": return "Unknown · check inputs";
    case "invalid": return "Check target and assumptions";
  }
}

const names = { current: "Current", standardize: "Standardize", prefill: "Prefill", assist: "Assist", full_review: "Check all drafts" };

function served(t?: Trial | null) {
  return !t ? "Not tested" : t.served == null ? "Unknown" : t.served + "/" + t.requested;
}

function Pair({ edge }: { edge: Breakpoint }) {
  const fmt = (n: number) => edge.axis === "active_seconds" ? n + " s" : (n / 100).toFixed(2) + "%";
  return <span className="limits-pair" data-proof={edge.proof}>
    {edge.met && <span>{fmt(edge.met.value)} → {served(edge.met)}</span>}
    {edge.miss && <span>{fmt(edge.miss.value)} → {served(edge.miss)}</span>}
    <span title={edge.reason}>{edge.proof === "tested"
      ? "Tested " + edge.tested.length + " · " + edge.omitted + " untested"
      : edge.proof === "certified" ? "Certified" : edge.proof === "blocked" ? "Blocked" : "Unknown"}</span>
  </span>;
}

function Comparison({ report }: { report: BreakReport }) {
  const { controls, priority: order } = report;
  const extra = controls.some(c => c.extra);
  return <div className="limits-compare">
    <div className="limits-table" tabIndex={0} role="region" aria-label="Alternative scenarios">
      <table aria-label="Cases served out of requested">
        <thead><tr><th scope="col">Served</th>{controls.map(c => <th scope="col" key={c.kind}>{names[c.kind]}</th>)}</tr></thead>
        <tbody>
          <tr><th scope="row">Same mix</th>{controls.map(c => <td key={c.kind}>{served(c.trial)}</td>)}</tr>
          {extra && <tr><th scope="row">+1 exception</th>{controls.map(c => <td key={c.kind}>{served(c.extra)}</td>)}</tr>}
        </tbody>
      </table>
    </div>
    <div className="limits-foot">
      {extra && <span>Changed mix · same total, different cases.</span>}
      {order && order.status !== "unknown" && order.before && order.after ? <span>
        Reverse priority on current flow: {order.before.completed} → {order.after.completed} served.
        {order.gained.length > 0 && <> Gained {order.gained.length} (e.g. {order.gained[0].classification} #{order.gained[0].previousOrdinal}).</>}
        {order.lost.length > 0 && <> Lost {order.lost.length} (e.g. {order.lost[0].classification} #{order.lost[0].previousOrdinal}).</>}
      </span> : <span>No comparable priority test.</span>}
    </div>
  </div>;
}

function Limits({ report, target, onTryCore }: { report: BreakReport; target: number; onTryCore?: Props["onTryCore"] }) {
  const [compare, setCompare] = useState(false);
  const { core, reduced, passShare, passShareMix } = report;
  const { met, miss } = core;
  const witness = miss?.witness;
  const candidate = core.axis === "active_seconds" && core.proof === "certified" &&
    met && met.served === target && met.requested === target && miss && miss.requested === target &&
    miss.served != null && miss.served < target && miss.value === met.value + 1 ? met.value : null;
  return <>
    <div className="limits-switch" role="group" aria-label="Test results">
      <button type="button" aria-pressed={!compare} onClick={() => setCompare(false)}>Limits</button>
      <button type="button" aria-pressed={compare} onClick={() => setCompare(true)}>Compare</button>
    </div>
    {compare ? <Comparison report={report} /> : <div className="limits-readout">
      <div><strong>Core · same mix</strong><Pair edge={core} />
        {reduced && met && <span data-recipe="remove_floor_v1"
          title="remove_floor_v1 · subtract floor(5% of capacity)">
          At {met.value} s · 95% target, round the 5% cut down ({met.poolAvailableSeconds ?? "?"} s → {reduced.poolAvailableSeconds ?? "?"} s) · {served(reduced)}{" "}
          <small>remove_floor_v1</small>
        </span>}
        {candidate != null && onTryCore && <button type="button" id="try-certified-core"
          title="Change preview only. No branch saved." onClick={() => onTryCore(candidate)}>Try {candidate} s</button>}
      </div>
      <div>
        {core.proof !== "certified" && <span>{core.reason}</span>}
        {witness?.disposition === "deferred" && witness.requiredSeconds != null && witness.remainingSeconds != null &&
          <span>At {miss!.value} s, #{witness.ordinal} needs {witness.requiredSeconds} s · {witness.remainingSeconds} s left.</span>}
        {core.proof === "certified" && <span>Same arrivals, gates and capacity.</span>}
      </div>
      {passShare && <div><strong>Draft checks skipped · {passShareMix === "extra" ? "+1 exception" : "same mix"}</strong>
        <Pair edge={passShare} /><span>Not payment approval.</span>
        {passShare.proof !== "certified" && <span>{passShare.reason}</span>}
      </div>}
    </div>}
  </>;
}

function Benchmark({ before, board, input, max, branchId, revision, disabled = false, onTryCore }: Props & { max: number }) {
  const [value, setValue] = useState(String(max));
  const [run, setRun] = useState<Run | null>(null);
  const [check, setCheck] = useState<Check | null>(null);
  const pending = useRef<AbortController | null>(null);
  const target = Number(value);
  const valid = /^[0-9]+$/.test(value) && Number.isSafeInteger(target) && target > 0 && target <= max;
  const benchmark = { ...input, fallback_owner: null };
  // Cosmetic drags do not affect the digest. A changed issuer rule in evidence
  // detail does affect eligibility, even though it isn't a solver parameter.
  const restricted = issuerForbidsMachineRelease(before.nodes).length > 0;
  const key = JSON.stringify([branchId, revision, before.derived.digest, board.derived.digest, restricted, input, value, disabled]);
  const result = run?.key === key ? run.result : null;
  const report = check?.key === key ? check.result : null;
  const status = !valid ? "invalid" : typeof result === "string" ? result : result?.status ?? "idle";
  const busy = status === "busy" || report === "busy";
  useEffect(() => {
    setRun(null);
    setCheck(null);
    return () => { pending.current?.abort(); pending.current = null; };
  }, [key]);

  function close() {
    if (report === "busy") { pending.current?.abort(); pending.current = null; }
    setCheck(null);
  }

  async function execute(kind: "solve" | "breakpoints") {
    if (!valid || disabled || pending.current) return;
    const controller = new AbortController();
    pending.current = controller;
    const active = () => pending.current === controller && !controller.signal.aborted;
    const progress = (state: "busy" | "failed") => {
      if (kind === "solve") setRun({ key, result: state });
      else setCheck({ key, result: state });
    };
    progress("busy");
    const timeout = window.setTimeout(() => {
      if (active()) {
        controller.abort();
        progress("failed");
      }
    }, 15000);
    try {
      if (kind === "solve") {
        const solution = await studioJob(before, { type: kind, input: benchmark, target }, controller.signal,
          () => solveTarget(before, benchmark, target));
        if (active()) setRun({ key, result: solution });
      } else {
        const limits = await studioJob(before, { type: kind, input: benchmark, target }, controller.signal,
          () => stressBreakpoints(before, benchmark, target));
        if (active()) setCheck({ key, result: limits ?? "failed" });
      }
    } catch {
      if (active()) progress("failed");
    } finally {
      window.clearTimeout(timeout);
      if (pending.current === controller) pending.current = null;
    }
  }

  return <>
    <div className="chain-benchmark">
      <label htmlFor="solve-target">Serve</label>
      <input type="number" id="solve-target" min={1} max={max} step={1} value={value} inputMode="numeric" disabled={disabled}
        aria-label="Target served cases" aria-invalid={!valid} aria-describedby="solve-result"
        onChange={(e) => setValue(e.currentTarget.value)}
        onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); e.stopPropagation(); void execute("solve"); } }} />
      <span className="chain-total">/ {max}</span>
      <button type="button" id="solve-run" title={note} aria-describedby="solve-note"
        disabled={!valid || disabled || busy} onClick={() => execute("solve")}>Solve to target</button>
      <span className="sr-only" id="solve-note">{note}</span>
      <output id="solve-result" data-solve-state={status} aria-live="polite">
        {describe(result, max, valid)}
      </output>
      {before.derived.routed?.spec && <button type="button" id="test-breakpoints" aria-expanded={!!report}
        aria-controls={report ? "breakpoint-report" : undefined} disabled={!valid || disabled || status === "busy"}
        onClick={report ? close : () => execute("breakpoints")}>
        {report === "busy" ? "Cancel test" : report ? "Close limits" : "What would reverse this?"}
      </button>}
    </div>
    {report && <section id="breakpoint-report" aria-label="Model limits" aria-live="polite">
      {report === "busy" ? "Replaying changes…" : report === "failed" ? "Limits unavailable · check assumptions or retry."
        : <Limits report={report} target={target} onTryCore={onTryCore} />}
    </section>}
  </>;
}

/** One uncommitted transition, not a fabricated history of previous branches.
 * Only a deliberate Try can return a certified time to the unsaved preview. */
export function ConstraintChain({ before, board, input, ...scope }: Props) {
  const steps = useMemo(() => constraintChain(before, board), [before.derived.digest, board.derived.digest]);
  const max = before.derived.routed?.spec?.requestedUnits ?? before.derived.projection.result?.requested.units ?? 0;
  return (
    <section id="constraint-chain" aria-label="Constraint chain and target benchmark">
      <span className="chain-title">Constraint chain</span>
      {steps.length ? (
        <ol aria-label="Pool changes" tabIndex={steps.length > 1 ? 0 : undefined}>
          {steps.map((step, index) => (
            <li key={step.poolId + ":" + step.status} data-chain-state={step.status}>
              {index > 0 && <span aria-hidden="true">→</span>}
              <span title={step.title}>{step.title}</span>
              <b>{state[step.status]}</b>
              {step.status !== "unknown" && <span>{step.load}</span>}
            </li>
          ))}
        </ol>
      ) : <span className="chain-clear">No capacity jam</span>}
      <Benchmark key={input.node_id + ":" + max} board={board} before={before} input={input} max={max} {...scope} />
    </section>
  );
}
