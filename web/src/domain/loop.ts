import { projectGraph } from "./project";
import { previewMechanism, type MechanismPreview } from "./mechanisms";
import {
  decodeCounterexample,
  encodeCounterexample,
  contentHash,
  runStressSuite,
  stressPatchById,
  type StressCounterexample,
} from "./stress";
import { hasDecisionCard, projectRouted } from "./routedProjection";
import type { BoardEdge, BoardNode } from "./types";

/**
 * The failure-seeking loop (handbook M5.2 / AI-2, drift D-41).
 *
 * propose -> validate -> replay -> challenge -> decide, against ONE frozen
 * baseline and identical cases. The baseline is never edited. A candidate is
 * eliminated only for a predeclared hard failure or for domination by an accepted
 * design under the same assumptions; an undecided hard condition is
 * "blocked pending evidence", never a retirement.
 *
 * Domination is order-independent: after every settlement the surviving set is
 * recomputed as the Pareto frontier, so the same candidates in any order reach the
 * same verdicts. A candidate is dominated only by an accepted design that relies
 * on no assumption it does not already carry (a weaker design cannot retire a
 * stronger one), and only on known measures -- an unknown minute count neither
 * dominates nor is dominated.
 *
 * The whole state round-trips through serializeLoopRun / restoreLoopRun, so a
 * paused run resumes after a reload without re-settling a charged replay.
 */
export const LOOP_POLICY_VERSION = "loop-policy/1";

export type LoopCandidate =
  | {
      kind: "preset";
      presetId: string;
      /** The proposal this candidate revises, when it revises one. */
      parentProposalId?: string;
      /** The failure the revision answers, named in the parent's words. */
      addresses?: string;
    }
  | {
      kind: "preview";
      preview: MechanismPreview;
      parentProposalId?: string;
      addresses?: string;
    };

export type LoopRequest = {
  baselineId: string;
  /** The digest of the frozen baseline, computed once and carried into the run. */
  baselineDigest?: string;
  /** What the loop is trying to decide, in one sentence. */
  objective?: string;
  nodes: BoardNode[];
  edges: BoardEdge[];
  requestedUnits: number;
  candidates: LoopCandidate[];
  budget: { maxReplays: number; maxMinutes: number };
  /** Minutes charged for one candidate replay. */
  minutesPerReplay?: number;
  /** Gate ids that must be decided before a design is acceptable. */
  hardGates?: string[];
  /** Treat each preview's own protected gate as a hard condition (D-41). */
  honorProtectedGates?: boolean;
  /** Stress scenarios whose failure is a hard failure. */
  hardScenarios?: string[];
  /** Evidence node ids that must be reviewed before any replay. */
  decisiveEvidence?: string[];
  policyVersion?: string;
  maxProposals?: number;
  maxRounds?: number;
};

export type LoopMetrics = { units: number | null; minutes: number | null };

/**
 * The stress scenarios whose failure retires a candidate (handbook AI-2: a hard
 * safety, capacity, ownership or non-negotiable buyer condition). They are
 * declared here, once, so the screen and the tests read one policy: a missing
 * capacity figure, an absent reviewer, a heavier coupled week, a delayed
 * approval and a refused fee. A scenario that opens a question (a buyer with no
 * sourced willingness to pay) blocks the candidate instead of retiring it.
 */
export const HARD_STRESS_SCENARIOS: readonly string[] = [
  "budget_refusal",
  "coupled_mix",
  "delayed_approval",
  "missing_capacity",
  "reviewer_absent",
];

/**
 * The hard scenarios a board can be judged on: the library runs on a routed week
 * only, so a board without a split declares none (a serial board is never
 * "unresolved" on a scenario it cannot take).
 */
export function declaredHardScenarios(nodes: ReadonlyArray<BoardNode>): string[] {
  return hasDecisionCard(nodes as BoardNode[]) ? [...HARD_STRESS_SCENARIOS] : [];
}

/**
 * The evidence ids the board itself marks decisive: the claims a candidate card
 * lists as required for a Ready verdict. Only evidence cards on the board count.
 */
export function declaredDecisiveEvidence(nodes: ReadonlyArray<BoardNode>): string[] {
  const present = new Set(nodes.filter((node) => node.data.family === "evidence").map((node) => node.id));
  const ids = new Set<string>();
  for (const node of nodes) {
    for (const candidate of node.data.candidates ?? []) {
      for (const id of candidate.requiredClaimIds ?? []) if (present.has(id)) ids.add(id);
    }
  }
  return [...ids].sort();
}

export type LoopProposalStatus =
  | "pending"
  | "accepted"
  | "rejected"
  | "dominated"
  | "unresolved"
  | "blocked_pending_evidence";

