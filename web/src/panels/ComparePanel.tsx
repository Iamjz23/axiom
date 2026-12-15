import { useDeferredValue, useEffect, useMemo, useRef, useState } from "react";
import { api, ApiError, type DecisionRun } from "../api/client";
import {
  compareSides,
  dominance,
  sensitivity,
  sideOf,
  type CompareResult,
  type CompareSide,
  type Dominance,
} from "../domain/compare";
import { buildEvidenceManifest } from "../domain/evidenceManifest";
import {
  evidenceRefusal,
  findQuoteSpans,
  quoteLengthRefusal,
  type QuoteSpan,
  type SourceMove,
} from "../domain/reanchor";
import { branchCurrency, pluralUnit } from "../domain/format";
import { historicalRunView, policyDigestsSweep, verificationLabel } from "../domain/historicalRun";
import { routedCaseCounts } from "../domain/routedProjection";
import {
  ROUTED_ENGINE_VERSION,
  engineForBoard,
  evaluateRoutedRun,
  type RoutedRunOutput,
} from "../domain/routedRun";
import { routedMinutesAtSameCompletionsSentence } from "../domain/routedComparison";
import { semanticDigest } from "../domain/semantic";
import {
  comparisonSweep,
  minutesAtSameCompletionsSentence,
  poolNodeId,
  sweepCoverageLine,
  sweepRecord,
  sweepSummary,
  type SweepInput,
  type SweepMetric,
  type SweepResult,
  type SweepScope,
} from "../domain/sweep";
import { fromGraphPayload, toGraphPayload, type GraphPayload } from "../domain/snapshot";
import { classifyPair, pinnedRouteBoundary, type ComparisonBoundary } from "../domain/comparisonBoundary";
import { comparisonReason } from "../domain/compare";
import { useBlueprint } from "../state/blueprint";
import {
  createSweepExecutor,
  initialSweepJobSnapshot,
  SweepJob,
  type SweepJobSnapshot,
} from "../state/jobs";
import type { SweepJobRequest } from "../workers/sweep.protocol";

type Baseline = CompareSide & { version: GraphPayload["schema_version"]; revision: number; id:string; project:string };

function scopeOf(before: GraphPayload, after: GraphPayload, comparable: boolean, pinned: boolean): ComparisonBoundary {
  const check = pinned ? pinnedRouteBoundary(before, after) : classifyPair(before, after, "local");
  return comparable || check.level==="standalone" || check.level==="unavailable"
    ? check : {level:"unavailable", reasons:["unavailable"]};
}

function completedText(ledger: NonNullable<RoutedRunOutput["ledgers"]["old_route"]>) {
  return (ledger.completedKnown ? "" : "at least ")+ledger.completed+" of "+ledger.arrived+" completed · "+
    ledger.held+" held · "+ledger.rejected+" rejected · "+ledger.deferred+" deferred · "+
    ledger.capacityUnknown+" capacity unknown";
}

function recordedLabel(routed: boolean, comparable: boolean) {
  return !comparable ? "Separate results" : routed ? "Pinned route scenario" : "Recorded model";
}

// Keep independent arithmetic but omit contract prose, roles and resource identifiers
// when the two models do not share decision terms.
const standaloneRows = new Set(["Served units", "Weekly contribution", "Operator minutes", "Open assumptions"]);

