import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import {
  api,
  type ImportChanges,
  type ImportMapping,
  type ImportPreview,
  type ImportReceipt,
  type ImportRowFact,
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
import { AP_COLUMNS, AP_MAPPING, APOutcomes, invoiceMapping } from "./APOutcomes";
import { PO_HEADER, PO_MAPPING, poMapping } from "../api/poTraces";
import { POTraces } from "./POTraces";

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
  // DATA-1/DATA-3: empty until the file actually names an item, an object or a
  // shared-event grain. Empty extended keys are stripped before the request, so
  // an ordinary import still travels the ordinary route.
  item_key: "",
  object_keys: {},
  grain: "",
};

/** Strip the depth additions when the operator did not choose them. */
export function wireMapping(mapping: ImportMapping): ImportMapping {
  const next: ImportMapping = { ...mapping };
  if (!next.item_key) delete next.item_key;
  if (!next.grain) delete next.grain;
  if (!next.object_keys || Object.keys(next.object_keys).length === 0) delete next.object_keys;
  return next;
}

const DISPOSITION_ORDER = [
  "eligible",
  "late",
  "duplicate",
  "ambiguous",
  "cancellation",
  "unknown",
  "quarantined",
  "excluded",
] as const;

/** "3 eligible · 1 late" — only the dispositions the file actually produced. */
export function dispositionSummary(dispositions: Record<string, number>): string {
  return DISPOSITION_ORDER.filter((name) => (dispositions[name] ?? 0) > 0)
    .map((name) => `${dispositions[name]} ${name}`)
    .join(" · ");
}

/** F/C/R: the independent per-use flags, never the disposition count. */
function useFlags(row: ImportRowFact): string {
  return (
    (row.uses.finances ? "F" : "-") +
    (row.uses.chronology ? "C" : "-") +
    (row.uses.role ? "R" : "-")
  );
}

/** What a row's disposition means, in the file's own terms. */
function rowNote(row: ImportRowFact): string {
  if (row.cancellation) {
    const of = row.cancellation.of_ordinal ? ` of #${row.cancellation.of_ordinal}` : "";
    return `${row.cancellation.status ?? "cancellation"}${of} · ${row.cancellation.units} unit(s)`;
  }
  if (row.duplicate_of !== null) return `same as record ${row.duplicate_of}`;
  if (row.reversed_units > 0) return `${row.reversed_units} unit(s) reversed`;
  if (row.reasons.length > 0) return row.reasons.join(", ");
  return "—";
}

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
type Destination = {project:string; branch:string; rev:number};
type ImportProps = {onClose:()=>void; initialFile?:File|null; destination?:Destination};

// A CSV belongs to the project selected before the file picker/drop, not
// whichever notebook happens to be open by the time an async read resolves.
function matches(scope: Destination, state = useBlueprint.getState()) {
  return scope.project === state.blueprintId && scope.branch === (state.branchId ?? "") &&
    scope.rev === state.rev && !state.whatIf && !state.saveUnconfirmed && !state.pendingSource &&
    !state.deletingBranchId && (!scope.branch || scope.branch !== state.practiceBranchId);
}

export function ImportReview({onClose, initialFile, destination}: ImportProps) {
  const [scope] = useState(() => {
    const s = useBlueprint.getState();
    return initialFile ? destination : {project:s.blueprintId ?? "", branch:s.branchId ?? "", rev:s.rev};
  });
  const [expired, setExpired] = useState(false);
  const same = !initialFile || (destination && destination.project === scope?.project &&
    destination.branch === scope.branch && destination.rev === scope.rev);
  if (!scope || !same || expired || !matches(scope) || document.hidden) {
    return (
      <div className="drawer" role="dialog" aria-modal="true" aria-label="Import review" id="import-panel">
        <header className="drawer__head">
          <h2>CSV review closed</h2>
          <button type="button" className="quiet small" onClick={onClose}>Close</button>
        </header>
        <p className="drawer__body" role="alert">Check the saved project and reopen the CSV to review it here.</p>
      </div>
    );
  }
  return <BoundReview onClose={onClose} initialFile={initialFile} scope={scope} expire={setExpired}/>;
}

