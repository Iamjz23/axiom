import { useEffect, useState, useSyncExternalStore } from "react";
import { ENTRY_ROUTES, packsForRoute, routeSpec, type EntryRoute } from "../domain/entryRoutes";
import {
  emptyIntentDraft,
  intentFieldsOf,
  startModeOf,
  type StartAction,
  validateDraft,
  type IntentDraft,
  type IntentFields,
} from "../domain/intent";
import { listPacks, searchPacks } from "../domain/packs";
import type { Metric, ScenarioPack } from "../domain/packs/manifest";
import { useBlueprint } from "../state/blueprint";
import { IntentForm } from "./IntentForm";

function subscribeOnline(callback: () => void): () => void {
  window.addEventListener("online", callback);
  window.addEventListener("offline", callback);
  return () => {
    window.removeEventListener("online", callback);
    window.removeEventListener("offline", callback);
  };
}

/** UX-06: the browser's own connectivity signal, read live. */
function useOnline(): boolean {
  return useSyncExternalStore(
    subscribeOnline,
    () => navigator.onLine,
    () => true,
  );
}

function metricLabel(metric: Metric): string {
  if (metric.kind === "contribution") return `weekly contribution (${metric.currency})`;
  if (metric.kind === "throughput") return `${metric.unit} per week`;
  return `occupied time in ${metric.pool}`;
}

/**
 * The start screen is a library of decisions, not three choices.
 *
 * Handbook section 3: a searchable card carries the industry, the decision, the
 * unit and one sentence about the exception, and a fixed-fee service sits beside
 * an internal workflow so "profit" never becomes the default purpose. The same
 * component serves the empty start gate and the drawer inside a running project.
 */
