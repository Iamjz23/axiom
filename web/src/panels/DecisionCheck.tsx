import { useLayoutEffect, useRef, useState } from "react";
import { INSPECTION_MS, inspectionKey, inspectDecision, type Inspection, type Selection } from "../domain/selfInspection";
import "../styles/decisionCheck.css";

type Props = Selection & { onUnavailable: () => void };

export function DecisionCheck(props: Props) {
  const [run, setRun] = useState<"busy" | Inspection | null>(null);
  const pending = useRef<AbortController | null>(null);
  const key = inspectionKey(props);
  function cancel() {
    pending.current?.abort();
    pending.current = null;
    setRun(null);
  }
  useLayoutEffect(() => {
    setRun(null);
    function hide() { if (document.hidden) cancel(); }
    document.addEventListener("visibilitychange", hide);
    return () => {
      document.removeEventListener("visibilitychange", hide);
      pending.current?.abort();
      pending.current = null;
    };
  }, [key]);

  async function start() {
    if (pending.current || document.hidden) return;
    const controller = new AbortController();
    pending.current = controller;
    setRun("busy");
    function invalidate() {
      if (pending.current !== controller) return;
      cancel();
      props.onUnavailable();
    }
    const timer = window.setTimeout(invalidate, INSPECTION_MS);
    controller.signal.addEventListener("abort", () => window.clearTimeout(timer), { once: true });
    try {
      const check = await inspectDecision(props, controller.signal);
      if (pending.current === controller && !controller.signal.aborted) setRun(check);
    } catch {
      invalidate();
    } finally {
      window.clearTimeout(timer);
      if (pending.current === controller) pending.current = null;
    }
  }

  const result = run === "busy" ? null : run;
  const next = result?.next ?? props.evidence.next_check;
  return <>
    <button type="button" id="decision-inspect" onClick={run ? cancel : start}
      aria-expanded={!!result} aria-controls={result ? "decision-result" : undefined}>
      {run === "busy" ? "Cancel test" : result ? "Close test" : "Test this decision"}
    </button>
    {result && <div id="decision-result" data-status={result.status}>
      <strong>{result.finding}</strong>
      {result.comparison && <p>{result.comparison}</p>}
      {result.witness && <p>{result.witness}</p>}
      <small>Model only. Not payment approval.</small>
    </div>}
    <div id="claim-next">
      <b>Ask next · {next.answerable_by}</b>
      <p>{next.question}</p>
      <p>{next.answer_that_changes}</p>
    </div>
  </>;
}
