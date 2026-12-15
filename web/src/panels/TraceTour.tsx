import {queueStudioFocus} from "./studioActivation";
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { tourStops, traceOrder, type Playback, type PlaybackInput, type TraceHighlight } from "../domain/traceTour";
import type { useDerived } from "../state/derived";
import "../styles/traceTour.css";

type Options = PlaybackInput & {
  derived: ReturnType<typeof useDerived>;
  sessionKey: string;
  masked: boolean;
  whatIf?: boolean;
  autoTour?: boolean;
  onAutoTourConsumed?: () => void;
  followUp?: (nodeId: string, poolNodeId: string) => ReactNode;
};

type Run = {
  data: Playback;
  sessionKey: string;
  digest: string;
  units?: number;
  preview: boolean;
  started: number;
  manualStart: boolean;
  step: number;
  playing: boolean;
  motionMs: number;
};

const TRAVEL = 720;
const DWELL = 2400;
const media = "(prefers-reduced-motion: reduce)";

const paths = {
  back: "M14.5 5.5 8 12l6.5 6.5",
  next: "M9.5 5.5 16 12l-6.5 6.5",
  play: "M6 4v16l13-8z",
  pause: "M8 5v14M16 5v14",
  replay: "M4 11a8 8 0 1 1 2 6M4 4v7h7",
  close: "M6 6l12 12M18 6 6 18",
};

function Icon({ name }: { name: keyof typeof paths }) {
  return <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor"
    strokeLinecap="round" strokeLinejoin="round" strokeWidth="1.6" aria-hidden="true"><path d={paths[name]} /></svg>;
}

function highlightFor(run: Run): TraceHighlight {
  const { data, step } = run;
  const current = data.frames[step];
  const previous = data.mode === "trace" ? data.frames.slice(0, step) : [];
  return {
    nodeId: current.nodeId, edgeId: current.edgeId, poolNodeId: current.poolNodeId,
    ...(current.poolNodeIds ? { poolNodeIds: current.poolNodeIds, attempt: current.attempt } : {}),
    ...(data.mode==="tour" && current.dependentNodeIds ? {dependentNodeIds:current.dependentNodeIds} : {}),
    visitedNodeIds: previous.map((f) => f.nodeId),
    visitedEdgeIds: previous.flatMap((f) => f.edgeId ? [f.edgeId] : []),
    motionMs: run.motionMs, stepKey: [run.started, data.ordinal, step].join(":"),
  };
}

/** Playback is transient and never writes a selection, prediction, receipt or
 * model edit. Build only the chosen order, not thousands of stories on each drag. */