export type LoopProposal = {
  proposalId: string;
  title: string;
  source: "preset" | "preview";
  /**
   * blocked_pending_evidence is not a retirement: a hard condition has no value
   * yet (handbook AI-2), so the candidate stays on the table until the condition
   * is decided. Only a KNOWN failure is rejected.
   */
  status: LoopProposalStatus;
  reason: string;
  previewId: string | null;
  hardFailure: string | null;
  /** The hard conditions whose value is missing; empty unless blocked. */
  blockedOn: string[];
  /** The failure in words. */
  counterexamples: string[];
  /**
   * The same failure as exact inputs: the scenario id, the patched input values
   * and the metrics they produced. Re-running these through the solver on the
   * candidate's route reproduces the failure (`replayStressInputs`).
   */
  counterexampleInputs: StressCounterexample[];
  newCosts: string[];
  metrics: LoopMetrics | null;
  /** The assumptions this candidate survives under (its applicability). */
  assumptions: string[];
  /** The failure a revised candidate answers, and the earlier proposal it revises. */
  parentProposalId: string | null;
  addresses: string | null;
  /** Content identity: two candidates with the same edits are the same candidate. */
  semanticFingerprint: string;
  /** The settlement round; 0 while the candidate is still pending. */
  round: number;
  /** Whether a replay was charged for this settlement. */
  charged: boolean;
};

export type LoopStopKind =
  | "budget"
  | "duplicates"
  | "unknown_evidence"
  | "exhaustion"
  | "operator_stop"
  | "complete"
  | null;

export type LoopState = {
  baselineId: string;
  baselineDigest: string;
  objective: string;
  policyVersion: string;
  status: "running" | "paused" | "stopped" | "done";
  stoppingReason: string | null;
  stopKind: LoopStopKind;
  budget: { maxReplays: number; maxMinutes: number };
  maxProposals: number;
  maxRounds: number;
  spentMinutes: number;
  replays: number;
  duplicates: number;
  /** Settled rounds: one settlement is one round. */
  rounds: number;
  proposals: LoopProposal[];
  settled: string[];
  accepted: string[];
  visitedPreviews: string[];
  /** The latest revision's parent and the failure it answers. */
  parentProposalId: string | null;
  semanticFingerprint: string;
  counterexamples: string[];
  newCosts: string[];
  unresolvedEvidence: string[];
};

function previewsOf(request: LoopRequest): { previews: MechanismPreview[]; duplicates: number } {
  const seen = new Set<string>();
  const previews: MechanismPreview[] = [];
  let duplicates = 0;
  for (const candidate of request.candidates) {
    const preview =
      candidate.kind === "preset"
        ? previewMechanism(request.nodes, request.edges, candidate.presetId)
        : candidate.preview;
    if (!preview) continue;
    const fingerprint = candidateFingerprint(preview);
    if (seen.has(fingerprint)) {
      duplicates += 1;
      continue;
    }
    seen.add(fingerprint);
    previews.push(preview);
  }
  return { previews, duplicates };
}

/** Gate records without their state: the evidence value is not design identity. */
function designGates(gates: unknown): unknown {
  if (!Array.isArray(gates)) return gates;
  return gates.map((gate) => {
    if (!gate || typeof gate !== "object") return gate;
    const { state: _state, ...rest } = gate as Record<string, unknown>;
    return rest;
  });
}

/**
 * The card data a design owns. A gate's STATE is evidence about the week, not a
 * design choice: the same proposal with its gate still undecided and with that
 * gate decided is one candidate, so a decided replay is not a second proposal.
 */
function designData(data: BoardNode["data"]): Record<string, unknown> {
  const copy = { ...(data as Record<string, unknown>) };
  if (Array.isArray(copy.gates)) copy.gates = designGates(copy.gates);
  return copy;
}

/**
 * The content identity of a candidate: the edits, the added cards and the edges it
 * removes, with every list in a fixed order. Two proposals that change the same
 * graph in the same way are the same candidate however they were named.
 */
export function candidateFingerprint(preview: MechanismPreview): string {
  return (
    "candidate-" +
    contentHash({
      patches: [...preview.patches]
        .map((patch) => ({
          nodeId: patch.nodeId,
          field: patch.field,
          // A gate patch is a state decision, not an edit: drop the state from
          // its identity so an evidence decision does not create a new candidate
          // (and so a blocked candidate can resolve after the evidence arrives).
          after: patch.field === "gates" ? designGates(patch.after) : patch.after,
        }))
        .sort((left, right) =>
          (left.nodeId + "|" + left.field).localeCompare(right.nodeId + "|" + right.field),
        ),
      addNodes: [...preview.addNodes]
        .map((node) => ({ id: node.id, data: designData(node.data) }))
        .sort((left, right) => left.id.localeCompare(right.id)),
      addEdges: [...preview.addEdges]
        .map((edge) => ({
          id: edge.id,
          source: edge.source,
          target: edge.target,
          relation: edge.relation,
        }))
        .sort((left, right) => left.id.localeCompare(right.id)),
      removeEdges: [...preview.removeEdges].sort(),
    })
  );
}

