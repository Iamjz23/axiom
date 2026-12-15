import { useState } from "react";
import { api } from "../api/client";
import { briefsFrom } from "../domain/destinationBriefs";
import type { DocumentKind, DocumentView } from "../domain/documents";
import type { OutwardEnvelope, PreparedArtifact } from "../domain/outwardEnvelope";
import { branchCurrency } from "../domain/format";
import { branchOfferContext, compareOffers, OFFER_SHAPES, seedOfferOptions } from "../domain/offers";
import type {
  DestinationBriefs,
  InterviewBrief,
  OfferShape,
  PilotBrief,
  PilotOffer,
  ProductBrief,
} from "../domain/types";
import { useBlueprint } from "../state/blueprint";
import { ArtifactTracking } from "./ArtifactTracking";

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

function BriefField({
  id,
  label,
  value,
  onChange,
  multiline = false,
}: {
  id: string;
  label: string;
  value: string;
  onChange: (next: string) => void;
  multiline?: boolean;
}) {
  return (
    <label className="mini-field" htmlFor={id}>
      <span>{label}</span>
      {multiline ? (
        <textarea id={id} rows={2} value={value} onChange={(event) => onChange(event.target.value)} />
      ) : (
        <input id={id} type="text" value={value} onChange={(event) => onChange(event.target.value)} />
      )}
    </label>
  );
}

