/**
 * Export and import: move one notebook between devices without losing anything.
 *
 * The screen exists because "open it on another device" is a claim a user has to
 * be able to act on. It offers a real download (not a JSON view in a tab) and a
 * real upload, and — this is the part that matters — it reports what an import
 * *skipped* instead of saying "done". A second import of the same archive is a
 * legitimate, expected act; the honest answer is "nothing written, here is
 * everything I ignored", never a silent success and never a duplicate notebook.
 */
import { useEffect, useRef, useState } from "react";
import type { AppState } from "./app";
import { errorText } from "./app";
import type { ImportReport } from "../api/generated";

type Notebook = { notebook_id: string; title: string; updated_at: string };

type Downloaded = {
  filename: string;
  bytes: number;
  contentSha256: string | null;
  archiveVersion: string | null;
};

export function ExportRoute({ state }: { state: AppState }) {
  const { client, session, navigate, announce } = state;
  const [notebooks, setNotebooks] = useState<Notebook[] | null>(null);
  const [selected, setSelected] = useState<string>("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<"export" | "import" | null>(null);
  const [downloaded, setDownloaded] = useState<Downloaded | null>(null);
  const [report, setReport] = useState<ImportReport | null>(null);
  const [fileName, setFileName] = useState<string | null>(null);
  const fileInput = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!session) {
      setNotebooks(null);
      return;
    }
    let cancelled = false;
    client
      .listNotebooks()
      .then((list) => {
        if (cancelled) return;
        setNotebooks(list.items);
        setSelected((current) => current || list.items[0]?.notebook_id || "");
      })
      .catch((err) => {
        if (!cancelled) setError(errorText(err));
      });
    return () => {
      cancelled = true;
    };
  }, [client, session]);

  async function download() {
    if (!selected) return;
    setBusy("export");
    setError(null);
    setDownloaded(null);
    try {
      const archive = await client.downloadArchive(selected);
      // A real download: the object URL is revoked on the next tick, after the
      // browser has taken the blob.
      const url = URL.createObjectURL(archive.blob);
      const link = document.createElement("a");
      link.href = url;
      link.download = archive.filename;
      document.body.appendChild(link);
      link.click();
      link.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 1000);
      setDownloaded({
        filename: archive.filename,
        bytes: archive.blob.size,
        contentSha256: archive.contentSha256,
        archiveVersion: archive.archiveVersion,
      });
      announce(`Exported ${archive.filename}`);
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(null);
    }
  }

  async function upload(file: File) {
    setBusy("import");
    setError(null);
    setReport(null);
    setFileName(file.name);
    try {
      const text = await file.text();
      let parsed: unknown;
      try {
        parsed = JSON.parse(text);
      } catch {
        setError("That file is not JSON. Choose an .axiom.json archive.");
        return;
      }
      const result = await client.importArchive(parsed);
      setReport(result);
      announce(
        result.imported
          ? `Imported ${result.notebook_id}`
          : `Nothing to import: ${result.notebook_id} is already here`,
      );
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(null);
      if (fileInput.current) fileInput.current.value = "";
    }
  }

  const totalSkipped = report
    ? Object.values(report.skipped ?? {}).reduce<number>(
        (sum, value) => sum + (typeof value === "number" ? value : 0),
        0,
      )
    : 0;

  return (
    <section className="page" aria-labelledby="export-title">
      <header className="page-head">
        <h1 id="export-title">Export and import</h1>
        <p className="muted">
          One notebook, whole: every branch and fork, every revision, every citation with the
          exact characters it quotes, every run and its receipts. Import restores it under the
          same identifiers, so an archive opened on a second device is the same investigation —
          not a copy that drifts.
        </p>
      </header>

      {error && (
        <p className="banner danger" role="alert" data-testid="export-error">
          {error}
        </p>
      )}

      <div className="card">
        <h2>Export</h2>
        {!session ? (
          <p className="muted">Sign in to export a notebook.</p>
        ) : notebooks === null ? (
          <p className="small muted">Reading your notebooks…</p>
        ) : notebooks.length === 0 ? (
          <p className="muted">
            No notebooks yet.{" "}
            <a
              href="/"
              onClick={(event) => {
                event.preventDefault();
                navigate("/");
              }}
            >
              Start one
            </a>
            .
          </p>
        ) : (
          <>
            <label htmlFor="export-notebook">Notebook</label>
            <select
              id="export-notebook"
              value={selected}
              onChange={(event) => setSelected(event.target.value)}
            >
              {notebooks.map((notebook) => (
                <option key={notebook.notebook_id} value={notebook.notebook_id}>
                  {notebook.title}
                </option>
              ))}
            </select>
            <p>
              <button
                type="button"
                onClick={() => void download()}
                disabled={busy !== null || !selected}
                data-testid="export-download"
              >
                {busy === "export" ? "Preparing archive…" : "Download archive"}
              </button>
            </p>
          </>
        )}

        {downloaded && (
          <div className="small" data-testid="export-result">
            <p>
              Saved <strong className="mono">{downloaded.filename}</strong>{" "}
              <span className="muted">({Math.round(downloaded.bytes / 1024)} KB)</span>
            </p>
            <p className="muted">
              Archive version {downloaded.archiveVersion ?? "?"} · sha256{" "}
              <span className="mono">{downloaded.contentSha256?.slice(0, 16) ?? "—"}…</span>
            </p>
            <p className="small muted">
              The archive carries its own content hash, so an import can tell a truncated file
              from a complete one instead of trusting the download.
            </p>
          </div>
        )}
      </div>

      <div className="card">
        <h2>Import</h2>
        {!session ? (
          <p className="muted">Sign in to import an archive.</p>
        ) : (
          <>
            <p className="small muted">
              Importing the same archive twice writes nothing the second time and tells you what
              it skipped. Import never merges into a notebook you are still editing.
            </p>
            <label htmlFor="import-file">Archive file</label>
            <input
              id="import-file"
              ref={fileInput}
              type="file"
              accept=".json,application/json"
              disabled={busy !== null}
              data-testid="import-file"
              onChange={(event) => {
                const file = event.target.files?.[0];
                if (file) void upload(file);
              }}
            />
            {busy === "import" && (
              <p className="small muted">Reading {fileName ?? "the archive"}…</p>
            )}
          </>
        )}

        {report && (
          <div data-testid="import-report">
            <p>
              {report.imported ? (
                <>
                  Restored <strong className="mono">{report.notebook_id}</strong>.
                </>
              ) : (
                <>
                  Nothing written: <strong className="mono">{report.notebook_id}</strong> is
                  already on this device.
                  {totalSkipped > 0 ? ` ${totalSkipped} existing row(s) skipped.` : ""}
                </>
              )}
            </p>
            <p className="small muted">
              Archive v{report.archive.archive_version} ·{" "}
              {report.archive.producer?.version ?? "unknown build"} · created{" "}
              {report.archive.created_at ?? "—"}
            </p>

            <h3>What was written</h3>
            <ul className="small" data-testid="import-counts">
              {Object.entries(report.counts)
                .filter(([, value]) => typeof value === "number" && value > 0)
                .map(([key, value]) => (
                  <li key={key}>
                    <span className="mono">{key}</span>: {String(value)}
                  </li>
                ))}
              {Object.values(report.counts).every((value) => !value) && (
                <li className="muted">Nothing — every row already existed.</li>
              )}
            </ul>

            {report.warnings?.length > 0 && (
              <>
                <h3>Warnings</h3>
                <ul className="small" data-testid="import-warnings">
                  {report.warnings.map((warning) => (
                    <li key={warning.code}>
                      <span className="mono">{warning.code}</span> — {warning.message}
                    </li>
                  ))}
                </ul>
              </>
            )}

            <p>
              <a
                href={`/n/${report.notebook_id}`}
                onClick={(event) => {
                  event.preventDefault();
                  navigate(`/n/${report.notebook_id}`);
                }}
              >
                Open the notebook
              </a>
            </p>
          </div>
        )}
      </div>

      <div className="card">
        <h2>What the archive deliberately does not carry</h2>
        <p className="small muted">
          Identity and delivery are deployment state, not notebook state. An archive is declared
          to exclude them rather than silently dropping them:
        </p>
        <ul className="small muted">
          <li>accounts, sessions and access grants — the importing account becomes the owner;</li>
          <li>the outbox — an imported notebook must not replay years of events at live clients;</li>
          <li>
            binary originals — the reference is kept, the bytes are not. Restricted or deleted
            sources keep their metadata and lose their text, and the import reports the count.
          </li>
        </ul>
      </div>
    </section>
  );
}
