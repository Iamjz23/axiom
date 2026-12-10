import { useEffect, useState } from "react";
import { gateSourceId, legacySourceId } from "../domain/gateSource";
import { BUYER_FEE_GATE, SWITCHING_COST_GATE } from "../domain/stress";
import type { BoardNode, Gate, GateState } from "../domain/types";
import { useBlueprint } from "../state/blueprint";
import "../styles/gates.css";

/**
 * The gates on one card: every gate, not only the first.
 *
 * A gate is an id, a state (pass / fail / unknown), what it protects (`condition`)
 * and, when there is one, the source it rests on: the structured `sourceId`, which the
 * server checks belongs to this notebook when the board is saved. Boards written before
 * that field carried the link as `source <id> · <title>` text in `measured`; that text is
 * still read (see `domain/gateSource.ts`), and the first edit of such a gate's source
 * replaces it with `sourceId`.
 *
 * Two buyer gates are named here because the stress library reads them
 * (`stress.ts`): `buyer_accepts_fee` (the buyer agreed to the fee) and
 * `switching_cost_evidenced` (the buyer stays at this price against a rival). A
 * PASS on either needs a source: an unsourced pass is an assumption, and recording
 * it would turn a demand question into a false answer.
 *
 * Every add, remove and state change is one undo step; typing in the "what it
 * protects" box coalesces like any other text field.
 */
export const BUYER_GATES: ReadonlyArray<{ id: string; label: string; condition: string }> = [
  {
    id: BUYER_FEE_GATE,
    label: "The buyer accepts the fee",
    condition: "The buyer has agreed to pay the stated fee for this unit.",
  },
  {
    id: SWITCHING_COST_GATE,
    label: "A switching cost keeps the buyer",
    condition: "The buyer stays at this price when a rival offers less; the switching cost is on record.",
  },
];

const MAX_GATES = 20;
const ID_PATTERN = /^[a-z][a-z0-9_]{0,63}$/;

/** The legacy `measured` text for a source; kept for tests and for readers of old boards. */
export function sourceReference(source: { id: string; title: string }): string {
  return ("source " + source.id + " · " + source.title).slice(0, 300);
}

export function sourceIdOf(measured: string | undefined | null): string {
  return legacySourceId(measured);
}

function needsSource(gateId: string): boolean {
  return BUYER_GATES.some((entry) => entry.id === gateId);
}

/** One undo step for a discrete gate edit; the card's other fields are untouched. */
function commit(nodeId: string, gates: Gate[]) {
  const store = useBlueprint.getState();
  store.record();
  useBlueprint.setState((state) => ({
    nodes: state.nodes.map((node) =>
      node.id === nodeId ? { ...node, data: { ...node.data, gates } } : node,
    ),
  }));
  useBlueprint.getState().touch();
}

