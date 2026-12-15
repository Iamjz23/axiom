import { useLayoutEffect, useMemo, useRef } from "react";
import { traceOf } from "../domain/trace";
import type { BoardEdge, BoardNode } from "../domain/types";

/**
 * "Read route and responsibilities": the selected route read in work order.
 *
 * Every step answers the four questions a newcomer actually asks — who owns it,
 * what goes in and comes out, what releases it and who may say yes, and what
 * evidence backs it — and the panel ends with what the route still cannot
 * answer. Nothing here is computed by the panel: it renders `traceOf`.
 */
export function TracePanel({
  nodes,
  edges,
  focusId,
  onClose,
}: {
  nodes: BoardNode[];
  edges: BoardEdge[];
  focusId: string | null;
  onClose: () => void;
}) {
  const trace = useMemo(() => traceOf(nodes, edges, focusId), [nodes, edges, focusId]);
  const focused = trace.steps.find((step) => step.focus) ?? null;
  const body = useRef<HTMLElement>(null);
  useLayoutEffect(() => {
    const frame = body.current;
    const target = frame?.querySelector<HTMLElement>('[aria-current="step"]');
    if (!frame || !target) return;
    // Scroll only the drawer. Keep dialog focus, canvas position and the
    // browser's page offset intact, including on return from another step.
    const view = frame.getBoundingClientRect();
    const step = target.getBoundingClientRect();
    if (step.top < view.top || step.bottom > view.bottom) {
      frame.scrollTop += step.top - view.top - Math.max(8, (view.height - step.height) / 2);
    }
  }, [focused?.id]);

  return (
    <div className="drawer" role="dialog" aria-modal="true" aria-label="Read route and responsibilities" id="trace-panel">
      <header className="drawer__head">
        <h2>Read route and responsibilities</h2>
        <button type="button" className="quiet small" onClick={onClose}>
          Close
        </button>
      </header>
      <section className="drawer__body" ref={body}>
        <p className="hint">
          The route in work order, as the graph states it. A question with no answer on the map
          stays unanswered at the bottom instead of being guessed.
        </p>

        {trace.request ? (
          <div className="trace-bookend" id="trace-request">
            <span className="card__family">Request</span>
            <strong>{trace.request.title}</strong>
            <span className="small muted">
              {trace.request.units === null
                ? `${trace.request.unitLabel} count unknown`
                : `${trace.request.units} ${trace.request.unitLabel}${trace.request.units === 1 ? "" : "s"}`}
              {" · "}
              {trace.request.actor || "requester unknown"}
              {" · "}
              {trace.request.priceKnown ? "price recorded" : "price unknown"}
            </span>
          </div>
        ) : (
          <p id="trace-request" className="hint">
            This branch has no demand card yet, so there is no case to trace.
          </p>
        )}

        {focused && (
          <p className="banner" id="trace-focus">
            Reading <strong>{focused.title}</strong>, step {focused.index} of {trace.steps.length}.
          </p>
        )}

        {!trace.ordered && (
          <p className="banner" id="trace-ordered-warning" role="status">
            {trace.routeIssue==="choose-route"
              ? "Select a step unique to the standard or exception route. Only their shared start is shown here."
              : trace.routeIssue==="unverified-route"
                ? "The links do not establish the selected route. No route or release is inferred."
                : "The volume route does not run from the request to the outcome in one line, so the order below is only the part that is wired."}
          </p>
        )}

        <ol id="trace-steps" className="trace-steps">
          {trace.steps.map((step) => (
            <li
              key={step.id}
              id={`trace-step-${step.id}`}
              data-step={step.id}
              data-focus={step.focus ? "true" : "false"}
              aria-current={step.focus ? "step" : undefined}
              data-held={step.blockedBy ? "true" : "false"}
              className={`trace-step${step.focus ? " trace-step--focus" : ""}`}
            >
              <div className="trace-step__head">
                <span className="trace-step__index">{step.index}</span>
                <strong>{step.title}</strong>
                <span className="small muted">{step.owner || "owner unknown"}</span>
              </div>
              <p className="small" id={`trace-artifacts-${step.id}`}>
                {step.artifactIn ?? "artifact in unknown"} → {step.artifactOut ?? "artifact out unknown"}
              </p>
              <p className="small muted">
                {step.actor ? `Done by ${step.actor}` : "Actor unknown"}
                {step.tag ? ` · ${step.tag}` : ""}
                {step.pool ? ` · uses ${step.pool}` : ""}
              </p>
              {step.gates.length > 0 ? (
                <ul className="trace-gates" id={`trace-gates-${step.id}`}>
                  {step.gates.map((gate) => (
                    <li key={gate.id} data-gate={gate.id} data-state={gate.state}>
                      {gate.state === "pass" ? "Gate passes in model. Reviewer:" : gate.state === "fail" ? "Gate fails in model. Reviewer:" : "Gate state unknown. Reviewer:"}{" "}
                      <strong>{gate.reviewer ?? "nobody named"}</strong>
                      {gate.condition ? ` — ${gate.condition}` : ""}
                      {gate.state !== "pass" ? ` (${gate.state})` : ""}
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="small muted">No release condition is recorded on this step.</p>
              )}
              {step.evidence.length > 0 && (
                <ul className="trace-evidence" id={`trace-evidence-${step.id}`}>
                  {step.evidence.map((claim) => (
                    <li key={claim.id} data-review={claim.review}>
                      “{claim.quote ?? claim.title}” — {claim.review}
                      {claim.sourceTitle ? ` · ${claim.sourceTitle}` : ""}
                    </li>
                  ))}
                </ul>
              )}
              {step.unknowns.length > 0 && (
                <p className="small muted" id={`trace-unknowns-${step.id}`}>
                  Unverified: {step.unknowns.join(", ")}
                </p>
              )}
            </li>
          ))}
        </ol>
        {trace.steps.length === 0 && (
          <p className="hint" id="trace-empty">
            No process step is wired into the route yet.
          </p>
        )}

        {trace.outcome && (
          <div className="trace-bookend" id="trace-outcome">
            <span className="card__family">Outcome</span>
            <strong>{trace.outcome.title}</strong>
            <span className="small muted">
              {trace.outcome.currency} · {trace.outcome.fixedKnown ? "fixed cost recorded" : "fixed cost unknown"}
            </span>
          </div>
        )}

        {trace.decisionOwner && <p id="trace-decision-owner">Decision owner: {trace.decisionOwner}</p>}
        <h3>Release in this model</h3>
        <p id="trace-release">
          <strong>{trace.releaseOwner ?? "Release authority not recorded"}</strong>
          {trace.releaseGate && <> · Recorded gate state: {trace.releaseGate.state}</>}
          {trace.releaseCondition ? ` — ${trace.releaseCondition}` : ""}
          <span className="small muted"> · Verify the actual approval rule separately.</span>
        </p>

        <h3>What remains unverified</h3>
        {trace.unverified.length > 0 ? (
          <ul id="trace-unverified">
            {trace.unverified.map((item) => (
              <li key={item}>{item}</li>
            ))}
          </ul>
        ) : (
          <p id="trace-unverified" className="good-text">
            Every step names its owner, artifact, release condition and supporting evidence.
          </p>
        )}
      </section>
    </div>
  );
}
