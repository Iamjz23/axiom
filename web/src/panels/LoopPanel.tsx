import { useEffect, useState } from "react";
import {
  advanceLoop,
  candidateFingerprint,
  counterexampleLines,
  declaredDecisiveEvidence,
  declaredHardScenarios,
  loopStatement,
  resumeLoop,
  restoreLoopRun,
  runLoop,
  serializeLoopRun,
  stopLoop,
  type LoopProposal,
  type LoopRequest,
  type LoopRunRecord,
  type LoopState,
} from "../domain/loop";
import { previewMechanism } from "../domain/mechanisms";
import { routedCaseCounts } from "../domain/routedProjection";
import type { BoardEdge, BoardNode } from "../domain/types";

/**
 * M5.2 / D-41: the failure-seeking loop on this board, persisted.
 *
 * A run is frozen against the baseline it started from (the branch name and
 * revision, plus the graph bytes the server digests), not the live graph. The run
 * and every settlement are stored by the API, so a reload resumes the same run:
 * the panel reads it back, and a resume posts only the settlements this round made
 * — a settled replay is never charged twice.
 */
// Handbook AI-2's practical offline default: up to three mechanisms / two
// revision rounds, so both seeded presets can be replayed before a stop.
const RUN_BUDGET = { maxReplays: 3, maxMinutes: 20 };

type ApiProposal = {
  proposal_id: string;
  title: string;
  /** The notebook does not store these three; a read-back rebuilds them from the baseline. */
  source?: "preset" | "preview";
  status: LoopProposal["status"];
  reason: string;
  preview_id?: string | null;
  hard_failure: string | null;
  blocked_on: string[];
  counterexamples: string[];
  new_costs: string[];
  metrics: { units: number | null; minutes: number | null } | null;
  assumptions?: string[];
  parent_proposal_id: string | null;
  addresses: string | null;
  semantic_fingerprint: string;
  round: number;
  charged: boolean;
};

/**
 * The frozen baseline the server stored with the run: the graph and case set the
 * rounds actually replayed. A reload must rebuild its request from these bytes,
 * never from the live branch.
 */
type ApiBaseline = {
  nodes: BoardNode[];
  edges: BoardEdge[];
  requested_units: number;
  engine_version: string;
  case_set?: number[];
};

type ApiRun = {
  id: string;
  blueprint_id: string;
  branch_id: string;
  baseline_run_id: string;
  baseline_digest: string;
  baseline: ApiBaseline;
  objective: string;
  policy_version: string;
  max_proposals: number;
  max_rounds: number;
  budget: { max_replays: number; max_minutes: number };
  status: "running" | "paused" | "stopped" | "done" | "no_acceptable_redesign";
  rounds: number;
  parent_proposal_id: string | null;
  semantic_fingerprint: string;
  counterexamples: string[];
  new_costs: string[];
  unresolved_evidence: string[];
  stopping_reason: string | null;
  replays: number;
  spent_minutes: number;
  proposals: ApiProposal[];
};

async function call<T>(path: string, init: RequestInit = {}): Promise<T> {
  const response = await fetch(path, {
    cache: "no-store",
    ...init,
    credentials: "same-origin",
    headers: { "Content-Type": "application/json", ...(init.headers ?? {}) },
  });
  const text = await response.text();
  let body: Record<string, unknown> = {};
  if (text) {
    try {
      body = JSON.parse(text) as Record<string, unknown>;
    } catch {
      body = { message: text.slice(0, 200) };
    }
  }
  if (!response.ok) {
    throw new Error((body.message as string) ?? (body.code as string) ?? response.statusText);
  }
  return body as T;
}

/** The four values a replay needs, read from the run's own stored baseline. */
type FrozenBaseline = {
  nodes: BoardNode[];
  edges: BoardEdge[];
  requestedUnits: number;
  engineVersion: string;
  caseSet: number[] | null;
};

const CANDIDATES: LoopRequest["candidates"] = [
  { kind: "preset", presetId: "collect_earlier" },
  { kind: "preset", presetId: "standardize_artifact" },
  { kind: "preset", presetId: "batch_compatible" },
  { kind: "preset", presetId: "assist_and_review" },
  { kind: "preset", presetId: "change_ownership" },
];

