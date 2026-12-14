import { cohortLines, rateLine, transferStatus, type FieldOverview } from "../domain/fieldRecords";
import { whenLine } from "../domain/fieldForms";

/**
 * The UX-12 counts. Everyone enrolled stays in the denominator: the person who
 * refused, the person who did not come, and the person overdue for a return whose
 * record is still empty. Counts come first and any rate sits beside them. A
 * rehearsal participant is listed apart and counted nowhere.
 */
export function FieldDenominators({ overview }: { overview: FieldOverview }) {
  const report = overview.denominators;
  const people = new Map(overview.enrolments.map(person => [person.id, person]));
  const firstDays = new Map(overview.first_day.map(day => [day.id, day]));
  const rehearsalTag = (enrolmentId?: string | null) => {
    if (!enrolmentId) return "";
    const person = people.get(enrolmentId);
    return person?.synthetic ? " (rehearsal)" : "";
  };
  return (
    <div id="field-denominators">
      <p className="small muted" id="field-denominators-asof">
        Counted as of {report.as_of}. Cohorts are reported separately; their rates are never pooled.
      </p>
      {report.cohorts.map((cohort) => (
        <section key={cohort.cohort.id} data-cohort-report={cohort.cohort.id} className="field-record-set">
          <h4>
            {cohort.cohort.name} <span className="small muted">({cohort.cohort.kind.replace("_", " ")})</span>
          </h4>
          <ul className="log-list">
            {cohortLines(cohort).map((line) => (
              <li key={line.key} data-line={line.key}>
                {line.key.startsWith("retention_passes") && "Raw history · "}
                {line.text}
              </li>
            ))}
          </ul>
        </section>
      ))}
      {!report.cohorts.length && <p className="hint">No cohort yet, so there is nothing to count.</p>}

      <section id="field-pilots" className="field-record-set">
        <h4>Pilots</h4>
        <p className="small">
          {report.pilots.offered} offered; {report.pilots.started} started ({rateLine(report.pilots.started_over_offered)}),{" "}
          {report.pilots.declined} declined, {report.pilots.no_response} no response, {report.pilots.offered_open} open.
          {report.pilots.synthetic_excluded
            ? ` ${report.pilots.synthetic_excluded} synthetic record(s) or pilot(s) listed apart, counted nowhere.`
            : ""}
        </p>
      </section>

      <section id="field-cash" className="field-record-set">
        <h4>Cash by currency and period</h4>
        {report.cash_period_basis && (
          <p className="small" id="field-cash-basis" data-period-basis={report.cash_period_basis}>
            Periods are counted by the {report.cash_period_basis}, never by the day the record was entered.
            {report.cash_event_date_unknown
              ? ` ${report.cash_event_date_unknown} money record(s) state no event date and are listed under "unknown", not assigned a month.`
              : " Every money record states its event date."}
          </p>
        )}
        {report.cash.length ? (
          <ul className="log-list">
            {report.cash.map((row) => (
              <li key={`${row.currency}-${row.period}`} data-cash-currency={row.currency} data-cash-period={row.period}>
                {row.currency} {row.event_date_known === false ? "event date unknown" : row.period}: invoiced {row.invoiced_minor}, collected {row.collected_minor}, refunded{" "}
                {row.refunded_minor}, net {row.net_collected_minor} (minor units; an invoice is not cash)
              </li>
            ))}
          </ul>
        ) : (
          <p className="small muted">No invoice, receipt or refund is recorded yet.</p>
        )}
      </section>

      <section id="field-trials" className="field-record-set">
        <h4>Live trials</h4>
        <p className="small">
          {report.trials.eligible_live_trials} eligible; independently reviewed: {report.trials.independently_reviewed_positive}{" "}
          positive, {report.trials.independently_reviewed_negative} negative,{" "}
          {report.trials.independently_reviewed_inconclusive} inconclusive, {report.trials.independently_reviewed_verdict_pending}{" "}
          awaiting the operator&apos;s verdict ({rateLine(report.trials.reviewed_over_eligible)} reviewed of eligible).
        </p>
      </section>

      <section id="field-records-list" className="field-record-set">
        <h4>Recorded sessions</h4>
        <ul className="log-list">
          {overview.first_day.map((entry, index) => (
            <li key={entry.id} data-first-day={index + 1} data-current={entry.current ? "yes" : "no"}>
              First day, {entry.case_key}: {entry.result}{rehearsalTag(entry.enrolment_id)}. Return due {entry.return_due_on}. Pretest {entry.pretest_status}
              {entry.pretest?.score !== undefined && entry.pretest?.score !== null ? ` (score ${entry.pretest.score})` : ""}.
              {" "}Held {whenLine(entry.started_at, entry.started_clock, entry.ended_clock)}.
              {entry.learner_confidence !== undefined && entry.learner_confidence !== null
                ? ` Learner confidence ${entry.learner_confidence} of 100.`
                : " Learner confidence not taken."}
            </li>
          ))}
          {overview.transfers.map((entry, index) => {
            const person = people.get(entry.enrolment_id);
            const day = firstDays.get(entry.qualification?.first_day_id ?? "");
            const status = transferStatus(entry, person, day);
            return (
              <li key={entry.id} data-transfer={index + 1} data-result={entry.result} data-current={entry.current ? "yes" : "no"}
                  data-qualification={status}>
                Return on {entry.transfer_case_key}{rehearsalTag(entry.enrolment_id)}.{" "}
                <strong>{status === "unqualified" ? "Unqualified" : "Qualified transfer: " + status}</strong>
                {status === "unqualified" && entry.qualification?.reasons.length
                  ? " (" + entry.qualification.reasons.join("; ") + ")" : ""}.
                {" "}Raw result: {entry.result}
                {entry.counts_as_transfer ? "" : " (supplies no independent transfer result)"}.
                {" "}Held {whenLine(entry.attempted_at, entry.started_clock, entry.ended_clock)}.
                {(entry.changes ?? []).map((change) => (
                  <span key={change.id} data-transfer-change="" data-kind={change.change_kind}>
                    {" "}
                    After it: {change.change_kind.replace("_", " ")}, {change.what_changed}.
                  </span>
                ))}
              </li>
            );
          })}
          {overview.use_decisions.map((entry) => (
            <li key={entry.id} data-use-decision={entry.id} data-closes={entry.closes_ticket ? "yes" : "no"}>
              Field-use decision{rehearsalTag(entry.enrolment_id)} {whenLine(entry.decided_on, entry.started_clock, entry.ended_clock)}: {entry.decision.replace("_", " ")}. {entry.closes_ticket_because}.
            </li>
          ))}
          {overview.destination_proofs.map((entry) => (
            <li key={entry.id} data-proof={entry.id} data-outcome={entry.outcome}>
              {entry.destination.replace("_", " ")}: {entry.outcome.replace("_", " ")}{rehearsalTag(entry.enrolment_id)}
              {entry.support_kind ? ` (${entry.support_kind.replace("_", " ")})` : ""}
              {entry.amount_minor ? ` ${entry.currency} ${entry.amount_minor} minor units` : ""}
              {" "}on {whenLine(entry.observed_on, entry.started_clock, entry.ended_clock)}
            </li>
          ))}
        </ul>
        <p className="small muted">
          First-day and return sessions, field-use decisions and destination proofs are recorded in the "First day, return,
          use, proof" tab; this list is what the notebook holds.
        </p>
      </section>

      <ul id="field-claim-limits" className="log-list">
        {report.claim_limits.map((limit) => (
          <li key={limit} className="small muted">
            {limit}
          </li>
        ))}
      </ul>
    </div>
  );
}
