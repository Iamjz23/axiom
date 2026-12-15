import { useLayoutEffect, useRef, useState } from "react";
import { isAmbiguousCaseSave, readCaseReceipt, saveCaseReceipt, type CasePacket } from "../api/caseIntake";
import type { SourceSummary } from "../api/client";
import type { ReceiptChoices } from "../domain/caseReceipt";
import { isHandoff } from "../domain/statusHandoff";
import { useBlueprint } from "./blueprint";

type Scope = { blueprintId: string | null; branchId: string | null; revision: number;
  source: SourceSummary | null; active: boolean; inspecting: boolean; saved: boolean };
export type CaseAction = (confirmedReceipt?: string) => void;
export type CaseGuard = (job: CaseAction, graphChange?: boolean) => void;
type Intent = { type: "clear" } | { type: "leave"; job: CaseAction; graphChange: boolean };
type Pending = { packet: CasePacket; choices: ReceiptChoices | null; job?: CaseAction; retryReceipt?:string };
type Phase = "checking" | "ready" | "saving" | "unavailable" | "retry" | "hidden";
const fromMoney = (value: ReceiptChoices["terms"]) => ({
  price: value?.price.toString() ?? "", net: value?.net.toString() ?? "",
  freight: value?.freight.toString() ?? "", floor_bps: value?.floor_bps.toString() ?? "",
  currency: value?.currency ?? "",
});
export type CaseMoney = ReturnType<typeof fromMoney>;
export function parseMoney(raw: CaseMoney): ReceiptChoices["terms"] {
  const {price, net, freight, floor_bps, currency} = raw;
  if (![price, net, freight, floor_bps].every(v => /^\d{1,13}$/.test(v) && Number(v) <= 1e12) ||
      Number(price) <= 0 || Number(floor_bps) > 10000 || (currency !== "CAD" && currency !== "USD")) return null;
  return { currency, price:Number(price), net:Number(net), freight:Number(freight), floor_bps:Number(floor_bps) };
}
function initial(packet:CasePacket) {
  const form: ReceiptChoices = packet.choices ?? {
    record:"", revision:"", clock:"unknown", picks:{}, cutoff:null, inclusive:null, terms:null,
  };
  return {packet, form, money:fromMoney(form.terms), dirty:false, hadLinks:!!packet.choices, lookingForContents:false, missingContents:false, page:0, expanded:null as number | null,
    notice:"", amountsOpen:false, issuesOpen:false, shift:"", event:"approval" as "approval" | "entry"};
}
const named = (v:string) => !!v && v.trim() === v && Array.from(v).length <= 64 && !v.includes("\0");
const blocked = (edit: ReturnType<typeof initial>) => {
  const { form, money, packet } = edit;
  if (!Object.keys(form.picks).length) return packet.choices
    ? "To remove the last link, clear saved links explicitly." : "Choose at least one line to link.";
  if (!named(form.record) || !named(form.revision)) return "Check the record and revision.";
  if ((Object.values(money).some(Boolean) || packet.choices?.terms) && !form.terms)
    return "Complete the amounts and currency. Use whole cents and basis points, or discard the edit.";
  return "";
};
type Edit = ReturnType<typeof initial>;
type View = { lines:number; decision:number; root:number; focus:string|null };
function sameFields(a:unknown,b:unknown):boolean {
  if (a === b) return true;
  if (!a || !b || typeof a !== "object" || typeof b !== "object") return false;
  return Object.keys(a).length === Object.keys(b).length && Object.entries(a).every(([k,v]) =>
    Object.hasOwn(b,k) && sameFields(v,(b as Record<string,unknown>)[k]));
}

