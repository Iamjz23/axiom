import { useEffect, useState } from "react";
import { api } from "../api/client";
import { ENGINE_VERSION } from "../engine/simulate.mjs";
import {
  compareSides,
  dominance,
  sensitivity,
  sideOf,
  type CompareSide,
} from "../domain/compare";
import { sweepOf, sweepSummary } from "../domain/sweep";
import { fromGraphPayload } from "../domain/snapshot";
import { useBlueprint } from "../state/blueprint";

/**
 * Two saved branches are compared only on the same cohort, currency,
 * perspective and mandatory deadline. When those differ the table still shows
 * both conditions, but the delta column is empty and the reason is named.
 */
export function ComparePanel({ onClose }: { onClose: () => void }) {
  const branches = useBlueprint((state) => state.branches);
  const nodes = useBlueprint((state) => state.nodes);
  const edges = useBlueprint((state) => state.edges);
  const requestedUnits = useBlueprint((state) => state.requestedUnits);
  const branchId = useBlueprint((state) => state.branchId);
  const branchName = useBlueprint((state) => state.branchName);
  const saveState = useBlueprint((state) => state.saveState);
  const [leftId, setLeftId] = useState(
    () => branches.find((branch) => branch.parent_id === null)?.id ?? "",
  );
  const [left, setLeft] = useState<CompareSide | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [frozen, setFrozen] = useState<string | null>(null);
  const [freezeError, setFreezeError] = useState<string | null>(null);
  const [freezing, setFreezing] = useState(false);
  const blueprintId = useBlueprint((state) => state.blueprintId);
  const rev = useBlueprint((state) => state.rev);
  const pack = useBlueprint((state) => state.pack);
  // The frozen run records the metric the case is actually judged on.
  const runMetric =
    pack?.mainMetric.kind === "throughput"
      ? "throughput"
      : pack?.mainMetric.kind === "occupied_time"
        ? "review_minutes_released"
        : "weekly_contribution_delta";

  useEffect(() => {
    if (!leftId && branches.length > 0) {
      setLeftId(branches.find((branch) => branch.parent_id === null)?.id ?? branches[0].id);
    }
  }, [branches, leftId]);

  useEffect(() => {
    let live = true;
    const load = async () => {
      await useBlueprint.getState().flushSave();
      const target = branches.find((branch) => branch.id === leftId);
      if (!target) {
        setError("Choose a saved branch to compare against.");
        return;
      }
      if (target.id === branchId) {
        if (live) {
          setLeft(sideOf({ name: target.name, nodes, edges, requestedUnits }));
        }
        return;
      }
      const branch = await api.readBranch(target.id);
      const graph = fromGraphPayload(branch.graph);
      if (live) {
        setLeft(
          sideOf({
            name: branch.name,
            nodes: graph.nodes,
            edges: graph.edges,
            requestedUnits: graph.requestedUnits,
          }),
        );
      }
    };
    void load().catch((problem: unknown) => {
      if (live) setError(problem instanceof Error ? problem.message : "Could not load that branch.");
    });
    return () => {
      live = false;
    };
  }, [leftId, branchId, branches, nodes, edges, requestedUnits]);

  const current = sideOf({ name: branchName, nodes, edges, requestedUnits });
  const comparison = left ? compareSides(left, current) : null;
  const verdict = left ? dominance(left, current) : null;

  /**
   * A published comparison is frozen: both revisions, the metric, the engine
   * version and the output are stored once, so a later edit shows this run as
   * historical instead of silently rewriting it.
   */
  const freeze = async () => {
    if (!blueprintId || !left || !leftId || !comparison || !verdict) return;
    setFreezing(true);
    setFreezeError(null);
    try {
      await useBlueprint.getState().flushSave();
      const fresh = await api.readBranch(leftId);
      const state = useBlueprint.getState();
      const run = await api.createDecisionRun(blueprintId, {
        baseline_branch_id: leftId,
        baseline_rev: fresh.rev,
        candidate_branch_id: state.branchId ?? "",
        candidate_rev: state.rev,
        metric: runMetric,
        engine_version: ENGINE_VERSION,
        // Handbook 4: the run keeps its own contract, case set and evidence
        // manifest, so a later edit shows this run as historical instead of
        // silently rewriting what it was evaluated on.
        contract: {
          metric: runMetric,
          currency: current.currency,
          perspective: current.perspective,
          buyer_max_days: current.buyerMaxDays,
          cohort: current.cohort,
          unit_of_work: current.unitOfWork,
          period: current.period,
          quality_floor: current.qualityFloor,
          requested_units: requestedUnits,
          comparable: comparison.comparable,
          reasons: comparison.reasons,
        },
        case_set: [requestedUnits],
        evidence_manifest: nodes
          .filter((node) => node.data.family === "evidence")
          .map((node) => ({
            id: node.id,
            review: node.data.review ?? "assumed",
            claim_id: node.data.claimId ?? null,
          })),
        output: {
          baseline: { name: left.name, rev: fresh.rev },
          candidate: { name: state.branchName, rev: state.rev },
          comparable: comparison.comparable,
          reasons: comparison.reasons,
          verdict: verdict.verdict,
          verdict_reason: verdict.reason,
          rows: comparison.rows,
          currency: current.currency,
          requested_units: requestedUnits,
        },
      });
      setFrozen(run.id);
    } catch (problem) {
      setFreezeError(problem instanceof Error ? problem.message : "The run did not freeze.");
    } finally {
      setFreezing(false);
    }
  };

  return (
    <div className="drawer" role="dialog" aria-modal="true" aria-label="Compare branches" id="compare-panel">
      <header className="drawer__head">
        <h2>Compare</h2>
        <button type="button" className="quiet small" onClick={onClose}>
          Close
        </button>
      </header>
      <section className="drawer__body">
        {branches.length > 0 && (
          <label className="mini-field" htmlFor="compare-left">
            <span>Compare against</span>
            <select
              id="compare-left"
              value={leftId}
              onChange={(event) => setLeftId(event.target.value)}
            >
              {branches.map((branch) => (
                <option key={branch.id} value={branch.id}>
                  {branch.name}
                  {branch.parent_id ? " · fork" : " · baseline"}
                </option>
              ))}
            </select>
          </label>
        )}
        {error && (
          <p id="compare-error" role="alert" className="error-text">
            {error}
          </p>
        )}
        {comparison && left && (
          <>
            <p className="small muted">
              {left.name} → {current.name}. Positive delta means the fork is higher.
            </p>
            {saveState !== "saved" && saveState !== "conflict" && (
              <p id="compare-draft" className="banner" role="status">
                The current branch has unsaved edits; this comparison includes the draft.
              </p>
            )}
            {!comparison.comparable && (
              <div id="compare-warning" className="banner" role="status">
                <strong>No headline delta.</strong> {comparison.reasons.join(" ")}
              </div>
            )}
            <p id="dominance" className="small muted" data-verdict={verdict?.verdict ?? "none"}>
              <strong>
                {verdict?.verdict === "left"
                  ? "Dominance:"
                  : verdict?.verdict === "right"
                    ? "Dominance:"
                    : verdict?.verdict === "tie"
                      ? "Tie:"
                      : verdict?.verdict === "tradeoff"
                        ? "Trade-off:"
                        : "Undetermined:"}
              </strong>{" "}
              {verdict?.reason}
            </p>
            <table className="compare-table">
              <thead>
                <tr>
                  <th scope="col">Measure</th>
                  <th scope="col">{left.name}</th>
                  <th scope="col">{current.name}</th>
                  <th scope="col">Delta</th>
                </tr>
              </thead>
              <tbody>
                {comparison.rows.map((row) => (
                  <tr key={row.label} data-row={row.label}>
                    <th scope="row">{row.label}</th>
                    <td>{row.left}</td>
                    <td>{row.right}</td>
                    <td>{comparison.comparable && row.delta !== null ? row.delta : "—"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            <h3>Node changes</h3>
            <ul id="node-changes">
              {comparison.nodeChanges.map((change) => (
                <li key={`${change.nodeId}-${change.field}`}>
                  {change.title} · {change.field}: {change.left} → {change.right}
                </li>
              ))}
              {comparison.nodeChanges.length === 0 && <li className="hint">No field changed.</li>}
            </ul>
            <p className="hint">
              The comparison uses each branch&apos;s own saved inputs. A five-day pooled promise
              fails a three-day buyer deadline even when its contribution is higher.
            </p>
            <div className="row">
              <button
                id="freeze-comparison"
                type="button"
                className="button button--quiet"
                disabled={freezing || rev === undefined}
                onClick={() => void freeze()}
              >
                Freeze this comparison
              </button>
              {frozen && (
                <span id="decision-run" className="good-text">
                  Frozen run {frozen}; a later edit will show it as historical.
                </span>
              )}
            </div>
            {freezeError && (
              <p id="decision-run-error" role="alert" className="error-text">
                {freezeError}
              </p>
            )}

            {(() => {
              // Handbook 6.5 line 372: an integer sweep for one uncertain input,
              // to locate crossings and batch jumps. Three samples say whether a
              // reversal is possible; a sweep says where it happens.
              const sweep = sweepOf({
                left: {
                  name: left.name,
                  nodes: left.nodes,
                  edges: left.edges,
                  requestedUnits,
                },
                right: {
                  name: current.name,
                  nodes: current.nodes,
                  edges: current.edges,
                  requestedUnits,
                },
                sweep: { kind: "requestedUnits" },
                from: Math.max(0, requestedUnits - 10),
                to: requestedUnits + 10,
                metric: "served",
              });
              return (
                <section id="sweep-block" aria-label="Sensitivity sweep">
                  <h3>Where the decision changes</h3>
                  <p className="small" id="sweep-summary" role="status" aria-live="polite">
                    {sweepSummary(sweep)}
                  </p>
                  <p className="small muted" id="sweep-coverage">
                    Tested {sweep.from}–{sweep.to} of {sweep.requestedFrom}–{sweep.requestedTo}{" "}
                    {sweep.unit}; {sweep.usable} comparable, {sweep.unknown} unknown
                    {sweep.ineligible > 0 ? `, ${sweep.ineligible} ineligible` : ""}.
                  </p>
                  {sweep.jumps.length > 0 && (
                    <p className="small muted" id="sweep-jumps">
                      Steps:{" "}
                      {sweep.jumps
                        .slice(0, 4)
                        .map(
                          (jump) =>
                            `${jump.side} jumps at ${jump.value} (${jump.from} to ${jump.to})`,
                        )
                        .join("; ")}
                    </p>
                  )}
                  {sweep.limits.length > 0 && (
                    <ul className="small muted" id="sweep-limits" aria-label="Sweep limits">
                      {sweep.limits.map((limit) => (
                        <li key={limit}>{limit}</li>
                      ))}
                    </ul>
                  )}
                  <table className="compare-table" id="sweep-table">
                    <thead>
                      <tr>
                        <th scope="col">Requested units</th>
                        <th scope="col">{left.name}</th>
                        <th scope="col">{current.name}</th>
                        <th scope="col">Prefers</th>
                      </tr>
                    </thead>
                    <tbody>
                      {sweep.points
                        .filter(
                          (point, index, all) =>
                            index === 0 ||
                            index === all.length - 1 ||
                            point.preference !== all[index - 1].preference,
                        )
                        .map((point) => (
                          <tr key={point.value} data-at={point.value}>
                            <th scope="row">{point.value}</th>
                            <td>{point.left ?? "unknown"}</td>
                            <td>{point.right ?? "unknown"}</td>
                            <td>
                              {point.preference === "equal"
                                ? "tie"
                                : point.preference === "unknown"
                                  ? "unknown"
                                  : point.preference === "ineligible"
                                    ? "not comparable"
                                    : point.preference === "left"
                                      ? left.name
                                      : current.name}
                            </td>
                          </tr>
                        ))}
                    </tbody>
                  </table>
                </section>
              );
            })()}

            <h3>Sensitivity</h3>
            <table className="compare-table" id="sensitivity-table">
              <thead>
                <tr>
                  <th scope="col">Case</th>
                  <th scope="col">Orders</th>
                  <th scope="col">{left.name} served</th>
                  <th scope="col">{current.name} served</th>
                  <th scope="col">{left.name} contribution</th>
                  <th scope="col">{current.name} contribution</th>
                </tr>
              </thead>
              <tbody>
                {sensitivity(left, current, requestedUnits).map((row) => (
                  <tr key={row.label} data-case={row.label}>
                    <th scope="row">{row.label}</th>
                    <td>{row.units}</td>
                    <td>{row.leftServed}</td>
                    <td>{row.rightServed}</td>
                    <td>{row.leftContribution}</td>
                    <td>{row.rightContribution}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            <p className="hint">Three sampled volumes around the saved request, not probabilities.</p>
          </>
        )}
      </section>
    </div>
  );
}