export function ExportPanel({
  kind,
  onKind,
  envelope,
  onReviewSource,
  onReviewLogs,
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
  envelope?: OutwardEnvelope | null;
  onReviewSource?: (id: string) => void;
  onReviewLogs?: () => void;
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
  const demand = nodes.find((node) => node.data.family === "demand");
  const briefs = briefsFrom(nodes);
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

  /**
   * W7b: the briefs live on the demand card, so a reload keeps them and the
   * same reviewed text feeds the destination page. Editing one field does not
   * touch another audience's brief.
   */
  const saveBriefs = (next: DestinationBriefs) => {
    if (!demand) return;
    useBlueprint.getState().updateNodeData(demand.id, { destinationBriefs: next });
  };
  const setPilotBrief = (patch: Partial<PilotBrief>) =>
    saveBriefs({ ...briefs, pilot: { ...briefs.pilot, ...patch } });
  const setProductBrief = (patch: Partial<ProductBrief>) =>
    saveBriefs({ ...briefs, product: { ...briefs.product, ...patch } });
  const setInterviewBrief = (patch: Partial<InterviewBrief>) =>
    saveBriefs({ ...briefs, interview: { ...briefs.interview, ...patch } });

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
    // The product page is ordered by its envelope, not by a model; the reviewed
    // local order is what it carries.
    if (kind === "product") {
      localSelection();
      setSuggestionError("The vertical-product page is ordered by its envelope; the local reviewed order is used.");
      return;
    }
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

  const kicker =
    kind === "pilot"
      ? "pilot proposal"
      : kind === "product"
        ? "vertical product template"
        : kind === "disposition"
          ? "disposition memo"
          : "interview card";

  return (
    <div className="drawer" role="dialog" aria-modal="true" aria-label="Export" id="export-panel">
      <header className="drawer__head">
        <h2>Export</h2>
        <button type="button" className="quiet small" onClick={onClose}>
          Close
        </button>
      </header>
      <section className="drawer__body">
        {/* Local navigation only. Nothing here is copied into doc, print or Markdown. */}
        {envelope && (envelope.restricted || envelope.blocked.length > 0) && (
          <section className="studio-redactions" aria-label="Sharing restrictions">
            <strong>Some information stays private</strong>
            {onReviewSource && envelope.sources.filter((source) => source.scope === "private").map((source, index) => (
              <button key={source.id} type="button" onClick={() => onReviewSource(source.id)}>
                Review private source {index + 1}
              </button>
            ))}
            {onReviewLogs && envelope.logs.some((log) => log.scope === "private") && (
              <button type="button" onClick={onReviewLogs}>Review private field notes</button>
            )}
            {!!envelope.withdrawn?.length && <span>Withdrawn claims are excluded.</span>}
          </section>
        )}
        <div className="segmented" role="group" aria-label="Document">
          <button id="doc-interview" type="button" aria-pressed={kind === "interview"} onClick={() => { onKind("interview"); setSuggestion(null); }}>
            Interview card
          </button>
          <button id="doc-pilot" type="button" aria-pressed={kind === "pilot"} onClick={() => { onKind("pilot"); setSuggestion(null); }}>
            Pilot proposal
          </button>
          <button
            id="doc-product"
            type="button"
            aria-pressed={kind === "product"}
            onClick={() => {
              onKind("product");
              setSuggestion(null);
            }}
          >
            Vertical product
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

        {kind === "product" && (
          <section id="product-brief">
            <p className="small muted">
              A repeatable template carries its envelope, its owner and its failure modes. Empty
              fields are printed as named gaps; a fork or demo is never a paying account.
            </p>
            <div className="two-up">
              <BriefField id="product-version" label="Template version" value={briefs.product.version} onChange={(next) => setProductBrief({ version: next })} />
              <BriefField id="product-reviewed-on" label="Reviewed on" value={briefs.product.reviewedOn} onChange={(next) => setProductBrief({ reviewedOn: next })} />
            </div>
            <BriefField id="product-reviewed-by" label="Reviewed by" value={briefs.product.reviewedBy} onChange={(next) => setProductBrief({ reviewedBy: next })} />
            <BriefField id="product-applicability" label="Applicability envelope" value={briefs.product.applicability} onChange={(next) => setProductBrief({ applicability: next })} multiline />
            <BriefField id="product-operator-role" label="Operator role" value={briefs.product.operatorRole} onChange={(next) => setProductBrief({ operatorRole: next })} />
            <BriefField id="product-local-measurements" label="Local measurements" value={briefs.product.localMeasurements} onChange={(next) => setProductBrief({ localMeasurements: next })} multiline />
            <BriefField id="product-unsupported" label="Unsupported cases" value={briefs.product.unsupportedCases} onChange={(next) => setProductBrief({ unsupportedCases: next })} multiline />
            <div className="two-up">
              <BriefField id="product-setup" label="Setup effort" value={briefs.product.setupEffort} onChange={(next) => setProductBrief({ setupEffort: next })} />
              <BriefField id="product-overrides" label="Local overrides" value={briefs.product.overrides} onChange={(next) => setProductBrief({ overrides: next })} />
            </div>
            <BriefField id="product-failure-modes" label="Failure modes" value={briefs.product.failureModes} onChange={(next) => setProductBrief({ failureModes: next })} multiline />
          </section>
        )}

        {kind === "interview" && (
          <section id="interview-brief">
            <p className="small muted">
              One dated posting, an anonymized sample, an unaided three-minute explanation, an
              adverse case and one concrete question. The page distinguishes a simulated
              recommendation from a prior achievement by name.
            </p>
            <BriefField id="interview-posting" label="Posting title" value={briefs.interview.postingTitle} onChange={(next) => setInterviewBrief({ postingTitle: next })} />
            <div className="two-up">
              <BriefField id="interview-posted" label="Posting date (YYYY-MM-DD)" value={briefs.interview.postingDated} onChange={(next) => setInterviewBrief({ postingDated: next })} />
              <BriefField id="interview-publication" label="Where it was published" value={briefs.interview.publication} onChange={(next) => setInterviewBrief({ publication: next })} />
            </div>
            <BriefField id="interview-sample" label="Anonymized work sample" value={briefs.interview.sample} onChange={(next) => setInterviewBrief({ sample: next })} multiline />
            <BriefField id="interview-explanation" label="Unaided three-minute explanation" value={briefs.interview.explanation} onChange={(next) => setInterviewBrief({ explanation: next })} multiline />
            <BriefField id="interview-adverse" label="An adverse case" value={briefs.interview.adverseCase} onChange={(next) => setInterviewBrief({ adverseCase: next })} multiline />
            <BriefField id="interview-question" label="One question for the employer" value={briefs.interview.employerQuestion} onChange={(next) => setInterviewBrief({ employerQuestion: next })} />
            <BriefField id="interview-prior" label="A prior achievement (not from this app)" value={briefs.interview.priorAchievement} onChange={(next) => setInterviewBrief({ priorAchievement: next })} multiline />
          </section>
        )}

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
            <BriefField id="pilot-exclusions" label="Baseline exclusions" value={briefs.pilot.exclusions} onChange={(next) => setPilotBrief({ exclusions: next })} />
            <div className="two-up">
              <BriefField id="pilot-ordinary" label="An ordinary case" value={briefs.pilot.ordinaryCase} onChange={(next) => setPilotBrief({ ordinaryCase: next })} />
              <BriefField id="pilot-held" label="A held case" value={briefs.pilot.heldCase} onChange={(next) => setPilotBrief({ heldCase: next })} />
            </div>
            <div className="two-up">
              <BriefField id="pilot-approver" label="Responsible approver" value={briefs.pilot.approver} onChange={(next) => setPilotBrief({ approver: next })} />
              <BriefField id="pilot-time-bound" label="Time bound" value={briefs.pilot.timeBound} onChange={(next) => setPilotBrief({ timeBound: next })} />
            </div>
            <BriefField id="pilot-decline" label="Clear decline ask" value={briefs.pilot.declineAsk} onChange={(next) => setPilotBrief({ declineAsk: next })} />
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
            <p className="print-kicker">AXIOM · {kicker}</p>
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
        <ArtifactTracking title={demand?.data.title ?? doc.title} />
        <p className="hint">
          Every document renders locally with no provider call. A missing posting date, approver,
          envelope or supported claim is printed as a gap, not filled in.
        </p>
      </section>
    </div>
  );
}
