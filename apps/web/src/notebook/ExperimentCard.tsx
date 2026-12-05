/**
 * ExperimentCard — a bounded field test, and the evidence it is allowed to count.
 *
 * The screen exists because a field experiment is the one notebook entry that spends
 * money to learn something, so it is the one place where *interest* can be mistaken for
 * *funding*. Four blocks, and each answers a question the others cannot:
 *
 * 1. **The declaration.** Rival predictions, cutoff, comparison, owner, authorization,
 *    budget, success boundary, stop rules and rollback — the nine fields the ticket
 *    names, each with its unit. The two rivals are shown with the side of the
 *    comparison they imply, because two rivals that agree on it cannot discriminate
 *    and the server refuses to save such a test.
 * 2. **Where the record is.** `draft` / `authorized` / `running` / `stopped` /
 *    `closed_for_review`, with the reason it is in a draft, or the typed reason it
 *    closed. A draft is printed as a finding rather than as a failure: nobody has
 *    committed to this test yet, and that is a state, not an error. A closed test
 *    names the rule that breached and the reading that crossed it, because
 *    "closed" on its own is the artefact the clause forbids.
 * 3. **The gate.** Three record kinds are shown separately and only one of them is
 *    money: invitations (interest), payments (commitment), outcomes (results). The
 *    accepted list holds payments and nothing else, and the refused list shows the
 *    invitations the gate considered and did not count — so a reader who expected
 *    three yeses to fund a test can see exactly where they went.
 * 4. **The trace.** The lifecycle step by step, with each refused step printing its
 *    typed refusal rather than being omitted. A reader following one test can see the
 *    order the readings were attached in and which one closed it.
 *
 * Nothing on this screen writes. The record is a value the server simulates locally
 * over committed synthetic readings, so there is no button whose effect would be a
 * real commitment — and no button that could pretend to be one.
 */
import { useCallback, useEffect, useMemo, useState } from "react";
import type {
  ExperimentCard as Card,
  ExperimentCommitment as Commitment,
  ExperimentList,
} from "../api/client";
import type { AppState } from "../routes/app";
import { errorText } from "../routes/app";

const STATE_LABELS: Record<Card["record"]["state"], string> = {
  draft: "Draft",
  authorized: "Authorized",
  running: "Running",
  stopped: "Stopped",
  closed_for_review: "Closed for review",
};

const DRAFT_REASONS: Record<string, string> = {
  missing_owner: "no owner is accountable for it",
  missing_authorization: "nobody has authorized spending its budget",
};

const GATE_LABELS: Record<Commitment["decision"], string> = {
  satisfied: "Funded",
  interest_only: "Interest only",
  refused: "Not funded",
};

function reasonText(value: string): string {
  return value.replace(/_/g, " ");
}