export function useTraceTour(options: Options) {
  const { derived, masked, sessionKey, whatIf = false, autoTour, onAutoTourConsumed } = options;
  const { digest, routedRun, routed, projection } = derived;
  const sequential = derived.atomic ?? derived.sequential;
  const units = sequential ? sequential.result?.ledger.arrived : routed ? routedRun?.result.requested.units : projection.result?.requested.units;
  const traceReady = !masked && !!units && (sequential ? !!sequential.result?.trace.length : !routed || !!routedRun?.result.trace.length);
  // The HUD names the case that will actually play. Do not echo a source ID
  // or free text from private rows. Cosmetic movement does not rebuild a trace.
  const latest = useRef(options);
  latest.current = options;
  const featured = useMemo(() => {
    if(!traceReady || !sequential && !routed) return null;
    const result=sequential?.result ?? routedRun?.result;
    // Authoritative holds/refusals take priority over an earlier shortage.
    // Preserve queue order within one priority; manual ordinals still bypass this choice.
    const authority=result && (result.ledger.held || result.ledger.rejected) ?
      result.trace.findIndex(row=>row.disposition==="held" || row.disposition==="rejected") : -1;
    return traceOrder(latest.current,authority<0?undefined:authority+1);
  },[traceReady, routed, routedRun, sequential, digest, options.edges]);
  const unit = options.nodes.find(n => n.data.family === "demand")?.data.unitLabel;
  const noun = unit === "invoices" || unit === "invoice" ? "Invoice" : "Case";
  const traceLabel = featured ? "Trace " + noun.toLowerCase() + " " + featured.ordinal : undefined;
  const featuredEnd = featured?.frames.at(-1);
  const shortfall = featuredEnd?.capacity && featuredEnd.poolNodeId && featured ? {
    nodeId: featuredEnd.nodeId, poolNodeId: featuredEnd.poolNodeId, capacity: featuredEnd.capacity,
    title: noun + " " + featured.ordinal + " deferred",
  } : null;
  const tourReady = !masked && !sequential && !!(routed ? routedRun?.result : projection.result);
  const [run, setRun] = useState<Run | null>(null);
  const [reduced, setReduced] = useState(() => typeof window === "undefined" || (window.matchMedia?.(media).matches ?? true));
  const section = useRef<HTMLElement>(null);
  const invoker = useRef<HTMLElement | null>(null);
  const returnFocus=useRef<(()=>void)|null>(null);
  const sequence = useRef(0);
  const autoConsumed = useRef<string | null>(null);

  // Hide a stale frame in this render, not after an effect. Position-only edits
  // retain the semantic digest so a drag does not restart or pause playback.
  const current = !masked && run?.sessionKey === sessionKey && run.digest === digest &&
    run.preview === whatIf && run.units === units ? run : null;
  const highlight = useMemo(() => current ? highlightFor(current) : null, [current]);
  useEffect(() => { if (run && !current) setRun(null); }, [current, run]);

  useEffect(() => {
    const query = window.matchMedia?.(media);
    const pause = () => setRun((s) => s && { ...s, playing: false, motionMs: 0 });
    const change = () => {
      setReduced(query?.matches ?? true);
      if (query?.matches) pause();
    };
    const visibility = () => { if (document.hidden) pause(); };
    query?.addEventListener?.("change", change);
    document.addEventListener("visibilitychange", visibility);
    return () => {
      query?.removeEventListener?.("change", change);
      document.removeEventListener("visibilitychange", visibility);
    };
  }, []);

  useEffect(()=>()=>returnFocus.current?.(),[sessionKey,digest,masked,whatIf]);
  function begin(data: Playback | null, manualStart = true) {
    returnFocus.current?.();
    if (!data || masked) return;
    invoker.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    setRun({
      data, sessionKey, digest, units, preview: whatIf, started: ++sequence.current, manualStart,
      step: 0, playing: data.mode === "trace" && !reduced, motionMs: 0,
    });
  }
  function startTrace() { if (traceReady) begin(featured ?? traceOrder(options)); }
  function startTraceAt(ordinal: number) {
    if (traceReady && Number.isInteger(ordinal) && ordinal >= 1) begin(traceOrder(options, ordinal));
  }
  function startTour() { if (tourReady) begin(tourStops(options)); }
  function close() {
    returnFocus.current?.();
    const owner=section.current?.closest<HTMLElement>(".app-shell") ?? null;
    setRun(null);
    const opener=invoker.current;
    if (opener?.isConnected) opener.focus({ preventScroll: true });
    else if(opener?.id==="studio-cue" || opener?.id==="plan-cue" || opener?.id==="studio-manual-trace")
      returnFocus.current=queueStudioFocus(owner,"#"+opener.id,()=>{
        const now=latest.current;
        return !now.masked && now.sessionKey===sessionKey && now.derived.digest===digest &&
          !!now.whatIf===whatIf;
      });
  }

  useEffect(() => {
    if (!autoTour) { autoConsumed.current = null; return; }
    if (!tourReady || whatIf || autoConsumed.current === sessionKey) return;
    autoConsumed.current = sessionKey;
    begin(tourStops(options), false);
    onAutoTourConsumed?.();
  }, [autoTour, tourReady, whatIf, sessionKey, onAutoTourConsumed]);

  useEffect(() => {
    if (current?.manualStart) section.current?.focus({ preventScroll: true });
  }, [current?.started]);

  useEffect(() => {
    if (!current?.playing) return;
    const timer = window.setTimeout(() => {
      const step = current.step + 1;
      const playing = step < current.data.frames.length - 1;
      setRun((s) => s !== current ? s : { ...s, step, playing, motionMs: reduced ? 0 : TRAVEL });
    }, DWELL + current.motionMs);
    return () => window.clearTimeout(timer);
  }, [current, reduced]);

  function controlsFor(s: Run) {
    const { data, step, playing } = s;
    const frame = data.frames[step];
    const last = data.frames.length - 1;
    const tour = data.mode === "tour";
    const serial = data.basis === "First-unit estimate";
    function jump(index: number) {
      setRun({ ...s, step: Math.min(last, Math.max(index, 0)), playing: false, motionMs: 0 });
    }
    function toggle() {
      setRun({ ...s, step: step === last ? 0 : step, playing: step === last ? !reduced : !playing, motionMs: 0 });
    }
    return (
      <section id="studio-playback" ref={section} tabIndex={-1} aria-label={tour ? "Bottleneck tour" : "Order trace"}
        data-mode={data.mode} data-step={step + 1} data-disposition={frame.disposition} data-attempt={frame.attempt}
        onKeyDown={(event) => {
          if (event.key === "Escape") { event.stopPropagation(); close(); return; }
          if (event.target instanceof HTMLInputElement) return;
          if (event.key === "ArrowLeft" || event.key === "ArrowRight") {
            event.preventDefault();
            event.stopPropagation();
            jump(step + (event.key === "ArrowRight" ? 1 : -1));
          }
        }}>
        <div className="playback-position">
          <span>{whatIf && "What-If · "}{data.basis}</span>
          {data.caseCount > 1 ? (
            <label>{noun} <input key={s.started} id="playback-order" type="number" min={1} max={data.caseCount}
              defaultValue={data.ordinal} onFocus={() => jump(step)}
              onChange={(event) => {
                const n = event.currentTarget.valueAsNumber;
                if (!Number.isInteger(n) || n < 1 || n > data.caseCount) return;
                const next = traceOrder(options, n);
                if (next) setRun({ ...s, data: next, step: 0, playing: false, motionMs: 0 });
              }}
              onBlur={(event) => { event.currentTarget.value = String(data.ordinal); }} /> of {data.caseCount}</label>
          ) : <span>{tour ? "Stop" : "Step"} {step + 1} of {data.frames.length}</span>}
        </div>
        <div id="playback-story" aria-live="polite" aria-atomic="true">
          <strong>{data.caseCount > 1 && (step + 1) + "/" + data.frames.length + " · "}{frame.title}{frame.attempt && " · Attempt " + frame.attempt}</strong>
          <span>{frame.story}{!tour && frame.capacity && frame.disposition==="deferred" && " · 0 s charged here"}</span>
          <span className="playback-progress" aria-hidden="true"><span style={{ width: ((step + 1) / data.frames.length * 100) + "%" }} /></span>
        </div>
        {!tour && <div id="playback-toll">
          <strong>{frame.time ?? "—"}{!sequential && (" · " + (frame.cost ?? "—"))}</strong>
          <span>{frame.capacity && frame.disposition==="deferred" ? "Earlier modeled work and cost · excl. wait" : derived.atomic ? "Resource-seconds · not elapsed" : sequential ? "Confirmed work · excl. wait" : (serial ? "Required" : "Charged") + " · excl. wait & overhead"}</span>
        </div>}
        <div className="playback-actions">
          <button type="button" id="playback-prev" disabled={step === 0} onClick={() => jump(step - 1)}><Icon name="back" />Back</button>
          {!tour && <button type="button" id="playback-toggle" onClick={toggle}>
            <Icon name={step === last ? "replay" : playing ? "pause" : "play"} />
            {step === last ? "Replay" : playing ? "Pause" : "Play"}
          </button>}
          <button type="button" id="playback-next" disabled={step === last} onClick={() => jump(step + 1)}>Next<Icon name="next" /></button>
          {!sequential && frame.capacity && frame.poolNodeId && options.followUp?.(frame.nodeId, frame.poolNodeId)}
          <button type="button" id="playback-close" onClick={close}>
            <Icon name="close" />{tour ? step === last ? "Done" : "Skip tour" : "Close trace"}
          </button>
        </div>
      </section>
    );
  }
  const ordinal = current?.data.mode === "trace" ? current.data.ordinal : null;
  return { traceReady, traceLabel, shortfall, featured:featured && {ordinal:featured.ordinal,target:featuredEnd?.nodeId,stop:featuredEnd?.disposition}, tourReady, ordinal, startTrace, startTraceAt, startTour, close, highlight, controls: current && controlsFor(current) };
}