function requestDigest(request: LoopRequest): string {
  return (
    request.baselineDigest ??
    contentHash({ baselineId: request.baselineId, requestedUnits: request.requestedUnits })
  );
}

function runFingerprint(state: {
  baselineId: string;
  baselineDigest: string;
  policyVersion: string;
  proposals: LoopProposal[];
}): string {
  return (
    "loop-" +
    contentHash({
      baselineId: state.baselineId,
      baselineDigest: state.baselineDigest,
      policyVersion: state.policyVersion,
      candidates: state.proposals.map((proposal) => proposal.semanticFingerprint).sort(),
    })
  );
}

function makeProposal(
  preview: MechanismPreview,
  source: "preset" | "preview",
  parent: LoopProposal | null,
  addresses: string | null,
): LoopProposal {
  return {
    proposalId: preview.previewId,
    title: preview.title,
    source,
    status: "pending",
    reason: "",
    previewId: preview.previewId,
    hardFailure: null,
    blockedOn: [],
    counterexamples: [],
    counterexampleInputs: [],
    newCosts: [preview.addedBurden],
    metrics: null,
    assumptions: [...preview.assumptions].sort(),
    parentProposalId: parent ? parent.proposalId : null,
    addresses,
    semanticFingerprint: candidateFingerprint(preview),
    round: 0,
    charged: false,
  };
}

export function startLoop(request: LoopRequest): LoopState {
  const { previews, duplicates } = previewsOf(request);
  const sourceFor = (previewId: string): "preset" | "preview" => {
    for (const candidate of request.candidates) {
      const candidateId =
        candidate.kind === "preset"
          ? previewMechanism(request.nodes, request.edges, candidate.presetId)?.previewId
          : candidate.preview.previewId;
      if (candidateId === previewId) return candidate.kind === "preset" ? "preset" : "preview";
    }
    return "preview";
  };
  const state: LoopState = {
    baselineId: request.baselineId,
    baselineDigest: requestDigest(request),
    objective: request.objective ?? "Find a redesign that is worth the replay.",
    policyVersion: request.policyVersion ?? LOOP_POLICY_VERSION,
    status: previews.length === 0 ? "stopped" : "running",
    stoppingReason:
      previews.length === 0 ? (duplicates > 0 ? "duplicate proposals" : "no proposals") : null,
    stopKind: previews.length === 0 ? (duplicates > 0 ? "duplicates" : "exhaustion") : null,
    budget: { ...request.budget },
    maxProposals: request.maxProposals ?? Math.max(4, previews.length),
    maxRounds: request.maxRounds ?? Math.max(4, previews.length),
    spentMinutes: 0,
    replays: 0,
    duplicates,
    rounds: 0,
    proposals: previews.map((preview) =>
      makeProposal(preview, sourceFor(preview.previewId), null, null),
    ),
    settled: [],
    accepted: [],
    visitedPreviews: previews.map((preview) => preview.previewId),
    parentProposalId: null,
    semanticFingerprint: "",
    counterexamples: [],
    newCosts: [],
    unresolvedEvidence: [],
  };
  state.semanticFingerprint = runFingerprint(state);
  return state;
}

function minutesOf(ticks: unknown): number | null {
  const value = typeof ticks === "number" ? ticks : typeof ticks === "string" ? Number(ticks) : NaN;
  return Number.isFinite(value) ? Math.round((value / 10_000 / 60) * 10) / 10 : null;
}

function metricsOf(preview: MechanismPreview, request: LoopRequest) {
  const applied = applyPreviewTo(request.nodes, request.edges, preview);
  const projection = projectGraph(applied.nodes, applied.edges, request.requestedUnits);
  if (!projection.result) return null;
  return {
    units: projection.result.feasible?.units ?? null,
    minutes: totalMinutes(projection.result.feasible?.pools ?? []),
  };
}

/**
 * Total occupied minutes across every pool, not only the first resource card: a
 * mechanism that moves work from the clerk to the reviewer must show it. A pool
 * whose load is unknown makes the total unknown (null), never a smaller number:
 * Number(null ?? 0) read an unknown pool as zero minutes and let a design with a
 * hole in it look the cheapest (R1-6).
 */
export function totalMinutes(pools: ReadonlyArray<{ usedTicks?: unknown }>): number | null {
  let total = 0;
  for (const pool of pools) {
    const ticks = pool.usedTicks;
    if (ticks === null || ticks === undefined) return null;
    const value = Number(ticks);
    if (!Number.isFinite(value)) return null;
    total += value;
  }
  return minutesOf(total);
}