function baselineFromApi(run: ApiRun): FrozenBaseline | null {
  const baseline = run.baseline as Partial<ApiBaseline> | undefined;
  if (
    !baseline ||
    !Array.isArray(baseline.nodes) ||
    !Array.isArray(baseline.edges) ||
    typeof baseline.requested_units !== "number"
  ) {
    return null;
  }
  return {
    nodes: baseline.nodes,
    edges: baseline.edges,
    requestedUnits: baseline.requested_units,
    engineVersion:
      typeof baseline.engine_version === "string" ? baseline.engine_version : "unknown",
    caseSet: Array.isArray(baseline.case_set) ? baseline.case_set : null,
  };
}

/** What a new run freezes: its route, units and case set at this moment. */
function baselineFor(
  nodes: BoardNode[],
  edges: BoardEdge[],
  requestedUnits: number,
): ApiBaseline {
  const routed = nodes.some((node) => node.data.family === "decision");
  const counts = routed ? routedCaseCounts(nodes) : null;
  return {
    nodes,
    edges,
    requested_units: requestedUnits,
    engine_version: routed ? "routed" : "serial",
    ...(counts ? { case_set: counts } : {}),
  };
}

/**
 * Gate state and a reviewer's decision on a claim are evidence about the week,
 * not a design edit: the loop's own candidate identity deliberately ignores them.
 * A run paused on unknown evidence may therefore re-check against the branch's
 * current gate state and claim reviews while every card, wire and number still
 * comes from the stored baseline. Any other edit to the live branch cannot enter
 * the replay.
 */
function overlayGateEvidence(frozen: BoardNode[], live: BoardNode[]): BoardNode[] {
  const liveById = new Map(live.map((node) => [node.id, node]));
  return frozen.map((node) => {
    const liveNode = liveById.get(node.id);
    let next = node;
    if (node.data.family === "evidence" && liveNode && liveNode.data.review !== node.data.review) {
      next = { ...next, data: { ...next.data, review: liveNode.data.review } };
    }
    const liveGates = liveNode?.data.gates;
    if (!liveGates || !next.data.gates) return next;
    const byId = new Map(liveGates.map((gate) => [gate.id, gate]));
    const gates = next.data.gates.map((gate) => byId.get(gate.id) ?? gate);
    return { ...next, data: { ...next.data, gates } };
  });
}

function unknownGates(nodes: BoardNode[]): string[] {
  return [
    ...new Set(
      nodes.flatMap((node) =>
        (node.data.gates ?? [])
          .filter((gate) => gate.state === "unknown")
          .map((gate) => gate.id),
      ),
    ),
  ];
}

/**
 * The replay request: the stored baseline for the route and the numbers, the
 * current gate evidence only when this run paused to have that evidence decided.
 */
function requestFor(
  state: LoopState,
  baseline: FrozenBaseline,
  liveNodes: BoardNode[],
): LoopRequest {
  const nodes =
    state.stopKind === "unknown_evidence"
      ? overlayGateEvidence(baseline.nodes, liveNodes)
      : baseline.nodes;
  return {
    baselineId: state.baselineId,
    baselineDigest: state.baselineDigest,
    objective: state.objective,
    nodes,
    edges: baseline.edges,
    requestedUnits: baseline.requestedUnits,
    candidates: CANDIDATES,
    hardGates: unknownGates(nodes),
    // The same predeclared hard scenarios and decisive claims a first run used,
    // read from the stored baseline, so a resume judges what the run was started on.
    hardScenarios: declaredHardScenarios(nodes),
    decisiveEvidence: declaredDecisiveEvidence(nodes),
    honorProtectedGates: true,
    budget: state.budget,
    maxProposals: state.maxProposals,
    maxRounds: state.maxRounds,
    policyVersion: state.policyVersion,
  };
}

