import { useState } from "react";
import {
  INTENT_PATHS,
  INTENT_PATH_LABEL,
  intentDraftOf,
  type IntentDraft,
  type IntentFields,
  type IntentPath,
} from "../domain/intent";
import { useBlueprint } from "../state/blueprint";
import { IntentForm } from "./IntentForm";

/**
 * UX-01: the intent of an open board, edited in place.
 *
 * The same form as the library, plus the path (a board that began from one
 * route may be corrected later) and the revision the form read. A save sends
 * that revision as `base_rev`; a 409 shows the server's current revision and a
 * reload control, and never overwrites.
 */
export function IntentPanel({ onClose }: { onClose: () => void }) {
  const blueprintId = useBlueprint((state) => state.blueprintId);
  const intent = useBlueprint((state) => state.intent);
  const intentRev = useBlueprint((state) => state.intentRev);
  const saveIntent = useBlueprint((state) => state.saveIntent);
  const refreshIntent = useBlueprint((state) => state.refreshIntent);
  const [draft, setDraft] = useState<IntentDraft>(() => intentDraftOf(intent));

  const save = (fields: IntentFields) =>
    saveIntent(
      {
        ...fields,
        // A declaration edit does not re-guess the case it began from.
        pack_id: intent?.pack_id ?? null,
        source_id: intent?.source_id ?? null,
      },
      intentRev,
    );

  const reload = async () => {
    await refreshIntent();
    setDraft(intentDraftOf(useBlueprint.getState().intent));
  };

  return (
    <div
      className="drawer"
      role="dialog"
      aria-modal="true"
      aria-label="Investigation intent"
      id="intent-panel"
    >
      <header className="drawer__head">
        <h2>Intent</h2>
        <button type="button" className="quiet small" onClick={onClose}>
          Close
        </button>
      </header>
      <section className="drawer__body">
        {!blueprintId ? (
          <p id="intent-empty" className="hint">
            Open a case first; an intent belongs to a board.
          </p>
        ) : (
          <>
            <label className="mini-field" htmlFor="intent-path">
              <span>Path</span>
              <select
                id="intent-path"
                value={draft.path}
                onChange={(event) =>
                  setDraft({ ...draft, path: event.target.value as IntentPath })
                }
              >
                {INTENT_PATHS.map((path) => (
                  <option key={path} value={path}>
                    {INTENT_PATH_LABEL[path]}
                  </option>
                ))}
              </select>
            </label>
            <p id="intent-rev" className="small muted">
              {intentRev === null ? "No saved intent yet" : "Revision " + intentRev}
            </p>
            <IntentForm draft={draft} onChange={setDraft} onSave={save} onReload={reload} />
          </>
        )}
      </section>
    </div>
  );
}
