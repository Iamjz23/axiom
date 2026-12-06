import { useRef, useState } from "react";
import { api, type ActionResult } from "../api/client";
import {
  hydrateDraft,
  type DraftCitation,
  type DraftPayload,
  type DraftStep,
} from "../domain/hydrate";
import { useBlueprint } from "../state/blueprint";

type RewireEdit = {
  op: string;
  target_id: string;
  seconds?: number;
  title?: string;
  resource_id?: string | null;
  batch_size?: number;
  unit_cents?: number;
  actor?: string;
};
type RewirePayload = {
  name: string;
  edits: RewireEdit[];
  assumption: string;
  new_burden: string;
  risk: string;
  falsifier: string;
};

const LENS_MODE = { business: "business", role: "career", workflow: "workflow" } as const;

/**
 * T14/T15: every preview has an origin, a revision and a warning list. Accept
 * is the only path to a saved change, and it always creates a child branch.
 */
export function ActionPanel({ onClose }: { onClose: () => void }) {
  const blueprintId = useBlueprint((state) => state.blueprintId);
  const branchId = useBlueprint((state) => state.branchId);
  const sources = useBlueprint((state) => state.sources);
  const forkCurrent = useBlueprint((state) => state.forkCurrent);
  const lens = useBlueprint((state) => state.lens);
  const updateNodeData = useBlueprint((state) => state.updateNodeData);
  const insertStepAfter = useBlueprint((state) => state.insertStepAfter);
  const addQuestionCard = useBlueprint((state) => state.addQuestionCard);
  const [rewireOption, setRewireOption] = useState<"default" | "incumbent_responds" | "borrow_mechanism">("default");

  const [tab, setTab] = useState<"deconstruct" | "challenge" | "rewire">("deconstruct");
  const [topic, setTopic] = useState("Accounting");
  const [result, setResult] = useState<ActionResult | null>(null);
  const [accepted, setAccepted] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [contextId, setContextId] = useState("");
  const [contextText, setContextText] = useState<string | null>(null);
  const [includeContext, setIncludeContext] = useState(false);
  const abortRef = useRef<AbortController | null>(null);

  const contextQuote = contextText ? Array.from(contextText).slice(0, 200).join("") : "";
  const contextSpans =
    includeContext && contextId && contextQuote.length >= 8
      ? [{ source_id: contextId, start: 0, end: Array.from(contextQuote).length }]
      : [];
  const shareableSources = sources.filter((source) => source.share_scope === "shareable");

  const previewIsStale = (): boolean => {
    const current = useBlueprint.getState();
    if (!result) return true;
    if (result.branch_id !== current.branchId) {
      setError("This preview belongs to another branch. Run it again on this branch.");
      return true;
    }
    if (result.base_rev !== current.rev) {
      setError(
        `This preview was captured at revision ${result.base_rev}; the branch is now at ${current.rev}. Run the preview again.`,
      );
      return true;
    }
    return false;
  };

  const chooseContext = async (id: string) => {
    setContextId(id);
    setIncludeContext(false);
    if (!id) {
      setContextText(null);
      return;
    }
    try {
      const detail = await api.readSource(id);
      setContextText(detail.text);
    } catch {
      setContextText(null);
    }
  };

  const processTarget = (): string | null => {
    const state = useBlueprint.getState();
    const selected = state.nodes.find((node) => node.id === state.selectedId);
    return selected?.data.family === "process" ? selected.id : null;
  };

  const run = async (
    action: "deconstruct" | "challenge" | "rewire",
    args: Record<string, unknown>,
    targetId: string | null = null,
  ) => {
    if (!blueprintId || !branchId) return;
    setError(null);
    setAccepted(null);
    setBusy(true);
    const controller = new AbortController();
    abortRef.current = controller;
    try {
      await useBlueprint.getState().saveNow();
      const state = useBlueprint.getState();
      const response = await api.runAction(
        action,
        {
          request_id: crypto.randomUUID(),
          blueprint_id: state.blueprintId ?? blueprintId,
          branch_id: state.branchId ?? branchId,
          base_rev: state.rev,
          target_id: targetId,
          source_spans: contextSpans,
          args,
        },
        controller.signal,
      );
      setResult(response);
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

  const describeEdit = (edit: RewireEdit): string => {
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

  const acceptDeconstruct = async () => {
    if (!payload || previewIsStale()) return;
    const child = await forkCurrent(`Deconstruct: ${topic}`);
    if (!child) return;
    const state = useBlueprint.getState();
    const sourceTitles = Object.fromEntries(
      sources.map((source) => [source.id, source.title]),
    );
    const hydration = hydrateDraft(
      state.nodes,
      state.edges,
      payload as DraftPayload,
      { nextNodeNumber: state.nextNodeNumber, sourceTitles },
    );
    state.applyHydration(hydration);
    setAccepted(
      `Accepted on child branch ${child}: ${hydration.addedSteps} new step(s), ` +
        `${hydration.addedEvidence} sourced excerpt(s).`,
    );
  };

  const keepQuestion = async () => {
    if (!payload || previewIsStale()) return;
    const child = await forkCurrent("Challenge: keep question");
    if (!child) return;
    const target = String(payload.target_id ?? "");
    const created = target ? addQuestionCard(target, String(payload.question ?? "")) : null;
    setAccepted(
      created
        ? `Kept question ${created} on child branch ${child}, wired to ${target}.`
        : `Question kept on child branch ${child}.`,
    );
  };

  const applyRewire = async () => {
    if (!payload || previewIsStale()) return;
    const edits = (payload.edits as RewirePayload["edits"]) ?? [];
    const child = await forkCurrent(`Re-Wire: ${String(payload.name ?? "preset")}`);
    if (!child) return;
    for (const edit of edits) {
      if (edit.op === "set_active_seconds") {
        updateNodeData(edit.target_id, { activeSeconds: edit.seconds ?? 0 });
      } else if (edit.op === "insert_step") {
        insertStepAfter(
          edit.target_id,
          edit.title ?? "Review step",
          edit.seconds ?? 60,
          edit.resource_id ?? null,
        );
      } else if (edit.op === "set_batch_size") {
        updateNodeData(edit.target_id, { batchSize: edit.batch_size ?? 1 });
      } else if (edit.op === "set_unit_cents") {
        updateNodeData(edit.target_id, { unitCents: edit.unit_cents ?? 0 });
      } else if (edit.op === "set_actor") {
        updateNodeData(edit.target_id, { actor: edit.actor ?? "unknown" });
      }
    }
    setAccepted(`Applied ${edits.length} edit(s) on child branch ${child}.`);
  };

  return (
    <div className="drawer" role="dialog" aria-modal="true" aria-label="Action preview" id="action-panel">
      <header className="drawer__head">
        <h2>Preview</h2>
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
        </div>

        <div className="action-context">
          <label className="mini-field" htmlFor="action-source">
            <span>Source context</span>
            <select id="action-source" value={contextId} onChange={(event) => void chooseContext(event.target.value)}>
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
          {contextText && (
            <>
              <label className="row" htmlFor="include-context">
                <input
                  id="include-context"
                  type="checkbox"
                  checked={includeContext}
                  onChange={(event) => setIncludeContext(event.target.checked)}
                />
                <span className="small">Send this exact excerpt with the request</span>
              </label>
              <pre id="action-context-preview" className="context-preview">
                {contextQuote}
                {contextText.length > contextQuote.length ? "…" : ""}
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
                  {((payload.steps as DraftStep[]) ?? []).map((step) => (
                    <li key={step.key}>
                      {step.title} · {step.actor} · {step.tag} · <span className="hint">synthetic</span>
                    </li>
                  ))}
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
                <button id="accept-deconstruct" type="button" className="button" onClick={() => void acceptDeconstruct()}>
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
                <button id="accept-challenge" type="button" className="button" onClick={() => void keepQuestion()}>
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
                <p><strong>Assumption:</strong> {String(payload.assumption)}</p>
                <p><strong>New burden:</strong> {String(payload.new_burden)}</p>
                <p><strong>Risk:</strong> {String(payload.risk)}</p>
                <p><strong>Falsifier:</strong> {String(payload.falsifier)}</p>
                <button id="apply-rewire-action" type="button" className="button" onClick={() => void applyRewire()}>
                  Apply as child branch
                </button>
              </div>
            )}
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
          A preview is never a saved change. Accept and Apply always fork; the branch revision in the
          request is checked before the provider is reached.
        </p>
      </section>
    </div>
  );
}