/**
 * held dominates candidate only when both known measures are at least as good AND
 * at least one is strictly better. The strict part is what makes the frontier a
 * partial order: two designs with identical measures cannot each dominate the
 * other, so the surviving set does not depend on the order they were settled in.
 * An unknown measure on either side is not comparable.
 */
export function dominatesMetrics(held: LoopMetrics, candidate: LoopMetrics): boolean {
  if (held.units === null || candidate.units === null) return false;
  if (held.minutes === null || candidate.minutes === null) return false;
  return (
    held.units >= candidate.units &&
    held.minutes <= candidate.minutes &&
    (held.units > candidate.units || held.minutes < candidate.minutes)
  );
}

/** Whether every assumption of the dominator is already one the candidate carries. */
export function assumptionsCover(
  dominator: ReadonlyArray<string>,
  candidate: ReadonlyArray<string>,
): boolean {
  const carried = new Set(candidate);
  return dominator.every((assumption) => carried.has(assumption));
}

// Kept local so the loop never mutates the frozen baseline.
function applyPreviewTo(nodes: BoardNode[], edges: BoardEdge[], preview: MechanismPreview) {
  const patched = nodes.map((node) => {
    const patches = preview.patches.filter((patch) => patch.nodeId === node.id);
    if (patches.length === 0) return node;
    const data = { ...node.data } as Record<string, unknown>;
    for (const patch of patches) data[patch.field] = patch.after;
    return { ...node, data: data as BoardNode["data"] };
  });
  const remaining = edges.filter(
    (edge) =>
      !preview.removeEdges.includes(edge.id) &&
      !preview.addEdges.some((added) => added.id === edge.id),
  );
  return {
    nodes: [
      ...patched.filter((node) => !preview.addNodes.some((added) => added.id === node.id)),
      ...preview.addNodes,
    ],
    edges: [...remaining, ...preview.addEdges],
  };
}

function unresolvedEvidence(request: LoopRequest): string[] {
  const wanted = new Set(request.decisiveEvidence ?? []);
  return request.nodes
    .filter((node) => wanted.has(node.id) && node.data.review !== "supported")
    .map((node) => node.data.title ?? node.id);
}

type HardOutcome = {
  reason: string;
  counterexamples: string[];
  counterexampleInputs?: StressCounterexample[];
  unresolved?: boolean;
  /** Hard gates with no decided value: blocked, not failed. */
  blockedOn?: string[];
};

/**
 * A known failure retires; a missing value blocks (handbook AI-2). A gate that is
 * fail, or absent from the design altogether, is a known violation. A gate that
 * is unknown has no value, so the candidate is blocked pending evidence unless
 * some other hard condition is already known to fail.
 */
function hardFailure(preview: MechanismPreview, request: LoopRequest): HardOutcome | null {
  const applied = applyPreviewTo(request.nodes, request.edges, preview);
  const blockedOn: string[] = [];
  const scenarioQuestions: string[] = [];
  const scenarioGates = new Set<string>();
  // The preset's own protected gate is a hard condition too: a preview that
  // introduces it undecided is blocked pending evidence, not a failure. The
  // caller opts in, so a bookkeeping test can still measure a budget stop.
  const appliedGates = applied.nodes.flatMap((node) => node.data.gates ?? []);
  const protectedGates = request.honorProtectedGates ? [preview.protectedGate] : [];
  for (const gateId of new Set(
    [...protectedGates, ...(request.hardGates ?? [])].filter(
      (value): value is string => typeof value === "string" && value.length > 0,
    ),
  )) {
    if (blockedOn.includes(gateId)) continue;
    const gate = appliedGates.find((entry) => entry.id === gateId);
    if (!gate) {
      return { reason: "hard failure: gate " + gateId + " is not on the design", counterexamples: [] };
    }
    if (gate.state === "unknown") blockedOn.push(gateId);
    else if (gate.state !== "pass") {
      return {
        reason: "hard failure: " + gateId + " is " + gate.state,
        counterexamples: [gateId + " is " + gate.state],
      };
    }
  }
  if ((request.hardScenarios ?? []).length > 0) {
    const compiled = projectRouted(applied.nodes, applied.edges);
    if (!compiled.spec) {
      // A declared hard scenario that cannot be evaluated is not a pass.
      return {
        reason:
          "unresolved: the declared hard scenario(s) cannot be evaluated on this route " +
          "(no routed specification)",
        counterexamples: ["the route has no routed specification"],
        unresolved: true,
      };
    }
    const report = runStressSuite(
      { baselineId: request.baselineId, spec: compiled.spec },
      { patchIds: request.hardScenarios },
    );
    const failed = report.outcomes.find((outcome) => outcome.status === "failed");
    if (failed) {
      return {
        reason: "hard failure: " + failed.title + " - " + failed.reason,
        counterexamples: [failed.reason],
        counterexampleInputs: failed.counterexample ? [failed.counterexample] : [],
      };
    }
    // A scenario with no recorded value for its condition is a question, not a
    // pass: the candidate is blocked on the gate that would answer it.
    for (const outcome of report.outcomes) {
      if (outcome.status !== "blocked_pending_evidence") continue;
      const gateId = stressPatchById(outcome.patchId)?.gateId ?? outcome.patchId;
      if (!blockedOn.includes(gateId)) blockedOn.push(gateId);
      scenarioGates.add(gateId);
      scenarioQuestions.push(outcome.reason);
    }
  }
  if (blockedOn.length > 0) {
    const gateOnly = blockedOn.filter((gateId) => !scenarioGates.has(gateId));
    const parts = [
      ...(gateOnly.length > 0
        ? ["blocked pending evidence: " + gateOnly.join(", ") + " has no decided value"]
        : []),
      ...scenarioQuestions,
    ];
    return {
      reason: parts.join(" "),
      counterexamples: [],
      blockedOn,
    };
  }
  return null;
}

