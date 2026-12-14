import { useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { ApiError } from "../api/client";
import { prepareWalk, releaseWalk, type WalkFormat, type WalkSnapshot } from "../api/export";
import { battleFile, simulatorFile, walkBundle } from "../domain/walkBundle";
import { useBlueprint } from "../state/blueprint";
import { useWorkspace, type PanelType } from "../state/workspace";
import "../styles/walkExport.css";

const destinations = {
  sources: { label: "Sources", panel: "sources" },
  field: { label: "Field log", panel: "fieldlog" },
  claims: { label: "Claims", panel: "review" },
  review: { label: "Review decisions", panel: "review" },
} as const;
type Target = keyof typeof destinations;
type Notice = { message: string; targets?: Target[] };
type Download = { file: string; blob: Blob };
const changed = () => new ApiError(409, "export_stale", "State changed.");

function notice(error: unknown): Notice {
  if (error instanceof ApiError) {
    if (error.code === "export_blocked") {
      const raw = (error.body.details as { targets?: unknown } | undefined)?.targets;
      const targets = (Object.keys(destinations) as Target[]).filter((id) => Array.isArray(raw) && raw.includes(id));
      return { message: "Sharing is blocked. Review the affected records here.", targets: targets.length ? targets : ["review"] };
    }
    if (error.code === "export_expired") return { message: "The sharing check expired. Try again." };
    if (error.code === "export_stale" || error.code === "revision_conflict") {
      return { message: "The saved blueprint or sharing rules changed. Reload before exporting." };
    }
    return { message: "Couldn’t check sharing. Check the local connection and try again." };
  }
  return { message: "Couldn’t build this export. Nothing was downloaded." };
}

// The isolated compiler inputs have no live store references, tokens or file names.
async function render(snapshot: WalkSnapshot, format: WalkFormat): Promise<Download> {
  const routed = snapshot.current.graph.nodes.some((n) => n.data.family === "decision");
  const [pdf, html] = await Promise.all([
    format === "simulator" ? null : import("../domain/battleCard").then((m) => m.buildBattleCard(snapshot)),
    format === "battle_card" ? null : import("../domain/offlineSimulator").then((m) => m.compileOfflineSimulator(snapshot)),
  ]);
  if (format !== "simulator" && !pdf?.byteLength) throw new Error("Missing card.");
  if (format !== "battle_card" && !html?.trim()) throw new Error("Missing simulator.");
  if (format === "battle_card" && pdf) return { file: battleFile, blob: new Blob([pdf], { type: "application/pdf" }) };
  if (format === "simulator" && html) return { file: simulatorFile(routed), blob: new Blob([html], { type: "text/html;charset=utf-8" }) };
  if (!pdf || !html) throw new Error("Incomplete files.");
  const bytes = walkBundle(pdf, new TextEncoder().encode(html), routed);
  return { file: "axiom-walk-in.zip", blob: new Blob([bytes], { type: "application/zip" }) };
}

function save({ file, blob }: Download) {
  const anchor = document.createElement("a");
  const url = URL.createObjectURL(blob);
  try {
    anchor.href = url;
    anchor.download = file;
    anchor.hidden = true;
    document.body.appendChild(anchor);
    anchor.click();
  } finally {
    anchor.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 30000);
  }
}

type Board = ReturnType<typeof useBlueprint.getState>;
function ready(board: Board) {
  return board.hydrated && board.branchId && board.blueprintId && !board.whatIf && !board.deletingBranchId &&
    !board.pendingSource && board.saveState === "saved" && (!board.predictOpen || board.prediction !== null);
}

function sameRevision(base: Board, now: Board) {
  return ready(now) && base.blueprintId === now.blueprintId && base.branchId === now.branchId && base.rev === now.rev &&
    base.sources === now.sources && base.logs === now.logs && base.privateLogCount === now.privateLogCount &&
    base.nodes === now.nodes && base.edges === now.edges && base.graphVersion === now.graphVersion;
}

const choices = [
  { format: "bundle", id: "bundle", title: "Export both", note: "Battle card + simulator", type: "ZIP",
    path: "M12 2 2 7l10 5 10-5-10-5ZM2 12l10 5 10-5M2 17l10 5 10-5" },
  { format: "battle_card", id: "battle-card", title: "Executive battle card", note: "One page with three objections", type: "PDF",
    path: "M5 2h10l4 4v16H5ZM14 2v5h5M8 11h8M8 15h8M8 19h4" },
  { format: "simulator", id: "simulator", title: "Offline simulator", note: "Interactive model for any browser", type: "HTML",
    path: "M2 4h20v16H2ZM2 9h20M6 6.5h.5m3 0h.5M6 14h12m-9-2v4m6-4v4" },
] as const;

