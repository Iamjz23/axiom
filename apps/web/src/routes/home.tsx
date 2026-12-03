/** Home: one input, recents, and the honest distinction between a deal and a run. */
import { useEffect, useRef, useState } from "react";
import type { AppState } from "./app";
import { errorText, newNotebookId } from "./app";

type Props = { state: AppState; authError: string | null };

type Recent = { notebook_id: string; title: string; updated_at: string };

export function Home({ state, authError }: Props) {
  const { client, session, signIn, navigate, announce } = state;
  const [topic, setTopic] = useState("");
  const [handle, setHandle] = useState("dev-alice");
  const [recents, setRecents] = useState<Recent[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!session) {
      setRecents(null);
      return;
    }
    let cancelled = false;
    client
      .listNotebooks()
      .then((list) => {
        if (!cancelled) setRecents(list.items);
      })
      .catch((err) => {
        if (!cancelled) setError(errorText(err));
      });
    return () => {
      cancelled = true;
    };
  }, [client, session]);

  useEffect(() => {
    inputRef.current?.focus();
  }, [session]);

  async function start(event: React.FormEvent) {
    event.preventDefault();
    const trimmed = topic.trim();
    if (!trimmed) {
      inputRef.current?.focus();
      announce("Type a word, title, observation or question to begin.");
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const notebookId = newNotebookId();
      await client.createNotebook({ notebook_id: notebookId, title: trimmed });
      navigate(`/n/${notebookId}?topic=${encodeURIComponent(trimmed)}`);
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  }

  if (!state.sessionChecked) {
    return <p className="small muted">Checking your session…</p>;
  }

  if (!session || !state.session) {
    return (
      <section className="home" aria-labelledby="home-title">
        <div className="home-inner">
          <p className="eyebrow">Private notebook · one account · two devices</p>
          <h1 id="home-title">What are you curious about?</h1>
          <p className="lede">
            One word becomes an editable map. A claim can be questioned against evidence, and a
            revised operating model can be tested, saved and reopened on a phone.
          </p>
          <form
            className="signin-card card"
            onSubmit={(event) => {
              event.preventDefault();
              void signIn(handle);
            }}
          >
            <h2>Sign in</h2>
            <label className="field" htmlFor="dev-identity">
              <span>Development identity</span>
              <input
                id="dev-identity"
                type="text"
                value={handle}
                onChange={(event) => setHandle(event.target.value)}
                autoComplete="username"
              />
            </label>
            <button className="primary" type="submit" disabled={!handle.trim()}>
              Continue
            </button>
            {authError && (
              <p className="banner danger" role="alert">
                {authError}
              </p>
            )}
            <p className="small muted">
              The development identity fixture works only where it is explicitly enabled. A
              hosted deployment uses its own identity provider and never this form.
            </p>
          </form>
        </div>
      </section>
    );
  }

  return (
    <section className="home" aria-labelledby="home-title">
      <div className="home-inner">
        <p className="eyebrow">Private notebook</p>
        <h1 id="home-title">What are you curious about?</h1>
        <form className="topic-card card" onSubmit={start}>
          <label className="visually-hidden" htmlFor="topic-input">
            Topic, question or observation
          </label>
          <div className="topic-row">
            <input
              id="topic-input"
              ref={inputRef}
              type="text"
              placeholder="Accounting"
              value={topic}
              autoComplete="off"
              aria-describedby="topic-help"
              onChange={(event) => setTopic(event.target.value)}
            />
            <button className="primary" type="submit" disabled={busy}>
              {busy ? "Opening…" : "Begin"}
            </button>
          </div>
          <p id="topic-help" className="small muted">
            A word is enough. A title, an observation or a question works too. You can keep
            typing while the first outline appears.
          </p>
          {error && (
            <p className="banner danger" role="alert">
              {error}
            </p>
          )}
        </form>

        <section aria-labelledby="recents-title" className="recents">
          <div className="spread">
            <h2 id="recents-title">Recents</h2>
            <span className="small muted">{session.display_name}</span>
          </div>
          {recents === null ? (
            <p className="small muted">Loading your notebooks…</p>
          ) : recents.length === 0 ? (
            <p className="empty">
              Nothing yet. Type a word above — “Accounting” is the reference trace.
            </p>
          ) : (
            <ul className="recent-list">
              {recents.map((item) => (
                <li key={item.notebook_id}>
                  <a
                    href={`/n/${item.notebook_id}`}
                    onClick={(event) => {
                      event.preventDefault();
                      navigate(`/n/${item.notebook_id}`);
                    }}
                  >
                    <span className="recent-title">{item.title}</span>
                    <span className="small muted">
                      {new Date(item.updated_at).toLocaleString()}
                    </span>
                  </a>
                </li>
              ))}
            </ul>
          )}
        </section>

        <section className="promises" aria-label="What this notebook does">
          <div>
            <h3>Start anywhere</h3>
            <p className="small muted">
              A word opens an editable outline with an assumed lens you can change.
            </p>
          </div>
          <div>
            <h3>Question a claim</h3>
            <p className="small muted">
              Every explanation can carry a rival account and the observation that would
              separate them.
            </p>
          </div>
          <div>
            <h3>Keep your place</h3>
            <p className="small muted">
              Notes, accepted revisions and open objections survive a move to the phone.
            </p>
          </div>
        </section>
      </div>
    </section>
  );
}
