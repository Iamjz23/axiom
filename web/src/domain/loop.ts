import { projectGraph } from "./project";
import { previewMechanism, type MechanismPreview } from "./mechanisms";
import { runStressSuite } from "./stress";
import { projectRouted } from "./routedProjection";
import type { BoardEdge, BoardNode } from "./types";

/**
 * The failure-seeking loop (handbook M5.2).
 *
 * propose → validate → replay → challenge → decide, against one frozen baseline
 * and identical cases. A candidate is eliminated only for a predeclared hard
 * failure or for domination by an accepted design under the applicable
 * assumptions. The loop keeps the counterexamples, the newly introduced costs,
 * the unresolved evidence questions and the reason it stopped. It can pause and
 * resume without applying an edit or charging a settled replay twice.
 */
export type LoopCandidate =
  | { kind: "preset"; presetId: string }
  | { kind: "preview"; preview: MechanismPreview };

export type LoopRequest = {
  baselineId: string;
  nodes: BoardNode[];
  edges: BoardEdge[];
  requestedUnits: number;
  candidates: LoopCandidate[];
  budget: { maxReplays: number; maxMinutes: number };
  /** Minutes charged for one candidate replay. */
  minutesPerReplay?: number;
  /** Gate ids that must be decided before a design is acceptable. */
  hardGates?: string[];
  /** Stress scenarios whose failure is a hard failure. */
  hardScenarios?: string[];
  /** Evidence node ids that must be reviewed before any replay. */
  decisiveEvidence?: string[];
};

export type LoopProposal = {
  proposalId: string;
  title: string;
  source: "preset" | "preview";
  /**
   * `blocked_pending_evidence` is not a retirement: a hard condition has no
   * value yet (handbook AI-2), so the candidate stays on the table until the
   * condition is decided. Only a KNOWN failure is `rejected`.
   */
  status:
    | "pending"
    | "accepted"
    | "rejected"
    | "dominated"
    | "unresolved"
    | "blocked_pending_evidence";
  reason: string;
  previewId: string | null;
  hardFailure: string | null;
  /** The hard conditions whose value is missing; empty unless blocked. */
  blockedOn: string[];
  counterexamples: string[];
  newCosts: string[];
  metrics: { units: number | null; minutes: number | null } | null;
};

export type LoopState = {
  baselineId: string;
  status: "running" | "paused" | "stopped" | "done";
  stoppingReason: string | null;
  budget: { maxReplays: number; maxMinutes: number };
  spentMinutes: number;
  replays: number;
  duplicates: number;
  proposals: LoopProposal[];
  settled: string[];
  accepted: string[];
  visitedPreviews: string[];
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
    if (seen.has(preview.previewId)) {
      duplicates += 1;
      continue;
    }
    seen.add(preview.previewId);
    previews.push(preview);
  }
  return { previews, duplicates };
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
    status: previews.length === 0 ? "stopped" : "running",
    stoppingReason:
      previews.length === 0
        ? duplicates > 0
          ? "duplicate proposals"
          : "no proposals"
        : null,
    budget: { ...request.budget },
    spentMinutes: 0,
    replays: 0,
    duplicates,
    proposals: previews.map((preview) => ({
      proposalId: preview.previewId,
      title: preview.title,
      source: sourceFor(preview.previewId),
      status: "pending",
      reason: "",
      previewId: preview.previewId,
      hardFailure: null,
      blockedOn: [],
      counterexamples: [],
      newCosts: [preview.addedBurden],
      metrics: null,
    })),
    settled: [],
    accepted: [],
    visitedPreviews: previews.map((preview) => preview.previewId),
  };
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
 * `Number(null ?? 0)` read an unknown pool as zero minutes and let a design with
 * a hole in it look the cheapest (R1-6).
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

type Metrics = { units: number | null; minutes: number | null };

/**
 * `held` dominates `candidate` only when both known measures are at least as good.
 * An unknown measure on either side is not comparable: it neither dominates nor is
 * dominated (the old `?? Infinity` made an unknown time the worst possible, so any
 * accepted design "dominated" a candidate whose time was merely unknown).
 */
