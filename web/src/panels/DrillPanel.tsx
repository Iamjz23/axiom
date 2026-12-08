import { useState } from "react";
import { api } from "../api/client";
import {
  FAMILIES,
  capacityInputs,
  makeItem,
  masteryOf,
  scoreItem,
  type DrillFamily,
  type DrillPhase,
} from "../domain/mastery";
import { crossSectorItem } from "../domain/farTransfer";
import { buildPracticeCase, permittedFactsOf } from "../domain/practiceCase";
import { capacityKey, type Projection } from "../domain/project";
import { useBlueprint } from "../state/blueprint";

/**
 * T09/T16: local keyed practice across three decision families. The answer key
 * never leaves the client; mastery needs two distinct unaided 2/2 attempts
 * across both phases for the selected family, and a changed input invalidates
 * the old fingerprint. The capacity key is the engine's own answer, so the
 * practice item cannot disagree with the canvas about setup or batch cost.
 */
export function DrillPanel({
  onClose,
  projection,
}: {
  onClose: () => void;
  projection: Projection;
}) {
  const nodes = useBlueprint((state) => state.nodes);
  const requestedUnits = useBlueprint((state) => state.requestedUnits);
  const selectedId = useBlueprint((state) => state.selectedId);
  const branchId = useBlueprint((state) => state.branchId);
  const rev = useBlueprint((state) => state.rev);
  const drills = useBlueprint((state) => state.drills);
  const addDrill = useBlueprint((state) => state.addDrill);
  const refreshDrills = useBlueprint((state) => state.refreshDrills);

  const [family, setFamily] = useState<DrillFamily>("capacity_and_bottleneck");
  const [phase, setPhase] = useState<DrillPhase>("mechanism");
  const [answerA, setAnswerA] = useState("");
  // Handbook 8: "Save confidence and explanation before revealing feedback."
  const [confidence, setConfidence] = useState<"guess" | "unsure" | "fairly" | "certain">("unsure");
  const [explanation, setExplanation] = useState("");
  const [answerB, setAnswerB] = useState("");
  const [hint, setHint] = useState(false);
  const [hinted, setHinted] = useState<Set<string>>(() => {
    if (typeof localStorage === "undefined" || !branchId) return new Set();
    try {
      const raw = localStorage.getItem(`axiom:hints:${branchId}`);
      return new Set(raw ? (JSON.parse(raw) as string[]) : []);
    } catch {
      return new Set();
    }
  });
  const [result, setResult] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [leadIn, setLeadIn] = useState<string | null>(null);
  const [framingOrigin, setFramingOrigin] = useState<string | null>(null);

  const process =
    nodes.find(
      (node) =>
        node.data.family === "process" &&
        typeof node.data.activeSeconds === "number" &&
        node.data.activeSeconds > 0,
    ) ?? nodes.find((node) => node.data.family === "process");
  const inputs = capacityInputs(
    nodes,
    requestedUnits,
    capacityKey(projection.scenario, process?.data.resourceId ?? ""),
    selectedId,
  );
  /**
   * Handbook 8, near transfer: "Keep the sector and change one decision-relevant
   * fact." The fact is read from this branch's own pool, so the item is about
   * this case rather than a canned example, and the answer is recomputed.
   */
  const nearTransfer = (() => {
    if (family !== "near_transfer" || !inputs) return null;
    // The changed fact must be the pool the reason is keyed to. Taking the first
    // constraint card asked about one pool and keyed the answer to another, so a
    // correct reason scored zero and copying the prompt scored one.
    const pool =
      nodes.find(
        (node) =>
          node.data.family === "constraint" &&
          node.data.resourceId === inputs.bindingResource,
      ) ??
      nodes.find(
        (node) =>
          node.data.family === "constraint" &&
          typeof node.data.availableSeconds === "number",
      );
    const available =
      typeof pool?.data.availableSeconds === "number"
        ? Math.round(pool.data.availableSeconds / 60)
        : inputs.availableMinutes;
    if (!pool || available === null || available === undefined) return null;
    const changedTo = available + 6;
    const poolLabel = pool.data.resourceLabel ?? `${inputs.resourceId} minutes`;
    return {
      ...inputs,
      changedFact: {
        label: poolLabel,
        from: `${available} minutes`,
        to: `${changedTo} minutes`,
      },
      nearTransferDecision: `the available capacity rises to ${changedTo} minutes`,
      // The engine names the binding pool; the learner must give the same reason.
      bindingAfterChange: inputs.bindingResource ?? poolLabel,
    };
  })();
  // A cross-sector item is built from the catalogue, so it does not need this
  // graph to have complete capacity inputs.
  const item =
    family === "cross_sector"
      ? crossSectorItem(nodes, phase)
      : nearTransfer
        ? makeItem(nearTransfer, phase, family)
        : inputs
          ? makeItem(inputs, phase, family)
          : null;

  if (!inputs || !item) {
    const processes = nodes.filter((node) => node.data.family === "process");
    const timed = processes.filter(
      (node) =>
        typeof node.data.activeSeconds === "number" && node.data.activeSeconds > 0,
    ).length;
    const reason =
      processes.length === 0
        ? "Add a process card before drilling. The handoff and missing-input families need a step with an owner and an output."
        : timed === 0
          ? "Every process on this route has an unknown active time. Enter the time on any step, then the capacity item can ask a keyed question; the handoff and missing-input items already work."
          : "The capacity item needs a computable route. Fix the connection warning on the canvas (a pool, a batch size or a time is missing), or switch to handoff / missing input.";
    return (
      <div className="drawer" role="dialog" aria-modal="true" aria-label="Drill" id="drill-panel">
        <header className="drawer__head">
          <h2>Drill</h2>
          <button type="button" className="quiet small" onClick={onClose}>
            Close
          </button>
        </header>
        <section className="drawer__body">
          <p id="drill-unavailable">{reason}</p>
          {processes.length > 0 && (
            <div className="segmented" role="group" aria-label="Practice family">
              {FAMILIES.map((entry) => (
                <button
                  key={entry.id}
                  id={`drill-fallback-${entry.id}`}
                  type="button"
                  aria-pressed={family === entry.id}
                  onClick={() => {
                    setFamily(entry.id);
                    setPhase("mechanism");
                    setResult(null);
                  }}
                >
                  {entry.label}
                </button>
              ))}
            </div>
          )}
          <p id="drill-family-note" className="hint">
            The handoff and missing-input practice read the selected card's owner and the first
            absent field, so they work even while a capacity number is unknown.
          </p>
        </section>
      </div>
    );
  }

  const mastery = masteryOf(drills, item.fingerprint);
  // What this case showed, so the record can say which facts were visible.
  const permitted = permittedFactsOf(nodes);

  const resetAnswer = () => {
    setAnswerA("");
    setAnswerB("");
    setResult(null);
    setHint(false);
  };

  const suggest = async () => {
    setError(null);
    try {
      await useBlueprint.getState().flushSave();
      const state = useBlueprint.getState();
      if (!state.blueprintId || !state.branchId) return;
      const response = await api.runAction("drill", {
        request_id: crypto.randomUUID(),
        blueprint_id: state.blueprintId,
        branch_id: state.branchId,
        base_rev: state.rev,
        target_id: item.nodeId,
        source_spans: [],
        // Offer the family the learner is practising; the server rejects any
        // other family, so generated framing cannot silently switch the item.
        args: { phase: item.phase, families: [family] },
      });
      setFramingOrigin(response.origin);
      const lead = response.payload.lead_in;
      // A generated lead-in with a number is a leaked answer; use the local one.
      setLeadIn(typeof lead === "string" && !/\d/.test(lead) ? lead : null);
    } catch (problem) {
      setError(problem instanceof Error ? problem.message : "Could not suggest a framing.");
      setLeadIn(null);
      setFramingOrigin("template");
    }
  };

  const rememberHint = (fingerprint: string) => {
    setHinted((current) => {
      const next = new Set(current).add(fingerprint);
      try {
        if (typeof localStorage !== "undefined" && branchId) {
          localStorage.setItem(`axiom:hints:${branchId}`, JSON.stringify([...next]));
        }
      } catch {
        // Local storage is optional; the in-memory set still protects this mount.
      }
      return next;
    });
  };

  const submit = async () => {
    setError(null);
    const scored = scoreItem(item, answerA, answerB);
    /**
     * Handbook 8: "Build a PracticeCase from a frozen branch, concept, seed and
     * one changed constraint. Capture what facts the learner was allowed to see."
     * The case is built here, at the moment of answering, from the branch this
     * attempt belongs to; its id is what the attempt stores.
     */
    const practiceCase = buildPracticeCase({
      family: item.family,
      branchId: branchId ?? null,
      rev: rev ?? null,
      fingerprint: item.fingerprint,
      expectedA: item.expectedA,
      expectedB: item.expectedB,
      nodes,
    });
    setBusy(true);
    try {
      await addDrill({
        node_id: item.nodeId,
        phase: item.phase,
        family: item.family,
        variant_id: item.variantId,
        input_fingerprint: item.fingerprint,
        answers: [answerA, answerB],
        score: scored.score,
        assisted: hint || hinted.has(item.fingerprint),
        confidence,
        explanation: explanation.trim() || null,
        // The frozen case, with its one changed constraint and the facts it
        // showed. Kept under the column's 200-character limit.
        practice_case_id: practiceCase.id.slice(0, 200),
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
        <label className="mini-field" htmlFor="drill-family">
          <span>Decision family</span>
          <select
            id="drill-family"
            value={family}
            onChange={(event) => {
              setFamily(event.target.value as DrillFamily);
              setPhase("mechanism");
              resetAnswer();
            }}
          >
            {FAMILIES.map((entry) => (
              <option key={entry.id} value={entry.id}>
                {entry.label}
              </option>
            ))}
          </select>
        </label>

        <div className="segmented" role="group" aria-label="Drill phase">
          <button
            id="drill-phase-mechanism"
            type="button"
            aria-pressed={phase === "mechanism"}
            onClick={() => {
              setPhase("mechanism");
              resetAnswer();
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
              resetAnswer();
            }}
          >
            Transfer
          </button>
        </div>

        <p id="drill-question" className="drill-question">
          {item.question}
        </p>
        <p id="drill-context" className="hint">
          {item.context}
        </p>
        <div className="row">
          <button id="drill-suggest" type="button" className="button button--quiet" onClick={() => void suggest()}>
            Suggest framing
          </button>
          {framingOrigin && <span className="chip chip--fixture">{framingOrigin}</span>}
        </div>
        {leadIn && (
          <p id="drill-lead-in" className="hint">
            {leadIn}
          </p>
        )}

        <label className="mini-field" htmlFor="drill-confidence">
          <span>How sure are you, before you see the answer?</span>
          <select
            id="drill-confidence"
            value={confidence}
            onChange={(event) => setConfidence(event.target.value as typeof confidence)}
          >
            <option value="guess">A guess</option>
            <option value="unsure">Unsure</option>
            <option value="fairly">Fairly sure</option>
            <option value="certain">Certain</option>
          </select>
        </label>
        <label className="mini-field" htmlFor="drill-explanation">
          <span>Your reason (saved with the attempt)</span>
          <input
            id="drill-explanation"
            type="text"
            value={explanation}
            onChange={(event) => setExplanation(event.target.value)}
          />
        </label>
        <label className="mini-field" htmlFor="drill-answer-a">
          <span>{item.labelA}</span>
          <input id="drill-answer-a" type="text" value={answerA} onChange={(event) => setAnswerA(event.target.value)} />
        </label>
        <label className="mini-field" htmlFor="drill-answer-b">
          <span>{item.labelB}</span>
          <input id="drill-answer-b" type="text" value={answerB} onChange={(event) => setAnswerB(event.target.value)} />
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
              rememberHint(item.fingerprint);
              setResult(null);
            }}
          >
            Hint
          </button>
        </div>
        {hint && (
          <p id="drill-hint-text" className="hint">
            The expected answers are “{item.expectedA}” and “{item.expectedB}”. A hinted attempt
            stays in practice.
          </p>
        )}
        {result && (
          <>
            <p className="small muted" id="drill-permitted">
              Facts this case showed: {permitted.visible.join(", ") || "none"}.
              {permitted.withheld.length > 0
                ? ` Withheld: ${permitted.withheld
                    .map((entry) => `${entry.fact} (${entry.reason})`)
                    .join("; ")}.`
                : ""}
            </p>
            <p id="drill-result" role="status" className="drill-result">
              {result}
            </p>
          </>
        )}
        {result && (
          <p id="drill-rubric" className="hint">
            {result.startsWith("2")
              ? "Rubric: you named both keyed checks in the current case. Unexplained and unaided, this attempt counts toward mastery."
              : item.family === "accountable_handoff"
                ? "Rubric: name the accountable role and the exact artifact they receive. A hinted or explained attempt stays in practice."
                : item.family === "missing_input"
                  ? "Rubric: name the missing field and say whether the work is held or released. A hinted attempt stays in practice."
                  : "Rubric: name the quantity in the declared unit and the pool that binds. A hinted attempt stays in practice."}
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
            {mastery.distinctVariants} distinct current variant{mastery.distinctVariants === 1 ? "" : "s"} in
            this family
          </span>
        </div>

        {drills.length > 0 && (
          <div id="drill-attempts">
            <p className="hint">Recent attempts. Deleting one removes the personal record, not the graph.</p>
            <ul>
              {drills.map((attempt) => (
                <li key={attempt.id}>
                  <span className="small">
                    {attempt.phase} · {attempt.family} · {attempt.score}/2 ·{" "}
                    {attempt.assisted ? "assisted" : "unaided"}
                  </span>{" "}
                  <button
                    id={`delete-drill-${attempt.id}`}
                    type="button"
                    className="quiet small"
                    onClick={async () => {
                      const state = useBlueprint.getState();
                      if (!state.branchId) return;
                      try {
                        await api.deleteDrill(state.branchId, attempt.id);
                        await refreshDrills();
                      } catch (problem) {
                        setError(
                          problem instanceof Error ? problem.message : "Could not delete the attempt.",
                        );
                      }
                    }}
                  >
                    Delete
                  </button>
                </li>
              ))}
            </ul>
          </div>
        )}

        <p className="hint">
          Mastery needs two distinct, current, unaided 2/2 attempts, one per phase, for the selected
          family. Changing the capacity, the active time or the requested volume starts a new
          fingerprint.
        </p>
      </section>
    </div>
  );
}
