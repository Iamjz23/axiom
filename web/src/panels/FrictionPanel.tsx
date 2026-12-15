import { useEffect, useState, type ChangeEvent } from "react";
import {
  api,
  type FrictionCandidateOutcome,
  type FrictionCostCategory,
  type FrictionDemand,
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
  costCategory: "" | FrictionCostCategory;
  numerator: string;
  denominator: string;
  period: string;
  incidentRef: string;
  incidentKind: "buyer" | "incident";
  question: string;
  answerer: string;
  cost: string;
  rate: string;
  outcomes: string;
  nextAction: string;
};

// Probabilities are deferred by default: an estimate waits until evidence supports it, and
// each answer says how it changes the next action.
const DEFAULT_OUTCOMES =
  "documented answer | | | route the case to the documented owner\nnot documented | | | ask intake for the missing field";

const COST_CATEGORIES: ReadonlyArray<[FrictionCostCategory, string]> = [
  ["avoidable_rework", "Avoidable rework"],
  ["waiting", "Waiting"],
  ["unserved_demand", "Unserved demand"],
  ["compliance_hold", "Compliance hold"],
  ["discretionary_preference", "Discretionary buyer preference"],
];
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
    costCategory: "",
    numerator: "",
    denominator: "",
    period: "",
    incidentRef: "",
    incidentKind: "buyer",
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
 * `outcome | probability_bps | decision_swing_cents | how it changes the next action`;
 * everything after the outcome is optional. A probability is an estimate, so it may be
 * left blank and deferred; when one is stated it is stated for every outcome and the
 * priors sum to 10000 bps.
 */
