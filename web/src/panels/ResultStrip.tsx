import { formatMinutes, formatMoney, statusLabel } from "../domain/format";
import type { Metric } from "../domain/packs/manifest";
import { type Projection } from "../domain/project";
import { stripModel, type SaveStateLike, type StripModel } from "../domain/resultStrip";
import type { Route } from "../state/blueprint";

/**
 * The period and the run status, under the numbers (UX-02 / W4a.3). The period
 * is the demand card's own observation period; a case that names none reads
 * "not recorded". The run status carries the saved revision, so a number on
 * screen can be tied to the revision it came from, or is marked a draft.
 */
export function StripMeta({ model }: { model: StripModel }) {
  return (
    <p className="scorebar__meta" id="strip-meta">
      <span id="strip-period" data-recorded={model.period ? "true" : "false"}>
        Period: {model.period ?? "not recorded"}
      </span>
      <span id="strip-run-status" data-run={model.runStatus.kind} data-rev={model.runStatus.rev ?? ""}>
        {model.runStatus.text}
      </span>
    </p>
  );
}

/**
 * Occupied minutes has no other line of its own: `#feasible-units` counts
 * served cases, not minutes. Throughput already reads "N released/served" on
 * that same line and contribution reads `#contribution`, so repeating them here
 * would print the same number twice under two different nouns.
 */
export function MetricValue({ model, masked }: { model: StripModel; masked: boolean }) {
  if (model.metric !== "occupied_time") return null;
  return (
    <strong id="metric-value" data-bound={model.bound}>
      {masked ? "•••" : model.valueWithUnit}
    </strong>
  );
}

