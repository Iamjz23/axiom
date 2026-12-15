import {queueStudioFocus} from "./studioActivation";
import { useEffect, useMemo, useRef, useState } from "react";
import { readProbePins, saveProbePin, type PinList } from "../api/probe";
import {
  compatibleFaults, FAULT_LABELS, faultChoices, pinRecipe, runProbe, verifyPin,
  type ProbeBoard, type ProbeFault, type ProbeResult,
} from "../domain/probe";
import type { StudioMeta } from "../domain/studio";
import "../styles/probe.css";

type Options = ProbeBoard & {
  meta: StudioMeta | null; sessionKey: string; branchId: string | null; revision: number;
  saved: boolean; whatIf: boolean; masked: boolean; disabled: boolean;
};
type Session = {
  id: number; key: string; board: ProbeBoard; target: string;
  selected: ProbeFault[]; stack: boolean; injected: boolean; warning?: string;
};
type Library = { session: number; list: PinList | null; state: "ready" | "saving" | "failed" };

const same = (a: ProbeFault, b: ProbeFault) => a.kind === b.kind && a.node_id === b.node_id;
const count = (value: number | null) => value === null ? "Unknown" : value.toLocaleString("en-CA");
const service = (row: NonNullable<ProbeResult["after"]>) => row.bounds
  ? count(row.bounds[0]) + "–" + count(row.bounds[1]) : count(row.served);

function readout({ before, after }: ProbeResult) {
  if (!after) return "Refused · no run";
  const parts = [service(before) + " → " + service(after) + " served"];
  if (after.served !== null && after.deferred !== null) parts.push(count(after.deferred) + " deferred");
  if (after.held || (before.held && after.held === 0)) parts.push(count(after.held) + " held");
  if (after.rejected || (before.rejected && after.rejected === 0)) parts.push(count(after.rejected) + " rejected");
  return parts.join(" · ");
}

function impact({ before, after }: ProbeResult) {
  if (!after) return "Refused";
  if (before.served === null || after.served === null) return service(after) + " served";
  if (before.requested !== after.requested) return count(after.served) + "/" + count(after.requested) + " served";
  const delta = after.served - before.served;
  return delta === 0 ? count(after.served) + " served" : (delta > 0 ? "+" : "") + count(delta) + " served";
}

// No solvers in card renders. Open a single rail, then project only the few
// applicable chips. Injection, pin updates and cosmetic drags reuse the runs.
function projectChoices(board: ProbeBoard, target: string, selected: ProbeFault[], stack: boolean) {
  const current = runProbe(board, selected);
  const choices = faultChoices(board, target).map((fault) => {
    const index = selected.findIndex((f) => same(f, fault));
    const next = stack ? [...selected, fault] : [fault];
    const result = index >= 0 ? current : compatibleFaults(next) ? runProbe(board, next) : null;
    return { fault, index, result };
  });
  return { current, choices };
}