function parseOutcomes(text: string): [FrictionCandidateOutcome[] | null, string | null] {
  const outcomes: FrictionCandidateOutcome[] = [];
  for (const line of text.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    const parts = (trimmed.includes("|") ? trimmed.split("|") : trimmed.split(/\t|,/)).map(
      (part) => part.trim(),
    );
    if (parts.length > 4) {
      return [
        null,
        `Line "${trimmed}" has too many parts: outcome | probability bps | swing cents | what the answer changes.`,
      ];
    }
    const [outcome, probabilityText = "", swingText = "", changes = ""] = parts;
    if (!outcome) return [null, `Line "${trimmed}" has no outcome name.`];
    const entry: FrictionCandidateOutcome = { outcome };
    if (probabilityText) {
      const probability = Number(probabilityText);
      if (!Number.isInteger(probability) || probability < 0 || probability > 10_000) {
        return [null, `"${probabilityText}" is not a probability in bps (0..10000).`];
      }
      entry.probability_bps = probability;
    }
    if (swingText) {
      const swing = Number(swingText);
      if (!Number.isInteger(swing)) {
        return [null, `"${swingText}" is not a whole number of cents.`];
      }
      entry.decision_swing_cents = swing;
    }
    if (changes) entry.changes_next_action = changes;
    outcomes.push(entry);
  }
  if (outcomes.length === 0) return [null, "Add at least one candidate outcome."];
  const stated = outcomes.filter((outcome) => outcome.probability_bps != null).length;
  if (stated !== 0 && stated !== outcomes.length) {
    return [
      null,
      "State a probability for every outcome or for none; a partial prior is not a distribution.",
    ];
  }
  if (stated > 0) {
    const total = outcomes.reduce((sum, outcome) => sum + (outcome.probability_bps ?? 0), 0);
    if (total !== 10_000) {
      return [null, `Candidate probabilities sum to ${total} bps; they must sum to 10000.`];
    }
    if (outcomes.some((outcome) => outcome.decision_swing_cents == null)) {
      return [null, "A stated probability needs the decision swing it weights, in cents."];
    }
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
 * the next action. The server prioritizes questions that change the action and writes
 * the three alternatives; the panel renders those, never a locally invented
 * copy.
 */
const DECISION_REASONS = {
  different_actions: "The possible answers list different actions.",
  same_action: "The listed action stays the same. Check what would change before spending time.",
  incomplete_actions: "Some answers lack an action. Define what you would do for each.",
  not_enough_outcomes: "No distinct alternative is listed with a possible outcome.",
};

function decisionRows(packet: FrictionPacket) {
  const order = packet.decision_order;
  const items = packet.information_purchases;
  const ranked = new Map(items.map(item => [item.rank, item]));
  if (order?.version === "decision-order/1" && order.entries.length === items.length &&
      new Set(order.entries.map(entry => entry.legacy_rank)).size === items.length &&
      order.entries.every(entry => ranked.has(entry.legacy_rank))) {
    return order.entries.map(({ legacy_rank, reason }) => ({
      purchase: ranked.get(legacy_rank)!, explanation: DECISION_REASONS[reason],
    }));
  }
  return items.map(purchase => ({ purchase, explanation: "Historical order only. No decision priority available." }));
}

export function FrictionPanel({ onClose }: { onClose: () => void }) {
  const blueprintId = useBlueprint((state) => state.blueprintId);
  const [form, setForm] = useState<FormState>(initialForm);
  const [packet, setPacket] = useState<FrictionPacket | null>(null);
  const [history, setHistory] = useState<FrictionPacket[]>([]);
  const [demand, setDemand] = useState<FrictionDemand | null>(null);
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
        setDemand(answer.demand ?? null);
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
    // Step 1 facts are optional, but a half-stated denominator is not a denominator.
    const denominatorParts = [form.numerator, form.denominator, form.period].filter((part) => part.trim());
    if (denominatorParts.length !== 0 && denominatorParts.length !== 3) {
      setError("State the observed numerator, denominator and period together, or none of them.");
      return;
    }
    const numerator = Number(form.numerator);
    const denominator = Number(form.denominator);
    if (denominatorParts.length === 3) {
      if (!Number.isInteger(numerator) || !Number.isInteger(denominator) || numerator < 0 || denominator < 1) {
        setError("The observed numerator and denominator are whole numbers (denominator at least 1).");
        return;
      }
      if (numerator > denominator) {
        setError("The observed numerator cannot exceed the denominator.");
        return;
      }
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
      ...(form.costCategory ? { cost_category: form.costCategory } : {}),
      ...(denominatorParts.length === 3
        ? {
            observed_numerator: numerator,
            observed_denominator: denominator,
            observed_period: form.period.trim(),
          }
        : {}),
      ...(form.incidentRef.trim()
        ? { incident_ref: form.incidentRef.trim(), incident_kind: form.incidentKind }
        : {}),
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
      void api
        .listFrictionRecords(blueprintId)
        .then((answer) => setDemand(answer.demand ?? null))
        .catch(() => undefined);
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
          <h3>Where the cost lands</h3>
          <div className="friction-grid">
            <label className="mini-field" htmlFor="friction-category">
              <span>Cost category</span>
              <select id="friction-category" {...bind("costCategory")}>
                <option value="">not stated</option>
                {COST_CATEGORIES.map(([value, label]) => (
                  <option key={value} value={value}>
                    {label}
                  </option>
                ))}
              </select>
            </label>
            <label className="mini-field" htmlFor="friction-numerator">
              <span>Observed: affected</span>
              <input id="friction-numerator" type="number" min={0} step={1} {...bind("numerator")} />
            </label>
            <label className="mini-field" htmlFor="friction-denominator">
              <span>Observed: out of eligible</span>
              <input id="friction-denominator" type="number" min={1} step={1} {...bind("denominator")} />
            </label>
            <label className="mini-field" htmlFor="friction-period">
              <span>Observed: period</span>
              <input id="friction-period" type="text" placeholder="last month" {...bind("period")} />
            </label>
            <label className="mini-field" htmlFor="friction-incident">
              <span>Same buyer or incident as an earlier record (link)</span>
              <input id="friction-incident" type="text" {...bind("incidentRef")} />
            </label>
            <label className="mini-field" htmlFor="friction-incident-kind">
              <span>The link is a</span>
              <select id="friction-incident-kind" {...bind("incidentKind")}>
                <option value="buyer">buyer</option>
                <option value="incident">incident</option>
              </select>
            </label>
          </div>
          <p className="hint">
            Several mentions of one buyer or incident, linked here, count once as demand. A
            record with no link counts as its own.
          </p>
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
            <span>
              Candidate outcomes (outcome | probability bps, optional | swing cents, optional | how
              the answer changes the next action)
            </span>
            <textarea id="friction-outcomes" rows={4} {...bind("outcomes")} />
          </label>
          <p className="hint">
            Leave probabilities blank if unknown. Otherwise assign every answer a share totaling
            10,000 bps. Only an explicit zero rules an answer out. Different actions come first,
            then lower evidence cost. Sensitivity uses your weighted absolute swings minus the
            evidence cost. It does not measure financial value.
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
            <p id="friction-cost-line" className="small muted">
              Cost lands as: {packet.friction.cost_category?.replace(/_/g, " ") ?? "not stated"}
              {packet.friction.observed_denominator != null
                ? ` · observed ${packet.friction.observed_numerator} of ${packet.friction.observed_denominator} (${packet.friction.observed_period})`
                : " · no observed denominator"}
              {packet.friction.incident_ref
                ? ` · linked to ${packet.friction.incident_kind} ${packet.friction.incident_ref}`
                : ""}
            </p>
            {packet.gaps && packet.gaps.length > 0 && (
              <ul id="friction-gaps" className="small muted">
                {packet.gaps.map((gap) => (
                  <li key={gap}>{gap}</li>
                ))}
              </ul>
            )}

            <h3>What to check first</h3>
            {(packet.decision_order?.authority_first || packet.friction.cost_category === "compliance_hold") && (
              <p id="friction-authority">
                <strong>Resolve the hold first.</strong> Who can authorize release, and which rule applies?
                Keep the hold until the required authority confirms it.
              </p>
            )}
            <ol id="friction-ranking">
              {decisionRows(packet).map(({ purchase, explanation }, index) => (
                <li
                  key={purchase.rank}
                  id={`friction-rank-${index + 1}`}
                  data-rank={index + 1}
                  data-expected-value-cents={purchase.expected_value_cents ?? "deferred"}
                >
                  <p>
                    <strong>
                      Rank {index + 1}: {purchase.question}
                    </strong>{" "}
                    {explanation}
                  </p>
                  <p className="small muted">
                    Answerer: {purchase.answerer} · evidence {purchase.evidence_cost_minutes}{" "}
                    min at {purchase.loaded_rate_cents_per_hour} cents/hour ={" "}
                    {purchase.evidence_cost_cents} cents ·{" "}
                    {purchase.expected_value_cents == null
                      ? "probabilities deferred, sensitivity unknown"
                      : `sensitivity ${purchase.expected_value_cents} cents (not financial value)`}
                  </p>
                  <ul className="small">
                    {purchase.candidate_outcomes.map((outcome) => (
                      <li key={outcome.outcome}>
                        {outcome.outcome}:{" "}
                        {outcome.probability_bps == null
                          ? "probability deferred"
                          : `${outcome.probability_bps} bps`}
                        {outcome.decision_swing_cents != null
                          ? ` · swing ${outcome.decision_swing_cents} cents`
                          : ""}
                        {outcome.changes_next_action
                          ? ` · if so: ${outcome.changes_next_action}`
                          : ""}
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
                      <dt>Resource (an assumption, not a fact)</dt>
                      <dd>{alternative.resource}</dd>
                    </div>
                    {alternative.unknowns && alternative.unknowns.length > 0 && (
                      <div>
                        <dt>Unknown</dt>
                        <dd>{alternative.unknowns.join(" ")}</dd>
                      </div>
                    )}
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

            {demand && demand.mentions > 0 && (
              <p id="friction-demand" className="small" data-independent={demand.independent_incidents}>
                {demand.mentions} mention(s) are {demand.independent_incidents} independent incident(s):
                repeats of one linked buyer or incident count once.
              </p>
            )}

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
