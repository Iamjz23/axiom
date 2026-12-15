import { useEffect, useId, useMemo, useReducer, useState } from "react";
import { checkEnvelope, parseEnvelope, type OutwardEnvelope } from "../domain/outwardEnvelope";
import { FACT_IDS } from "../domain/permittedFacts";
import type { StudioMeta } from "../domain/studio";
import { hudTelemetry } from "../domain/telemetry";
import type { useDerived } from "../state/derived";
import type { LiabilityView } from "./Liability";
import { unproven } from "../domain/liability";
import "../styles/telemetry.css";

type Audit = {
  envelope: OutwardEnvelope | null;
  blueprintId: string | null;
  branchId: string | null;
  revision: number;
  saved: boolean;
};
type Props = {
  derived: ReturnType<typeof useDerived>;
  meta: StudioMeta | null;
  masked: boolean;
  audit?: Audit;
  onDetails: () => void;
  onTrust: () => void;
  saveParked?: boolean;
  onTrace: () => void;
  cue?: {label:string;run:()=>void;id?:string}|null;
  cueSuspended?:boolean;
  cueQuestion?:boolean;
  manualTrace?:boolean;
  traceReady?: boolean;
  traceLabel?: string;
  whatIf?: boolean;
  liability?: LiabilityView;
  synthesizing?: boolean;
  probing?: boolean;
  injected?: boolean;
};

function useTooltip() {
  const description = useId();
  const [open, setOpen] = useState(false);
  // Hover does not move keyboard focus. Escape must still clear the tooltip.
  useEffect(() => {
    if (!open) return;
    const dismiss = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.stopPropagation();
        setOpen(false);
      }
    };
    document.addEventListener("keydown", dismiss, true);
    return () => document.removeEventListener("keydown", dismiss, true);
  }, [open]);
  return { description, open, setOpen };
}

function Trace({ label, ready, traceable, onTrace, probing, synthesizing,cue,manual }: { cue?:Props["cue"];manual?:boolean;label?: string; ready: boolean; traceable: boolean; onTrace: () => void; probing: boolean; synthesizing: boolean }) {
  const { description, open, setOpen } = useTooltip();
  const reason = cue ? null : synthesizing ? "Close the Ghost to trace the saved branch." : probing ? "Close Probe before tracing an order." : !ready ? "Order tracing is not available yet." : !traceable ? "No cases to trace." : null;
  return (
    <span className="hud-trace-wrap" tabIndex={reason ? 0 : undefined} role="group"
      aria-label="Order trace" aria-describedby={reason ? description : undefined}
      onFocus={() => setOpen(!!reason)} onBlur={() => setOpen(false)}
      onMouseEnter={() => setOpen(!!reason)} onMouseLeave={() => setOpen(false)}>
      <button type="button" className="hud-trace" data-secondary={manual||undefined} id={cue?.id??(cue?"studio-cue":manual?"studio-manual-trace":undefined)} onClick={reason ? undefined : cue?.run??onTrace}
        disabled={!!reason} aria-describedby={reason ? description : undefined}>
          <svg aria-hidden="true" width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round">
            <circle cx="5" cy="18" r="2.5" /><path d="M7.5 18H16a3 3 0 0 0 0-6H8a3 3 0 0 1 0-6h11m-4-4 4 4-4 4" />
          </svg>
          {cue?.label ?? label ?? "Trace 1 Order"}
      </button>
      {reason && <span role="tooltip" id={description} hidden={!open}>{reason}</span>}
    </span>
  );
}

function Outcome({ label, why, value }: ReturnType<typeof hudTelemetry>["outcomes"][number]) {
  const { description, open, setOpen } = useTooltip();
  return (
    <div className="hud-outcome" onMouseEnter={() => setOpen(true)} onMouseLeave={() => setOpen(false)}>
      <button type="button" aria-describedby={description} onFocus={() => setOpen(true)}
        onClick={() => setOpen(true)} onBlur={() => setOpen(false)}>
        <span className="hud-caption">
          <span>{label}</span>
          <svg aria-hidden="true" width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.35">
            <circle cx="8" cy="8" r="6.2" /><path d="M8 7v4.2M8 4.6v1.3" />
          </svg>
        </span>
        <strong className={value === "Needs Price Anchor" ? "hud-needed" : ""}>{value}</strong>
      </button>
      <span role="tooltip" id={description} hidden={!open}>
        <b aria-hidden="true">{label} · {value}</b>
        {why}
      </span>
    </div>
  );
}

