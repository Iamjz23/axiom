import { useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import "../styles/case.css";
import type { EconomicLens, StudioTemplate } from "../domain/studio";
import { startStudioTarget, type StudioTarget } from "../domain/studioTarget";
import { useBlueprint } from "../state/blueprint";
import { APPrediction } from "../panels/APPractice";
import apExample from "../../../fixtures/studio/ap.axiom.json?raw";
import { startAPPractice } from "../state/apPractice";
import { WalkExport } from "../panels/WalkExport";
import { useWorkspace, type PanelType } from "../state/workspace";

const modeKey = "axiom:workspace-mode";

/** View preference is per tab, never in the graph or proof snapshot. */
export function useStudioMode() {
  const simulating = useBlueprint((s) => !!s.whatIf);
  const [requestedProof, setProof] = useState(() => {
    try { return sessionStorage.getItem(modeKey) === "proof"; } catch { return false; }
  });
  const proof = requestedProof && !simulating;
  const choose = (next: boolean) => {
    setProof(next);
    try { sessionStorage.setItem(modeKey, next ? "proof" : "studio"); } catch { /* ephemeral */ }
    requestAnimationFrame(() => document.getElementById(next ? "mode-proof" : "mode-studio")?.focus());
  };
  return {
    proof,
    modeToggle: (locked = false, leave:(job:()=>void)=>void = job => job()) => (
      <div className="studio-modes" aria-label="Workspace" role="group" data-control="mode">
        <button id="mode-studio" type="button" disabled={locked} aria-pressed={!proof} onClick={() => choose(false)}>Studio</button>
        <button id="mode-proof" type="button" disabled={simulating || locked} aria-pressed={proof} onClick={() => leave(() => choose(true))}>Field &amp; Proof</button>
      </div>
    ),
  };
}

type IconName = "service" | "enterprise" | "role" | "case" | "export" | "file" | "compare" | "delete" | "arrow" | "undo" | "redo" | "tools" | "evidence" | "tour" | "chevron" | "xray" | "probe" | "synthesize";
const paths: Record<IconName, string> = {
  service: "M4 10v10h16V10M3 10l2-6h14l2 6a3 3 0 0 1-6 0 3 3 0 0 1-6 0 3 3 0 0 1-6 0ZM9 20v-5h6v5",
  enterprise: "M2 20h20M5 20V4h10v16M15 9h5v11M8 8h.6M11.5 8h.6M8 12h.6M11.5 12h.6M9 20v-4h2v4",
  role: "M4 20c0-4 3.5-6 8-6s8 2 8 6M16 7a4 4 0 1 1-8 0 4 4 0 1 1 8 0Z",
  case: "M3 5h7l2 3h9v11H3ZM3 11h18",
  export: "M12 15V3m0 0L8 7m4-4 4 4M5 11H3v10h18V11h-2",
  file: "M20 11 11 20a6 6 0 0 1-8-8l8-8a4 4 0 1 1 6 6L9 18a2 2 0 0 1-3-3l8-8",
  compare: "M4 5h6v14H4zM14 5h6v14h-6z",
  delete: "M4 6h16m-14 0 1 14h10l1-14M10 10v6m4-6v6M9 6V3h6v3",
  arrow: "M5 12h14m-6-6 6 6-6 6",
  undo: "M9 4 3 10l6 6M3 10h11a6 6 0 0 1 6 6v3",
  redo: "m15 4 6 6-6 6m6-6H10a6 6 0 0 0-6 6v3",
  tools: "M3 6h8m4 0h6M3 12h2m4 0h12M3 18h12m4 0h2M11 4v4m-2 2v4m6 2v4",
  evidence: "M3 5h7l2 2 2-2h7v14h-7l-2 2-2-2H3ZM12 7v14",
  tour: "M4 12a8 8 0 1 1 16 0 8 8 0 1 1-16 0ZM15.5 8.5 13 13l-4.5 2.5L11 11Z",
  chevron: "M6 9l6 6 6-6",
  xray: "M3 8V3h5m8 0h5v5M3 16v5h5m8 0h5v-5M2 12h6l2-4 4 8 2-4h6",
  probe: "M12 2v5m0 10v5M2 12h5m10 0h5M4 12a8 8 0 1 0 16 0 8 8 0 1 0-16 0ZM11 12h2",
  synthesize: "M2 12h6c4 0 4-7 8-7h5m-4-3 4 3-4 3M8 12h13m-4-3 4 3-4 3M8 12c4 0 4 7 8 7h5m-4-3 4 3-4 3",
};

export function Icon({ name }: { name: IconName }) {
  return <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d={paths[name]} /></svg>;
}

export function StudioMark() {
  return <span className="studio-mark">
    <svg width="26" height="24" viewBox="0 0 26 24" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="2.1" strokeLinejoin="round">
      <path d="M2 21 13 3l11 18H11l5-8M6.8 13.2H16"/>
    </svg>
    AXIOM
  </span>;
}

export function StudioDialog({ children, label, onDismiss }: {
  children: ReactNode; label: string; onDismiss: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  useLayoutEffect(() => {
    const el = dialog.current!;
    const opener = document.activeElement;
    el.showModal();
    return () => {
      el.close();
      if (opener instanceof HTMLElement && opener.isConnected) opener.focus();
    };
  }, []);
  return (
    <dialog ref={dialog} aria-label={label} className="studio-dialog"
      onKeyDown={e => { if (e.key === "Escape") e.stopPropagation(); }}
      onCancel={(event) => { event.preventDefault(); onDismiss(); }}
      onClick={(event) => { if (event.target === event.currentTarget) onDismiss(); }}>
      <div className="studio-sheet">
        <button type="button" className="studio-dismiss" aria-label="Close" onClick={onDismiss}>×</button>
        {children}
      </div>
    </dialog>
  );
}

const lenses: [EconomicLens, string][] = [
  ["role_mastery", "Role Mastery"], ["owner_pl", "Owner P&L"], ["client_pitch", "Client Pitch"],
];
const templates: [StudioTemplate, string][] = [
  ["service", "Service Business"], ["enterprise", "Enterprise Sales/Ops"], ["role", "Target Job Role"],
];

function errorText(problem: unknown) {
  return problem instanceof Error ? problem.message : "The blueprint could not be opened.";
}

export function BlueprintInjector({ onDone, onCsv, onOpen, onBusy, onTarget, onPractice, onPlanExample }: {
  onPlanExample: () => void;
  onPractice: () => void;
  onTarget: (target: StudioTarget) => void;
  onDone: () => void;
  onCsv: (file: File, destination:{project:string;branch:string;rev:number}) => void;
  onOpen: (panel: "library" | "projects") => void;
  onBusy?: (busy: boolean) => void;
}) {
  const [investigate, setInvestigate] = useState(false);
  const [lens, setLens] = useState<EconomicLens>("owner_pl");
  const [prompt, setPrompt] = useState("");
  const [privateMode, setPrivateMode] = useState(false);
  const [title, setTitle] = useState("Private case");
  const [attempt, setAttempt] = useState<{ command_id: string; title: string; text: string } | null>(null);
  const count = useMemo(() => Array.from(prompt).length, [prompt]);
  const bytes = useMemo(() => new TextEncoder().encode(prompt).length, [prompt]);
  const long = count > 120 || /[\r\n]/.test(prompt);
  // Once a paste is recognized as evidence, editing it down must not
  // silently turn it back into a topic for a provider.
  const asCase = long || privateMode;
  const titleLength = Array.from(title).length;
  const valid = !!(title.trim() && prompt.trim()) && count <= 200_000 && titleLength <= 120;
  const retry = attempt?.text === prompt && attempt.title === title.trim();
  const saveCase = () => {
    if (!asCase || busy || !valid) return;
    const packet = retry ? attempt : {
      command_id: crypto.randomUUID().replaceAll("-", ""), title: title.trim(), text: prompt,
    };
    setAttempt(packet);
    void run(async () => {
      try { await useBlueprint.getState().startPrivateCase(packet); }
      catch {
        throw new Error("Save not confirmed. Retry with the same text and title, or check Projects before starting a different case.");
      }
    });
  };
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [dragging, setDragging] = useState(false);
  const picker = useRef<HTMLInputElement>(null);
  const composing = useRef(false);
  const epoch = useRef(0);
  const mounted = useRef(true);
  const liveScope = () => {
    const s = useBlueprint.getState();
    return JSON.stringify([s.blueprintId,s.branchId,s.rev,s.studioMeta?.practice]);
  };
  const launch = useRef<string|null>(null);
  const [preview, setPreview] = useState<{file: File;scope:string}|null>(null);
  useLayoutEffect(() => {
    mounted.current = true;
    function clear() {
      ++epoch.current;
      if (launch.current) launch.current = "expired"; composing.current = false;
      setPrompt(""); setAttempt(null); setTitle("Private case"); setError(""); setPrivateMode(false);
      setPreview(null); setDragging(false);
    }
    function visible() { if (document.hidden) clear(); }
    window.addEventListener("pagehide",clear);
    document.addEventListener("visibilitychange",visible);
    return () => {
      // A committed cold CSV handoff unmounts this injector as its new
      // blank board opens. Keep that explicit transition distinct from hide.
      mounted.current = false;
      window.removeEventListener("pagehide",clear);
      document.removeEventListener("visibilitychange",visible);
    };
  },[]);
  const openFile = (accept: string) => {
    if (!picker.current || busy) return;
    setPreview(null);
    launch.current = liveScope();
    picker.current.accept = accept;
    picker.current.click();
  };
  const current = useBlueprint((s) => s.blueprintId);
  const practice = useBlueprint((s) => s.studioMeta?.practice === "ap-practice/1");
  const run = async (task: () => Promise<void>, finish = onDone) => {
    if (busy) return;
    setError("");
    onBusy?.(true);
    setBusy(true);
    try {
      await task();
      finish();
    } catch (problem) {
      setError(errorText(problem));
    } finally {
      setBusy(false);
      onBusy?.(false);
    }
  };
  useLayoutEffect(() => {
    if (error && !busy && !document.hidden) document.getElementById("studio-prompt")?.focus();
  },[error,busy]);
  const start = (template: StudioTemplate) => void run(() =>
    useBlueprint.getState().startStudio({ template, lens, prompt: "" }),
  );
  const fileError = (file:File) => {
    const csv = /\.csv$/i.test(file.name);
    if (!csv && !/\.axiom\.json$/i.test(file.name)) return "Choose an .axiom.json blueprint or a CSV file.";
    if (!file.size) return "This file is empty. Choose a file with content.";
    if (!csv && file.size > 4 * 1024 * 1024) return "The blueprint must be no larger than 4 MiB.";
    if (csv && file.size > 64 * 1024 * 1024) return "The CSV must be no larger than 64 MiB.";
    return "";
  };
  const readFile = (file:File, scope:string, ask:boolean) => {
    if (busy || document.hidden) return;
    setError(""); setPreview(null);
    const problem = fileError(file);
    if (problem) { setError(problem); return; }
    if (ask) { setPreview({file,scope}); return; }
    const id = epoch.current;
    const validScope = () => {
      const state = useBlueprint.getState();
      if (!mounted.current || document.hidden || id !== epoch.current || liveScope() !== scope ||
          (state.branchId && (state.saveState !== "saved" || state.deletingBranchId || state.whatIf || state.pendingSource)))
        throw new Error("The destination changed. Choose the file again.");
    };
    void run(async () => {
      validScope();
      if (/\.axiom\.json$/i.test(file.name)) {
        let text:string;
        try {
          text = new TextDecoder("utf-8",{fatal:true}).decode(await file.arrayBuffer());
          JSON.parse(text);
        } catch { throw new Error("Not a valid UTF-8 JSON blueprint. Choose a different file."); }
        validScope();
        await useBlueprint.getState().importStudio(text);
        return;
      }
      // Refuse obvious binary/renamed payloads locally, before creating a notebook.
      const head = new TextDecoder().decode(await file.slice(0,8192).arrayBuffer());
      if (!head.trim() || head.includes("\0") || /^\s*[{[<]/.test(head))
        throw new Error("Choose a nonempty CSV, not a renamed file.");
      validScope();
      const initial = useBlueprint.getState();
      if (!initial.blueprintId || initial.studioMeta?.practice) {
        let expired = false;
        const cancel = () => { expired = true; };
        const visibility = () => { if (document.hidden) cancel(); };
        window.addEventListener("pagehide",cancel);
        document.addEventListener("visibilitychange",visibility);
        try { await initial.startSeed("blank","CSV intake"); }
        finally {
          window.removeEventListener("pagehide",cancel);
          document.removeEventListener("visibilitychange",visibility);
        }
        if (expired) throw new Error("Choose the file again to review it.");
        const next = useBlueprint.getState();
        if (!next.blueprintId || next.blueprintId === initial.blueprintId || next.studioMeta?.practice || next.saveState !== "saved" || next.rev !== 0 || !next.title.startsWith("CSV intake"))
          throw new Error("Unable to prepare a notebook for CSV review.");
      }
      const next = useBlueprint.getState();
      if (!next.blueprintId || !next.branchId || id !== epoch.current || document.hidden)
        throw new Error("Choose the file again to review it.");
      onCsv(file,{project:next.blueprintId,branch:next.branchId,rev:next.rev});
    });
  };
  if (investigate) return <APPrediction busy={busy} problem={error} onBack={() => {
    setError("");
    setInvestigate(false);
    requestAnimationFrame(() => document.getElementById("ap-investigate")?.focus());
  }} onPredict={async (prediction) => {
    if (busy) return;
    setBusy(true);
    onBusy?.(true);
    setError("");
    try {
      // Starting an exercise is not importing a template. Do not launch the
      // guided tour or expose a model until both decisions are captured.
      await startAPPractice(prediction);
      onPractice();
    } catch (problem) {
      setError(errorText(problem));
    } finally {
      setBusy(false);
      onBusy?.(false);
    }
  }} />;
  return (
    <section id="studio-injector" aria-labelledby="injector-title"
      onDragOver={(e) => { e.preventDefault(); setDragging(true); }}
      onDragLeave={(e) => { if (!(e.relatedTarget instanceof Node) || !e.currentTarget.contains(e.relatedTarget)) setDragging(false); }}
      onDrop={(e) => {
        e.preventDefault();
        setDragging(false);
        setPreview(null);
        if (e.dataTransfer.files.length !== 1) setError("Drop one file at a time.");
        else readFile(e.dataTransfer.files[0],liveScope(),true);
      }} data-dragging={dragging} data-case={asCase || undefined} aria-busy={busy}>
      <div className="studio-intake-heading">
        <span>{asCase ? "Private source" : "New blueprint"}</span>
        <h1 id="injector-title">{asCase ? "Review the full record" : "What are you mapping?"}</h1>
      </div>
      {preview && <div id="studio-file-preview" role="group" aria-label="Check import destination">
        <p>{/\.csv$/i.test(preview.file.name) ? "Review CSV · " +
          (current && !practice ? "current project" : "new blank project") + ". Confirm rows separately."
          : "Open .axiom.json in a new project."} {prompt && "Continuing replaces this draft."}</p>
        <button type="button" id="studio-file-cancel" onClick={() => {setPreview(null); setError("");}}>Cancel</button>
        <button type="button" id="studio-file-confirm" disabled={busy} onClick={() => readFile(preview.file,preview.scope,false)}>Continue</button>
      </div>}
      <div role="group" hidden={asCase} aria-label="Economic lens" className="studio-lenses">
        <span>View as</span>
        {lenses.map(([id, name]) => <button type="button" key={id} id={"lens-" + id}
          disabled={busy} aria-pressed={lens === id} onClick={() => setLens(id)}>{name}</button>)}
      </div>
      <p id="studio-intent" className="injector-hint">{asCase ? "New private case · Hiding or reloading clears unsaved text." :
        "Short topic · Review locally first. Use Paste a record for a private note, even one line."}</p>
      <form className="injector-input" onSubmit={(e) => {
        e.preventDefault();
        if (!asCase && !composing.current && !preview && prompt.trim()) void run(async () => onTarget(await startStudioTarget(prompt, lens)));
      }}>
        <button type="button" disabled={busy} className="studio-icon" aria-label="Import a blueprint or CSV" title="Import a blueprint or CSV" onClick={() => openFile(".json,.csv")}><Icon name="file" /></button>
        <input hidden ref={picker} id="studio-file" type="file" accept=".json,.csv" onChange={(e) => {
          const count = e.target.files?.length ?? 0;
          const file = e.target.files?.[0];
          const dest = launch.current ?? liveScope(); launch.current = null;
          const accept = e.target.accept;
          e.target.value = "";
          e.target.accept = ".json,.csv";
          if (dest === "expired") setError("Choose the file again to confirm the destination.");
          else if (count > 1) setError("Choose one file at a time.");
          else if (file && accept === ".csv" && !/\.csv$/i.test(file.name)) setError("Choose a CSV to review.");
          else if (file && accept === ".json" && !/\.axiom\.json$/i.test(file.name)) setError("Choose an .axiom.json blueprint.");
          else if (file) readFile(file,dest,!!prompt || asCase);
        }} />
        <textarea rows={asCase ? 8 : 1} id="studio-prompt" aria-label={asCase ? "Private source text" : "Workflow, business or role"}
          onCompositionStart={() => {composing.current = true;}} onCompositionEnd={() => {composing.current = false;}}
          disabled={busy} spellCheck={false} autoComplete="off" value={prompt} onChange={(e) => {
            const text = e.target.value;
            if (/[\r\n]/.test(text) || (text.length > 120 && Array.from(text).length > 120)) setPrivateMode(true);
            setPrompt(text);
          }} onKeyDown={(event) => {
            if (!asCase && event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing && !composing.current && event.nativeEvent.keyCode !== 229) {
              event.preventDefault();
              event.currentTarget.form?.requestSubmit();
            }
          }} aria-invalid={count > 200_000} aria-describedby={asCase ? "case-size injector-privacy" : "injector-privacy"}
          placeholder={dragging ? "Drop your file here" : asCase ? "Paste a log, email or case notes" : "Describe a workflow or paste case notes"} />
        {!asCase && <button id="studio-deconstruct" className="studio-submit" type="submit" disabled={busy || !prompt.trim()}
          aria-label="Review deconstruction" title="Review deconstruction"><span>Review</span><Icon name="arrow"/></button>}
      </form>
      {asCase ? <div className="case-intake">
        <p id="case-size" aria-live="polite" data-over={count > 200_000 || undefined}>
          {count.toLocaleString("en-CA")} / 200,000 characters · {bytes.toLocaleString("en-CA")} UTF-8 bytes
          {count > 200_000 && " · Shorten the record to save. Nothing has been cut."}
        </p>
        <label htmlFor="case-title">Project title <small>{titleLength} / 120</small></label>
        <input id="case-title" disabled={busy} value={title} autoComplete="off" aria-invalid={titleLength > 120}
          onChange={(event) => setTitle(event.target.value)} />
        <p className="injector-hint" id="injector-privacy">Keep sensitive details out of the title. The full text stays private in a new local project. No AI provider receives it.</p>
        <div className="case-actions">
          <button id="case-save" type="button" className="button" onClick={saveCase} disabled={!valid || busy}>
            {retry ? "Retry private save" : "Save private case"} <Icon name="arrow" />
          </button>
          {!long && <button type="button" disabled={busy} onClick={() => setPrivateMode(false)}>Use as short topic</button>}
          {long && <button type="button" disabled={busy} onClick={() => { setPrompt(""); setPrivateMode(false); setAttempt(null); setError(""); }}>Clear &amp; start over</button>}
        </div>
      </div> : <>
      <p className="injector-hint" id="injector-privacy">One line, up to 120 characters. Review creates a local draft. Nothing goes to a provider without your approval.</p>
      <div className="intake-files" role="group" aria-label="Local files">
        <button type="button" id="studio-case" disabled={busy} onClick={() => {
          setPrivateMode(true);
          document.getElementById("studio-prompt")?.focus();
        }}>Paste a record <small>Private case</small></button>
        <button type="button" id="studio-open-file" disabled={busy} onClick={() => openFile(".json")}>
          Open .axiom.json <small>New project</small>
        </button>
        <button type="button" id="studio-review-csv" disabled={busy} onClick={() => openFile(".csv")}>
          Review CSV <small>{current && !practice ? "This project" : "New project"}</small>
        </button>
      </div>
      <h2>Explore a local example</h2>
      <div className="injector-templates">
        <button type="button" id="ap-investigate" disabled={busy} onClick={() => {
          setError("");
          setInvestigate(true);
        }}><Icon name="evidence" /><span>Investigate a missed invoice<small>Guided case · synthetic</small></span><Icon name="arrow" /></button>
        <button type="button" id="studio-plan-example" disabled={busy} onClick={() =>
          void run(() => useBlueprint.getState().importStudio(apExample), onPlanExample)}>
          <Icon name="synthesize" /><span>Who still needs a signature?<small>Two decisions · sample</small></span><Icon name="arrow" />
        </button>
        {templates.map(([id, name]) => <button type="button" key={id} id={"template-" + id} disabled={busy}
          onClick={() => start(id)}><Icon name={id} /><span>{name}
            <small>{{ service: "Repair bookings", enterprise: "Quote desk", role: "Implementation analyst" }[id]}</small>
          </span><Icon name="arrow" /></button>)}
      </div>
      <p className="injector-hint studio-example-note">{prompt.trim() ? "Examples use sample data, not your description." : "Explore without sending data or changing the original."}</p>
      </>}
      {busy && <p role="status">{asCase ? "Saving your private record…" : "Preparing your blueprint…"}</p>}
      {error && <p role="alert">{error}</p>}
      <div className="injector-links">
        {!asCase && <button disabled={busy} type="button" onClick={() => onOpen("library")}><Icon name="evidence" />Browse examples</button>}
        <button disabled={busy} type="button" onClick={() => onOpen("projects")}><Icon name="case" />Open a project</button>
      </div>
    </section>
  );
}

export function StudioHeader({ modeToggle, children, onNew, onLeave = job => job(), locked = false, sharingPaused = false }: {
  locked?: boolean;
  sharingPaused?: boolean;
  modeToggle: ReactNode;
  children: ReactNode;
  onNew: () => void;
  onLeave?: (job:()=>void)=>void;
}) {
  const title = useBlueprint((s) => s.title);
  const branchId = useBlueprint((s) => s.branchId);
  const preview = useBlueprint((s) => !!s.whatIf) || locked;
  const branches = useBlueprint((s) => s.branches);
  const saveState = useBlueprint((s) => s.saveState);
  const branchName = useBlueprint((s) => s.branchName);
  const revision = useBlueprint((s) => s.rev);
  const openPanel = useWorkspace((s) => s.openPanel);
  const [confirm, setConfirm] = useState<{ id: string; name: string; revision: number } | null>(null);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState("");
  const [walk, setWalk] = useState(false);
  const exportPaused = busy || preview || sharingPaused;
  const showing = walk && !exportPaused && !!branchId;
  useLayoutEffect(() => { if (walk && !showing) setWalk(false); }, [walk, showing]);
  const branch = branches.find((b) => b.id === branchId);
  const hasChildren = branches.some((b) => b.parent_id === branchId);
  const canDelete = !preview && !!branch?.parent_id && !hasChildren && saveState === "saved" && !busy;
  const open = (type: PanelType, invokerId: string) => openPanel(type, { invokerId });
  const run = async (action: () => Promise<void>) => {
    setBusy(true);
    setProblem("");
    try { await action(); } catch (error) { setProblem(errorText(error)); }
    finally { setBusy(false); }
  };
  return (
    <>
      <header id="studio-header">
        <div data-control="target">
          <StudioMark />
          {branchId && <button id="studio-target" type="button" title={"Open or create a blueprint · " + title}
            disabled={preview} onClick={() => onLeave(onNew)}><Icon name="case"/><span>{title}</span><Icon name="chevron"/></button>}
        </div>
        {branchId && <div data-control="branch" aria-label="Branches" role="group">
          <select id="branch-select" disabled={preview || busy} value={branchId} aria-label="Branch"
            onChange={(e) => { const id=e.target.value; if (id !== branchId) onLeave(() => void run(() => useBlueprint.getState().switchBranch(id))); }}>
            {branches.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}
          </select>
          <button type="button" id="fork-button" disabled={preview || busy} onClick={() => onLeave(() => void run(async () => {
            const id = await useBlueprint.getState().forkCurrent("Variant " + branches.length);
            if (!id) throw new Error("Variant not created. Check the saved revision and try again.");
          }))}>+ Variant</button>
          <button type="button" id="compare-button" disabled={preview} title="Compare branches" aria-label="Compare branches"
            onClick={() => onLeave(() => open("compare", "compare-button"))}><Icon name="compare" /><span>Compare</span></button>
          <button type="button" id="delete-branch" className="studio-icon" aria-label="Delete Branch"
            disabled={!canDelete} title={!branch?.parent_id ? "Keep the baseline" : hasChildren ? "This variant has child branches" : "Delete Branch"}
            onClick={() => setConfirm({ id: branchId, name: branchName, revision })}><Icon name="delete" /></button>
        </div>}
        <div data-control="status">{children}{branchId && saveState === "saved" && <span>rev {revision}</span>}</div>
        {branchId && <button data-control="export" id="open-export" disabled={exportPaused}
          type="button" aria-haspopup="dialog" aria-expanded={showing} aria-controls={showing ? "walk-export" : undefined}
          onClick={() => setWalk(true)}><Icon name="export" />Export</button>}
        {modeToggle}
      </header>
      {showing && <WalkExport dismiss={() => setWalk(false)} />}
      {problem && <div role="alert" className="studio-warning">{problem}<button type="button" onClick={() => setProblem("")}>Dismiss</button></div>}
      {confirm && <StudioDialog label="Delete branch" onDismiss={() => setConfirm(null)}>
        <h2>Delete “{confirm.name}”?</h2>
        <p>This removes only this variant. You’ll return to its parent branch. This can’t be undone.</p>
        <div className="studio-dialog-actions">
          <button type="button" onClick={() => setConfirm(null)}>Cancel</button>
          <button id="confirm-delete-branch" type="button" disabled={!canDelete || branchId !== confirm.id || revision !== confirm.revision}
            onClick={() => {
              setConfirm(null);
              void run(() => useBlueprint.getState().deleteCurrentBranch());
            }}>Delete Branch</button>
        </div>
      </StudioDialog>}
    </>
  );
}
