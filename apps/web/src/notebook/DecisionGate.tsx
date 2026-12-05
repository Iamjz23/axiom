/**
 * DecisionGate — the release gate, and the one act on it that belongs to a person.
 *
 * The ticket's BUILD names six steps in order: Accounting baseline, alternative,
 * calculation, challenge, experiment, revised decision. This screen renders them in
 * that order, because the order IS the argument: a reader who jumps to the
 * recommendation has skipped the arithmetic the recommendation rests on.
 *
 * Five blocks, and each answers a question the others cannot:
 *
 * 1. **The baseline.** A-WEEK's accrual and cash statements side by side, with the
 *    conclusion M6.2 reached. Cash sits beside accrual because the difference is a
 *    finding (receivables), not a footnote.
 * 2. **The alternatives.** M6.4's three options with their net benefit, their
 *    eligibility and — for an ineligible one — the reason. The current workflow is
 *    rendered on the same terms as the others: a baseline that got no figures would
 *    make "keep doing this" look free.
 * 3. **The challenge.** The naive and disciplined net for the same proposal, and
 *    whether the disciplined reading overturned it. Two numbers, because one number
 *    cannot show that a case changed its mind.
 * 4. **The experiment.** M6.5's gate: funded, interest-only, or refused, with the
 *    invitations the gate considered and did not count.
 * 5. **The decision.** What a reader sees as the conclusion, the revision awaiting a
 *    person, and the two buttons. Declining is a real button and not an absence:
 *    after a decline the conclusion is unchanged *and* the decline is recorded, which
 *    is the difference between "nobody decided" and "somebody said no".
 *
 * The observation block is rendered between the baseline and the decision when a
 * field reading moved something, with the figures before and after, the revisions
 * either side, and the two clauses the ticket names: **reopened** and
 * **baseline preserved**. A screen that only showed the new number would leave a
 * reader unable to tell a recompute from a rewrite.
 */
import { useCallback, useEffect, useMemo, useState } from "react";
import type {
  DecisionCase,
  DecisionField,
  DecisionRelease,
} from "../api/client";
import type { AppState } from "../routes/app";
import { errorText } from "../routes/app";

const KIND_LABELS: Record<DecisionCase["kind"], string> = {
  viable: "Viable",
  hard_constraint: "Hard constraint",
  unverified_demand: "Unverified demand",
  changed_unit_economics: "Changed unit economics",
  unchanged_control: "Unchanged control",
};

const DECISION_LABELS: Record<DecisionCase["decision"]["state"], string> = {
  proposed: "Awaiting a person",
  accepted: "Accepted",
  rejected: "Declined",
};

function spaced(value: string): string {
  return value.replace(/_/g, " ");
}

function blockerText(blocker: string): string {
  return spaced(blocker);
}

/** A field benefit, rendered so an unverified one can never look like a number. */
export function FieldBenefitLine({ benefit }: { benefit: DecisionField }) {
  return (
    <p
      className="decision-field"
      data-testid="decision-field-benefit"
      data-state={benefit.state}
      data-value={benefit.value ?? "none"}
    >
      <strong>{benefit.verified ? "Verified" : "Unverified"}</strong>
      {benefit.verified ? (
        <span>
          {" "}
          — {benefit.value} {benefit.unit} against sample{" "}
          {benefit.adjudicated_sample}
        </span>
      ) : (
        <span>
          {" "}
          — {spaced(benefit.reason)}: there is no adjudicated field sample, so no
          saving is claimed. The release names this as a blocker.
        </span>
      )}
    </p>
  );
}

