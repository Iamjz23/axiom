/**
 * Human authoring of the notebook: add a note, rename or reword one, and connect
 * two objects with a typed relationship.
 *
 * Everything here goes through the same command writer as a model proposal, so a
 * human edit is a normal revision with an author and a reason — not a privileged
 * path. Nothing is written optimistically: the caller reloads from committed
 * state, so what is on screen is what the server accepted.
 */
import { useCallback, useEffect, useRef, useState } from "react";
import type { BranchModel } from "../sync/model";
import type { Node } from "../api/generated";
import { drafts, type DraftStore } from "../sync/draft_cache";
import { classifyFailure, type Outbox } from "../sync/outbox";
import type { ConflictIntent } from "../sync/conflict_sheet";

const RELATIONS = [
  "depends_on", "causes", "constrains", "pays", "supplies",
  "supports", "contradicts", "alternative_to", "derived_from", "calculates",
] as const;
// Containment is deliberately absent: the writer owns the tree, so nesting goes
// through move_outline (which can prove acyclicity) rather than a typed edge.

export type NodeEditorProps = {
  branch: BranchModel;
  node: Node | null;
  onAdd: (title: string, parentId: string | null) => Promise<void>;
  onEdit: (nodeId: string, patch: { title?: string; body?: string }) => Promise<boolean>;
  onConnect: (fromId: string, toId: string, relation: string) => Promise<void>;
  /** Needed to key a persisted draft per account; see draft_cache.ts. */
  notebookId: string;
  userId: string;
  /** Injectable for tests; defaults to the app-wide store. */
  draftStore?: DraftStore;
  /** Queued writes that have not reached the server; injectable for tests. */
  outbox?: Outbox;
  /** The branch a new command belongs to. */
  branchId: string;
  /** The command writer, so the editor can queue or send a save itself. */
  sendCommand?: (body: {
    command_id: string;
    branch_id: string;
    operations: unknown[];
  }) => Promise<void>;
  /** Called after a queued write finally lands, so the view reloads. */
  onCommitted?: () => void | Promise<void>;
  /**
   * Raised instead of a dead-end error string when a save is refused because the
   * object moved. The caller opens the conflict sheet, because resolving needs
   * the whole notebook (a fork, a reload), not just this form.
   */
  onConflict?: (conflict: ConflictIntent) => void;
  /** The notebook sequence, needed as the base of a fork from a conflict. */
  notebookSeq?: number;
  /** Lets a blocked edit for another object be brought into view and resolved. */
  onSelectNode?: (nodeId: string) => void;
};

/** The machine-readable reason a send failed, for a queue entry's record. */
function refusalReason(err: unknown): string {
  const code = (err as { code?: string })?.code;
  if (code) return code;
  const status = (err as { status?: number })?.status;
  return status === 409 ? "revision_conflict" : `http_${status ?? "unknown"}`;
}

