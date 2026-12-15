import { useEffect, useMemo, useRef } from "react";
import type { BoardEdge, BoardNode } from "../domain/types";
import type { StudioMeta } from "../domain/studio";
import { diagnose, discoveryQuestion, xrayConsequence, type XRayFinding } from "../domain/xray";
import type { useDerived } from "../state/derived";
import "../styles/diagnostics.css";

type Model = {
  derived: ReturnType<typeof useDerived>;
  nodes: BoardNode[];
  edges: BoardEdge[];
  meta: StudioMeta | null;
};

/** Compute on the engine generation, not React Flow's position updates.
 * A finding may touch multiple cards; the toolbar counts checks, not badges. */
export function useDiagnosis(enabled: boolean, input: Model) {
  const current = useRef(input);
  current.current = input;
  const { derived: { digest, routed, routedRun, projection, poolTitles }, edges, meta } = input;
  return useMemo(() => {
    const checks = new Map<string, XRayFinding[]>();
    const flags = new Map<string, XRayFinding[]>();
    const wires = new Map<string, string[]>();
    const kinds = new Set<string>();
    if (enabled) {
      for (const item of diagnose(current.current)) {
        checks.set(item.kind, [...(checks.get(item.kind) ?? []), item]);
        if (item.status !== "flag") continue;
        kinds.add(item.kind);
        for (const id of item.nodeIds) flags.set(id, [...(flags.get(id) ?? []), item]);
        for (const id of item.edgeIds) wires.set(id, [...(wires.get(id) ?? []), item.title]);
      }
    }
    return { checks, flags, wires, count: kinds.size };
  }, [enabled, digest, routed, routedRun, projection, poolTitles, edges, meta]);
}

export type LedgerView = { nodeId: string | null; opener: string; branchId: string | null };
type LedgerProps = {
  report: ReturnType<typeof useDiagnosis>;
  view: LedgerView;
  nodes: BoardNode[];
  meta: StudioMeta | null;
  hypothetical: boolean;
  onClose: () => void;
  onSelect: (id: string | null) => void;
  onProbe: (id: string) => void;
  canProbe: (id: string) => boolean;
  onSynthesize?: (id: string) => void;
};

function checkState(rows: XRayFinding[]) {
  return rows.some((item) => item.status === "flag") ? "flag"
    : rows.some((item) => item.status === "unknown") ? "unknown" : "clear";
}
const labels = { flag: "Flagged", unknown: "Unknown", clear: "Clear" };

export function DiagnosticLedger({
  view, report, nodes, meta, hypothetical, onClose, onSelect, onProbe, canProbe, onSynthesize,
}: LedgerProps) {
  const byId = useMemo(() => new Map(nodes.map((node) => [node.id, node])), [nodes]);
  const selected = view.nodeId ? byId.get(view.nodeId) : undefined;
  const summary = useRef<HTMLElement>(null);
  useEffect(() => {
    const el = summary.current;
    if (!el) return;
    el.scrollTop = 0;
    el.focus({ preventScroll: true });
    if (el.getBoundingClientRect().top >= window.innerHeight) el.scrollIntoView({ block: "nearest" });
  }, [view.nodeId]);
  const affected = selected ? report.flags.get(selected.id) ?? [] : [];
  const entries = Array.from(report.checks);
  entries.sort(([, a], [, b]) => Number(checkState(b) === "flag") - Number(checkState(a) === "flag"));
  const context = selected && meta?.node_context[selected.id];
  const unknowns = entries.filter(([, items]) => checkState(items) === "unknown").length;
  return (
    <aside id="xray-ledger" ref={summary} tabIndex={-1} className="inspector"
      aria-labelledby="xray-heading"
      onKeyDown={(event) => {
        if (event.key === "Escape") { event.preventDefault(); event.stopPropagation(); onClose(); }
      }}>
      <header>
        {selected ? <button type="button" id="xray-all" onClick={() => onSelect(null)}>‹ All checks</button>
          : <span>{hypothetical ? "What-If" : "X-Ray"}</span>}
        <button type="button" id="xray-close" aria-label="Close diagnostics" onClick={onClose}>×</button>
      </header>
      <h2 id="xray-heading">{selected?.data.title || "Diagnostic ledger"}</h2>
      {selected ? <>
        <section className="xray-question">
          <h3>Discovery question</h3>
          <p id="discovery-question">{discoveryQuestion(selected, meta)}</p>
        </section>
        {affected.map((item) => (
          <section key={item.id} className="xray-detail">
            <h3>{item.title}</h3>
            <span className="xray-basis">{item.basis}</span>
            <p>{item.detail}</p>
          </section>
        ))}
        {context && <section className="xray-context">
          <h3>Why insiders keep it</h3>
          <p>{context.why_insiders_keep_it}</p>
          <h3>Hidden tax</h3>
          <p>{context.hidden_tax}</p>
        </section>}
        {canProbe(selected.id) && <button type="button" id="xray-probe"
          onClick={() => onProbe(selected.id)}>Probe this step</button>}
        {onSynthesize && selected.data.family === "process" && (selected.data.activeSeconds ?? 0) > 1 &&
          <button type="button" id="xray-synthesize" onClick={() => onSynthesize(selected.id)}>Synthesize alternatives</button>}
      </> : <>
        <p className="xray-summary">{report.count} of {entries.length} checks flagged
          {unknowns > 0 && " · " + unknowns + " need evidence"}</p>
        {entries.map(([kind, items]) => {
          const state = checkState(items);
          return (
            <details key={kind} data-check={kind} data-state={state}>
              <summary>
                <span>{xrayConsequence(items[0].kind,state)} <small>{items[0].title}</small></span><small>{labels[state]}</small>
              </summary>
              {items.map((item) => <div key={item.id} className="xray-reading">
                <span className="xray-basis">{item.basis}</span>
                <p>{item.detail}</p>
                {item.question && <p>{item.question}</p>}
                {item.nodeIds.map((id) => {
                  const node = byId.get(id);
                  return node ? <button type="button" key={id} onClick={() => onSelect(id)}>
                    {node.data.title} <span aria-hidden="true">›</span>
                  </button> : null;
                })}
              </div>)}
            </details>
          );
        })}
      </>}
    </aside>
  );
}
