import { useLayoutEffect, useRef, useState } from "react";
import { sourceDigest } from "../api/caseIntake";
import { api, type ActionResult } from "../api/client";
import type { DraftCitation, DraftPayload, DraftStep } from "../domain/hydrate";
import {
  prepareChallenge,
  prepareDeconstruct,
  prepareRewire,
  type GraphSnapshot,
  type RewirePayload,
} from "../domain/prepareCandidate";
import { toGraphPayload } from "../domain/snapshot";
import type { BoardNode } from "../domain/types";
import { operatorById } from "../domain/operators";
import { useBlueprint } from "../state/blueprint";
import { useWorkspace } from "../state/workspace";
import { AuditForm, StressForm, TeachForm } from "./ScrutinyForms";
import type { StudioTarget } from "../domain/studioTarget";
import { StudioTargetReview } from "./StudioTargetReview";

const LENS_MODE = { business: "business", role: "career", workflow: "workflow" } as const;

type Tab = "deconstruct" | "challenge" | "rewire" | "audit" | "stress" | "teach-defend";

/**
 * T14/T15: every preview has an origin, a revision and a warning list.
 *
 * The preview is frozen: the graph and the parent revision are captured when it
 * is produced, the complete candidate is built from that frozen graph, and one
 * transactional fork at that revision either accepts all of it or nothing.
 */
export function ActionPanel({ onClose, initialTarget, onTargetAccepted }: {
  onClose: () => void;
  initialTarget?: StudioTarget | null;
  onTargetAccepted?: () => void;
}) {
  return initialTarget
    ? <StudioTargetReview key={initialTarget.branchId} target={initialTarget} onClose={onClose}
        onAccepted={onTargetAccepted ?? onClose} />
    : <BoardActions onClose={onClose} />;
}

type Passage = {
  sourceId: string;
  digest: string;
  start: number;
  end: number;
  quote: string;
  truncated: boolean;
};

function matchesBookmark(node: BoardNode | undefined, passage: Passage) {
  const d = node?.data;
  return d?.family === "evidence" && d.sourceId === passage.sourceId &&
    d.sourceSha256 === passage.digest && d.sourceStart === passage.start &&
    d.sourceEnd === passage.end && d.quote === passage.quote;
}

