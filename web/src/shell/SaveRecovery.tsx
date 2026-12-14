import { useRef, useState } from "react";
import { useBlueprint } from "../state/blueprint";
import "../styles/recovery.css";

/** A failed transport isn't a negative receipt. Only a confirmed revision
 * conflict can lead to replacement, and only for the revision shown here. */
export function SaveRecovery() {
  const state = useBlueprint(s => s.saveState);
  const branch = useBlueprint(s => s.branchId);
  const base = useBlueprint(s => s.rev);
  const saved = useBlueprint(s => s.conflictRev);
  const uncertain = useBlueprint(s => s.saveUnconfirmed);
  const protectedRoot = useBlueprint(s => s.branchId === s.practiceBranchId || s.branchId === s.groundTruthBranchId);
  const blocked = useBlueprint(s => !!s.whatIf || !!s.deletingBranchId);
  const forkOnly = useBlueprint(s => !!s.saveError?.includes("Fork this branch"));
  const [confirmation, setConfirmation] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  const [reloadFailed, setReloadFailed] = useState(false);
  const cancelRef = useRef<HTMLButtonElement>(null);
  const keepRef = useRef<HTMLButtonElement>(null);
  const conflict = state === "conflict";
  const canReplace = conflict && !uncertain && !protectedRoot && !blocked &&
    Number.isSafeInteger(saved) && saved != null && saved > base;
  const confirming = canReplace && confirmation === saved;
  if (state === "saving" && uncertain) return <div className="save-banner" id="save-recovery" role="status">
    Checking the same save. Keep this tab open.
  </div>;
  if (!branch || (!conflict && state !== "error")) return null;

  function cancel() {
    setConfirmation(null);
    requestAnimationFrame(() => keepRef.current?.focus());
  }
  async function resolve(action: "retry" | "reload" | "replace") {
    const live = useBlueprint.getState();
    if (busy || blocked || live.branchId !== branch || live.rev !== base || live.saveState !== state ||
        live.conflictRev !== saved || live.saveUnconfirmed !== uncertain ||
        (action === "replace" && !confirming)) return;
    setBusy(true);
    setReloadFailed(false);
    setConfirmation(null);
    try {
      if (action === "reload") {
        await live.reloadSaved();
        if (useBlueprint.getState().saveState !== "saved") setReloadFailed(true);
      } else if (action === "replace") await live.retrySave("replace");
      else await live.retrySave();
    } catch {
      // The store keeps the draft and its receipt. Never render raw server text.
      if (action === "reload") setReloadFailed(true);
    } finally {
      setBusy(false);
      requestAnimationFrame(() => {
        const now = useBlueprint.getState();
        if (now.branchId !== branch) return;
        if (now.saveState === "saved") document.getElementById("board")?.focus({preventScroll:true});
        else document.getElementById("save-recovery")?.focus();
      });
    }
  }
  const heading = confirming ? "Replace the newer version?" : protectedRoot ? "This original is locked." :
    conflict ? (canReplace ? "Another version was saved." : "Check the saved version.") : uncertain ? "Save unconfirmed." : "Draft not saved.";
  const detail = confirming
    ? "Your draft will replace the changes in revision " + saved + ". They won’t be merged."
    : protectedRoot ? "Keep this tab open to review your draft. Reloading discards it."
    : conflict && canReplace ? "Your draft started at revision " + base + ". The saved version is revision " + saved + "."
    : conflict ? "The saved revision couldn’t be confirmed. Your draft is still here."
    : uncertain ? "Last confirmed: revision " + base + ". The save may have gone through. Keep this tab open."
    : forkOnly ? "Fork this branch before adding a split. Reload to return to the original."
    : "Your changes are still here. Keep this tab open until you save.";
  return <section className="save-banner" id="save-recovery" tabIndex={-1} aria-label="Save recovery"
    aria-busy={busy} onKeyDown={event => {
      if (event.key !== "Escape" || !confirming) return;
      event.preventDefault();
      event.stopPropagation();
      cancel();
    }}>
    <div role="alert">
      <strong>{heading}</strong>{" "}{detail}
      {reloadFailed && <b> Could not reload. Your draft hasn’t been discarded.</b>}
      {!confirming && <small> Switching projects and sharing are paused.</small>}
    </div>
    <div className="recovery-actions">
      {confirming ? <>
        <button type="button" id="cancel-replace" ref={cancelRef} onClick={cancel}>Cancel</button>
        <button type="button" id="replace-revision" onClick={() => void resolve("replace")}>Replace revision {saved}</button>
      </> : <>
        {canReplace ? <button type="button" id="retry-save" ref={keepRef} disabled={busy}
          onClick={() => {
            setConfirmation(saved);
            requestAnimationFrame(() => cancelRef.current?.focus());
          }}>Keep my draft</button>
          : !conflict && !protectedRoot && !forkOnly && <button type="button" id="retry-save" disabled={busy || blocked}
            onClick={() => void resolve("retry")}>{uncertain ? "Retry same save" : "Retry save"}</button>}
        <button type="button" id="reload-saved" disabled={busy || blocked}
          onClick={() => void resolve("reload")}>Discard draft and reload</button>
      </>}
    </div>
  </section>;
}
