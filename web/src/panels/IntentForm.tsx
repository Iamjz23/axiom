import { useState } from "react";
import {
  INTENT_LIMITS,
  START_MODE_CONSEQUENCE,
  START_MODE_LABEL,
  intentFieldsOf,
  parseEvidence,
  validateDraft,
  type IntentDraft,
  type IntentFields,
  type IntentSaveResult,
  type StartMode,
} from "../domain/intent";

const MODES: StartMode[] = ["sample", "private", "blank"];

export type IntentFormProps = {
  draft: IntentDraft;
  onChange: (draft: IntentDraft) => void;
  onSave: (fields: IntentFields) => IntentSaveResult | Promise<IntentSaveResult>;
  /**
   * Read the stored intent again after a 409. Only the intent panel passes one:
   * in the library there is no saved intent to reload.
   */
  onReload?: () => void | Promise<void>;
  saveLabel?: string;
};

/**
 * UX-01: the intent form. It asks for the decision, its owner, the evidence
 * already held and the artifact needed by the end of the day, then how the
 * board starts. The same component serves the library (where a complete form is
 * attached to the start) and the intent panel (where it is saved in place).
 *
 * Validation is local only so a typo does not need a round trip; the server
 * remains the authority and a 409 is shown, never overwritten.
 */
export function IntentForm({
  draft,
  onChange,
  onSave,
  onReload,
  saveLabel = "Save intent",
}: IntentFormProps) {
  const [saved, setSaved] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [conflict, setConflict] = useState(false);
  const [busy, setBusy] = useState(false);

  const edit = (patch: Partial<IntentDraft>) => {
    setSaved(null);
    setError(null);
    onChange({ ...draft, ...patch });
  };

  const submit = async () => {
    const check = validateDraft(draft);
    if (!check.ok) {
      setSaved(null);
      setConflict(false);
      setError(check.message);
      return;
    }
    setBusy(true);
    try {
      const result = await onSave(intentFieldsOf(draft));
      if (result.ok) {
        setError(null);
        setConflict(false);
        setSaved(result.message);
      } else {
        setSaved(null);
        setConflict(Boolean(result.conflict));
        setError(result.message);
      }
    } finally {
      setBusy(false);
    }
  };

  const evidence = parseEvidence(draft.evidenceText);

  return (
    <div className="intent-form" id="intent-form">
      <h3>What decision is this for?</h3>
      <p className="hint">
        State the promise before the work starts. The intent is stored with the case and
        survives a reload, a fork and a change of branch.
      </p>

      <label className="mini-field" htmlFor="intent-decision">
        <span>The decision</span>
        <input
          id="intent-decision"
          type="text"
          value={draft.decision}
          onChange={(event) => edit({ decision: event.target.value })}
        />
      </label>
      <p className="hint">
        One sentence with a verb: release or hold, fix or accept, bid or walk away. At most{" "}
        {INTENT_LIMITS.decision} characters.
      </p>

      <label className="mini-field" htmlFor="intent-owner">
        <span>Who owns the decision?</span>
        <input
          id="intent-owner"
          type="text"
          value={draft.decision_owner}
          onChange={(event) => edit({ decision_owner: event.target.value })}
        />
      </label>
      <p className="hint">
        A role or a name that can say yes or no. At most {INTENT_LIMITS.decision_owner}{" "}
        characters.
      </p>

      <label className="mini-field" htmlFor="intent-evidence">
        <span>Evidence you already hold</span>
        <textarea
          id="intent-evidence"
          rows={4}
          value={draft.evidenceText}
          onChange={(event) => edit({ evidenceText: event.target.value })}
        />
      </label>
      <p className="hint">
        One item per line, up to {INTENT_LIMITS.evidence} items of{" "}
        {INTENT_LIMITS.evidenceItem} characters.{" "}
        {evidence.length > 0
          ? `${evidence.length} item(s) read.`
          : "No evidence yet: the return screen will ask which record you check first."}
      </p>

      <label className="mini-field" htmlFor="intent-artifact">
        <span>Artifact needed by the end of the day</span>
        <input
          id="intent-artifact"
          type="text"
          value={draft.day_end_artifact}
          onChange={(event) => edit({ day_end_artifact: event.target.value })}
        />
      </label>
      <p className="hint">At most {INTENT_LIMITS.day_end_artifact} characters.</p>

      <fieldset className="intent-modes" id="intent-modes">
        <legend>How does the board start?</legend>
        {/* A sample and a private source sit side by side; the blank board is a
            third choice beside them. Each carries its own consequence. */}
        <div className="intent-modes__options">
          {MODES.map((mode) => (
            <label
              key={mode}
              className="intent-modes__option"
              htmlFor={`intent-mode-${mode}`}
              data-mode={mode}
            >
              <input
                id={`intent-mode-${mode}`}
                type="radio"
                name="intent-mode"
                value={mode}
                checked={draft.start_mode === mode}
                onChange={() => edit({ start_mode: mode })}
              />
              <span className="intent-modes__text">
                <strong>{START_MODE_LABEL[mode]}</strong>
                <span className="hint">{START_MODE_CONSEQUENCE[mode]}</span>
              </span>
            </label>
          ))}
        </div>
      </fieldset>

      <div className="intent-form__actions">
        <button
          id="intent-save"
          type="button"
          className="button"
          disabled={busy}
          onClick={() => void submit()}
        >
          {busy ? "Saving…" : saveLabel}
        </button>
        {conflict && onReload && (
          <button
            id="intent-reload"
            type="button"
            className="button button--quiet"
            onClick={() => {
              setConflict(false);
              setError(null);
              setSaved(null);
              void onReload();
            }}
          >
            Reload the saved intent
          </button>
        )}
      </div>
      <p id="intent-saved" role="status" className="small good-text">
        {saved ?? ""}
      </p>
      <p id="intent-error" role="alert" className="error-text">
        {error ?? ""}
      </p>
    </div>
  );
}
