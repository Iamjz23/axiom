import {OptionStudy} from "./OptionStudy";
import { useEffect, useRef, useState } from "react";
import { formatCentsExact } from "../domain/format";
import type { ProbeBoard } from "../domain/probe";
import { ghostOptions, previewGhost, type GhostInput, type GhostPreview } from "../domain/synthesis";
import { useBlueprint } from "../state/blueprint";
import { ConstraintChain } from "./ConstraintChain";
import "../styles/synthesis.css";

type Field = Exclude<keyof GhostInput, "version" | "engine_version" | "kind" | "node_id">;
type Draft = Partial<Record<Field, string>>;
export type Choice = { input: GhostInput; draft: Draft; model: GhostPreview | null; issue?: string };
export type ProposalLane = {
  targetId: string; seconds: number; choices: Choice[]; index: number;
  choose: (index: number) => void; locked: boolean;
};

type Session = {
  board: ProbeBoard; branchId: string; baseRev: number; targetId: string;
  title: string; seconds: number; choices: Choice[]; index: number;
  editing: boolean; error?: string; childId?: string; busy?: boolean;
};
type Options = {
  board: ProbeBoard; branchId: string | null; revision: number;
  saved: boolean; disabled: boolean; onOpen: () => void;
};

const fieldNames: Record<Field, string> = {
  active_seconds: "Core work · s",
  review_seconds: "Human review · s",
  auto_pass_bps: "Drafts auto-passed · %",
  escape_bps: "Errors on passes · %",
  escaped_error_cents: "Cost per escaped error",
  gross_savings_cents: "Gross savings per case",
  review_rate_cents_per_hour: "Added review cost / hour",
  automation_fee_cents: "Automation fee per case",
  fallback_owner: "Fallback owner",
};
const scaled = (field: Field) => field.includes("cents") || field.endsWith("_bps");
const nullable = (field: Field) => field.includes("cents") || field === "escape_bps";
function shown(input: GhostInput, key: Field) {
  const value = input[key];
  if (value == null) return "";
  if (typeof value === "string" || !scaled(key)) return String(value);
  return String(Math.floor(value / 100)) + (value % 100 ? "." + String(value % 100).padStart(2, "0") : "");
}

// Parse percentages as hundredths, and money as integer minor units. Do not
// turn blank anchors into free reviews or zero escaped errors.
function revise(board: ProbeBoard, existing: Choice, key: Field, text: string): Choice {
  const draft = { ...existing.draft, [key]: text };
  const input = { ...existing.input };
  const fail = (issue: string): Choice => ({ input, draft, model: null, issue });
  for (const [field, raw] of Object.entries(draft) as [Field, string][]) {
    const value = raw.trim();
    if (field === "fallback_owner") {
      if (/[\p{C}\p{Zl}\p{Zp}]/u.test(value)) return fail("Give a printable role or name.");
      input.fallback_owner = value || null;
      continue;
    }
    if (!value && nullable(field)) { Object.assign(input, { [field]: null }); continue; }
    if (scaled(field) ? !/^\d{1,11}(?:\.\d{0,2})?$/.test(value) : !/^\d{1,8}$/.test(value)) {
      return fail(fieldNames[field] + ": " + (scaled(field) ? "use at most two decimal places." : "use whole seconds."));
    }
    const [whole, fraction = ""] = value.split(".");
    const amount = scaled(field) ? Number(whole) * 100 + Number(fraction.padEnd(2, "0")) : Number(whole);
    if (field.endsWith("_bps") && amount > 10000) return fail("Percentages must be 0–100.");
    if (field.includes("cents") && amount > 1e12) return fail("Cost exceeds the model limit.");
    input[field] = amount;
  }
  const model = previewGhost(board, input);
  if (!model) return fail("Reduce core work without bypassing review. Check seconds and percentages.");
  return { input, draft, model };
}

function guard(model: GhostPreview) {
  if (model.guard === "regression") return "FEWER CASES SERVED";
  if (model.guard === "no_lift") return "NO LOCAL OR SYSTEM LIFT";
  if (model.guard === "local_only") return "LOCAL SPEEDUP · 0 SYSTEM LIFT";
  if (model.guard === "unknown" || model.lift == null) return "SYSTEM LIFT UNKNOWN";
  return "+" + model.lift + " served";
}