function BoardActions({ onClose }: { onClose: () => void }) {
  const blueprintId = useBlueprint((state) => state.blueprintId);
  const branchId = useBlueprint((state) => state.branchId);
  const sources = useBlueprint((state) => state.sources);
  const nodes = useBlueprint((state) => state.nodes);
  const lens = useBlueprint((state) => state.lens);
  const forkPrepared = useBlueprint((state) => state.forkPrepared);

  const [rewireOption, setRewireOption] = useState<"default" | "incumbent_responds" | "borrow_mechanism">("default");
  const [tab, setTab] = useState<Tab>("deconstruct");
  const [topic, setTopic] = useState("");
  const [result, setResult] = useState<ActionResult | null>(null);
  const [frozen, setFrozen] = useState<GraphSnapshot | null>(null);
  const [retain, setRetain] = useState<Record<string, string>>({});
  const [accepted, setAccepted] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [contextId, setContextId] = useState("");
  const rev = useBlueprint((state) => state.rev);
  const saved = useBlueprint((state) => state.saveState === "saved" && !state.saveUnconfirmed &&
    !state.whatIf && !state.deletingBranchId);
  const generation = useRef(0);
  const [passage, setPassage] = useState<Passage | null>(null);
  const [includeContext, setIncludeContext] = useState(false);
  const [spanNodeId, setSpanNodeId] = useState("");
  const abortRef = useRef<AbortController | null>(null);

  // A bookmark is an evidence card with a stored offset pair. It is the only
  // precise way to send a later clause: the opening characters are a fallback,
  // never the default.
  const bookmarks = nodes.filter(
    (node) =>
      node.data.family === "evidence" &&
      Boolean(node.data.sourceId) &&
      typeof node.data.sourceStart === "number" &&
      typeof node.data.sourceEnd === "number",
  );
  const bookmark = bookmarks.find((node) => node.id === spanNodeId);
  const verified = passage && (spanNodeId ? matchesBookmark(bookmark, passage) : passage.sourceId === contextId)
    ? passage : null;
  const contextSpans = verified && (includeContext || spanNodeId)
    ? [{ source_id: verified.sourceId, start: verified.start, end: verified.end }]
    : [];
  const shareableSources = sources.filter((source) => source.share_scope === "shareable");
  const sourceOf = (id: string | undefined) => shareableSources.find((source) => source.id === id);

  // A preview and its opt-in belong to one opening of a particular branch revision.
  // Invalidate pending reads also on unmount and on any permission-list refresh.
  useLayoutEffect(() => {
    setContextId("");
    setSpanNodeId("");
    setIncludeContext(false);
    setPassage(null);
    return () => { generation.current++; };
  }, [blueprintId, branchId, rev, sources, saved]);

  /** The one staleness test: branch, captured revision, and the captured graph. */
  const staleReason = (): string | null => {
    const current = useBlueprint.getState();
    if (!result || !frozen) return "Run the preview first.";
    if (result.branch_id !== current.branchId) {
      return "This preview belongs to another branch. Run it again on this branch.";
    }
    if (result.base_rev !== current.rev) {
      return `This preview was captured at revision ${result.base_rev}; the branch is now at ${current.rev}. Run the preview again.`;
    }
    const now = JSON.stringify(toGraphPayload(current.nodes, current.edges));
    const then = JSON.stringify(toGraphPayload(frozen.nodes, frozen.edges));
    if (now !== then) {
      return "The graph changed after this preview was captured. Run the preview again before accepting.";
    }
    return null;
  };

  const chooseContext = async (sourceId: string, nodeId = "") => {
    const token = ++generation.current;
    setContextId(sourceId);
    setSpanNodeId(nodeId);
    setPassage(null);
    setIncludeContext(false);
    setError(null);
    if (!sourceId && !nodeId) return;
    const current = () => {
      const live = useBlueprint.getState();
      return generation.current === token && live.blueprintId === blueprintId &&
        live.branchId === branchId && live.rev === rev && live.sources === sources;
    };
    const node = bookmarks.find((n) => n.id === nodeId);
    const source = sourceOf(nodeId ? node?.data.sourceId : sourceId);
    const stale = "This source or bookmarked passage no longer matches. Select it again before running.";
    try {
      if (!source) throw new Error(stale);
      const file = await api.readSource(source.id);
      if (!current()) return;
      if (file.id !== source.id || file.source_key !== source.source_key || file.version !== source.version ||
          file.share_scope !== "shareable" || file.sha256 !== source.sha256 ||
          typeof file.text !== "string" || await sourceDigest(file.text) !== source.sha256) throw new Error(stale);
      if (!current()) return;
      const points = Array.from(file.text);
      const start = node?.data.sourceStart ?? 0;
      const end = node?.data.sourceEnd ?? Math.min(200, points.length);
      const candidate: Passage = {
        sourceId: file.id, digest: file.sha256, start, end, quote: points.slice(start, end).join(""),
        truncated: !nodeId && end < points.length,
      };
      if (!Number.isInteger(start) || !Number.isInteger(end) || start < 0 ||
          end > points.length || end - start < 8 || end - start > 12_000 ||
          (nodeId && !matchesBookmark(useBlueprint.getState().nodes.find((n) => n.id === nodeId), candidate))) {
        throw new Error(stale);
      }
      setPassage(candidate);
    } catch {
      if (current()) setError(stale);
    }
  };

  const processTarget = (): string | null => {
    const state = useBlueprint.getState();
    const selected = state.nodes.find((node) => node.id === state.selectedId);
    return selected?.data.family === "process" ? selected.id : null;
  };

  const run = async (
    action: Tab,
    args: Record<string, unknown>,
    targetId: string | null = null,
  ) => {
    if (!blueprintId || !branchId || busy) return;
    const token = generation.current;
    const before = useBlueprint.getState();
    const wantsPassage = !!spanNodeId || includeContext;
    if ((spanNodeId || contextId || includeContext) && !verified) {
      setError("Check this source or bookmarked passage before running.");
      return;
    }
    setError(null);
    setAccepted(null);
    setBusy(true);
    const controller = new AbortController();
    abortRef.current = controller;
    try {
      await useBlueprint.getState().flushSave();
      const state = useBlueprint.getState();
      // Saving may finish on a different revision. Never rebind a consented
      // excerpt (or an action target) to the now-selected branch.
      if (controller.signal.aborted || state.blueprintId !== blueprintId || state.branchId !== branchId ||
          state.saveState !== "saved" || state.whatIf || state.deletingBranchId || state.saveUnconfirmed ||
          before.nodes !== state.nodes || before.edges !== state.edges ||
          (wantsPassage && (token !== generation.current || state.rev !== rev ||
            state.sources !== sources || !verified ||
            (spanNodeId && !matchesBookmark(state.nodes.find((n) => n.id === spanNodeId), verified))))) {
        throw new Error("The branch or passage changed. Review it again before running.");
      }
      const response = await api.runAction(
        action,
        {
          request_id: crypto.randomUUID(),
          blueprint_id: blueprintId,
          branch_id: branchId,
          base_rev: state.rev,
          target_id: targetId,
          source_spans: contextSpans,
          args,
        },
        controller.signal,
      );
      setResult(response);
      setFrozen({
        nodes: state.nodes.map((node) => ({ ...node, data: { ...node.data } })),
        edges: state.edges.map((edge) => ({ ...edge })),
        requestedUnits: state.requestedUnits,
        nextNodeNumber: state.nextNodeNumber,
      });
      setRetain({});
    } catch (problem) {
      if (controller.signal.aborted) {
        setError("Preview cancelled. No branch change was applied; the server request may still settle.");
      } else {
        setError(problem instanceof Error ? problem.message : "The preview did not run.");
      }
    } finally {
      abortRef.current = null;
      setBusy(false);
    }
  };

  const payload = result?.payload as Record<string, unknown> | undefined;
  const draftSteps = (payload?.steps as DraftStep[] | undefined) ?? [];
  const processNodes: BoardNode[] = (frozen?.nodes ?? []).filter(
    (node) => node.data.family === "process",
  );

  /**
   * The default mapping is a title match, and the operator sees it and can
   * change it: a same-titled card is evidence of the same operation, while the
   * same array position proved nothing. New operations always start from null.
   */
  const retainedFor = (step: DraftStep): string => {
    if (retain[step.key] !== undefined) return retain[step.key];
    const normal = (value: string) => value.trim().toLowerCase();
    const used = new Set(Object.values(retain).filter(Boolean));
    const byId = step.retain_id
      ? processNodes.find((node) => node.id === step.retain_id && !used.has(node.id))
      : undefined;
    if (byId) return byId.id;
    // A title is not an id: when two cards share it, refuse to guess rather
    // than continuing the first one and silently editing the neighbour.
    const matches = processNodes.filter(
      (node) => !used.has(node.id) && normal(node.data.title) === normal(step.title),
    );
    return matches.length === 1 ? matches[0].id : "";
  };

  const accept = async (
    build: () => ReturnType<typeof prepareDeconstruct>,
    name: string,
    format: (child: string, summary: string) => string,
  ) => {
    const reason = staleReason();
    if (reason || !result) {
      setError(reason ?? "Run the preview first.");
      return;
    }
    const prepared = build();
    setBusy(true);
    try {
      const child = await forkPrepared({
        name,
        baseRev: result.base_rev,
        nodes: prepared.nodes,
        edges: prepared.edges,
      });
      if (!child) {
        setError(
          "The fork was rejected and no child branch was created. Nothing was applied; reload and run the preview again.",
        );
        return;
      }
      setAccepted(format(child, prepared.summary));
    } finally {
      setBusy(false);
    }
  };

  const acceptDeconstruct = async () =>
    accept(
      () =>
        prepareDeconstruct(frozen as GraphSnapshot, payload as DraftPayload, {
          retain: Object.fromEntries(
            draftSteps
              .map((step) => [step.key, retainedFor(step)] as const)
              .filter(([, id]) => Boolean(id)),
          ),
          sourceTitles: Object.fromEntries(sources.map((source) => [source.id, source.title])),
        }),
      `Deconstruct: ${topic}`,
      (child, summary) =>
        `Accepted on child branch ${child}: ${summary}. One transaction wrote the whole candidate at the captured revision.`,
    );

  const keepQuestion = async () =>
    accept(
      () =>
        prepareChallenge(frozen as GraphSnapshot, {
          target_id: payload?.target_id,
          question: payload?.question,
        }),
      "Challenge: keep question",
      (child, summary) =>
        `Kept question on child branch ${child}: ${summary}. One transaction wrote the whole candidate at the captured revision.`,
    );

  const applyRewire = async () =>
    accept(
      () => prepareRewire(frozen as GraphSnapshot, payload as unknown as RewirePayload),
      `Re-Wire: ${String(payload?.name ?? "preset")}`,
      (child, summary) =>
        `Applied ${summary} on child branch ${child}. One transaction wrote the whole candidate at the captured revision.`,
    );

  const describeEdit = (edit: RewirePayload["edits"][number]): string => {
    if (edit.op === "insert_step") {
      return `${edit.target_id}: insert “${edit.title ?? "review step"}” (${edit.seconds ?? 60}s)`;
    }
    if (edit.op === "set_active_seconds") return `${edit.target_id}: activeSeconds → ${edit.seconds}`;
    if (edit.op === "set_batch_size") return `${edit.target_id}: batch size → ${edit.batch_size}`;
    if (edit.op === "set_unit_cents") {
      return `${edit.target_id}: unit cost → ${edit.unit_cents} cents`;
    }
    if (edit.op === "set_actor") return `${edit.target_id}: actor → ${edit.actor}`;
    return `${edit.target_id}: ${edit.op}`;
  };

  return (
    <div className="drawer" role="dialog" aria-modal="true" aria-label="Action preview" id="action-panel">
      <header className="drawer__head">
        <h2>AI actions</h2>
        {result && <span id="action-origin" className={`chip chip--${result.origin === "template" ? "offline" : "fixture"}`}>{result.origin}</span>}
        <button type="button" className="quiet small" onClick={onClose}>
          Close
        </button>
      </header>
      <section className="drawer__body">
        <div className="segmented" role="group" aria-label="Action">
          <button id="action-deconstruct" type="button" aria-pressed={tab === "deconstruct"} onClick={() => { setTab("deconstruct"); setResult(null); }}>
            Deconstruct
          </button>
          <button id="action-challenge" type="button" aria-pressed={tab === "challenge"} onClick={() => { setTab("challenge"); setResult(null); }}>
            Challenge
          </button>
          <button id="action-rewire" type="button" aria-pressed={tab === "rewire"} onClick={() => { setTab("rewire"); setResult(null); }}>
            Re-Wire
          </button>
          <button id="action-audit" type="button" aria-pressed={tab === "audit"} onClick={() => { setTab("audit"); setResult(null); }}>
            Audit
          </button>
          <button id="action-stress" type="button" aria-pressed={tab === "stress"} onClick={() => { setTab("stress"); setResult(null); }}>
            Stress
          </button>
          <button id="action-teach" type="button" aria-pressed={tab === "teach-defend"} onClick={() => { setTab("teach-defend"); setResult(null); }}>
            Teach/defend
          </button>
        </div>

        <div className="row" id="action-skill-contracts-row">
          <button
            id="action-skill-contracts"
            type="button"
            className="button button--quiet"
            onClick={() =>
              useWorkspace.getState().openPanel("skills", { invokerId: "open-ai" })
            }
          >
            Skill contracts
          </button>
          <span className="hint">
            Eight inspectable contracts: schema, permission scope, outcomes, rubric and named
            tests. This link reads the registry; it runs no action.
          </span>
        </div>

        <div className="action-context">
          {!saved && <p className="hint">Save the current branch before selecting a passage.</p>}
          <label className="mini-field" htmlFor="action-span">
            <span>Bookmarked passage (a stored span, not the opening characters)</span>
            <select
              id="action-span"
              value={spanNodeId}
              disabled={busy || !saved}
              onChange={(event) => void chooseContext("", event.target.value)}
            >
              <option value="">none</option>
              {bookmarks.map((node) => (
                <option key={node.id} value={node.id}>
                  {node.data.title} · [{node.data.sourceStart}–{node.data.sourceEnd}]
                  {node.data.sourceSha256 ? ` · v${node.data.sourceSha256.slice(0, 8)}` : ""}
                </option>
              ))}
            </select>
          </label>
          {bookmark && verified && (
            <div id="action-span-detail" className="context-detail">
              <p className="small muted">
                Source: {sourceOf(bookmark.data.sourceId)?.title ?? bookmark.data.sourceTitle ?? "unknown"} ·{" "}
                offsets {bookmark.data.sourceStart}–{bookmark.data.sourceEnd} ·{" "}
                sha256 {(bookmark.data.sourceSha256 ?? sourceOf(bookmark.data.sourceId)?.sha256 ?? "").slice(0, 12)}
              </p>
              <pre className="context-preview">{verified.quote}</pre>
            </div>
          )}
          {bookmarks.length === 0 && (
            <p className="hint" id="no-bookmark">
              No bookmarked span yet. Open Sources, select the exact clause, and attach it as a
              claim; the request will then carry that passage instead of the file&apos;s opening.
            </p>
          )}
          <label className="mini-field" htmlFor="action-source">
            <span>Source context (fallback: opening 200 characters)</span>
            <select id="action-source" disabled={busy || !saved} value={contextId} onChange={(event) => void chooseContext(event.target.value)}>
              <option value="">none</option>
              {shareableSources.map((source) => (
                <option key={source.id} value={source.id}>
                  {source.title}
                </option>
              ))}
            </select>
          </label>
          {sources.length > 0 && shareableSources.length === 0 && (
            <p className="hint" id="no-shareable-source">
              No shareable source yet. Mark a version shareable before sending an excerpt.
            </p>
          )}
          {contextId && verified && (
            <>
              <label className="row" htmlFor="include-context">
                <input
                  id="include-context"
                  type="checkbox"
                  checked={includeContext}
                  disabled={busy}
                  onChange={(event) => setIncludeContext(event.target.checked)}
                />
                <span className="small">
                  Send the opening 200 characters instead (not a bookmarked clause)
                </span>
              </label>
              <pre id="action-context-preview" className="context-preview">
                {verified.quote}
                {verified.truncated ? "…" : ""}
              </pre>
            </>
          )}
        </div>

        {tab === "deconstruct" && (
          <>
            <label className="mini-field" htmlFor="deconstruct-topic">
              <span>Topic or posting excerpt</span>
              <textarea id="deconstruct-topic" rows={3} value={topic} onChange={(event) => setTopic(event.target.value)} />
            </label>
            <button id="run-deconstruct" type="button" className="button" disabled={busy || !topic.trim()} onClick={() => void run("deconstruct", { topic, mode: LENS_MODE[lens] })}>
              Run Deconstruct
            </button>
            {payload && (
              <div id="deconstruct-preview" className="action-preview">
                <p><strong>Payer:</strong> {String(payload.payer)}</p>
                <p><strong>Outcome:</strong> {String(payload.outcome)}</p>
                <ol id="deconstruct-steps">
                  {draftSteps.map((step) => {
                    const kept = retainedFor(step);
                    return (
                      <li key={step.key}>
                        {step.title} · {step.actor} · {step.tag} ·{" "}
                        <span className="hint">{kept ? "edits an existing card" : "synthetic"}</span>
                        <label className="mini-field" htmlFor={`retain-${step.key}`}>
                          <span>Card</span>
                          <select
                            id={`retain-${step.key}`}
                            value={kept}
                            onChange={(event) =>
                              setRetain((current) => ({ ...current, [step.key]: event.target.value }))
                            }
                          >
                            <option value="">new card (numbers unknown)</option>
                            {processNodes.map((node) => (
                              <option key={node.id} value={node.id}>
                                keep {node.data.title}
                                {node.data.activeSeconds === null || node.data.activeSeconds === undefined
                                  ? " (time unknown)"
                                  : ` (${Math.round((node.data.activeSeconds ?? 0) / 60)} min)`}
                              </option>
                            ))}
                          </select>
                        </label>
                      </li>
                    );
                  })}
                </ol>
                {((payload.citations as DraftCitation[]) ?? []).length > 0 && (
                  <div id="deconstruct-sources">
                    <p><strong>Sourced excerpts:</strong></p>
                    <ul>
                      {((payload.citations as DraftCitation[]) ?? []).map((citation) => (
                        <li key={`${citation.source_id}-${citation.quote}`}>
                          {sources.find((source) => source.id === citation.source_id)?.title ??
                            "Sourced excerpt"}
                          : “{citation.quote}” · <span className="hint">sourced</span>
                        </li>
                      ))}
                    </ul>
                  </div>
                )}
                <p><strong>Open question:</strong> {String(payload.open_question)}</p>
                <p className="hint">
                  A kept card is the same operation with its own numbers; a new card starts with
                  unknowns. Nothing is carried over because two cards sit in the same position.
                </p>
                <button id="accept-deconstruct" type="button" className="button" disabled={busy} onClick={() => void acceptDeconstruct()}>
                  Accept as child branch
                </button>
              </div>
            )}
          </>
        )}

        {tab === "challenge" && (
          <>
            <p className="hint">Challenge the selected or first process in this saved branch.</p>
            <button id="run-challenge" type="button" className="button" disabled={busy} onClick={() => void run("challenge", {}, processTarget())}>
              Run Challenge
            </button>
            {payload && (
              <div id="challenge-preview" className="action-preview">
                <p><strong>Rival:</strong> {String(payload.rival)}</p>
                <p><strong>Prediction:</strong> {String(payload.prediction)}</p>
                <p id="challenge-question"><strong>Question:</strong> {String(payload.question)}</p>
                <p><strong>If ignored:</strong> {String(payload.failure_if_ignored)}</p>
                <button id="accept-challenge" type="button" className="button" disabled={busy} onClick={() => void keepQuestion()}>
                  Keep question
                </button>
              </div>
            )}
          </>
        )}

        {tab === "rewire" && (
          <>
            <label className="mini-field" htmlFor="rewire-option">
              <span>Option</span>
              <select
                id="rewire-option"
                value={rewireOption}
                onChange={(event) => setRewireOption(event.target.value as typeof rewireOption)}
              >
                <option value="default">default preset</option>
                <option value="incumbent_responds">incumbent responds</option>
                <option value="borrow_mechanism">borrow a mechanism</option>
              </select>
            </label>
            <button id="run-rewire" type="button" className="button" disabled={busy} onClick={() => void run("rewire", { desired_outcome: "", option: rewireOption }, processTarget())}>
              Run Re-Wire
            </button>
            {payload && (
              <div id="rewire-preview" className="action-preview">
                <p><strong>{String(payload.name)}</strong></p>
                {((payload.edits as RewirePayload["edits"]) ?? []).map((edit, index) => (
                  <p key={`${edit.target_id}-${edit.op}-${index}`}>{describeEdit(edit)}</p>
                ))}
                {operatorById(payload.operator as string) && (
                  <>
                    <p id="rewire-operator">
                      <strong>Operator:</strong> {operatorById(payload.operator as string)!.label} —{" "}
                      {operatorById(payload.operator as string)!.edit}
                    </p>
                    <p id="rewire-countercase">
                      <strong>Countercase it must answer:</strong>{" "}
                      {operatorById(payload.operator as string)!.countercase}
                    </p>
                  </>
                )}
                <dl id="rewire-change" className="rewire-change">
                  {[
                    ["Before", payload.before],
                    ["After", payload.after],
                    ["Burden", payload.burden],
                    ["Guard", payload.guard],
                    ["Evidence", payload.evidence_requirement],
                    ["Rollback", payload.rollback],
                  ]
                    .filter(([, value]) => typeof value === "string" && value.trim() !== "")
                    .map(([label, value]) => (
                      <div key={String(label)}>
                        <dt>{String(label)}</dt>
                        <dd>{String(value)}</dd>
                      </div>
                    ))}
                </dl>
                <p><strong>Assumption:</strong> {String(payload.assumption)}</p>
                <p><strong>New burden:</strong> {String(payload.new_burden)}</p>
                <p><strong>Risk:</strong> {String(payload.risk)}</p>
                <p><strong>Falsifier:</strong> {String(payload.falsifier)}</p>
                <button id="apply-rewire-action" type="button" className="button" disabled={busy} onClick={() => void applyRewire()}>
                  Apply as child branch
                </button>
              </div>
            )}
          </>
        )}

        {(tab === "audit" || tab === "stress" || tab === "teach-defend") && (
          <>
            {tab === "audit" && (
              <AuditForm
                busy={busy}
                run={(action, args, targetId) => void run(action, args, targetId)}
                payload={payload}
                hasPassage={contextSpans.length > 0}
                target={processTarget}
              />
            )}
            {tab === "stress" && (
              <StressForm
                busy={busy}
                run={(action, args, targetId) => void run(action, args, targetId)}
                payload={payload}
                hasPassage={contextSpans.length > 0}
                target={processTarget}
              />
            )}
            {tab === "teach-defend" && (
              <TeachForm
                busy={busy}
                run={(action, args, targetId) => void run(action, args, targetId)}
                payload={payload}
                hasPassage={contextSpans.length > 0}
                target={processTarget}
              />
            )}
            <p className="hint">Audit, Stress and Teach/defend read the branch and change nothing on it.</p>
          </>
        )}

        {busy && (
          <button
            id="cancel-action"
            type="button"
            className="button button--quiet"
            onClick={() => abortRef.current?.abort()}
          >
            Cancel preview
          </button>
        )}
        {result?.warnings.map((warning) => (
          <p key={warning} className="banner" role="status">
            {warning}
          </p>
        ))}
        {accepted && (
          <p id="action-accepted" role="status" className="good-text">
            {accepted}
          </p>
        )}
        {error && (
          <p id="action-error" role="alert" className="error-text">
            {error}
          </p>
        )}
        <p className="hint">
          A preview is never a saved change. The parent revision and the graph are frozen when the
          preview is produced; Accept sends one complete candidate to the transactional fork, and a
          rejected fork leaves no child behind.
        </p>
      </section>
    </div>
  );
}
