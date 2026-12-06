import { useState } from "react";
import { api } from "../api/client";
import { documentMarkdown, type DocumentKind, type DocumentView } from "../domain/documents";
import { useBlueprint } from "../state/blueprint";

export function ExportPanel({
  kind,
  onKind,
  feeCents,
  onFee,
  doc,
  onSelection,
  onClose,
}: {
  kind: DocumentKind;
  onKind: (kind: DocumentKind) => void;
  feeCents: number | null;
  onFee: (cents: number | null) => void;
  doc: DocumentView;
  onSelection: (selection: { claims: string[]; questions: string[] } | null) => void;
  onClose: () => void;
}) {
  const [suggestion, setSuggestion] = useState<{
    origin: string;
    claims: string[];
    questions: string[];
  } | null>(null);
  const [suggestionError, setSuggestionError] = useState<string | null>(null);

  const suggest = async () => {
    setSuggestionError(null);
    try {
      await useBlueprint.getState().saveNow();
      const state = useBlueprint.getState();
      if (!state.blueprintId || !state.branchId) return;
      const response = await api.runAction("battle-card", {
        request_id: crypto.randomUUID(),
        blueprint_id: state.blueprintId,
        branch_id: state.branchId,
        base_rev: state.rev,
        target_id: null,
        source_spans: [],
        args: { format: kind },
      });
      setSuggestion({
        origin: response.origin,
        claims: Array.isArray(response.payload.claim_ids)
          ? (response.payload.claim_ids as string[])
          : [],
        questions: Array.isArray(response.payload.question_ids)
          ? (response.payload.question_ids as string[])
          : [],
      });
      const nodes = useBlueprint.getState().nodes;
      const titleOf = (id: string) =>
        nodes.find((node) => node.id === id)?.data.title ?? id;
      onSelection({
        claims: (Array.isArray(response.payload.claim_ids)
          ? (response.payload.claim_ids as string[])
          : []
        ).map(titleOf),
        questions: (Array.isArray(response.payload.question_ids)
          ? (response.payload.question_ids as string[])
          : []
        ).map(titleOf),
      });
    } catch (problem) {
      setSuggestion(null);
      onSelection(null);
      setSuggestionError(
        problem instanceof Error ? problem.message : "Falling back to the local order.",
      );
    }
  };

  const download = () => {
    const blob = new Blob([documentMarkdown(doc)], { type: "text/markdown;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = `axiom-${kind}.md`;
    anchor.click();
    URL.revokeObjectURL(url);
  };

  return (
    <div className="drawer" role="dialog" aria-modal="true" aria-label="Export" id="export-panel">
      <header className="drawer__head">
        <h2>Export</h2>
        <button type="button" className="quiet small" onClick={onClose}>
          Close
        </button>
      </header>
      <section className="drawer__body">
        <div className="segmented" role="group" aria-label="Document">
          <button id="doc-interview" type="button" aria-pressed={kind === "interview"} onClick={() => { onKind("interview"); setSuggestion(null); }}>
            Interview card
          </button>
          <button id="doc-pilot" type="button" aria-pressed={kind === "pilot"} onClick={() => { onKind("pilot"); setSuggestion(null); }}>
            Pilot proposal
          </button>
        </div>

        {kind === "pilot" && (
          <label className="mini-field" htmlFor="pilot-fee">
            <span>Fee (CAD)</span>
            <input
              id="pilot-fee"
              type="number"
              min={0}
              step={5}
              value={feeCents === null ? "" : feeCents / 100}
              onChange={(event) => {
                const raw = event.target.value;
                if (raw === "") {
                  onFee(null);
                  return;
                }
                const parsed = Number(raw);
                if (Number.isFinite(parsed) && parsed >= 0) onFee(Math.round(parsed * 100));
              }}
            />
          </label>
        )}

        <article className="export-preview" id="export-preview" aria-label="Document preview">
          <header>
            <p className="print-kicker">AXIOM · {kind === "pilot" ? "pilot proposal" : "interview card"}</p>
            <h1>{doc.title}</h1>
            <p className="small muted">{doc.subtitle}</p>
          </header>
          {doc.sections.map((section) => (
            <section key={section.heading}>
              <h3>{section.heading}</h3>
              <p>{section.body}</p>
            </section>
          ))}
        </article>

        <div className="row">
          <button id="suggest-contents" type="button" className="button button--quiet" onClick={() => void suggest()}>
            Suggest contents
          </button>
          <button id="print-document" type="button" className="button" onClick={() => window.print()}>
            Print / PDF
          </button>
          <button id="download-markdown" type="button" className="button button--quiet" onClick={download}>
            Download Markdown
          </button>
        </div>
        {suggestion && (
          <div id="battle-suggestion" className="input-preview">
            <p>
              <strong id="battle-origin">{suggestion.origin}</strong> ordering; the renderer still
              owns every number and unit.
            </p>
            <p id="battle-ids">
              Claims: {suggestion.claims.join(", ") || "none"} · Questions:{" "}
              {suggestion.questions.join(", ") || "none"}
            </p>
          </div>
        )}
        {suggestionError && (
          <p id="battle-fallback" role="status" className="banner">
            {suggestionError} The local order is used for printing.
          </p>
        )}
        <p className="hint">
          Both documents render locally with no provider call. A missing price, fee or supported claim
          is printed as a gap, not filled in.
        </p>
      </section>
    </div>
  );
}
