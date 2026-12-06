import { useState } from "react";
import { capacityInputs, makeItem, masteryOf, scoreItem, type DrillPhase } from "../domain/mastery";
import { useBlueprint } from "../state/blueprint";

/**
 * T09: a local, keyed practice item. The answer key never leaves the client,
 * mastery needs two distinct unaided 2/2 attempts across both phases, and a
 * changed capacity invalidates the old fingerprint.
 */
export function DrillPanel({ onClose }: { onClose: () => void }) {
  const nodes = useBlueprint((state) => state.nodes);
  const requestedUnits = useBlueprint((state) => state.requestedUnits);
  const drills = useBlueprint((state) => state.drills);
  const addDrill = useBlueprint((state) => state.addDrill);

  const [phase, setPhase] = useState<DrillPhase>("mechanism");
  const [units, setUnits] = useState("");
  const [resource, setResource] = useState("operator");
  const [hint, setHint] = useState(false);
  const [result, setResult] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const inputs = capacityInputs(nodes, requestedUnits);
  if (!inputs) {
    return (
      <div className="drawer" role="dialog" aria-modal="true" aria-label="Drill">
        <header className="drawer__head">
          <h2>Drill</h2>
          <button type="button" className="quiet small" onClick={onClose}>
            Close
          </button>
        </header>
        <section className="drawer__body">
          <p id="drill-unavailable">
            Add a process with a known active time and a capacity card before drilling.
          </p>
        </section>
      </div>
    );
  }

  const item = makeItem(inputs, phase);
  const mastery = masteryOf(drills, item.fingerprint);

  const submit = async () => {
    setError(null);
    const scored = scoreItem(item, units, resource);
    setBusy(true);
    try {
      await addDrill({
        node_id: item.nodeId,
        phase: item.phase,
        family: item.family,
        variant_id: item.variantId,
        input_fingerprint: item.fingerprint,
        answers: [Number(units) || 0, resource],
        score: scored.score,
        assisted: hint,
      });
      setResult(`${scored.score} / 2`);
    } catch (problem) {
      setError(problem instanceof Error ? problem.message : "Could not record the attempt.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="drawer" role="dialog" aria-modal="true" aria-label="Drill" id="drill-panel">
      <header className="drawer__head">
        <h2>Drill</h2>
        <button type="button" className="quiet small" onClick={onClose}>
          Close
        </button>
      </header>
      <section className="drawer__body">
        <div className="segmented" role="group" aria-label="Drill phase">
          <button
            id="drill-phase-mechanism"
            type="button"
            aria-pressed={phase === "mechanism"}
            onClick={() => {
              setPhase("mechanism");
              setResult(null);
              setHint(false);
            }}
          >
            Mechanism
          </button>
          <button
            id="drill-phase-transfer"
            type="button"
            aria-pressed={phase === "transfer"}
            onClick={() => {
              setPhase("transfer");
              setResult(null);
              setHint(false);
            }}
          >
            Transfer
          </button>
        </div>

        <p id="drill-question" className="drill-question">
          {item.question}
        </p>
        <p className="hint">{item.context}</p>

        <label className="mini-field" htmlFor="drill-units">
          <span>Whole orders</span>
          <input
            id="drill-units"
            type="number"
            min={0}
            step={1}
            value={units}
            onChange={(event) => setUnits(event.target.value)}
          />
        </label>
        <label className="mini-field" htmlFor="drill-resource">
          <span>Binding resource</span>
          <select id="drill-resource" value={resource} onChange={(event) => setResource(event.target.value)}>
            <option value="operator">operator time</option>
            <option value="machine">machine time</option>
            <option value="supplier">supplier follow-up</option>
          </select>
        </label>

        <div className="row">
          <button id="drill-submit" type="button" className="button" disabled={busy} onClick={() => void submit()}>
            Submit
          </button>
          <button
            id="drill-hint"
            type="button"
            className="button button--quiet"
            onClick={() => {
              setHint(true);
              setResult(null);
            }}
          >
            Hint
          </button>
        </div>
        {hint && (
          <p id="drill-hint-text" className="hint">
            Divide available minutes by minutes per order and round down: {item.expectedUnits}. The
            pool is {item.expectedResource}. A hinted attempt stays in practice.
          </p>
        )}
        {result && (
          <p id="drill-result" role="status" className="drill-result">
            {result}
          </p>
        )}
        {error && (
          <p role="alert" className="error-text">
            {error}
          </p>
        )}

        <div id="drill-mastery" className={`mastery${mastery.green ? " mastery--green" : ""}`}>
          <strong>{mastery.green ? "Mastered" : mastery.reason}</strong>
          <span className="small muted">
            {mastery.distinctVariants} distinct current variant{mastery.distinctVariants === 1 ? "" : "s"}
          </span>
        </div>

        <p className="hint">
          Mastery needs two distinct, current, unaided 2/2 attempts, one per phase. Changing the
          capacity, the active time or the requested volume starts a new fingerprint.
        </p>
      </section>
    </div>
  );
}
