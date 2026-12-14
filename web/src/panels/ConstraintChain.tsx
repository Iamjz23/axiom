import { useEffect, useMemo, useRef, useState } from "react";
import type { ProbeBoard } from "../domain/probe";
import { constraintChain, solveTarget, type GhostInput, type SolveResult } from "../domain/synthesis";
import { studioJob } from "../workers/studioJob";
import "../styles/constraintChain.css";

type Props = { before: ProbeBoard; board: ProbeBoard; input: GhostInput };
type Run = { key: string; result: SolveResult | "busy" | "failed" };
const state = { fixed: "Fixed", active: "Active", at_capacity: "At capacity", unknown: "Unknown" };
const note = "Benchmark only. Vary core work time for this step, keeping arrivals, review time and approvals fixed. No changes are applied.";

function describe(result: Run["result"] | null, max: number, valid: boolean) {
  if (!valid) return "Enter a whole number from 1 to " + max;
  if (!result) return "Benchmark only";
  if (result === "busy") return "Testing…";
  if (result === "failed") return "No benchmark · retry";
  const label = result.exhaustive ? "" : " · sampled";
  switch (result.status) {
    case "already": return "Already met · " + result.served + " served";
    case "met": return result.activeSeconds + " s core → " + result.served + " served" + label;
    case "none_tested": return "No match in " + result.trials + " trials" + label;
    case "unknown": return "Unknown · check inputs";
    case "invalid": return "Check target and assumptions";
  }
}

function Benchmark({ before, board, input, max }: Props & { max: number }) {
  const [value, setValue] = useState(String(max));
  const [run, setRun] = useState<Run | null>(null);
  const pending = useRef<AbortController | null>(null);
  const target = Number(value);
  const valid = /^[0-9]+$/.test(value) && Number.isSafeInteger(target) && target > 0 && target <= max;
  const benchmark = { ...input, fallback_owner: null };
  const key = JSON.stringify([before.derived.digest, board.derived.digest, benchmark, value]);
  const result = run?.key === key ? run.result : null;
  const status = !valid ? "invalid" : typeof result === "string" ? result : result?.status ?? "idle";
  useEffect(() => {
    setRun(null);
    return () => { pending.current?.abort(); pending.current = null; };
  }, [key]);

  async function solve() {
    if (!valid || pending.current) return;
    const controller = new AbortController();
    pending.current = controller;
    setRun({ key, result: "busy" });
    const timeout = window.setTimeout(() => {
      if (!controller.signal.aborted) {
        controller.abort();
        setRun({ key, result: "failed" });
      }
    }, 15000);
    try {
      const solution = await studioJob(before, { type: "solve", input: benchmark, target }, controller.signal,
        () => solveTarget(before, benchmark, target));
      if (!controller.signal.aborted) setRun({ key, result: solution });
    } catch {
      if (!controller.signal.aborted) setRun({ key, result: "failed" });
    } finally {
      window.clearTimeout(timeout);
      if (pending.current === controller) pending.current = null;
    }
  }

  return (
    <div className="chain-benchmark">
      <label htmlFor="solve-target">Serve</label>
      <input type="number" id="solve-target" min={1} max={max} step={1} value={value} inputMode="numeric"
        aria-label="Target served cases" aria-invalid={!valid} aria-describedby="solve-result"
        onChange={(e) => setValue(e.currentTarget.value)}
        onKeyDown={(e) => { if (e.key === "Enter") { e.preventDefault(); e.stopPropagation(); void solve(); } }} />
      <span className="chain-total">/ {max}</span>
      <button type="button" id="solve-run" title={note} aria-describedby="solve-note"
        disabled={!valid || status === "busy"} onClick={solve}>Solve to target</button>
      <span className="sr-only" id="solve-note">{note}</span>
      <output id="solve-result" data-solve-state={status} aria-live="polite">
        {describe(result, max, valid)}
      </output>
    </div>
  );
}

/** One uncommitted transition, not a fabricated history of previous branches.
 * The radar and benchmark share the exact selected inputs, but neither edits them. */
export function ConstraintChain({ before, board, input }: Props) {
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
      <Benchmark key={input.node_id + ":" + max} board={board} before={before} input={input} max={max} />
    </section>
  );
}