/** One card. Exported so the test can render it without a fetch. */
export function ExperimentCase({ card }: { card: Card }) {
  const record = card.record;
  const declaration = card.declaration;
  const gate = card.commitment;
  const invitations = gate.refused.filter((item) => item.kind === "invitation");
  const outcomes = gate.refused.filter((item) => item.kind === "outcome");
  const refunds = gate.refused.filter(
    (item) => item.code === "refunded_is_not_commitment",
  );

  return (
    <article
      className="experiment-case"
      data-testid={`experiment-case-${card.case_id}`}
      data-state={record.state}
      data-gate={gate.decision}
    >
      <header className="experiment-head">
        <h3>{declaration.label}</h3>
        <p className="small muted">{card.case_id} · {declaration.question}</p>
        <p className="experiment-state" data-testid="experiment-state">
          <strong>{STATE_LABELS[record.state]}</strong>
          {record.state === "draft" && record.draft_reasons.length > 0 && (
            <span className="small muted">
              {" — "}
              {record.draft_reasons.map((reason) => DRAFT_REASONS[reason] ?? reason)
                .join("; ")}
            </span>
          )}
          {record.closure && (
            <span className="small muted">
              {" — "}
              {reasonText(record.closure.reason)} at{" "}
              {record.closure.reading_ref || "the owner's decision"}
            </span>
          )}
        </p>
      </header>

      <div className="experiment-declaration" data-testid="experiment-declaration">
        <h4>The test</h4>
        <table>
          <tbody>
            <tr>
              <th scope="row">Question</th>
              <td>{declaration.question}</td>
            </tr>
            <tr>
              <th scope="row">Comparison</th>
              <td>
                {declaration.comparison.statement}{" "}
                <span className="small muted">
                  ({declaration.comparison.dimension} in {declaration.comparison.unit})
                </span>
              </td>
            </tr>
            <tr>
              <th scope="row">Cutoff</th>
              <td>
                {declaration.cutoff.at}{" "}
                <span className="small muted">— {declaration.cutoff.basis}</span>
              </td>
            </tr>
            <tr>
              <th scope="row">Owner</th>
              <td data-testid="experiment-owner">
                {declaration.owner ? (
                  declaration.owner.person
                ) : (
                  <span className="chip missing">no owner</span>
                )}
              </td>
            </tr>
            <tr>
              <th scope="row">Authorization</th>
              <td data-testid="experiment-authorization">
                {declaration.authorization ? (
                  <>
                    {declaration.authorization.granted_by} ·{" "}
                    <span className="small muted">
                      {declaration.authorization.scopes.join(", ")}
                    </span>
                  </>
                ) : (
                  <span className="chip missing">not authorized</span>
                )}
              </td>
            </tr>
            <tr>
              <th scope="row">Budget</th>
              <td>
                {declaration.budget.max_cost} {declaration.budget.currency} ·{" "}
                {declaration.budget.max_attempts} attempt(s) ·{" "}
                {declaration.budget.max_hours} hour(s)
              </td>
            </tr>
            <tr>
              <th scope="row">Success boundary</th>
              <td>
                {declaration.success_boundary.statement}{" "}
                <span className="small muted">
                  ({declaration.success_boundary.comparator === "at_least" ? "≥" : "≤"}{" "}
                  {declaration.success_boundary.threshold}{" "}
                  {declaration.success_boundary.unit})
                </span>
              </td>
            </tr>
            <tr>
              <th scope="row">Rollback</th>
              <td>
                {declaration.rollback.plan}{" "}
                <span className="small muted">
                  — costs {declaration.rollback.cost}{" "}
                  {declaration.rollback.currency}
                </span>
              </td>
            </tr>
          </tbody>
        </table>

        <h4>Rival predictions</h4>
        <ul className="experiment-predictions" data-testid="experiment-predictions">
          {declaration.rival_predictions.map((prediction) => (
            <li
              key={prediction.prediction_id}
              data-testid={`experiment-prediction-${prediction.prediction_id}`}
              data-implies={prediction.implies}
            >
              <span className={`chip ${prediction.implies}`}>{prediction.implies}</span>{" "}
              {prediction.statement}
            </li>
          ))}
        </ul>

        <h4>Stop rules</h4>
        <ul className="experiment-stop-rules" data-testid="experiment-stop-rules">
          {declaration.stop_rules.map((rule) => (
            <li key={rule.kind} data-testid={`experiment-stop-rule-${rule.kind}`}>
              {rule.kind.replace(/_/g, " ")}: {rule.limit} {rule.unit}
              {rule.currency ? ` ${rule.currency}` : ""}
              <span className="small muted"> → {reasonText(rule.reason)}</span>
            </li>
          ))}
        </ul>
      </div>

      <div className="experiment-gate" data-testid="experiment-gate">
        <h4>The gate</h4>
        <p data-testid="experiment-gate-decision" data-decision={gate.decision}>
          <strong>{GATE_LABELS[gate.decision]}</strong>
          {" — "}
          {gate.satisfied
            ? "a payment was committed, so the test may spend its budget."
            : gate.decision === "interest_only"
              ? "people engaged and nobody signed for the money: interest is not a paid commitment."
              : "no payment was supplied, so there is nothing to fund this test."}
        </p>

        <table>
          <thead>
            <tr>
              <th scope="col">Record</th>
              <th scope="col">State</th>
              <th scope="col">Amount</th>
              <th scope="col">Counts as</th>
            </tr>
          </thead>
          <tbody>
            {gate.accepted.map((payment) => (
              <tr
                key={payment.payment_id}
                data-testid={`experiment-payment-${payment.payment_id}`}
              >
                <th scope="row">payment · {payment.payer}</th>
                <td>{payment.state}</td>
                <td>
                  {payment.amount} {payment.currency}
                </td>
                <td>
                  <span className="chip commitment">commitment</span>{" "}
                  <span className="small muted">{payment.ceiling}</span>
                </td>
              </tr>
            ))}
            {invitations.map((item) => (
              <tr key={item.ref} data-testid={`experiment-invitation-${item.ref}`}>
                <th scope="row">invitation · {item.ref}</th>
                <td>{item.state}</td>
                <td className="small muted">—</td>
                <td>
                  <span className="chip interest">interest</span>{" "}
                  <span className="small muted">not a payment</span>
                </td>
              </tr>
            ))}
            {outcomes.map((item) => (
              <tr key={item.ref} data-testid={`experiment-outcome-${item.ref}`}>
                <th scope="row">outcome · {item.ref}</th>
                <td>{item.state}</td>
                <td className="small muted">—</td>
                <td>
                  <span className="chip result">result</span>{" "}
                  <span className="small muted">not a payment</span>
                </td>
              </tr>
            ))}
            {refunds.map((item) => (
              <tr key={item.ref} data-testid={`experiment-refund-${item.ref}`}>
                <th scope="row">payment · {item.ref}</th>
                <td>{item.state}</td>
                <td className="small muted">returned</td>
                <td>
                  <span className="chip refused">refused</span>{" "}
                  <span className="small muted">money that came back</span>
                </td>
              </tr>
            ))}
          </tbody>
        </table>

        <p className="small muted" data-testid="experiment-gate-contributions">
          interest contribution {gate.interest_contribution} · outcome contribution{" "}
          {gate.outcome_contribution} · ceiling {gate.ceiling} · claimed{" "}
          {gate.claimed_status} → effective {gate.effective_status}
        </p>
        {gate.committed !== null && (
          <p className="small muted">
            committed {gate.committed} · collected {gate.collected ?? "0.00"}
          </p>
        )}
        {gate.questions.length > 0 && (
          <ul className="experiment-questions">
            {gate.questions.map((item) => (
              <li key={item.question}>{item.question}</li>
            ))}
          </ul>
        )}
      </div>

      <div className="experiment-trace" data-testid="experiment-trace">
        <h4>The record</h4>
        {record.attached.length === 0 ? (
          <p className="muted">No observation was attached: this test has not run.</p>
        ) : (
          <table>
            <thead>
              <tr>
                <th scope="col">Reading</th>
                <th scope="col">Source</th>
                <th scope="col">Spend</th>
                <th scope="col">Hours</th>
                <th scope="col">Errors</th>
              </tr>
            </thead>
            <tbody>
              {record.attached.map((reading) => (
                <tr
                  key={reading.reading_id}
                  data-testid={`experiment-reading-${reading.reading_id}`}
                  data-breached={
                    record.breach?.reading_ref === reading.reading_id ? "true" : "false"
                  }
                >
                  <th scope="row">{reading.reading_id}</th>
                  <td className="small muted">{reading.source}</td>
                  <td>
                    {reading.spend} {reading.currency}
                  </td>
                  <td>{reading.elapsed_hours}</td>
                  <td>{reading.error_count}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
        <p className="small muted">
          spend {record.spend} {record.currency} of {record.budget.max_cost}{" "}
          {record.budget.currency}
          {record.breach && (
            <span data-testid="experiment-breach">
              {" — "}
              {reasonText(record.breach.reason)}: {record.breach.observed}{" "}
              {record.breach.unit} against a ceiling of {record.breach.limit}{" "}
              {record.breach.unit} at {record.breach.reading_ref}
            </span>
          )}
        </p>

        <ol className="experiment-steps" data-testid="experiment-steps">
          {card.trace.map((step, index) => (
            <li
              key={`${step.step}-${index}`}
              data-testid={`experiment-step-${index}`}
              data-refused={step.refused ? "true" : "false"}
              data-state={step.state}
            >
              <strong>{step.step}</strong>
              <span className="small muted"> → {step.state}</span>
              {step.refused && (
                <span className="chip refused">
                  refused: {reasonText(step.refused)}
                </span>
              )}
              {step.because && <span className="small muted"> · {step.because}</span>}
            </li>
          ))}
        </ol>
      </div>
    </article>
  );
}

export function ExperimentCard({ state }: { state: AppState }) {
  const client = state.client;
  const [list, setList] = useState<ExperimentList | null>(null);
  const [selected, setSelected] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);

  // Discovery depends on the client, NOT on `state`'s identity: `app.tsx` rebuilds
  // that object on every render, and depending on it re-ran the fetch after every
  // announcement. The same defect the debate route had.
  const load = useCallback(async () => {
    try {
      setList(await client.experiments());
    } catch (err) {
      setError(errorText(err));
    } finally {
      setLoading(false);
    }
  }, [client]);

  useEffect(() => {
    void load();
  }, [load]);

  const cards = useMemo(() => list?.items ?? [], [list]);
  const chosen = useMemo(
    () => cards.find((card) => card.case_id === selected) ?? cards[0],
    [cards, selected],
  );

  if (loading && !list) {
    return (
      <section className="experiment-card" data-testid="experiment-card">
        <h2>Field experiment</h2>
        <p className="muted">Reading the committed cases…</p>
      </section>
    );
  }

  return (
    <section className="experiment-card" data-testid="experiment-card">
      <header className="route-head">
        <h2>Field experiment</h2>
        <p className="small muted">
          A bounded test that spends money to discriminate between rival predictions. Every
          case here is a committed local record: the lifecycle is simulated, no participant
          is contacted and nothing is sent anywhere.
        </p>
        {list && (
          <p className="small muted" data-testid="experiment-counts">
            {list.counts.cases} case(s) · {list.counts.satisfied} funded ·{" "}
            {list.counts.interest_only} interest only · {list.counts.draft} draft ·{" "}
            {list.counts.closed_for_review} closed for review · transport{" "}
            {list.transport}
          </p>
        )}
      </header>

      {error && (
        <p className="banner danger" role="alert">
          {error}
        </p>
      )}

      {cards.length === 0 && !error && (
        <p className="muted">No committed case is available.</p>
      )}

      {cards.length > 0 && (
        <nav className="experiment-picker" aria-label="Committed cases">
          {cards.map((card) => (
            <button
              key={card.case_id}
              type="button"
              className={
                card.case_id === chosen?.case_id ? "chip selected" : "chip quiet"
              }
              data-testid={`experiment-pick-${card.case_id}`}
              onClick={() => setSelected(card.case_id)}
            >
              {card.declaration.label}
            </button>
          ))}
        </nav>
      )}

      {chosen && <ExperimentCase card={chosen} />}
    </section>
  );
}
