/** Library: the reusable material a signed-in user can reach right now. */
import { useEffect, useState } from "react";
import { ApiError } from "../api/client";
import type { AppState } from "./app";
import { errorText } from "./app";

type Source = {
  source_id: string;
  revision: number;
  title: string;
  origin: string;
  rights: string;
  synthetic: boolean;
  jurisdiction: string | null;
  digest: string;
  passage_count: number;
  captured_at: string;
};

type Notebook = { notebook_id: string; title: string; updated_at: string };

export function Library({ state }: { state: AppState }) {
  const [sources, setSources] = useState<Source[] | null>(null);
  const [notebooks, setNotebooks] = useState<Notebook[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [query, setQuery] = useState("");

  useEffect(() => {
    if (!state.session) return;
    let cancelled = false;
    state.client
      .listNotebooks()
      .then((list) => {
        if (!cancelled) setNotebooks(list.items);
      })
      .catch((err) => {
        if (!cancelled) setError(errorText(err));
      });
    return () => {
      cancelled = true;
    };
  }, [state.client, state.session]);

  useEffect(() => {
    const first = notebooks?.[0];
    if (!first) {
      setSources([]);
      return;
    }
    let cancelled = false;
    state.client
      .sources(first.notebook_id)
      .then((result) => {
        if (!cancelled) setSources(result.items);
      })
      .catch((err) => {
        if (!cancelled) {
          setSources([]);
          if (!(err instanceof ApiError && err.status === 404)) setError(errorText(err));
        }
      });
    return () => {
      cancelled = true;
    };
  }, [notebooks, state.client]);

  const filtered = (sources ?? []).filter((source) =>
    `${source.title} ${source.origin}`.toLowerCase().includes(query.toLowerCase()),
  );

  return (
    <section className="page" aria-labelledby="library-title">
      <header className="page-head">
        <h1 id="library-title">Library</h1>
        <p className="muted">
          Reusable material you can access. A source here is a pointer with rights and a
          version — it becomes local evidence only when a claim cites an exact passage.
        </p>
      </header>

      {!state.session ? (
        <p className="empty">Sign in to see your library.</p>
      ) : (
        <>
          <div className="row">
            <label className="visually-hidden" htmlFor="library-search">Filter sources</label>
            <input
              id="library-search"
              type="search"
              placeholder="Filter by title or origin"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
            />
          </div>
          {error && <p className="banner danger" role="alert">{error}</p>}
          {sources === null ? (
            <p className="small muted">Loading sources…</p>
          ) : filtered.length === 0 ? (
            <p className="empty">
              No permitted sources in the most recent notebook. Import a text or PDF, or seed
              the Accounting packet from the CLI.
            </p>
          ) : (
            <ul className="source-list">
              {filtered.map((source) => (
                <li key={source.source_id} className="card source">
                  <div className="spread">
                    <h2>{source.title}</h2>
                    <span className="tag">{source.rights.replaceAll("_", " ")}</span>
                  </div>
                  <p className="small muted">
                    rev {source.revision} · {source.passage_count} passages ·{" "}
                    {source.jurisdiction ?? "no jurisdiction"} ·{" "}
                    {source.synthetic ? "synthetic fixture" : "permitted original"}
                  </p>
                  <p className="small mono muted">{source.origin}</p>
                  <p className="small mono muted">sha256 {source.digest.slice(7, 23)}…</p>
                </li>
              ))}
            </ul>
          )}
        </>
      )}
    </section>
  );
}
