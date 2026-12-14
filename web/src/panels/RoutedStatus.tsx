import type { RoutedSummary } from "../domain/routedSummary";
import { pinnedRouteText, type RoutedComparison } from "../domain/routedComparison";
import type { StripModel } from "../domain/resultStrip";
import { StripMeta } from "./ResultStrip";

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
  comparison,
  masked,
  model,
}: {
  summary: RoutedSummary;
  comparison: RoutedComparison | null;
  masked: boolean;
  /** The strip model for this case's main metric, period and run status. */
  model: StripModel;
}) {
  return (
    <section className="scorebar" aria-label="Routed weekly result" data-metric={model.metric}>
      <div className="scorebar__cell">
        <span className="scorebar__label">Requested mix</span>
        <strong id="requested-load">
          {masked
            ? "•••"
            : summary.standard +
              " standard + " +
              summary.exception +
              " exception" +
              ((summary.unclassified ?? 0) > 0 ? " + " + summary.unclassified + " unclassified" : "")}
        </strong>
        {/* The badge class colours the answer, so a masked strip must drop it too. */}
        <span
          id="requested-state"
          className={masked ? "badge" : "badge badge--" + summary.requestedStatus}
        >
          {masked ? "•••" : STATUS_WORD[summary.requestedStatus]}
        </span>
      </div>
      <div className="scorebar__cell">
        <span className="scorebar__label" id="strip-headline">
          {model.headline}
        </span>
        <strong id="feasible-units">
          {masked
            ? "•••"
            : (summary.completedKnown ? "" : "at least ") + summary.completed + " released"}
        </strong>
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
      {comparison && !masked && (
        <div className="scorebar__cell scorebar__cell--note" id="routed-comparison">
          <span className="scorebar__label">Old route versus routed week</span>
          <span id="comparison-old">
            Old route: {comparison.oldLedger.completedKnown ? "" : "at least "}{comparison.oldUnits} completed · {comparison.oldLedger.completedKnown ? comparison.oldMinutes : "unknown"} min on {comparison.pool}
          </span>
          <span id="comparison-new">
            Routed: {summary.completedKnown ? "" : "at least "}{comparison.newUnits} released · {summary.completedKnown ? comparison.newMinutes : "unknown"} min on {comparison.pool}
          </span>
          <span id="comparison-basis" className="small">
            {comparison.basisText}
          </span>
          <span id="comparison-pinned" className="small muted">
            {pinnedRouteText(comparison.oldRouteSeconds, comparison.pool)}
          </span>
          <span id="comparison-stopper" className="small">
            {comparison.stopper
              ? (comparison.stopper.kind === "rejected" ? "Refused by " : "Stopped by ") +
                comparison.stopper.gate + " on " + comparison.stopper.count + " case(s)."
              : "No gate stops release at this mix."}
          </span>
          <span id="comparison-reversal" className="small muted">
            {comparison.reversal}
          </span>
        </div>
      )}
      {comparison && !masked && (
        <div className="route-compare" aria-label="Old and new route at the same scale">
          <div className="route-map" id="route-map-old">
            <span className="route-map__label">Old route</span>
            <div className="route-map__row">
              <span className="route-box">Demand {summary.standard + summary.exception + (summary.unclassified ?? 0)}</span>
              <button type="button" className="route-box route-box--changed" id="map-old-step">
                One path · {summary.standard + summary.exception + (summary.unclassified ?? 0)} cases
              </button>
              <span className="route-box">Outcome</span>
            </div>
          </div>
          <div className="route-map" id="route-map-new">
            <span className="route-map__label">Routed week</span>
            <div className="route-map__row">
              <span className="route-box">Demand {summary.standard + summary.exception + (summary.unclassified ?? 0)}</span>
              <button type="button" className="route-box route-box--changed" id="map-new-split">
                Split {summary.standard}/{summary.exception}
              </button>
              <span className="route-box" id="map-new-standard" tabIndex={0}>Standard arm</span>
              <span className="route-box" id="map-new-exception" tabIndex={0}>Exception arm</span>
              {comparison.overloaded && (
                <span className="route-box route-box--changed" id={"map-new-pool-" + comparison.overloaded.pool} tabIndex={0}>
                  {comparison.overloaded.pool} {comparison.overloaded.demandMinutes}/{comparison.overloaded.availableMinutes} min
                </span>
              )}
            </div>
          </div>
          <ul id="change-list" aria-label="What changed">
            {comparison.changes.map((change) => (
              <li key={change.id}>
                <button
                  type="button"
                  onClick={() => document.getElementById(change.target)?.focus()}
                >
                  {change.text}
                </button>
              </li>
            ))}
          </ul>
        </div>
      )}
      <p id="model-boundary" className="small muted">
        Model boundary: weekly capacity is occupied minutes per week, not elapsed calendar time.
        A week that fits says the work fits inside the pool; it is not a promise about turnaround.
      </p>
      <StripMeta model={model} />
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
              <td>{masked ? "•••" : STATUS_WORD[pool.state]}</td>
              <td>
                {masked ? "•••" : `${pool.usedMinutes} / ${pool.availableMinutes === null ? "unknown" : pool.availableMinutes} min`}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </section>
  );
}