export function dominatesMetrics(held: Metrics, candidate: Metrics): boolean {
  if (held.units === null || candidate.units === null) return false;
  if (held.minutes === null || candidate.minutes === null) return false;
  return held.units >= candidate.units && held.minutes <= candidate.minutes;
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
    (edge) => !preview.removeEdges.includes(edge.id) && !preview.addEdges.some((added) => added.id === edge.id),
  );
  return {
    nodes: [...patched.filter((node) => !preview.addNodes.some((added) => added.id === node.id)), ...preview.addNodes],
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
  unresolved?: boolean;
  /** Hard gates with no decided value: blocked, not failed. */
  blockedOn?: string[];
};

/**
 * A known failure retires; a missing value blocks (handbook AI-2). A gate that is
 * `fail`, or absent from the design altogether, is a known violation. A gate
 * that is `unknown` has no value, so the candidate is blocked pending evidence
 * unless some other hard condition is already known to fail.
 */
function hardFailure(preview: MechanismPreview, request: LoopRequest): HardOutcome | null {
  const applied = applyPreviewTo(request.nodes, request.edges, preview);
  const blockedOn: string[] = [];
  for (const gateId of request.hardGates ?? []) {
    const gate = applied.nodes
      .flatMap((node) => node.data.gates ?? [])
      .find((entry) => entry.id === gateId);
    if (!gate) {
      return { reason: "hard failure: gate " + gateId + " is not on the design", counterexamples: [] };
    }
    if (gate.state === "unknown") {
      blockedOn.push(gateId);
      continue;
    }
    if (gate.state !== "pass") {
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
        reason: "hard failure: " + failed.title + " — " + failed.reason,
        counterexamples: [failed.reason],
      };
    }
  }
  if (blockedOn.length > 0) {
    return {
      reason: "blocked pending evidence: " + blockedOn.join(", ") + " has no decided value",
      counterexamples: [],
      blockedOn,
    };
  }
  return null;
}