export function ScoreBar({
  projection,
  route,
  requestedUnits,
  unitLabel,
  masked,
  promisedDays,
  buyerMaxDays,
  hasFixedCosts,
  driver,
  mainMetric = null,
  period = null,
  saveState = "idle",
  rev = 0,
}: {
  projection: Projection;
  route: Route;
  requestedUnits: number;
  unitLabel: string;
  masked: boolean;
  promisedDays: number | null;
  buyerMaxDays: number | null;
  hasFixedCosts: boolean;
  driver: string;
  /** The pack's main metric; null for a hand-built board, which leads with contribution. */
  mainMetric?: Metric | null;
  /** The demand card's observation period. */
  period?: string | null;
  saveState?: SaveStateLike;
  rev?: number;
}) {
  const result = projection.result;
  const model = stripModel({
    mainMetric,
    projection,
    saveState,
    rev,
    period,
    fixedCosts: hasFixedCosts,
  });
  if (!result) {
    const needsWire = projection.diagnostics.some((diagnostic) => diagnostic.code === "topology");
    return (
      <section
        className="scorebar scorebar--error"
        id="score-error"
        aria-label="Weekly result"
        data-metric={model.metric}
      >
        <strong>No result yet.</strong>{" "}
        {projection.diagnostics.map((diagnostic) => diagnostic.message).join(" ")}
        {needsWire && (
          <span id="route-hint">
            {" "}
            Connect volume in: the route needs one unbroken demand → process → economics wire.
          </span>
        )}
        <StripMeta model={model} />
      </section>
    );
  }

  const pool = result.requested.pools[0];
  const usedOf = (candidate: { usedTicks?: string | null; minimumTicks?: string | null }) =>
    Number(candidate.usedTicks ?? candidate.minimumTicks ?? "0") / 10_000;
  const stateOfPool = (candidate: {
    state: string;
    usedTicks?: string | null;
    minimumTicks?: string | null;
    availableSeconds: number | null;
  }) => {
    const used = usedOf(candidate);
    const available = candidate.availableSeconds ?? 0;
    if (candidate.availableSeconds === null) return "unknown";
    if (available === 0 && used === 0) return "Idle";
    if (available === 0 && used > 0) return "No capacity";
    return candidate.state;
  };
  const blockedPools = result.requested.pools.filter((candidate) => candidate.state === "blocked");
  const nearest = [...result.requested.pools]
    .filter((candidate) => (candidate.availableSeconds ?? 0) > 0)
    .sort((left, right) => {
      const leftRatio = usedOf(left) / (left.availableSeconds ?? 1);
      const rightRatio = usedOf(right) / (right.availableSeconds ?? 1);
      return rightRatio - leftRatio;
    })[0];
  const binding = blockedPools.length
    ? blockedPools.map((candidate) => candidate.id).join(" + ")
    : nearest
      ? `${nearest.id} (nearest, ${Math.round((usedOf(nearest) / (nearest.availableSeconds ?? 1)) * 100)}% used)`
      : "none";
  const contributors = (projection.scenario?.steps ?? [])
    .map((step) => {
      const batches = Math.ceil(requestedUnits / Math.max(1, step.batchSize ?? 1));
      const seconds =
        batches * (step.setupSeconds ?? 0) + requestedUnits * (step.activeSeconds ?? 0);
      return { resourceId: step.resourceId, minutes: Math.round(seconds / 60) };
    })
    .sort((left, right) => right.minutes - left.minutes)
    .slice(0, 4)
    .map((entry) => `${entry.resourceId} ${entry.minutes} min`)
    .join(", ");
  const availableMinutes =
    typeof pool?.availableSeconds === "number"
      ? formatMinutes(pool.availableSeconds * 10_000)
      : "unknown";
  const usedMinutes = formatMinutes(pool?.usedTicks);
  const feasible = result.feasible;
  const gateFailed = result.requested.failedGates.includes("delivery_window");
  const explanation = gateFailed
    ? `The ${promisedDays ?? "?"}-day promise misses the buyer's ${buyerMaxDays ?? "?"}-day deadline; the engine serves 0.`
    : result.requested.status === "blocked"
      ? `At ${requestedUnits} ${unitLabel} this route asks for ${usedMinutes} minutes against ${availableMinutes}; the engine serves ${feasible?.units ?? 0}.`
      : result.requested.status === "unknown"
        ? "A gate or time input is unknown; no feasible quantity is guessed."
        : `The requested load fits in ${availableMinutes} minutes.`;

  return (
    <section className="scorebar" aria-label="Weekly result" data-metric={model.metric}>
      <div className="scorebar__cell">
        <span className="scorebar__label">Requested</span>
        <strong id="requested-load">
          {masked ? "•••" : `${requestedUnits} ${unitLabel} · ${usedMinutes} of ${availableMinutes} min`}
        </strong>
        {/* The badge class colours the answer, so a masked strip must drop it too. */}
        <span
          id="requested-state"
          className={masked ? "badge" : `badge badge--${result.requested.status}`}
        >
          {masked ? "•••" : statusLabel(result.requested.status)}
        </span>
      </div>
      <div className="scorebar__cell">
        <span className="scorebar__label" id="strip-headline">
          {model.headline}
        </span>
        <MetricValue model={model} masked={masked} />
        <strong id="feasible-units">
          {masked ? "•••" : feasible ? `${feasible.units} served` : "unknown"}
        </strong>
        <span id="contribution">
          {masked ? "•••" : formatMoney(feasible?.profitCents ?? null, result.currency)}
        </span>
      </div>
      <div className="scorebar__cell scorebar__cell--note">
        <span className="scorebar__label">{route === "pooled" ? "Pooled route" : "Individual route"}</span>
        <span id="result-note">{masked ? "Predict before revealing the result." : explanation}</span>
        <span id="bottleneck" className="small">
          Binding: {masked ? "hidden" : binding}
        </span>
        <span id="decision-driver" className="small muted">
          {masked ? "hidden" : driver}
        </span>
      </div>
      <table className="pool-table" id="pool-table" aria-label="Resource pools">
        <thead>
          <tr>
            <th scope="col">Pool</th>
            <th scope="col">State</th>
            <th scope="col">Used / available</th>
          </tr>
        </thead>
        <tbody>
          {result.requested.pools.map((candidate) => (
            <tr key={candidate.id} data-pool={candidate.id}>
              <td>{candidate.id}</td>
              <td>{masked ? "hidden" : stateOfPool(candidate)}</td>
              <td>
                {masked
                  ? "•••"
                  : `${formatMinutes(candidate.usedTicks ?? candidate.minimumTicks)} / ${
                      candidate.availableSeconds === null
                        ? "unknown"
                        : formatMinutes(candidate.availableSeconds * 10_000)
                    } min`}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
      <StripMeta model={model} />
      <p id="pool-contributors" className="small muted">
        Contributors: {masked ? "hidden" : contributors || "no requested load"}
      </p>
      {!masked && projection.diagnostics.length > 0 && (
        <ul className="scorebar__diagnostics">
          {projection.diagnostics.map((diagnostic) => (
            <li key={`${diagnostic.code}-${diagnostic.message}`}>{diagnostic.message}</li>
          ))}
        </ul>
      )}
    </section>
  );
}
