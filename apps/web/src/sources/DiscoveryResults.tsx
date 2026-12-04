/**
 * Discovery: bounded, topic-only source discovery, and the coverage log it leaves.
 *
 * Three things this screen refuses to hide, because hiding any of them would make
 * the run look better than it was:
 *
 * 1. **Gaps are shown beside sources, at the same weight.** A run that found three
 *    pages and could not reach four is more informative than one that lists three,
 *    and the four tell the reader what could not be checked. They are rendered in
 *    their own table with the reason and the detail, not folded into a footnote.
 * 2. **The mode is stated on every result.** Local-only means no request left this
 *    machine, and the count is shown, because "0 outbound requests" is a claim the
 *    product should be held to — it comes from the server's ledger, not the UI.
 * 3. **A failed run is still a result.** An empty source list with four gaps reads
 *    as "everything was refused", never as "the web has nothing", and a refusal to
 *    run (no live provider) is an alert rather than an empty list.
 *
 * The screen never invents a run: opening the page reads the stored log, and only
 * pressing the button retrieves anything.
 */
import { useCallback, useEffect, useState } from "react";
import { ApiError } from "../api/client";
import type { AppState } from "../routes/app";
import { errorText } from "../routes/app";

type DiscoveryGap = {
  url: string;
  reason: string;
  /** The server's own wording for the reason code, so the UI never invents one. */
  label: string;
  detail: string;
  question: string | null;
  recorded_at: string;
};

type DiscoverySource = {
  source_id: string;
  revision: number;
  url: string;
  title: string;
  question: string;
  rights: string;
  jurisdiction: string | null;
  digest: string;
  reachability: string;
  reachable: boolean;
  passage_count: number;
  limitations: string[];
  captured_at: string;
  created: boolean;
};

type CoverageLog = {
  schema_version: number;
  status: "ok" | "empty";
  run_id?: string;
  topic?: string;
  mode?: string;
  provider?: { name: string; live: boolean; note: string };
  counts?: {
    planned_questions: number;
    results_seen: number;
    sources_imported: number;
    gaps: number;
    egress_attempts: number;
  };
  questions?: Array<{ question: string; why: string;
                      results: Array<{ url: string; title: string; snippet: string;
                                       rank: number }> }>;
  sources?: DiscoverySource[];
  gaps?: DiscoveryGap[];
  limitations?: string[];
  log?: { source_id: string; revision: number; title: string; stored_at: string } | null;
};

const REASON_LABELS: Record<string, string> = {
  denied_origin: "Origin refused",
  timeout: "Timed out",
  private_destination: "Private destination",
  disallowed_file: "Not a document",
  local_only: "Local-only run",
  no_local_copy: "No capture here",
  unreachable: "Unreachable",
  not_attempted: "Past the bound",
};

/**
 * A short label for a gap reason, so the table scans.
 *
 * The server publishes a full sentence in `label` ("the URL addresses a loopback,
 * private, link-local or metadata endpoint") which is the *meaning* and belongs in
 * a tooltip, not a table cell. This map is the display name; the detail column
 * carries the server's own words. `reasonLabel` falls back to the raw code so an
 * unknown reason shows as itself rather than as a blank.
 */
const reasonLabel = (reason: string): string => REASON_LABELS[reason] ?? reason;

