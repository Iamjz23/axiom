import { useEffect, useState, type ChangeEvent } from "react";
import {
  api,
  type FrictionCandidateOutcome,
  type FrictionPacket,
  type FrictionRecordInput,
} from "../api/client";
import { useBlueprint } from "../state/blueprint";

type FormState = {
  actor: string;
  caseRef: string;
  task: string;
  consequence: string;
  paidBy: string;
  sourceVersion: string;
  observedOn: string;
  observationType: "observed" | "reported" | "assumed" | "measured";
  rival: string;
  permittedBy: string;
  question: string;
  answerer: string;
  cost: string;
  rate: string;
  outcomes: string;
  nextAction: string;
};

const DEFAULT_OUTCOMES =
  "documented answer | 6000 | 1400\nnot documented | 4000 | 0";
const DEFAULT_RATE = "6000";

function today(): string {
  return new Date().toISOString().slice(0, 10);
}

function initialForm(): FormState {
  return {
    actor: "",
    caseRef: "",
    task: "",
    consequence: "",
    paidBy: "",
    sourceVersion: "",
    observedOn: today(),
    observationType: "observed",
    rival: "",
    permittedBy: "",
    question: "",
    answerer: "",
    cost: "20",
    rate: DEFAULT_RATE,
    outcomes: DEFAULT_OUTCOMES,
    nextAction: "",
  };
}

/**
 * Parse the one purchase's candidate answers. Each line is
 * `outcome | probability_bps | decision_swing_cents`; the priors must sum to
 * 10000 bps because they are the operator's stated distribution, not a wish.
 */
function parseOutcomes(text: string): [FrictionCandidateOutcome[] | null, string | null] {
  const outcomes: FrictionCandidateOutcome[] = [];
  for (const line of text.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    const parts = (trimmed.includes("|") ? trimmed.split("|") : trimmed.split(/\t|,/)).map(
      (part) => part.trim(),
    );
    if (parts.length !== 3) {
      return [
        null,
        `Line "${trimmed}" needs an outcome, a probability in bps and a swing in cents, separated by |.`,
      ];
    }
    const [outcome, probabilityText, swingText] = parts;
    const probability = Number(probabilityText);
    const swing = Number(swingText);
    if (!outcome) return [null, `Line "${trimmed}" has no outcome name.`];
    if (!Number.isInteger(probability) || probability < 0 || probability > 10_000) {
      return [null, `"${probabilityText}" is not a probability in bps (0..10000).`];
    }
    if (!Number.isInteger(swing)) {
      return [null, `"${swingText}" is not a whole number of cents.`];
    }
    outcomes.push({
      outcome,
      probability_bps: probability,
      decision_swing_cents: swing,
    });
  }
  if (outcomes.length === 0) return [null, "Add at least one candidate outcome."];
  const total = outcomes.reduce((sum, outcome) => sum + outcome.probability_bps, 0);
  if (total !== 10_000) {
    return [null, `Candidate probabilities sum to ${total} bps; they must sum to 10000.`];
  }
  return [outcomes, null];
}

/**
 * D-72: friction is a record, not a complaint.
 *
 * The operator writes who was hit, on which case, doing what, with what
 * consequence, who paid, against which source, when, how it was observed and
 * which rival still stands. Permission is required before anything is written.
 * From the record the panel buys one piece of information: who can answer, what
 * the evidence costs, which answers are possible and what each would swing, and
 * the next action. The server ranks the purchase by expected value and writes
 * the three alternatives; the panel renders those, never a locally invented
 * copy.
 */
