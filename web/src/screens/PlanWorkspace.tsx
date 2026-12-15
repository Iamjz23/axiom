import {studioCue,type CueAction} from "../domain/studioCue";
import {queueStudioFocus,useStudioActivation} from "../panels/studioActivation";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { Board } from "../canvas/Board";
import { LiveContext, useLiveBoard, type CanvasTools } from "../canvas/liveBoard";
import { planSettings, previewPlan, previewVectorPlan, vectorSettings, type PlanSettings, type VectorSettings } from "../domain/planUpgrade";
import { projectPlan, projectVectorPlan } from "../domain/planProjection";
import { JointControls } from "../shell/JointControls";
import { eventChoices, jointForm, readJointForm, type JointForm } from "../shell/jointInputs";
import { JointWitness } from "../panels/JointWitness";
import { sequentialView } from "../domain/sequentialView";
import { fromBoardPayload, toGraphPayload } from "../domain/snapshot";
import { PlanDifference, type DifferenceSource } from "../panels/PlanDifference";
import { WalkExport } from "../panels/WalkExport";
import type { BoardNode, BoardEdge } from "../domain/types";
import type { PlanResult, PlanTrace, PlanSpec, VectorSpec, VectorWork } from "../engine/routedPlan.mjs";
import { AdaptiveHud } from "../panels/AdaptiveHud";
import { useDiagnosis } from "../panels/DiagnosticLedger";
import { useTraceTour } from "../panels/TraceTour";
import { PlanControls } from "../shell/PlanControls";
import { stageLimit } from "../shell/stageLimit";
import { PlanLimits, type LimitField } from "../panels/PlanLimits";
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

const isPaired = (value: PlanSettings): value is VectorSettings =>
  "retryEvents" in value && "translatorSeconds" in value;

// Extra resources are explicit process claims, not additional graph inputs.
// Render their paths only on the read-only canvas. Never feed them back into
// projection, persistence, playback, or the legacy single-pool interpreter.
function drawResourceLinks(graph: { nodes: BoardNode[]; edges: BoardEdge[] }) {
  const links: BoardEdge[] = [];
  const used = new Set(graph.edges.map(edge => edge.id));
  for (const step of graph.nodes) for (const claim of step.data.extraResources ?? []) {
    const pool = graph.nodes.find(n => n.data.family === "constraint" && n.data.resourceId === claim.resourceId);
    if (!pool) continue;
    let id = "joint-link-" + links.length;
    while (used.has(id)) id += "-";
    used.add(id);
    links.push({id, relation: "uses_resource", source: pool.id, target: step.id,
      sourceHandle: "resource_out", targetHandle: "resource_in"});
  }
  return {nodes:graph.nodes, edges:[...graph.edges, ...links]};
}

/** Only expose fields that this topology's settings adapter can edit.
 * A repeated title or a position on screen never identifies a parameter. */
function planField(node: BoardNode, spec: PlanSpec | VectorSpec, joint: boolean) {
  const [first, second] = spec.decisions;
  const approval: VectorWork | undefined = second.arms.exception.steps[0];
  if (!approval) return null;
  if (node.data.family === "constraint") {
    const pool = node.data.resourceId ?? node.id;
    if (pool === approval.poolId) return "plan-capacity";
    if (joint && pool === approval.extraResources?.[0]?.resourceId) return "joint-capacity";
  }
  if (node.id === second.id) return "plan-gate-state";
  if (node.id === approval.id) return joint ? "joint-signer-seconds" : "plan-sign";
  if (!joint) {
    if (node.id === second.arms.standard.steps[0]?.id) return "plan-filing";
    if (node.id === first.arms.exception.steps[0]?.id) return "plan-exception";
    if (node.id === first.id && spec.basis === "scenario") return "plan-overlap";
  }
  return null;
}

type LocalEdit = { form: PlanForm | JointForm; rev: number; nodes: BoardNode[]; edges: BoardEdge[] };
type WorkspaceProps = {training: boolean; onCancel: () => void};