export function GateEditor({ node }: { node: BoardNode }) {
  const gates = node.data.gates ?? [];
  const sources = useBlueprint((state) => state.sources);
  const blueprintId = useBlueprint((state) => state.blueprintId);
  const refreshSources = useBlueprint((state) => state.refreshSources);
  const update = useBlueprint((state) => state.updateNodeData);
  const [draft, setDraft] = useState<{ id: string; condition: string; state: GateState; sourceId: string }>({
    id: "",
    condition: "",
    state: "unknown",
    sourceId: "",
  });
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [status, setStatus] = useState("");
  const isDemand = node.data.family === "demand";

  useEffect(() => {
    if (blueprintId && sources.length === 0) {
      void refreshSources().catch(() => {
        // Sources are optional context here; the editor works without them.
      });
    }
    // Load once per blueprint: the list itself is owned by the store.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [blueprintId]);

  const sourceFor = (id: string) => sources.find((source) => source.id === id) ?? null;
  const setError = (key: string, message: string | null) =>
    setErrors((current) => {
      const next = { ...current };
      if (message) next[key] = message;
      else delete next[key];
      return next;
    });

  const patchGate = (gateId: string, patch: Partial<Gate>) =>
    gates.map((gate) => (gate.id === gateId ? { ...gate, ...patch } : gate));

  const changeState = (gate: Gate, state: GateState) => {
    if (state === "pass" && needsSource(gate.id) && !gateSourceId(gate)) {
      setError(gate.id, "A pass on " + gate.id + " needs a source. Choose one first.");
      return;
    }
    setError(gate.id, null);
    commit(node.id, patchGate(gate.id, { state }));
    setStatus("Gate " + gate.id + " is now " + state + ".");
  };

  const changeSource = (gate: Gate, sourceId: string) => {
    const source = sourceFor(sourceId);
    // Removing the source of a buyer pass takes the pass back to unknown.
    if (!source && gate.state === "pass" && needsSource(gate.id)) {
      commit(node.id, patchGate(gate.id, { sourceId: undefined, measured: undefined, state: "unknown" }));
      setStatus("Gate " + gate.id + " lost its source and is unknown again.");
      return;
    }
    // The structured link replaces any legacy `source <id> · <title>` text in `measured`.
    commit(
      node.id,
      patchGate(gate.id, {
        sourceId: source ? source.id : undefined,
        measured: gate.measured && !legacySourceId(gate.measured) ? gate.measured : undefined,
      }),
    );
    setStatus(source ? "Gate " + gate.id + " rests on " + source.title + "." : "Gate " + gate.id + " has no source.");
  };

  const remove = (gate: Gate) => {
    commit(
      node.id,
      gates.filter((entry) => entry.id !== gate.id),
    );
    setError(gate.id, null);
    setStatus("Removed gate " + gate.id + ".");
  };

  const add = () => {
    const id = draft.id.trim();
    if (!ID_PATTERN.test(id)) {
      setError("new", "Use a lowercase id of letters, digits and underscores, starting with a letter.");
      return;
    }
    if (gates.some((gate) => gate.id === id)) {
      setError("new", "This card already has a gate named " + id + ".");
      return;
    }
    if (gates.length >= MAX_GATES) {
      setError("new", "A card holds at most " + MAX_GATES + " gates.");
      return;
    }
    if (draft.state === "pass" && needsSource(id) && !sourceFor(draft.sourceId)) {
      setError("new", "A pass on " + id + " needs a source. Choose one, or leave the gate unknown.");
      return;
    }
    const source = sourceFor(draft.sourceId);
    const gate: Gate = {
      id,
      state: draft.state,
      ...(draft.condition.trim() ? { condition: draft.condition.trim().slice(0, 300) } : {}),
      ...(source ? { sourceId: source.id } : {}),
    };
    commit(node.id, [...gates, gate]);
    setDraft({ id: "", condition: "", state: "unknown", sourceId: "" });
    setError("new", null);
    setStatus("Added gate " + id + " as " + gate.state + ".");
  };

  return (
    <fieldset className="gates-editor" id="gates-editor">
      <legend>Gates on this card</legend>
      <p className="hint">
        A gate is a condition with a state: pass, fail or unknown. Unknown is never read as a pass.
      </p>
      {gates.length === 0 ? (
        <p className="inspector__detail" id="gates-empty">
          No gates recorded on this card.
        </p>
      ) : (
        <ul className="gates-editor__list" aria-label="Recorded gates">
          {gates.map((gate) => {
            const sourceId = gateSourceId(gate);
            const recordedText = gate.measured && !legacySourceId(gate.measured) ? gate.measured : null;
            const error = errors[gate.id];
            return (
              <li key={gate.id} data-gate={gate.id} data-state={gate.state}>
                <p className="gates-editor__head">
                  <strong>{gate.id}</strong>
                  <span className="badge">{gate.state}</span>
                </p>
                <label className="mini-field" htmlFor={"gate-state-" + gate.id}>
                  <span>State of {gate.id}</span>
                  <select
                    id={"gate-state-" + gate.id}
                    value={gate.state}
                    aria-describedby={error ? "gate-error-" + gate.id : undefined}
                    aria-invalid={Boolean(error)}
                    onChange={(event) => changeState(gate, event.target.value as GateState)}
                  >
                    <option value="pass">pass</option>
                    <option value="fail">fail</option>
                    <option value="unknown">unknown</option>
                  </select>
                </label>
                <label className="mini-field" htmlFor={"gate-condition-" + gate.id}>
                  <span>What {gate.id} protects</span>
                  <input
                    id={"gate-condition-" + gate.id}
                    type="text"
                    maxLength={300}
                    value={gate.condition ?? ""}
                    onChange={(event) =>
                      update(node.id, { gates: patchGate(gate.id, { condition: event.target.value }) })
                    }
                  />
                </label>
                <label className="mini-field" htmlFor={"gate-source-" + gate.id}>
                  <span>Source for {gate.id}</span>
                  <select
                    id={"gate-source-" + gate.id}
                    value={sourceId}
                    onChange={(event) => changeSource(gate, event.target.value)}
                  >
                    <option value="">no source recorded</option>
                    {sourceId && !sourceFor(sourceId) && <option value={sourceId}>{sourceId} (not in this list)</option>}
                    {sources.map((source) => (
                      <option key={source.id} value={source.id}>
                        {source.title}
                      </option>
                    ))}
                  </select>
                </label>
                {recordedText && <p className="small muted">Recorded measure: {recordedText}</p>}
                {error && (
                  <p id={"gate-error-" + gate.id} role="alert" className="error-text">
                    {error}
                  </p>
                )}
                <button
                  type="button"
                  id={"gate-remove-" + gate.id}
                  className="button button--quiet"
                  onClick={() => remove(gate)}
                >
                  Remove gate {gate.id}
                </button>
              </li>
            );
          })}
        </ul>
      )}

      <div className="gates-editor__add" role="group" aria-label="Add a gate">
        {isDemand && (
          <div className="gates-editor__quick">
            <p className="small muted">Buyer conditions the stress suite reads:</p>
            {BUYER_GATES.filter((entry) => !gates.some((gate) => gate.id === entry.id)).map((entry) => (
              <button
                key={entry.id}
                type="button"
                id={"gate-use-" + entry.id}
                className="button button--quiet"
                onClick={() => {
                  setDraft({ ...draft, id: entry.id, condition: entry.condition });
                  setError("new", null);
                }}
              >
                Use {entry.id}
              </button>
            ))}
          </div>
        )}
        <label className="mini-field" htmlFor="gate-new-id">
          <span>Gate id</span>
          <input
            id="gate-new-id"
            type="text"
            maxLength={64}
            value={draft.id}
            aria-describedby={errors.new ? "gate-error-new" : undefined}
            aria-invalid={Boolean(errors.new)}
            onChange={(event) => setDraft({ ...draft, id: event.target.value })}
          />
        </label>
        <label className="mini-field" htmlFor="gate-new-condition">
          <span>What the gate protects</span>
          <input
            id="gate-new-condition"
            type="text"
            maxLength={300}
            value={draft.condition}
            onChange={(event) => setDraft({ ...draft, condition: event.target.value })}
          />
        </label>
        <div className="two-up">
          <label className="mini-field" htmlFor="gate-new-state">
            <span>Gate state</span>
            <select
              id="gate-new-state"
              value={draft.state}
              onChange={(event) => setDraft({ ...draft, state: event.target.value as GateState })}
            >
              <option value="unknown">unknown</option>
              <option value="pass">pass</option>
              <option value="fail">fail</option>
            </select>
          </label>
          <label className="mini-field" htmlFor="gate-new-source">
            <span>Source for the new gate</span>
            <select
              id="gate-new-source"
              value={draft.sourceId}
              onChange={(event) => setDraft({ ...draft, sourceId: event.target.value })}
            >
              <option value="">no source recorded</option>
              {sources.map((source) => (
                <option key={source.id} value={source.id}>
                  {source.title}
                </option>
              ))}
            </select>
          </label>
        </div>
        {errors.new && (
          <p id="gate-error-new" role="alert" className="error-text">
            {errors.new}
          </p>
        )}
        <button type="button" id="gate-add" className="button" onClick={add}>
          Add gate
        </button>
      </div>
      <p id="gates-status" role="status" className="small muted">
        {status}
      </p>
    </fieldset>
  );
}
