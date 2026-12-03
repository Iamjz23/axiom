/**
 * Revision history for the selected object, with undo scoped to what the writer
 * can actually invert.
 *
 * Why the scope is narrow and visible: `undo_command` restores prior *content* at
 * a new revision, and the writer refuses to touch layout and does not restore
 * placement for `move_outline`. Offering undo for those would report success and
 * change nothing — the exact class of lie this wave exists to remove. So a
 * placement or layout revision is listed with the reason it cannot be undone,
 * instead of a button that quietly does nothing.
 */
import { useCallback, useEffect, useState } from "react";
import type { AppState } from "../routes/app";
import { errorText } from "../routes/app";

/**
 * Reasons the writer records that are genuinely invertible: create, edit and
 * connect. The vocabulary is the writer's, not an invented one — `create`,
 * `edit` and `connect` do not appear in `object_versions.reason`.
 *
 * Deliberately absent:
 * - `move_outline` — undo restores content but not placement, so the button
 *   would report success and change nothing.
 * - `set_layout` — device-specific, and `_undo` skips layout entirely.
 * - `accept_proposal`, `propose_revision` — proposal state, not object content.
 */
const UNDOABLE_REASONS = new Set([
  "create_node",
  "create_edge",
  "edit_node",
  "edit_edge",
  "connect_nodes",
  "undo_restore",
]);

export type HistoryEntry = {
  object_id: string;
  branch_id: string;
  revision: number;
  object_kind: string;
  title: string | null;
  epistemic_status: string | null;
  actor_kind: string;
  actor_id: string;
  origin: string;
  reason: string | null;
  seq: number;
  command_id: string | null;
  recorded_at: string;
};

export type HistoryProps = {
  state: AppState;
  notebookId: string;
  branchId: string;
  nodeId: string;
  onMutated: () => void | Promise<void>;
  /** Injected in tests; defaults to the live client. */
  load?: (notebookId: string, nodeId: string) => Promise<HistoryEntry[]>;
};

function whyNotUndoable(entry: HistoryEntry): string | null {
  if (!entry.command_id) return "This revision has no command to undo.";
  if (entry.object_kind !== "node") return "Only object revisions can be undone here.";
  if (entry.reason === "move_outline") {
    return "Placement changes are not reversible here: undo restores content, not position.";
  }
  if (entry.reason === "set_layout") return "Layout is device-specific and not undoable.";
  if (entry.reason && !UNDOABLE_REASONS.has(entry.reason)) {
    return `“${entry.reason}” is not an invertible change.`;
  }
  return null;
}

export function History(props: HistoryProps) {
  const [entries, setEntries] = useState<HistoryEntry[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const items = props.load
        ? await props.load(props.notebookId, props.nodeId)
        : ((await props.state.client.history(props.notebookId, {
            branch: props.branchId,
            node: props.nodeId,
          })).items as HistoryEntry[]);
      setEntries(items);
    } catch (err) {
      setError(errorText(err));
    } finally {
      setLoading(false);
    }
  }, [props]);

  useEffect(() => {
    void load();
  }, [load, props.nodeId]);

  async function undo(entry: HistoryEntry) {
    if (!entry.command_id) return;
    setBusy(entry.command_id);
    setError(null);
    setMessage(null);
    try {
      await props.state.client.command(props.notebookId, {
        schema_version: 1,
        command_id: crypto.randomUUID(),
        branch_id: props.branchId,
        operations: [{ kind: "undo_command", target_command_id: entry.command_id }],
      });
      // Undo is a new revision, so the list is refetched rather than spliced.
      setMessage(`Undone as a new revision. Revision ${entry.revision} is still in history.`);
      await load();
      await props.onMutated();
    } catch (err) {
      // The writer refuses when a later edit moved the object; say so plainly.
      setError(
        /later edit|undo_conflict|fork/i.test(errorText(err))
          ? "A later edit moved this object, so it cannot be undone. Keep both revisions by forking the branch instead."
          : errorText(err),
      );
    } finally {
      setBusy(null);
    }
  }

  return (
    <section className="history" aria-label="Revision history">
      <h3>History</h3>
      {loading && <p className="small muted">Loading revisions…</p>}
      {error && <p className="banner danger" role="alert">{error}</p>}
      {message && <p className="banner info" role="status">{message}</p>}
      {!loading && entries.length === 0 && !error && (
        <p className="small muted">No revisions recorded for this object yet.</p>
      )}
      <ol className="history-list">
        {entries.map((entry) => {
          const blocked = whyNotUndoable(entry);
          return (
            <li key={`${entry.revision}-${entry.seq}`} className="history-row">
              <div className="history-meta">
                <span className="tag">{entry.reason ?? "change"}</span>
                <span className="small muted">
                  revision {entry.revision} · {entry.actor_kind} · seq {entry.seq}
                </span>
              </div>
              {entry.title && <p className="small">{entry.title}</p>}
              {blocked ? (
                <p className="small muted">{blocked}</p>
              ) : (
                <button
                  type="button"
                  className="quiet small"
                  disabled={busy !== null}
                  onClick={() => void undo(entry)}
                >
                  {busy === entry.command_id ? "Undoing…" : "Undo this change"}
                </button>
              )}
            </li>
          );
        })}
      </ol>
    </section>
  );
}