/** An informational link to the existing sharing check, never export authorization.
 * A refresh may briefly retain its previous envelope. Retire counts at expiry even
 * when the replacement is still in flight. Fault survival never grants export permission. */
function Trust({ audit, onTrust, liability, digest }: Pick<Props, "audit" | "onTrust" | "liability"> & { digest: string }) {
  const { description, open, setOpen } = useTooltip();
  const matched = audit?.saved && liability && !liability.suspended && liability.digest === digest &&
    liability.receipt && !liability.receipt.stale && liability.receipt.branch_id === audit.branchId &&
    liability.receipt.base_rev === audit.revision;
  const evidence = matched ? liability : unproven(liability?.receipt
    ? "Refresh this revision to check its tests." : liability?.reason ?? "Apply a proposal to test a saved candidate.");
  const snapshot = useMemo(() => {
    const envelope = parseEnvelope(audit?.envelope);
    if (!envelope) return null;
    const withheld = FACT_IDS.filter((id) =>
      !envelope.permitted_fact_ids.includes(id) || envelope.withheld_fact_ids.includes(id)).length;
    const blocked = new Set(envelope.blocked).size;
    const restricted = envelope.restricted || !!(withheld || blocked);
    const status = blocked ? blocked + (blocked === 1 ? " blocker" : " blockers")
      : withheld ? withheld + (withheld === 1 ? " redaction" : " redactions")
      : restricted ? "Restricted" : "0 redactions";
    return { envelope, status, restricted };
  }, [audit?.envelope]);
  const envelope = snapshot?.envelope;
  const [, recheck] = useReducer((tick) => tick + 1, 0);
  useEffect(() => {
    if (!envelope) return;
    const remaining = Date.parse(envelope.expires_at) - Date.now();
    const timer = window.setTimeout(recheck, Math.max(0, remaining));
    return () => window.clearTimeout(timer);
  }, [envelope]);

  const verified = audit?.saved && envelope && !checkEnvelope(envelope, {
    destination: "markdown", blueprintId: audit.blueprintId, branchId: audit.branchId,
    revision: audit.revision, now: Date.now(),
  }) ? snapshot : null;

  return (
    <div className="hud-trust-wrap" onMouseEnter={() => setOpen(true)} onMouseLeave={() => setOpen(false)}>
      <button type="button" className="hud-trust" onClick={onTrust} aria-describedby={description}
        onFocus={() => setOpen(true)} onBlur={() => setOpen(false)}>
        <span data-liability={evidence.status}>{evidence.status}</span>
        {matched && <small>{evidence.count} of 2 distinct modeled faults survived</small>}
        <span className={verified?.restricted ? "hud-private" : ""}>{verified?.status ?? "Check sharing"} <span aria-hidden="true">↗</span></span>
      </button>
      <span role="tooltip" id={description} hidden={!open}>
        <b>{evidence.reason}</b>{evidence.criterion} Select to check sharing restrictions separately.
      </span>
    </div>
  );
}