export function useSynthesis({ board, branchId, revision, saved, disabled, onOpen }: Options) {
  const [state, setState] = useState<Session | null>(null);
  const applying = useRef(false);
  const active = state && state.branchId === branchId && state.baseRev === revision &&
    state.board.derived.digest === board.derived.digest
    ? state : null;
  useEffect(() => { if (state && !active) setState(null); }, [state, active]);

  function openAt(nodeId: string) {
    if (!branchId || disabled || applying.current || !saved) return;
    const node = board.nodes.find((candidate) => candidate.id === nodeId);
    if (!node || !node.data.activeSeconds) return;
    const choices: Choice[] = [];
    for (const input of ghostOptions(board, nodeId)) {
      const model = previewGhost(board, input);
      if (model) choices.push({ input, draft: {}, model });
    }
    onOpen();
    setState({
      board, branchId, baseRev: revision, targetId: nodeId, title: node.data.title,
      seconds: node.data.activeSeconds, choices, index: 0, editing: false,
      error: choices.length < 2 ? "This step needs a valid route, time and resource before alternatives can be compared." : undefined,
    });
  }
  function close() {
    if (!active || applying.current) return;
    const opener = active.targetId;
    setState(null);
    requestAnimationFrame(() => document.getElementById("synthesize-" + opener)?.focus({ preventScroll: true }));
  }
  useEffect(() => {
    if (!active) return;
    const key = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || e.defaultPrevented) return;
      e.preventDefault();
      close();
    };
    window.addEventListener("keydown", key);
    return () => window.removeEventListener("keydown", key);
  }, [active]);
  useEffect(() => {
    if (!active) return;
    requestAnimationFrame(() => document.getElementById("studio-synthesis")?.focus({ preventScroll: true }));
  }, [active?.targetId]);
  useEffect(() => {
    if (active?.editing) requestAnimationFrame(() => document.getElementById("ghost-active_seconds")?.focus());
  }, [active?.editing]);

  const option = active?.choices[active.index];
  const selected = option?.model ?? null;
  const locked = !!(active?.busy || active?.childId);
  const stopped = !selected || selected.guard === "regression" || selected.tax?.status === "negative";
  const canApply = !stopped && !!active && !active.busy && active.choices.length >= 2 && saved && !disabled;
  function choose(index: number) {
    if (active && !locked && active.choices[index]) setState({ ...active, index, error: undefined });
  }
  function update(field: Field, value: string) {
    if (!active || locked || !option) return;
    const choices = [...active.choices];
    choices[active.index] = revise(active.board, option, field, value);
    setState({ ...active, error: undefined, choices });
  }
  async function apply() {
    if (!active || !selected || applying.current || !canApply) return;
    const current = useBlueprint.getState();
    if (current.branchId !== active.branchId || current.rev !== active.baseRev || current.saveState !== "saved" || current.whatIf) return;
    const childId = active.childId ?? "br_" + crypto.randomUUID().replace(/-/g, "").slice(0, 12);
    applying.current = true;
    setState({ ...active, childId, busy: true, error: undefined });
    try {
      const accepted = await current.acceptGhost({
        branchId: active.branchId, baseRev: active.baseRev, childId,
        name: selected.title.slice(0, 96), input: selected.input,
      });
      if (accepted) {
        setState(null);
        requestAnimationFrame(() => document.getElementById("branch-select")?.focus());
      } else {
        setState({ ...active, childId, error: "The saved revision could not be confirmed. Close and reload before comparing again." });
      }
    } catch (error) {
      setState({ ...active, childId, error: error instanceof Error ? error.message : "Unable to confirm the variant. Retry the same request." });
    } finally { applying.current = false; }
  }

  function field(name: Field) {
    if (!option) return null;
    const owner = name === "fallback_owner";
    return <label key={name} htmlFor={"ghost-" + name}>
      <span>{fieldNames[name]}</span>
      <input type="text" id={"ghost-" + name} disabled={locked} autoComplete="off"
        inputMode={owner ? "text" : scaled(name) ? "decimal" : "numeric"}
        maxLength={owner ? 120 : 16} placeholder={owner ? "Unassigned" : nullable(name) ? "Unknown" : "Required"}
        value={option.draft[name] ?? shown(option.input, name)}
        onChange={(event) => update(name, event.target.value)} />
    </label>;
  }
  const tax = selected?.tax;
  const money = (amount: string | null) => amount == null ? "Unknown" : formatCentsExact(BigInt(amount), selected?.currency);
  const net = tax?.netCents === "0" && (tax.status === "positive" || tax.status === "negative")
    ? (tax.status === "positive" ? "Gain" : "Loss") + " < 1 cent"
    : money(tax?.netCents ?? null);
  const inspector = active?.editing && option ? (
    <aside className="inspector" id="synthesis-settings" aria-label="Modeled assumptions">
      <header><h2>Adjust assumptions</h2>
        <button type="button" aria-label="Close assumptions" onClick={() => {
          setState({ ...active, editing: false });
          requestAnimationFrame(() => document.getElementById("synthesis-adjust")?.focus());
        }}>×</button>
      </header>
      <p>{active.title} · {active.seconds} s now</p>
      {field("active_seconds")}
      {option.input.kind !== "standardize" && field("review_seconds")}
      {option.input.kind === "assist" && <>
        {field("auto_pass_bps")}
        {field("escape_bps")}
        <h3>Verification tax · {selected?.currency ?? "per case"}</h3>
        {field("escaped_error_cents")}
        {field("review_rate_cents_per_hour")}
        {field("automation_fee_cents")}
        {field("gross_savings_cents")}
        <p>Count direct savings, not freed hours. Auto-pass skips a draft check, never an approval.</p>
        {tax && <dl>
          <div><dt>Human review</dt><dd>{money(tax.reviewCents)}</dd></div>
          <div><dt>Expected errors</dt><dd>{money(tax.errorCents)}</dd></div>
          <div><dt>Net per case</dt><dd>{net}</dd></div>
        </dl>}
      </>}
      {field("fallback_owner")}
      {!disabled && !locked && saved && <OptionStudy nodes={active.board.nodes} edges={active.board.edges}
        branchId={active.branchId} revision={active.baseRev} digest={active.board.derived.digest}
        choices={active.choices} chosen={active.index}/>}
      <p>To earn trust: name a fallback owner and pass two independent faults on the saved variant.</p>
    </aside>
  ) : null;

  const controls = active ? (
    <section id="studio-synthesis" tabIndex={-1} aria-label="Synthesize" aria-busy={!!active.busy}
      onKeyDown={(e) => {
        if (e.target !== e.currentTarget) return;
        if (e.key === "ArrowDown" || e.key === "ArrowUp") {
          e.preventDefault();
          choose((active.index + (e.key === "ArrowDown" ? 1 : -1) + active.choices.length) % active.choices.length);
        }
      }}>
      <div className="synthesis-row">
        <b>Synthesize</b>
        <span className="synthesis-label">Modeled alternatives</span>
        <span aria-live="polite" className="synthesis-stamps">
          {selected && <strong data-guard={selected.guard}>{guard(selected)}</strong>}
          {tax && <strong data-tax={tax.status}>{tax.status === "negative" ? "NET NEGATIVE AUTOMATION" :
            tax.status === "unknown" ? "Verification tax unknown" : net + " net / case"}</strong>}
          <span>UNPROVEN</span>
        </span>
        <button type="button" id="synthesis-adjust" aria-expanded={active.editing}
          disabled={!option} onClick={() => setState({ ...active, editing: !active.editing })}>Adjust</button>
        <button type="button" id="synthesis-apply" disabled={!canApply}
          onClick={() => void apply()}>{active.busy ? "Applying…" : active.childId ? "Retry same variant" : "Apply to branch"}</button>
        <button type="button" id="synthesis-close" disabled={!!active.busy} onClick={close}>Cancel</button>
      </div>
      {(active.error || option?.issue) && <div role="alert">{active.error || option?.issue}</div>}
      {selected && <ConstraintChain before={active.board} board={selected.preview} input={selected.input}
        branchId={active.branchId} revision={active.baseRev} disabled={locked || disabled || !saved}
        onTryCore={(value) => {
          if (!locked && !disabled && saved) update("active_seconds", String(value));
        }} />}
    </section>
  ) : null;
  const lane: ProposalLane | null = active && active.choices.length >= 2 ? {
    targetId: active.targetId, seconds: active.seconds, choices: active.choices, index: active.index, choose, locked,
  } : null;
  return { openAt, close, active: !!active, lane, inspector, controls, preview: selected?.preview ?? null };
}
