import { useEffect, useMemo, useRef, useState } from "react";
import { api, type DecisionRun } from "../api/client";
import {
  compareSides,
  dominance,
  sensitivity,
  sideOf,
  type CompareResult,
  type CompareSide,
  type Dominance,
} from "../domain/compare";
import { branchCurrency } from "../domain/format";
import { historicalRunView, policyDigestsSweep, verificationLabel } from "../domain/historicalRun";
import { routedCaseCounts } from "../domain/routedProjection";
import {
  ROUTED_ENGINE_VERSION,
  engineForBoard,
  evaluateRoutedRun,
  type RoutedRunOutput,
} from "../domain/routedRun";
import { comparisonSweep, sweepCoverageLine, sweepRecord, sweepSummary } from "../domain/sweep";
import { fromGraphPayload } from "../domain/snapshot";
import { useBlueprint } from "../state/blueprint";

function newRequestKey(): string {
  const random =
    typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
      ? crypto.randomUUID()
      : `${Date.now()}-${Math.random().toString(16).slice(2)}`;
  return `run-${random}`.slice(0, 64);
}

/**
 * Two saved branches are compared only on the same cohort, currency,
 * perspective and mandatory deadline. When those differ the table still shows
 * both conditions, but the delta column is empty and the reason is named.
 */