/** One case. Exported so a unit test can render it without a fetch. */
export function DecisionCaseView({
  card,
  onDecide,
  busy = false,
  outcome = null,
}: {
  card: DecisionCase;
  onDecide?: (choice: "accept" | "reject") => void;
  busy?: boolean;
  outcome?: { decision: "accept" | "reject"; head_revision: number | null } | null;
}) {
  const decision = card.decision;
  const reopening = card.reopening;
  const baseline = card.baseline;

  return (
    <article
      className="decision-case"
      data-testid={`decision-case-${card.case_id}`}
      data-kind={card.kind}
      data-launch={card.launch_verdict}
      data-decision={decision.state}
    >
      <header className="decision-head">
        <h3>{card.label}</h3>
        <p className="small muted">
          {card.case_id} · {KIND_LABELS[card.kind]}
        </p>
        <p className="small muted">{card.aim}</p>
      </header>

      {/* 1. The Accounting baseline. Both bases, side by side. */}
      <section className="decision-block" data-testid="decision-baseline">
        <h4>1. Accounting baseline</h4>
        <table>
          <thead>
            <tr>
              <th scope="col">Statement</th>
              <th scope="col">Revenue</th>
              <th scope="col">Costs</th>
              <th scope="col">Net</th>
            </tr>
          </thead>
          <tbody>
            <tr data-testid="decision-baseline-accrual">
              <th scope="row">Accrual</th>
              <td>{baseline.accrual.totals.revenue}</td>
              <td>{baseline.accrual.totals.costs}</td>
              <td>{baseline.accrual.totals.net}</td>
            </tr>
            <tr data-testid="decision-baseline-cash">
              <th scope="row">Cash</th>
              <td>{baseline.cash.totals.revenue}</td>
              <td>{baseline.cash.totals.costs}</td>
              <td>{baseline.cash.totals.net}</td>
            </tr>
          </tbody>
        </table>
        <p className="small muted" data-testid="decision-baseline-conclusion">
          {baseline.conclusion} · {baseline.currency} · {baseline.scenario} ·
          accrual {baseline.net}, cash {baseline.cash_net}
        </p>
        {card.capacity && (
          <p className="small" data-testid="decision-capacity">
            <strong>Capacity:</strong> {spaced(card.capacity.conclusion)} —{" "}
            {card.capacity.message}
          </p>
        )}
      </section>

      {/* 2. The alternatives, each on the same terms as the baseline. */}
      <section className="decision-block" data-testid="decision-alternatives">
        <h4>2. Alternatives</h4>
        <table>
          <thead>
            <tr>
              <th scope="col">#</th>
              <th scope="col">Option</th>
              <th scope="col">Net</th>
              <th scope="col">Eligible</th>
            </tr>
          </thead>
          <tbody>
            {card.alternatives.map((alternative) => (
              <tr
                key={alternative.alternative_id}
                data-testid={`decision-alt-${alternative.alternative_id}`}
                data-eligible={alternative.eligible ? "true" : "false"}
                data-rights={alternative.controls
                  .map((control) => control.right)
                  .join(",")}
              >
                <td>{alternative.rank}</td>
                <th scope="row">
                  {alternative.label}
                  <span className="small muted">
                    {" "}
                    ({spaced(alternative.kind)})
                  </span>
                </th>
                <td>
                  {alternative.net_benefit} {alternative.currency}
                </td>
                <td>
                  {alternative.eligible
                    ? "yes"
                    : alternative.ineligible_because.map(spaced).join(", ")}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        <p className="small muted" data-testid="decision-demand">
          Demand: {card.demand.decision} · ceiling {card.demand.ceiling} ·
          precedent contributes {card.demand.precedent_contribution}
          {card.demand.established
            ? " · verified by paid evidence"
            : " · no paying evidence, so no option is eligible"}
        </p>
        {card.demand.refused.map((refusal) => (
          <p
            key={refusal.code + refusal.ref}
            className="small"
            data-testid={`decision-demand-refused-${refusal.code}`}
          >
            <strong>{spaced(refusal.code)}</strong> — {refusal.message}
          </p>
        ))}
      </section>

      {/* 3. The challenge: naive against disciplined, and what overturned it. */}
      <section className="decision-block" data-testid="decision-challenge">
        <h4>3. Challenge</h4>
        <table>
          <tbody>
            <tr data-testid="decision-challenge-naive">
              <th scope="row">Naive</th>
              <td>{card.challenge.naive_net}</td>
            </tr>
            <tr data-testid="decision-challenge-disciplined">
              <th scope="row">Disciplined</th>
              <td>{card.challenge.disciplined_net}</td>
            </tr>
            <tr>
              <th scope="row">Overturned</th>
              <td>{card.challenge.overturned ? "yes" : "no"}</td>
            </tr>
          </tbody>
        </table>
        <p className="small muted" data-testid="decision-challenge-assumption">
          {card.challenge.flipping_assumption}
        </p>
      </section>

      {/* 4. The experiment's own funding gate. */}
      <section className="decision-block" data-testid="decision-experiment">
        <h4>4. Experiment</h4>
        <p data-testid="decision-experiment-gate">
          <strong>{spaced(card.experiment.decision)}</strong> ·{" "}
          {card.experiment.label} · committed{" "}
          {card.experiment.committed ?? "nothing"} · interest contributes{" "}
          {card.experiment.interest_contribution} · transport{" "}
          {card.experiment.transport}
        </p>
      </section>

      {/* The dated observation, and what it did — before any conclusion. */}
      {reopening && (
        <section className="decision-block" data-testid="decision-observation">
          <h4>Dated field observation</h4>
          <p data-testid="decision-observation-date">
            <strong>{reopening.observation.observed_on}</strong> ·{" "}
            {reopening.observation.ref} · {reopening.observation.input_id}:{" "}
            {reopening.observation.declared} →{" "}
            {reopening.observation.observed}{" "}
            {reopening.observation.unit} ({reopening.observation.multiple}×)
          </p>
          <p className="small muted">{reopening.observation.statement}</p>
          <table>
            <thead>
              <tr>
                <th scope="col">Figure</th>
                <th scope="col">Before</th>
                <th scope="col">After</th>
                <th scope="col">Revisions</th>
              </tr>
            </thead>
            <tbody>
              {reopening.moved_figures.map((figure) => (
                <tr
                  key={figure.node_id}
                  data-testid={`decision-moved-${figure.node_id}`}
                  data-revision={figure.after_revision}
                >
                  <th scope="row">
                    {figure.label}
                    <span className="small muted"> ({figure.formula_id})</span>
                  </th>
                  <td>{figure.before}</td>
                  <td>{figure.after}</td>
                  <td>
                    v{figure.before_revision} → v{figure.after_revision}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          <p className="small" data-testid="decision-reopening">
            <strong>
              {reopening.reopened ? "Reopened" : "Nothing moved"}
            </strong>{" "}
            — recomputed {reopening.recomputed.join(", ") || "nothing"}; unchanged{" "}
            {reopening.unchanged.join(", ") || "nothing"}; executed{" "}
            {reopening.executed} formula(s) over versions {reopening.version_before}
            → {reopening.version_after}.
          </p>
          <p
            className="small"
            data-testid="decision-baseline-preserved"
            data-preserved={reopening.baseline_preserved ? "true" : "false"}
          >
            <strong>Baseline</strong>{" "}
            {reopening.baseline_preserved
              ? "preserved: its serialised state is byte-identical before and after the recalculation"
              : "CHANGED: the recalculation wrote to the graph it was reading"}
            .
          </p>
          {card.observed_period && (
            <p className="small" data-testid="decision-observed-period">
              Observed week: net {card.observed_period.net} (
              {spaced(card.observed_period.conclusion)}), a change of{" "}
              {card.observed_period.delta} from the declared week.
            </p>
          )}
        </section>
      )}

      {/* 5. The decision: what stands, what is proposed, and the person's act. */}
      <section className="decision-block decision-final" data-testid="decision-final">
        <h4>5. Revised decision</h4>
        <p data-testid="decision-state" data-state={decision.state}>
          <strong>{DECISION_LABELS[decision.state]}</strong>
          {decision.accepted_by && (
            <span className="small muted"> — accepted by {decision.accepted_by}</span>
          )}
        </p>
        <p data-testid="decision-statement">
          <strong>Conclusion in force:</strong> {decision.effective_statement}
        </p>
        {decision.proposed_statement && (
          <p data-testid="decision-proposal" className="small">
            <strong>Proposed at revision {decision.proposed_revision}:</strong>{" "}
            {decision.proposed_statement}
          </p>
        )}
        <p className="small muted">{decision.because}</p>

        {outcome && (
          <p className="banner" data-testid="decision-outcome" role="status">
            {outcome.decision === "accept" ? "Accepted" : "Declined"} — head revision{" "}
            {outcome.head_revision ?? "unchanged"}.
          </p>
        )}

        {decision.awaiting_acceptance && onDecide && (
          <div className="decision-actions">
            <button
              type="button"
              data-testid="decision-accept"
              disabled={busy}
              onClick={() => onDecide("accept")}
            >
              Accept the revision
            </button>
            <button
              type="button"
              data-testid="decision-decline"
              disabled={busy}
              onClick={() => onDecide("reject")}
            >
              Decline and keep the conclusion
            </button>
          </div>
        )}
      </section>

      <section className="decision-block decision-verdicts">
        <h4>Verdicts</h4>
        <p data-testid="decision-launch" data-verdict={card.launch_verdict}>
          <strong>Launch</strong> {card.launch_verdict} —{" "}
          {card.launch.launch_recommendations} recommendation(s) from{" "}
          {card.launch.considered} option(s)
          {card.launch.recommended
            ? `, recommending ${card.launch.recommended}`
            : ", and none is recommended"}
          .
        </p>
        <FieldBenefitLine benefit={card.field_benefit} />
        {card.blockers.length > 0 && (
          <p className="small" data-testid="decision-blockers">
            Blockers: {card.blockers.map(blockerText).join(", ")}
          </p>
        )}
        {card.constraint && (
          <p className="small" data-testid="decision-constraint">
            <strong>{spaced(card.constraint.right)}</strong> —{" "}
            {card.constraint.no_price_lifts_it}
          </p>
        )}
      </section>
    </article>
  );
}

export function DecisionGate({ state }: { state: AppState }) {
  const { client, session, announce } = state;
  const [release, setRelease] = useState<DecisionRelease | null>(null);
  const [selected, setSelected] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [notebookId, setNotebookId] = useState<string>("");
  const [by, setBy] = useState("Accounting partner");
  const [outcome, setOutcome] = useState<
    { case_id: string; decision: "accept" | "reject"; head_revision: number | null } | null
  >(null);

  // Depend on the client, not on `state`'s identity: app.tsx rebuilds that object
  // on every render, so a `state` dependency re-ran this fetch after every
  // announcement — the defect M5.5's debate route had.
  const load = useCallback(async () => {
    try {
      setRelease(await client.decisions());
    } catch (err) {
      setError(errorText(err));
    }
  }, [client]);

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => {
    if (!session) return;
    let cancelled = false;
    client
      .listNotebooks()
      .then((list) => {
        if (cancelled) return;
        setNotebookId((current) => current || list.items[0]?.notebook_id || "");
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [client, session]);

  const cases = useMemo(() => release?.cases ?? [], [release]);
  const chosen = useMemo(
    () => cases.find((card) => card.case_id === selected) ?? cases[0],
    [cases, selected],
  );

  async function decide(choice: "accept" | "reject") {
    if (!chosen) return;
    if (!notebookId) {
      setError(
        "A decision is recorded against a notebook, and this account has none. " +
          "Create one first — a decision with nowhere to live is a note, not a record.",
      );
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const result = await client.decide(notebookId, chosen.case_id, {
        decision: choice,
        by,
      });
      setOutcome({
        case_id: chosen.case_id,
        decision: result.decision,
        head_revision: result.head_revision,
      });
      announce(
        choice === "accept"
          ? `Accepted ${chosen.case_id}: the conclusion moved to revision ${result.head_revision}.`
          : `Declined ${chosen.case_id}: the conclusion is unchanged.`,
      );
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  }

  if (!release && !error) {
    return (
      <section className="decision-gate" data-testid="decision-gate">
        <h2>Release gate</h2>
        <p className="muted">Reading the committed decision cases…</p>
      </section>
    );
  }

  return (
    <section className="decision-gate" data-testid="decision-gate">
      <header className="route-head">
        <h2>Release gate</h2>
        <p className="small muted">
          Accounting baseline → alternative → calculation → challenge → experiment →
          revised decision. Every figure is another module's own answer; this screen
          orders them and names what still blocks the release.
        </p>
        {release && (
          <p className="small muted" data-testid="decision-counts">
            {release.counts?.cases ?? release.cases.length} case(s) ·{" "}
            {release.launch_recommendations} launch recommendation(s) ·{" "}
            {release.counts?.reopened ?? 0} reopened ·{" "}
            {release.counts?.awaiting_acceptance ?? 0} awaiting a person · release{" "}
            {release.verdict}
          </p>
        )}
        {release && (
          <p className="small" data-testid="decision-release-blockers">
            Release blockers: {release.blockers.length
              ? release.blockers.map(blockerText).join(", ")
              : "none"}
          </p>
        )}
      </header>

      {error && (
        <p className="banner danger" role="alert" data-testid="decision-error">
          {error}
        </p>
      )}

      {cases.length > 0 && (
        <nav className="decision-picker" aria-label="Committed decision cases">
          {cases.map((card) => (
            <button
              key={card.case_id}
              type="button"
              className={
                card.case_id === chosen?.case_id ? "chip selected" : "chip quiet"
              }
              data-testid={`decision-pick-${card.case_id}`}
              onClick={() => {
                setSelected(card.case_id);
                setOutcome(null);
              }}
            >
              {KIND_LABELS[card.kind]}: {card.label}
            </button>
          ))}
        </nav>
      )}

      {chosen && (
        <>
          <div className="decision-writer">
            <label htmlFor="decision-notebook">Record the decision in</label>
            <select
              id="decision-notebook"
              value={notebookId}
              onChange={(event) => setNotebookId(event.target.value)}
            >
              {notebookId === "" && <option value="">No notebook</option>}
              <option value={notebookId}>{notebookId || "—"}</option>
            </select>
            <label htmlFor="decision-by">Decided by</label>
            <input
              id="decision-by"
              value={by}
              onChange={(event) => setBy(event.target.value)}
            />
          </div>
          <DecisionCaseView
            key={chosen.case_id}
            card={chosen}
            onDecide={decide}
            busy={busy}
            outcome={
              outcome && outcome.case_id === chosen.case_id
                ? { decision: outcome.decision, head_revision: outcome.head_revision }
                : null
            }
          />
        </>
      )}
    </section>
  );
}
