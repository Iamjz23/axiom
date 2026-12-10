import { useMemo, useState } from "react";
import {
  api,
  type ImportMapping,
  type ImportPreview,
  type ImportReceipt,
  type ObservedSequences,
} from "../api/client";
import { formatMoney } from "../domain/format";
import {
  RECORD_COUNT_CAVEAT,
  recordLabel,
  recordRange,
  recordText,
  sourceLines,
} from "../domain/importLocator";
import { useBlueprint } from "../state/blueprint";

const EMPTY: ImportMapping = {
  case_key: "",
  currency: "GBP",
  quantity: "",
  unit_price: "",
  activity: "",
  parent_key: "",
  timestamp: "",
  time_format: "",
  time_zone: "",
  locale: "en-CA",
  delimiter: ",",
};

/**
 * Column names are read from the pasted header so the mapping is a choice, not a guess.
 * The first record is read the way the server reads it: quotes keep a delimiter inside
 * one name, a leading byte-order mark is dropped (R6-4), and a lone `\r` ends a line.
 */
export function columnsOf(text: string, delimiter: string): string[] {
  const source = text.replace(/^\ufeff/, "").replace(/\r(?!\n)/g, "\n");
  const names: string[] = [];
  let cell = "";
  let quoted = false;
  let started = false;
  for (let index = 0; index < source.length; index += 1) {
    const char = source[index];
    if (quoted) {
      if (char === '"' && source[index + 1] === '"') {
        cell += '"';
        index += 1;
      } else if (char === '"') {
        quoted = false;
      } else {
        cell += char;
      }
    } else if (char === '"' && cell === "") {
      quoted = true;
    } else if (char === delimiter) {
      names.push(cell.trim());
      cell = "";
      started = true;
    } else if (char === "\n" || char === "\r") {
      if (cell.trim() === "" && !started) continue; // blank leading lines
      break;
    } else {
      cell += char;
    }
  }
  names.push(cell.trim());
  return names.filter(Boolean);
}

/**
 * Handbook section 4/9 item 4: a preview names detected types, collisions,
 * missing counts, exclusions and the projected cohort, and writes nothing.
 * Acceptance stores the file as one immutable source version and one receipt;
 * the same file and mapping return that receipt instead of importing twice.
 */
