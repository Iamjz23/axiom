import { useEffect, useRef, useState } from "react";
import { api, type ActionResult } from "../api/client";
import type { DraftPayload } from "../domain/hydrate";
import {
  assertCurrentTarget, previewTarget, targetCandidate, validTargetProvider,
  type StudioTarget, type TargetProvider,
} from "../domain/studioTarget";
import { useBlueprint } from "../state/blueprint";

type Props = { target: StudioTarget; onClose: () => void; onAccepted: () => void };

export function StudioTargetReview({ target, onClose, onAccepted }: Props) {
  const [provider, setProvider] = useState<TargetProvider | null>(null);
  const [topic, setTopic] = useState(target.topic);
  const [result, setResult] = useState<ActionResult | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState<"running" | "applying" | null>(null);
  const request = useRef<AbortController | null>(null);
  const applying = useRef(false);
  useEffect(() => {
    let active = true;
    api.actionUsage().then((info) => {
      if (!validTargetProvider(info)) throw new Error();
      if (active) setProvider(info);
    }).catch(() => {
      if (active) setError("Could not verify the provider. Nothing was sent. Check your local server.");
    });
    return () => { active = false; request.current?.abort(); };
  }, []);
  async function run() {
    if (!provider || !topic.trim() || request.current || applying.current) return;
    const controller = new AbortController();
    request.current = controller;
    setError("");
    setResult(null);
    setBusy("running");
    try {
      const next = await previewTarget(target, topic, provider, controller.signal);
      if (!controller.signal.aborted) setResult(next);
    } catch (problem) {
      if (!controller.signal.aborted) setError(problem instanceof Error ? problem.message : "Preview failed.");
    } finally {
      request.current = null;
      setBusy(null);
    }
  }
  async function accept() {
    if (!result || request.current || applying.current) return;
    applying.current = true;
    setError("");
    setBusy("applying");
    try {
      assertCurrentTarget(target);
      const child = await useBlueprint.getState().forkPrepared({
        ...targetCandidate(target, result), baseRev: target.rev,
        name: ("Deconstruct: " + topic.trim()).slice(0, 120),
      });
      if (!child) throw new Error("Couldn't confirm the new branch. Reload before trying again.");
      onAccepted();
    } catch (problem) {
      setError(problem instanceof Error ? problem.message : "Couldn't confirm this draft.");
    } finally {
      applying.current = false;
      setBusy(null);
    }
  }

  const draft = result?.payload as DraftPayload | undefined;
  const live = provider?.provider === "live";
  return (
    <div className="drawer" role="dialog" aria-modal="true" aria-label="Review target" id="action-panel">
      <header className="drawer__head">
        <h2>Deconstruct</h2>
        <button type="button" className="quiet small" onClick={onClose}>Close</button>
      </header>
      <section className="drawer__body" aria-busy={!!busy}>
        <label className="mini-field" htmlFor="deconstruct-topic">
          <span>{target.mode === "career" ? "Role" : target.mode === "business" ? "Business" : "Workflow"}</span>
          <textarea id="deconstruct-topic" rows={3} maxLength={2000} disabled={!!busy}
            value={topic} onChange={(event) => { setTopic(event.target.value); setResult(null); setError(""); }} />
        </label>
        <p id="target-provider" role="status" className="hint">
          {!provider ? error ? "Provider unavailable." : "Checking provider…"
            : live ? <>Live · {provider.provider_label} at {provider.provider_host}. Sending shares the text above and an empty model with the provider.
              Charges may apply. Remove confidential details first.</>
            : "Offline fixture · Enter steps like Request → Review → Release, or try Accounting or Dispatch. Other topics use a generic example, not industry research."}
        </p>
        <button type="button" id="run-deconstruct" className="button" aria-describedby="target-provider"
          disabled={!provider || !!busy || !topic.trim()} onClick={() => void run()}>
          {busy === "running" ? "Preparing…" : live ? "Send to live provider" : "Preview local example"}
        </button>
        {busy === "running" && <button type="button" className="button button--quiet" id="cancel-action"
          onClick={() => {
            request.current?.abort();
            setError(live ? "Preview canceled. A sent request may still incur charges." : "Preview canceled.");
          }}>Cancel preview</button>}
        {error && <p id="action-error" role="alert" className="error-text">{error}</p>}
        {result && draft && <div id="deconstruct-preview" className="action-preview">
          <p id="action-origin"><b>{result.origin === "live" ? "Live draft" :
            result.origin === "fixture" ? "Offline example" : "Local fallback"}</b> · Assumptions only</p>
          <p>{draft.trigger} → {draft.outcome}</p>
          <ol id="deconstruct-steps">{draft.steps?.map((step, index) =>
            <li key={index}>{step.title} · {step.actor}</li>)}</ol>
          <p>{draft.open_question}</p>
          {result.warnings.map((warning, index) => <p key={index} className="hint">{warning}</p>)}
          <p className="hint">Start with one example unit. Times, price and capacity stay unknown until you add them.</p>
          <button type="button" id="accept-deconstruct" className="button" disabled={!!busy}
            onClick={() => void accept()}>Open as a new branch</button>
        </div>}
      </section>
    </div>
  );
}
