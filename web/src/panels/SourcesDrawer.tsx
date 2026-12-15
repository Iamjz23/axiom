import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { api, type SourceSummary } from "../api/client";
import type { CaseGuard } from "../state/useCaseDraft";
import { useQuoteAttachment } from "./useQuoteAttachment";
import { readCaseReceipt } from "../api/caseIntake";
import { useBlueprint } from "../state/blueprint";

/**
 * A source is immutable text plus its hash. The only thing the model sees is
 * a selected excerpt, and the only quote that counts is one whose exact
 * characters appear inside that excerpt. This drawer proves that boundary.
 */
export function SourcesDrawer({
  onClose,
  focus = null,
  caseReceipt, guard = (job) => job(),
  returnTo = null,
}: {
  onClose: () => void;
  caseReceipt?:string;
  guard?:CaseGuard;
  /** UX-04: the connection the reader came from; the button restores its selection. */
  returnTo?: { label: string; onReturn: () => void } | null;
  /** A claim's anchored version and offsets, so the exact locator reopens. */
  focus?: { id: string; start: number; end: number } | null;
}) {
  const blueprintId = useBlueprint((state) => state.blueprintId);
  const sources = useBlueprint((state) => state.sources);
  const refreshSources = useBlueprint((state) => state.refreshSources);
  const addSource = useBlueprint((state) => state.addSource);
  const branchId = useBlueprint(state => state.branchId);
  const rev = useBlueprint(state => state.rev);
  const loading = useRef(0);
  const suspended = useRef(document.hidden);
  const spanRef = useRef<{ start: number; end: number; text: string } | null>(null);
  const [checking,setChecking] = useState(false);
  const current = (ticket: number) => ticket === loading.current && !document.hidden && !suspended.current &&
    useBlueprint.getState().blueprintId === blueprintId && useBlueprint.getState().branchId === branchId;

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
  const [error, setError] = useState<string | null>(null);
  const [opened, setOpened] = useState<{ revision: number; receipt: string } | null>(null);
  const closePrivate = () => {
    ++loading.current;
    spanRef.current = null;
    setSelected(null); setBody(""); setOpened(null); setChecking(false);
  };
  const claim = useQuoteAttachment(selected, body, setError, closePrivate, opened);
  const { result, attached } = claim;
  const [busy, setBusy] = useState(false);
  const [sourceKey, setSourceKey] = useState<string | null>(null);

  // Establish the lifetime fence before the first read. A late response must
  // never put a purged quote, selection or tentative paste back into the DOM.
  useLayoutEffect(() => {
    const clear = () => {
      claim.reset(); closePrivate();
      setTitle(""); setText(""); setAuthor(""); setShare("private");
      setPurpose(""); setPeriod(""); setRegion(""); setOwnerRole(""); setRefresh("");
      setError(null); setBusy(false); setSourceKey(null);
    };
    const hide = () => { suspended.current = true; clear(); };
    const show = () => { suspended.current = document.hidden; };
    const visible = () => document.hidden ? hide() : show();
    clear(); show();
    window.addEventListener("pagehide",hide);
    window.addEventListener("pageshow",show);
    document.addEventListener("visibilitychange",visible);
    return () => {
      ++loading.current;
      window.removeEventListener("pagehide",hide);
      window.removeEventListener("pageshow",show);
      document.removeEventListener("visibilitychange",visible);
    };
  },[blueprintId,branchId]);
  const known = (detail:SourceSummary) => useBlueprint.getState().sources.some(s =>
    s.id === detail.id && s.sha256 === detail.sha256 && s.version === detail.version &&
    s.source_type === detail.source_type && s.share_scope === detail.share_scope && s.source_key === detail.source_key);
  useLayoutEffect(() => {
    if (selected?.source_type === "case_record" && !known(selected)) {
      claim.reset(); closePrivate(); setError("Reopen the record to check the current version.");
    }
  },[selected,sources]);

  useEffect(() => {
    if (blueprintId) void refreshSources().catch(() => setError("Could not refresh the source list."));
  }, [blueprintId, refreshSources]);

  useEffect(() => {
    if (!selected || selected.source_type !== "case_record" || !branchId || !opened) return;
    const ticket = loading.current;
    let live = true;
    const revoke = () => {
      if (live && current(ticket)) {
        claim.reset(); closePrivate();
        setError("Reopen the record to check the current version.");
      }
    };
    let last = 0;
    const check = () => {
      if (!current(ticket)) return;
      const serial = ++last;
      setChecking(true); claim.reset(false);
      void readCaseReceipt(branchId, rev, opened.revision === rev ? opened.receipt : undefined)
        .then(packet => {
          if (serial !== last || !live || !current(ticket)) return;
          if (!known(selected) || packet.source_id !== selected.id || packet.source_sha256 !== selected.sha256 ||
              packet.source.text !== body || useBlueprint.getState().rev !== rev ||
              (opened.revision === rev && packet.receipt !== opened.receipt)) return revoke();
          if (opened.revision !== rev) setOpened({revision:rev,receipt:packet.receipt});
          setChecking(false);
        }).catch(() => { if (serial === last) revoke(); });
    };
    if (opened.revision !== rev) check();
    const timer = window.setInterval(check, 60_000);
    window.addEventListener("focus", check);
    return () => {
      live = false;
      window.clearInterval(timer);
      window.removeEventListener("focus", check);
    };
  }, [selected, opened, branchId, rev]);

  const save = async () => {
    setError(null);
    if (!title.trim() || !text.trim()) {
      setError("A source needs a title and some text.");
      return;
    }
    const ticket = ++loading.current;
    claim.reset();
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
      if (!current(ticket)) return;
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
      spanRef.current = null;
    } catch (problem) {
      if (current(ticket)) setError("Could not save the source. Review the record and try again.");
    } finally {
      setBusy(false);
    }
  };

  const open = async (source: SourceSummary, span?: { start: number; end: number }) => {
    const ticket = ++loading.current;
    setError(null);
    claim.reset();
    if (!current(ticket)) return;
    // Selecting the same freshly saved ordinary source preserves its
    // current selection. A private receipt always requires a new check.
    if (source.source_type === "case_record" || selected?.id !== source.id || !known(selected)) {
      setSelected(null); setBody(""); setOpened(null); setChecking(false); spanRef.current = null;
    }
    try {
      if (source.source_type === "case_record" && !branchId) throw new Error();
      const packet = source.source_type === "case_record" && branchId ? await readCaseReceipt(branchId, rev,caseReceipt) : null;
      const detail = packet ? packet.source : await api.readSource(source.id);
      if (!current(ticket)) return;
      if (!known(source) || (packet && caseReceipt && packet.receipt !== caseReceipt) || detail.id !== source.id || detail.sha256 !== source.sha256 || detail.version !== source.version ||
          detail.share_scope !== source.share_scope ||
          (source.source_type === "case_record" && useBlueprint.getState().rev !== rev)) throw new Error();
      setOpened(packet ? {revision: rev, receipt: packet.receipt} : null);
      setSelected(detail);
      setBody(detail.text);
      setSourceKey(null);
      spanRef.current = span ? { ...span, text: detail.text } : null;
    } catch {
      if (!current(ticket)) return;
      setSelected(null);
      setBody("");
      setError("The source could not be confirmed. Reopen Evidence to refresh.");
    }
  };

  // A focus request from a claim: open that version, at that span.
  useEffect(() => {
    if (!focus) return;
    const source = sources.find((entry) => entry.id === focus.id);
    if (source) void open(source, { start: focus.start, end: focus.end });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [focus?.id, focus?.start, focus?.end, sources.length]);

  // The stored offsets are code points (the server counts them); a textarea
  // selects UTF-16 units, and an emoji is one code point but two units.
  useEffect(() => {
    const span = spanRef.current;
    if (!span || body !== span.text) return;
    const area = claim.area.current;
    if (!area) return;
    const points = Array.from(span.text);
    const toUnits = (index: number) => points.slice(0, index).join("").replace(/\r\n?/g, "\n").length;
    area.focus();
    area.setSelectionRange(toUnits(span.start), toUnits(span.end));
    area.scrollTop = Math.max(0, (span.start / Math.max(1, points.length)) * area.scrollHeight - 40);
    spanRef.current = null;
  }, [body, selected, claim.area]);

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

      <section className="drawer__body source-workspace">
        <h3>Paste a source</h3>
        <p className="hint">Unsaved text clears when you hide or close this view.</p>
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
          <textarea id="source-text" rows={5} autoComplete="off" spellCheck={false} value={text} onChange={(event) => setText(event.target.value)} />
        </label>
        <details className="source-metadata"><summary>Collection details (optional)</summary>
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
        </details>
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
        <button id="save-source" type="button" className="button" disabled={busy} onClick={() => guard(() => void save(), true)}>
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

        {checking && <p role="status">Checking access…</p>}
        {selected && !checking && (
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
            {selected.source_type === "case_record" ? <p className="hint">Private case record · locked to this project. Attaching a claim changes the board revision. Links and draft fields do not transfer.</p> :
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
                onClick={() => guard(async () => {
                  try {
                    const ticket = ++loading.current;
                    claim.reset();
                    const next =
                      selected.share_scope === "shareable" ? "private" : "shareable";
                    const updated = await api.setSourceShare(selected.id, next);
                    if (!current(ticket) || updated.id !== selected.id || updated.sha256 !== selected.sha256) return;
                    setSelected(updated);
                    await refreshSources();
                  } catch (problem) {
                    setError(
                      "Could not change the share scope.",
                    );
                  }
                },true)}
              >
                {selected.share_scope === "shareable" ? "Make private" : "Make shareable"}
              </button>
              {sourceKey && (
                <span id="versioning-note" className="chip chip--fixture">
                  saving as a new version
                </span>
              )}
            </div>}
            <label className="mini-field" htmlFor="source-body"><span>Select a quote · 8–240 characters</span></label>
            <textarea ref={claim.area} id="source-body" className="source-body" readOnly value={body} rows={7} onSelect={claim.onSelect} />
            {!claim.locked && <label className="mini-field" htmlFor="claim-target">
              <span>Attach evidence to</span>
              <select id="claim-target" value={claim.target} onChange={event => {
                claim.reset();
                claim.setTarget(event.target.value);
                setError(null);
              }}>
                <option value="">Standalone claim</option>
                {claim.eligible.map((node, index) =>
                  <option key={node.id} value={node.id}>{index+1}. {node.data.title} · {node.data.family}</option>)}
              </select>
            </label>}
            <button id="use-selection" type="button" className="button button--quiet"
              disabled={claim.pending || !claim.unchanged || busy || !claim.saved} onClick={() => void claim.check()}>
              Check selected quote
            </button>
            {result && (
              <div id="locate-result" className={`locate locate--${result.status}`}>
                <strong role="status">{result.status}</strong>{result.status === "matched" && " · Exact text, not proof of the claim."}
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
            {result?.status === "matched" && result.span && (claim.locked
              ? <p className="hint">This version is read-only. Attach evidence on an editable branch.</p>
              : <button id="attach-claim" type="button" className="button" disabled={claim.pending || !claim.saved}
                  onClick={() => guard(token => void claim.attach(token),true)}>
                  {claim.recipient ? "Attach to " + claim.recipient.data.title : "Add standalone claim"}
                </button>)}
            {attached && <p id="attach-note" role="status" className="hint">{attached}</p>}
          </section>
        )}
      </section>
    </div>
  );
}
