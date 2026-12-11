import type { ReactNode } from "react";

/** Small labelled inputs shared by the field-record panels. Every control keeps a stable id. */
export function TextField(props: {
  id: string;
  label: string;
  value: string;
  onChange: (value: string) => void;
  type?: "text" | "date" | "number" | "time";
  placeholder?: string;
}) {
  return (
    <label className="mini-field" htmlFor={props.id}>
      <span>{props.label}</span>
      <input
        id={props.id}
        type={props.type ?? "text"}
        value={props.value}
        placeholder={props.placeholder}
        onChange={(event) => props.onChange(event.target.value)}
      />
    </label>
  );
}

export function AreaField(props: {
  id: string;
  label: string;
  value: string;
  onChange: (value: string) => void;
  rows?: number;
}) {
  return (
    <label className="mini-field" htmlFor={props.id}>
      <span>{props.label}</span>
      <textarea
        id={props.id}
        rows={props.rows ?? 2}
        value={props.value}
        onChange={(event) => props.onChange(event.target.value)}
      />
    </label>
  );
}

export function SelectField(props: {
  id: string;
  label: string;
  value: string;
  onChange: (value: string) => void;
  options: Array<{ value: string; label: string }>;
  placeholder?: string;
}) {
  return (
    <label className="mini-field" htmlFor={props.id}>
      <span>{props.label}</span>
      <select id={props.id} value={props.value} onChange={(event) => props.onChange(event.target.value)}>
        {props.placeholder !== undefined && <option value="">{props.placeholder}</option>}
        {props.options.map((option) => (
          <option key={option.value} value={option.value}>
            {option.label}
          </option>
        ))}
      </select>
    </label>
  );
}

export function CheckField(props: {
  id: string;
  label: string;
  checked: boolean;
  disabled?: boolean;
  onChange: (checked: boolean) => void;
}) {
  return (
    <label className="checkbox-row" htmlFor={props.id}>
      <input
        id={props.id}
        type="checkbox"
        checked={props.checked}
        disabled={props.disabled}
        onChange={(event) => props.onChange(event.target.checked)}
      />
      <span>{props.label}</span>
    </label>
  );
}

export function Fieldset(props: { id: string; legend: string; children: ReactNode }) {
  return (
    <fieldset id={props.id} className="field-record-set">
      <legend>{props.legend}</legend>
      {props.children}
    </fieldset>
  );
}

/**
 * A session's clock start and end (HH:MM). Optional as a pair: leave both blank to keep a
 * date-only record. A half-given or backwards pair is announced beside the fields and blocks the
 * button, the same refusal the server makes.
 */
export function ClockFields(props: {
  idPrefix: string;
  start: string;
  end: string;
  onStart: (value: string) => void;
  onEnd: (value: string) => void;
  problem: string | null;
}) {
  return (
    <>
      <div className="two-up">
        <TextField id={`${props.idPrefix}-clock-start`} label="Clock start (optional)" type="time" value={props.start} onChange={props.onStart} />
        <TextField id={`${props.idPrefix}-clock-end`} label="Clock end (optional)" type="time" value={props.end} onChange={props.onEnd} />
      </div>
      {props.problem && (
        <p id={`${props.idPrefix}-clock-problem`} role="status" className="small error-text">
          {props.problem}
        </p>
      )}
    </>
  );
}
