import { useEffect, useRef, useState } from "react";
import { api, type LocateResult, type SourceSummary } from "../api/client";
import { useBlueprint } from "../state/blueprint";

/**
 * A source is immutable text plus its hash. The only thing the model sees is
 * a selected excerpt, and the only quote that counts is one whose exact
 * characters appear inside that excerpt. This drawer proves that boundary.
 */
export function SourcesDrawer({
  onClose,
  focus = null,
  returnTo = null,
}: {
  onClose: () => void;
  /** UX-04: the connection the reader came from; the button restores its selection. */
  returnTo?: { label: string; onReturn: () => void } | null;
  /** A claim's anchored version and offsets, so the exact locator reopens. */
  focus?: { id: string; start: number; end: number } | null;
}) {
  const blueprintId = useBlueprint((state) => state.blueprintId);
  const sources = useBlueprint((state) => state.sources);
  const refreshSources = useBlueprint((state) => state.refreshSources);
  const addSource = useBlueprint((state) => state.addSource);
  const addEvidence = useBlueprint((state) => state.addEvidence);

  const [title, setTitle] = useState("");
  const [text, setText] = useState("");
  const [author, setAuthor] = useState("");
  const [share, setShare] = useState<"private" | "shareable">("private");
  // DATA-3: why the record exists, where and when it applies, and who owns it.
  const [purpose, setPurpose] = useState("");
  const [region, setRegion] = useState("");
  const [period, setPeriod] = useState("");
  const [ownerRole, setOwnerRole] = useState("");
  const [refresh, setRefresh] = useState("");
  const [selected, setSelected] = useState<SourceSummary | null>(null);
  const [body, setBody] = useState("");
  const [result, setResult] = useState<LocateResult | null>(null);
  const [attached, setAttached] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [sourceKey, setSourceKey] = useState<string | null>(null);

  useEffect(() => {
    if (blueprintId) void refreshSources();
  }, [blueprintId, refreshSources]);

  const save = async () => {
    setError(null);
    if (!title.trim() || !text.trim()) {
      setError("A source needs a title and some text.");
      return;
    }
    setBusy(true);
    try {
      const source = await addSource({
        title: title.trim(),
        text,
        author: author.trim() || null,
        source_type: "pasted",
        share_scope: share,
        source_key: sourceKey,
        purpose: purpose.trim() || null,
        region: region.trim() || null,
        applicable_period: period.trim() || null,
        owner_role: ownerRole.trim() || null,
        refresh_policy: refresh.trim() || null,
      });
      setTitle("");
      setText("");
      setAuthor("");
      setPurpose("");
      setRegion("");
      setPeriod("");
      setOwnerRole("");
      setRefresh("");
      setSourceKey(null);
      setSelected(source as SourceSummary);
      setBody(text);
      setResult(null);
    } catch (problem) {
      setError(problem instanceof Error ? problem.message : "Could not save the source.");
    } finally {
      setBusy(false);
    }
  };

  const open = async (source: SourceSummary, span?: { start: number; end: number }) => {
    setError(null);
    setResult(null);
    try {
      const detail = await api.readSource(source.id);
      setSelected(source);
      setBody(detail.text);
      if (sourceKey) setSourceKey(null);
      if (span) {
        // The selection is applied by the effect below, once the textarea holds
        // this text: a requestAnimationFrame raced the render under load.
        spanRef.current = { start: span.start, end: span.end, text: detail.text };
      } else {
        spanRef.current = null;
      }
    } catch (problem) {
      setError(problem instanceof Error ? problem.message : "Could not read the source.");
    }
  };

  // A focus request from a claim: open that version, at that span.
  useEffect(() => {
    if (!focus) return;
    const source = sources.find((entry) => entry.id === focus.id);
    if (source) void open(source, { start: focus.start, end: focus.end });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [focus?.id, focus?.start, focus?.end, sources.length]);

  const spanRef = useRef<{ start: number; end: number; text: string } | null>(null);
  const appliedRef = useRef<string | null>(null);

  // The stored offsets are code points (the server counts them); a textarea
  // selects UTF-16 units, and an emoji is one code point but two units.
  useEffect(() => {
    const span = spanRef.current;
    if (!span || body !== span.text) return;
    const key = `${span.start}-${span.end}`;
    if (appliedRef.current === key) return;
    const area = document.getElementById("source-body") as HTMLTextAreaElement | null;
    if (!area) return;
    const points = Array.from(span.text);
    const toUnits = (index: number) => points.slice(0, index).join("").length;
    area.focus();
    area.setSelectionRange(toUnits(span.start), toUnits(span.end));
    area.scrollTop = Math.max(0, (span.start / Math.max(1, points.length)) * area.scrollHeight - 40);
    appliedRef.current = key;
  }, [body]);

  const useSelection = async () => {
    if (!selected) return;
    const area = document.getElementById("source-body") as HTMLTextAreaElement | null;
    if (!area) return;
    const start = area.selectionStart;
    const end = area.selectionEnd;
    if (start === end) {
      setError("Select a sentence in the source text first.");
      return;
    }
    const quote = body.slice(start, end);
    const startPoint = Array.from(body.slice(0, start)).length;
    const endPoint = startPoint + Array.from(quote).length;
    setError(null);
    setAttached(null);
    try {
      const located = await api.locate(selected.id, {
        start: startPoint,
        end: endPoint,
        quote,
      });
      setResult(located);
    } catch (problem) {
      setError(problem instanceof Error ? problem.message : "Could not check the quote.");
    }
  };

  const attachClaim = () => {
    if (!selected || !result?.context || !result.span) return;
    const context = result.context;
    const id = addEvidence({
      title: `${selected.title}: claim`,
      quote: context.match,
      sourceId: selected.id,
      sourceTitle: selected.title,
      sourceStart: result.span.start,
      sourceEnd: result.span.end,
      sourceSha256: result.source_sha256,
      quoteContext: `${context.prefix}${context.match}${context.suffix}`,
      attachTo: useBlueprint.getState().selectedId,
    });
    setAttached(id);
  };

  return (
    <div className="drawer" role="dialog" aria-modal="true" aria-label="Sources">
      <header className="drawer__head">
        <h2>Sources</h2>
        {returnTo ? (
          <button
            id="return-to-connection"
            type="button"
            className="button button--quiet"
            onClick={returnTo.onReturn}
          >
            Return to this connection
            <span className="visually-hidden">: {returnTo.label}</span>
          </button>
        ) : null}
        <button type="button" className="quiet small" onClick={onClose}>
          Close
        </button>
      </header>

      <section className="drawer__body">
        <h3>Paste a source</h3>
        <label className="mini-field" htmlFor="source-title">
          <span>Title</span>
          <input id="source-title" type="text" value={title} onChange={(event) => setTitle(event.target.value)} />
        </label>
        <label className="mini-field" htmlFor="source-author">
          <span>Author or origin</span>
          <input id="source-author" type="text" value={author} onChange={(event) => setAuthor(event.target.value)} />
        </label>
        <label className="mini-field" htmlFor="source-text">
          <span>Text</span>
          <textarea id="source-text" rows={5} value={text} onChange={(event) => setText(event.target.value)} />
        </label>
        <label className="mini-field" htmlFor="source-purpose">
          <span>Why this record was collected</span>
          <input
            id="source-purpose"
            type="text"
            value={purpose}
            onChange={(event) => setPurpose(event.target.value)}
          />
        </label>
        <div className="row">
          <label className="mini-field" htmlFor="source-region">
            <span>Region</span>
            <input
              id="source-region"
              type="text"
              value={region}
              onChange={(event) => setRegion(event.target.value)}
            />
          </label>
          <label className="mini-field" htmlFor="source-period">
            <span>Applicable period</span>
            <input
              id="source-period"
              type="text"
              value={period}
              onChange={(event) => setPeriod(event.target.value)}
            />
          </label>
        </div>
        <div className="row">
          <label className="mini-field" htmlFor="source-owner">
            <span>Owner role</span>
            <input
              id="source-owner"
              type="text"
              value={ownerRole}
              onChange={(event) => setOwnerRole(event.target.value)}
            />
          </label>
          <label className="mini-field" htmlFor="source-refresh">
            <span>Refresh policy</span>
            <input
              id="source-refresh"
              type="text"
              value={refresh}
              onChange={(event) => setRefresh(event.target.value)}
            />
          </label>
        </div>
        <label className="mini-field" htmlFor="source-share">
          <span>Share scope</span>
          <select
            id="source-share"
            value={share}
            onChange={(event) => setShare(event.target.value as "private" | "shareable")}
          >
            <option value="private">private</option>
            <option value="shareable">shareable</option>
          </select>
        </label>
        <button id="save-source" type="button" className="button" disabled={busy} onClick={() => void save()}>
          Save source
        </button>
        {error && (
          <p id="source-error" role="alert" className="error-text">
            {error}
          </p>
        )}

        <h3>Saved versions</h3>
        <ul className="source-list" id="source-list">
          {sources.map((source) => (
            <li key={source.id}>
              <button type="button" id={`source-${source.id}`} onClick={() => void open(source)}>
                {source.title}
              </button>
              <span className="small muted">
                v{source.version} · {source.captured_at.slice(0, 10)} · {source.share_scope}
              </span>
            </li>
          ))}
          {sources.length === 0 && <li className="hint">No sources yet.</li>}
        </ul>

        {selected && (
          <section className="source-reader">
            <h3>{selected.title}</h3>
            <p className="small muted" id="source-version">
              v{selected.version} · {selected.sha256.slice(0, 16)}… · {selected.share_scope} · select a sentence
              {sources.some(
                (entry) => entry.source_key === selected.source_key && entry.version > selected.version,
              )
                ? " · this is the version the claim was anchored to, not the latest"
                : ""}
            </p>
            <p className="small muted" id="source-context">
              {selected.purpose ?? "purpose not stated"} · {selected.region ?? "region not stated"} ·{" "}
              {selected.applicable_period ?? "period not stated"} · owner{" "}
              {selected.owner_role ?? "not stated"} · refresh{" "}
              {selected.refresh_policy ?? "not stated"}
            </p>
            <div className="row">
              <button
                id="new-version-source"
                type="button"
                className="button button--quiet"
                onClick={() => {
                  setTitle(selected.title);
                  setText(body);
                  setAuthor(selected.author ?? "");
                  setShare(selected.share_scope === "shareable" ? "shareable" : "private");
                  setSourceKey(selected.source_key);
                }}
              >
                New version
              </button>
              <button
                id="toggle-source-share"
                type="button"
                className="button button--quiet"
                onClick={async () => {
                  try {
                    const next =
                      selected.share_scope === "shareable" ? "private" : "shareable";
                    const updated = await api.setSourceShare(selected.id, next);
                    setSelected(updated);
                    await refreshSources();
                  } catch (problem) {
                    setError(
                      problem instanceof Error ? problem.message : "Could not change the share scope.",
                    );
                  }
                }}
              >
                {selected.share_scope === "shareable" ? "Make private" : "Make shareable"}
              </button>
              {sourceKey && (
                <span id="versioning-note" className="chip chip--fixture">
                  saving as a new version
                </span>
              )}
            </div>
            <textarea id="source-body" className="source-body" readOnly value={body} rows={7} />
            <button id="use-selection" type="button" className="button button--quiet" onClick={() => void useSelection()}>
              Check selected quote
            </button>
            {result && (
              <div id="locate-result" className={`locate locate--${result.status}`} role="status">
                <strong>{result.status}</strong>
                {result.context ? (
                  <p>
                    …{result.context.prefix}
                    <mark>{result.context.match}</mark>
                    {result.context.suffix}…
                  </p>
                ) : (
                  <p>
                    {result.status === "ambiguous"
                      ? "That phrase occurs more than once in the excerpt; select a longer one."
                      : "Those exact characters are not inside the selected excerpt."}
                  </p>
                )}
              </div>
            )}
            {result?.status === "matched" && result.span && (
              <div className="row">
                <button id="attach-claim" type="button" className="button" onClick={attachClaim}>
                  Attach as claim card
                </button>
                {attached && (
                  <span id="attach-note" className="hint">
                    Attached as {attached}; the claim keeps its source version, span and hash.
                  </span>
                )}
              </div>
            )}
          </section>
        )}
      </section>
    </div>
  );
}
