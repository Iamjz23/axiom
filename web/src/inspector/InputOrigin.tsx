import { fieldInput } from "../domain/decisionWitness";
import { formatMoney } from "../domain/format";
import type { StudioMeta } from "../domain/studio";
import type { BoardNode } from "../domain/types";

/** Identify a stored input, not an output, and jump to the field on request.
 * No quote, reviewer, native ID, or claim text belongs in this summary. */
export function InputOrigin({ node, meta, currency, onInspect }: {
  node: BoardNode; meta: StudioMeta | null; currency: string; onInspect: (fieldId: string) => void;
}) {
  const d = node.data;
  const duration = (s?: number | null) =>
    s == null ? "Unknown" : s > 0 && s % 60 === 0 ? s / 60 + " min" : s + " s";
  const item = d.family === "process"
    ? ["activeSeconds", "Active time", duration(d.activeSeconds), "field-active-minutes"]
    : d.family === "constraint"
    ? ["availableSeconds", "Weekly capacity", duration(d.availableSeconds), "field-available-minutes"]
    : d.family === "decision" && d.observedCases?.length
    ? ["observedCases", "Ordered cases", String(d.observedCases.length), "field-split-observed"]
    : d.family === "decision"
    ? ["exceptionCases", "Exception cases", String(d.exceptionCases ?? "Unknown"), "field-split-exception"]
    : d.family === "demand"
    ? ["requestedUnits", "Weekly volume", String(d.requestedUnits ?? "Unknown"), "field-prov-requestedUnits"]
    : d.family === "economics"
    ? ["fixedWeeklyCents", "Fixed weekly cost", formatMoney(d.fixedWeeklyCents, currency), "field-fixed"]
    : null;
  if (!item) return null;
  const [field, label, value, id] = item;
  const { status } = fieldInput({meta}, node, field);
  const confidence = meta?.confidence[node.id]?.[field];
  const description = {
    missing:"Missing input", disputed:"Disputed", unverified:"Origin unverified", observed:"Marked observed",
    assumed:confidence?.kind === "base_rate" && confidence.modified ? "Edited assumption" : "Assumed",
    quoted:"Quoted · not verified",
  }[status];
  return <button id="input-origin" type="button" data-basis={status} onClick={() => onInspect(id)}>
    <span><b>{label} · {value}</b><small>{description}</small></span>
    <span>Inspect <span aria-hidden="true">↓</span></span>
  </button>;
}
