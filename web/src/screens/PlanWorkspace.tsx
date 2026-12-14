import { useEffect, useMemo, useRef, useState } from "react";
import { Board } from "../canvas/Board";
import { LiveContext, useLiveBoard, type CanvasTools } from "../canvas/liveBoard";
import { planSettings, previewPlan } from "../domain/planUpgrade";
import { sequentialView } from "../domain/sequentialView";
import { fromBoardPayload } from "../domain/snapshot";
import type { BoardNode, BoardEdge } from "../domain/types";
import type { PlanResult, PlanTrace } from "../engine/routedPlan.mjs";
import { AdaptiveHud } from "../panels/AdaptiveHud";
import { useDiagnosis } from "../panels/DiagnosticLedger";
import { useTraceTour } from "../panels/TraceTour";
import { PlanControls } from "../shell/PlanControls";
import { formForPlan, readPlanForm, type PlanForm } from "../shell/planInputs";
import { SaveRecovery } from "../shell/SaveRecovery";
import { Icon, StudioMark } from "../shell/StudioChrome";
import { useBlueprint } from "../state/blueprint";
import { useDerived } from "../state/derived";
import { useWorkspace } from "../state/workspace";
import "../styles/plan.css";

const empty = { nodes: [] as BoardNode[], edges: [] as BoardEdge[], requestedUnits: 0 };
const saveLabel = { idle: "Not saved", unsaved: "Saving…", saving: "Saving…", saved: "Saved",
  conflict: "Conflict", error: "Save failed" };
const outcome = (t: PlanTrace) => t.disposition.replace("_", " ");

function explanation(row: PlanTrace, nodes: BoardNode[]) {
  const stop = row.attempts.find(a => a.nodeId === row.stopNodeId && a.status !== "charged");
  const label = nodes.find(n => n.id === row.stopNodeId)?.data.title;
  if (stop && stop.status === "deferred") return (label ?? "Work") + " needs " + stop.requiredSeconds +
    " s · " + (stop.remainingSeconds == null ? "remaining capacity uncertain" : stop.remainingSeconds + " s left") + ".";
  if (row.disposition === "completed") return "Completed in this model. Real approval is separate.";
  return [row.reviewer, row.reason].filter(Boolean).join(" · ");
}

/** These are positions in the ordered queue, not a claim about customer identity. */
function movedStop(before: PlanResult | null, after: PlanResult | null) {
  if (!before || !after || !before.ledger.completedKnown || !after.ledger.completedKnown ||
      before.ledger.arrived !== after.ledger.arrived || before.ledger.completed !== after.ledger.completed ||
      before.ledger.deferred !== 1 || after.ledger.deferred !== 1) return null;
  const from = before.trace.find(t => t.disposition === "deferred")?.ordinal;
  const to = after.trace.find(t => t.disposition === "deferred")?.ordinal;
  return from && to && from !== to ? { from, to } : null;
}