export function NodeEditor(props: NodeEditorProps) {
  const { branch, node } = props;
  const draftStore = props.draftStore ?? drafts;
  const [adding, setAdding] = useState(false);
  const [draftTitle, setDraftTitle] = useState("");
  const [editing, setEditing] = useState(false);
  const [title, setTitle] = useState(node?.title ?? "");
  const [body, setBody] = useState(node?.body ?? "");
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [targetId, setTargetId] = useState("");
  const [relation, setRelation] = useState<string>("depends_on");
  const titleRef = useRef<HTMLInputElement>(null);
  const [remoteChange, setRemoteChange] = useState(false);
  const [queued, setQueued] = useState(false);
  /** Bumped on every deferred attempt, so the backoff timer reschedules itself. */
  const [retries, setRetries] = useState(0);
  /** Shown when the browser refused to store the draft or the queue. */
  const [storageWarning, setStorageWarning] = useState<string | null>(null);

  // Durability is a property the store knows and the form does not. Subscribing
  // rather than sampling matters: the first failed write can happen on the very
  // keystroke that fills the quota, after this component has rendered.
  useEffect(() => {
    const unsubscribe = draftStore.onPersistenceChange((state) => {
      if (state.durable) setStorageWarning(null);
      else if (state.problem) setStorageWarning(state.problem.message);
    });
    const initial = draftStore.persistence();
    if (!initial.durable && initial.problem) setStorageWarning(initial.problem.message);
    return unsubscribe;
  }, [draftStore]);

  useEffect(() => {
    if (!props.outbox) return;
    const unsubscribe = props.outbox.onPersistenceChange((state) => {
      if (state.problem) setStorageWarning(state.problem.message);
      else setStorageWarning(null);
    });
    return unsubscribe;
  }, [props.outbox]);

  /**
   * Selecting a different object must not leave the previous object's text in the
   * form, so the fields resync — but only when nothing is being edited. An
   * incoming revision from another device must never overwrite in-progress typing
   * or close the form: that would destroy the person's only copy of their work.
   * Instead they are told the object moved and can choose what to do.
   */
  const dirty = editing || adding;
  useEffect(() => {
    if (dirty) return;
    setTitle(node?.title ?? "");
    setBody(node?.body ?? "");
    setError(null);
  }, [node?.node_id, node?.title, node?.body, dirty]);

  // A different object always starts clean and closed, even if we were mid-edit.
  const lastNodeId = useRef(node?.node_id);
  useEffect(() => {
    if (lastNodeId.current === node?.node_id) return;
    lastNodeId.current = node?.node_id;
    setEditing(false);
    setRemoteChange(false);
    setTitle(node?.title ?? "");
    setBody(node?.body ?? "");
    setError(null);
  }, [node?.node_id, node?.title, node?.body]);

  /**
   * Restore an unsaved draft when an object is selected. A draft nobody can see
   * is the same as no draft, so the form opens itself when text was recovered —
   * otherwise a reload would leave the text stranded in storage.
   */
  const scope = node
    ? { userId: props.userId, notebookId: props.notebookId, nodeId: node.node_id }
    : null;
  const scopeKey = scope ? `${scope.userId}:${scope.notebookId}:${scope.nodeId}` : "";
  const restoredFor = useRef<string>("");
  useEffect(() => {
    if (!node || !scope || restoredFor.current === scopeKey) return;
    const draft = draftStore.read(scope);
    if (draft === null || draft === "" || draft === body) {
      restoredFor.current = scopeKey;
      return;
    }
    restoredFor.current = scopeKey;
    setEditing(true);
    setBody(draft);
    setError(null);
  }, [scopeKey, node, scope, body]);

  /** Keep the stored draft current; cleared only when a save is acknowledged. */
  useEffect(() => {
    if (!scope) return;
    if (!editing) return;
    draftStore.write(scope, body);
  }, [scope, scopeKey, editing, body]);

  // Flag a revision that arrived while typing, so the person is never silently
  // working against text that has already changed underneath them.
  const seenRevision = useRef(node?.revision);
  useEffect(() => {
    if (node && seenRevision.current !== undefined && node.revision > seenRevision.current && dirty) {
      setRemoteChange(true);
    }
    seenRevision.current = node?.revision;
  }, [node, dirty]);

  useEffect(() => {
    if (adding) titleRef.current?.focus();
  }, [adding]);

  const others = Object.values(branch.nodes)
    .filter((n) => n.node_id !== node?.node_id)
    .sort((a, b) => a.title.localeCompare(b.title));

  async function submitAdd(event: React.FormEvent) {
    event.preventDefault();
    const trimmed = draftTitle.trim();
    if (!trimmed) {
      titleRef.current?.focus();
      return;
    }
    setSaving(true);
    setError(null);
    try {
      await props.onAdd(trimmed, node?.node_id ?? null);
      setDraftTitle("");
      setAdding(false);
    } catch {
      setError("The note was not saved. Check the connection and try again.");
    } finally {
      setSaving(false);
    }
  }

  async function submitEdit(event: React.FormEvent) {
    event.preventDefault();
    if (!node) return;
    setSaving(true);
    setError(null);
    try {
      const ok = await props.onEdit(node.node_id, { title, body });
      if (ok) {
        setEditing(false);
        // Only an acknowledged commit clears the stored draft. A refusal or a
        // dropped connection keeps it, because that copy is the only one left.
        if (scope) draftStore.clear(scope);
      } else {
        setError("The object changed elsewhere. Your text is kept — reload and reapply it.");
      }
    } finally {
      setSaving(false);
    }
  }

  /**
   * Save through the queue when the write cannot reach the server.
   *
   * The command id is minted once, here, and stored with the entry — a retry
   * reuses it so the writer's idempotency check collapses the duplicate instead
   * of applying the edit twice.
   */
  async function submitQueued(event: React.FormEvent) {
    event.preventDefault();
    if (!node || !scope || !props.sendCommand || !props.outbox) return;
    const commandId = crypto.randomUUID();
    const operations = [{
      kind: "edit_node",
      node_id: node.node_id,
      expected_revision: node.revision,
      patch: { title: title.trim(), body },
    }];

    setSaving(true);
    setError(null);
    try {
      // Try once inline: an online save should not feel queued.
      await props.sendCommand({ command_id: commandId, branch_id: props.branchId, operations });
      setEditing(false);
      draftStore.clear(scope);
      await props.onCommitted?.();
    } catch (err) {
      const failure = classifyFailure(err);
      // A stale precondition is a choice, not an error string. The queue never
      // holds it: replaying an edit whose revision moved is guaranteed to fail,
      // and refreshing the revision silently would overwrite the other edit.
      if (failure === "conflict" && props.onConflict) {
        submitConflict(node, title.trim(), body, err);
        return;
      }
      // A payload refusal is final: surfacing it is honest, queueing it is not.
      if (failure === "refused") {
        setError("The object changed elsewhere. Your text is kept — reload and reapply it.");
        return;
      }
      // Offline or a dropped request: keep the work and be explicit about it.
      const queuedEntry = props.outbox.enqueue({
        command_id: commandId,
        notebook_id: props.notebookId,
        branch_id: props.branchId,
        node_id: node.node_id,
        expected_revision: node.revision,
        operations,
        label: title.trim() || node.title,
        text: body,
        base_title: node.title,
        base_body: node.body,
      });
      if (failure === "deferred") props.outbox.defer(queuedEntry.command_id, "offline");
      setQueued(true);
      setError(null);
    } finally {
      setSaving(false);
    }
  }

  /** Hand the live disagreement to the sheet, with the revision it must respect. */
  function submitConflict(node: Node, nextTitle: string, nextBody: string, err: unknown) {
    const reported = (err as { currentRevision?: number } | null)?.currentRevision;
    props.onConflict?.({
      nodeId: node.node_id,
      label: nextTitle || node.title,
      base: { title: node.title, body: node.body, revision: node.revision },
      mine: { title: nextTitle, body: nextBody, revision: node.revision + 1 },
      notebookSeq: props.notebookSeq ?? 0,
      ...(typeof reported === "number" ? { serverRevision: reported } : {}),
    });
  }

  /**
   * Drain one queued write. Called on reconnect and when this editor mounts.
   *
   * Destructured dependencies, not `props`: the parent passes a fresh object
   * every render, so `[props]` made this callback new every render, which made
   * the mounting effect re-run every render. That is harmless while the queue is
   * empty and a busy loop while it is not — the deferral path writes to the queue
   * and re-renders, so an offline retry would spin. The stable deps are what let
   * the effect run once per mount, as its comment claims.
   */
  const drain = useCallback(async () => {
    const { outbox, sendCommand, userId, onCommitted, onConflict,
            onSelectNode, notebookSeq } = props;
    if (!outbox || !sendCommand) return;
    const entry = outbox.next();
    if (!entry) return;
    try {
      await sendCommand({
        command_id: entry.command_id,
        branch_id: entry.branch_id,
        operations: entry.operations,
      });
      outbox.remove(entry.command_id);
      draftStore.clear({ userId, notebookId: entry.notebook_id, nodeId: entry.node_id });
      setQueued(false);
      await onCommitted?.();
    } catch (err) {
      const failure = classifyFailure(err);
      if (failure === "conflict") {
        // The precondition moved. The entry is KEPT, as a conflict: replaying it
        // unchanged can never succeed and silently refreshing the revision would
        // overwrite the other edit. The person now chooses what happens to it.
        outbox.block(entry.command_id, refusalReason(err), "conflict");
        setQueued(false);
        const patch = (entry.operations[0] as
          | { patch?: { title?: string; body?: string } }
          | undefined)?.patch;
        onConflict?.({
          nodeId: entry.node_id,
          label: entry.label,
          // The text this entry started from, carried with it. Using the live
          // prop here would be wrong once the user moved on to another object:
          // it would merge their queued words against an unrelated body.
          base: {
            title: entry.base_title ?? entry.label,
            body: entry.base_body ?? "",
            revision: entry.expected_revision,
          },
          mine: {
            title: patch?.title ?? entry.label,
            body: patch?.body ?? entry.text,
            revision: entry.expected_revision + 1,
          },
          notebookSeq: notebookSeq ?? 0,
          queuedCommandId: entry.command_id,
        });
        onSelectNode?.(entry.node_id);
        return;
      }
      if (failure === "refused") {
        // A payload refusal is final for this entry: keep the text, stop
        // retrying, and let the person read why. Never silently dropped.
        outbox.block(entry.command_id, refusalReason(err), "refused");
        setQueued(false);
        return;
      }
      // Deferred: the server never answered. Keep it pending and count the try;
      // `retries` reschedules the backoff timer rather than relying on a render
      // that may never come.
      outbox.defer(entry.command_id, refusalReason(err));
      setQueued(true);
      setRetries((count) => count + 1);
    }
  }, [draftStore, props.outbox, props.sendCommand, props.userId, props.notebookId,
      props.onCommitted, props.onConflict, props.onSelectNode, props.notebookSeq]);

  useEffect(() => {
    const onOnline = () => void drain();
    window.addEventListener("online", onOnline);
    // A queue left by a previous page load drains as soon as this one mounts.
    void drain();
    return () => window.removeEventListener("online", onOnline);
  }, [drain]);

  /**
   * Retry a deferred entry without a reload, and without a spin.
   *
   * The `online` event covers reconnection, but not a server that was briefly
   * 5xx while the browser stayed connected. A single timer with exponential
   * backoff covers that case; `retries` is what schedules the next one, because
   * the queue is a mutable object with no subscription of its own. Nothing runs
   * while the queue is empty, so an idle editor has no timers.
   */
  useEffect(() => {
    const pending = props.outbox?.list().find((entry) => entry.state === "pending");
    if (!pending) return;
    const delay = Math.min(30_000, 1_000 * 2 ** Math.min(pending.attempts, 4));
    const timer = window.setTimeout(() => void drain(), delay);
    return () => window.clearTimeout(timer);
  }, [drain, props.outbox, retries]);

  async function submitConnect(event: React.FormEvent) {
    event.preventDefault();
    if (!node || !targetId) return;
    setSaving(true);
    setError(null);
    try {
      await props.onConnect(node.node_id, targetId, relation);
      setTargetId("");
    } catch {
      setError("The relationship was not saved.");
    } finally {
      setSaving(false);
    }
  }

  return (
    <section className="node-editor" aria-label="Edit the notebook">
      <div className="editor-actions">
        <button
          type="button"
          className="quiet small"
          onClick={() => setAdding((v) => !v)}
          aria-expanded={adding}
        >
          {adding ? "Cancel" : "Add note"}
        </button>
        {node && (
          <button
            type="button"
            className="quiet small"
            onClick={() => setEditing((v) => !v)}
            aria-expanded={editing}
          >
            {editing ? "Cancel edit" : "Edit object"}
          </button>
        )}
      </div>

      {adding && (
        <form className="editor-form" onSubmit={submitAdd}>
          <label className="field" htmlFor="node-editor-new-title">
            <span>
              Note title{node ? ` — nested under “${node.title}”` : " — top level"}
            </span>
            <input
              id="node-editor-new-title"
              ref={titleRef}
              type="text"
              value={draftTitle}
              maxLength={240}
              onChange={(event) => setDraftTitle(event.target.value)}
              placeholder="Who decides a packet is complete?"
            />
          </label>
          <div className="row">
            <button className="primary" type="submit" disabled={saving || !draftTitle.trim()}>
              {saving ? "Saving…" : "Add"}
            </button>
          </div>
        </form>
      )}

      {editing && node && (
        <form className="editor-form" onSubmit={props.sendCommand ? submitQueued : submitEdit}>
          <label className="field" htmlFor="node-editor-title">
            <span>Title</span>
            <input
              id="node-editor-title"
              type="text"
              value={title}
              maxLength={240}
              onChange={(event) => setTitle(event.target.value)}
            />
          </label>
          <label className="field" htmlFor="node-editor-body">
            <span>Body</span>
            <textarea
              id="node-editor-body"
              rows={4}
              value={body}
              maxLength={24000}
              onChange={(event) => setBody(event.target.value)}
            />
          </label>
          {storageWarning && (
            // A live region without role="status": the editor already owns the one
            // status region for "changed elsewhere", and two of them make both
            // ambiguous to a screen reader (and to getByRole in tests).
            <p className="banner info" aria-live="polite" data-testid="storage-warning">
              {storageWarning} Keep this tab open until it is saved.
            </p>
          )}
          {queued && (
            <p className="banner info" role="status">
              Waiting to save: this device is offline. Your text is kept and will be
              sent automatically when the connection returns.
            </p>
          )}
          {remoteChange && (
            <p className="banner info" role="status">
              This object changed elsewhere while you were editing. Your text is kept —
              save to replace it, or close and reopen to see theirs.
            </p>
          )}
          <div className="row">
            <button className="primary" type="submit" disabled={saving || !title.trim()}>
              {saving ? "Saving…" : queued ? "Queued" : "Save changes"}
            </button>
          </div>
          <p className="small muted">
            Saving creates a new revision. If this object changed on another device, the
            save is refused instead of overwriting that work.
          </p>
        </form>
      )}

      {node && others.length > 0 && (
        <form className="editor-form" onSubmit={submitConnect}>
          <p className="small muted">Connect this object to another</p>
          <div className="row">
            <label className="field" htmlFor="node-editor-relation">
              <span>Relationship</span>
              <select
                id="node-editor-relation"
                value={relation}
                onChange={(event) => setRelation(event.target.value)}
              >
                {RELATIONS.map((r) => (
                  <option key={r} value={r}>
                    {r.replace(/_/g, " ")}
                  </option>
                ))}
              </select>
            </label>
            <label className="field" htmlFor="node-editor-target">
              <span>Target</span>
              <select
                id="node-editor-target"
                value={targetId}
                onChange={(event) => setTargetId(event.target.value)}
              >
                <option value="">Choose an object…</option>
                {others.map((n) => (
                  <option key={n.node_id} value={n.node_id}>
                    {n.title}
                  </option>
                ))}
              </select>
            </label>
          </div>
          <p className="small muted">
            Direction: this object → {relation.replace(/_/g, " ")} → target.
          </p>
          <div className="row">
            <button className="primary" type="submit" disabled={saving || !targetId}>
              {saving ? "Saving…" : "Connect"}
            </button>
          </div>
        </form>
      )}

      {error && (
        <p className="banner danger" role="alert">
          {error}
        </p>
      )}
    </section>
  );
}
