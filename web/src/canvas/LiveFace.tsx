import { useRef, useState } from "react";
import { displayDuration } from "../domain/traceTour";
import type { InlineControl } from "../domain/inlineControl";
import type { LiveNode } from "./liveBoard";
import { useBlueprint } from "../state/blueprint";
import { useWorkspace } from "../state/workspace";

type ControlProps = { nodeId: string; title: string; control: InlineControl; disabled: boolean };

/** A human-scale travel range paired with the exact, full-domain stepper.
 * Freeze the travel range during a gesture; changing it as the value moves
 * makes pointer position feed back into itself. */
function travel(control: InlineControl) {
  if (control.kind === "exceptionCases") return control.max;
  const floor = control.kind === "capacitySeconds" ? 3600 : control.kind === "volume" ? 25 : 120;
  const size = Math.max(floor, (control.value ?? 0) * 2);
  const grid = 10 ** Math.max(0, Math.floor(Math.log10(size)) - 1);
  return Math.min(control.max, Math.ceil(size / grid) * grid);
}

function InlineParameter({ nodeId, title, control, disabled }: ControlProps) {
  const [text, setText] = useState<string | null>(null);
  const [problem, setProblem] = useState("");
  const active = useRef(false);
  const composing = useRef(false);
  const limit = useRef(control.max);
  const locked = disabled || !!control.lockReason;
  const unit = control.unit === "seconds" ? "s" : "cases";
  const seconds = text === null ? control.value : /^\d+$/.test(text) ? Number(text) : null;
  const duration = control.unit === "seconds" && seconds !== null && seconds <= control.max &&
    seconds >= 60 && seconds % 60 === 0 ? displayDuration(seconds) : null;
  const clear = () => { setText(null); setProblem(""); };
  const begin = () => {
    if (active.current || locked) return;
    useBlueprint.getState().beginInlineEdit(nodeId);
    limit.current = travel(control);
    active.current = true;
  };
  const finish = (cancel = false) => {
    if (!active.current) return;
    active.current = false;
    const store = useBlueprint.getState();
    if (cancel) store.cancelInlineEdit(nodeId);
    else store.finishInlineEdit(nodeId);
    useWorkspace.getState().setPendingAnnouncement(cancel ? "Edit cancelled." :
      title + ": " + control.label + " updated.");
  };
  const report = (problem: unknown) => {
    finish(true);
    setProblem(problem instanceof Error ? problem.message : "Check the value.");
  };
  const apply = (value: number, commit: boolean) => {
    if (locked) return;
    try {
      if (!Number.isSafeInteger(value) || value < control.min || value > control.max) {
        throw new Error("Enter " + control.min + "–" + control.max + " " + unit + ".");
      }
      begin();
      useBlueprint.getState().applyInlineEdit(nodeId, value);
      if (commit) finish();
      clear();
    } catch (error) { report(error); }
  };
  const commit = () => {
    if (text === null || composing.current) return;
    if (!/^\d+$/.test(text.trim())) { setProblem("Enter a whole number."); return; }
    apply(Number(text), true);
  };
  const start = () => {
    try { begin(); } catch (error) { report(error); }
  };
  const label = title + ": " + control.label + " (" + control.unit + ")";
  const lockedId = "inline-note-" + nodeId;
  return (
    <div className="live-parameter nodrag nopan nowheel" data-live-input=""
      data-parameter={control.kind} data-duration={duration ? true : undefined} title={control.lockReason}
      onPointerDown={(e) => e.stopPropagation()} onClick={(e) => e.stopPropagation()}
      onKeyDown={(e) => {
        e.stopPropagation();
        if (e.nativeEvent.isComposing || composing.current) return;
        if (e.key === "Escape") { e.preventDefault(); finish(true); clear(); }
      }}>
      <label htmlFor={"inline-value-" + nodeId}>{control.label}
        {duration && <span className="live-duration" aria-hidden="true">{duration}</span>}
      </label>
      <input id={"inline-value-" + nodeId} aria-label={label} type="number" inputMode="numeric"
        min={control.min} max={control.max} step={control.step} readOnly={locked}
        aria-describedby={problem || control.lockReason ? lockedId : undefined}
        aria-invalid={!!problem} placeholder="Unknown" value={text ?? control.value ?? ""}
        data-digits={String(text ?? control.value ?? "Unknown").length}
        onChange={(e) => { setText(e.target.value); setProblem(""); }}
        onCompositionStart={() => { composing.current=true; }}
        onCompositionEnd={() => { composing.current=false; }}
        onBlur={() => { if(composing.current){ composing.current=false; clear(); } else commit(); }}
        onKeyDown={(e) => {
          if (e.key === "Enter" && !e.nativeEvent.isComposing && !composing.current) {
            e.preventDefault(); commit();
          }
        }} />
      <span className="live-unit">{control.value == null && !text ? "" : unit}</span>
      {!control.lockReason && control.value != null && control.max > control.min && (
        <input id={"inline-slider-" + nodeId} type="range" disabled={locked} aria-label={"Adjust " + label}
          min={control.min} max={active.current ? limit.current : travel(control)} step={control.step}
          aria-valuetext={control.value + " " + control.unit} value={control.value}
          onPointerDown={start} onPointerUp={() => finish()} onPointerCancel={() => finish(true)}
          onLostPointerCapture={() => finish()} onBlur={() => finish()}
          onKeyDown={(event) => {
            if (/^(Arrow|Page|Home|End)/.test(event.key)) start();
          }}
          onKeyUp={(e) => { if (/^(Arrow|Page|Home|End)/.test(e.key)) finish(); }}
          onChange={(e) => {
            // Native assistive inputs can fire a change without pointer/keydown.
            apply(e.target.valueAsNumber, !active.current);
          }} />
      )}
      {(problem || control.lockReason) && <span id={lockedId} className="live-note"
        role={problem ? "alert" : undefined}>{problem || control.lockReason}</span>}
    </div>
  );
}

export function LiveFace({ id, title, signal, disabled, masked }: {
  id: string; title: string; signal: LiveNode; disabled: boolean; masked: boolean;
}) {
  const { pool, control, metric } = signal;
  return (
    <div className="live-face">
      {control && <InlineParameter nodeId={id} title={title} control={control} disabled={disabled || masked}/>}
      {metric && <div className="live-output">{metric}</div>}
      {pool && (
        <div className="live-health" id={"health-" + id} title={pool.name + " · " + pool.detail}>
          <span>{control?.kind === "processSeconds" ? (pool.state === "Blocked" ? "Uses constrained pool" :
            pool.state === "Warning" ? "Pool near capacity" : "Pool · " + pool.state) : pool.state}</span>
          <strong>{pool.load}</strong>
          {pool.fillPercent !== null && <span className="live-bar" aria-hidden="true">
            <span style={{ width: pool.fillPercent + "%" }} />
          </span>}
          <span className="sr-only">{pool.name} · {pool.detail}</span>
        </div>
      )}
      {masked && <span className="live-note">Predict to reveal</span>}
    </div>
  );
}