const SWEEP_UNITS_MAX = 10_000;
const SWEEP_MINUTES_MAX = 1_000_000;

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
  const [loadedLeft, setLoadedLeft] = useState<Baseline | null>(null);
  // A freeze that found the saved branches differ pins the canonical baseline it
  // actually recorded, so the panel shows that result until the pair changes.
  const [leftOverride, setLeftOverride] = useState<Baseline | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [frozen, setFrozen] = useState<string | null>(null);
  const [frozenStatus, setFrozenStatus] = useState<string | null>(null);
  const [frozenStale, setFrozenStale] = useState<string | null>(null);
  const [freezeError, setFreezeError] = useState<string | null>(null);
  const [freezing, setFreezing] = useState(false);
  const [recomputed, setRecomputed] = useState<string | null>(null);
  // The sources the server said moved under a card (409 evidence_stale), so the stale
  // cards can offer "Re-anchor to current version" instead of leaving the user stuck.
  const [staleMoves, setStaleMoves] = useState<SourceMove[]>([]);
  const [reanchorNote, setReanchorNote] = useState<Record<string, string>>({});
  const [reanchorChoice, setReanchorChoice] = useState<
    Record<string, { move: SourceMove; sourceId: string; spans: QuoteSpan[] }>
  >({});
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
  const version = useBlueprint((state) => state.graphVersion);
  const pack = useBlueprint((state) => state.pack);
  // The frozen run records the metric the case is actually judged on.
  const runMetric =
    pack?.mainMetric.kind === "throughput"
      ? "throughput"
      : pack?.mainMetric.kind === "occupied_time"
        ? "review_minutes_released"
        : "weekly_contribution_delta";

  // --- the sensitivity picker (W5c.2, D-33) --------------------------------
  const [sweepInput, setSweepInput] = useState<
    "requestedUnits" | "availableMinutes" | "activeMinutes"
  >("requestedUnits");
  const [sweepScope, setSweepScope] = useState<SweepScope>("both");
  const [sweepObjective, setSweepObjective] = useState<SweepMetric>("served");
  const [sweepPool, setSweepPool] = useState("");
  const [sweepProcess, setSweepProcess] = useState("");
  const [sweepRangeMin, setSweepRangeMin] = useState(() => String(Math.max(0, requestedUnits - 10)));
  const [sweepRangeMax, setSweepRangeMax] = useState(() =>
    String(Math.min(SWEEP_UNITS_MAX, requestedUnits + 10)),
  );
  const [sweepState, setSweepState] = useState<SweepJobSnapshot>(() =>
    initialSweepJobSnapshot(),
  );
  const sweepJob = useRef<SweepJob | null>(null);
  const digestRef = useRef("");
  const revisionRef = useRef<number | null>(null);
  const requestRef = useRef<SweepJobRequest | null>(null);

  const loadRuns = async () => {
    if (!blueprintId) return;
    try {
      const listing = await api.listDecisionRuns(blueprintId);
      if (useBlueprint.getState().blueprintId === blueprintId)
        setRuns(listing.items.filter(item=>item.blueprint_id===blueprintId));
    } catch {
      // The list is evidence, not the comparison; a read failure must not hide
      // the current screen.
    }
  };

  useEffect(() => {
    setOpenRunId(null);
    setRuns([]);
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
    setLeftOverride(null);
    setLoadedLeft(null);
    setError(null);
    const load = async () => {
      await useBlueprint.getState().flushSave();
      if (!live) return;
      const target = branches.find((branch) => branch.id === leftId);
      if (!target) {
        setError("Choose a saved branch to compare against.");
        return;
      }
      if (target.id === branchId) {
        // The compared baseline IS this branch: derive it from the live graph
        // below, and never flush/fetch/re-set state on every keystroke.
        if (live) setLoadedLeft(null);
        return;
      }
      const branch = await api.readBranch(target.id);
      if (branch.id !== target.id || branch.blueprint_id !== blueprintId || !Number.isSafeInteger(branch.rev))
        throw new Error("Could not verify the selected branch.");
      if (branch.graph.schema_version >= 3) throw new Error("Open the two-decision variant to trace it. This comparison supports a single decision only.");
      const graph = fromGraphPayload(branch.graph);
      if (live) {
        setLoadedLeft({
          ...sideOf({ name: branch.name, ...graph, schema_version:branch.graph.schema_version }),
          id: branch.id, project: branch.blueprint_id, version: branch.graph.schema_version, revision: branch.rev,
        });
      }
    };
    void load().catch((problem: unknown) => {
      if (live) setError(problem instanceof Error ? problem.message : "Could not load that branch.");
    });
    return () => {
      live = false;
    };
  }, [leftId, branchId, blueprintId, branches, reloadToken]);

  const leftTarget = branches.find((branch) => branch.id === leftId) ?? null;
  const leftIsCurrent = Boolean(leftTarget && leftTarget.id === branchId);
  // Comparing the branch to itself is the common exploratory case: its side is
  // the live graph, so it is derived (no save, no fetch, no effect loop).
  const liveLeft = useMemo(
    () =>
      leftIsCurrent && leftTarget
        ? { ...sideOf({ name: leftTarget.name, nodes, edges, requestedUnits, schema_version:version }),
          id:leftId, project:blueprintId, version, revision:rev }
        : null,
    [leftIsCurrent, leftTarget, nodes, edges, requestedUnits, leftId, blueprintId, version, rev],
  );
  const loaded = liveLeft ?? leftOverride ?? loadedLeft;
  const left = loaded && loaded.id===leftId && loaded.project===blueprintId && leftTarget ? loaded : null;

  const historical = (() => {
    const run = openRunId ? runs.find((entry) => entry.id === openRunId && entry.blueprint_id===blueprintId) : undefined;
    return run ? historicalRunView(run) : null;
  })();
  const current = sideOf({ name: branchName, nodes, edges, requestedUnits, schema_version:version });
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
            baseline: { name: left.name, nodes: left.nodes, edges: left.edges, schema_version:left.version },
            candidate: { name: branchName, nodes, edges, schema_version:version },
          })
        : null,
    [routedMode, left, branchName, nodes, edges, version],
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
  // A routed run evaluates a former-route pin on the candidate's cases. It
  // never substitutes that modeled pin for what the selected branch served.
  const scope = useMemo<ComparisonBoundary>(() => left && comparison ? scopeOf(
    toGraphPayload(left.nodes, left.edges, left.version), toGraphPayload(nodes, edges, version),
    comparison.comparable, routedMode && routedRun?.eligibility.baseline_kind==="serial",
  ) : {level:"unavailable", reasons:["unavailable"]},
    [left, nodes, edges, version, routedMode, routedRun, comparison?.comparable]);
  const ranked = !routedMode && scope.level==="matched" && comparison?.comparable;
  const simulated = routedMode && !!routedRun?.comparison && comparison?.comparable &&
    (scope.level==="matched" || scope.level==="scenario");
  const canRecord = !!(ranked || simulated);
  const comparableNumbers = !!(ranked || (simulated && routedRun?.comparison?.basis !== "unknown"));
  const loadedRevision = left?.revision;
  const comparisonKey = JSON.stringify([blueprintId,branchId,rev,leftId,loadedRevision,scope,engine]);
  const displayedKey = useRef(comparisonKey);
  displayedKey.current = comparisonKey;
  useEffect(()=>{ displayedKey.current = comparisonKey; return ()=>{ displayedKey.current = ""; }; }, [comparisonKey]);
  useEffect(()=>{ setFrozen(null); setFreezeError(null); }, [comparisonKey]);

  // One sweep, shown on screen and recorded with the run, so the readable limits
  // and the frozen evidence cannot disagree. A routed week's reversal comes from
  // the solver (`routedRun.verdict_reason`), not from the serial volume sweep.
  // The sweep is the expensive part (one engine evaluation per point). It is
  // deferred so a volume keystroke commits the strip first and the table catches
  // up in a lower-priority pass; the last confirmed value stays labelled with its
  // digest, and Freeze refuses until the confirmed digest is the current one.
  const deferredNodes = useDeferredValue(nodes);
  const deferredRequestedUnits = useDeferredValue(requestedUnits);
  const sweep = useMemo(() => {
    if (!left || !ranked) return null;
    return comparisonSweep(
      { name: left.name, nodes: left.nodes, edges: left.edges, requestedUnits: deferredRequestedUnits, schema_version:left.version },
      { name: branchName, nodes: deferredNodes, edges, requestedUnits: deferredRequestedUnits, schema_version:version },
      deferredRequestedUnits,
    );
  }, [left, ranked, branchName, deferredNodes, edges, deferredRequestedUnits, version]);

  // The picker's named inputs. Both sides are searched so a pool that exists on
  // only one branch is still a legal (and disclosed) target; the sweep itself
  // refuses a scope that names a side without it.
  const sweepPoolOptions = useMemo(() => {
    const options = new Map<string, string>();
    for (const node of [...(left?.nodes ?? []), ...nodes]) {
      if (node.data.family !== "constraint") continue;
      options.set(poolNodeId(node), node.data.title || poolNodeId(node));
    }
    return [...options].map(([id, label]) => ({ id, label }));
  }, [left, nodes]);
  const sweepProcessOptions = useMemo(() => {
    const options = new Map<string, string>();
    for (const node of [...(left?.nodes ?? []), ...nodes]) {
      if (node.data.family !== "process") continue;
      if (!options.has(node.id)) options.set(node.id, node.data.title || node.id);
    }
    return [...options].map(([id, label]) => ({ id, label }));
  }, [left, nodes]);
  const namedPool = sweepPoolOptions.some((option) => option.id === sweepPool)
    ? sweepPool
    : (left?.bindingPool ?? sweepPoolOptions[0]?.id ?? "");
  const namedProcess = sweepProcessOptions.some((option) => option.id === sweepProcess)
    ? sweepProcess
    : (sweepProcessOptions[0]?.id ?? "");
  // Positions, selection and annotation wires are not part of the question; the
  // semantic digest is. A result confirmed for one digest is not "current" for
  // another, which is exactly what keeps Freeze honest while the worker runs.
  const sweepDigest = useMemo(() => {
    if (!left) return "";
    return [
      comparisonKey,
      semanticDigest(left.nodes, left.edges),
      semanticDigest(nodes, edges),
    ].join("|");
  }, [left, comparisonKey, nodes, edges]);
  digestRef.current = sweepDigest;
  revisionRef.current = rev ?? null;

  const buildSweepRequest = (): SweepJobRequest | null => {
    if (!left) return null;
    const sweepInputValue: SweepInput =
      sweepInput === "requestedUnits"
        ? { kind: "requestedUnits" }
        : sweepInput === "availableMinutes"
          ? { kind: "availableMinutes", poolId: namedPool }
          : { kind: "activeMinutes", nodeId: namedProcess };
    const from = Number(sweepRangeMin);
    const to = Number(sweepRangeMax);
    return {
      left: {
        name: left.name,
        nodes: left.nodes,
        edges: left.edges,
        requestedUnits: left.requestedUnits,
      },
      right: {
        name: current.name,
        nodes: current.nodes,
        edges: current.edges,
        requestedUnits: current.requestedUnits,
      },
      sweep: sweepInputValue,
      from,
      to,
      metric: sweepObjective,
      scope: sweepScope,
      ...(sweepInput === "availableMinutes" || sweepObjective === "minutes"
        ? { poolId: namedPool }
        : {}),
    };
  };
  requestRef.current = buildSweepRequest();

  useEffect(() => {
    const executor = createSweepExecutor();
    const job = new SweepJob({
      run: executor.run,
      cancel: executor.cancel,
      currentDigest: () => digestRef.current,
      currentRevision: () => revisionRef.current,
      onChange: setSweepState,
    });
    sweepJob.current = job;
    return () => {
      job.dispose();
      executor.dispose();
      sweepJob.current = null;
    };
  }, []);

  // Keep the default range tied to the saved request. The picker can still be
  // narrowed or widened afterwards; a change of branch starts from the new
  // branch's own volume rather than the old one's.
  useEffect(() => {
    setSweepRangeMin(String(Math.max(0, requestedUnits - 10)));
    setSweepRangeMax(String(Math.min(SWEEP_UNITS_MAX, requestedUnits + 10)));
  }, [requestedUnits, leftId]);

  // A new graph, a loaded branch or a new revision supersedes the last sweep.
  // The job drops the older reply by generation, so this effect cannot race it
  // into a confirmed result for the wrong cards.
  useEffect(() => {
    if (!left || !ranked) { sweepJob.current?.cancel(); return; }
    const job = sweepJob.current;
    const request = requestRef.current;
    if (!job || !request) return;
    job.start(request, sweepDigest, rev ?? null);
  }, [left, ranked, sweepDigest, rev]);

  const runSweep = () => {
    const job = sweepJob.current;
    const request = buildSweepRequest();
    if (!job || !request) return;
    job.start(request, digestRef.current, revisionRef.current);
  };
  const cancelSweep = () => {
    sweepJob.current?.cancel();
  };
  const chooseSweepInput = (
    kind: "requestedUnits" | "availableMinutes" | "activeMinutes",
  ) => {
    setSweepInput(kind);
    if (kind === "requestedUnits") {
      setSweepRangeMin(String(Math.max(0, requestedUnits - 10)));
      setSweepRangeMax(String(Math.min(SWEEP_UNITS_MAX, requestedUnits + 10)));
      return;
    }
    const found = [...(left?.nodes ?? []), ...nodes].find((node) =>
      kind === "availableMinutes"
        ? node.data.family === "constraint" && poolNodeId(node) === namedPool
        : node.data.family === "process" && node.id === namedProcess,
    );
    const seconds =
      kind === "availableMinutes"
        ? found?.data.availableSeconds
        : found?.data.activeSeconds;
    const minutes =
      typeof seconds === "number" && Number.isFinite(seconds) ? seconds / 60 : kind === "availableMinutes" ? 60 : 10;
    setSweepRangeMin(String(Math.max(0, Math.floor(minutes) - 10)));
    setSweepRangeMax(String(Math.floor(minutes) + 10));
  };

  const sweepCurrent = ranked && sweepState.status === "confirmed" &&
    sweepState.digest === sweepDigest && sweepState.revision === (rev ?? null) &&
    sweepState.result !== null && nodes === deferredNodes && requestedUnits === deferredRequestedUnits;
  const sweepResult: SweepResult | null = sweepCurrent ? sweepState.result : null;
  const sweepRequest = sweepCurrent ? sweepState.request : null;
  const exactUnit = sweepRequest?.metric === "contribution" ? current.currency+" cents" :
    sweepRequest?.metric === "minutes" ? "ticks (1/10,000 s)" : "units served";
  const sweepDemandUnit =
    [...(left?.nodes ?? []), ...nodes].find((node) => node.data.family === "demand")?.data
      .unitLabel ?? "order";
  const sweepUnitLabel =
    sweepRequest?.sweep.kind === "requestedUnits"
      ? pluralUnit(sweepDemandUnit)
      : "minutes";
  const sweepPoolLabel =
    sweepPoolOptions.find((option) => option.id === sweepRequest?.poolId)?.label ??
    (sweepRequest?.poolId || "reviewer");
  const sweepSentence =
    sweepRequest?.metric === "minutes" && sweepResult
      ? minutesAtSameCompletionsSentence(sweepResult, sweepPoolLabel, sweepUnitLabel)
      : null;
  const sweepStatusText =
    sweepState.status === "running"
      ? "running…"
      : sweepState.status === "confirmed"
        ? `confirmed at revision ${sweepState.revision ?? "unknown"}`
        : sweepState.status === "stale"
          ? "stale: the graph changed while it ran"
          : sweepState.status === "cancelled"
            ? "cancelled"
            : sweepState.status === "error"
              ? `failed: ${sweepState.error ?? "unknown error"}`
              : "no sweep has run";
  const sweepRangeMaxBound =
    sweepInput === "requestedUnits" ? SWEEP_UNITS_MAX : SWEEP_MINUTES_MAX;
  const routedSentence =
    routedRun?.comparison
      ? routedMinutesAtSameCompletionsSentence(
          routedRun.comparison.sweep.map((row) => ({
            exceptions: row.exceptions,
            releasedMinutes: row.released_minutes,
          })),
          routedRun.comparison.pool,
        )
      : null;

  /**
   * A published comparison is frozen: both revisions, the metric, the engine
   * version and the output are stored once, so a later edit shows this run as
   * historical instead of silently rewriting it.
   */
  const freeze = async () => {
    if (!blueprintId || !left || !leftId || !comparison || !verdict || !canRecord || freezing ||
        (!routedMode && !sweepCurrent)) return;
    const unchanged = () => {
      const now = useBlueprint.getState();
      return displayedKey.current === comparisonKey && now.blueprintId === blueprintId &&
        now.branchId === branchId && now.rev === rev && now.saveState === "saved" &&
        now.nodes === nodes && now.edges === edges && now.requestedUnits === requestedUnits;
    };
    setFreezing(true);
    setFreezeError(null);
    setRecomputed(null);
    setStaleMoves([]);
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
      if (!unchanged()) throw new Error("The revision changed. Check the comparison again.");
      const baselineNow = await api.readBranch(leftId);
      if (!unchanged() || baselineNow.id!==leftId || baselineNow.blueprint_id!==blueprintId ||
          (leftIsCurrent && baselineNow.rev!==rev))
        throw new Error("The revision changed. Reopen the latest version.");
      // A changed baseline can be numerically identical but have a different
      // decision owner. Never send the obsolete eligibility to a new snapshot.
      if (baselineNow.rev !== loadedRevision) {
        const board = fromGraphPayload(baselineNow.graph);
        setLeftOverride({ ...sideOf({name:baselineNow.name,...board,schema_version:baselineNow.graph.schema_version}),
          id:leftId, project:blueprintId, version:baselineNow.graph.schema_version, revision:baselineNow.rev });
        setRecomputed("The saved revisions differ. Check the new scope before freezing again.");
        return;
      }
      if (baselineNow.graph.schema_version >= 3) throw new Error("Two-decision variants cannot be frozen in this comparison.");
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
      // The manifest is part of the fingerprint, so it pins each evidence card and
      // the source VERSION it is bound to. The server resolves every entry against
      // its own records and refuses one that moved since this screen showed it.
      const evidenceManifest = buildEvidenceManifest(nodes, sources);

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
      if (!unchanged() || preview.baseline.branch_id !== leftId || preview.candidate.branch_id !== branchId ||
          preview.baseline.rev !== loadedRevision || preview.candidate.rev !== rev || preview.engine_version !== engine)
        throw new Error("The revision changed while checking this comparison.");
      if (preview.baseline.graph.schema_version >= 3 || preview.candidate.graph.schema_version >= 3)
        throw new Error("This run cannot evaluate a two-decision variant.");
      const leftGraph = fromGraphPayload(preview.baseline.graph);
      const rightGraph = fromGraphPayload(preview.candidate.graph);
      const freshLeft = sideOf({
        schema_version:preview.baseline.graph.schema_version,
        name: left.name,
        nodes: leftGraph.nodes,
        edges: leftGraph.edges,
        requestedUnits: leftGraph.requestedUnits,
      });
      const freshRight = sideOf({
        schema_version:preview.candidate.graph.schema_version,
        name: state.branchName,
        nodes: rightGraph.nodes,
        edges: rightGraph.edges,
        requestedUnits: rightGraph.requestedUnits,
      });
      // Serial: rows and verdict. Routed: the whole routed output (rows, ledgers,
      // eligibility, diagnostics), because those are what the verified digest covers.
      const freshRouted: RoutedRunOutput | null = routedMode
        ? evaluateRoutedRun({
            baseline: { name: left.name, nodes: leftGraph.nodes, edges: leftGraph.edges, schema_version:preview.baseline.graph.schema_version },
            candidate: { name: state.branchName, nodes: rightGraph.nodes, edges: rightGraph.edges, schema_version:preview.candidate.graph.schema_version },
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
              schema_version:preview.baseline.graph.schema_version,
              nodes: leftGraph.nodes,
              edges: leftGraph.edges,
              requestedUnits: rightGraph.requestedUnits,
            },
            {
              name: freshRight.name,
              schema_version:preview.candidate.graph.schema_version,
              nodes: rightGraph.nodes,
              edges: rightGraph.edges,
              requestedUnits: rightGraph.requestedUnits,
            },
            rightGraph.requestedUnits,
          );
      const canonical = freshRouted ?? freshComparison;
      const freshScope = scopeOf(preview.baseline.graph,preview.candidate.graph,canonical.comparable,
        freshRouted?.eligibility.baseline_kind==="serial");
      const displayedDiffers = comparison.comparable !== canonical.comparable ||
        JSON.stringify(comparison.reasons) !== JSON.stringify(canonical.reasons) ||
        JSON.stringify(scope) !== JSON.stringify(freshScope) ||
        (freshRouted
          ? JSON.stringify(routedRun) !== JSON.stringify(freshRouted)
          : JSON.stringify(comparison.rows) !== JSON.stringify(freshComparison.rows) ||
            JSON.stringify(verdict) !== JSON.stringify(freshVerdict) ||
            JSON.stringify(sweep ? sweepRecord(sweep) : null) !==
              JSON.stringify(freshSweep ? sweepRecord(freshSweep) : null));
      if (displayedDiffers) {
        setLeftOverride({ ...freshLeft, id:leftId, project:blueprintId,
          version:preview.baseline.graph.schema_version, revision:preview.baseline.rev });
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
          sweep: freshSweep ? sweepRecord(freshSweep) : null,
        },
      });
      if (!unchanged()) return;
      setFrozen(run.id);
      setFrozenStatus(run.verification_status ?? "historical_unverified");
      setFrozenStale(run.verification?.stale_check ?? null);
      void loadRuns();
    } catch (problem) {
      if (displayedKey.current !== comparisonKey) return;
      const message = problem instanceof Error ? problem.message : "The run did not freeze.";
      setFreezeError(message);
      const refusal = problem instanceof ApiError ? evidenceRefusal(problem.code, problem.body) : null;
      if (refusal) {
        // The evidence the screen showed is not what the server holds (a source
        // re-versioned, a log re-read). Nothing was frozen; reload the records so
        // the next attempt pins what is current, and say what the server found.
        setRecomputed(refusal.notice);
        void useBlueprint.getState().refreshSources();
        setStaleMoves(refusal.moves);
      } else if (/revision|Recompute/i.test(message)) {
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

  /**
   * Point a stale card at the current version of its source: find the quoted text in the new
   * version, re-locate it through the same grounding route a new claim uses, and reset the
   * review. If the quote no longer exists the card stays bound to the old version (and so
   * stale); the user is told, never silently re-bound to text that says something else.
   */
  const reanchor = async (cardId: string, move: SourceMove, chosen?: QuoteSpan) => {
    const card = useBlueprint.getState().nodes.find((node) => node.id === cardId);
    if (!card || !move.current_id) return;
    const note = (text: string) => setReanchorNote((current) => ({ ...current, [cardId]: text }));
    const clearChoice = () =>
      setReanchorChoice((current) => {
        const { [cardId]: _gone, ...rest } = current;
        return rest;
      });
    try {
      const quote = card.data.quote ?? "";
      const next = await api.readSource(move.current_id);
      const spans = findQuoteSpans(next.text, quote);
      if (spans.length === 0) {
        clearChoice();
        note(
          `The quoted text is not in version ${move.current_version} of ${move.title ?? "the source"}. ` +
            "The card stays on the old version and freezing stays refused: edit the quote or remove the card.",
        );
        return;
      }
      if (spans.length > 1 && !chosen) {
        // Never guess which copy is the passage that moved: the user chooses.
        setReanchorChoice((current) => ({
          ...current,
          [cardId]: { move, sourceId: next.id, spans },
        }));
        note(
          `The quote appears ${spans.length} times in version ${move.current_version} - choose the passage this card means.`,
        );
        return;
      }
      const limit = quoteLengthRefusal(quote);
      if (limit) {
        clearChoice();
        note(limit);
        return;
      }
      // The chosen passage, or (a single match) the whole text so the server confirms the
      // quote is unique there and an ambiguity it sees is reported.
      const range = chosen
        ? { start: chosen.start, end: chosen.end }
        : { start: 0, end: Array.from(next.text).length };
      const located = await api.locate(next.id, { ...range, quote });
      if (located.status !== "matched" || !located.span) {
        clearChoice();
        note(
          located.status === "ambiguous"
            ? "The quote appears more than once in the current version - choose the passage this card means."
            : `The quoted text could not be located in version ${move.current_version}. The card stays stale.`,
        );
        return;
      }
      clearChoice();
      useBlueprint.getState().updateNodeData(cardId, {
        sourceId: next.id,
        sourceTitle: next.title,
        sourceStart: located.span.start,
        sourceEnd: located.span.end,
        sourceSha256: located.source_sha256,
        quoteContext: located.context
          ? `${located.context.prefix}${located.context.match}${located.context.suffix}`
          : card.data.quoteContext,
        // The reader has not re-read the passage in its new setting.
        review: "unresolved",
      });
      note(`Re-anchored to version ${next.version}. Review it again, then freeze.`);
      // Other cards may still be bound to the old version of this source: keep its entry until none are (R4-3).
      const stillBound = useBlueprint
        .getState()
        .nodes.some((node) => node.id !== cardId && node.data.sourceId === move.id);
      if (!stillBound) {
        setStaleMoves((current) => current.filter((item) => item.id !== move.id));
      }
      await useBlueprint.getState().flushSave();
      await useBlueprint.getState().refreshSources();
      setRecomputed(
        "A stale card was re-anchored to the current source version. The comparison was recomputed; freeze again to record it.",
      );
      setReloadToken((token) => token + 1);
    } catch (problem) {
      note(problem instanceof Error ? problem.message : "The card could not be re-anchored.");
    }
  };

  const staleCards = nodes
    .filter((node) => node.data.family === "evidence" && node.data.sourceId)
    .map((node) => ({ node, move: staleMoves.find((item) => item.id === node.data.sourceId) }))
    .filter((entry): entry is { node: typeof entry.node; move: SourceMove } => Boolean(entry.move));
  const staleElsewhere = staleMoves.filter(
    (move) => !nodes.some((node) => node.data.sourceId === move.id),
  );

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
              disabled={freezing}
              onChange={(event) => {
                if (event.target.value === leftId) return;
                setLoadedLeft(null);
                setLeftOverride(null);
                setFrozen(null);
                setRecomputed(null);
                setStaleMoves([]);
                setLeftId(event.target.value);
              }}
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
              {left.name}{ranked ? " → " : " and "}{current.name} · revisions {loadedRevision} and {rev}.
            </p>
            {saveState !== "saved" && saveState !== "conflict" && (
              <p id="compare-draft" className="banner" role="status">
                The current branch has unsaved edits; this comparison includes the draft.
              </p>
            )}
            <div id="compare-scope" data-level={scope.level} role="status"
              className={canRecord ? "small" : "banner"}>
              {!canRecord ? <div id="compare-warning">
                <strong>{scope.level==="standalone" ? "Standalone models." : "Comparison unavailable."}</strong>{" "}
                {scope.reasons.map(comparisonReason).join(" ")} No headline delta.
              </div> : <strong>{scope.level==="scenario" ? "Pinned route scenario." : "Matched model inputs."}</strong>}
              {" "}Modeled work is not release approval or cash received.
            </div>
            {routedMode && routedRun && scope.level!=="unavailable" && (
              <div id="branch-outcomes" className="small">
                <p>{left.name}: {routedRun.ledgers.baseline
                  ? completedText(routedRun.ledgers.baseline.ledger)
                  : (left.served ?? "unknown")+" served"}.</p>
                <p>{current.name}: {routedRun.ledgers.candidate
                  ? completedText(routedRun.ledgers.candidate.ledger) : "unknown"}.</p>
              </div>
            )}
            <p id="dominance" className="small muted" data-verdict={ranked ? verdict?.verdict : "undetermined"}>
              {ranked ? <>
                <strong>{verdict?.verdict === "left" || verdict?.verdict === "right" ? "Dominance:"
                  : verdict?.verdict === "tie" ? "Tie:" : verdict?.verdict === "tradeoff" ? "Trade-off:" : "Undetermined:"}</strong>{" "}
                {verdict?.reason}
              </> : simulated
                ? "The table tests the current route against its pinned former step, not the selected branch."
                : "No dominance claim. Align the decision inputs before ranking."}
            </p>
            {simulated && routedRun?.comparison && <p className="hint" id="routed-pinned-note"
              data-differs={routedRun.comparison.baseline_step_seconds !== null &&
                routedRun.comparison.baseline_step_seconds !== routedRun.comparison.old_route_seconds}>
              {routedRun.comparison.pinned_note}
            </p>}
            {(simulated || (!routedMode && scope.level!=="unavailable")) && <table className="compare-table">
              <thead>
                <tr>
                  <th scope="col">Measure</th>
                  <th scope="col">{simulated ? "Pinned route" : left.name}</th>
                  <th scope="col">{current.name}</th>
                  <th scope="col">{simulated ? "Scenario change" : "Delta"}</th>
                </tr>
              </thead>
              <tbody>
                {comparison.rows.filter(row => canRecord || standaloneRows.has(row.label)).map((row) => (
                  <tr key={row.label} data-row={row.label}>
                    <th scope="row">{row.label==="Released cases" ? "Completed in model" : row.label}</th>
                    <td>{row.left}</td>
                    <td>{row.right}</td>
                    <td>{comparableNumbers && row.delta !== null ? row.delta : "—"}</td>
                  </tr>
                ))}
              </tbody>
            </table>}
            {canRecord && <><h3>Node changes</h3>
            <ul id="node-changes">
              {comparison.nodeChanges.map((change) => (
                <li key={`${change.nodeId}-${change.field}`}>
                  {change.title} · {change.field}: {change.left} → {change.right}
                </li>
              ))}
              {comparison.nodeChanges.length === 0 && <li className="hint">
                {scope.reasons.length ? "See the scope check above." : "No other field changes to display."}
              </li>}
            </ul></>}
            <p className="hint">
              {simulated ? "The saved branch totals above are separate from the pinned experiment."
                : canRecord ? "A higher value does not override the buyer’s deadline or approval rules."
                : "You can inspect each valid model separately. A comparison cannot be frozen in this scope."}
            </p>
            <div className="row">
              <button
                id="freeze-comparison"
                type="button"
                className="button button--quiet"
                disabled={!canRecord || freezing || saveState !== "saved" || rev === undefined || (!routedMode && !sweepCurrent)}
                title={
                  !canRecord ? "These models do not support a joint decision." : !routedMode && !sweepCurrent
                    ? "Freeze waits until a sweep confirms against the graph on screen."
                    : undefined
                }
                onClick={() => void freeze()}
              >
                {simulated ? "Freeze pinned scenario" : "Freeze this comparison"}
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
            {(staleCards.length > 0 || staleElsewhere.length > 0 || Object.keys(reanchorNote).length > 0) && (
              <section id="stale-evidence" aria-label="Evidence on an older source version">
                <h3>Evidence on an older version</h3>
                <ul>
                  {staleCards.map(({ node, move }) => (
                    <li key={node.id} data-stale-card={node.id}>
                      <span>
                        {node.data.title} is anchored to {move.title ?? "a source"} version{" "}
                        {move.pinned_version}; version {move.current_version} is current.
                      </span>{" "}
                      <button
                        type="button"
                        className="button button--quiet"
                        id={`reanchor-${node.id}`}
                        onClick={() => void reanchor(node.id, move)}
                      >
                        Re-anchor to current version
                      </button>
                    </li>
                  ))}
                </ul>
                {Object.entries(reanchorNote).map(([cardId, text]) => (
                  <p key={cardId} className="banner" role="status" data-reanchor-note={cardId}>
                    {text}
                  </p>
                ))}
                {Object.entries(reanchorChoice).map(([cardId, choice]) => (
                  <ol key={cardId} data-reanchor-choices={cardId} aria-label="Occurrences of the quote">
                    {choice.spans.map((span, position) => (
                      <li key={span.start}>
                        <span>
                          …{span.before}
                          <mark>{nodes.find((node) => node.id === cardId)?.data.quote}</mark>
                          {span.after}…
                        </span>{" "}
                        <button
                          type="button"
                          className="button button--quiet"
                          data-reanchor-pick={position}
                          onClick={() => void reanchor(cardId, choice.move, span)}
                        >
                          Use occurrence {position + 1}
                        </button>
                      </li>
                    ))}
                  </ol>
                ))}
                {staleElsewhere.length > 0 && (
                  <p className="hint">
                    {staleElsewhere.map((move) => move.title ?? move.id).join(", ")}: the stale card is
                    on the other branch of this comparison. Open that branch to re-anchor it.
                  </p>
                )}
              </section>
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
                    {historical.notice} {recordedLabel(historical.engineVersion===ROUTED_ENGINE_VERSION,historical.comparable)}.
                    Replay checks the recorded arithmetic, not a current match or release approval.
                    {historical.recordedAt ? ` Recorded ${historical.recordedAt}.` : ""}
                  </p>
                  <p className="small muted" id="historical-versions">
                    Engine {historical.engineVersion} · policy {historical.policyVersion ?? "not recorded"} ·
                    metric {historical.metric}
                  </p>
                  {historical.comparable && historical.verdictReason && historical.engineVersion!==ROUTED_ENGINE_VERSION && (
                    <p className="small" id="historical-verdict">
                      {historical.verdictReason}
                    </p>
                  )}
                  {!historical.comparable && (
                    <p className="small" id="historical-incomparable">
                      <strong>No headline delta.</strong> The recorded models did not share an eligible comparison.
                    </p>
                  )}
                  <table className="compare-table" id="historical-rows">
                    <thead>
                      <tr>
                        <th scope="col">Measure</th>
                        <th scope="col">{historical.engineVersion===ROUTED_ENGINE_VERSION
                          ? "Pinned route" : historical.baselineName+" (rev "+historical.baselineRev+")"}</th>
                        <th scope="col">{historical.candidateName} (rev {historical.candidateRev})</th>
                        <th scope="col">Delta</th>
                      </tr>
                    </thead>
                    <tbody>
                      {historical.rows.map((row) => (
                        <tr key={row.label} data-historical-row={row.label}>
                          <th scope="row">{row.label==="Released cases" ? "Completed in model" : row.label}</th>
                          <td>{row.left}</td>
                          <td>{row.right}</td>
                          <td>{historical.comparable && row.delta !== null ? row.delta : "—"}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                  {historical.sweep && historical.comparable && (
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
                          {" · "}{recordedLabel(run.engine_version===ROUTED_ENGINE_VERSION,run.output?.comparable===true)}
                          {served
                            ? ` · ${served.left} vs ${served.right} ${served.label === "Released cases" ? "released in model only" : "served"}`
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
                          {run.output?.comparable===true && typeof (run.output?.sweep as { summary?: string } | null)?.summary ===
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

            {ranked && left && (
              <section id="sweep-block" aria-label="Sensitivity sweep">
                <h3>Where the decision changes</h3>
                <div className="sweep-picker">
                  <label className="mini-field" htmlFor="sweep-input">
                    <span>Input</span>
                    <select
                      id="sweep-input"
                      value={sweepInput}
                      onChange={(event) =>
                        chooseSweepInput(
                          event.target.value as
                            | "requestedUnits"
                            | "availableMinutes"
                            | "activeMinutes",
                        )
                      }
                    >
                      <option value="requestedUnits">Requested volume</option>
                      <option value="availableMinutes">Pool available minutes</option>
                      <option value="activeMinutes">Process active minutes</option>
                    </select>
                  </label>
                  <label className="mini-field">
                    <span>Branch scope</span>
                    <select
                      aria-label="Branch scope"
                      value={sweepScope}
                      onChange={(event) => setSweepScope(event.target.value as SweepScope)}
                    >
                      <option value="both">Both branches</option>
                      <option value="right">{current.name} only</option>
                      <option value="left">{left.name} only</option>
                    </select>
                  </label>
                  <label className="mini-field" htmlFor="sweep-objective">
                    <span>Objective</span>
                    <select
                      id="sweep-objective"
                      value={sweepObjective}
                      onChange={(event) => setSweepObjective(event.target.value as SweepMetric)}
                    >
                      <option value="served">Served units</option>
                      <option value="contribution">Contribution</option>
                      <option value="minutes">
                        {`${sweepPoolOptions.find((option) => option.id === namedPool)?.label ?? "Pool"} minutes`}
                      </option>
                    </select>
                  </label>
                  {(sweepInput === "availableMinutes" || sweepObjective === "minutes") && (
                    <label className="mini-field" htmlFor="sweep-pool">
                      <span>Named pool</span>
                      <select
                        id="sweep-pool"
                        value={namedPool}
                        onChange={(event) => setSweepPool(event.target.value)}
                      >
                        {sweepPoolOptions.map((option) => (
                          <option key={option.id} value={option.id}>
                            {option.label} ({option.id})
                          </option>
                        ))}
                      </select>
                    </label>
                  )}
                  {sweepInput === "activeMinutes" && (
                    <label className="mini-field">
                      <span>Process card</span>
                      <select
                        aria-label="Process card"
                        value={namedProcess}
                        onChange={(event) => setSweepProcess(event.target.value)}
                      >
                        {sweepProcessOptions.map((option) => (
                          <option key={option.id} value={option.id}>
                            {option.label}
                          </option>
                        ))}
                      </select>
                    </label>
                  )}
                  <label className="mini-field" htmlFor="sweep-range-min">
                    <span>From</span>
                    <input
                      id="sweep-range-min"
                      type="number"
                      min={0}
                      max={sweepRangeMaxBound}
                      step={1}
                      value={sweepRangeMin}
                      onChange={(event) => setSweepRangeMin(event.target.value)}
                    />
                  </label>
                  <label className="mini-field" htmlFor="sweep-range-max">
                    <span>To</span>
                    <input
                      id="sweep-range-max"
                      type="number"
                      min={0}
                      max={sweepRangeMaxBound}
                      step={1}
                      value={sweepRangeMax}
                      onChange={(event) => setSweepRangeMax(event.target.value)}
                    />
                  </label>
                  <button
                    id="sweep-run"
                    type="button"
                    className="button button--quiet small"
                    onClick={runSweep}
                  >
                    Run sweep
                  </button>
                  <button
                    id="sweep-cancel"
                    type="button"
                    className="quiet small"
                    disabled={sweepState.status === "idle"}
                    onClick={cancelSweep}
                  >
                    Cancel sweep
                  </button>
                </div>
                <p className="small muted" data-held-constant={current.cohort ?? "unnamed"}>
                  Held constant: {current.cohort ?? "unnamed cohort"} ·{" "}
                  {current.unitOfWork ?? "unnamed unit of work"} · {current.currency}.
                  {left && (left.cohort ?? "") !== (current.cohort ?? "")
                    ? " The two branches name different cohorts, so their points are not comparable."
                    : ""}
                </p>
                <p
                  className="small muted"
                  id="sweep-generation"
                  data-status={sweepState.status}
                  data-generation={sweepState.generation}
                  role="status"
                  aria-live="polite"
                >
                  Generation {sweepState.generation} · {sweepStatusText}.
                  {sweepState.confirmed && sweepState.status !== "confirmed"
                    ? ` Last confirmed generation ${sweepState.confirmed.generation} at revision ${sweepState.confirmed.revision ?? "unknown"}.`
                    : ""}
                </p>
                <p className="small" id="sweep-summary" role="status" aria-live="polite">
                  {sweepResult
                    ? sweepSummary(sweepResult)
                    : sweepState.status === "running"
                      ? `Sweeping generation ${sweepState.generation}…`
                      : "No confirmed sweep yet."}
                </p>
                <p className="small muted" id="sweep-coverage">
                  {sweepResult
                    ? sweepCoverageLine(sweepResult)
                    : "No coverage interval has confirmed yet."}
                </p>
                {sweepSentence && (
                  <p className="small" data-sentence="minutes-at-same-completions">
                    {sweepSentence}
                  </p>
                )}
                {sweepResult && sweepResult.jumps.length > 0 && (
                  <p className="small muted" id="sweep-jumps">
                    Steps:{" "}
                    {sweepResult.jumps
                      .slice(0, 4)
                      .map(
                        (jump) =>
                          `${jump.side} jumps at ${jump.value} (${jump.fromExact ?? jump.from} to ${jump.toExact ?? jump.to})`,
                      )
                      .join("; ")}
                  </p>
                )}
                {sweepResult && sweepResult.limits.length > 0 && (
                  <ul className="small muted" id="sweep-limits" aria-label="Sweep limits">
                    {sweepResult.limits.map((limit) => (
                      <li key={limit}>{limit}</li>
                    ))}
                  </ul>
                )}
                <table className="compare-table" id="sweep-table">
                  <thead>
                    <tr>
                      <th scope="col">{sweepResult?.unit ?? "Value"}</th>
                      <th scope="col">{left.name} · {exactUnit}</th>
                      <th scope="col">{current.name} · {exactUnit}</th>
                      <th scope="col">Prefers</th>
                    </tr>
                  </thead>
                  <tbody>
                    {(sweepResult?.points ?? [])
                      .filter(
                        (point, index, all) =>
                          index === 0 ||
                          index === all.length - 1 ||
                          point.preference !== all[index - 1].preference,
                      )
                      .map((point) => (
                        <tr key={point.value} data-at={point.value}>
                          <th scope="row">{point.value}</th>
                          <td>{point.leftExact ?? "unknown"}</td>
                          <td>{point.rightExact ?? "unknown"}</td>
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
                <p className="hint">
                  Freeze waits for a confirmed result on the current graph. The frozen run
                  records the canonical volume sweep the local replay verifies, not this
                  exploratory range.
                </p>
              </section>
            )}

            {simulated ? (
              <>
                <p className="hint" id="routed-sensitivity-note">
                  This is a conditional test of the pinned route, not a comparison of saved branches.
                </p>
                {routedRun?.comparison && (
                  <section id="sweep-block" aria-label="Routed sensitivity sweep">
                    <h3>Test the pinned route</h3>
                    <p className="small" id="sweep-summary" role="status" aria-live="polite">
                      {routedRun.comparison.reversal}
                    </p>
                    {routedSentence && (
                      <p className="small" data-sentence="minutes-at-same-completions">
                        {routedSentence}
                      </p>
                    )}
                    <p className="small muted" id="sweep-coverage">
                      Routed sweep tested exception counts {routedRun.comparison.coverage.from}–
                      {routedRun.comparison.coverage.to};{" "}
                      {routedRun.comparison.coverage.omitted} other exception count(s) omitted.
                    </p>
                    <table className="compare-table" id="sweep-table">
                      <thead>
                        <tr>
                          <th scope="col">Exceptions</th>
                          <th scope="col">{routedRun.comparison.pool} seconds, pinned</th>
                          <th scope="col">{routedRun.comparison.pool} seconds, routed</th>
                          <th scope="col">Scenario result</th>
                        </tr>
                      </thead>
                      <tbody>
                        {routedRun.comparison.sweep
                          .filter(
                            (row, index, all) =>
                              index === 0 ||
                              index === all.length - 1 ||
                              row.verdict !== all[index - 1].verdict,
                          )
                          .map((row) => (
                            <tr key={row.exceptions} data-at={row.exceptions}>
                              <th scope="row">{row.exceptions}</th>
                              <td>{routedRun.ledgers.old_route?.pools.find(pool=>pool.id===routedRun.comparison?.pool)?.usedSeconds ?? "unknown"}</td>
                              <td>{row.new_seconds}</td>
                              <td>{row.verdict}</td>
                            </tr>
                          ))}
                      </tbody>
                    </table>
                  </section>
                )}
              </>
            ) : ranked ? (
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
            ) : null}
          </>
        )}
      </section>
    </div>
  );
}