export function FrictionPanel({ onClose }: { onClose: () => void }) {
  const blueprintId = useBlueprint((state) => state.blueprintId);
  const [form, setForm] = useState<FormState>(initialForm);
  const [packet, setPacket] = useState<FrictionPacket | null>(null);
  const [history, setHistory] = useState<FrictionPacket[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!blueprintId) return undefined;
    let cancelled = false;
    api
      .listFrictionRecords(blueprintId)
      .then((answer) => {
        if (cancelled) return;
        setHistory(answer.items);
        if (answer.items[0]) setPacket(answer.items[0]);
      })
      .catch((problem: unknown) => {
        if (!cancelled) {
          setError(
            problem instanceof Error ? problem.message : "The friction records could not be read.",
          );
        }
      });
    return () => {
      cancelled = true;
    };
  }, [blueprintId]);

  const setField = (key: keyof FormState, value: string) =>
    setForm((current) => ({ ...current, [key]: value }));

  const bind = (key: keyof FormState) => ({
    value: form[key],
    onChange: (
      event: ChangeEvent<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>,
    ) => setField(key, event.target.value),
  });

  const save = async () => {
    setError(null);
    if (!blueprintId) {
      setError("Save a case before recording friction; a record belongs to one notebook.");
      return;
    }
    // D-72: no invented friction. The permission gate is checked before any
    // other missing field so the message names the actual refusal.
    if (!form.permittedBy.trim()) {
      setError(
        "Permission is required: name who permitted recording this friction. No record was saved.",
      );
      return;
    }
    const required: Array<[keyof FormState, string]> = [
      ["actor", "the actor"],
      ["caseRef", "the case"],
      ["task", "the task"],
      ["consequence", "the consequence"],
      ["paidBy", "who paid"],
      ["sourceVersion", "the source version"],
      ["observedOn", "the observed date"],
      ["rival", "the rival explanation"],
      ["answerer", "who can answer"],
      ["cost", "the evidence cost"],
      ["outcomes", "the candidate outcomes"],
      ["nextAction", "the next action"],
    ];
    const missing = required.filter(([key]) => !form[key].trim());
    if (missing.length > 0) {
      setError(`Fill in ${missing.map(([, label]) => label).join(", ")}. No record was saved.`);
      return;
    }
    const [outcomes, outcomeError] = parseOutcomes(form.outcomes);
    if (!outcomes) {
      setError(outcomeError ?? "The candidate outcomes are not readable.");
      return;
    }
    const minutes = Number(form.cost);
    if (!Number.isInteger(minutes) || minutes <= 0) {
      setError("The evidence cost is a positive whole number of minutes.");
      return;
    }
    const rate = Number(form.rate);
    if (!Number.isInteger(rate) || rate < 0) {
      setError("The loaded rate is a non-negative whole number of cents per hour.");
      return;
    }
    const input: FrictionRecordInput = {
      actor: form.actor.trim(),
      case_ref: form.caseRef.trim(),
      task: form.task.trim(),
      consequence: form.consequence.trim(),
      paid_by: form.paidBy.trim(),
      source_version: form.sourceVersion.trim(),
      observed_on: form.observedOn.trim(),
      observation_type: form.observationType,
      rival: form.rival.trim(),
      permitted_by: form.permittedBy.trim(),
      purchases: [
        {
          ...(form.question.trim() ? { question: form.question.trim() } : {}),
          answerer: form.answerer.trim(),
          evidence_cost_minutes: minutes,
          loaded_rate_cents_per_hour: rate,
          candidate_outcomes: outcomes,
          next_action: form.nextAction.trim(),
        },
      ],
    };
    setBusy(true);
    try {
      const saved = await api.createFrictionRecord(blueprintId, input);
      setPacket(saved);
      setHistory((current) => [saved, ...current.filter((item) => item.id !== saved.id)]);
    } catch (problem) {
      setError(problem instanceof Error ? problem.message : "The friction record was not saved.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <div
      className="drawer"
      role="dialog"
      aria-modal="true"
      aria-label="Friction record"
      id="friction-panel"
    >
      <header className="drawer__head">
        <h2>Friction</h2>
        <span className="chip chip--fixture">D-72</span>
        <button type="button" className="quiet small" onClick={onClose}>
          Close
        </button>
      </header>
      <section className="drawer__body">
        <p className="hint">
          Record friction as an observation: who was hit, on which case, doing what, with what
          consequence, who paid, against which source version, when, how it was observed and
          which rival still stands. Then buy one piece of information — who can answer, what
          the evidence costs, which answers are possible and what each would swing — and let
          the server rank it and write the three alternatives.
        </p>
        {!blueprintId && (
          <p id="friction-no-blueprint" className="hint">
            Start or open a case first. A friction record belongs to one notebook.
          </p>
        )}
        {error && (
          <p id="friction-error" role="alert" className="error-text">
            {error}
          </p>
        )}

        <form
          className="friction-form"
          onSubmit={(event) => {
            event.preventDefault();
            void save();
          }}
        >
          <h3>The record</h3>
          <div className="friction-grid">
            <label className="mini-field" htmlFor="friction-actor">
              <span>Actor (who was hit)</span>
              <input id="friction-actor" type="text" {...bind("actor")} />
            </label>
            <label className="mini-field" htmlFor="friction-case">
              <span>Case</span>
              <input id="friction-case" type="text" {...bind("caseRef")} />
            </label>
            <label className="mini-field" htmlFor="friction-task">
              <span>Task</span>
              <input id="friction-task" type="text" {...bind("task")} />
            </label>
            <label className="mini-field" htmlFor="friction-paid-by">
              <span>Paid by</span>
              <input id="friction-paid-by" type="text" {...bind("paidBy")} />
            </label>
            <label className="mini-field" htmlFor="friction-source">
              <span>Source version</span>
              <input id="friction-source" type="text" {...bind("sourceVersion")} />
            </label>
            <label className="mini-field" htmlFor="friction-observed">
              <span>Observed on</span>
              <input id="friction-observed" type="date" {...bind("observedOn")} />
            </label>
            <label className="mini-field" htmlFor="friction-type">
              <span>Observation type</span>
              <select id="friction-type" {...bind("observationType")}>
                <option value="observed">observed</option>
                <option value="reported">reported</option>
                <option value="assumed">assumed</option>
                <option value="measured">measured</option>
              </select>
            </label>
            <label className="mini-field" htmlFor="friction-permitted">
              <span>Permitted by (required)</span>
              <input id="friction-permitted" type="text" {...bind("permittedBy")} />
            </label>
          </div>
          <label className="mini-field" htmlFor="friction-consequence">
            <span>Consequence</span>
            <textarea id="friction-consequence" rows={2} {...bind("consequence")} />
          </label>
          <label className="mini-field" htmlFor="friction-rival">
            <span>Rival explanation still standing</span>
            <textarea id="friction-rival" rows={2} {...bind("rival")} />
          </label>

          <h3>The information purchase</h3>
          <label className="mini-field" htmlFor="friction-question">
            <span>Question (optional; derived from the task when blank)</span>
            <input id="friction-question" type="text" {...bind("question")} />
          </label>
          <div className="friction-grid">
            <label className="mini-field" htmlFor="friction-answerer">
              <span>Who can answer</span>
              <input id="friction-answerer" type="text" {...bind("answerer")} />
            </label>
            <label className="mini-field" htmlFor="friction-cost">
              <span>Evidence cost (minutes)</span>
              <input id="friction-cost" type="number" min={1} step={1} {...bind("cost")} />
            </label>
            <label className="mini-field" htmlFor="friction-rate">
              <span>Loaded rate (cents/hour)</span>
              <input id="friction-rate" type="number" min={0} step={1} {...bind("rate")} />
            </label>
          </div>
          <label className="mini-field" htmlFor="friction-outcomes">
            <span>Candidate outcomes (outcome | probability bps | decision swing cents)</span>
            <textarea id="friction-outcomes" rows={4} {...bind("outcomes")} />
          </label>
          <p className="hint">
            The probabilities are the operator&apos;s stated prior, not a measurement. They must
            sum to 10000 bps; the expected value is the probability-weighted absolute swing
            minus the evidence cost at the loaded rate.
          </p>
          <label className="mini-field" htmlFor="friction-next">
            <span>Next action</span>
            <input id="friction-next" type="text" {...bind("nextAction")} />
          </label>

          <button id="friction-save" type="submit" className="button" disabled={busy}>
            {busy ? "Saving…" : "Save friction record"}
          </button>
        </form>

        {packet && (
          <section id="friction-results" data-record-id={packet.id}>
            <h3>Stored packet</h3>
            <p id="friction-saved" role="status" className="small muted">
              {packet.friction.case} · {packet.friction.task} · permitted by {packet.permitted_by}
            </p>
            <p className="small muted">
              Observation {packet.friction.observation_type} on {packet.friction.event_time} ·
              source {packet.friction.source_version} · rival: {packet.friction.possible_rival}
            </p>

            <h3>Ranked information purchases</h3>
            <ol id="friction-ranking">
              {packet.information_purchases.map((purchase) => (
                <li
                  key={purchase.rank}
                  id={`friction-rank-${purchase.rank}`}
                  data-rank={purchase.rank}
                  data-expected-value-cents={purchase.expected_value_cents}
                >
                  <p>
                    <strong>
                      Rank {purchase.rank}: {purchase.question}
                    </strong>
                  </p>
                  <p className="small muted">
                    Answerer: {purchase.answerer} · evidence {purchase.evidence_cost_minutes}{" "}
                    min at {purchase.loaded_rate_cents_per_hour} cents/hour ={" "}
                    {purchase.evidence_cost_cents} cents · expected value{" "}
                    {purchase.expected_value_cents} cents
                  </p>
                  <ul className="small">
                    {purchase.candidate_outcomes.map((outcome) => (
                      <li key={outcome.outcome}>
                        {outcome.outcome}: {outcome.probability_bps} bps · swing{" "}
                        {outcome.decision_swing_cents} cents
                      </li>
                    ))}
                  </ul>
                  <p className="small">Next action: {purchase.next_action}</p>
                </li>
              ))}
            </ol>

            <h3>Three alternatives</h3>
            <div id="friction-alternatives">
              {packet.alternatives.map((alternative) => (
                <article
                  key={alternative.kind}
                  id={`friction-alt-${alternative.kind}`}
                  data-kind={alternative.kind}
                >
                  <h4>
                    <span className="chip chip--fixture">{alternative.kind.replace(/_/g, " ")}</span>{" "}
                    {alternative.title}
                  </h4>
                  <p>{alternative.summary}</p>
                  <dl className="small">
                    <div>
                      <dt>Trigger</dt>
                      <dd>{alternative.trigger}</dd>
                    </div>
                    <div>
                      <dt>Owner</dt>
                      <dd>{alternative.owner}</dd>
                    </div>
                    <div>
                      <dt>Handoff</dt>
                      <dd>{alternative.handoff}</dd>
                    </div>
                    <div>
                      <dt>Resource</dt>
                      <dd>{alternative.resource}</dd>
                    </div>
                  </dl>
                </article>
              ))}
            </div>

            <h3>Human steps</h3>
            <ol id="friction-human-steps" className="small">
              {packet.human_steps.map((step) => (
                <li key={step}>{step}</li>
              ))}
            </ol>

            {history.length > 1 && (
              <section id="friction-history">
                <h3>Earlier records</h3>
                <ul className="small">
                  {history
                    .filter((item) => item.id !== packet.id)
                    .map((item) => (
                      <li key={item.id}>
                        <button
                          id={`friction-open-${item.id}`}
                          type="button"
                          className="quiet small"
                          onClick={() => setPacket(item)}
                        >
                          {item.friction.case} · {item.friction.event_time} · {item.id}
                        </button>
                      </li>
                    ))}
                </ul>
              </section>
            )}
          </section>
        )}
      </section>
    </div>
  );
}
