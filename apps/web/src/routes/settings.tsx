/**
 * Settings: what this deployment can do, and what it deliberately cannot.
 *
 * Capabilities are read from the server so an unfinished feature is *visibly*
 * unavailable instead of silently missing or, worse, pretending to work.
 */
import { useEffect, useState } from "react";
import type { AppState } from "./app";
import { errorText } from "./app";
import { purgeAccount, purgeDeviceViewState } from "../sync/cache";

type Capabilities = Record<string, unknown> & {
  provider?: { mode?: string; hosted?: boolean; hosted_model?: string | null };
  notes?: Record<string, string>;
};

const LABELS: Record<string, string> = {
  notebook: "Notebook and outline",
  canvas: "Desktop canvas",
  phone_reader: "Phone reader",
  evidence: "Evidence inspection",
  challenge: "Challenge a claim",
  runs: "Bounded runs",
  worker: "Worker execution",
  care: "CARE frontier wake",
  industry_scan: "Industry scan",
  design_search: "Design search",
  debate: "Recursive debate",
  learning: "Learning and transfer",
  voice: "Voice input",
  memory: "Cross-notebook memory",
};

export function SettingsRoute({ state }: { state: AppState }) {
  const [capabilities, setCapabilities] = useState<Capabilities | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let cancelled = false;
    state.client
      .capabilities()
      .then((result) => {
        if (!cancelled) setCapabilities(result as Capabilities);
      })
      .catch((err) => {
        if (!cancelled) setError(errorText(err));
      });
    return () => {
      cancelled = true;
    };
  }, [state.client]);

  const enabled = Object.keys(LABELS).filter((key) => capabilities?.[key] === true);
  const disabled = Object.keys(LABELS).filter((key) => capabilities?.[key] === false);

  return (
    <section className="page" aria-labelledby="settings-title">
      <header className="page-head">
        <h1 id="settings-title">Settings</h1>
        <p className="muted">
          Providers, privacy, accessibility, storage and run limits. Anything not yet built is
          listed as unavailable with the milestone that owns it.
        </p>
      </header>

      {error && <p className="banner danger" role="alert">{error}</p>}

      <div className="card">
        <h2>Session</h2>
        {state.session ? (
          <>
            <p>
              Signed in as <strong>{state.session.display_name}</strong>{" "}
              <span className="mono small">({state.session.handle})</span>
            </p>
            <button
              type="button"
              disabled={busy}
              onClick={() => {
                setBusy(true);
                const userId = state.session?.user_id ?? "";
                void state.client
                  .signOut()
                  .then(() => {
                    // The session cookie is gone; the drafts and queued writes this
                    // person typed are still in localStorage. Purging by account
                    // prefix is what makes the sentence below true, so it runs
                    // BEFORE the reload and its count is reported.
                    const purged = purgeAccount(userId);
                    purgeDeviceViewState();
                    // No announcement: the reload below discards it. The honest
                    // report is the store being empty, which the purge guarantees
                    // and the sign-out spec asserts.
                    void purged;
                    state.navigate("/");
                    window.location.reload();
                  })
                  .catch((err) => setError(errorText(err)))
                  .finally(() => setBusy(false));
              }}
            >
              {busy ? "Signing out…" : "Sign out"}
            </button>
            <p className="small muted">
              Signing out clears this browser's cached notebook state. Drafts you have not sent
              stay on this device only until you sign out.
            </p>
          </>
        ) : (
          <p className="muted">Not signed in.</p>
        )}
      </div>

      <div className="card">
        <h2>Provider</h2>
        {capabilities === null ? (
          <p className="small muted">Reading deployment status…</p>
        ) : (
          <>
            <p>
              Route: <strong>{capabilities.provider?.mode ?? "unknown"}</strong>
              {capabilities.provider?.hosted
                ? ` · hosted model ${capabilities.provider.hosted_model}`
                : " · no hosted credential configured"}
            </p>
            <p className="small muted">
              Deterministic replay backs local runs and CI. A hosted run that cannot reach its
              provider fails visibly; replay output is never substituted for it.
            </p>
          </>
        )}
      </div>

      <div className="card">
        <h2>Available now</h2>
        {capabilities === null ? (
          <p className="small muted">…</p>
        ) : (
          <ul className="capability-list">
            {enabled.map((key) => (
              <li key={key}>
                <span className="status-dot" aria-hidden /> {LABELS[key]}
              </li>
            ))}
          </ul>
        )}
      </div>

      <div className="card">
        <h2>Not built yet</h2>
        {capabilities === null ? (
          <p className="small muted">…</p>
        ) : (
          <ul className="capability-list">
            {disabled.map((key) => (
              <li key={key}>
                <span className="status-dot bad" aria-hidden /> {LABELS[key]}
                <span className="small muted">
                  {" — "}
                  {capabilities.notes?.[key] ?? "Later milestone."}
                </span>
              </li>
            ))}
          </ul>
        )}
      </div>

      <div className="card">
        <h2>Accessibility</h2>
        <p className="small muted">
          Text sizes and contrast follow the stylesheet tokens; the outline is the accessible
          equivalent of every canvas action, and reduced-motion is respected through the
          system setting.
        </p>
      </div>
    </section>
  );
}