export function ScenarioLibrary({ onClose }: { onClose?: () => void }) {
  const startPack = useBlueprint((state) => state.startPack);
  const [openingPack, setOpeningPack] = useState<string | null>(null);
  const [packFailed, setPackFailed] = useState(false);
  const startSeed = useBlueprint((state) => state.startSeed);
  const startCustomCase = useBlueprint((state) => state.startCustomCase);
  const openBlueprint = useBlueprint((state) => state.openBlueprint);
  const projects = useBlueprint((state) => state.projects);
  const [query, setQuery] = useState("");
  const [route, setRoute] = useState<EntryRoute>("operation");
  const spec = routeSpec(route);
  // UX-01: the intent is declared with the route. Switching the route rewrites
  // the path only; every value the reader typed is kept.
  const [draft, setDraft] = useState<IntentDraft>(() => emptyIntentDraft(spec.intentPath));
  // Route changes rewrite the path synchronously in the click handler. An effect
  // ran after paint, so a fast form fill + start could send the previous route's
  // path; the submit path also pins the currently selected route as a backstop.
  const chooseRoute = (entry: EntryRoute) => {
    setRoute(entry);
    const path = routeSpec(entry).intentPath;
    setDraft((current) => (current.path === path ? current : { ...current, path }));
  };
  // Unscoped legacy browser entries are never read, overwritten or removed.
  const [word, setWord] = useState("");
  const [sourceTitle, setSourceTitle] = useState("");
  const [sourceText, setSourceText] = useState("");
  // Company material starts private; sharing is an explicit choice.
  const [sourceScope, setSourceScope] = useState<"private" | "shareable">(
    "private",
  );
  // Origin and permission are two questions: where the text came from, and who
  // may read it. A public attribution is not permission to share annotations.
  const [origin, setOrigin] = useState<"own" | "public">("own");
  const [author, setAuthor] = useState("");
  const [url, setUrl] = useState("");
  const online = useOnline();
  useEffect(() => {
    function clear() {
      setWord(""); setSourceTitle(""); setSourceText(""); setSourceScope("private");
      setOrigin("own"); setAuthor(""); setUrl(""); setQuery("");
      setDraft(current => emptyIntentDraft(current.path));
    }
    function visibility() { if (document.hidden) clear(); }
    function warn(event: BeforeUnloadEvent) {
      if (word || sourceText || sourceTitle || author || url) { event.preventDefault(); event.returnValue = ""; }
    }
    const unsubscribe = useBlueprint.subscribe((next, prev) => {
      if (next.blueprintId !== prev.blueprintId || next.branchId !== prev.branchId) clear();
    });
    window.addEventListener("pagehide", clear);
    window.addEventListener("beforeunload", warn);
    document.addEventListener("visibilitychange", visibility);
    return () => {
      unsubscribe();
      window.removeEventListener("pagehide", clear);
      window.removeEventListener("beforeunload", warn);
      document.removeEventListener("visibilitychange", visibility);
    };
  }, [word, sourceTitle, sourceText, author, url]);

  /**
   * A complete form travels with whichever start is clicked. An incomplete one
   * is not a blocker: a learner may explore, and the board then says there is no
   * intent yet.
   */
  const pendingIntent = (
    action: StartAction,
    extras: { pack_id?: string | null } = {},
  ): IntentFields | undefined =>
    validateDraft(draft).ok
      ? intentFieldsOf(
          { ...draft, path: spec.intentPath, start_mode: startModeOf(action) },
          extras,
        )
      : undefined;
  const sourceForm = (
    <div id="source-route">
      <h3>Use my source</h3>
      <p className="hint">
        A named hypothesis and one pasted source are enough to start. The source becomes its own
        versioned record; every claim you bind to it keeps its offsets.
      </p>
      <label className="mini-field" htmlFor="custom-word">
        <span>One word for the decision</span>
        <input id="custom-word" type="text" value={word} onChange={(event) => setWord(event.target.value)} />
      </label>
      <label className="mini-field" htmlFor="custom-source-title">
        <span>Source title</span>
        <input
          id="custom-source-title"
          type="text"
          value={sourceTitle}
          onChange={(event) => setSourceTitle(event.target.value)}
        />
      </label>
      <label className="mini-field" htmlFor="custom-source-origin">
        <span>Where did this text come from?</span>
        <select
          id="custom-source-origin"
          value={origin}
          onChange={(event) => setOrigin(event.target.value as "own" | "public")}
        >
          <option value="own">My own or my employer's material (a note, record or message)</option>
          <option value="public">A public document or posting</option>
        </select>
      </label>
      {origin === "public" && (
        <fieldset className="mini-field" id="custom-source-attribution">
          <legend>Attribution for the public source</legend>
          <label className="mini-field" htmlFor="custom-source-author">
            <span>Publisher or author</span>
            <input
              id="custom-source-author"
              type="text"
              value={author}
              onChange={(event) => setAuthor(event.target.value)}
            />
          </label>
          <label className="mini-field" htmlFor="custom-source-url">
            <span>Link to the original</span>
            <input
              id="custom-source-url"
              type="text"
              value={url}
              onChange={(event) => setUrl(event.target.value)}
            />
          </label>
          <p className="hint" id="source-attribution-hint">
            Crediting a public source says where it came from. It does not give you or anyone
            else permission to share your own annotations on it; that is the setting below.
          </p>
        </fieldset>
      )}
      <label className="mini-field" htmlFor="custom-source-scope">
        <span>Who can read this source and your notes on it?</span>
        <select
          id="custom-source-scope"
          value={sourceScope}
          onChange={(event) => setSourceScope(event.target.value as "private" | "shareable")}
        >
          <option value="private">Private — stays on this machine</option>
          <option value="shareable">Shareable — may appear in an exported document</option>
        </select>
      </label>
      <p className="hint" id="source-scope-hint">
        {sourceScope === "private"
          ? "Private is the default for company material. Its excerpts never leave this machine and the numbers it supports are withheld from outward documents until a reviewer clears them."
          : "Shareable lets reviewed excerpts appear in a document you export or print. Choose it only for public or cleared material."}
      </p>
      <label className="mini-field" htmlFor="custom-source-text">
        <span>Paste a posting, note or record</span>
        <textarea
          id="custom-source-text"
          rows={4}
          value={sourceText}
          onChange={(event) => setSourceText(event.target.value)}
        />
      </label>
      {!online && (
        <p role="status" id="offline-notice" className="hint">
          You are offline. Your draft stays in this tab only. Starting a case needs the local
          AXIOM server, so nothing is saved until the connection returns.
        </p>
      )}
      <p className="hint" id="source-limit-hint">
        Keep this tab visible. Hiding or reloading clears unsaved text. Sources are limited to 200,000 characters.
      </p>
      <button
        id="start-custom"
        type="button"
        className="button"
        disabled={!word.trim()}
        onClick={() => {
          void startCustomCase(
            {
              word,
              sourceTitle,
              text: sourceText,
              shareScope: sourceScope,
              origin,
              author,
              url,
            },
            // The source row is created after the board, so the intent names no
            // source_id at creation; the store links it once the source exists.
            pendingIntent({ kind: "source" }),
          );
          onClose?.();
        }}
      >
        Start this decision
      </button>
    </div>
  );
  // Search first, then the route's own slice: a route narrows the catalogue,
  // it never invents a case that is not in it.
  const packs = packsForRoute(route, searchPacks(query));
  const body = (
    <section className={onClose ? "drawer__body" : "library"} aria-label="Scenario library" id="scenario-library">
      {/* Handbook section 3: three entry points, each with its own first input. */}
      <div className="segmented segmented--three" role="group" aria-label="Entry point" id="entry-routes">
        {ENTRY_ROUTES.map((entry) => (
          <button
            key={entry.id}
            id={`route-${entry.id}`}
            type="button"
            aria-pressed={route === entry.id}
            onClick={() => chooseRoute(entry.id)}
          >
            {entry.label}
          </button>
        ))}
      </div>
      <p id="route-prompt">
        <strong>{spec.prompt}</strong>
      </p>
      <p id="route-hint" className="hint">
        {spec.hint}
      </p>
      <p id="route-promise" className="small">
        {spec.promise}
      </p>
      <IntentForm
        draft={draft}
        onChange={setDraft}
        onSave={async () => ({
          ok: true,
          message: "Intent ready — it is attached when you start a case.",
        })}
      />
      {route === "role" && sourceForm}

      <label className="mini-field" htmlFor="library-search">
        <span>Search by business problem, industry or unit</span>
        <input
          id="library-search"
          type="search"
          value={query}
          placeholder="e.g. invoice exception, orders, promise a date"
          onChange={(event) => setQuery(event.target.value)}
        />
      </label>

      <ul className="library__cards" id="library-cards">
        {packs.map((pack: ScenarioPack) => (
          <li key={pack.id} data-pack={pack.id} className="library__card">
            <div className="library__head">
              <strong>{pack.title}</strong>
              <span className="chip chip--fixture">{pack.industry}</span>
            </div>
            <p>{pack.decision}</p>
            <p className="small muted">
              Unit: {pack.unit} · Payer or beneficiary: {pack.beneficiary} · Release owner:{" "}
              {pack.releaseOwner} · {metricLabel(pack.mainMetric)}
            </p>
            <p className="small muted">Exception: {pack.exception}</p>
            <p className="small muted">Artifact: {pack.artifact}</p>
            <button
              id={`pack-${pack.id}`}
              type="button"
              className="button"
              disabled={openingPack !== null}
              aria-busy={openingPack === pack.id}
              onClick={async (event) => {
                const button = event.currentTarget;
                const before = useBlueprint.getState().blueprintId;
                setOpeningPack(pack.id);
                setPackFailed(false);
                try {
                  // A case can have the very same card names as the board
                  // underneath. Keep the drawer over it until the new ID lands.
                  await startPack(pack.id, pendingIntent({ kind: "pack" }, { pack_id: pack.id }));
                  if (!button.isConnected) return;
                  const current = useBlueprint.getState().blueprintId;
                  if (current && current !== before) onClose?.();
                  else setPackFailed(true);
                } catch {
                  setPackFailed(true);
                } finally {
                  setOpeningPack(null);
                }
              }}
            >
              Open this case
            </button>
          </li>
        ))}
        {packFailed && <p role="alert">The case did not open. Check your connection or save the current board and retry.</p>}
      {packs.length === 0 && (
          <li className="hint" id="library-empty">
            No case matches that search yet. Start a blank decision or paste your own source.
          </li>
        )}
      </ul>

      <h3>Training cases</h3>
      <div className="start-choices">
        <button
          id="start-seed"
          type="button"
          className="button button--quiet"
          onClick={() => void startSeed("shelf", undefined, pendingIntent({ kind: "seed", seed: "shelf" }))}
        >
          Try the shelf-label seed
        </button>
        <button
          id="start-accounting"
          type="button"
          className="button button--quiet"
          onClick={() => void startSeed("accounting", undefined, pendingIntent({ kind: "seed", seed: "accounting" }))}
        >
          Trace a bookkeeping packet
        </button>
        <button
          id="start-blank"
          type="button"
          className="button button--quiet"
          onClick={() => void startSeed("blank", word, pendingIntent({ kind: "blank" }))}
        >
          Start from one word
        </button>
        <input
          id="start-word"
          type="text"
          aria-label="One word for the case"
          placeholder="e.g. logistics"
          value={word}
          onChange={(event) => setWord(event.target.value)}
        />
      </div>

      {route !== "role" && sourceForm}


      {projects.length > 0 && (
        <>
          <h3>Reopen a recent investigation</h3>
          <ul className="library__recent" id="library-recent">
            {projects.slice(0, 5).map((project) => (
              <li key={project.id}>
                <button
                  id={`reopen-${project.id}`}
                  type="button"
                  className="button button--quiet"
                  onClick={() => {
                    void openBlueprint(project.id);
                    onClose?.();
                  }}
                >
                  {project.title}
                </button>
                <span className="small muted"> {project.branches.length} branch(es)</span>
              </li>
            ))}
          </ul>
        </>
      )}
      <p className="hint">
        {listPacks().length} catalog case(s) in this release. A later pack reuses this route; it
        never gets its own simulator.
      </p>
    </section>
  );

  if (!onClose) return body;
  return (
    <div className="drawer" role="dialog" aria-modal="true" aria-label="Scenario library" id="library-panel">
      <header className="drawer__head">
        <h2>Cases</h2>
        <button type="button" className="quiet small" onClick={onClose}>
          Close
        </button>
      </header>
      {body}
    </div>
  );
}