/** The stored run as the domain reads it: no field is invented, none is dropped. */
function recordFromApi(run: ApiRun): LoopRunRecord {
  return {
    run_id: run.id,
    baseline_id: run.baseline_run_id,
    baseline_digest: run.baseline_digest,
    objective: run.objective,
    policy_version: run.policy_version,
    max_proposals: run.max_proposals,
    max_rounds: run.max_rounds,
    budget: { max_replays: run.budget.max_replays, max_minutes: run.budget.max_minutes },
    status: run.status === "no_acceptable_redesign" ? "done" : run.status,
    stop_kind:
      run.status === "no_acceptable_redesign"
        ? "complete"
        : run.status === "stopped"
          ? "operator_stop"
          : run.status === "done"
            ? "complete"
            : run.status === "paused"
              ? // A stored paused run keeps WHY it paused: a budget stop must offer
                // a new run, not a resume that would spend past the fixed budget.
                (run.stopping_reason ?? "").toLowerCase().startsWith("budget")
                ? "budget"
                : "unknown_evidence"
              : null,
    stopping_reason: run.stopping_reason,
    rounds: run.rounds,
    replays: run.replays,
    spent_minutes: run.spent_minutes,
    duplicates: 0,
    parent_proposal_id: run.parent_proposal_id,
    semantic_fingerprint: run.semantic_fingerprint,
    counterexamples: run.counterexamples,
    new_costs: run.new_costs,
    unresolved_evidence: run.unresolved_evidence,
    accepted: run.proposals
      .filter((proposal) => proposal.status === "accepted")
      .map((proposal) => proposal.proposal_id),
    settled: run.proposals
      .filter((proposal) => proposal.status !== "pending")
      .map((proposal) => proposal.proposal_id),
    visited_previews: run.proposals
      .map((proposal) => proposal.preview_id)
      .filter((id): id is string => Boolean(id)),
    proposals: run.proposals.map((proposal) => ({
      proposal_id: proposal.proposal_id,
      title: proposal.title,
      source: proposal.source ?? "preview",
      status: proposal.status,
      reason: proposal.reason,
      preview_id: proposal.preview_id ?? null,
      hard_failure: proposal.hard_failure,
      blocked_on: proposal.blocked_on,
      counterexamples: proposal.counterexamples,
      new_costs: proposal.new_costs,
      metrics: proposal.metrics,
      assumptions: proposal.assumptions ?? [],
      parent_proposal_id: proposal.parent_proposal_id,
      addresses: proposal.addresses,
      semantic_fingerprint: proposal.semantic_fingerprint,
      round: proposal.round,
      charged: proposal.charged,
    })),
  };
}

/**
 * The notebook stores a proposal's verdict, not the applicability it was judged
 * under, so a read-back rebuilds each preset candidate's source and assumptions
 * from the run's own stored baseline (by content identity). Without them a restored
 * design would carry no assumptions and could dominate one that does.
 */
function restoreRun(run: ApiRun): LoopState {
  const restored = restoreLoopRun(recordFromApi(run));
  const baseline = baselineFromApi(run);
  if (!baseline) return restored;
  const byFingerprint = new Map<string, { id: string; assumptions: string[] }>();
  for (const candidate of CANDIDATES) {
    if (candidate.kind !== "preset") continue;
    const preview = previewMechanism(baseline.nodes, baseline.edges, candidate.presetId);
    if (preview) {
      byFingerprint.set(candidateFingerprint(preview), {
        id: preview.previewId,
        assumptions: [...preview.assumptions].sort(),
      });
    }
  }
  return {
    ...restored,
    proposals: restored.proposals.map((proposal) => {
      const known = byFingerprint.get(proposal.semanticFingerprint);
      if (!known) return proposal;
      return {
        ...proposal,
        source: "preset",
        previewId: proposal.previewId ?? known.id,
        assumptions: proposal.assumptions.length > 0 ? proposal.assumptions : known.assumptions,
      };
    }),
  };
}

function apiStatus(state: LoopState, stoppingReason: string | null): ApiRun["status"] {
  if (state.status === "done") {
    return state.accepted.length === 0 && (stoppingReason ?? "").includes("no acceptable")
      ? "no_acceptable_redesign"
      : "done";
  }
  return state.status;
}

function proposalPayload(proposal: LoopProposal, nextRound: number, cost: number) {
  return {
    proposal_id: proposal.proposalId,
    title: proposal.title,
    semantic_fingerprint: proposal.semanticFingerprint,
    parent_proposal_id: proposal.parentProposalId,
    addresses: proposal.addresses,
    status: proposal.status,
    reason: proposal.reason,
    hard_failure: proposal.hardFailure,
    blocked_on: proposal.blockedOn,
    // The words, then each exact counterexample as one tagged line.
    counterexamples: counterexampleLines(proposal),
    new_costs: proposal.newCosts,
    metrics: proposal.metrics,
    cost_minutes: proposal.charged ? cost : 0,
    charged: proposal.charged,
    round: proposal.round > 0 ? proposal.round : nextRound,
  };
}