export function advanceLoop(state: LoopState, request: LoopRequest): LoopState {
  if (state.status !== "running") return state;
  const next = state.proposals.find((proposal) => proposal.status === "pending");
  if (!next) {
    const blocked = state.proposals.filter(
      (proposal) => proposal.status === "blocked_pending_evidence",
    );
    if (blocked.length > 0) {
      // Re-check each blocked candidate: the evidence may have been decided
      // since it was set aside. A decided one goes back in the queue and is
      // charged once, when it is really replayed; one still undecided keeps the
      // loop paused with the reason, and costs nothing to look at again.
      const resolvable = new Set(
        blocked
          .filter((proposal) => {
            const preview =
              previewsOf(request).previews.find((entry) => entry.previewId === proposal.proposalId) ??
              null;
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
      return {
        ...state,
        status: "paused",
        stoppingReason:
          "unknown decisive evidence: " +
          [...new Set(blocked.flatMap((proposal) => proposal.blockedOn))].join(", "),
      };
    }
    return {
      ...state,
      status: "done",
      stoppingReason:
        state.accepted.length > 0
          ? "accepted: " + state.accepted.length + " design(s)"
          : "no acceptable redesign",
    };
  }
  const unresolved = unresolvedEvidence(request);
  if (unresolved.length > 0) {
    return {
      ...state,
      status: "paused",
      stoppingReason: "unknown decisive evidence: " + unresolved.join(", "),
    };
  }
  // Re-resolve by proposal identity; nothing about the frozen baseline changes.
  const resolved =
    previewsOf(request).previews.find((entry) => entry.previewId === next.proposalId) ?? null;
  if (!resolved) {
    return {
      ...state,
      proposals: state.proposals.map((proposal) =>
        proposal.proposalId === next.proposalId
          ? { ...proposal, status: "unresolved", reason: "the preview could not be resolved" }
          : proposal,
      ),
      settled: [...state.settled, next.proposalId],
    };
  }
  if (!resolved.applicability.ok) {
    return {
      ...state,
      proposals: state.proposals.map((proposal) =>
        proposal.proposalId === next.proposalId
          ? {
              ...proposal,
              status: "rejected",
              reason: "not applicable: " + resolved.applicability.reasons.join(" "),
            }
          : proposal,
      ),
      settled: [...state.settled, next.proposalId],
    };
  }
  const cost = request.minutesPerReplay ?? 1;
  if (state.replays >= state.budget.maxReplays || state.spentMinutes + cost > state.budget.maxMinutes) {
    return {
      ...state,
      status: "paused",
      stoppingReason:
        "budget: " + state.replays + "/" + state.budget.maxReplays + " replays, " +
        state.spentMinutes + "/" + state.budget.maxMinutes + " minutes",
    };
  }
  const failure = hardFailure(resolved, request);
  if (failure?.blockedOn) {
    // Set aside, not retired, and not charged: nothing was replayed, and the
    // same candidate must be evaluable again once the condition is decided.
    return {
      ...state,
      proposals: state.proposals.map((proposal) =>
        proposal.proposalId === next.proposalId
          ? {
              ...proposal,
              status: "blocked_pending_evidence",
              reason: failure.reason,
              hardFailure: null,
              blockedOn: failure.blockedOn ?? [],
              counterexamples: [],
            }
          : proposal,
      ),
    };
  }
  if (failure) {
    return {
      ...state,
      replays: state.replays + 1,
      spentMinutes: state.spentMinutes + cost,
      settled: [...state.settled, next.proposalId],
      proposals: state.proposals.map((proposal) =>
        proposal.proposalId === next.proposalId
          ? {
              ...proposal,
              status: failure.unresolved ? "unresolved" : "rejected",
              reason: failure.reason,
              hardFailure: failure.unresolved ? null : failure.reason,
              blockedOn: [],
              counterexamples: failure.counterexamples,
            }
          : proposal,
      ),
    };
  }
  const metrics = metricsOf(resolved, request);
  if (!metrics || metrics.units === null) {
    return {
      ...state,
      replays: state.replays + 1,
      spentMinutes: state.spentMinutes + cost,
      settled: [...state.settled, next.proposalId],
      proposals: state.proposals.map((proposal) =>
        proposal.proposalId === next.proposalId
          ? {
              ...proposal,
              status: "unresolved",
              reason: "the design's release is unknown; decide its gate before accepting it",
              counterexamples: ["release unknown"],
            }
          : proposal,
      ),
    };
  }
  const dominatedBy = state.proposals.find(
    (proposal) =>
      proposal.status === "accepted" &&
      proposal.metrics !== null &&
      dominatesMetrics(proposal.metrics, metrics),
  );
  if (dominatedBy) {
    return {
      ...state,
      replays: state.replays + 1,
      spentMinutes: state.spentMinutes + cost,
      settled: [...state.settled, next.proposalId],
      proposals: state.proposals.map((proposal) =>
        proposal.proposalId === next.proposalId
          ? {
              ...proposal,
              status: "dominated",
              reason: "dominated by " + dominatedBy.title + " within the applicable assumptions",
              metrics,
            }
          : proposal,
      ),
    };
  }
  return {
    ...state,
    replays: state.replays + 1,
    spentMinutes: state.spentMinutes + cost,
    settled: [...state.settled, next.proposalId],
    accepted: [...state.accepted, next.proposalId],
    proposals: state.proposals.map((proposal) =>
      proposal.proposalId === next.proposalId
        ? { ...proposal, status: "accepted", reason: "serves " + metrics.units + " at " + (metrics.minutes === null ? "unknown" : metrics.minutes) + " minutes", metrics }
        : proposal,
    ),
  };
}

export function runLoop(request: LoopRequest, maxSteps = 50): LoopState {
  let state = startLoop(request);
  for (let step = 0; step < maxSteps && state.status === "running"; step += 1) {
    state = advanceLoop(state, request);
  }
  return state;
}

export function stopLoop(state: LoopState, reason: string): LoopState {
  return { ...state, status: "stopped", stoppingReason: reason };
}

export function resumeLoop(state: LoopState, budget: { maxReplays: number; maxMinutes: number }): LoopState {
  return { ...state, status: "running", stoppingReason: null, budget: { ...budget } };
}