// The service streams up to 64 MiB. Check the envelope locally in chunks;
// never build a second full plaintext copy or guess the column mappings.
async function csvHeader(file:File, current:()=>boolean): Promise<string|null> {
  if (!/\.csv$/i.test(file.name) || !file.size || file.size > 64 * 1024 * 1024) return null;
  const decoder = new TextDecoder("utf-8", {fatal:true});
  const chunk = 1024 * 1024;
  let sample = "";
  for (let from = 0; from < file.size; from += chunk) {
    const bytes = await file.slice(from, from + chunk).arrayBuffer();
    if (!current()) return null;
    const part = decoder.decode(bytes,{stream:from + chunk < file.size});
    if (/[\0-\x08\x0b\x0c\x0e-\x1f]/.test(part)) return null;
    if (sample.length < 65536) sample += part.slice(0,65536-sample.length);
  }
  const head = sample.trimStart();
  if (/^[{[<]/.test(head) || !/[\r\n]\s*\S/.test(head)) return null;
  return sample;
}

function BoundReview({ onClose, initialFile, scope, expire }: ImportProps & {
  scope:Destination; expire:(flag:boolean)=>void;
}) {
  const blueprintId = scope.project;
  const title = useBlueprint((state) => state.title);
  const live = useRef(false);
  const temp = useRef<string|null>(null);
  const available = () => live.current && !document.hidden && matches(scope);
  useLayoutEffect(() => {
    live.current = true;
    const purge = () => {
      live.current = false;
      const id = temp.current;
      temp.current = null;
      // This review alone owns this temporary stage. Never cancel a batch
      // already handed to the commit service, or a stage in another project.
      if (id) void api.cancelStaged(blueprintId, id).catch(() => {});
    };
    const invalidate = () => {purge(); expire(true);};
    const visibility = () => { if (document.hidden) invalidate(); };
    // Synchronous store subscription also catches leave-and-return in one render.
    const stop = useBlueprint.subscribe(s => { if (!matches(scope,s)) invalidate(); });
    window.addEventListener("pagehide",invalidate);
    document.addEventListener("visibilitychange",visibility);
    if (!available()) invalidate();
    return () => {
      stop();
      window.removeEventListener("pagehide",invalidate);
      document.removeEventListener("visibilitychange",visibility);
      purge();
    };
  },[blueprintId,scope,expire]);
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
  // DATA-2: a second export is a dry run against the last committed receipt.
  const [changes, setChanges] = useState<ImportChanges | null>(null);
  const [changesError, setChangesError] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  // A staged file's header is read from its own first bytes, so the mapping is a
  // choice for a streamed file too.
  const [header, setHeader] = useState("");
  const columns = useMemo(
    () => columnsOf(text || header, mapping.delimiter ?? ","),
    [text, header, mapping.delimiter],
  );
  // Duplicate labels cannot be mapped unambiguously. Never use private
  // labels as React keys; even a development warning would echo them.
  const duplicateColumns = new Set(columns).size !== columns.length;
  // DATA-3: one row can name a business object (a shipment's order). The API
  // takes a column -> type map; the panel edits one entry, which is enough for
  // the object-grain journeys and keeps the mapping a choice.
  const objectColumn = Object.keys(mapping.object_keys ?? {})[0] ?? "";
  const objectType = objectColumn ? mapping.object_keys?.[objectColumn] ?? "order" : "";
  const invoiceProfile = columns.length === AP_COLUMNS.length && AP_COLUMNS.every((c) => columns.includes(c));
  const invoiceLedger = invoiceProfile && invoiceMapping(mapping);
  const poProfile = columns.join(",") === PO_HEADER;
  const poLedger = poProfile && poMapping(mapping);
  const postingsOnly = invoiceLedger || poLedger;

  /**
   * Read the stored events for one case and the exact lines they came from, so
   * a reviewer can check the row behind a claim rather than trusting a count.
   */
  const reopenCase = async (caseKey: string) => {
    if (!available() || busy) return;
    setError(null);
    setBusy(true);
    try {
      const all = await api.readImportTrace(blueprintId, caseKey);
      if (!available()) return;
      // The invoice check is receipt-specific: do not silently merge a prior
      // file into the row witness for this snapshot of the same invoices.
      const trace = postingsOnly && receipt ? {
        ...all, events: all.events.filter((e) => e.import_id === receipt.id),
        ordering: "this receipt only", parent_key: null, siblings: [],
      } : all;
      // A case can sit in more than one import (a weekly re-export): each event is
      // read against the file ITS import froze, not the first event's file.
      const sources = new Map<string, { lines: string[]; title: string; version: number | null }>();
      for (const importId of new Set(trace.events.map((event) => event.import_id))) {
        const detail = await api.readImportReceipt(blueprintId, importId);
        if (!available()) return;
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
    } catch {
      setError("The case could not be reopened.");
    } finally {
      setBusy(false);
    }
  };

  const patch = (next: Partial<ImportMapping>) => {
    setMapping((current) => ({ ...current, ...next }));
    setReopened(null);
    setPreview(null);
    setReceipt(null);
    setChanges(null);
    setChangesError(null);
    setSequences(null);
    setSequencesError(null);
  };

  const runPreview = async () => {
    if (!available() || busy || duplicateColumns || (staged && temp.current !== staged.id)) return;
    setBusy(true);
    setError(null);
    setReceipt(null);
    setReopened(null);
    try {
      const wire = wireMapping(mapping);
      const result = staged
        ? await api.previewStaged(blueprintId, staged.id, wire)
        : await api.previewImport(blueprintId, { text, mapping: wire });
      if (!available()) return;
      setPreview(result);
      setChanges(null);
      setChangesError(null);
    } catch {
      setPreview(null);
      setError("Check the CSV header, column choices and encoding, then preview again.");
    } finally {
      setBusy(false);
    }
  };

  const runCommit = async () => {
    if (!available() || !scope.branch || !preview || busy ||
        (staged ? temp.current !== staged.id : !text.trim())) return;
    setBusy(true);
    setError(null);
    let confirmed = false;
    try {
      await useBlueprint.getState().flushSave();
      if (!available()) return;
      if (useBlueprint.getState().saveState !== "saved") {
        setError("Save the active branch before committing this import.");
        return;
      }
      const wire = wireMapping(mapping);
      if (staged) temp.current = null;
      const result = staged
        ? await api.commitStaged(blueprintId, staged.id, {
            mapping: wire,
            preview_fingerprint: preview.preview_fingerprint,
          })
        : await api.commitImport(blueprintId, {
            text,
            mapping: wire,
            preview_fingerprint: preview.preview_fingerprint,
          });
      if (!available()) return;
      confirmed = true;
      setReceipt(result);
      if (staged) {
        setStaged(null);
        setHeader("");
      }
      setChanges(null);
      setChangesError(null);
      // A committed import can lock the observed root. Refresh before another board edit.
      await useBlueprint.getState().refreshStudio();
      if (!available()) return;
      try {
        const evidence = await api.readSequences(blueprintId, result.id);
        if (!available()) return;
        setSequences(evidence);
        setSequencesError(null);
      } catch {
        setSequences(null);
        setSequencesError("Order evidence unavailable.");
      }
      if (available()) await refreshSources();
    } catch {
      if (!available()) return;
      if (staged && !confirmed) temp.current = staged.id;
      setError(confirmed
        ? "Imported, but the project could not refresh. Reopen before editing."
        : "Could not confirm the import. Check the receipts in this project before retrying.");
    } finally {
      setBusy(false);
    }
  };

  // DATA-2: compare to the last receipt without writing anything.
  const runChanges = async () => {
    if (!available() || !text.trim() || busy || staged) return;
    setBusy(true);
    setChanges(null);
    setChangesError(null);
    try {
      const delta = await api.previewImportChanges(blueprintId, {text, mapping: wireMapping(mapping)});
      if (available()) setChanges(delta);
    } catch {
      setChangesError("The second export could not be compared.");
    } finally {
      setBusy(false);
    }
  };

  const chooseFile = async (file: File | null) => {
    if (!file || !available() || busy || temp.current || !scope.branch) return;
    setBusy(true);
    setError(null);
    try {
      const sample = await csvHeader(file, available).catch(() => null);
      if (!available()) return;
      if (!sample) {
        setError("Choose one UTF-8 CSV file with a header and data rows (64 MiB maximum). For a note, use a private case.");
        return;
      }
      const result = await api.stageImport(blueprintId, file);
      if (!available()) {
        await api.cancelStaged(blueprintId, result.id).catch(() => {});
        return;
      }
      temp.current = result.id;
      setStaged({ id: result.id, bytes: result.bytes, sha256: result.sha256 });
      setText("");
      setHeader(sample);
      // No field from a different file can silently carry into this mapping.
      patch(EMPTY);
    } catch {
      if (available()) setError("The CSV could not be staged. Check the destination and try again.");
    } finally {
      if (available()) setBusy(false);
    }
  };

  useEffect(() => {
    let pending = true;
    // Strict-mode effect retries must not create two stages. A dropped file
    // never previews, applies a mapping or commits an import automatically.
    if (initialFile) void Promise.resolve().then(() => {
      if (pending) void chooseFile(initialFile);
    });
    return () => { pending = false; };
  }, [initialFile]);

  const cancelStaged = async () => {
    if (!staged || !available() || busy || temp.current !== staged.id) return;
    setBusy(true);
    temp.current = null;
    try {
      await api.cancelStaged(blueprintId, staged.id);
      if (!available()) return;
      setStaged(null);
      setHeader("");
      setError(null);
      patch(EMPTY);
    } catch {
      if (!available()) return;
      temp.current = staged.id;
      setError("The temporary CSV could not be removed. Try again.");
    } finally {
      if (available()) setBusy(false);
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
        <option value="" disabled={!optional}>{optional ? "none" : "Choose a column"}</option>
        {columns.map((column, index) => (
          <option key={index} value={column}>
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
        <p className="hint" id="import-destination">
          Map columns in <strong>{title}</strong> · saved revision {scope.rev}.
          Review the rows here before adding a source. No model is called.
        </p>
        {!receipt && !text.trim() && !staged && !busy && <>
          <APOutcomes receipt={null} />
          <POTraces loadExample={(sample) => {
            setText(sample); setError(null);
            patch({ ...EMPTY, ...PO_MAPPING, currency: "EUR" });
          }} />
        </>}
        <fieldset disabled={busy} style={{border:0,padding:0,margin:0,minWidth:0,display:"contents"}}>
        <label className="mini-field" htmlFor="import-text">
          <span>Paste CSV rows (the header must name the columns)</span>
          <textarea
            id="import-text"
            disabled={busy || !!staged}
            rows={6}
            value={text}
            onChange={(event) => {
              setText(event.target.value);
              setError(null);
              patch({});
            }}
          />
        </label>
        <label className="mini-field" htmlFor="import-file">
          <span>Or choose one UTF-8 CSV file (up to 64 MiB)</span>
          <input
            id="import-file"
            type="file"
            accept=".csv,text/csv"
            disabled={busy || !!staged || !scope.branch || !!text}
            onChange={(event) => {
              const files = Array.from(event.currentTarget.files ?? []);
              event.currentTarget.value = "";
              if (files.length > 1) setError("Choose one CSV file at a time.");
              if (files.length === 1) void chooseFile(files[0]);
            }}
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

        {duplicateColumns && <p role="alert" className="error-text">
          Column names must be unique. Correct the header or change the delimiter.
        </p>}
        {columns.length > 0 && !duplicateColumns && (
          <>
            {poProfile && !poLedger && <button type="button" className="button button--quiet"
              id="po-map" disabled={busy} onClick={() => patch({ ...EMPTY, ...PO_MAPPING, currency: "EUR" })}>
              Map purchase order lines
            </button>}
            {poLedger && <p className="small">One purchase order line per case. No monetary amounts.
              Saving adds this file to the current project and may lock its baseline.</p>}
            {invoiceProfile && !invoiceLedger && (
              <button id="ap-map" className="button button--quiet" type="button" disabled={busy}
                onClick={() => patch({ ...EMPTY, currency: mapping.currency, delimiter: mapping.delimiter, ...AP_MAPPING })}>
                Map invoice events
              </button>
            )}
            {invoiceLedger && <p className="small">Invoice events only. Currency is unused. Import eligibility means a row could be read, not that an invoice could advance.</p>}
            {columnSelect("import-case-key", "Case key", "case_key", false)}
            {columnSelect("import-quantity", "Quantity", "quantity")}
            {columnSelect("import-unit-price", "Unit price", "unit_price")}
            {columnSelect("import-activity", "Activity", "activity")}
            {/* Handbook 4 line 191: an item's order, an offer's application. */}
            {columnSelect("import-parent", "Parent object (optional)", "parent_key")}
            {/* Handbook 4: the actor a row names; an empty cell stays empty. */}
            {columnSelect("import-role", "Actor / role (optional)", "role")}
            {/* DATA-1: the stable item a cancellation reverses. */}
            {columnSelect("import-item-key", "Item key (cancellation identity)", "item_key")}
            {/* DATA-3: the object column one row names, and the shared-event grain. */}
            <div className="two-up">
              <label className="mini-field" htmlFor="import-object-column">
                <span>Object column (optional)</span>
                <select
                  id="import-object-column"
                  value={objectColumn}
                  onChange={(event) =>
                    patch({
                      object_keys: event.target.value
                        ? { [event.target.value]: objectType || "order" }
                        : {},
                    })
                  }
                >
                  <option value="">none</option>
                  {columns.map((column, index) => (
                    <option key={index} value={column}>
                      {column}
                    </option>
                  ))}
                </select>
              </label>
              <label className="mini-field" htmlFor="import-object-type">
                <span>Object type</span>
                <input
                  id="import-object-type"
                  type="text"
                  maxLength={40}
                  placeholder="order"
                  value={objectType}
                  onChange={(event) =>
                    patch({
                      object_keys: objectColumn
                        ? { [objectColumn]: event.target.value }
                        : {},
                    })
                  }
                />
              </label>
            </div>
            {columnSelect(
              "import-grain",
              "Shared-event grain (one shipment, one event)",
              "grain",
            )}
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

        </fieldset>
        <button
          id="import-preview"
          type="button"
          className="button"
          disabled={busy || duplicateColumns || (!text.trim() && !staged) || !columns.includes(mapping.case_key)}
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
              {preview.cohort.cases} case(s) ·{" "}
              {!postingsOnly && <>{preview.cohort.units} unit(s) ·{" "}</>}
              {postingsOnly ? "no money measured" :
                formatMoney(preview.cohort.value_minor, preview.cohort.currency, preview.cohort.price_exponent)}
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
                    <td>{postingsOnly ? "n/a" : row.units}</td>
                    <td>{postingsOnly ? "n/a" : formatMoney(row.value_minor, preview.cohort.currency, preview.cohort.price_exponent)}</td>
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
            {/* DATA-1: every record's own disposition, beside the independent
                per-use flags; the counts above are read from the same parse. */}
            {(preview.dispositions !== undefined || (preview.rows?.length ?? 0) > 0) && (
              <section id="import-rows" aria-label="Row dispositions">
                <h3>Row dispositions</h3>
                <p className="small" id="import-dispositions">
                  {preview.dispositions ? dispositionSummary(preview.dispositions) : ""}
                </p>
                {(preview.rows?.length ?? 0) > 0 && (
                  <table className="compare-table" id="import-row-table">
                    <thead>
                      <tr>
                        <th scope="col">Row</th>
                        <th scope="col">Case</th>
                        <th scope="col">Disposition</th>
                        <th scope="col">Uses</th>
                        <th scope="col">Note</th>
                      </tr>
                    </thead>
                    <tbody>
                      {(preview.rows ?? []).slice(0, 12).map((row) => (
                        <tr
                          key={row.ordinal}
                          data-row={row.ordinal}
                          data-disposition={row.disposition}
                        >
                          <th scope="row">{row.locator}</th>
                          <td>{row.case_key ?? "—"}</td>
                          <td>{row.disposition}</td>
                          <td>{postingsOnly ? useFlags(row).replace(/^F/, "-") : useFlags(row)}</td>
                          <td>{rowNote(row)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                )}
                {(preview.rows?.length ?? 0) > 12 && (
                  <p className="small muted">
                    Showing the first 12 of {preview.rows?.length} previewed row(s).
                  </p>
                )}
                {(preview.questions?.length ?? 0) > 0 && (
                  <ul id="import-questions" className="log-list">
                    {(preview.questions ?? []).slice(0, 8).map((question, index) => (
                      <li key={index}>
                        {question.case_key ? `Case ${question.case_key}` : "File"}: {question.message}
                      </li>
                    ))}
                  </ul>
                )}
              </section>
            )}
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
                  {reopened.rows.map((row,index) => (
                    <li key={index}>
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
            {preview.warnings.map((warning,index) => (
              <p key={index} className="banner" role="status">
                {warning}
              </p>
            ))}
            {(staged || text.trim()) && <button
              id="import-accept"
              type="button"
              className="button"
              disabled={busy || !scope.branch || preview.totals.imported === 0}
              onClick={() => void runCommit()}
            >
              Accept as one batch
            </button>}
            {preview.totals.imported === 0 && (
              <p id="import-nothing-eligible" className="small muted">
                No row is financially eligible, so there is nothing to accept. The problems above
                say why.
              </p>
            )}
            {/* DATA-2: a second export from the same company is compared with the
                committed receipt; the preview names what moved and writes nothing. */}
            <button
              id="import-changes-run"
              type="button"
              className="button button--quiet"
              disabled={busy || !text.trim()}
              onClick={() => void runChanges()}
            >
              Preview changes in the next export
            </button>
            {changesError && (
              <p id="import-changes-error" role="status" className="error-text">
                {changesError}
              </p>
            )}
            {changes && (
              <section id="import-changes" className="card" aria-label="Second export preview">
                <h3>Second export</h3>
                <p className="small" id="import-changes-baseline">
                  Compared with the committed import{" "}
                  <strong>{changes.baseline.import_id}</strong> (source version{" "}
                  {changes.baseline.source_version}, {changes.baseline.currency}); nothing was
                  written.
                </p>
                <p id="import-changes-summary">
                  {changes.summary.added} added · {changes.summary.corrected} corrected ·{" "}
                  {changes.summary.removed} removed · {changes.summary.unchanged} unchanged
                  {changes.same_file ? " · the bytes match the committed export" : ""}
                </p>
                <p className="small" id="import-changes-money">
                  {changes.money.comparison_allowed && changes.money.delta_minor !== null
                    ? `Value movement ${formatMoney(
                        changes.money.delta_minor,
                        changes.money.currency,
                        changes.money.price_exponent,
                      )} (added ${formatMoney(
                        changes.money.added_minor,
                        changes.money.currency,
                        changes.money.price_exponent,
                      )}, corrected ${formatMoney(
                        changes.money.corrected_change_minor,
                        changes.money.currency,
                        changes.money.price_exponent,
                      )}, excluded ${formatMoney(
                        changes.money.removed_minor,
                        changes.money.currency,
                        changes.money.price_exponent,
                      )}).`
                    : `Money comparison suppressed: ${
                        changes.money.reason ?? "no tested currency policy"
                      }. The source value stays ${formatMoney(
                        changes.money.source_value_after_minor,
                        changes.money.currency,
                        changes.money.price_exponent,
                      )}.`}
                </p>
                <ul className="log-list" id="import-changes-items">
                  {changes.added.map((entry) => (
                    <li key={`added-${entry.row.ordinal}`} data-change="added">
                      Added case {entry.row.case_key} at {entry.row.locator}
                    </li>
                  ))}
                  {changes.corrected.map((entry) => (
                    <li key={`corrected-${entry.after.ordinal}`} data-change="corrected">
                      Corrected case {entry.after.case_key} at {entry.after.locator}:{" "}
                      {entry.fields.join(", ")}
                    </li>
                  ))}
                  {changes.removed.map((entry) => (
                    <li key={`removed-${entry.row.ordinal}`} data-change="removed">
                      No longer in the export: case {entry.row.case_key} at {entry.row.locator}
                    </li>
                  ))}
                  {changes.added.length +
                    changes.corrected.length +
                    changes.removed.length ===
                    0 && <li className="hint">No addition, correction or exclusion.</li>}
                </ul>
                {changes.warnings.map((warning,index) => (
                  <p key={index} className="banner" role="status">
                    {warning}
                  </p>
                ))}
              </section>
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
        {receipt && invoiceMapping(receipt.mapping) && <APOutcomes receipt={receipt} />}
        {receipt && poMapping(receipt.mapping) && <POTraces receipt={receipt} />}
        {receipt?.depth && (
          <section id="import-depth" aria-label="Committed row depth">
            <h3>Committed facts</h3>
            <p className="small" id="import-depth-source">
              Source version {receipt.depth.source.version} · sha{" "}
              {receipt.depth.source.digest.slice(0, 12)}… · mapping{" "}
              {receipt.depth.source.mapping_version.slice(0, 12)}… · grain{" "}
              {receipt.depth.source.grain.column}
              {receipt.depth.source.grain.declared ? " (declared)" : " (case key)"}
            </p>
            <p className="small" id="import-depth-dispositions">
              {dispositionSummary(receipt.depth.dispositions ?? {})}
            </p>
            {!postingsOnly && <p className="small" id="import-depth-monetary">
              {receipt.depth.source.currency} source currency ·{" "}
              {receipt.depth.monetary?.comparison_allowed
                ? "money comparison available"
                : `money comparison suppressed: ${
                    receipt.depth.monetary?.reason ?? "no tested currency policy"
                  }`}
            </p>}
            <p className="small" id="import-depth-reconciliation">
              Reconciliation {receipt.depth.reconciliation.ok ? "agrees" : "differs"}:{" "}
              {receipt.depth.reconciliation.trace_events} stored event(s)
              {receipt.depth.reconciliation.differences.length > 0
                ? ` — ${receipt.depth.reconciliation.differences.join("; ")}`
                : ""}
              .
            </p>
            <table className="compare-table" id="import-depth-rows">
              <thead>
                <tr>
                  <th scope="col">Row</th>
                  <th scope="col">Case</th>
                  <th scope="col">Disposition</th>
                  <th scope="col">Event</th>
                  <th scope="col">Note</th>
                </tr>
              </thead>
              <tbody>
                {(receipt.depth.rows ?? []).slice(0, 12).map((row) => (
                  <tr key={row.ordinal} data-row={row.ordinal} data-disposition={row.disposition}>
                    <th scope="row">{row.locator}</th>
                    <td>{row.case_key ?? "—"}</td>
                    <td>
                      {row.disposition}
                      {row.stored_disposition !== row.disposition
                        ? ` (stored ${row.stored_disposition})`
                        : ""}
                    </td>
                    <td>{row.event?.id ?? "no event"}</td>
                    <td>{rowNote(row)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </section>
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