type LocalEdit = { form: PlanForm; rev: number; nodes: BoardNode[]; edges: BoardEdge[] };
export function PlanWorkspace({ training, onCancel }: {training: boolean; onCancel: () => void}) {
  const nodes = useBlueprint(s => s.nodes);
  const edges = useBlueprint(s => s.edges);
  const units = useBlueprint(s => s.requestedUnits);
  const branch = useBlueprint(s => s.branchId);
  const parent = useBlueprint(s => s.parentId);
  const branches = useBlueprint(s => s.branches);
  const revision = useBlueprint(s => s.rev);
  const version = useBlueprint(s => s.graphVersion);
  const meta = useBlueprint(s => s.studioMeta);
  const save = useBlueprint(s => s.saveState);
  const uncertain = useBlueprint(s => s.saveUnconfirmed);
  const hasUndo = useBlueprint(s => s.history.length > 0);
  const hasRedo = useBlueprint(s => s.future.length > 0);
  const upgrade = version === 2;
  const [edit, setEdit] = useState<LocalEdit | null>(null);
  const [confirmed, setConfirmed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [order, setOrder] = useState<string | null>(null);
  const working = useRef(false);
  const parked = save === "conflict" || save === "error" || uncertain;
  const stale = !!edit && (edit.nodes !== nodes || edit.edges !== edges || edit.rev !== revision);
  const locked = busy || save !== "saved" || parked;
  const base = useMemo(() => planSettings(nodes, edges, units, version), [nodes, edges, units, version]);
  const first = nodes.find(n => n.data.family === "decision" && (upgrade || n.id !== "ap-approval"))?.data;
  const group = useMemo(() => ({standard: first?.standardCases ?? 0, exception: first?.exceptionCases ?? 0,
    rows: first?.observedCases ?? []}), [first]);
  const seed = useMemo(() => base ? formForPlan(base, training) : null, [base, training]);
  const form = edit?.form ?? seed;
  const fields = useMemo(() => form && base ? readPlanForm(form, group, base) : null, [form, group, base]);

  // No simulation of an invalid replacement; the previous valid topology and
  // trace unmount as soon as an incomplete field or stale generation appears.
  const preview = useMemo(() => {
    if (parked || stale || error) return null;
    if (!upgrade && !edit) return { nodes, edges, requestedUnits: units };
    if (!fields?.value) return null;
    const proposed = previewPlan(nodes, edges, units, version, fields.value);
    return proposed.graph && proposed.spec ? fromBoardPayload(proposed.graph) : null;
  }, [nodes, edges, units, version, fields, upgrade, edit, parked, stale, error]);
  const graph = preview ?? empty;
  const derived = useDerived(graph.nodes, graph.edges, graph.requestedUnits, 3);
  const { spec, result, arrivals, uncertainArrivals } = derived.sequential!;
  const ledger = result?.ledger;
  const original = useMemo(() => !upgrade && !!edit && !parked && !stale
    ? sequentialView(nodes, edges, units).result : null, [nodes, edges, units, upgrade, !!edit, parked, stale]);
  const moved = useMemo(() => movedStop(original, result), [original, result]);
  const player = useTraceTour({ ...graph, meta, derived, masked: !result,
    sessionKey: [branch, revision, version, !!edit].join(":") });
  const diagnosis = useDiagnosis(false, { ...graph, meta, derived });
  const tools = useMemo<CanvasTools>(() => ({
    diagnosis, inspected: null, reviewing: true, target: null, path: null, lane: null,
    synthesizing: false, canSynthesize: false, canProbe: () => false,
    synthesize: () => {}, discover: () => {}, probe: () => {},
  }), [diagnosis]);
  const live = useLiveBoard({ enabled: !!result, ...graph, meta, derived, tools, trace: player.highlight,
    disabled: true, masked: !result, envelope: null });

  const stopped = useMemo(() => result?.trace.find(t => t.disposition !== "completed")?.ordinal ?? 1, [result]);
  const ordinal = player.ordinal ?? (order == null ? stopped : Number(order));
  const current = result?.trace[ordinal - 1];
  const reached = spec && arrivals.get(spec.decisions[1].id);
  const uncertainReach = spec && uncertainArrivals.has(spec.decisions[1].id);
  const valid = !!fields?.value && !!result && !stale && !error;
  const commit = !locked && valid && !!branch && (upgrade ? training || confirmed : !!edit);
  const issue = error ?? (stale ? "This draft started on another revision. Revert to see the saved route." :
    parked ? "Resolve the save before running the route." : fields?.error ||
      "Check both routes and use whole seconds between 1 and 86,400 for each task.");

  useEffect(() => {
    const ui = useWorkspace.getState();
    ui.clearPendingConnection();
    ui.closePanel();
    ui.closeTrial();
    document.getElementById("plan-heading")?.focus({ preventScroll: true });
  }, []);
  useEffect(() => {
    if (!edit && !busy && save === "saved" && !uncertain) return;
    const warn = (event: BeforeUnloadEvent) => { event.preventDefault(); event.returnValue = ""; };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [edit, busy, save, uncertain]);
  useEffect(() => { if (player.ordinal) setOrder(String(player.ordinal)); }, [player.ordinal]);

  function change(next: PlanForm) {
    if (locked || stale || error) return;
    setEdit({ form: next, rev: revision, nodes, edges });
    setConfirmed(false);
  }
  function revert() {
    if (locked) return;
    setEdit(null);
    setOrder(null);
    setConfirmed(false);
    setError(null);
  }
  async function apply() {
    const active = useBlueprint.getState();
    if (!commit || !fields?.value || !branch || working.current || active.branchId !== branch ||
        active.rev !== revision || active.nodes !== nodes || active.edges !== edges || active.saveState !== "saved") return;
    working.current = true;
    setBusy(true);
    try {
      const request = { branchId: branch, baseRev: revision, settings: fields.value };
      if (upgrade) {
        const id = await active.upgradePlan({ ...request, name: "Review + sign-off" });
        if (!id) throw new Error();
      } else {
        if (!active.updatePlan(request)) throw new Error();
        setEdit(null);
        setConfirmed(false);
      }
    } catch {
      setError(upgrade ? "Variant not confirmed. Check the original and branch list before trying again." :
        "The revision changed. Revert this preview and check the saved route.");
    } finally {
      working.current = false;
      setBusy(false);
    }
  }
  async function leave(next = parent) {
    if (locked || working.current) return;
    if (upgrade) { onCancel(); return; }
    if (!next || edit) return;
    working.current = true;
    setBusy(true);
    try {
      await useBlueprint.getState().switchBranch(next);
      if (useBlueprint.getState().branchId !== next) throw new Error();
    } catch { setError("The original could not be opened. Your variant is still here."); }
    finally { working.current = false; setBusy(false); }
  }
  function focusCase() {
    document.getElementById(player.ordinal ? "playback-order" : "plan-case")?.focus();
  }
  return <div className="app-shell studio-workspace plan-workspace" data-hydrated="true">
    <header className="plan-top">
      <StudioMark />
      <button type="button" id="plan-return" disabled={locked || (!upgrade && (!!edit || !parent))}
        onClick={() => void leave()}>{upgrade && edit ? "Discard preview" : "Back to original"}</button>
      <select id="branch-select" aria-label="Branch" disabled={locked || upgrade || !!edit}
        value={branch ?? ""} onChange={e => void leave(e.target.value)}>
        {branches.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
      </select>
      <span className="plan-crumb">{upgrade ? "Preview" : "Variant"} · Two decisions</span>
      <span id="save-state" role="status">{busy ? "Checking…" : uncertain && save === "error" ? "Save unconfirmed" :
        save === "saved" && (upgrade || edit) ? "Local preview" : saveLabel[save]}</span>
      {!upgrade && <>
        <button type="button" id="plan-undo" aria-label="Undo saved edit" disabled={locked || !!edit || !hasUndo}
          onClick={() => useBlueprint.getState().undo()}><Icon name="undo" /></button>
        <button type="button" id="plan-redo" aria-label="Redo edit" disabled={locked || !!edit || !hasRedo}
          onClick={() => useBlueprint.getState().redo()}><Icon name="redo" /></button>
      </>}
    </header>
    {parked && <SaveRecovery />}
    <main className="plan-body" id={upgrade ? "plan-preview" : "plan-workspace"} inert={parked}>
      <div className="plan-main">
        <section className="plan-story">
          <h1 tabIndex={-1} id="plan-heading">Who gets through the second check?</h1>
          <div id="plan-summary" role="status">{ledger ? <>
            <strong>{ledger.completedKnown ? "" : "At least "}{ledger.completed} of {ledger.arrived} completed</strong>
            <span>{ledger.held} held</span><span>{ledger.deferred} deferred</span><span>{ledger.rejected} rejected</span>
            {!!ledger.capacityUnknown && <span>{ledger.capacityUnknown} capacity unknown</span>}
            <span>{uncertainReach && !reached ? "Reached second check: unknown" :
              (uncertainReach ? "At least " : "") + (reached ?? 0) + " reached sign-off check"}</span>
          </> : "Waiting for a complete route."}</div>
        </section>
        <section className="plan-canvas" aria-label="Two-decision route">
          {live && result ? <LiveContext.Provider value={live}><Board readOnlyPlan={graph} /></LiveContext.Provider>
            : <div className="plan-empty"><h2>Pair the two decisions</h2>
              <p>{issue}</p><small>Results and tracing stay off until the route is complete.</small></div>}
        </section>
        <section id="plan-inspection" aria-label="Inspect one case">
          <div className="plan-case-controls">
            <label>Case <input id="plan-case" type="number" min="1" step="1" max={result?.trace.length}
              value={result ? (player.ordinal ?? order ?? stopped) : ""} disabled={!result || !!player.ordinal}
              onChange={e => setOrder(e.target.value)} /></label>
            <button id="plan-trace" type="button" disabled={!current || !player.traceReady}
              onClick={() => player.ordinal ? player.close() : player.startTraceAt(ordinal)}>
              {player.ordinal ? "Stop" : "Trace"}{current ? " #" + ordinal : ""}
            </button>
          </div>
          <div className="plan-reason" aria-live="polite">{current ? <>
            <strong>#{ordinal} {outcome(current)}</strong>{" "}{explanation(current, graph.nodes)}
            <small>{moved ? "Same completed total. Deferral moved from #" + moved.from + " to #" + moved.to + "." :
              current.basis === "scenario" ? "Modeled queue position, not an observed case." : "In the original row order."}
              {" "}{current.attempts.reduce((sum, a) => sum + a.chargedSeconds, 0)} s of work charged.</small>
          </> : result ? "Choose a case in this queue." : "No current result."}</div>
        </section>
      </div>
      <aside className="plan-rail" aria-label="Adjust the second check">
        <div className="plan-scroll">
          {base && form ? <PlanControls {...{base, group, form, upgrade, training, confirmed}}
            disabled={locked || stale || !!error} onConfirm={setConfirmed} onChange={change} /> :
            <p>This topology can’t be edited with the sign-off controls.</p>}
          <p className="plan-limit">This route uses two decisions. Probe, Synthesize, AI, comparison and export support the original only.</p>
        </div>
        <footer>
          {!result && <p role="status" id="plan-error">{issue}</p>}
          {result && upgrade && <p>{training ? "Synthetic example. " : ""}Creates a separate variant. The original stays untouched.</p>}
          <div>
            <button type="button" id="plan-revert" disabled={locked || (!edit && !error)} onClick={revert}>Revert</button>
            <button type="button" id={upgrade ? "plan-fork" : "plan-apply"} className="plan-primary"
              disabled={!commit} onClick={() => void apply()}>{upgrade ? "Create variant" : "Apply changes"}</button>
          </div>
        </footer>
      </aside>
    </main>
    {player.controls}
    {result && <AdaptiveHud derived={derived} meta={null} masked={false} onTrust={() => {}}
      traceReady={player.traceReady} traceLabel={player.traceLabel} onTrace={player.startTrace} onDetails={focusCase} />}
  </div>;
}