export function WalkExport({ dismiss, advanced = false }: { dismiss: () => void; advanced?: boolean }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const job = useRef<AbortController | null>(null);
  const available = useBlueprint((board) => !!ready(board) && (board.graphVersion >= 3) === advanced);
  const [busy, setBusy] = useState<WalkFormat | null>(null);
  const [error, setError] = useState<Notice | null>(null);
  const [message, setMessage] = useState("");
  const close = () => {
    job.current?.abort();
    dismiss();
  };
  const review = (type: PanelType) => {
    close();
    useWorkspace.getState().openPanel(type, { invokerId: "open-export" });
  };

  useLayoutEffect(() => {
    const el = dialog.current!;
    const trigger = document.getElementById(advanced ? "plan-export" : "open-export");
    const place = () => {
      const anchor = trigger?.getBoundingClientRect();
      const left = Math.min((anchor?.right ?? window.innerWidth) - el.offsetWidth, window.innerWidth - el.offsetWidth - 8);
      const top = Math.min((anchor?.bottom ?? 0) + 7, window.innerHeight - el.offsetHeight - 8);
      el.style.left = Math.max(8, left) + "px";
      el.style.top = Math.max(8, top) + "px";
    };
    el.showModal();
    place();
    const observer = new ResizeObserver(place);
    observer.observe(el);
    window.addEventListener("resize", place);
    const initial = el.querySelector<HTMLElement>("#walk-bundle:enabled") ?? document.getElementById("walk-title");
    initial?.focus({ preventScroll: true });
    return () => {
      job.current?.abort();
      observer.disconnect();
      window.removeEventListener("resize", place);
      el.close();
      trigger?.focus({ preventScroll: true });
    };
  }, [advanced]);

  // A quick edit may still be saving when Export opens. Move to the primary
  // action only if the operator hasn't already moved focus elsewhere.
  useLayoutEffect(() => {
    if (available && document.activeElement?.id === "walk-title") {
      document.getElementById("walk-bundle")?.focus({ preventScroll: true });
    }
  }, [available]);

  async function run(format: WalkFormat) {
    const base = useBlueprint.getState();
    if (job.current || !base.branchId || !ready(base) || (base.graphVersion >= 3) !== advanced) return;
    const ticket = new AbortController();
    job.current = ticket;
    let moved = false;
    const stop = useBlueprint.subscribe((next) => { if (!sameRevision(base, next)) moved = true; });
    function check() {
      if (ticket.signal.aborted || !dialog.current?.open || moved || !sameRevision(base, useBlueprint.getState()) ||
          useWorkspace.getState().panel) throw changed();
    }
    setBusy(format);
    setError(null);
    setMessage("Checking sharing…");
    document.getElementById("walk-close")?.focus({ preventScroll: true });
    try {
      check();
      const approved = await prepareWalk(base.branchId, base.rev, format, advanced ? 2 : 1);
      if (advanced && approved.snapshot.current.graph.schema_version !== base.graphVersion) throw changed();
      check();
      setMessage("Building locally…");
      const result = await render(approved.snapshot, format);
      check();
      // One ticket, one final authorization, one synchronous download. Do not
      // even create a blob URL if the server, UI or active revision changed.
      setMessage("Confirming permission…");
      await releaseWalk(base.branchId, base.rev, format, approved);
      check();
      if (!(Date.parse(approved.expires_at) > Date.now())) throw new ApiError(409, "export_expired", "Expired.");
      save(result);
      setMessage("Download started · " + result.file);
    } catch (issue) {
      if (!ticket.signal.aborted) {
        setError(notice(issue));
        setMessage("");
      }
    } finally {
      stop();
      if (!ticket.signal.aborted) setBusy(null);
      job.current = null;
    }
  }

  return createPortal(
    <dialog id="walk-export" ref={dialog} aria-labelledby="walk-title"
      onCancel={(event) => { event.preventDefault(); close(); }}
      onKeyDown={(event) => event.stopPropagation()}
      onClick={(event) => { if (event.target === event.currentTarget) close(); }}>
      <div className="walk-body">
        <h2 id="walk-title" tabIndex={-1}>{advanced ? "Export saved route" : "Export saved blueprint"}</h2>
        <div className="walk-files" aria-busy={!!busy}>
          {choices.map((item) => (
            <button key={item.id} type="button" id={"walk-" + item.id}
              disabled={!!busy || !available} onClick={() => void run(item.format)}>
              <svg width="21" height="21" aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor"
                strokeWidth="1.6" strokeLinejoin="round" strokeLinecap="round"><path d={item.path} /></svg>
              <span><b>{item.title}</b><small>{advanced && item.format === "battle_card" ? "Outcomes, resource use and first stop" : item.note}</small></span>
              <span className="walk-kind">{busy === item.format ? "…" : item.type}</span>
            </button>
          ))}
        </div>
        {error ? <div id="walk-error" role="alert">
          {advanced && error.targets ? "Sharing is blocked. Review the " +
            error.targets.map(id => destinations[id].label.toLowerCase()).join(", ") + " in the original workspace." : error.message}
          {!advanced && error.targets && <div>{error.targets.map((id) => (
            <button key={id} type="button" data-walk-target={id}
              onClick={() => review(destinations[id].panel)}>{destinations[id].label}</button>
          ))}</div>}
        </div> : <p role="status">{message || (available ? "Sharing is checked before each download." : "Finish saving and resolve any errors first.")}</p>}
        <footer>
          {advanced ? <span className="walk-kind">Modeled outcomes only</span> :
            <button id="walk-details" type="button" disabled={!!busy} onClick={() => review("export")}>Sharing &amp; more formats</button>}
          <button id="walk-close" type="button" onClick={close}>{busy ? "Cancel" : "Close"}</button>
        </footer>
      </div>
    </dialog>, document.body,
  );
}