export function LoopPanel({
  blueprintId,
  branchId,
  branchName,
  rev,
  nodes,
  edges,
  requestedUnits,
}: {
  blueprintId: string | null;
  branchId: string | null;
  branchName: string;
  rev: number;
  nodes: BoardNode[];
  edges: BoardEdge[];
  requestedUnits: number;
}) {
  const [state, setState] = useState<LoopState | null>(null);
  const [runId, setRunId] = useState<string | null>(null);
  const [baseline, setBaseline] = useState<FrozenBaseline | null>(null);
  const [source, setSource] = useState<"session" | "persisted" | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const request = (): LoopRequest => ({
    baselineId: branchName + " · rev " + rev,
    objective: "Serve this week's cases with fewer occupied minutes, without hiding a failure.",
    nodes,
    edges,
    requestedUnits,
    candidates: CANDIDATES,
    // D-41: an undecided gate on the board is a hard condition with no value, so
    // the loop must report blocked pending evidence rather than guess.
    hardGates: unknownGates(nodes),
    // M5.2: a hard stress scenario that fails retires a candidate with its exact
    // counterexample; a scenario with no recorded buyer condition blocks it. A
    // claim a candidate card lists as required keeps the run paused until reviewed.
    hardScenarios: declaredHardScenarios(nodes),
    decisiveEvidence: declaredDecisiveEvidence(nodes),
    honorProtectedGates: true,
    budget: RUN_BUDGET,
    maxProposals: 6,
    maxRounds: 4,
  });

  // A reload asks the notebook what the last run on this branch was. The route may
  // be absent in a build that does not ship it; the panel then simply starts empty
  // rather than breaking the inspector.
  useEffect(() => {
    if (!blueprintId || !branchId) return;
    let cancelled = false;
    void (async () => {
      try {
        const body = await call<{ items: ApiRun[] }>(
          "/api/blueprints/" + blueprintId + "/loop-runs?limit=10",
        );
        const latest = body.items.find((item) => item.branch_id === branchId);
        if (!cancelled) {
          if (latest) {
            setRunId(latest.id);
            setState(restoreRun(latest));
            setBaseline(baselineFromApi(latest));
            setSource("persisted");
          }
        }
      } catch {
        // No persisted loop route in this build: the run still works in session.
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [blueprintId, branchId]);

  const run = async () => {
    if (busy) return;
    const frozen = baselineFor(nodes, edges, requestedUnits);
    const next = runLoop(request());
    // This is a new run, not the previous one: until the save succeeds there is
    // no persisted run id to advance.
    setRunId(null);
    setState(next);
    setBaseline({
      nodes: frozen.nodes,
      edges: frozen.edges,
      requestedUnits: frozen.requested_units,
      engineVersion: frozen.engine_version,
      caseSet: frozen.case_set ?? null,
    });
    setSource("session");
    setBusy(true);
    setNotice(null);
    try {
      if (!blueprintId || !branchId) throw new Error("This board is not saved yet.");
      const record = serializeLoopRun(next);
      const created = await call<ApiRun>("/api/blueprints/" + blueprintId + "/loop-runs", {
        method: "POST",
        body: JSON.stringify({
          branch_id: branchId,
          baseline_run_id: branchName + "@" + rev,
          baseline: frozen,
          objective: record.objective,
          policy_version: record.policy_version,
          max_proposals: record.max_proposals,
          max_rounds: record.max_rounds,
          budget: record.budget,
          semantic_fingerprint: record.semantic_fingerprint,
          status: apiStatus(next, next.stoppingReason),
          stopping_reason: next.stoppingReason,
          parent_proposal_id: next.parentProposalId,
          counterexamples: next.counterexamples,
          new_costs: next.newCosts,
          unresolved_evidence: next.unresolvedEvidence,
          round: Math.max(1, next.rounds),
          proposals: next.proposals.map((proposal) =>
            proposalPayload(proposal, Math.max(1, next.rounds + 1), 1),
          ),
        }),
      });
      setRunId(created.id);
      const stored = baselineFromApi(created);
      if (stored) setBaseline(stored);
      // The server's digest is the run identity; the client-side preview identity
      // is never shown as if it were the stored one.
      setState((current) =>
        current
          ? {
              ...current,
              baselineId: created.baseline_run_id,
              baselineDigest: created.baseline_digest,
            }
          : current,
      );
      setNotice(
        "Started a new run " +
          created.id +
          " with a fresh budget of " +
          created.budget.max_replays +
          " replay(s) / " +
          created.budget.max_minutes +
          " minute(s), against baseline " +
          created.baseline_digest.slice(0, 12) +
          "…",
      );
    } catch (error) {
      setNotice("Not saved: " + (error instanceof Error ? error.message : String(error)));
    } finally {
      setBusy(false);
    }
  };

  const resume = async () => {
    if (!state || busy) return;
    if (state.stopKind === "budget") {
      setNotice("This run stopped at its fixed budget. Start a new run for a fresh budget.");
      return;
    }
    // A saved run must replay the baseline the server holds, not this branch.
    if (runId && !baseline) {
      setNotice("The stored baseline is missing for this run; start a new run.");
      return;
    }
    const replayBaseline = baseline;
    const settledBefore = state.rounds;
    const next = advanceLoop(
      // The budget never grows on resume: it is the same fixed budget the server
      // recorded with the run, so the round cannot be refused after the fact.
      resumeLoop(state, state.budget),
      replayBaseline ? requestFor(state, replayBaseline, nodes) : request(),
    );
    if (next.rounds === settledBefore) {
      setState(next);
      setNotice("Nothing was replayed: " + (next.stoppingReason ?? "the loop is unchanged"));
      return;
    }
    if (!runId || !blueprintId) {
      setState(next);
      setNotice("Advanced in session; this run was never saved.");
      return;
    }
    setBusy(true);
    setNotice(null);
    try {
      // Only this round's settlements travel: an earlier verdict is not re-decided.
      const changed = next.proposals.filter(
        (proposal) => proposal.round === next.rounds || proposal.status === "blocked_pending_evidence",
      );
      const updated = await call<ApiRun>(
        "/api/blueprints/" + blueprintId + "/loop-runs/" + runId + "/advance",
        {
          method: "POST",
          body: JSON.stringify({
            round: next.rounds,
            status: apiStatus(next, next.stoppingReason),
            // Stated, not hoped: the server accepts exactly the stored budget and
            // persists the round under it.
            budget: {
              max_replays: next.budget.maxReplays,
              max_minutes: next.budget.maxMinutes,
            },
            stopping_reason: next.stoppingReason,
            parent_proposal_id: next.parentProposalId,
            semantic_fingerprint: next.semanticFingerprint,
            counterexamples: next.counterexamples,
            new_costs: next.newCosts,
            unresolved_evidence: next.unresolvedEvidence,
            proposals: changed.map((proposal) => proposalPayload(proposal, next.rounds, 1)),
          }),
        },
      );
      const stored = baselineFromApi(updated);
      if (stored) setBaseline(stored);
      // The screen is the server's ledger, not the local preview: a refused
      // advance above left the old state untouched instead of showing a replay
      // the notebook does not have.
      setState(restoreRun(updated));
      setNotice(
        "Resumed run " +
          updated.id +
          " under its stored budget: " +
          updated.replays +
          " replay(s), " +
          updated.spent_minutes +
          " minute(s) · " +
          updated.budget.max_replays +
          " replay(s) / " +
          updated.budget.max_minutes +
          " minute(s)",
      );
    } catch (error) {
      setNotice("Not saved: " + (error instanceof Error ? error.message : String(error)));
    } finally {
      setBusy(false);
    }
  };

  const stop = async () => {
    if (!state || busy) return;
    const stopped = stopLoop(state, "operator stopped");
    setState(stopped);
    if (!runId || !blueprintId) return;
    setBusy(true);
    try {
      await call<ApiRun>("/api/blueprints/" + blueprintId + "/loop-runs/" + runId + "/stop", {
        method: "POST",
        body: JSON.stringify({ reason: "operator stopped" }),
      });
      setNotice("Stopped run " + runId + ".");
    } catch (error) {
      setNotice("Not saved: " + (error instanceof Error ? error.message : String(error)));
    } finally {
      setBusy(false);
    }
  };

  return (
    <section id="loop">
      <p className="inspector__detail">Failure-seeking loop</p>
      <p className="hint">
        Propose, validate, replay, challenge and decide — against one frozen baseline, with the
        run and its settlements stored in this notebook. An undecided hard condition is blocked
        pending evidence, never a retirement; the loop can end with no acceptable redesign.
      </p>
      <div className="row">
        {state?.stopKind === "budget" ? (
          // A budget is fixed when the run starts. The honest next move is a new
          // run with a fresh budget, not a resume the server would refuse.
          <button id="new-loop-run" type="button" className="button" disabled={busy} onClick={() => void run()}>
            Start a new run (fresh budget)
          </button>
        ) : (
          <button id="run-loop" type="button" className="button button--quiet" disabled={busy} onClick={() => void run()}>
            Run the loop
          </button>
        )}
        {state &&
          (state.status === "running" ||
            (state.status === "paused" && state.stopKind === "unknown_evidence")) && (
            <button id="resume-loop" type="button" className="button" disabled={busy} onClick={() => void resume()}>
              {state.stopKind === "unknown_evidence"
                ? "Resume and re-check evidence"
                : "Resume (stored budget)"}
            </button>
          )}
        {state && (state.status === "paused" || state.status === "running") && (
          <button id="stop-loop" type="button" className="button button--quiet" disabled={busy} onClick={() => void stop()}>
            Stop the loop
          </button>
        )}
      </div>
      {notice && (
        <p id="loop-notice" role="status" className="small muted">
          {notice}
        </p>
      )}
      {state && (
        <div id="loop-report" data-source={source ?? "session"} data-stop-kind={state.stopKind ?? "none"}>
          <p id="loop-status" data-status={state.status}>
            {loopStatement(state)}
          </p>
          <p id="loop-replays" className="small muted">
            {state.replays} replay(s), {state.spentMinutes} minute(s) · rounds {state.rounds} of{" "}
            {state.maxRounds}
          </p>
          <p id="loop-rounds" className="small muted">
            round {state.rounds} · policy {state.policyVersion} · budget {state.budget.maxReplays}{" "}
            replay(s) / {state.budget.maxMinutes} minute(s)
          </p>
          <p id="loop-baseline-digest" className="small muted">
            Frozen baseline {state.baselineId} · digest {state.baselineDigest} · stored as{" "}
            <span id="loop-run-id">{runId ?? "not saved"}</span>
          </p>
          <p id="loop-baseline-note" className="small muted">
            Replays use this stored route and its requested units; gate evidence is read from this
            branch only when the run paused to have it decided.
          </p>
          <ul>
            {state.proposals.map((proposal) => (
              <li
                key={proposal.proposalId}
                id={"loop-" + proposal.proposalId}
                data-status={proposal.status}
                data-round={proposal.round}
                data-parent={proposal.parentProposalId ?? "none"}
                data-charged={proposal.charged ? "true" : "false"}
              >
                <strong>{proposal.title}</strong> — {proposal.status}: {proposal.reason}
                {proposal.parentProposalId ? (
                  <span className="small muted">
                    {" "}
                    · answers {proposal.parentProposalId}
                    {proposal.addresses ? " (" + proposal.addresses + ")" : ""}
                  </span>
                ) : null}
                {proposal.counterexamples.length > 0 ? (
                  <div className="small muted">Counterexample: {proposal.counterexamples.join("; ")}</div>
                ) : null}
                {proposal.counterexampleInputs.map((entry) => (
                  <div
                    key={entry.scenario}
                    className="small muted"
                    data-counterexample={entry.scenario}
                  >
                    Exact input — scenario {entry.scenario} (v{entry.patch}):{" "}
                    {entry.gate
                      ? "gate " + entry.gate.id + " recorded " + (entry.gate.recorded ?? "absent") + "; "
                      : ""}
                    {entry.inputsOmitted ? "inputs too long to store; " : ""}
                    {entry.inputs.map((input) => input.path + " " + JSON.stringify(input.before) + " → " + JSON.stringify(input.after)).join("; ")}
                    {Object.keys(entry.parameters).length > 0
                      ? " · " + Object.entries(entry.parameters).map(([name, value]) => name + " " + value).join(", ")
                      : ""}
                    {" "}→ {entry.metrics.completed} released, {entry.metrics.held} held,{" "}
                    {entry.metrics.rejected} rejected, {entry.metrics.deferred} deferred in{" "}
                    {entry.metrics.minutes} min
                  </div>
                ))}
                {proposal.blockedOn.length > 0 ? (
                  <div className="small muted">Blocked pending evidence: {proposal.blockedOn.join(", ")}</div>
                ) : null}
                {proposal.newCosts.length > 0 ? (
                  <div className="small muted">New cost: {proposal.newCosts.join("; ")}</div>
                ) : null}
                {proposal.assumptions.length > 0 ? (
                  <div className="small muted">Assumptions: {proposal.assumptions.join("; ")}</div>
                ) : null}
              </li>
            ))}
          </ul>
        </div>
      )}
    </section>
  );
}
