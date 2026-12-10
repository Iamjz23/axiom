import { useEffect, useState } from "react";
import {
  advanceLoop,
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
const RESUME_BUDGET = { maxReplays: 6, maxMinutes: 30 };

type ApiProposal = {
  proposal_id: string;
  title: string;
  source: "preset" | "preview";
  status: LoopProposal["status"];
  reason: string;
  preview_id: string | null;
  hard_failure: string | null;
  blocked_on: string[];
  counterexamples: string[];
  new_costs: string[];
  metrics: { units: number | null; minutes: number | null } | null;
  assumptions: string[];
  parent_proposal_id: string | null;
  addresses: string | null;
  semantic_fingerprint: string;
  round: number;
  charged: boolean;
};

type ApiRun = {
  id: string;
  blueprint_id: string;
  branch_id: string;
  baseline_run_id: string;
  baseline_digest: string;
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
              ? "unknown_evidence"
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
      source: proposal.source,
      status: proposal.status,
      reason: proposal.reason,
      preview_id: proposal.preview_id,
      hard_failure: proposal.hard_failure,
      blocked_on: proposal.blocked_on,
      counterexamples: proposal.counterexamples,
      new_costs: proposal.new_costs,
      metrics: proposal.metrics,
      assumptions: proposal.assumptions,
      parent_proposal_id: proposal.parent_proposal_id,
      addresses: proposal.addresses,
      semantic_fingerprint: proposal.semantic_fingerprint,
      round: proposal.round,
      charged: proposal.charged,
    })),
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
    counterexamples: proposal.counterexamples,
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
  const [source, setSource] = useState<"session" | "persisted" | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const request = (): LoopRequest => ({
    baselineId: branchName + " · rev " + rev,
    objective: "Serve this week's cases with fewer occupied minutes, without hiding a failure.",
    nodes,
    edges,
    requestedUnits,
    candidates: [
      { kind: "preset", presetId: "collect_earlier" },
      { kind: "preset", presetId: "assist_and_review" },
    ],
    // D-41: an undecided gate on the board is a hard condition with no value, so
    // the loop must report blocked pending evidence rather than guess.
    hardGates: [
      ...new Set(
        nodes.flatMap((node) =>
          (node.data.gates ?? []).filter((gate) => gate.state === "unknown").map((gate) => gate.id),
        ),
      ),
    ],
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
            setState(restoreLoopRun(recordFromApi(latest)));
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
    const next = runLoop(request());
    setState(next);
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
          baseline: { nodes, edges, requested_units: requestedUnits, engine_version: "serial" },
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
      setNotice("Saved as " + created.id + " against baseline " + created.baseline_digest.slice(0, 12) + "…");
    } catch (error) {
      setNotice("Not saved: " + (error instanceof Error ? error.message : String(error)));
    } finally {
      setBusy(false);
    }
  };

  const resume = async () => {
    if (!state || busy) return;
    const settledBefore = state.rounds;
    const next = advanceLoop(resumeLoop(state, RESUME_BUDGET), request());
    setState(next);
    if (next.rounds === settledBefore) {
      setNotice("Nothing was replayed: " + (next.stoppingReason ?? "the loop is unchanged"));
      return;
    }
    if (!runId || !blueprintId) {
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
      setNotice(
        "Resumed run " + updated.id + ": " + updated.replays + " replay(s), " + updated.spent_minutes + " minute(s)",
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
        <button id="run-loop" type="button" className="button button--quiet" disabled={busy} onClick={() => void run()}>
          Run the loop
        </button>
        {state && (state.status === "paused" || state.status === "running") && (
          <button id="resume-loop" type="button" className="button" disabled={busy} onClick={() => void resume()}>
            Resume with a larger budget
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