/**
 * Recompute the surviving set as the Pareto frontier of everything settled with
 * known measures. Running this after each settlement is what makes domination
 * order-independent; a design is only dominated by one that relies on no extra
 * assumption, so a weaker case cannot retire a stronger one.
 */
function settleFrontier(state: LoopState): LoopState {
  const measured = state.proposals.filter(
    (proposal) =>
      (proposal.status === "accepted" || proposal.status === "dominated") &&
      proposal.metrics !== null &&
      proposal.metrics.units !== null &&
      proposal.metrics.minutes !== null,
  );
  if (measured.length === 0) return state;
  const ordered = [...measured].sort((left, right) =>
    left.semanticFingerprint.localeCompare(right.semanticFingerprint),
  );
  const verdicts = new Map<string, { status: "accepted" | "dominated"; reason: string }>();
  for (const candidate of ordered) {
    const dominator = ordered.find(
      (other) =>
        other.proposalId !== candidate.proposalId &&
        dominatesMetrics(other.metrics as LoopMetrics, candidate.metrics as LoopMetrics) &&
        assumptionsCover(other.assumptions, candidate.assumptions),
    );
    if (dominator) {
      verdicts.set(candidate.proposalId, {
        status: "dominated",
        reason: "dominated by " + dominator.title + " within the applicable assumptions",
      });
    } else {
      verdicts.set(candidate.proposalId, {
        status: "accepted",
        reason:
          "serves " +
          candidate.metrics?.units +
          " at " +
          (candidate.metrics?.minutes === null ? "unknown" : candidate.metrics?.minutes) +
          " minutes",
      });
    }
  }
  const proposals = state.proposals.map((proposal) => {
    const verdict = verdicts.get(proposal.proposalId);
    if (!verdict) return proposal;
    return { ...proposal, status: verdict.status, reason: verdict.reason };
  });
  const accepted = proposals
    .filter((proposal) => proposal.status === "accepted")
    .map((proposal) => proposal.proposalId);
  return { ...state, proposals, accepted };
}

function settle(
  state: LoopState,
  proposalId: string,
  patch: Partial<LoopProposal>,
  options: { charge: boolean; cost: number },
): LoopState {
  const round = options.charge ? state.rounds + 1 : state.rounds;
  const proposals = state.proposals.map((proposal) =>
    proposal.proposalId === proposalId
      ? {
          ...proposal,
          ...patch,
          round: options.charge ? round : proposal.round,
          charged: proposal.charged || options.charge,
        }
      : proposal,
  );
  const settled = state.settled.includes(proposalId)
    ? state.settled
    : [...state.settled, proposalId];
  const next: LoopState = {
    ...state,
    proposals,
    settled,
    rounds: options.charge ? round : state.rounds,
    replays: state.replays + (options.charge ? 1 : 0),
    spentMinutes: state.spentMinutes + (options.charge ? options.cost : 0),
  };
  return settleFrontier(next);
}

function finish(
  state: LoopState,
  status: LoopState["status"],
  kind: LoopStopKind,
  reason: string,
): LoopState {
  return {
    ...state,
    status,
    stopKind: kind,
    stoppingReason: reason,
    semanticFingerprint: runFingerprint(state),
    counterexamples: state.proposals.flatMap((proposal) => proposal.counterexamples),
    newCosts: state.proposals.flatMap((proposal) => proposal.newCosts),
    unresolvedEvidence: [...new Set(state.proposals.flatMap((proposal) => proposal.blockedOn))],
  };
}