export function AdaptiveHud({ derived, meta, masked, audit, onDetails, onTrust, onTrace, saveParked, traceReady = false, traceLabel, whatIf = false, probing = false, injected = false, synthesizing = false, liability,cue,cueSuspended,cueQuestion,manualTrace }: Props) {
  const { routed, routedRun, projection, poolTitles, sequential, atomic } = derived;
  const plan = atomic ?? sequential;
  const model = useMemo(() => masked ? null : hudTelemetry(
    { routed, routedRun, projection, poolTitles, sequential, atomic }, meta?.domain_kpis,
  ), [masked, routed, routedRun, projection, poolTitles, sequential, atomic, meta?.domain_kpis]);
  if (!model) return (
    <section id="studio-hud" aria-label="Live telemetry">
      <span className="hud-mask">Predict before revealing the result.</span>
    </section>
  );

  const { flow, bottleneck, outcomes } = model;
  const state = bottleneck?.state ?? "Unknown";
  const label = plan ? "Peak planned load" : state === "Unknown" ? "Check capacity"
    : state === "Blocked" ? "Bottleneck" : "Peak planned load";
  const heading = bottleneck ? label + " · " + bottleneck.name : label;
  const detail = bottleneck ? heading + " · " + bottleneck.detail : "Check the route and capacity inputs.";
  const total = plan ? plan.result?.ledger.arrived
    : routed ? routedRun?.result.ledger.arrived : projection.result?.requested.units;
  const served = total == null || flow.served === "Unknown"
    ? "Served unknown" : flow.served + " of " + total.toLocaleString("en-CA") + " served";
  const holds = flow.held === "—" ? "Holds not tracked" : flow.held === "Unknown" ? "Holds unknown" : flow.held + " held";
  const note = [holds, flow.note && flow.note !== holds ? flow.note : null].filter(Boolean).join(" · ");
  return (
    <section id="studio-hud" data-injected={injected || undefined}
      aria-label={synthesizing ? "Ghost preview telemetry" : injected ? "Hypothetical Probe telemetry" : "Live telemetry"}>
      <div className="hud-flow">
        <button type="button" disabled={probing || synthesizing || !!(plan && !plan.result)} onClick={onDetails} title={note || "See case details"}>
          <strong>{served}</strong>
          <span className="hud-caption">{note}</span>
        </button>
        {!cueSuspended && cueQuestion && <span className="hud-cue-note" id="studio-cue-question">Which input should we verify?</span>}
        {!cueSuspended && <Trace cue={cue} manual={manualTrace} label={!probing && !synthesizing ? traceLabel : undefined} probing={probing} synthesizing={synthesizing} ready={traceReady && (cue!==null || !!manualTrace)} traceable={flow.traceable} onTrace={onTrace} />}
      </div>
      <button type="button" className="hud-pool" disabled={probing || synthesizing || !!(plan && !plan.result)} onClick={onDetails} title={detail} data-state={state}>
        <span className="hud-caption"><span>{heading}</span></span>
        <span className="hud-line">
          <strong>{bottleneck?.load ?? "Unknown"}</strong>
          {bottleneck && bottleneck.load !== "Unknown" && <small>{state}</small>}
        </span>
        {bottleneck?.fillPercent != null &&
          <span className="hud-meter" aria-hidden="true"><span style={{ width: bottleneck.fillPercent + "%" }} /></span>}
        <span className="sr-only">{bottleneck?.detail ?? detail}</span>
      </button>
      {outcomes.map((outcome, index) => <Outcome key={index} {...outcome} />)}
      {plan ? (
        <div className="hud-trust hud-basis" title="Local calculation. Export checks sharing permission separately.">
          <span>{plan.result ? "MODELED" : "DRAFT"}</span>
          <span>{!plan.result ? "Check inputs" : plan.spec?.basis === "observed" ? "Ordered cases" : "Joint scenario"}</span>
        </div>
      ) : synthesizing ? (
        <button type="button" className="hud-trust" disabled title="Apply or close the Ghost before sharing.">
          <span>GHOST</span>
          <span>Not saved</span>
        </button>
      ) : probing ? (
        <button type="button" className="hud-trust" disabled title="Close Probe before checking sharing.">
          <span>{injected ? "SIMULATED" : "PROBE"}</span>
          <span>{injected ? "Fault injected" : "No fault applied"}</span>
        </button>
      ) : whatIf ? (
        <button type="button" className="hud-trust" disabled title="Save this variant before checking sharing.">
          <span>UNPROVEN</span>
          <span>Save variant first</span>
        </button>
      ) : saveParked ? (
        <button type="button" className="hud-trust" disabled title="Resolve the save before sharing.">
          <span>UNPROVEN</span>
          <span>Sharing paused</span>
        </button>
      ) : <Trust audit={audit} onTrust={onTrust} liability={liability} digest={derived.digest} />}
    </section>
  );
}
