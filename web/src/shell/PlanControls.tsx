import { useState, type ReactNode } from "react";
import type { PlanSettings } from "../domain/planUpgrade";
import { boundedOverlap, editOverlap, type PlanForm, type PlanGroup } from "./planInputs";

type Props = {
  limits?: ReactNode;
  base: PlanSettings;
  group: PlanGroup;
  form: PlanForm;
  upgrade: boolean;
  training: boolean;
  disabled: boolean;
  confirmed: boolean;
  onConfirm: (value: boolean) => void;
  onChange: (next: PlanForm) => void;
};

const numeric = { type: "text", inputMode: "numeric", autoComplete: "off", maxLength: 14 } as const;

function Pairing({ group, form, onChange }: Pick<Props, "group" | "form" | "onChange">) {
  const range = boundedOverlap(form, group);
  const cell = (key: "ss" | "se" | "es" | "ee", label: string) =>
    <td><input {...numeric} aria-label={label} id={"plan-" + key} value={form[key]} placeholder="–"
      onChange={e => onChange({ ...form, [key]: e.target.value })} /></td>;
  return <section className="plan-pairing">
    <table aria-label="Joint counts by first route and second check">
      <thead><tr><th scope="col">First review</th><th scope="col">File</th><th scope="col">Sign</th><th scope="col">Total</th></tr></thead>
      <tbody>
        <tr><th scope="row">Standard</th>{cell("ss", "Standard then file")}{cell("se", "Standard then sign")}<td>{group.standard}</td></tr>
        <tr><th scope="row">Exception</th>{cell("es", "Exception then file")}{cell("ee", "Exception then sign")}<td>{group.exception}</td></tr>
      </tbody>
      <tfoot><tr><th scope="row">Cases</th><td>{range ? Number(form.ss) + Number(form.es) : "–"}</td>
        <td>{range ? Number(form.se) + Number(form.ee) : "–"}</td><td>{group.standard + group.exception}</td></tr></tfoot>
    </table>
    {range && <label className="plan-line">
      <span>How many need both?<small>Exception and signature. Keeps totals fixed.</small></span>
      {range.max - range.min <= 30
        ? <select id="plan-overlap" value={form.ee} disabled={range.max === range.min}
            onChange={e => onChange(editOverlap(form, group, Number(e.target.value)))}>
            {Array.from({ length: range.max - range.min + 1 }, (_, i) =>
              <option key={i}>{i + range.min}</option>)}
          </select>
        : <input id="plan-overlap" type="range" min={range.min} max={range.max} step={1} value={form.ee}
            aria-valuetext={form.ee + " cases"} onChange={e => onChange(editOverlap(form, group, Number(e.target.value)))} />}
    </label>}
  </section>;
}

function OrderedRows({ group, form, onChange, upgrade }: Pick<Props, "group" | "form" | "onChange" | "upgrade">) {
  const [start, page] = useState(0);
  const count = group.rows.length;
  const size = 8;
  return <section className="plan-ordered">
    <p>{upgrade ? "Match each row in the original order. Unknown holds the case." :
      "These ordered rows are fixed. Missing classifications hold the case."}</p>
    {group.rows.slice(start, start + size).map((row, offset) => {
      const index = start + offset;
      return <label className="plan-line" key={index}>
        <span>#{index + 1} · {row.route}</span>
        <select id={"plan-row-" + (index + 1)} disabled={!upgrade} value={form.assignments[index] ?? ""}
          onChange={e => {
            const assignments = [...form.assignments];
            assignments[index] = e.target.value as PlanForm["assignments"][number];
            onChange({ ...form, assignments });
          }}>
          <option value="">Choose…</option><option value="standard">File</option>
          <option value="exception">Sign</option><option value="unknown">Unknown</option>
        </select>
      </label>;
    })}
    {count > size && <div className="plan-page">
      <button type="button" id="plan-prev-rows" disabled={!start} onClick={() => page(start - size)}>Previous</button>
      <span aria-live="polite">{start + 1}–{Math.min(count, start + size)} of {count}</span>
      <button type="button" id="plan-next-rows" disabled={start + size >= count} onClick={() => page(start + size)}>Next</button>
    </div>}
  </section>;
}