export function useProbe({ nodes, edges, derived, branchId, revision, sessionKey, disabled, masked, saved, whatIf }: Options) {
  const [session, setSession] = useState<Session | null>(null);
  const [library, setLibrary] = useState<Library | null>(null);
  const serial = useRef(0);
  const opener = useRef<HTMLElement | null>(null);
  const rail = useRef<HTMLElement | null>(null);
  const returnFocus=useRef<(()=>void)|null>(null);
  const network = useRef<AbortController | null>(null);
  const operable = useMemo(() => new Set(nodes.filter(({ data }) => data.family !== "action" &&
    data.family !== "evidence").map(({ id }) => id)), [nodes]);
  const canOpen = (id: string) => !masked && !disabled && operable.has(id);
  const key = JSON.stringify([sessionKey, branchId, revision, whatIf, derived.digest,
    derived.projection.result?.requested.units]);
  const ownerKey=useRef({key,masked,disabled});
  ownerKey.current={key,masked,disabled};
  useEffect(()=>()=>returnFocus.current?.(),[key,masked,disabled]);
  // Suppress obsolete overlays synchronously, before effects or the next paint.
  const live = session && session.key === key && canOpen(session.target) ? session : null;
  const { board, selected, stack, target, id } = live ?? {};
  const runs = useMemo(() => board && selected && stack !== undefined && target
    ? projectChoices(board, target, selected, stack) : null, [board, selected, target, stack]);
  const current = runs?.current;
  const allowed = !!live && !!branchId && saved && !whatIf;
  const pins = allowed && library?.session === id ? library : null;
  const pinned = !!current && pins?.list?.pins.some((p) => p.engine_version === current.engine &&
    p.result_digest === current.digest && p.faults.length === current.faults.length &&
    p.faults.every((f, i) => same(f, current.faults[i])));
  const canPin = !!(live?.injected && current && pins?.state === "ready" && pins.list &&
    pins.list.pins.length < 32 && !pinned);

  useEffect(() => {
    if (session && !live) setSession(null);
  }, [session, live]);
  useEffect(() => { if (id) rail.current?.focus({ preventScroll: true }); }, [id, target]);
  useEffect(() => {
    setLibrary(null);
    if (!allowed || !id || !branchId) return;
    const controller = new AbortController();
    network.current = controller;
    readProbePins(branchId, revision, controller.signal).then((list) => {
      if (!controller.signal.aborted) setLibrary({ session: id, state: "ready", list });
    }).catch(() => {
      if (!controller.signal.aborted) setLibrary({ session: id, state: "failed", list: null });
    });
    return () => { controller.abort(); network.current = null; };
  }, [id, allowed, branchId, revision]);

  function close() {
    returnFocus.current?.();
    const owned=rail.current?.closest<HTMLElement>(".app-shell")??null;
    setSession(null);
    if (opener.current?.isConnected) opener.current.focus({ preventScroll: true });
    else if(opener.current?.id==="playback-capacity")
      returnFocus.current=queueStudioFocus(owned,"#studio-cue",()=>{
        const now=ownerKey.current;
        return now.key===key && !now.masked && !now.disabled;
      });
  }

  function openAt(nodeId: string) {
    if (!canOpen(nodeId)) return;
    returnFocus.current?.();
    if (live?.stack) {
      setSession({ ...live, target: nodeId, warning: undefined });
      return;
    }
    if (!live) opener.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const base = live?.board ?? { nodes, edges, derived };
    setSession({ id: live?.id ?? ++serial.current, key, board: base, target: nodeId,
      selected: faultChoices(base, nodeId).slice(0, 1), stack: false, injected: false });
  }

  function choose(fault: ProbeFault, index: number) {
    if (!live) return;
    const next = !live.stack ? [fault] : index < 0 ? [...live.selected, fault]
      : live.selected.filter((_, i) => i !== index);
    if (next.length && !compatibleFaults(next)) return;
    setSession({ ...live, selected: next, injected: live.injected && !!next.length, warning: undefined });
  }

  function replay(index: number) {
    const pin = pins?.list?.pins[index];
    if (!live || !branchId || !pin || pins?.state !== "ready") return;
    const run = verifyPin(live.board, pin, branchId, revision);
    if (!run) {
      setSession({ ...live, injected: false, warning: "Replay mismatch · refresh this branch" });
      return;
    }
    setSession({ ...live, target: run.faults[0].node_id, selected: run.faults,
      stack: run.faults.length > 1, injected: true, warning: undefined });
  }

  async function pin() {
    const signal = network.current?.signal;
    if (!canPin || !branchId || !pins?.list || !current || !signal || signal.aborted) return;
    setLibrary({ ...pins, state: "saving" });
    try {
      const savedPin = await saveProbePin(branchId, pinRecipe(current, revision), signal);
      if (!signal.aborted) setLibrary({ ...pins, list: { ...pins.list,
        pins: [...pins.list.pins.filter((p) => p.id !== savedPin.id), savedPin] } });
    } catch {
      if (!signal.aborted) setLibrary({ ...pins, list: null, state: "failed" });
    }
  }

  const title = live?.board.nodes.find((n) => n.id === target)?.data.title;
  const pinNote = whatIf ? "Save variant first" : !saved || !branchId ? "Save branch first"
    : pins?.state === "failed" ? "Refresh branch to pin" : pins?.list?.pins.length === 32 ? "Pin limit reached"
    : !live?.injected ? "Inject to pin" : "Save a replay recipe for this revision, not a passing test";
  const note = live?.warning || (pins?.state === "failed" ? pinNote
    : pins?.list?.stale_count ? pins.list.stale_count + " stale" : "");
  const controls = live && runs ? (
    <section id="studio-probe" aria-label="Fault probe" tabIndex={-1} ref={rail}
      data-probe-size={live.selected.length} data-injected={live.injected}
      onKeyDown={(e) => { if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); close(); } }}>
      <div className="probe-row">
        <span className="probe-title" title={title}><b>Probe</b>{title}</span>
        <div className="probe-choices" role="group" aria-label="Faults">
          {runs.choices.map(({ fault, index, result }) => (
            <button type="button" key={fault.kind} data-fault-kind={fault.kind} aria-pressed={index >= 0}
              title={result ? result.details.join(" · ") : "Incompatible with current stack"}
              disabled={!result} onClick={() => choose(fault, index)}>
              {FAULT_LABELS[fault.kind]} <span>{result ? impact(result) : "Unavailable"}</span>
            </button>
          ))}
          {!runs.choices.length && <span>No applicable fault · check inputs</span>}
        </div>
        <button type="button" id="probe-stack" aria-pressed={live.stack} onClick={() => {
          const next = live.stack ? live.selected.slice(0, 1) : live.selected;
          setSession({ ...live, stack: !live.stack, selected: next, warning: undefined,
            target: live.stack ? next[0]?.node_id ?? live.target : live.target });
        }}>{live.stack ? "Stack " + live.selected.length + "/3" : "+ Stack faults"}</button>
        <button type="button" id="probe-inject" disabled={!current} aria-pressed={live.injected}
          onClick={() => setSession({ ...live, injected: !live.injected, warning: undefined })}>
          <i aria-hidden="true" />Inject fault</button>
        <button type="button" id="probe-close" onClick={close} aria-label="Close probe" title="Close probe (Esc)">
          <svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M6 18 18 6"/></svg>
        </button>
      </div>
      <div className="probe-row probe-readout">
        <span className="probe-state">{live.injected ? current?.preview ? "Injected" : "Refused" : "Preview"}</span>
        {!live.stack && current && <span className="probe-detail" title={current.details[0]}>{current.details[0]}</span>}
        {live.stack && <details className="probe-stack-list"><summary>Fault order ({live.selected.length})</summary>
          {live.selected.map((fault, index) => <button type="button" key={index}
            title={current?.details[index]} aria-label={"Remove " + FAULT_LABELS[fault.kind]}
            onClick={() => choose(fault, index)}>{index + 1} · {FAULT_LABELS[fault.kind]} ×</button>)}
          {live.selected.length < 2 && <span>Pick another node</span>}
        </details>}
        <output id="probe-result" aria-live="polite">{current ? readout(current) : "Choose a fault"}</output>
        {note && <span role="status">{note}</span>}
        <select id="probe-pins" aria-label="Replay pinned scenario" value="" title="Replay on this saved revision"
          disabled={pins?.state !== "ready" || !pins.list?.pins.length}
          onChange={(e) => replay(Number(e.target.value) - 1)}>
          <option value="" disabled>Pinned ({pins?.list?.pins.length ?? 0})</option>
          {pins?.list?.pins.map((p, i) => <option key={p.id} value={i + 1}>
            {i + 1} · {p.faults.map((f) => FAULT_LABELS[f.kind]).join(" + ")}
          </option>)}
        </select>
        <button type="button" id="probe-pin" title={pinNote} disabled={!canPin} onClick={pin}>
          {pinned ? "Pinned" : pins?.state === "saving" ? "Pinning…" : !allowed ? pinNote : "Pin scenario"}
        </button>
      </div>
    </section>
  ) : null;

  return {
    openAt, canOpen, close, active: !!live, targetId: target ?? null, controls,
    preview: live?.injected ? current?.preview ?? null : null,
    highlight: live?.injected ? current?.highlight ?? null : null,
  };
}