export function PlanWorkspace(props: WorkspaceProps) {
  const version = useBlueprint(s => s.graphVersion);
  const [testPair, setTestPair] = useState(false);
  const joint = version === 4 || (version === 3 && testPair);
  return <RouteWorkspace key={joint ? "joint" : "single"} training={props.training} joint={joint}
    onJoint={() => setTestPair(true)} onCancel={joint ? () => {
      setTestPair(false);
      requestAnimationFrame(() => document.getElementById("plan-joint-open")?.focus());
    } : props.onCancel} />;
}

function RouteWorkspace({ training, onCancel, joint, onJoint }: WorkspaceProps & {joint: boolean; onJoint: () => void}) {
  const nodes = useBlueprint(s => s.nodes);
  const edges = useBlueprint(s => s.edges);
  const units = useBlueprint(s => s.requestedUnits);
  const branch = useBlueprint(s => s.branchId);
  const project = useBlueprint(s => s.blueprintId);
  const parent = useBlueprint(s => s.parentId);
  const branches = useBlueprint(s => s.branches);
  const revision = useBlueprint(s => s.rev);
  const version = useBlueprint(s => s.graphVersion);
  const meta = useBlueprint(s => s.studioMeta);
  const save = useBlueprint(s => s.saveState);
  const uncertain = useBlueprint(s => s.saveUnconfirmed);
  const hasUndo = useBlueprint(s => s.history.length > 0);
  const hasRedo = useBlueprint(s => s.future.length > 0);
  const upgrade = joint ? version === 3 : version === 2;
  const [edit, setEdit] = useState<LocalEdit | null>(null);
  const [confirmed, setConfirmed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [difference, setDifference] = useState<DifferenceSource | null>(null);
  const [sharing, setSharing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [order, setOrder] = useState<string | null>(null);
  const working = useRef(false);
  const parked = save === "conflict" || save === "error" || uncertain;
  const stale = !!edit && (edit.nodes !== nodes || edit.edges !== edges || edit.rev !== revision);
  const locked = busy || save !== "saved" || parked;
  const base = useMemo(() => !joint ? planSettings(nodes, edges, units, version) : null,
    [nodes, edges, units, version, joint]);
  const pair = useMemo(() => version >= 3 ? vectorSettings(nodes, edges, units, version) : null,
    [nodes, edges, units, version]);
  // The picker is bound to the persisted cohort, not the last good preview.
  // Failed, hidden and out-of-scope cases cannot be substituted by row number.
  const choices = useMemo(() => {
    if (!joint || !pair || parked || stale) return [];
    const {spec} = version === 4 ? projectVectorPlan(nodes, edges, units) : projectPlan(nodes, edges, units);
    return spec ? eventChoices(spec.cases, spec.decisions[0].missing) : [];
  }, [joint, pair, parked, stale, nodes, edges, units, version]);
  const first = nodes.find(n => n.data.family === "decision" && (upgrade || n.id !== "ap-approval"))?.data;
  const group = useMemo(() => ({standard: first?.standardCases ?? 0, exception: first?.exceptionCases ?? 0,
    rows: first?.observedCases ?? []}), [first]);
  const seed = useMemo(() => base ? formForPlan(base, training) : null, [base, training]);
  const form = edit && !("events" in edit.form) ? edit.form : seed;
  const pairedSeed = useMemo(() => joint && pair ? jointForm(pair) : null, [joint, pair]);
  const paired = edit && "events" in edit.form ? edit.form : pairedSeed;
  const routeFields = useMemo(() => form && base ? readPlanForm(form, group, base) : null, [form, group, base]);
  const pairFields = useMemo(() => paired && pair ? readJointForm(paired, pair, choices) : null, [paired, pair, choices]);
  const fields = joint ? pairFields : routeFields;

  // No simulation of an invalid replacement; the previous valid topology and
  // trace unmount as soon as an incomplete field or stale generation appears.
  const preview = useMemo(() => {
    if (parked || stale || error) return null;
    if (!upgrade && !edit) return { nodes, edges, requestedUnits: units };
    if (!fields?.value) return null;
    const proposed = isPaired(fields.value)
      ? previewVectorPlan(nodes, edges, units, version, fields.value)
      : previewPlan(nodes, edges, units, version, fields.value);
    return proposed.graph && proposed.spec ? fromBoardPayload(proposed.graph) : null;
  }, [nodes, edges, units, version, fields, upgrade, edit, parked, stale, error]);
  const graph = preview ?? empty;
  const drawn = useMemo(() => joint ? drawResourceLinks(graph) : graph, [joint, graph]);
  const derived = useDerived(graph.nodes, graph.edges, graph.requestedUnits, joint ? 4 : 3);
  const { spec, result, arrivals, uncertainArrivals } = joint ? derived.atomic! : derived.sequential!;
  const ledger = result?.ledger;
  const original = useMemo(() => !joint && !upgrade && !!edit && !parked && !stale
    ? sequentialView(nodes, edges, units).result : null, [nodes, edges, units, joint, upgrade, !!edit, parked, stale]);
  const moved = useMemo(() => movedStop(original, derived.sequential?.result ?? null), [original, derived.sequential]);
  const player = useTraceTour({ ...graph, meta, derived, masked: !result,
    sessionKey: [branch, revision, version, !!edit].join(":") });
  const diagnosis = useDiagnosis(false, { ...graph, meta, derived });

  const stopped = useMemo(() => ((result && (result.ledger.held || result.ledger.rejected)
    ? result.trace.find(t=>t.disposition==="held" || t.disposition==="rejected") : undefined) ??
    result?.trace.find(t=>t.disposition!=="completed"))?.ordinal ?? 1,[result]);
  const ordinal = player.ordinal ?? (order == null ? stopped : Number(order));
  const current = result?.trace[ordinal - 1];
  const reached = spec && arrivals.get(spec.decisions[1].id);
  const uncertainReach = spec && uncertainArrivals.has(spec.decisions[1].id);
  const valid = !!fields?.value && !!result && !stale && !error;
  const commit = !locked && valid && !!branch && (upgrade ? joint || training || confirmed : !!edit);
  const actions = !upgrade && !locked && !stale && !error && !!result && !!project && !!branch;
  const canShare = actions && !edit;
  const showing = actions && difference && difference.branch === branch && difference.project === project &&
    difference.rev === revision && !!difference.preview === !!edit ? difference : null;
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

  // Prefer the first changed case without replacing a case the user picked.
  const firstChanged = useCallback((value:number) => setOrder(prior=>prior ?? String(value)), []);
  function dismissComparison() {
    setDifference(null);
    requestAnimationFrame(() => document.getElementById("plan-compare")?.focus());
  }
  function compare() {
    if (!actions || !branch || !project || (version !== 3 && version !== 4)) return;
    if (showing) { dismissComparison(); return; }
    player.close();
    setDifference({project, branch, rev:revision, version, parent,
      ...(edit ? {preview:toGraphPayload(graph.nodes, graph.edges, version)} : {})});
  }
  function change(next: PlanForm | JointForm) {
    if (locked || stale || error) return;
    setDifference(null);
    setEdit({ form: next, rev: revision, nodes, edges });
    setConfirmed(false);
  }
  function revert() {
    if (locked) return;
    setDifference(null);
    setEdit(null);
    setOrder(null);
    setConfirmed(false);
    setError(null);
  }
  async function apply(asVariant = false) {
    const active = useBlueprint.getState();
    if (!commit || !fields?.value || !branch || working.current || active.branchId !== branch ||
        active.rev !== revision || active.nodes !== nodes || active.edges !== edges || active.saveState !== "saved") return;
    working.current = true;
    setBusy(true);
    setDifference(null);
    try {
      const request = { branchId: branch, baseRev: revision };
      if (asVariant && !upgrade) {
        const name = (joint ? "Paired test " : "Route test ") + (branches.length + 1);
        const id = await active.forkPlan({ ...request, name, settings:fields.value });
        if (!id) throw new Error();
      } else if (upgrade) {
        const id = isPaired(fields.value)
          ? await active.upgradeVectorPlan({ ...request, name: "Signer + translator", settings: fields.value })
          : await active.upgradePlan({ ...request, name: "Review + sign-off", settings: fields.value });
        if (!id) throw new Error();
      } else {
        const updated = isPaired(fields.value)
          ? active.updateVectorPlan({ ...request, settings: fields.value })
          : active.updatePlan({ ...request, settings: fields.value });
        if (!updated) throw new Error();
        setEdit(null);
        setConfirmed(false);
      }
    } catch {
      setError(upgrade || asVariant ? "Variant not confirmed. Check the original and branch list before trying again." :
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
    setDifference(null);
    working.current = true;
    setBusy(true);
    try {
      await useBlueprint.getState().switchBranch(next);
      if (useBlueprint.getState().branchId !== next) throw new Error();
    } catch { setError("The original could not be opened. Your variant is still here."); }
    finally { working.current = false; setBusy(false); }
  }
  // No synthetic display links or saved-graph fallback in the worker. The
  // callback is valid only while this exact preview is the active surface.
  const limitForm = joint ? paired : form;
  const limitReady = actions && !showing && !sharing;
  const activeLimits = useRef<typeof graph | null>(null);
  useLayoutEffect(() => {
    activeLimits.current = limitReady ? graph : null;
    return () => { activeLimits.current = null; };
  }, [graph, limitReady]);
  function tryLimit(field:LimitField, value:number) {
    const state = useBlueprint.getState();
    if (!limitForm || !limitReady || working.current || activeLimits.current !== graph ||
        state.branchId !== branch || state.blueprintId !== project || state.rev !== revision ||
        state.graphVersion !== version || state.nodes !== nodes || state.edges !== edges ||
        state.pendingSource || state.deletingBranchId || state.saveState !== "saved" || state.saveUnconfirmed) return;
    const staged = stageLimit(limitForm,field,value);
    if (!staged) return;
    const input = document.getElementById(staged.inputId);
    if (!(input instanceof HTMLInputElement) || input.matches(":disabled")) return;
    // Keep the previous stop in view when the suggestion clears it, rather
    // than jumping to the first completion in the newly feasible queue.
    if (current && current.disposition !== "completed") setOrder(String(current.ordinal));
    player.close();
    change(staged.next);
    requestAnimationFrame(() => {
      if (!input.isConnected || input.value !== String(value)) return;
      const details = input.closest("details");
      if (details) details.open = true;
      input.focus({preventScroll:true});
      input.select();
      input.scrollIntoView({block:"nearest",inline:"nearest"});
    });
  }
  const limits = !upgrade && (version === 3 || version === 4) && branch && result ?
    <PlanLimits key={revision} graph={graph} branchId={branch} revision={revision} version={version}
      digest={derived.digest} preview={!!edit} disabled={!limitReady}
      onTry={limitForm && valid ? tryLimit : undefined} /> : null;

  // Card navigation is view-only. Bind it to the committed render as well as
  // branch identity: siblings intentionally reuse the same node and input IDs.
  const workspace = useRef<HTMLElement>(null);
  const generation = useMemo(() => ({ graph, project, branch, revision, version, ordinal }),
    [graph, project, branch, revision, version, ordinal, locked, showing, sharing, !!player.controls]);
  const pendingFocus=useRef<(()=>void)|null>(null);
  useLayoutEffect(()=>()=>pendingFocus.current?.(),[project,branch,revision,version,graph]);
  const active = useRef<typeof generation | null>(null);
  useLayoutEffect(() => {
    active.current = generation;
    return () => { active.current = null; };
  }, [generation]);
  const [selection, setSelection] = useState<{scope:typeof generation; id:string; note:string} | null>(null);
  const inspected = selection?.scope === generation ? selection : null;
  const interactive = !!result && !!spec && !locked && !stale && !error && !showing && !sharing && !player.controls;
  function inspectPlan(id: string) {
    const state = useBlueprint.getState();
    const main = workspace.current;
    if (!main || !spec || !interactive || active.current !== generation || working.current ||
        !branch || !project || state.branchId !== branch || state.blueprintId !== project ||
        state.rev !== revision || state.nodes !== nodes || state.edges !== edges || state.graphVersion !== version ||
        state.saveState !== "saved" || state.saveUnconfirmed || state.pendingSource || state.deletingBranchId) return;
    const node = graph.nodes.find(n => n.id === id);
    if (!node) return;
    const key = valid && limitForm ? planField(node, spec, joint) : null;
    const input = key ? main.querySelector<HTMLElement>("#" + key + ":not(:disabled)") : null;
    const target = input ?? main.querySelector<HTMLInputElement>("#plan-case:not(:disabled)");
    if (!target) return;
    const reached = current && (node.data.family === "constraint"
      ? current.attempts.some(a => a.poolId === (node.data.resourceId ?? node.id)) : current.nodeIds.includes(id));
    const note = input ? "" : node.data.title + " · Fixed in this view. " +
      (!current ? "Choose a case." : "Case #" + ordinal + (reached ? " reached this card." : " has no recorded visit here."));
    setSelection({scope:generation, id, note});
    const disclosure = target.closest("details");
    if (disclosure) disclosure.open = true;
    // No queued focus and no form mutation. Keep keyboard and pointer paths identical.
    target.focus({preventScroll:true});
    target.scrollIntoView({block:"nearest",inline:"nearest"});
  }
  const activateCue=useStudioActivation();
  const enabled=new Set<CueAction>(interactive && current ? ["inspect","trace"] : []);
  const verdict=current?.disposition;
  const routeCue=studioCue({
    masked:false,blocked:!interactive || !current,recovery:parked,
    mode:edit?"experiment":"advanced",witnessed:!!current,ordinal:current?.ordinal,
    evidence:verdict==="capacity_unknown"?"missing":undefined,
    stop:verdict==="held"?"hold":verdict==="rejected"?"refusal":verdict==="deferred"?"capacity":undefined,
    // Compare and limits keep their existing exact evidence/results, not
    // derived by looking at equal completion counts.
    displaced:false,reversal:false,enabled,
  });
  const trace=activateCue(()=>player.startTraceAt(ordinal));
  const cue=routeCue?{id:"plan-cue",
    label:routeCue.action==="inspect"?"Inspect case #"+ordinal:"Trace #"+ordinal,
    run:routeCue.action==="inspect"?activateCue(focusCase):trace,
  }:null;
  const tools: CanvasTools = {
    diagnosis, inspected: inspected?.id ?? null, reviewing: true, target: null, path: null, lane: null,
    inspectPlan: interactive ? inspectPlan : undefined,
    synthesizing: false, canSynthesize: false, canProbe: () => false,
    synthesize: () => {}, discover: () => {}, probe: () => {},
  };
  const live = useLiveBoard({ enabled: !!result, ...graph, meta, derived, tools, trace: player.highlight,
    disabled: true, masked: !result, envelope: null });
  function focusCase() {
    document.getElementById(player.ordinal ? "playback-order" : "plan-case")?.focus();
  }
  return <div className="app-shell studio-workspace plan-workspace" data-guiding={!!cue || !!player.controls || undefined} data-hydrated="true">
    <header className="plan-top">
      <StudioMark />
      <button type="button" id="plan-return" disabled={locked || (!upgrade && (!!edit || !parent))}
        onClick={() => void leave()}>{upgrade && edit ? "Discard preview" : joint ? "Back to route" : "Back to original"}</button>
      <select id="branch-select" aria-label="Branch" disabled={locked || upgrade || !!edit}
        value={branch ?? ""} onChange={e => void leave(e.target.value)}>
        {branches.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}
      </select>
      <span className="plan-crumb">{upgrade ? "Preview" : "Variant"} · {joint ? "Paired work" : "Two decisions"}</span>
      <span id="save-state" role="status">{busy ? "Checking…" : uncertain && save === "error" ? "Save unconfirmed" :
        save === "saved" && (upgrade || edit) ? "Local preview" : saveLabel[save]}</span>
      {!upgrade && <>
        <button type="button" id="plan-compare" disabled={!actions} aria-expanded={!!showing}
          title={edit ? "Compare with the saved route" : "Compare with the direct parent"}
          onClick={compare}><Icon name="compare" />Compare</button>
        <button type="button" id="plan-undo" aria-label="Undo saved edit" disabled={locked || !!edit || !hasUndo}
          onClick={() => { setDifference(null); useBlueprint.getState().undo(); }}><Icon name="undo" /></button>
        <button type="button" id="plan-redo" aria-label="Redo edit" disabled={locked || !!edit || !hasRedo}
          onClick={() => { setDifference(null); useBlueprint.getState().redo(); }}><Icon name="redo" /></button>
        <button type="button" id="plan-export" disabled={!canShare} aria-haspopup="dialog"
          title={edit ? "Save the preview or revert before exporting" : "Export the saved route"}
          onClick={() => { player.close(); setSharing(true); }}><Icon name="export" />Export</button>
      </>}
    </header>
    {parked && <SaveRecovery />}
    <main ref={workspace} className="plan-body" data-joint={joint || undefined}
      id={joint ? (upgrade ? "joint-preview" : "joint-workspace") : (upgrade ? "plan-preview" : "plan-workspace")} inert={parked}>
      <div className="plan-main">
        {showing ? <PlanDifference source={showing} onClose={dismissComparison} onFirstChange={firstChanged}
          onInspect={value => {
            player.close();
            setOrder(String(value));
            pendingFocus.current?.();
            pendingFocus.current=queueStudioFocus(workspace.current,"#plan-case",()=>{
              const state=useBlueprint.getState();
              return state.blueprintId===project && state.branchId===branch && state.rev===revision &&
                state.graphVersion===version && !state.whatIf;
            });
          }} /> : <section className="plan-story">
          <h1 tabIndex={-1} id="plan-heading">{joint ? "Can both people take the next case?" :
            "Who gets through the second check?"}</h1>
          <div id="plan-summary" role="status">{ledger ? <>
            <strong>{ledger.completedKnown ? "" : "At least "}{ledger.completed} of {ledger.arrived} completed</strong>
            <span>{ledger.held} held</span><span>{ledger.deferred} deferred</span><span>{ledger.rejected} rejected</span>
            {!!ledger.capacityUnknown && <span>{ledger.capacityUnknown} capacity unknown</span>}
            <span>{uncertainReach && !reached ? "Reached second check: unknown" :
              (uncertainReach ? "At least " : "") + (reached ?? 0) + " reached sign-off check"}</span>
            {derived.atomic?.result && <span>{derived.atomic.result.ledger.retryAttempts} retry {derived.atomic.result.ledger.retryAttempts === 1 ? "attempt" : "attempts"}</span>}
          </> : "Waiting for a complete route."}</div>
          {joint && pair && ledger && <div id="joint-usage" aria-label="Planned demand and confirmed resource use">
            {ledger.pools.filter(p => p.id === "signer" || p.id === "translator").map(p =>
              <span key={p.id} data-joint-pool={p.id}><b>{p.id === "signer" ? "Signer" : "Translator"}</b>{" "}
                {p.usedSeconds} s charged · {p.demandSeconds} s planned</span>)}
          </div>}
        </section>}
        <section className="plan-canvas" aria-label="Two-decision route">
          {live && result ? <LiveContext.Provider value={live}><Board readOnlyPlan={drawn} /></LiveContext.Provider>
            : <div className="plan-empty"><h2>{joint ? "Complete the paired step" : "Pair the two decisions"}</h2>
              <p>{issue}</p><small>Results and tracing stay off until the route is complete.</small></div>}
        </section>
        <section id="plan-inspection" aria-label="Inspect one case">
          {inspected?.note && <span id="plan-context" role="status">{inspected.note}</span>}
          <div className="plan-case-controls">
            <label>{edit || upgrade ? "Preview" : "Current"} · Case <input id="plan-case" type="number" min="1" step="1" max={result?.trace.length}
              value={result ? (player.ordinal ?? order ?? stopped) : ""} disabled={!result || !!player.ordinal}
              onChange={e => setOrder(e.target.value)} /></label>
            <button id="plan-trace" type="button" disabled={!current || !player.traceReady}
              onClick={() => player.ordinal ? player.close() : player.startTraceAt(ordinal)}>
              {player.ordinal ? "Stop" : "Trace"}{current ? " #" + ordinal : ""}
            </button>
          </div>
          {current && "visits" in current ? <JointWitness row={current} nodes={graph.nodes} /> :
          <div className="plan-reason" aria-live="polite">{current ? <>
            <strong>#{ordinal} {outcome(current)}</strong>{" "}{explanation(current, graph.nodes)}
            <small>{moved ? "Same completed total. Deferral moved from #" + moved.from + " to #" + moved.to + "." :
              current.basis === "scenario" ? "Modeled queue position, not an observed case." : "In the original row order."}
              {" "}{current.attempts.reduce((sum, a) => sum + a.chargedSeconds, 0)} s of work charged.</small>
          </> : result ? "Choose a case in this queue." : "No current result."}</div>}
        </section>
      </div>
      <aside className="plan-rail" aria-label="Adjust the second check">
        <div className="plan-scroll">
          {paired && pair ? <JointControls limits={limits} form={paired} choices={choices} role={pair.reviewer}
            disabled={locked || stale || !!error} onChange={change} onInspect={id => setOrder(String(id))} />
          : base && form ? <PlanControls {...{limits, base, group, form, upgrade, training, confirmed}}
            disabled={locked || stale || !!error} onConfirm={setConfirmed} onChange={change} /> :
            <>{limits}<p>This topology can’t be edited with the sign-off controls.</p></>}
          {!joint && version === 3 && pair && result && <button type="button" id="plan-joint-open"
            disabled={locked || !!edit} onClick={onJoint}>
            Test two resources together <Icon name="arrow" />
          </button>}
          <p className="plan-limit">{joint ? "Case pairing and order stay fixed. " : ""}
            Synthesize and AI are only available on simpler routes.</p>
        </div>
        <footer>
          {!result && <p role="status" id="plan-error">{issue}</p>}
          {result && upgrade && <p>{training ? "Synthetic example. " : ""}Creates a separate variant. The original stays untouched.</p>}
          <div className={!upgrade && edit ? "plan-staged" : undefined}>
            <button type="button" id="plan-revert" disabled={locked || (!edit && !error)} onClick={revert}>Revert</button>
            <button type="button" id={joint ? (upgrade ? "joint-fork" : "joint-apply") : (upgrade ? "plan-fork" : "plan-apply")} className="plan-primary"
              disabled={!commit} onClick={() => void apply()}>{upgrade ? "Create variant" : "Apply changes"}</button>
            {!upgrade && edit && <button type="button" id="plan-fork-variant" disabled={!commit}
              title="Save this preview on its own branch. Keep the current route unchanged."
              onClick={() => void apply(true)}>Test as variant</button>}
          </div>
        </footer>
      </aside>
    </main>
    {sharing && canShare && <WalkExport advanced dismiss={() => setSharing(false)} />}
    {player.controls}
    {result && <AdaptiveHud derived={derived} meta={null} masked={false} onTrust={() => {}}
      traceReady={player.traceReady} traceLabel={order && current ? "Trace #" + ordinal : player.traceLabel}
      cue={cue ?? null}
      cueQuestion={!cue && interactive && verdict==="completed"}
      manualTrace={!cue && (interactive && verdict==="completed" || !!showing && !!current && player.traceReady)}
      cueSuspended={!!player.controls || sharing || !!edit && !showing || parked}
      onTrace={trace} onDetails={focusCase} />}
  </div>;
}