export function ImportReview({ onClose }: { onClose: () => void }) {
  const blueprintId = useBlueprint((state) => state.blueprintId);
  const refreshSources = useBlueprint((state) => state.refreshSources);
  const [text, setText] = useState("");
  // A streamed file is staged on the service; the text box is the small path.
  const [staged, setStaged] = useState<{ id: string; bytes: number; sha256: string } | null>(null);
  const [mapping, setMapping] = useState<ImportMapping>(EMPTY);
  const [preview, setPreview] = useState<ImportPreview | null>(null);
  const [receipt, setReceipt] = useState<ImportReceipt | null>(null);
  // DATA-3: observed order from the stored trace, never a causal claim.
  const [sequences, setSequences] = useState<ObservedSequences | null>(null);
  const [sequencesError, setSequencesError] = useState<string | null>(null);
  // Handbook 5 step 7: "A reviewer can reopen a source or row behind a claim."
  const [reopened, setReopened] = useState<{
    caseKey: string;
    rows: Array<{ locator: string; activity: string; text: string; recordCount: boolean }>;
    sourceTitle: string;
    sourceVersion: number | null;
    ordering: string;
    parentKey: string | null;
    siblings: string[];
  } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  // A staged file's header is read from its own first bytes, so the mapping is a
  // choice for a streamed file too.
  const [header, setHeader] = useState("");
  const columns = useMemo(
    () => columnsOf(text || header, mapping.delimiter ?? ","),
    [text, header, mapping.delimiter],
  );

  /**
   * Read the stored events for one case and the exact lines they came from, so
   * a reviewer can check the row behind a claim rather than trusting a count.
   */
  const reopenCase = async (caseKey: string) => {
    if (!blueprintId) return;
    setError(null);
    setBusy(true);
    try {
      const trace = await api.readImportTrace(blueprintId, caseKey);
      // A case can sit in more than one import (a weekly re-export): each event is
      // read against the file ITS import froze, not the first event's file.
      const sources = new Map<string, { lines: string[]; title: string; version: number | null }>();
      for (const importId of new Set(trace.events.map((event) => event.import_id))) {
        const detail = await api.readImportReceipt(blueprintId, importId);
        if (detail.source) {
          sources.set(importId, {
            lines: sourceLines(detail.source.text),
            title: detail.source.title,
            version: detail.source.version,
          });
        }
      }
      const first = sources.get(trace.events[0]?.import_id ?? "");
      setReopened({
        caseKey,
        ordering: trace.ordering,
        parentKey: trace.parent_key,
        siblings: (trace.siblings ?? []).map((sibling) => sibling.case_key),
        sourceTitle:
          sources.size > 1
            ? `${sources.size} imported files`
            : (first?.title ?? "the imported file"),
        sourceVersion: sources.size > 1 ? null : (first?.version ?? null),
        rows: trace.events.map((event) => ({
          // R5-1: the whole record, which may span several physical lines.
          locator: recordLabel(event),
          activity: event.activity,
          text: recordText(sources.get(event.import_id)?.lines ?? [], event),
          // R6-1: an event whose line range could not be recovered says so.
          recordCount: recordRange(event)?.legacy === true,
        })),
      });
    } catch (problem) {
      setError(problem instanceof Error ? problem.message : "The case could not be reopened.");
    } finally {
      setBusy(false);
    }
  };

  const patch = (next: Partial<ImportMapping>) => {
    setMapping((current) => ({ ...current, ...next }));
    setPreview(null);
    setReceipt(null);
    setSequences(null);
    setSequencesError(null);
  };

  const runPreview = async () => {
    if (!blueprintId) return;
    setBusy(true);
    setError(null);
    setReceipt(null);
    try {
      const result = staged
        ? await api.previewStaged(blueprintId, staged.id, mapping)
        : await api.previewImport(blueprintId, { text, mapping });
      setPreview(result);
    } catch (problem) {
      setPreview(null);
      setError(problem instanceof Error ? problem.message : "The preview did not run.");
    } finally {
      setBusy(false);
    }
  };

  const runCommit = async () => {
    if (!blueprintId || !preview) return;
    setBusy(true);
    setError(null);
    try {
      const result = staged
        ? await api.commitStaged(blueprintId, staged.id, {
            mapping,
            preview_fingerprint: preview.preview_fingerprint,
          })
        : await api.commitImport(blueprintId, {
            text,
            mapping,
            preview_fingerprint: preview.preview_fingerprint,
          });
      setReceipt(result);
      // DATA-3: the stored trace now has order evidence for this notebook.
      await api
        .readSequences(blueprintId, result.id)
        .then((evidence) => {
          setSequences(evidence);
          setSequencesError(null);
        })
        .catch((problem: unknown) => {
          setSequences(null);
          setSequencesError(
            problem instanceof Error
              ? "Order evidence unavailable: " + problem.message
              : "Order evidence unavailable.",
          );
        });
      // A committed import consumes its staging file, so the receipt goes too.
      if (staged) {
        setStaged(null);
        setHeader("");
      }
      await refreshSources();
    } catch (problem) {
      setError(problem instanceof Error ? problem.message : "The import did not commit.");
    } finally {
      setBusy(false);
    }
  };

  const chooseFile = async (file: File | null) => {
    if (!blueprintId || !file) return;
    setBusy(true);
    setError(null);
    setPreview(null);
    setReceipt(null);
    try {
      const receipt = await api.stageImport(blueprintId, file);
      setStaged({ id: receipt.id, bytes: receipt.bytes, sha256: receipt.sha256 });
      setText("");
      setHeader(await file.slice(0, 4096).text());
    } catch (problem) {
      setError(problem instanceof Error ? problem.message : "The file could not be staged.");
    } finally {
      setBusy(false);
    }
  };

  const cancelStaged = async () => {
    if (!staged || !blueprintId) return;
    setBusy(true);
    try {
      await api.cancelStaged(blueprintId, staged.id);
      setStaged(null);
      setHeader("");
      setPreview(null);
    } catch (problem) {
      setError(problem instanceof Error ? problem.message : "The staged file stayed behind.");
    } finally {
      setBusy(false);
    }
  };

  const columnSelect = (
    id: string,
    label: string,
    field: keyof ImportMapping,
    optional = true,
  ) => (
    <label className="mini-field" htmlFor={id}>
      <span>{label}</span>
      <select
        id={id}
        value={(mapping[field] as string | null | undefined) ?? ""}
        onChange={(event) => patch({ [field]: event.target.value } as Partial<ImportMapping>)}
      >
        {optional && <option value="">none</option>}
        {columns.map((column) => (
          <option key={column} value={column}>
            {column}
          </option>
        ))}
      </select>
    </label>
  );

  return (
    <div className="drawer" role="dialog" aria-modal="true" aria-label="Import review" id="import-panel">
      <header className="drawer__head">
        <h2>Import a file</h2>
        <button type="button" className="quiet small" onClick={onClose}>
          Close
        </button>
      </header>
      <section className="drawer__body">
        <label className="mini-field" htmlFor="import-text">
          <span>Paste CSV rows (the header must name the columns)</span>
          <textarea
            id="import-text"
            rows={6}
            value={text}
            onChange={(event) => {
              setText(event.target.value);
              setPreview(null);
              setReceipt(null);
            }}
          />
        </label>
        <label className="mini-field" htmlFor="import-file">
          <span>Or stream a file to the service</span>
          <input
            id="import-file"
            type="file"
            accept=".csv,text/csv,text/plain"
            onChange={(event) => void chooseFile(event.target.files?.[0] ?? null)}
          />
        </label>
        {staged && (
          <p id="import-staged" className="small">
            Staged {staged.bytes.toLocaleString("en-CA")} bytes · sha {staged.sha256.slice(0, 12)}… ·
            nothing is parsed until the preview runs.{" "}
            <button id="import-cancel" type="button" className="quiet small" onClick={() => void cancelStaged()}>
              Remove the staged file
            </button>
          </p>
        )}

        <div className="two-up">
          <label className="mini-field" htmlFor="import-delimiter">
            <span>Delimiter</span>
            <select
              id="import-delimiter"
              value={mapping.delimiter ?? ","}
              onChange={(event) => patch({ delimiter: event.target.value })}
            >
              <option value=",">comma</option>
              <option value=";">semicolon</option>
              <option value={"\t"}>tab</option>
              <option value="|">pipe</option>
            </select>
          </label>
          <label className="mini-field" htmlFor="import-currency">
            <span>Currency (three letters, never relabelled)</span>
            <input
              id="import-currency"
              type="text"
              maxLength={3}
              value={mapping.currency}
              onChange={(event) => patch({ currency: event.target.value.toUpperCase() })}
            />
          </label>
        </div>

        {columns.length > 0 && (
          <>
            {columnSelect("import-case-key", "Case key", "case_key", false)}
            {columnSelect("import-quantity", "Quantity", "quantity")}
            {columnSelect("import-unit-price", "Unit price", "unit_price")}
            {columnSelect("import-activity", "Activity", "activity")}
            {/* Handbook 4 line 191: an item's order, an offer's application. */}
            {columnSelect("import-parent", "Parent object (optional)", "parent_key")}
            {/* Handbook 4: the actor a row names; an empty cell stays empty. */}
            {columnSelect("import-role", "Actor / role (optional)", "role")}
            {columnSelect("import-timestamp", "Timestamp", "timestamp")}
            <div className="two-up">
              <label className="mini-field" htmlFor="import-time-format">
                <span>Time format (strptime)</span>
                <input
                  id="import-time-format"
                  type="text"
                  placeholder="%Y-%m-%d %H:%M"
                  value={mapping.time_format ?? ""}
                  onChange={(event) => patch({ time_format: event.target.value })}
                />
              </label>
              <label className="mini-field" htmlFor="import-time-zone">
                <span>Zone policy (offset like +00:00)</span>
                <input
                  id="import-time-zone"
                  type="text"
                  value={mapping.time_zone ?? ""}
                  onChange={(event) => patch({ time_zone: event.target.value })}
                />
              </label>
            </div>
          </>
        )}

        <button
          id="import-preview"
          type="button"
          className="button"
          disabled={busy || (!text.trim() && !staged) || !mapping.case_key}
          onClick={() => void runPreview()}
        >
          Preview the import
        </button>

        {preview && (
          <div id="import-preview-result" className="action-preview">
            <h3>Projected cohort</h3>
            <p id="import-summary">
              {preview.totals.rows} rows · {preview.totals.imported} imported ·{" "}
              {preview.totals.excluded} excluded · {preview.totals.quarantined} quarantined ·{" "}
              {preview.cohort.cases} case(s) · {preview.cohort.units} unit(s) ·{" "}
              {formatMoney(preview.cohort.value_minor, preview.cohort.currency)}
            </p>
            <p className="small muted">
              Detected: {Object.entries(preview.detected).map(([role, kind]) => `${role} ${kind}`).join(", ")}
            </p>
            <table className="compare-table" id="import-cases">
              <thead>
                <tr>
                  <th scope="col">Case</th>
                  <th scope="col">Lines</th>
                  <th scope="col">Units</th>
                  <th scope="col">Value</th>
                </tr>
              </thead>
              <tbody>
                {preview.cases.slice(0, 8).map((row) => (
                  <tr key={row.key} data-case={row.key}>
                    <th scope="row">{row.key}</th>
                    <td>{row.lines}</td>
                    <td>{row.units}</td>
                    <td>{formatMoney(row.value_minor, preview.cohort.currency)}</td>
                    <td>
                      <button
                        type="button"
                        className="button button--quiet"
                        id={`reopen-${row.key}`}
                        disabled={!receipt || busy}
                        onClick={() => void reopenCase(row.key)}
                      >
                        Reopen rows
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
            {reopened && (
              <section id="reopened-case" className="card" aria-label="Reopened case">
                <h3>Case {reopened.caseKey}</h3>
                <p className="small" id="reopened-parent">
                  Parent: {reopened.parentKey ?? "none recorded"} ·{" "}
                  {reopened.siblings.length === 0
                    ? "no sibling cases"
                    : `${reopened.siblings.length} sibling case(s): ${reopened.siblings.join(", ")}`}
                </p>
                <p className="small">
                  Read from {reopened.sourceTitle}
                  {reopened.sourceVersion !== null ? ` (version ${reopened.sourceVersion})` : ""}, the
                  version this import froze. Ordering: {reopened.ordering}.
                </p>
                <ol className="log-list">
                  {reopened.rows.map((row) => (
                    <li key={`${reopened.caseKey}-${row.locator}-${row.activity}`}>
                      <strong>{row.locator}</strong> · {row.activity} · <code style={{ whiteSpace: "pre-wrap" }}>{row.text}</code>
                      {row.recordCount && (
                        <span className="small muted" data-caveat="record-count" role="note">
                          {" "}
                          {RECORD_COUNT_CAVEAT}
                        </span>
                      )}
                    </li>
                  ))}
                </ol>
                <button
                  type="button"
                  className="button button--quiet"
                  id="close-reopened"
                  onClick={() => setReopened(null)}
                >
                  Close
                </button>
              </section>
            )}
            {preview.problems.length > 0 && (
              <ul id="import-problems" className="log-list">
                {preview.problems.slice(0, 8).map((problem) => (
                  <li key={`${problem.row}-${problem.code}`}>
                    Line {problem.row}: {problem.reason}
                  </li>
                ))}
              </ul>
            )}
            {preview.warnings.map((warning) => (
              <p key={warning} className="banner" role="status">
                {warning}
              </p>
            ))}
            <button
              id="import-accept"
              type="button"
              className="button"
              disabled={busy || preview.totals.imported === 0}
              onClick={() => void runCommit()}
            >
              Accept as one batch
            </button>
            {preview.totals.imported === 0 && (
              <p id="import-nothing-eligible" className="small muted">
                No row is financially eligible, so there is nothing to accept. The problems above
                say why.
              </p>
            )}
          </div>
        )}

        {receipt && (
          <p id="import-receipt" role="status" className="good-text">
            {receipt.replayed ? "Replayed receipt" : "Committed receipt"} {receipt.id} ·{" "}
            {receipt.totals.imported} row(s) as one immutable source version ({receipt.source_id}).
            The branch was not changed.
          </p>
        )}
        {sequencesError && (
          <p id="import-sequences-error" role="status" className="error-text">
            {sequencesError}
          </p>
        )}
        {sequences && (
          <section id="import-sequences" aria-label="Observed order">
            <h3>Observed order</h3>
            <p className="small muted" id="import-sequences-statement">
              {sequences.statement}
              {sequences.import_id ? " Import " + sequences.import_id + "." : ""}
            </p>
            <p className="small" id="import-sequences-coverage">
              {sequences.known_order_cases} of {sequences.cases} cases have known ordering;{" "}
              {sequences.missing_order_cases} missing
              {sequences.missing_order_case_keys.length > 0
                ? " (" + sequences.missing_order_case_keys.join(", ") + ")"
                : ""}
              ;{" "}
              {sequences.single_event_cases} with a single event
              {sequences.single_event_case_keys.length > 0
                ? " (" + sequences.single_event_case_keys.join(", ") + ")"
                : ""}
              .
            </p>
            <ul className="log-list" id="import-sequences-edges">
              {sequences.edges.map((edge) => (
                <li key={edge.from + ">" + edge.to} data-edge={edge.from + ">" + edge.to}>
                  {edge.from} → {edge.to}: {edge.count} case(s)
                  {edge.cases.length > 0 ? " (" + edge.cases.join(", ") + ")" : ""}
                </li>
              ))}
              {sequences.edges.length === 0 && (
                <li className="hint">No edge yet: no case has a known order.</li>
              )}
            </ul>
          </section>
        )}
        {error && (
          <p id="import-error" role="alert" className="error-text">
            {error}
          </p>
        )}
        <p className="hint">
          A preview writes nothing. Accepting stores the pasted file as one immutable source
          version and one receipt; an identical retry returns that receipt instead of importing
          twice.
        </p>
      </section>
    </div>
  );
}