export function advanceLoop(state: LoopState, request: LoopRequest): LoopState {
  if (state.status !== "running") return state;
  const next = state.proposals.find((proposal) => proposal.status === "pending");
  if (!next) {
    const blocked = state.proposals.filter(
      (proposal) => proposal.status === "blocked_pending_evidence",
    );
    if (blocked.length > 0) {
      // Re-check each blocked candidate: the evidence may have been decided since
      // it was set aside. A decided one goes back in the queue and is charged
      // once, when it is really replayed; one still undecided keeps the loop
      // paused with the reason, and costs nothing to look at again.
      const resolvable = new Set(
        blocked
          .filter((proposal) => {
            const preview =
              previewsOf(request).previews.find(
                (entry) => candidateFingerprint(entry) === proposal.semanticFingerprint,
              ) ?? null;
            const outcome = preview ? hardFailure(preview, request) : null;
            return !outcome?.blockedOn;
          })
          .map((proposal) => proposal.proposalId),
      );
      if (resolvable.size > 0) {
        return advanceLoop(
          {
            ...state,
            proposals: state.proposals.map((proposal) =>
              resolvable.has(proposal.proposalId)
                ? { ...proposal, status: "pending", reason: "", blockedOn: [] }
                : proposal,
            ),
          },
          request,
        );
      }
      return finish(
        state,
        "paused",
        "unknown_evidence",
        "unknown decisive evidence: " +
          [...new Set(blocked.flatMap((proposal) => proposal.blockedOn))].join(", "),
      );
    }
    return finish(
      state,
      "done",
      "complete",
      state.accepted.length > 0
        ? "accepted: " + state.accepted.length + " design(s)"
        : "no acceptable redesign",
    );
  }
  const unresolved = unresolvedEvidence(request);
  if (unresolved.length > 0) {
    return finish(
      state,
      "paused",
      "unknown_evidence",
      "unknown decisive evidence: " + unresolved.join(", "),
    );
  }
  // Re-resolve by candidate identity; nothing about the frozen baseline changes.
  const resolved =
    previewsOf(request).previews.find(
      (entry) => candidateFingerprint(entry) === next.semanticFingerprint,
    ) ?? null;
  if (!resolved) {
    return settle(
      state,
      next.proposalId,
      { status: "unresolved", reason: "the preview could not be resolved" },
      { charge: false, cost: 0 },
    );
  }
  if (!resolved.applicability.ok) {
    return settle(
      state,
      next.proposalId,
      {
        status: "rejected",
        reason: "not applicable: " + resolved.applicability.reasons.join(" "),
        assumptions: [...resolved.assumptions].sort(),
      },
      { charge: false, cost: 0 },
    );
  }
  const cost = request.minutesPerReplay ?? 1;
  if (
    state.replays >= state.budget.maxReplays ||
    state.spentMinutes + cost > state.budget.maxMinutes
  ) {
    return finish(
      state,
      "paused",
      "budget",
      "budget: " +
        state.replays +
        "/" +
        state.budget.maxReplays +
        " replays, " +
        state.spentMinutes +
        "/" +
        state.budget.maxMinutes +
        " minutes",
    );
  }
  const failure = hardFailure(resolved, request);
  if (failure?.blockedOn) {
    // Set aside, not retired, and not charged: nothing was replayed, and the same
    // candidate must be evaluable again once the condition is decided.
    return settle(
      state,
      next.proposalId,
      {
        status: "blocked_pending_evidence",
        reason: failure.reason,
        hardFailure: null,
        blockedOn: failure.blockedOn ?? [],
        counterexamples: [],
        counterexampleInputs: [],
      },
      { charge: false, cost: 0 },
    );
  }
  if (failure) {
    return settle(
      state,
      next.proposalId,
      {
        status: failure.unresolved ? "unresolved" : "rejected",
        reason: failure.reason,
        hardFailure: failure.unresolved ? null : failure.reason,
        blockedOn: [],
        counterexamples: failure.counterexamples,
        counterexampleInputs: failure.counterexampleInputs ?? [],
      },
      { charge: true, cost },
    );
  }
  const metrics = metricsOf(resolved, request);
  if (!metrics || metrics.units === null) {
    return settle(
      state,
      next.proposalId,
      {
        status: "unresolved",
        reason: "the design's release is unknown; decide its gate before accepting it",
        counterexamples: ["release unknown"],
      },
      { charge: true, cost },
    );
  }
  return settle(
    state,
    next.proposalId,
    { status: "accepted", metrics, assumptions: [...resolved.assumptions].sort() },
    { charge: true, cost },
  );
}

export function runLoop(request: LoopRequest, maxSteps = 50): LoopState {
  let state = startLoop(request);
  for (let step = 0; step < maxSteps && state.status === "running"; step += 1) {
    state = advanceLoop(state, request);
  }
  return state;
}

export function stopLoop(state: LoopState, reason: string): LoopState {
  return finish(state, "stopped", "operator_stop", reason);
}

export function resumeLoop(
  state: LoopState,
  budget: { maxReplays: number; maxMinutes: number },
): LoopState {
  return {
    ...state,
    status: "running",
    stoppingReason: null,
    stopKind: null,
    budget: { ...budget },
  };
}

