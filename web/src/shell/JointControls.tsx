import type { ReactNode } from "react";
import { editRetry, stageRetry, type JointForm, type SignedRow } from "./jointInputs";
import { integer } from "./planInputs";
import "../styles/joint.css";

type Props = {
  limits?: ReactNode;
  form: JointForm;
  choices: SignedRow[];
  role: string;
  disabled: boolean;
  onChange: (next: JointForm) => void;
  onInspect: (ordinal: number) => void;
};

const labels = {pass:"Passes", fail:"Fails again", unknown:"Unknown"};
const numeric = { type:"text", inputMode:"numeric", maxLength:14, autoComplete:"off" } as const;

export function JointControls({limits, form, choices, role, disabled, onChange, onInspect}: Props) {
  const patch = (next: Partial<JointForm>) => onChange({...form, ...next});
  const sign = integer(form.signerSeconds, 1);
  const translate = integer(form.translatorSeconds, 1);
  const budget = (key:"translatorRate"|"translatorCapacity"|"signerCapacity", id:string, label:string) =>
    <span className="joint-budget">
      <input id={id} aria-label={label} {...numeric} placeholder="Unknown" value={form[key] ?? ""}
        onChange={e => patch({[key]:e.target.value})} />
      {form[key] != null && <button type="button" title="Mark unknown" aria-label={"Mark " + label.toLowerCase() + " unknown"}
        onClick={() => { patch({[key]:null}); document.getElementById(id)?.focus(); }}>×</button>}
    </span>;
  const editing = form.events.some(event => event.ordinal === form.choice);
  const choose = (ordinal: number | null) => onChange(editRetry(form,ordinal));
  function add() {
    const staged = stageRetry(form, choices);
    if (staged && form.choice) {
      onChange(staged);
      onInspect(form.choice);
      requestAnimationFrame(() => document.getElementById("joint-retry-edit-" + form.choice)?.focus());
    }
  }
  return <fieldset disabled={disabled} className="plan-fields joint-fields">
    <legend>Sign-off team</legend>
    <label className="plan-line">
      <span>Sign-off<small>{role} · modeled</small></span>
      <select id="plan-gate-state" value={form.approval}
        onChange={e => patch({approval:e.target.value as JointForm["approval"]})}>
        <option value="unknown">Unknown</option><option value="pass">Assume pass</option>
        <option value="fail">Assume refusal</option>
      </select>
    </label>
    <div className="joint-pair">
      <table aria-label="Seconds per attempt and available each week">
        <thead><tr><th scope="col">Seconds</th><th scope="col">Per try</th><th scope="col">Per week</th></tr></thead>
        <tbody>
          <tr><th scope="row">Signer</th><td>
            <input {...numeric} id="joint-signer-seconds" aria-label="Signer seconds per attempt"
              value={form.signerSeconds} onChange={e => patch({signerSeconds:e.target.value})} />
          </td><td>{budget("signerCapacity","plan-capacity","Signer capacity in seconds")}</td></tr>
          <tr><th scope="row">Translator</th><td>
            <input {...numeric} id="joint-work-seconds" aria-label="Translator seconds per attempt"
              value={form.translatorSeconds} onChange={e => patch({translatorSeconds:e.target.value})} />
          </td><td>{budget("translatorCapacity","joint-capacity","Translator capacity in seconds")}</td></tr>
        </tbody>
      </table>
      <small>Both must fit. If either falls short, neither pool is charged for that attempt.</small>
      {sign && translate && sign <= 86400 && translate <= 86400 &&
        <button type="button" className="joint-example" id="joint-example" onClick={() =>
          patch({signerCapacity:String(sign*2),translatorCapacity:String(translate)})}>
          Try 2 signings, 1 translation
        </button>}
      <div className="plan-line"><label htmlFor="joint-rate">Translator rate<small>Cents per hour</small></label>
        {budget("translatorRate","joint-rate","Translator rate in cents per hour")}</div>
    </div>
    {limits}
    <section className="joint-retry">
      <h2>What if verification fails?</h2>
      <small>One more attempt on the same case. A second failure or unknown result holds it.</small>
      {choices.length ? <>
        <div className="joint-pickers">
          <label>Sign-off case
            <select id="joint-retry-case" value={form.choice ?? ""}
              onChange={e => choose(e.target.value ? Number(e.target.value) : null)}>
              <option value="">Choose…</option>
              {choices.map(row => <option key={row.ordinal} value={row.ordinal}>#{row.ordinal}</option>)}
            </select>
          </label>
          <label>Second attempt
            <select id="joint-retry-outcome" value={form.outcome} disabled={form.choice == null}
              onChange={e => patch({outcome:e.target.value as JointForm["outcome"]})}>
              <option value="">Choose…</option>
              <option value="pass">Passes</option><option value="fail">Fails again</option>
              <option value="unknown">Unknown</option>
            </select>
          </label>
        </div>
        <div className="joint-actions">
          <button type="button" id="joint-add-retry" onClick={add} disabled={!form.choice || !form.outcome}>
            {editing ? "Update retry" : "Add retry"}
          </button>
          {form.choice && <button type="button" id="joint-cancel-retry" onClick={() => {
            choose(null);
            document.getElementById("joint-retry-case")?.focus();
          }}>Cancel</button>}
        </div>
      </> : <p>No cases on the sign-off path.</p>}
      {!!form.events.length && <ul aria-label="Modeled verification failures">
        {form.events.map(event => <li key={event.ordinal}>
          <span>#{event.ordinal} · {labels[event.secondOutcome]}</span>
          <button type="button" id={"joint-retry-edit-"+event.ordinal} aria-label={"Edit retry for case "+event.ordinal}
            disabled={form.choice !== null}
            onClick={() => {
              choose(event.ordinal);
              requestAnimationFrame(() => document.getElementById("joint-retry-outcome")?.focus());
            }}>Edit</button>
          <button type="button" id={"joint-retry-remove-"+event.ordinal}
            disabled={form.choice !== null} aria-label={"Remove retry for case "+event.ordinal}
            onClick={() => {
              patch({events:form.events.filter(item => item.ordinal !== event.ordinal)});
              onInspect(event.ordinal);
              document.getElementById("joint-retry-case")?.focus();
            }}>Remove</button>
        </li>)}
      </ul>}
    </section>
  </fieldset>;
}
