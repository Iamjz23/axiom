import { useMemo, useState } from "react";
import { api, type ImportMapping, type ImportPreview, type ImportReceipt } from "../api/client";
import { formatMoney } from "../domain/format";
import { useBlueprint } from "../state/blueprint";

const EMPTY: ImportMapping = {
  case_key: "",
  currency: "GBP",
  quantity: "",
  unit_price: "",
  activity: "",
  timestamp: "",
  time_format: "",
  time_zone: "",
  locale: "en-CA",
  delimiter: ",",
};

/** Column names are read from the pasted header so the mapping is a choice, not a guess. */
function columnsOf(text: string, delimiter: string): string[] {
  const first = text.split(/\r?\n/).find((line) => line.trim() !== "");
  if (!first) return [];
  return first
    .split(delimiter)
    .map((name) => name.trim().replace(/^\ufeff/, ""))
    .filter(Boolean);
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
  const [mapping, setMapping] = useState<ImportMapping>(EMPTY);
  const [preview, setPreview] = useState<ImportPreview | null>(null);
  const [receipt, setReceipt] = useState<ImportReceipt | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const columns = useMemo(
    () => columnsOf(text, mapping.delimiter ?? ","),
    [text, mapping.delimiter],
  );

  const patch = (next: Partial<ImportMapping>) => {
    setMapping((current) => ({ ...current, ...next }));
    setPreview(null);
    setReceipt(null);
  };

  const runPreview = async () => {
    if (!blueprintId) return;
    setBusy(true);
    setError(null);
    setReceipt(null);
    try {
      const result = await api.previewImport(blueprintId, { text, mapping });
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
      const result = await api.commitImport(blueprintId, {
        text,
        mapping,
        preview_fingerprint: preview.preview_fingerprint,
      });
      setReceipt(result);
      await refreshSources();
    } catch (problem) {
      setError(problem instanceof Error ? problem.message : "The import did not commit.");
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
          <span>Or choose a small file</span>
          <input
            id="import-file"
            type="file"
            accept=".csv,text/csv,text/plain"
            onChange={async (event) => {
              const file = event.target.files?.[0];
              if (!file) return;
              setText(await file.text());
              setPreview(null);
              setReceipt(null);
            }}
          />
        </label>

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
          disabled={busy || !text.trim() || !mapping.case_key}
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
                  </tr>
                ))}
              </tbody>
            </table>
            {preview.problems.length > 0 && (
              <ul id="import-problems" className="log-list">
                {preview.problems.slice(0, 8).map((problem) => (
                  <li key={`${problem.row}-${problem.code}`}>
                    Row {problem.row}: {problem.reason}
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
              disabled={busy}
              onClick={() => void runCommit()}
            >
              Accept as one batch
            </button>
          </div>
        )}

        {receipt && (
          <p id="import-receipt" role="status" className="good-text">
            {receipt.replayed ? "Replayed receipt" : "Committed receipt"} {receipt.id} ·{" "}
            {receipt.totals.imported} row(s) as one immutable source version ({receipt.source_id}).
            The branch was not changed.
          </p>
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