/**
 * Add a revised candidate to a running loop. A revision points at the proposal it
 * answers and names the failure; a candidate with no failed parent is a new
 * proposal, not a revision, and is refused here rather than silently accepted.
 */
export function addCandidate(
  state: LoopState,
  request: LoopRequest,
  candidate: LoopCandidate,
): { state: LoopState; added: string | null; reason: string | null } {
  const preview =
    candidate.kind === "preset"
      ? previewMechanism(request.nodes, request.edges, candidate.presetId)
      : candidate.preview;
  if (!preview) return { state, added: null, reason: "the proposal could not be resolved" };
  const fingerprint = candidateFingerprint(preview);
  if (state.proposals.some((proposal) => proposal.semanticFingerprint === fingerprint)) {
    return {
      state: { ...state, duplicates: state.duplicates + 1 },
      added: null,
      reason: "duplicate proposals: this candidate is already in the run",
    };
  }
  const parentId = candidate.parentProposalId ?? null;
  const addresses = candidate.addresses ?? null;
  if ((parentId === null) !== (addresses === null)) {
    return {
      state,
      added: null,
      reason: "a revision names both the proposal it revises and the failure it answers",
    };
  }
  let parent: LoopProposal | null = null;
  if (parentId !== null) {
    parent = state.proposals.find((proposal) => proposal.proposalId === parentId) ?? null;
    if (!parent) return { state, added: null, reason: "that parent proposal is not in this run" };
    const failed =
      parent.status === "rejected" ||
      parent.status === "unresolved" ||
      parent.status === "dominated" ||
      parent.counterexamples.length > 0 ||
      Boolean(parent.hardFailure);
    if (!failed) {
      return {
        state,
        added: null,
        reason: "that proposal has not failed, so there is nothing for a revision to answer",
      };
    }
  }
  if (state.proposals.length >= state.maxProposals) {
    return { state, added: null, reason: "the proposal limit is reached" };
  }
  const proposal = makeProposal(preview, candidate.kind, parent, addresses);
  const proposals = [...state.proposals, proposal];
  return {
    state: {
      ...state,
      proposals,
      visitedPreviews: [...state.visitedPreviews, preview.previewId],
      parentProposalId: parent ? parent.proposalId : state.parentProposalId,
      semanticFingerprint: runFingerprint({ ...state, proposals }),
    },
    added: proposal.proposalId,
    reason: null,
  };
}

/**
 * What a proposal stores as its counterexamples: the words, then each exact
 * counterexample as one tagged line. The stored field stays a list of short
 * strings, so a notebook that predates structured counterexamples reads the same
 * column and a reader that does not know the tag simply sees one more line.
 */
export function counterexampleLines(
  proposal: Pick<LoopProposal, "counterexamples" | "counterexampleInputs">,
): string[] {
  return [
    ...proposal.counterexamples,
    ...proposal.counterexampleInputs.map((entry) => encodeCounterexample(entry)),
  ];
}

/** Split stored lines back into the prose and the exact counterexamples. */
export function splitCounterexampleLines(lines: ReadonlyArray<string>): {
  counterexamples: string[];
  counterexampleInputs: StressCounterexample[];
} {
  const counterexamples: string[] = [];
  const counterexampleInputs: StressCounterexample[] = [];
  for (const line of lines) {
    const decoded = decodeCounterexample(line);
    if (decoded) counterexampleInputs.push(decoded);
    else counterexamples.push(line);
  }
  return { counterexamples, counterexampleInputs };
}

/** The persisted shape: everything a reload needs, and nothing it must invent. */
export type LoopRunRecord = {
  run_id?: string | null;
  baseline_id: string;
  baseline_digest: string;
  objective: string;
  policy_version: string;
  max_proposals: number;
  max_rounds: number;
  /** The persisted budget is the API's shape; the live state uses camelCase. */
  budget: { max_replays: number; max_minutes: number };
  status: LoopState["status"];
  stop_kind: LoopStopKind;
  stopping_reason: string | null;
  rounds: number;
  replays: number;
  spent_minutes: number;
  duplicates: number;
  parent_proposal_id: string | null;
  semantic_fingerprint: string;
  counterexamples: string[];
  new_costs: string[];
  unresolved_evidence: string[];
  accepted: string[];
  settled: string[];
  visited_previews: string[];
  proposals: Array<{
    proposal_id: string;
    title: string;
    source: "preset" | "preview";
    status: LoopProposalStatus;
    reason: string;
    preview_id: string | null;
    hard_failure: string | null;
    blocked_on: string[];
    counterexamples: string[];
    new_costs: string[];
    metrics: LoopMetrics | null;
    assumptions: string[];
    parent_proposal_id: string | null;
    addresses: string | null;
    semantic_fingerprint: string;
    round: number;
    charged: boolean;
  }>;
};

