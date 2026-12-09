import type { RoutedSummary } from "../domain/routedSummary";

const STATUS_WORD: Record<string, string> = {
  pass: "Fits",
  blocked: "Blocked",
  unknown: "Unknown",
};

/**
 * The routed status strip (M3.4). It uses the same element ids as the serial
 * strip so a reader, a test and the export see one vocabulary: requested load,
 * released cases, contribution, the note that explains the difference, the
 * binding pool and the decision driver.
 */
export function RoutedStatus({
  summary,
  masked,
}: {
  summary: RoutedSummary;
  masked: boolean;
}) {
  return (
    <section className="scorebar" aria-label="Routed weekly result">
      <div className="scorebar__cell">
        <span className="scorebar__label">Requested mix</span>
        <strong id="requested-load">
          {masked
            ? "•••"
            : summary.standard + " standard + " + summary.exception + " exception"}
        </strong>
        <span id="requested-state" className={"badge badge--" + summary.requestedStatus}>
          {masked ? "hidden" : STATUS_WORD[summary.requestedStatus]}
        </span>
      </div>
      <div className="scorebar__cell">
        <span className="scorebar__label">Released at this mix</span>
        <strong id="feasible-units">{masked ? "•••" : summary.completed + " released"}</strong>
        <span id="contribution">{masked ? "•••" : summary.contributionText}</span>
      </div>
      <div className="scorebar__cell scorebar__cell--note">
        <span className="scorebar__label">Routed week</span>
        <span id="result-note">{masked ? "Predict before revealing the result." : summary.note}</span>
        <span id="bottleneck" className="small">
          Binding: {masked ? "hidden" : summary.bottleneck}
        </span>
        <span id="decision-driver" className="small muted">
          {masked ? "hidden" : summary.driver}
        </span>
      </div>
      <table className="pool-table" id="pool-table" aria-label="Routed pools">
        <thead>
          <tr>
            <th scope="col">Pool</th>
            <th scope="col">State</th>
            <th scope="col">Used / available</th>
          </tr>
        </thead>
        <tbody>
          {summary.pools.map((pool) => (
            <tr key={pool.id} id={"pool-row-" + pool.id}>
              <td>{pool.id}</td>
              <td>{STATUS_WORD[pool.state]}</td>
              <td>
                {pool.usedMinutes} / {pool.availableMinutes === null ? "unknown" : pool.availableMinutes} min
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </section>
  );
}