export function PlanControls({ limits, base, form, group, onChange, upgrade, disabled, training, confirmed, onConfirm }: Props) {
  const patch = (change: Partial<PlanForm>) => onChange({ ...form, ...change });
  const role = <label className="plan-line plan-role">
    <span>Review role</span>
    <input id="plan-reviewer" type="text" value={form.reviewer} maxLength={120} placeholder="Role required"
      autoComplete="off" onChange={e => patch({ reviewer: e.target.value })} />
  </label>;
  const amount = (key: "firstExceptionSeconds" | "filingSeconds" | "signerSeconds" | "signerRateCentsPerHour" | "signerCapacity",
    id: string, label: string, unit: string) => <div className="plan-line">
      <label htmlFor={id}>{label}<small>{unit}</small></label>
      <div className="plan-amount">
        <input id={id} {...numeric} value={form[key] ?? ""} placeholder="Unknown" onChange={e => patch({[key]: e.target.value})} />
        {(key === "signerRateCentsPerHour" || key === "signerCapacity") && form[key] != null &&
          <button type="button" aria-label={"Mark " + label.toLowerCase() + " unknown"} title="Set to unknown"
            onClick={() => patch({ [key]: null })}>×</button>}
      </div>
    </div>;
  return <fieldset disabled={disabled} className="plan-fields">
    <legend>Route settings</legend>
    <label className="plan-line">
      <span>Sign-off<small>Modeled, not real approval</small></span>
      <select id="plan-gate-state" value={form.approval}
        onChange={e => patch({approval: e.target.value as PlanForm["approval"]})}>
        <option value="unknown">Unknown</option>
        <option value="pass">Assume pass</option>
        <option value="fail">Assume refusal</option>
      </select>
    </label>
    {amount("signerCapacity", "plan-capacity", "Signer capacity", "Available seconds per week")}
    {limits}
    {base.secondOrder === "observed"
      ? <OrderedRows {...{form, group, upgrade, onChange}} />
      : <Pairing {...{form, group, onChange}} />}
    {upgrade && !training && role}
    <details className="plan-assumptions">
      <summary>
        Time &amp; order
        <small>Exception {upgrade && form.firstExceptionSeconds !== String(base.firstExceptionSeconds) &&
          <>{base.firstExceptionSeconds} → </>}{form.firstExceptionSeconds || "?"} s · File {form.filingSeconds || "?"} s · Sign {form.signerSeconds || "?"} s</small>
      </summary>
      {(!upgrade || training) && role}
      {amount("firstExceptionSeconds", "plan-exception", "Review an exception", "Seconds per case")}
      {amount("filingSeconds", "plan-filing", "File a case", "Seconds per case")}
      {amount("signerSeconds", "plan-sign", "Sign a case", "Seconds per case")}
      {amount("signerRateCentsPerHour", "plan-rate", "Signer rate", "Cents per hour")}
      {base.secondOrder !== "observed" && <label className="plan-line">
        <span>Within each group</span>
        <select id="plan-order" value={form.secondOrder}
          onChange={e => patch({secondOrder: e.target.value as PlanForm["secondOrder"]})}>
          <option value="standard_first">File first</option>
          <option value="exception_first">Sign first</option>
        </select>
      </label>}
    </details>
    {upgrade && !training && <label className="plan-confirm">
      <input type="checkbox" id="plan-confirm" checked={confirmed} onChange={e => onConfirm(e.target.checked)} />
      <span>{base.secondOrder === "observed" ? "I checked these classifications against the original rows. Times and sign-off are modeled." : "I checked the pairing, order and times for this model."}</span>
    </label>}
  </fieldset>;
}