export function serializeLoopRun(state: LoopState, runId: string | null = null): LoopRunRecord {
  return {
    run_id: runId,
    baseline_id: state.baselineId,
    baseline_digest: state.baselineDigest,
    objective: state.objective,
    policy_version: state.policyVersion,
    max_proposals: state.maxProposals,
    max_rounds: state.maxRounds,
    budget: {
      max_replays: state.budget.maxReplays,
      max_minutes: state.budget.maxMinutes,
    },
    status: state.status,
    stop_kind: state.stopKind,
    stopping_reason: state.stoppingReason,
    rounds: state.rounds,
    replays: state.replays,
    spent_minutes: state.spentMinutes,
    duplicates: state.duplicates,
    parent_proposal_id: state.parentProposalId,
    semantic_fingerprint: state.semanticFingerprint,
    counterexamples: [...state.counterexamples],
    new_costs: [...state.newCosts],
    unresolved_evidence: [...state.unresolvedEvidence],
    accepted: [...state.accepted],
    settled: [...state.settled],
    visited_previews: [...state.visitedPreviews],
    proposals: state.proposals.map((proposal) => ({
      proposal_id: proposal.proposalId,
      title: proposal.title,
      source: proposal.source,
      status: proposal.status,
      reason: proposal.reason,
      preview_id: proposal.previewId,
      hard_failure: proposal.hardFailure,
      blocked_on: [...proposal.blockedOn],
      counterexamples: counterexampleLines(proposal),
      new_costs: [...proposal.newCosts],
      metrics: proposal.metrics ? { ...proposal.metrics } : null,
      assumptions: [...proposal.assumptions],
      parent_proposal_id: proposal.parentProposalId,
      addresses: proposal.addresses,
      semantic_fingerprint: proposal.semanticFingerprint,
      round: proposal.round,
      charged: proposal.charged,
    })),
  };
}

export function restoreLoopRun(record: LoopRunRecord): LoopState {
  const proposals: LoopProposal[] = record.proposals.map((proposal) => ({
    proposalId: proposal.proposal_id,
    title: proposal.title,
    source: proposal.source,
    status: proposal.status,
    reason: proposal.reason,
    previewId: proposal.preview_id,
    hardFailure: proposal.hard_failure,
    blockedOn: [...proposal.blocked_on],
    ...splitCounterexampleLines(proposal.counterexamples),
    newCosts: [...proposal.new_costs],
    metrics: proposal.metrics ? { ...proposal.metrics } : null,
    assumptions: [...proposal.assumptions],
    parentProposalId: proposal.parent_proposal_id,
    addresses: proposal.addresses,
    semanticFingerprint: proposal.semantic_fingerprint,
    round: proposal.round,
    charged: proposal.charged,
  }));
  return {
    baselineId: record.baseline_id,
    baselineDigest: record.baseline_digest,
    objective: record.objective,
    policyVersion: record.policy_version,
    status: record.status,
    stoppingReason: record.stopping_reason,
    stopKind: record.stop_kind,
    budget: {
      maxReplays: record.budget.max_replays,
      maxMinutes: record.budget.max_minutes,
    },
    maxProposals: record.max_proposals,
    maxRounds: record.max_rounds,
    spentMinutes: record.spent_minutes,
    replays: record.replays,
    duplicates: record.duplicates,
    rounds: record.rounds,
    proposals,
    settled: [...record.settled],
    accepted: [...record.accepted],
    visitedPreviews: [...record.visited_previews],
    parentProposalId: record.parent_proposal_id,
    semanticFingerprint: record.semantic_fingerprint,
    counterexamples: [...record.counterexamples],
    newCosts: [...record.new_costs],
    unresolvedEvidence: [...record.unresolved_evidence],
  };
}

/** The one-line outcome a screen or a receipt can show. */
export function loopStatement(state: LoopState): string {
  const counts = {
    accepted: state.proposals.filter((proposal) => proposal.status === "accepted").length,
    rejected: state.proposals.filter((proposal) => proposal.status === "rejected").length,
    dominated: state.proposals.filter((proposal) => proposal.status === "dominated").length,
    unresolved: state.proposals.filter((proposal) => proposal.status === "unresolved").length,
    blocked: state.proposals.filter((proposal) => proposal.status === "blocked_pending_evidence")
      .length,
  };
  const headline =
    state.status === "done" && counts.accepted === 0
      ? "no acceptable redesign"
      : state.stoppingReason ?? "running";
  return (
    state.status +
    ": " +
    headline +
    " - " +
    counts.accepted +
    " accepted, " +
    counts.dominated +
    " dominated, " +
    counts.rejected +
    " rejected, " +
    counts.unresolved +
    " unresolved, " +
    counts.blocked +
    " blocked pending evidence"
  );
}