export function ComparePanel({ onClose }: { onClose: () => void }) {
  const branches = useBlueprint((state) => state.branches);
  const sources = useBlueprint((state) => state.sources);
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
  const [frozenStatus, setFrozenStatus] = useState<string | null>(null);
  const [frozenStale, setFrozenStale] = useState<string | null>(null);
  const [freezeError, setFreezeError] = useState<string | null>(null);
  const [freezing, setFreezing] = useState(false);
  const [recomputed, setRecomputed] = useState<string | null>(null);
  const [reloadToken, setReloadToken] = useState(0);
  const [runs, setRuns] = useState<DecisionRun[]>([]);
  const [replayError, setReplayError] = useState<string | null>(null);
  // D-23: a recorded run opened read-only. It is rebuilt from the stored record
  // alone, so no edit made since can change what it shows.
  const [openRunId, setOpenRunId] = useState<string | null>(null);
  // One retry key per displayed comparison: a timeout after the server committed
  // must return that run on retry, not freeze a second one.
  const requestKey = useRef<{ fingerprint: string; key: string } | null>(null);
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

  const loadRuns = async () => {
    if (!blueprintId) return;
    try {
      const listing = await api.listDecisionRuns(blueprintId);
      setRuns(listing.items);
    } catch {
      // The list is evidence, not the comparison; a read failure must not hide
      // the current screen.
    }
  };

  useEffect(() => {
    void loadRuns();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [blueprintId]);

  const replayRun = async (runId: string) => {
    setReplayError(null);
    try {
      const updated = await api.replayDecisionRun(runId);
      setRuns((current) => current.map((run) => (run.id === updated.id ? updated : run)));
    } catch (problem) {
      setReplayError(problem instanceof Error ? problem.message : "The replay did not run.");
    }
  };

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
  }, [leftId, branchId, branches, nodes, edges, requestedUnits, reloadToken]);

  const historical = (() => {
    const run = openRunId ? runs.find((entry) => entry.id === openRunId) : undefined;
    return run ? historicalRunView(run) : null;
  })();
  const current = sideOf({ name: branchName, nodes, edges, requestedUnits });
  // Version dispatch (D-01): a board with a split is a routed week and freezes
  // under routed-week/1; every other board keeps the serial engine. The panel and
  // the replay runner call the same evaluator for the chosen engine.
  const engine = engineForBoard(nodes);
  const routedMode = engine === ROUTED_ENGINE_VERSION;
  // The routed evaluation runs the solver across every exception count, so it is
  // memoised on the two boards instead of repeated on each render.
  const routedRun = useMemo<RoutedRunOutput | null>(
    () =>
      routedMode && left
        ? evaluateRoutedRun({
            baseline: { name: left.name, nodes: left.nodes, edges: left.edges },
            candidate: { name: branchName, nodes, edges },
          })
        : null,
    [routedMode, left, branchName, nodes, edges],
  );
  const comparison: CompareResult | null = left
    ? routedRun
      ? {
          // The node/field diff does not depend on the engine; the numbers do. The
          // eligibility below is the routed run's, which runs the SAME
          // `compareEligibility` (every contract term, not only currency and volume)
          // with the routed compiler standing in for the serial projection that
          // cannot read a split; it replaces the serial answer, never weakens it (R1-1).
          ...compareSides(left, current),
          rows: routedRun.rows,
          comparable: routedRun.comparable,
          reasons: routedRun.reasons,
        }
      : compareSides(left, current)
    : null;
  const verdict: Dominance | null = left
    ? routedRun
      ? {
          verdict: routedRun.verdict,
          dominates: routedRun.verdict === "left" || routedRun.verdict === "right",
          basis: [],
          missing: routedRun.comparable ? [] : routedRun.reasons,
          reason: routedRun.verdict_reason,
        }
      : dominance(left, current)
    : null;
  // One sweep, shown on screen and recorded with the run, so the readable limits
  // and the frozen evidence cannot disagree. A routed week's reversal comes from
  // the solver (`routedRun.verdict_reason`), not from the serial volume sweep.
  const sweep = left && !routedMode
    ? comparisonSweep(
        { name: left.name, nodes: left.nodes, edges: left.edges, requestedUnits },
        { name: current.name, nodes: current.nodes, edges: current.edges, requestedUnits },
        requestedUnits,
      )
    : null;

  /**
   * A published comparison is frozen: both revisions, the metric, the engine
   * version and the output are stored once, so a later edit shows this run as
   * historical instead of silently rewriting it.
   */
  const freeze = async () => {
    if (!blueprintId || !left || !leftId || !comparison || !verdict) return;
    setFreezing(true);
    setFreezeError(null);
    setRecomputed(null);
    // A new attempt never leaves the last run's banner on screen: if this one
    // fails or is withheld, the old "Frozen run" line would read as its result.
    setFrozen(null);
    setFrozenStatus(null);
    try {
      await useBlueprint.getState().flushSave();
      const state = useBlueprint.getState();
      // Read the stored baseline fresh: the branch metadata this panel loaded can
      // be older than the row another tab just saved. When the compared branch is
      // also the current one, the same fresh revision must serve both sides.
      const baselineNow = await api.readBranch(leftId);
      const candidateRev = leftId === state.branchId ? baselineNow.rev : state.rev;
      // Handbook 4: the run keeps its own contract, case set and evidence
      // manifest, so a later edit shows this run as historical instead of
      // silently rewriting what it was evaluated on.
      // The server resolves the graph-derived terms itself and refuses a
      // disagreement (422 contract_mismatch / case_set_mismatch); what is sent
      // here is what the screen showed, so the two can be compared.
      // A routed board that does not compile still records its class counts (the
      // server resolves them from the split); `[requestedUnits]` is the serial case
      // set and is sent only when the split carries no whole counts at all.
      const routedCounts = routedMode ? routedCaseCounts(nodes) : null;
      const caseSet = routedCounts ? [...routedCounts] : [requestedUnits];
      const contract = {
        metric: runMetric,
        // The branch contract owns the currency, as the server resolves it.
        currency: branchCurrency(nodes),
        perspective: current.perspective,
        buyer_max_days: current.buyerMaxDays,
        cohort: current.cohort,
        unit_of_work: current.unitOfWork,
        period: current.period,
        quality_floor: current.qualityFloor,
        requested_units: requestedUnits,
        comparable: comparison.comparable,
        reasons: comparison.reasons,
      };
      // The manifest is part of the fingerprint, so it names the source VERSION
      // and the bound span, not only the evidence card: a source re-version
      // changes what the comparison was evaluated against.
      const evidenceManifest = nodes
        .filter((node) => node.data.family === "evidence")
        .map((node) => {
          const source = sources.find((entry) => entry.id === node.data.sourceId);
          return {
            id: node.id,
            review: node.data.review ?? "assumed",
            claim_id: node.data.claimId ?? null,
            source_id: node.data.sourceId ?? null,
            source_version: source?.version ?? null,
            source_sha256: source?.sha256 ?? null,
            start: node.data.sourceStart ?? null,
            end: node.data.sourceEnd ?? null,
          };
        });

      // 1. Resolve the exact pair the server will freeze. A preview rejects a
      //    branch that moved since this panel loaded.
      const preview = await api.previewDecisionRun(blueprintId, {
        baseline_branch_id: leftId,
        baseline_rev: baselineNow.rev,
        candidate_branch_id: state.branchId ?? "",
        candidate_rev: candidateRev,
        metric: runMetric,
        engine_version: engine,
        contract,
        evidence_manifest: evidenceManifest,
        case_set: caseSet,
      });

      // 2. Read the numbers from those canonical snapshots, not from a render
      //    that may predate the save.
      const leftGraph = fromGraphPayload(preview.baseline.graph);
      const rightGraph = fromGraphPayload(preview.candidate.graph);
      const freshLeft = sideOf({
        name: left.name,
        nodes: leftGraph.nodes,
        edges: leftGraph.edges,
        requestedUnits: leftGraph.requestedUnits,
      });
      const freshRight = sideOf({
        name: state.branchName,
        nodes: rightGraph.nodes,
        edges: rightGraph.edges,
        requestedUnits: rightGraph.requestedUnits,
      });
      // Serial: rows and verdict. Routed: the whole routed output (rows, ledgers,
      // eligibility, diagnostics), because those are what the verified digest covers.
      const freshRouted: RoutedRunOutput | null = routedMode
        ? evaluateRoutedRun({
            baseline: { name: left.name, nodes: leftGraph.nodes, edges: leftGraph.edges },
            candidate: { name: state.branchName, nodes: rightGraph.nodes, edges: rightGraph.edges },
          })
        : null;
      const freshComparison = compareSides(freshLeft, freshRight);
      const freshVerdict = dominance(freshLeft, freshRight);
      // R2-1: the sweep is recorded with the run and digested by the replay, so
      // it is part of "what was displayed" and is compared like the rows.
      const freshSweep = routedMode
        ? null
        : comparisonSweep(
            {
              name: freshLeft.name,
              nodes: leftGraph.nodes,
              edges: leftGraph.edges,
              requestedUnits: rightGraph.requestedUnits,
            },
            {
              name: freshRight.name,
              nodes: rightGraph.nodes,
              edges: rightGraph.edges,
              requestedUnits: rightGraph.requestedUnits,
            },
            rightGraph.requestedUnits,
          );
      const displayedDiffers = freshRouted
        ? JSON.stringify(routedRun) !== JSON.stringify(freshRouted)
        : JSON.stringify(comparison.rows) !== JSON.stringify(freshComparison.rows) ||
          verdict.verdict !== freshVerdict.verdict ||
          JSON.stringify(sweep ? sweepRecord(sweep) : null) !==
            JSON.stringify(freshSweep ? sweepRecord(freshSweep) : null);
      if (displayedDiffers) {
        setLeft(freshLeft);
        setRecomputed(
          "The saved branches differ from the comparison this panel showed. It now shows the " +
            "saved revisions; check the result and freeze again to record it.",
        );
        return;
      }

      // 3. Freeze exactly what is displayed, with the fingerprint the preview
      //    returned. The server recomputes it and refuses a mismatch.
      const key =
        requestKey.current?.fingerprint === preview.input_fingerprint
          ? requestKey.current.key
          : newRequestKey();
      // Set it before the call: if the response is lost, the retry reuses it.
      requestKey.current = { fingerprint: preview.input_fingerprint, key };
      const run = await api.createDecisionRun(blueprintId, {
        baseline_branch_id: preview.baseline.branch_id,
        baseline_rev: preview.baseline.rev,
        candidate_branch_id: preview.candidate.branch_id,
        candidate_rev: preview.candidate.rev,
        metric: runMetric,
        engine_version: engine,
        contract,
        case_set: caseSet,
        evidence_manifest: evidenceManifest,
        expected_input_fingerprint: preview.input_fingerprint,
        expected_policy_version: preview.policy_version,
        request_key: key,
        output: {
          baseline: { name: left.name, rev: preview.baseline.rev },
          candidate: { name: state.branchName, rev: preview.candidate.rev },
          ...(freshRouted ?? {
            comparable: freshComparison.comparable,
            reasons: freshComparison.reasons,
            verdict: freshVerdict.verdict,
            verdict_reason: freshVerdict.reason,
            rows: freshComparison.rows,
            currency: freshRight.currency,
            requested_units: rightGraph.requestedUnits,
          }),
          input_fingerprint: preview.input_fingerprint,
          // The readable limits travel with the frozen comparison, so the screen
          // and the recorded evidence cannot report different coverage.
          sweep: sweep ? sweepRecord(sweep) : null,
        },
      });
      setFrozen(run.id);
      setFrozenStatus(run.verification_status ?? "historical_unverified");
      setFrozenStale(run.verification?.stale_check ?? null);
      void loadRuns();
    } catch (problem) {
      const message = problem instanceof Error ? problem.message : "The run did not freeze.";
      setFreezeError(message);
      if (/revision|Recompute/i.test(message)) {
        setRecomputed(
          "The branches moved while this panel was open; reloading the saved revisions. " +
            "Freeze again when the comparison is stable.",
        );
        setReloadToken((token) => token + 1);
      }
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
                  Frozen run {frozen} ·{" "}
                  {frozenStatus === "mismatch"
                    ? `MISMATCH: the replay disagreed, recompute${frozenStale === "unchecked" ? " · stale check skipped" : ""}`
                    : verificationLabel(frozenStatus, frozenStale)}. A later edit will show it as historical.
                </span>
              )}
            </div>
            {freezeError && (
              <p id="decision-run-error" role="alert" className="error-text">
                {freezeError}
              </p>
            )}
            {recomputed && (
              <p id="compare-recomputed" className="banner" role="status">
                {recomputed}
              </p>
            )}
            <section id="frozen-runs" aria-label="Frozen runs">
              <h3>Frozen runs</h3>
              {historical && (
                <article
                  id="historical-run"
                  aria-label="Historical run"
                  data-run-view={historical.runId}
                  className="banner"
                >
                  <h4>
                    {historical.heading} · {historical.revisionPair}
                  </h4>
                  <p className="small" id="historical-status">
                    <strong>{historical.verification.label}</strong>
                    {historical.verification.reason ? ` (${historical.verification.reason})` : ""}
                    {historical.verification.digestsAgree === null
                      ? ""
                      : historical.verification.digestsAgree
                        ? " · output and replay digests agree"
                        : " · output and replay digests differ"}
                  </p>
                  <p className="small muted" id="historical-notice">
                    {historical.notice}
                    {historical.recordedAt ? ` Recorded ${historical.recordedAt}.` : ""}
                  </p>
                  <p className="small muted" id="historical-versions">
                    Engine {historical.engineVersion} · policy {historical.policyVersion ?? "not recorded"} ·
                    metric {historical.metric}
                  </p>
                  {historical.verdictReason && (
                    <p className="small" id="historical-verdict">
                      {historical.verdictReason}
                    </p>
                  )}
                  {!historical.comparable && (
                    <p className="small" id="historical-incomparable">
                      <strong>No headline delta.</strong> {historical.reasons.join(" ")}
                    </p>
                  )}
                  <table className="compare-table" id="historical-rows">
                    <thead>
                      <tr>
                        <th scope="col">Measure</th>
                        <th scope="col">{historical.baselineName} (rev {historical.baselineRev})</th>
                        <th scope="col">{historical.candidateName} (rev {historical.candidateRev})</th>
                        <th scope="col">Delta</th>
                      </tr>
                    </thead>
                    <tbody>
                      {historical.rows.map((row) => (
                        <tr key={row.label} data-historical-row={row.label}>
                          <th scope="row">{row.label}</th>
                          <td>{row.left}</td>
                          <td>{row.right}</td>
                          <td>{historical.comparable && row.delta !== null ? row.delta : "—"}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                  {historical.sweep && (
                    <div id="historical-sweep" data-sweep-provenance={historical.sweep.provenance}>
                      <p className="small muted" id="historical-sweep-provenance">
                        {historical.sweep.provenanceLabel}
                      </p>
                      {historical.sweep.summary && <p className="small">{historical.sweep.summary}</p>}
                      {historical.sweep.coverage && (
                        <p className="small muted" id="historical-coverage">
                          {historical.sweep.coverage}
                        </p>
                      )}
                      {historical.sweep.limits.length > 0 && (
                        <ul className="small muted" aria-label="Recorded sweep limits">
                          {historical.sweep.limits.map((limit) => (
                            <li key={limit}>{limit}</li>
                          ))}
                        </ul>
                      )}
                    </div>
                  )}
                  {historical.missing.map((note) => (
                    <p key={note} className="small muted">
                      {note}
                    </p>
                  ))}
                  <button
                    id="close-historical-run"
                    type="button"
                    className="quiet small"
                    onClick={() => setOpenRunId(null)}
                  >
                    Close recorded run
                  </button>
                </article>
              )}
              {runs.length === 0 ? (
                <p className="small muted">No run is frozen on this notebook yet.</p>
              ) : (
                <ul className="small">
                  {runs.slice(0, 5).map((run) => {
                    const rows = Array.isArray(run.output?.rows)
                      ? (run.output.rows as Array<{ label: string; left: string; right: string }>)
                      : [];
                    const served = rows.find(
                      (row) => row.label === "Served units" || row.label === "Released cases",
                    );
                    const status = run.verification_status ?? "historical_unverified";
                    return (
                      <li key={run.id} data-run={run.id}>
                        <span>
                          {run.baseline_rev} → {run.candidate_rev} ·{" "}
                          {verificationLabel(status, run.verification?.stale_check)}
                          {served
                            ? ` · ${served.left} vs ${served.right} ${served.label === "Released cases" ? "released" : "served"}`
                            : ""}
                        </span>{" "}
                        <button
                          id={`open-${run.id}`}
                          type="button"
                          className="quiet small"
                          aria-pressed={openRunId === run.id}
                          onClick={() => setOpenRunId(openRunId === run.id ? null : run.id)}
                        >
                          {openRunId === run.id ? "Hide" : "Open"}
                        </button>{" "}
                        <button
                          id={`replay-${run.id}`}
                          type="button"
                          className="quiet small"
                          onClick={() => void replayRun(run.id)}
                        >
                          Replay
                        </button>
                        {run.recheck?.outcome === "frozen_under_earlier_runner" && (
                          <p className="small muted" data-recheck="frozen_under_earlier_runner">
                            Frozen under an earlier replay runner ({run.recheck.recorded_runner ?? "unknown"}
                            ); the current runner differs only in {run.recheck.differing_keys.join(", ")}.
                            The recorded status is kept; this is not a mismatch.
                          </p>
                        )}
                        <details>
                          <summary>Recorded comparison</summary>
                          {run.output?.sweep ? (
                            <p className="small muted">
                              {status === "verified" &&
                              run.engine_version === "serial-week/1" &&
                              policyDigestsSweep(run.policy_version)
                                ? "Sweep recomputed by the local replay."
                                : "Sweep recorded, not replayed."}
                            </p>
                          ) : null}
                          <ul>
                            {rows.map((row) => (
                              <li key={row.label}>
                                {row.label}: {row.left} vs {row.right}
                              </li>
                            ))}
                          </ul>
                          {typeof (run.output?.sweep as { summary?: string } | null)?.summary ===
                            "string" && (
                            <p>
                              {
                                (run.output.sweep as { summary: string; limits?: string[] })
                                  .summary
                              }
                            </p>
                          )}
                          {Array.isArray(
                            (run.output?.sweep as { limits?: string[] } | null)?.limits,
                          ) && (
                            <ul>
                              {(
                                (run.output.sweep as { limits: string[] }).limits
                              ).map((limit) => (
                                <li key={limit}>{limit}</li>
                              ))}
                            </ul>
                          )}
                        </details>
                      </li>
                    );
                  })}
                </ul>
              )}
              {replayError && (
                <p id="replay-error" role="alert" className="error-text">
                  {replayError}
                </p>
              )}
            </section>

            {sweep && (
                <section id="sweep-block" aria-label="Sensitivity sweep">
                  <h3>Where the decision changes</h3>
                  <p className="small" id="sweep-summary" role="status" aria-live="polite">
                    {sweepSummary(sweep)}
                  </p>
                  <p className="small muted" id="sweep-coverage">
                    {sweepCoverageLine(sweep)}
                  </p>
                  {sweep.jumps.length > 0 && (
                    <p className="small muted" id="sweep-jumps">
                      Steps:{" "}
                      {sweep.jumps
                        .slice(0, 4)
                        .map(
                          (jump) =>
                            `${jump.side} jumps at ${jump.value} (${jump.fromExact ?? jump.from} to ${jump.toExact ?? jump.to})`,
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
                            <td>{point.leftExact ?? point.left ?? "unknown"}</td>
                            <td>{point.rightExact ?? point.right ?? "unknown"}</td>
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
            )}

            {routedMode ? (
              <>
                <p className="hint" id="routed-sensitivity-note">
                  The reversal above comes from running the routed solver at every exception count at
                  this capacity, not from the serial volume samples.
                </p>
                {routedRun?.comparison && (
                  <p
                    className="hint"
                    id="routed-pinned-note"
                    data-differs={
                      routedRun.comparison.baseline_step_seconds !== null &&
                      routedRun.comparison.baseline_step_seconds !== routedRun.comparison.old_route_seconds
                        ? "true"
                        : "false"
                    }
                  >
                    {routedRun.comparison.pinned_note}
                  </p>
                )}
              </>
            ) : (
              <>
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
          </>
        )}
      </section>
    </div>
  );
}
