import { useState } from "react";
import { api } from "../api/client";
import type { DocumentKind, DocumentView } from "../domain/documents";
import type { PreparedArtifact } from "../domain/outwardEnvelope";
import { branchCurrency } from "../domain/format";
import { branchOfferContext, compareOffers, OFFER_SHAPES, seedOfferOptions } from "../domain/offers";
import type { OfferShape, PilotOffer } from "../domain/types";
import { useBlueprint } from "../state/blueprint";

const EMPTY_OFFER: PilotOffer = {
  shape: "diagnostic",
  buyer: "",
  buyerAlternative: "",
  switchingCost: "",
  purchaseAuthority: "",
  quotedScope: "",
  killQuestion: "",
  payer: "",
  paidOutcome: "",
  priceBasis: "",
  feeCents: null,
  deliverable: "",
  duration: "",
  ownerInputs: "",
  paymentTrigger: "",
  successRule: "",
  stopRule: "",
  rollback: "",
};

export function ExportPanel({
  kind,
  onKind,
  pilot,
  onPilot,
  offers,
  onOffers,
  doc,
  onSelection,
  onPrint,
  onRecheck,
  onClose,
}: {
  kind: DocumentKind;
  onKind: (kind: DocumentKind) => void;
  pilot: PilotOffer | null;
  onPilot: (next: PilotOffer) => void;
  offers: PilotOffer[];
  onOffers: (next: PilotOffer[]) => void;
  doc: DocumentView;
  onSelection: (selection: { claims: string[]; questions: string[] } | null) => void;
  /**
   * Handbook 5 step 8: "Recheck permissions at send time and at print time."
   * This drawer used to call window.print() itself, so the one print path that
   * refreshes the sharing state was bypassed from here.
   */
  onPrint: () => void;
  /**
   * Fetch the destination's authorization envelope and return the artifact
   * composed from it, or null when that failed and nothing may leave.
   */
  onRecheck: () => Promise<PreparedArtifact | null>;
  onClose: () => void;
}) {
  const nodes = useBlueprint((state) => state.nodes);
  const currency = branchCurrency(nodes);
  const offer = pilot ?? EMPTY_OFFER;
  const setOffer = (patch: Partial<PilotOffer>) => onPilot({ ...offer, ...patch });
  const options = offers.length > 0 ? offers : seedOfferOptions(offer);
  const [comparison, setComparison] = useState<ReturnType<typeof compareOffers> | null>(null);
  const updateOption = (shape: OfferShape, patch: Partial<PilotOffer>) =>
    onOffers(options.map((entry) => (entry.shape === shape ? { ...entry, ...patch } : entry)));
  const [suggestion, setSuggestion] = useState<{
    origin: string;
    claims: string[];
    questions: string[];
  } | null>(null);
  const [suggestionError, setSuggestionError] = useState<string | null>(null);

  const localSelection = () => {
    const nodes = useBlueprint.getState().nodes;
    const rank: Record<string, number> = {
      supported: 0,
      assumed: 1,
      unresolved: 2,
      contradicted: 3,
    };
    const claims = nodes
      .filter((node) => node.data.family === "evidence")
      .sort(
        (left, right) =>
          (rank[left.data.review ?? "assumed"] ?? 1) -
          (rank[right.data.review ?? "assumed"] ?? 1),
      )
      .map((node) => node.data.title)
      .slice(0, 4);
    const questions = nodes
      .filter((node) => node.data.family === "action")
      .map((node) => node.data.title)
      .slice(0, 3);
    onSelection({ claims, questions });
  };

  const suggest = async () => {
    setSuggestionError(null);
    try {
      await useBlueprint.getState().flushSave();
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
      // Deterministic local priority: supported, assumed, unresolved, then contradicted.
      localSelection();
      setSuggestionError(
        problem instanceof Error ? problem.message : "Falling back to the local order.",
      );
    }
  };

  /**
   * A download is an outward send as much as a print is: handbook 5 step 8 asks
   * for the permission recheck at send time. The parent rechecks, hands back the
   * composed document, and only then is a file written.
   */
  const download = async () => {
    const prepared = await onRecheck();
    if (!prepared) return;
    const blob = new Blob([prepared.markdown], { type: "text/markdown;charset=utf-8" });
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
          <button
            id="doc-disposition"
            type="button"
            aria-pressed={kind === "disposition"}
            onClick={() => {
              onKind("disposition");
              setSuggestion(null);
            }}
          >
            Disposition memo
          </button>
        </div>

        {kind === "pilot" && (
          <>
            <label className="mini-field" htmlFor="pilot-fee">
              <span>Fee ({currency})</span>
              <input
                id="pilot-fee"
                type="number"
                min={0}
                step={5}
                value={offer.feeCents === null ? "" : offer.feeCents / 100}
                onChange={(event) => {
                  const raw = event.target.value;
                  if (raw === "") {
                    setOffer({ feeCents: null });
                    return;
                  }
                  const parsed = Number(raw);
                  if (Number.isFinite(parsed) && parsed >= 0) setOffer({ feeCents: Math.round(parsed * 100) });
                }}
              />
            </label>
            <div className="two-up">
              <label className="mini-field" htmlFor="pilot-deliverable">
                <span>Deliverable</span>
                <input
                  id="pilot-deliverable"
                  type="text"
                  value={offer.deliverable}
                  onChange={(event) => setOffer({ deliverable: event.target.value })}
                />
              </label>
              <label className="mini-field" htmlFor="pilot-duration">
                <span>Duration</span>
                <input
                  id="pilot-duration"
                  type="text"
                  value={offer.duration}
                  onChange={(event) => setOffer({ duration: event.target.value })}
                />
              </label>
            </div>
            <label className="mini-field" htmlFor="pilot-owner-inputs">
              <span>Owner inputs</span>
              <input
                id="pilot-owner-inputs"
                type="text"
                value={offer.ownerInputs}
                onChange={(event) => setOffer({ ownerInputs: event.target.value })}
              />
            </label>
            <label className="mini-field" htmlFor="pilot-payment-trigger">
              <span>Payment trigger</span>
              <input
                id="pilot-payment-trigger"
                type="text"
                value={offer.paymentTrigger}
                onChange={(event) => setOffer({ paymentTrigger: event.target.value })}
              />
            </label>
            <div className="two-up">
              <label className="mini-field" htmlFor="pilot-success-rule">
                <span>Minimum success</span>
                <input
                  id="pilot-success-rule"
                  type="text"
                  value={offer.successRule}
                  onChange={(event) => setOffer({ successRule: event.target.value })}
                />
              </label>
              <label className="mini-field" htmlFor="pilot-stop-rule">
                <span>Stop rule</span>
                <input
                  id="pilot-stop-rule"
                  type="text"
                  value={offer.stopRule}
                  onChange={(event) => setOffer({ stopRule: event.target.value })}
                />
              </label>
            </div>
            <label className="mini-field" htmlFor="pilot-rollback">
              <span>Rollback</span>
              <input
                id="pilot-rollback"
                type="text"
                value={offer.rollback}
                onChange={(event) => setOffer({ rollback: event.target.value })}
              />
            </label>
            <label className="mini-field" htmlFor="pilot-shape">
              <span>Offer shape</span>
              <select
                id="pilot-shape"
                value={offer.shape ?? "diagnostic"}
                onChange={(event) => setOffer({ shape: event.target.value as OfferShape })}
              >
                {OFFER_SHAPES.map((shape) => (
                  <option key={shape.id} value={shape.id}>
                    {shape.label}
                  </option>
                ))}
              </select>
            </label>
            <label className="mini-field" htmlFor="pilot-buyer">
              <span>Buyer</span>
              <input
                id="pilot-buyer"
                type="text"
                value={offer.buyer ?? ""}
                onChange={(event) => setOffer({ buyer: event.target.value })}
              />
            </label>
            <label className="mini-field" htmlFor="pilot-alternative">
              <span>Buyer&apos;s alternative</span>
              <input
                id="pilot-alternative"
                type="text"
                value={offer.buyerAlternative ?? ""}
                onChange={(event) => setOffer({ buyerAlternative: event.target.value })}
              />
            </label>
            <div className="two-up">
              <label className="mini-field" htmlFor="pilot-switching">
                <span>Switching cost</span>
                <input
                  id="pilot-switching"
                  type="text"
                  value={offer.switchingCost ?? ""}
                  onChange={(event) => setOffer({ switchingCost: event.target.value })}
                />
              </label>
              <label className="mini-field" htmlFor="pilot-authority">
                <span>Purchase authority</span>
                <input
                  id="pilot-authority"
                  type="text"
                  value={offer.purchaseAuthority ?? ""}
                  onChange={(event) => setOffer({ purchaseAuthority: event.target.value })}
                />
              </label>
            </div>
            <label className="mini-field" htmlFor="pilot-scope">
              <span>Quoted scope</span>
              <input
                id="pilot-scope"
                type="text"
                value={offer.quotedScope ?? ""}
                onChange={(event) => setOffer({ quotedScope: event.target.value })}
              />
            </label>
            <label className="mini-field" htmlFor="pilot-kill">
              <span>Question that would kill the offer</span>
              <input
                id="pilot-kill"
                type="text"
                value={offer.killQuestion ?? ""}
                onChange={(event) => setOffer({ killQuestion: event.target.value })}
              />
            </label>
            <div className="two-up">
              <label className="mini-field" htmlFor="pilot-payer">
                <span>Payer (blank: same as the branch)</span>
                <input
                  id="pilot-payer"
                  type="text"
                  value={offer.payer ?? ""}
                  onChange={(event) => setOffer({ payer: event.target.value })}
                />
              </label>
              <label className="mini-field" htmlFor="pilot-paid-outcome">
                <span>Paid outcome (blank: same)</span>
                <input
                  id="pilot-paid-outcome"
                  type="text"
                  value={offer.paidOutcome ?? ""}
                  onChange={(event) => setOffer({ paidOutcome: event.target.value })}
                />
              </label>
            </div>

            <section id="offer-options">
              <p className="small muted">
                Three shapes, compared only under one payer and one paid outcome. A proposed fee adds
                zero to recorded collections.
              </p>
              <table className="pool-table" aria-label="Offer shapes">
                <thead>
                  <tr>
                    <th scope="col">Shape</th>
                    <th scope="col">Fee</th>
                    <th scope="col">Payer</th>
                    <th scope="col">Use</th>
                  </tr>
                </thead>
                <tbody>
                  {options.map((entry) => (
                    <tr key={entry.shape} id={`offer-${entry.shape}`}>
                      <td>
                        {OFFER_SHAPES.find((shape) => shape.id === entry.shape)?.label ?? entry.shape}
                      </td>
                      <td>
                        <input
                          id={`offer-fee-${entry.shape}`}
                          type="number"
                          min={0}
                          step={5}
                          value={entry.feeCents === null ? "" : entry.feeCents / 100}
                          onChange={(event) => {
                            const raw = event.target.value;
                            updateOption(entry.shape as OfferShape, {
                              feeCents: raw === "" ? null : Math.round(Number(raw) * 100),
                            });
                          }}
                        />
                      </td>
                      <td>
                        <input
                          id={`offer-payer-${entry.shape}`}
                          type="text"
                          value={entry.payer ?? ""}
                          placeholder="same as the branch"
                          onChange={(event) =>
                            updateOption(entry.shape as OfferShape, { payer: event.target.value })
                          }
                        />
                      </td>
                      <td>
                        <button
                          id={`use-offer-${entry.shape}`}
                          type="button"
                          className="button button--quiet"
                          onClick={() => onPilot({ ...entry })}
                        >
                          Use
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
              <button
                id="compare-offers"
                type="button"
                className="button button--quiet"
                onClick={() =>
                  setComparison(compareOffers(branchOfferContext(nodes), options))
                }
              >
                Compare offers
              </button>
              {comparison && (
                <div id="offer-comparison">
                  <p className="small">
                    {comparison.comparable.length} comparable shape(s),{" "}
                    {comparison.separate.length} separate experiment(s).
                  </p>
                  <ul>
                    {comparison.comparable.map((entry) => (
                      <li key={entry.shape}>
                        {OFFER_SHAPES.find((shape) => shape.id === entry.shape)?.label}:{" "}
                        {entry.offer.feeCents === null
                          ? "fee to agree"
                          : (entry.offer.feeCents / 100).toFixed(0) + " " + currency}
                      </li>
                    ))}
                    {comparison.separate.map((entry) => (
                      <li key={entry.shape} className="error-text">
                        {entry.shape}: {entry.reason}
                      </li>
                    ))}
                  </ul>
                  {comparison.problems.map((entry) => (
                    <p key={entry.shape} className="error-text small">
                      {entry.shape}: {entry.problems.join(" ")}
                    </p>
                  ))}
                </div>
              )}
            </section>
          </>
        )}

        {doc.printPrompt && (
          <p id="print-prompt" role="status" className="banner">
            {doc.printPrompt}
          </p>
        )}

        <article
          className="export-preview"
          id="export-preview"
          aria-label="Document preview"
          data-held={doc.held ? "true" : undefined}
        >
          <header>
            <p className="print-kicker">
          AXIOM · {kind === "pilot" ? "pilot proposal" : kind === "disposition" ? "disposition memo" : "interview card"}
        </p>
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
          <button id="print-document" type="button" className="button" onClick={() => onPrint()}>
            Print
          </button>
          <button
          id="download-markdown"
          type="button"
          className="button button--quiet"
          onClick={() => void download()}
        >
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