// A single in-memory owner above both the timeline and the source drawer.
// Verification may suspend an edit, but never remaps it to another receipt.
export function useCaseDraft({ blueprintId, branchId, revision, source, active, inspecting, saved }:Scope) {
  const [edit, renderEdit] = useState<Edit|null>(null);
  const [phase, renderPhase] = useState<Phase>("checking");
  const [intent, setIntent] = useState<Intent|null>(null);
  const [restoredOnly, setRestoredOnly] = useState(false);
  const state = useRef<Edit|null>(null);
  const phaseRef = useRef<Phase>("checking");
  const ticket = useRef(0);
  const hidden = useRef(document.hidden);
  const pending = useRef<Pending|null>(null);
  const view = useRef<View|null>(null);
  const wasInspecting = useRef(false);
  const enabled = !!(active && saved && branchId && blueprintId && source);
  function show(next:Edit|null, mode:Phase) {
    state.current = next; phaseRef.current = mode;
    renderEdit(next); renderPhase(mode);
  }
  function purge(mode:Phase = "unavailable") {
    ++ticket.current;
    pending.current = null; view.current = null;
    setIntent(null); show(null, mode);
  }
  function matches(id:number, packet:CasePacket) {
    const s = useBlueprint.getState();
    return id === ticket.current && enabled && source && !hidden.current && !document.hidden &&
      s.saveState === "saved" && !s.whatIf && !s.deletingBranchId && s.blueprintId === blueprintId &&
      s.branchId === branchId && s.rev === revision && packet.branch_id === branchId &&
      packet.base_rev === revision && packet.source_id === source.id && packet.source_sha256 === source.sha256 &&
      packet.target_id === "case-handoff" && (!isHandoff(packet.source.text) || packet.choices === null) &&
      s.nodes.some(n => n.id === packet.target_id && n.data.family === "process") &&
      s.sources.some(x => x.id === source.id && x.sha256 === source.sha256 && x.source_key === source.source_key &&
        x.share_scope === "private" && x.source_type === "case_record" && x.version === source.version);
  }
  function remember() {
    const root = document.getElementById("case-receipt");
    if (!root) return;
    const current = document.activeElement;
    const focus = current?.closest(".case-line-actions button") ? ".case-line-actions button"
      : current && root.contains(current) && current.id ? "#" + CSS.escape(current.id) : null;
    view.current = { lines:root.querySelector(".case-lines")?.scrollTop ?? 0,
      decision:root.querySelector(".case-readout")?.scrollTop ?? 0, root:root.scrollTop, focus };
  }
  function restore() {
    const pos = view.current, root = document.getElementById("case-receipt");
    view.current = null;
    if (!pos || !root) return;
    if (pos.focus) root.querySelector<HTMLElement>(pos.focus)?.focus({preventScroll:true});
    const lines = root.querySelector(".case-lines"), decision = root.querySelector(".case-readout");
    if (lines) lines.scrollTop = pos.lines;
    if (decision) decision.scrollTop = pos.decision;
    root.scrollTop = pos.root;
  }
  async function verify() {
    if (!branchId || !enabled || document.hidden || hidden.current || pending.current) return;
    const id = ++ticket.current;
    const old = state.current;
    if (!view.current) remember();
    show(old, "checking");
    try {
      const next = await readCaseReceipt(branchId, revision, old?.packet.receipt);
      if (id !== ticket.current) return;
      if (!matches(id, next) || (old && old.packet.receipt !== next.receipt)) return purge();
      show(old ? {...old, packet:next} : initial(next), "ready");
    } catch { if (id === ticket.current) purge(); }
  }
  const key = JSON.stringify([enabled,blueprintId,branchId,revision,source?.id,source?.sha256,source?.source_key,source?.version]);
  useLayoutEffect(() => {
    purge("checking"); setRestoredOnly(false); wasInspecting.current = inspecting;
    if (!enabled) return;
    hidden.current = document.hidden;
    void verify();
    const hide = () => { hidden.current = true; setRestoredOnly(true); purge("hidden"); };
    const resume = () => {
      if (!hidden.current || document.hidden) return;
      hidden.current = false; void verify();
    };
    const visibility = () => document.hidden ? hide() : resume();
    const check = () => { if (state.current && phaseRef.current === "ready") void verify(); };
    const warn = (event:BeforeUnloadEvent) => {
      if (state.current?.dirty || pending.current) { event.preventDefault(); event.returnValue = ""; }
    };
    const timer = window.setInterval(check, 60_000);
    window.addEventListener("focus",check);
    window.addEventListener("pagehide",hide);
    window.addEventListener("pageshow",resume);
    window.addEventListener("beforeunload",warn);
    document.addEventListener("visibilitychange",visibility);
    return () => {
      ++ticket.current; state.current = null; pending.current = null; view.current = null;
      window.clearInterval(timer);
      window.removeEventListener("focus",check);
      window.removeEventListener("pagehide",hide);
      window.removeEventListener("pageshow",resume);
      window.removeEventListener("beforeunload",warn);
      document.removeEventListener("visibilitychange",visibility);
    };
  }, [key]);
  useLayoutEffect(() => {
    if (wasInspecting.current && !inspecting && enabled) {
      if (pending.current) purge();
      else if (state.current) void verify();
    }
    wasInspecting.current = inspecting;
  }, [inspecting, enabled]);
  function patch(update:Partial<Edit>) {
    const current = state.current;
    if (!current || phaseRef.current !== "ready") return;
    show({...current,...update},"ready");
  }
  async function send(command:Pending) {
    if (!branchId || !enabled || hidden.current || document.hidden || phaseRef.current === "saving") return;
    const {packet, choices, job} = command;
    const id = ++ticket.current;
    if (!matches(id, packet)) return purge();
    pending.current = command;
    show(state.current, "saving"); setIntent(null);
    if (command.retryReceipt) {
      // Revalidate the exact post-failure generation, including a same-value ABA.
      try {
        const live = await readCaseReceipt(branchId,revision,command.retryReceipt);
        if (id !== ticket.current) return;
        if (!matches(id,live) || live.receipt !== command.retryReceipt) return purge();
      } catch { if (id === ticket.current) purge(); return; }
    }
    let next:CasePacket;
    try {
      next = await saveCaseReceipt(packet,choices);
    } catch (error) {
      if (id !== ticket.current) return;
      if (!isAmbiguousCaseSave(error)) return purge();
      // A read can veto retry, but can't acknowledge the preceding write.
      // Only the original CAS command may be retried, never a rebased one.
      show(null,"checking");
      try {
        const current = await readCaseReceipt(branchId,revision);
        if (id !== ticket.current) return;
        if (!matches(id,current) || (current.receipt !== packet.receipt && !sameFields(current.choices,choices))) return purge();
        pending.current = {...command,retryReceipt:current.receipt};
        show(null,"retry");
      } catch { if (id === ticket.current) purge(); }
      return;
    }
    if (id !== ticket.current) return;
    if (!matches(id,next) || !sameFields(next.choices,choices)) return purge();
    // A second writer or a withdrawal can win while a successful ACK
    // is in flight. Never restore the body or navigate on that ACK alone.
    try {
      const verified = await readCaseReceipt(branchId, revision, next.receipt);
      if (id !== ticket.current) return;
      if (!matches(id,verified) || verified.receipt !== next.receipt ||
          !sameFields(verified.choices,choices)) return purge();
    } catch { if (id === ticket.current) purge(); return; }
    const prior = state.current;
    pending.current = null;
    show({...initial(next), page: prior?.page ?? 0}, "ready");
    job?.(next.receipt);
  }
  function save() {
    const current = state.current;
    if (!current || phaseRef.current !== "ready" || !current.dirty || blocked(current)) return;
    void send({packet:current.packet,choices:current.form,job:intent?.type==="leave" ? intent.job : undefined});
  }
  const guard: CaseGuard = (job,graphChange=false) => {
    if (!enabled) { job(); return; }
    const current = state.current;
    if (pending.current || hidden.current || document.hidden) return;
    if (current && !matches(ticket.current, current.packet)) return purge();
    const linked = current && (current.hadLinks || Object.values(current.money).some(Boolean) ||
      current.form.clock !== "unknown" || !!current.form.cutoff || current.form.inclusive !== null);
    if (graphChange ? linked : current?.dirty) {
      setIntent({type:"leave",job,graphChange}); return;
    }
    job();
  };
  function discard() {
    const current = state.current;
    if (!current || !intent || intent.type !== "leave" || phaseRef.current !== "ready") return;
    if (!matches(ticket.current,current.packet)) return purge();
    setIntent(null); show(initial(current.packet),"ready");
    intent.job();
  }
  const reason = edit ? blocked(edit) : "";
  return {edit, phase, intent, patch, remember, restore, reason, guard, discard, save, saved, restoredOnly,
    canSave: !!edit?.dirty && !reason && phase === "ready",
    dismiss: () => setIntent(null),
    clear: () => { if (edit?.packet.choices && phase === "ready") setIntent({type:"clear"}); },
    confirmClear: () => { if (intent?.type === "clear" && edit?.packet.choices && phase === "ready")
      void send({packet:edit.packet,choices:null}); },
    refresh: () => { purge("checking"); void verify(); },
    retry: () => { if (phaseRef.current === "retry" && pending.current) void send(pending.current); },
  };
}
export type CaseDraft = ReturnType<typeof useCaseDraft>;