export function DiscoveryResults({ state }: { state: AppState }) {
  const [notebookId, setNotebookId] = useState<string | null>(null);
  const [log, setLog] = useState<CoverageLog | null>(null);
  const [loading, setLoading] = useState(true);
  const [topic, setTopic] = useState("");
  const [denied, setDenied] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // The most recent notebook, matching the Library screen: discovery is about one
  // notebook's coverage, and a run needs somewhere to store its sources.
  useEffect(() => {
    if (!state.session) {
      setLoading(false);
      return;
    }
    let cancelled = false;
    state.client
      .listNotebooks()
      .then((list) => {
        if (cancelled) return;
        const first = list.items[0];
        if (!first) {
          setNotebookId(null);
          setLoading(false);
          return;
        }
        setNotebookId(first.notebook_id);
        return state.client
          .discovery(first.notebook_id)
          .then((result) => {
            if (!cancelled) setLog(result);
          })
          .catch((err) => {
            if (!cancelled && !(err instanceof ApiError && err.status === 404)) {
              setError(errorText(err));
            }
          });
      })
      .catch((err) => {
        if (!cancelled) setError(errorText(err));
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [state.client, state.session]);

  const run = useCallback(async () => {
    if (!notebookId) return;
    const asked = topic.trim();
    if (!asked) {
      setError("A discovery run needs a subject. Enter one or two words.");
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const result = await state.client.runDiscovery(notebookId, {
        topic: asked,
        denied_origins: denied
          .split(/[\s,]+/)
          .map((item) => item.trim())
          .filter(Boolean),
      });
      // A POST response is a completed run and carries no `status`; the GET marks a
      // stored log `ok` and a notebook with no log `empty`. Normalising here keeps
      // one render path for both, so the screen cannot show a run and the empty
      // state at once.
      setLog({ ...result, status: "ok" });
      state.announce(
        `Discovery finished: ${result.counts?.sources_imported ?? 0} sources, ` +
          `${result.counts?.gaps ?? 0} gaps, ` +
          `${result.counts?.egress_attempts ?? 0} outbound requests.`,
      );
    } catch (err) {
      setError(errorText(err));
      setLog(null);
    } finally {
      setBusy(false);
    }
  }, [denied, notebookId, state, topic]);

  const counts = log?.status === "ok" ? log.counts : undefined;
  const sources = log?.sources ?? [];
  const gaps = log?.gaps ?? [];

  return (
    <section className="page" aria-labelledby="discovery-title">
      <header className="page-head">
        <h1 id="discovery-title">Discovery</h1>
        <p className="muted">
          A few source-seeking questions for one subject, answered from permitted material
          and imported as versioned sources. Every page that could not be used is recorded
          as a gap — a run that lists sources hides nothing about what it could not check.
        </p>
      </header>

      {!state.session ? (
        <p className="empty">Sign in to run a discovery.</p>
      ) : loading ? (
        <p className="small muted">Reading the most recent coverage log…</p>
      ) : !notebookId ? (
        <p className="empty">
          Create a notebook first: discovery stores its sources in one, and its coverage
          log is what the reader opens later.
        </p>
      ) : (
        <>
          <div className="card stack" role="group" aria-labelledby="discovery-run-title">
            <h2 id="discovery-run-title">Run a bounded discovery</h2>
            <div className="row">
              <label htmlFor="discovery-topic">Subject</label>
              <input
                id="discovery-topic"
                type="search"
                placeholder="e.g. peatland restoration"
                value={topic}
                onChange={(event) => setTopic(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === "Enter") {
                    event.preventDefault();
                    void run();
                  }
                }}
              />
              <button type="button" onClick={() => void run()} disabled={busy}>
                {busy ? "Discovering…" : "Discover"}
              </button>
            </div>
            <div className="row">
              <label htmlFor="discovery-denied">
                Never copy from <span className="small muted">(optional)</span>
              </label>
              <input
                id="discovery-denied"
                type="text"
                placeholder="publisher.example, register.example.org"
                value={denied}
                onChange={(event) => setDenied(event.target.value)}
              />
            </div>
            <p className="small muted">
              Local-only: this build makes no outbound request while discovering. The count
              below is read from the server's own ledger, so a zero here is a measurement and
              not a promise.
            </p>
          </div>

          {error && (
            <p className="banner danger" role="alert">
              {error}
            </p>
          )}

          {log?.status === "ok" && counts && (
            <>
              <section className="card stack" aria-labelledby="discovery-summary">
                <div className="spread">
                  <h2 id="discovery-summary">{log.topic}</h2>
                  <span className="tag">{log.mode === "network" ? "live" : "local only"}</span>
                </div>
                <dl className="counts" data-testid="discovery-counts">
                  <div>
                    <dt>Questions</dt>
                    <dd data-count="questions">{counts.planned_questions}</dd>
                  </div>
                  <div>
                    <dt>Results offered</dt>
                    <dd data-count="results">{counts.results_seen}</dd>
                  </div>
                  <div>
                    <dt>Sources imported</dt>
                    <dd data-count="sources">{counts.sources_imported}</dd>
                  </div>
                  <div>
                    <dt>Gaps</dt>
                    <dd data-count="gaps">{counts.gaps}</dd>
                  </div>
                  <div>
                    <dt>Outbound requests</dt>
                    <dd data-count="egress">{counts.egress_attempts}</dd>
                  </div>
                </dl>
                {log.provider && (
                  <p className="small muted" data-testid="discovery-provider">
                    {log.provider.live ? "live search" : "recorded search"}:{" "}
                    {log.provider.note}
                  </p>
                )}
              </section>

              <section aria-labelledby="discovery-sources-title">
                <h2 id="discovery-sources-title">
                  Sources <span className="small muted">({sources.length})</span>
                </h2>
                {sources.length === 0 ? (
                  <p className="empty" data-testid="no-sources">
                    No page could be imported. The gap table below is the whole finding, and
                    it is why this run is worth keeping.
                  </p>
                ) : (
                  <ul className="source-list">
                    {sources.map((source) => (
                      <li key={`${source.source_id}:${source.revision}`} className="card source">
                        <div className="spread">
                          <h3>{source.title}</h3>
                          <span className="tag">{source.rights.replaceAll("_", " ")}</span>
                        </div>
                        <p className="small mono muted">{source.url}</p>
                        <p className="small muted">
                          rev {source.revision} · {source.passage_count} passages ·{" "}
                          {source.jurisdiction ?? "no jurisdiction stated"} ·{" "}
                          {source.reachability.replaceAll("_", " ")}
                        </p>
                        <p className="small muted">Asked: {source.question}</p>
                        {source.limitations.map((note) => (
                          <p key={note} className="small muted">
                            Limit: {note}
                          </p>
                        ))}
                      </li>
                    ))}
                  </ul>
                )}
              </section>

              <section aria-labelledby="discovery-gaps-title">
                <h2 id="discovery-gaps-title">
                  What this run could not check{" "}
                  <span className="small muted">({gaps.length})</span>
                </h2>
                {gaps.length === 0 ? (
                  <p className="empty">Every candidate was retrieved and imported.</p>
                ) : (
                  <table className="gaps" data-testid="discovery-gaps">
                    <caption className="visually-hidden">
                      Candidates this run did not turn into sources, and why
                    </caption>
                    <thead>
                      <tr>
                        <th scope="col">Candidate</th>
                        <th scope="col">Reason</th>
                        <th scope="col">What happened</th>
                      </tr>
                    </thead>
                    <tbody>
                      {gaps.map((gap) => (
                        <tr key={`${gap.url}:${gap.reason}`} data-reason={gap.reason}>
                          <td className="mono">{gap.url}</td>
                          <td>
                            <span className="tag contradicts">
                              {reasonLabel(gap.reason) || gap.label}
                            </span>
                          </td>
                          <td className="small">{gap.detail}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                )}
                <p className="small muted">
                  A gap is not evidence. Nothing in this table can be cited, because no
                  passage was stored for it.
                </p>
              </section>

              {log.limitations && log.limitations.length > 0 && (
                <section aria-labelledby="discovery-limits-title">
                  <h2 id="discovery-limits-title">Limits of this run</h2>
                  <ul className="small muted">
                    {log.limitations.map((note) => (
                      <li key={note}>{note}</li>
                    ))}
                  </ul>
                </section>
              )}
            </>
          )}

          {log?.status === "empty" && (
            <p className="empty" data-testid="discovery-empty">
              No discovery has run for this notebook yet. Enter a subject above; the coverage
              log is written even when every candidate is refused.
            </p>
          )}
        </>
      )}
    </section>
  );
}
