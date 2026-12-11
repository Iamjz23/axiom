import { describe, expect, it } from "vitest";
import { packById } from "../../src/domain/packs";
import { instantiatePack } from "../../src/domain/packs/instantiate";
import {
  HARD_STRESS_SCENARIOS,
  LOOP_POLICY_VERSION,
  addCandidate,
  advanceLoop,
  assumptionsCover,
  candidateFingerprint,
  counterexampleLines,
  declaredDecisiveEvidence,
  declaredHardScenarios,
  dominatesMetrics,
  loopStatement,
  restoreLoopRun,
  resumeLoop,
  runLoop,
  serializeLoopRun,
  startLoop,
  stopLoop,
  totalMinutes,
  type LoopRequest,
} from "../../src/domain/loop";
import { previewMechanism, type MechanismPreview } from "../../src/domain/mechanisms";
import { projectRouted } from "../../src/domain/routedProjection";
import { BUYER_FEE_GATE, replayStressInputs } from "../../src/domain/stress";
import type { BoardNode } from "../../src/domain/types";

/**
 * Handbook M5.2 / AI-2, drift D-41: propose -> validate -> replay -> challenge ->
 * decide against one frozen baseline. An undecided hard gate is blocked pending
 * evidence, never a retirement; domination is order-independent and only within
 * the assumptions both designs carry; a revision names its parent and the failure
 * it answers; a resumed run does not charge a settled replay twice.
 */
function request(overrides: Partial<LoopRequest> = {}): LoopRequest {
  const pack = packById("ap-exception")!;
  const seed = instantiatePack(pack);
  return {
    baselineId: "ap-exception@1",
    baselineDigest: "digest-ap-exception-1",
    objective: "Serve the same AP week with fewer review minutes.",
    nodes: seed.nodes,
    edges: seed.edges,
    requestedUnits: 20,
    candidates: [{ kind: "preset", presetId: "collect_earlier" }],
    budget: { maxReplays: 4, maxMinutes: 10 },
    ...overrides,
  };
}

/** The assist preview with its added gate set to a stated state. */
function assistWith(base: LoopRequest, state: "pass" | "fail" | "unknown", extraGate?: string) {
  const preview = previewMechanism(base.nodes, base.edges, "assist_and_review")!;
  return {
    ...preview,
    previewId: "manual-assist-" + state + (extraGate ?? ""),
    // The route-side gate patch is what leaves the release undecided; the state
    // under test is the one on the added machine step.
    patches: preview.patches.filter((patch) => patch.field !== "gates"),
    addNodes: preview.addNodes.map((node) => ({
      ...node,
      data: {
        ...node.data,
        gates: [
          ...(node.data.gates ?? []).map((gate) =>
            gate.id === "machine_output_checked" ? { ...gate, state } : gate,
          ),
          ...(extraGate ? [{ id: extraGate, state: "unknown" as const }] : []),
        ],
      },
    })),
  };
}

/** A preview that releases: the collected-earlier route with its gate patch removed. */
function decided(base: LoopRequest, previewId = "manual-decided"): MechanismPreview {
  const preview = previewMechanism(base.nodes, base.edges, "collect_earlier")!;
  return {
    ...preview,
    previewId,
    patches: preview.patches.filter((patch) => patch.field !== "gates"),
  };
}

function slowerThan(preview: MechanismPreview, extraSeconds: number, previewId: string): MechanismPreview {
  let bumped = false;
  return {
    ...preview,
    previewId,
    patches: preview.patches.map((patch) => {
      if (bumped || patch.field !== "activeSeconds") return patch;
      bumped = true;
      return { ...patch, after: Number(patch.after) + extraSeconds };
    }),
  };
}

describe("the failure-seeking loop", () => {
  it("keeps an undecided release unresolved instead of accepting it", () => {
    const state = runLoop(request());
    const proposal = state.proposals[0];
    expect(proposal.status).toBe("unresolved");
    expect(proposal.reason).toContain("release is unknown");
    expect(state.stoppingReason).toBe("no acceptable redesign");
    expect(state.status).toBe("done");
    expect(state.stopKind).toBe("complete");
  });

  it("records the policy version, the objective and the frozen baseline digest", () => {
    const state = runLoop(request());
    expect(state.policyVersion).toBe(LOOP_POLICY_VERSION);
    expect(state.objective).toContain("AP week");
    expect(state.baselineDigest).toBe("digest-ap-exception-1");
    expect(state.semanticFingerprint).toMatch(/^loop-[0-9a-f]{16}$/);
    // Every proposal carries its content identity, not its display name.
    for (const proposal of state.proposals) {
      expect(proposal.semanticFingerprint).toMatch(/^candidate-[0-9a-f]{16}$/);
    }
    expect(loopStatement(state)).toContain("no acceptable redesign");
  });

  it("accepts a decided design and retires the slower one", () => {
    const base = request({ requestedUnits: 10 });
    const fast = decided(base);
    const slow = slowerThan(fast, 10, "manual-slower");
    const state = runLoop({
      ...base,
      candidates: [
        { kind: "preview", preview: fast },
        { kind: "preview", preview: slow },
      ],
    });
    expect(state.status).toBe("done");
    expect(state.proposals[0].status).toBe("accepted");
    expect(state.proposals[0].metrics?.units).toBeGreaterThan(0);
    expect(state.proposals[1].status).toBe("dominated");
    expect(state.proposals[1].reason).toContain("dominated by");
    expect(state.proposals[0].newCosts.join(" ")).toContain("requester");
    expect(state.stoppingReason).toContain("accepted");
  });

  it("is order-independent: the same candidates in either order reach the same verdicts", () => {
    const base = request({ requestedUnits: 10 });
    const fast = decided(base, "manual-fast");
    const slow = slowerThan(fast, 10, "manual-slow");
    const forward = runLoop({
      ...base,
      candidates: [
        { kind: "preview", preview: fast },
        { kind: "preview", preview: slow },
      ],
    });
    const backward = runLoop({
      ...base,
      candidates: [
        { kind: "preview", preview: slow },
        { kind: "preview", preview: fast },
      ],
    });
    const verdicts = (state: typeof forward) =>
      Object.fromEntries(state.proposals.map((proposal) => [proposal.proposalId, proposal.status]));
    expect(verdicts(backward)).toEqual(verdicts(forward));
    // The better design survives whichever order it arrived in.
    expect(verdicts(forward)["manual-fast"]).toBe("accepted");
    expect(verdicts(forward)["manual-slow"]).toBe("dominated");
    expect(backward.accepted).toEqual(["manual-fast"]);
  });

  it("dominates only within the assumptions both designs carry", () => {
    const base = request({ requestedUnits: 10 });
    const fast = decided(base, "manual-fast");
    const slow = slowerThan(fast, 10, "manual-slow");
    // The faster design needs one more assumption than the slower one: it cannot
    // retire it, because the comparison would then be against a weaker premise.
    const conditional = { ...fast, assumptions: ["the reviewer has spare minutes"] };
    const state = runLoop({
      ...base,
      candidates: [
        { kind: "preview", preview: conditional },
        { kind: "preview", preview: slow },
      ],
    });
    expect(state.proposals[0].status).toBe("accepted");
    expect(state.proposals[1].status).toBe("accepted");
    expect(assumptionsCover(["a"], ["a", "b"])).toBe(true);
    expect(assumptionsCover(["a", "c"], ["a"])).toBe(false);
  });

  it("never lets an unknown measure dominate or be dominated", () => {
    const known = { units: 10, minutes: 5 };
    expect(dominatesMetrics(known, { units: 10, minutes: 6 })).toBe(true);
    expect(dominatesMetrics(known, { units: 9, minutes: 6 })).toBe(true);
    // Equal on both measures is not domination: two identical designs cannot
    // each retire the other, so the frontier stays order-free.
    expect(dominatesMetrics(known, { units: 10, minutes: 5 })).toBe(false);
    expect(dominatesMetrics(known, { units: 10, minutes: null })).toBe(false);
    expect(dominatesMetrics({ units: null, minutes: 1 }, known)).toBe(false);
  });

  it("retires a candidate whose hard gate is KNOWN to fail, keeping the counterexample", () => {
    const base = request({ hardGates: ["machine_output_checked"] });
    const state = runLoop({
      ...base,
      candidates: [{ kind: "preview", preview: assistWith(base, "fail") }],
    });
    const proposal = state.proposals[0];
    expect(proposal.status).toBe("rejected");
    expect(proposal.reason).toContain("hard failure");
    expect(proposal.hardFailure).toContain("machine_output_checked is fail");
    expect(proposal.counterexamples).toEqual(["machine_output_checked is fail"]);
    expect(state.replays).toBe(1);
    expect(state.stoppingReason).toBe("no acceptable redesign");
  });

  it("blocks, and does not retire, a candidate whose hard gate has no value yet", () => {
    const base = request({ hardGates: ["machine_output_checked"] });
    const state = runLoop({
      ...base,
      candidates: [{ kind: "preset", presetId: "assist_and_review" }],
    });
    const proposal = state.proposals[0];
    expect(proposal.status).toBe("blocked_pending_evidence");
    expect(proposal.status).not.toBe("rejected");
    expect(proposal.hardFailure).toBeNull();
    expect(proposal.blockedOn).toEqual(["machine_output_checked"]);
    expect(proposal.reason).toContain("blocked pending evidence");
    expect(state.status).toBe("paused");
    expect(state.stopKind).toBe("unknown_evidence");
    expect(state.stoppingReason).toBe("unknown decisive evidence: machine_output_checked");
    expect(state.accepted).toEqual([]);
    expect(state.unresolvedEvidence).toEqual(["machine_output_checked"]);
    // Nothing was replayed, so nothing was charged.
    expect(state.replays).toBe(0);
    expect(state.spentMinutes).toBe(0);
  });

  it("blocks on a preset's own protected gate when the caller honours it", () => {
    const base = request();
    const state = runLoop({
      ...base,
      honorProtectedGates: true,
      candidates: [{ kind: "preset", presetId: "assist_and_review" }],
    });
    const proposal = state.proposals[0];
    expect(proposal.status).toBe("blocked_pending_evidence");
    expect(proposal.blockedOn).toEqual(["machine_output_checked"]);
    expect(proposal.hardFailure).toBeNull();
    expect(state.status).toBe("paused");
    expect(state.stopKind).toBe("unknown_evidence");
  });

  it("treats a decided gate and an undecided one as one candidate", () => {
    // A gate's state is evidence about the week. Deciding it must not rename the
    // candidate, or a run paused on that evidence could never re-check it.
    const base = request();
    const withGateState = (state: "pass" | "unknown") =>
      base.nodes.map((node) => ({
        ...node,
        data: {
          ...node.data,
          gates: (node.data.gates ?? []).map((gate) =>
            gate.id === "authorized_release" ? { ...gate, state } : gate,
          ),
        },
      }));
    const unknownNodes = withGateState("unknown");
    const unknown = previewMechanism(unknownNodes, base.edges, "collect_earlier")!;
    const decided = {
      ...unknown,
      patches: unknown.patches.map((patch) =>
        patch.field === "gates"
          ? {
              ...patch,
              after: (patch.after as Array<Record<string, unknown>>).map((gate) => ({
                ...gate,
                state: "pass",
              })),
            }
          : patch,
      ),
    };
    expect(candidateFingerprint(decided)).toBe(candidateFingerprint(unknown));

    const blockedState = runLoop({
      ...base,
      nodes: unknownNodes,
      hardGates: ["authorized_release"],
      candidates: [{ kind: "preview", preview: unknown }],
    });
    expect(blockedState.status).toBe("paused");
    expect(blockedState.stopKind).toBe("unknown_evidence");
    const decidedRequest = {
      ...base,
      nodes: withGateState("pass"),
      hardGates: [],
      candidates: [{ kind: "preview" as const, preview: decided }],
    };
    const rechecked = advanceLoop(
      resumeLoop(blockedState, blockedState.budget),
      decidedRequest,
    );
    // The decided evidence is now visible to this same candidate: it re-checks
    // and settles by replay, rather than being stranded as a second proposal.
    expect(rechecked.proposals[0].status).toBe("accepted");
    expect(rechecked.proposals[0].charged).toBe(true);
    expect(rechecked.replays).toBe(1);
  });

  it("lets a known failure win over a missing value on another hard gate", () => {
    const base = request({ hardGates: ["late_check", "machine_output_checked"] });
    const state = runLoop({
      ...base,
      candidates: [{ kind: "preview", preview: assistWith(base, "fail", "late_check") }],
    });
    expect(state.proposals[0].status).toBe("rejected");
    expect(state.proposals[0].blockedOn).toEqual([]);
  });

  it("evaluates a blocked candidate once, after its evidence is decided, and charges it once", () => {
    const base = request({ hardGates: ["machine_output_checked"], requestedUnits: 10 });
    const blockedPreview = assistWith(base, "unknown");
    const blockedRequest = {
      ...base,
      candidates: [{ kind: "preview" as const, preview: blockedPreview }],
    };
    const decidedPreview = { ...assistWith(base, "pass"), previewId: blockedPreview.previewId };
    const decidedRequest = {
      ...base,
      candidates: [{ kind: "preview" as const, preview: decidedPreview }],
    };
    const paused = runLoop(blockedRequest);
    expect(paused.proposals[0].status).toBe("blocked_pending_evidence");
    const again = advanceLoop(resumeLoop(paused, paused.budget), blockedRequest);
    expect(again.status).toBe("paused");
    expect(again.replays).toBe(0);

    const continued = advanceLoop(resumeLoop(paused, paused.budget), decidedRequest);
    expect(continued.proposals[0].status).toBe("accepted");
    expect(continued.proposals[0].blockedOn).toEqual([]);
    expect(continued.replays).toBe(1);
    expect(continued.settled).toEqual([blockedPreview.previewId]);
    expect(continued.rounds).toBe(1);
    expect(advanceLoop(continued, decidedRequest).status).toBe("done");
  });

  it("stops on duplicates without charging a second replay", () => {
    const base = request();
    const preview = previewMechanism(base.nodes, base.edges, "collect_earlier")!;
    const state = runLoop({
      ...base,
      candidates: [
        { kind: "preview", preview },
        { kind: "preset", presetId: "collect_earlier" },
      ],
    });
    expect(state.duplicates).toBe(1);
    expect(state.proposals).toHaveLength(1);
    expect(state.replays).toBe(1);
  });

  it("treats the same edits under another preview id as one candidate", () => {
    const base = request();
    const preview = previewMechanism(base.nodes, base.edges, "collect_earlier")!;
    const copy = { ...preview, previewId: "manual-copy-of-the-same-edits" };
    expect(candidateFingerprint(copy)).toBe(candidateFingerprint(preview));
    const state = runLoop({
      ...base,
      candidates: [
        { kind: "preview", preview },
        { kind: "preview", preview: copy },
      ],
    });
    expect(state.duplicates).toBe(1);
    expect(state.proposals).toHaveLength(1);
    expect(state.replays).toBe(1);
  });

  it("terminates on budget and resumes without charging a settled replay twice", () => {
    const two = request({
      candidates: [
        { kind: "preset", presetId: "collect_earlier" },
        { kind: "preset", presetId: "assist_and_review" },
      ],
      budget: { maxReplays: 1, maxMinutes: 10 },
    });
    const state = runLoop(two);
    expect(state.status).toBe("paused");
    expect(state.stopKind).toBe("budget");
    expect(state.stoppingReason).toContain("budget");
    expect(state.replays).toBe(1);

    const resumed = advanceLoop(resumeLoop(state, { maxReplays: 3, maxMinutes: 10 }), two);
    expect(resumed.replays).toBe(2);
    expect(resumed.spentMinutes).toBe(2);
    expect(resumed.settled.slice(0, 1)).toEqual(state.settled.slice(0, 1));
  });

  it("pauses on unknown decisive evidence before any replay", () => {
    const base = request();
    const assumed = base.nodes.find(
      (node) => node.data.family === "evidence" && node.data.review !== "supported",
    )!;
    const state = runLoop({ ...base, decisiveEvidence: [assumed.id] });
    expect(state.status).toBe("paused");
    expect(state.stopKind).toBe("unknown_evidence");
    expect(state.stoppingReason).toContain("unknown decisive evidence");
    expect(state.replays).toBe(0);
    expect(state.spentMinutes).toBe(0);
  });

  it("stops when the operator stops it, and never edits the frozen baseline", () => {
    const base = request();
    const before = JSON.stringify({ nodes: base.nodes, edges: base.edges });
    const paused = stopLoop(startLoop(base), "operator stopped");
    expect(paused.status).toBe("stopped");
    expect(paused.stoppingReason).toBe("operator stopped");
    expect(paused.stopKind).toBe("operator_stop");
    runLoop(base);
    expect(JSON.stringify({ nodes: base.nodes, edges: base.edges })).toBe(before);
  });

  it("does not pass a declared hard scenario it cannot evaluate", () => {
    const base = request();
    const state = runLoop({
      ...base,
      candidates: [{ kind: "preview", preview: decided(base, "manual-uncheckable") }],
      hardScenarios: ["reviewer_absent"],
    });
    expect(state.proposals[0].status).toBe("unresolved");
    expect(state.proposals[0].reason).toContain("cannot be evaluated");
  });

  it("returns no acceptable redesign when nothing applies", () => {
    const retail = instantiatePack(packById("retail-order")!);
    const state = runLoop(
      request({
        nodes: retail.nodes,
        edges: retail.edges,
        requestedUnits: 6,
        candidates: [{ kind: "preset", presetId: "collect_earlier" }],
      }),
    );
    expect(state.status).toBe("done");
    expect(state.accepted).toEqual([]);
    expect(state.stoppingReason).toBe("no acceptable redesign");
    expect(state.proposals[0].reason).toContain("not applicable");
    expect(state.replays).toBe(0);
  });

  it("records a revision with its parent and the failure it answers", () => {
    const base = request({ hardGates: ["machine_output_checked"] });
    const rejected = runLoop({
      ...base,
      candidates: [{ kind: "preview", preview: assistWith(base, "fail") }],
    });
    const parent = rejected.proposals[0];
    expect(parent.status).toBe("rejected");
    // A genuinely different design that keeps the gate and passes it: the same
    // design with its gate merely decided would be the same candidate (duplicate).
    const revisionBase = assistWith(base, "pass");
    const revision = {
      ...revisionBase,
      previewId: "manual-assist-with-fallback",
      patches: [
        ...revisionBase.patches,
        {
          nodeId: "ap-release",
          field: "activeSeconds",
          before: 122,
          after: 123,
          label: "Manual fallback: one more second when the draft fails",
        },
      ],
    };
    const added = addCandidate(rejected, base, {
      kind: "preview",
      preview: revision,
      parentProposalId: parent.proposalId,
      addresses: parent.hardFailure ?? undefined,
    });
    expect(added.added).toBe(revision.previewId);
    expect(added.state.parentProposalId).toBe(parent.proposalId);
    const revised = added.state.proposals.at(-1)!;
    expect(revised.parentProposalId).toBe(parent.proposalId);
    expect(revised.addresses).toContain("machine_output_checked");

    const settled = advanceLoop(resumeLoop(added.state, added.state.budget), {
      ...base,
      candidates: [
        { kind: "preview", preview: assistWith(base, "fail") },
        { kind: "preview", preview: revision },
      ],
    });
    expect(settled.proposals.at(-1)!.status).toBe("accepted");
  });

  it("refuses a revision of a proposal that has not failed", () => {
    const base = request({ requestedUnits: 10 });
    const fast = decided(base, "manual-fast");
    const accepted = runLoop({ ...base, candidates: [{ kind: "preview", preview: fast }] });
    expect(accepted.proposals[0].status).toBe("accepted");
    const other = slowerThan(decided(base, "manual-other"), 10, "manual-other");
    const refused = addCandidate(accepted, base, {
      kind: "preview",
      preview: other,
      parentProposalId: accepted.proposals[0].proposalId,
      addresses: "a failure that did not happen",
    });
    expect(refused.added).toBeNull();
    expect(refused.reason).toContain("has not failed");
  });

  it("refuses a revision that names a parent but no failure, or the reverse", () => {
    const base = request();
    const first = startLoop(base);
    const preview = decided(base, "manual-orphan");
    const noFailure = addCandidate(first, base, {
      kind: "preview",
      preview,
      parentProposalId: first.proposals[0].proposalId,
    });
    expect(noFailure.added).toBeNull();
    expect(noFailure.reason).toContain("names both");
    const noParent = addCandidate(first, base, {
      kind: "preview",
      preview: decided(base, "manual-no-parent"),
      addresses: "a failure with nothing it revises",
    });
    expect(noParent.added).toBeNull();
    expect(noParent.reason).toContain("names both");
    const unknownParent = addCandidate(first, base, {
      kind: "preview",
      preview: decided(base, "manual-unknown-parent"),
      parentProposalId: "proposal-not-in-this-run",
      addresses: "a failure",
    });
    expect(unknownParent.added).toBeNull();
    expect(unknownParent.reason).toContain("not in this run");
  });

  it("round-trips through the persisted shape and resumes without a second charge", () => {
    const base = request({
      candidates: [
        { kind: "preset", presetId: "collect_earlier" },
        { kind: "preset", presetId: "assist_and_review" },
      ],
      budget: { maxReplays: 1, maxMinutes: 10 },
    });
    const paused = runLoop(base);
    expect(paused.status).toBe("paused");
    const record = serializeLoopRun(paused, "loop-1");
    expect(record.policy_version).toBe(LOOP_POLICY_VERSION);
    expect(record.rounds).toBe(paused.rounds);
    expect(record.replays).toBe(1);
    // The record survives JSON, which is how it crosses the reload.
    const restored = restoreLoopRun(JSON.parse(JSON.stringify(record)));
    expect(restored.replays).toBe(paused.replays);
    expect(restored.spentMinutes).toBe(paused.spentMinutes);
    expect(restored.settled).toEqual(paused.settled);
    expect(restored.proposals.map((p) => p.status)).toEqual(paused.proposals.map((p) => p.status));

    const continued = advanceLoop(resumeLoop(restored, { maxReplays: 4, maxMinutes: 10 }), base);
    // The settled replay is not charged twice: the count moves by one, not two.
    expect(continued.replays).toBe(2);
    expect(continued.spentMinutes).toBe(2);
    expect(continued.settled).toEqual([...paused.settled, continued.settled[1]]);
  });

  it("does not re-settle what a restored run already settled", () => {
    const base = request({ requestedUnits: 10, budget: { maxReplays: 4, maxMinutes: 10 } });
    const fast = decided(base, "manual-fast");
    const slow = slowerThan(fast, 10, "manual-slow");
    const finished = runLoop({
      ...base,
      candidates: [
        { kind: "preview", preview: fast },
        { kind: "preview", preview: slow },
      ],
    });
    const restored = restoreLoopRun(serializeLoopRun(finished));
    // A finished run stays finished when advanced again: no replay, no charge.
    expect(advanceLoop(restored, base)).toBe(restored);
    expect(restored.replays).toBe(finished.replays);
  });

  it("totals every pool, and is null when any pool's load is unknown", () => {
    // 10_000 ticks per second: 600_000 ticks is one minute.
    expect(totalMinutes([{ usedTicks: "600000" }, { usedTicks: 1_200_000 }])).toBe(3);
    expect(totalMinutes([])).toBe(0);
    expect(totalMinutes([{ usedTicks: "600000" }, { usedTicks: null }])).toBeNull();
    expect(totalMinutes([{ usedTicks: undefined }, { usedTicks: "600000" }])).toBeNull();
    expect(totalMinutes([{ usedTicks: "not a number" }])).toBeNull();
    expect(totalMinutes([{ usedTicks: 0 }])).toBe(0);
  });

  it("compares total minutes, not only the first pool, when challenging", () => {
    const base = request({ requestedUnits: 10 });
    const fast = decided(base, "manual-decided");
    let bumped = false;
    const slowAcrossPools = {
      ...fast,
      previewId: "manual-slower-second",
      patches: fast.patches.map((patch) => {
        if (bumped || patch.field !== "activeSeconds") return patch;
        bumped = true;
        return { ...patch, after: Number(patch.after) + 60 };
      }),
    };
    const state = runLoop({
      ...base,
      candidates: [
        { kind: "preview", preview: fast },
        { kind: "preview", preview: slowAcrossPools },
      ],
    });
    expect(state.proposals[0].status).toBe("accepted");
    expect(state.proposals[1].status).toBe("dominated");
  });
});

/**
 * Handbook M5.2 / AI-2 acceptance: a known losing redesign is retired with a
 * reproducible counterexample; an underdetermined customer demand case stays
 * open; a restart cannot charge a settled replay twice.
 *
 * The routed AP week (pack ap-routed, ten cases, every gate decided): clerk pool
 * 1200 s, reviewer pool 1140 s, intake 60 s on the clerk, the standard step 60 s
 * and the exception step 360 s on the reviewer. Hand arithmetic for a fee that
 * the buyer has refused: all ten cases take 60 s of intake (600 s); the eight
 * standard cases take 480 s; the first exception brings the reviewer to 840 s and
 * the second would need 1200 s of 1140 s, so it is deferred; the nine cases that
 * finished their steps are all rejected at the buyer's gate. 0 released, 9
 * rejected, 1 deferred, (600 + 840) / 60 = 24 occupied minutes.
 */
function routedRequest(overrides: Partial<LoopRequest> = {}): LoopRequest {
  const seed = instantiatePack(packById("ap-routed")!);
  const nodes = seed.nodes.map((node) =>
    node.data.gates
      ? { ...node, data: { ...node.data, gates: node.data.gates.map((gate) => ({ ...gate, state: "pass" as const })) } }
      : node,
  );
  return {
    baselineId: "ap-routed@1",
    baselineDigest: "digest-ap-routed-1",
    objective: "Serve the routed AP week without hiding a failure.",
    nodes,
    edges: seed.edges,
    requestedUnits: 10,
    candidates: [],
    budget: { maxReplays: 4, maxMinutes: 10 },
    hardScenarios: ["budget_refusal"],
    ...overrides,
  };
}

const DEMAND = "apr-apr-demand";

/** A redesign made of explicit card edits, so its route can be rebuilt by hand. */
function redesign(
  base: LoopRequest,
  previewId: string,
  patches: Array<{ nodeId: string; field: string; before: unknown; after: unknown }>,
): MechanismPreview {
  const preview = previewMechanism(base.nodes, base.edges, "collect_earlier")!;
  return {
    ...preview,
    previewId,
    title: previewId,
    patches: patches.map((patch) => ({ ...patch, label: patch.field + " on " + patch.nodeId })) as MechanismPreview["patches"],
    addedBurden: "none declared",
  };
}

function patchedNodes(base: LoopRequest, preview: MechanismPreview): BoardNode[] {
  return base.nodes.map((node) => {
    const own = preview.patches.filter((patch) => patch.nodeId === node.id);
    if (own.length === 0) return node;
    const data = { ...node.data } as Record<string, unknown>;
    for (const patch of own) data[patch.field] = patch.after;
    return { ...node, data: data as BoardNode["data"] };
  });
}

/** The same fee, with the buyer's refusal on record. */
function feeRefused(base: LoopRequest) {
  return redesign(base, "charge-a-fee-refused", [
    { nodeId: DEMAND, field: "unitPriceCents", before: null, after: 5000 },
    { nodeId: DEMAND, field: "gates", before: undefined, after: [{ id: BUYER_FEE_GATE, state: "fail" }] },
  ]);
}

/** The same fee, with nothing known about whether the buyer will pay it. */
function feeUntested(base: LoopRequest) {
  return redesign(base, "charge-a-fee-untested", [
    { nodeId: DEMAND, field: "unitPriceCents", before: null, after: 5000 },
  ]);
}

describe("the loop's hard stress scenarios", () => {
  it("retires a known losing redesign with an exact counterexample the solver reproduces", () => {
    const base = routedRequest();
    const losing = feeRefused(base);
    const state = runLoop({ ...base, candidates: [{ kind: "preview", preview: losing }] });
    const proposal = state.proposals[0];
    expect(proposal.status).toBe("rejected");
    expect(proposal.charged).toBe(true);
    expect(proposal.hardFailure).toContain("Budget refusal");
    expect(proposal.reason).toContain("buyer_accepts_fee = fail");
    expect(state.status).toBe("done");
    expect(state.stoppingReason).toBe("no acceptable redesign");

    // The counterexample is data: scenario, recorded gate and resulting metrics.
    expect(proposal.counterexampleInputs).toHaveLength(1);
    const exact = proposal.counterexampleInputs[0];
    expect(exact.scenario).toBe("budget_refusal");
    expect(exact.gate).toEqual({ id: "buyer_accepts_fee", recorded: "fail" });
    expect(exact.metrics).toEqual({
      completed: 0,
      held: 0,
      rejected: 9,
      deferred: 1,
      capacityUnknown: 0,
      minutes: 24,
    });
    // Re-running its inputs through the solver on the redesign's own route gives
    // the same numbers, and the same numbers the arithmetic above predicts.
    const route = projectRouted(patchedNodes(base, losing), base.edges).spec!;
    expect(replayStressInputs(route, exact)).toEqual(exact.metrics);
  });

  it("retires a redesign that hides the reviewer's absence, with the patched input", () => {
    // Moving every step onto the clerk (3000 s) leaves the reviewer out of the
    // route: with the reviewer away, nothing changes and the design never notices.
    const base = routedRequest({ hardScenarios: ["reviewer_absent"] });
    const blind = redesign(base, "everything-on-the-clerk", [
      { nodeId: "apr-apr-standard", field: "resourceId", before: "reviewer", after: "clerk" },
      { nodeId: "apr-apr-exception", field: "resourceId", before: "reviewer", after: "clerk" },
      { nodeId: "apr-apr-clerk", field: "availableSeconds", before: 1200, after: 3000 },
    ]);
    const state = runLoop({ ...base, candidates: [{ kind: "preview", preview: blind }] });
    const proposal = state.proposals[0];
    expect(proposal.status).toBe("rejected");
    expect(proposal.reason).toContain("did not notice");
    const exact = proposal.counterexampleInputs[0];
    expect(exact.scenario).toBe("reviewer_absent");
    // The exact patched value: the reviewer pool (index 1 after sorting) goes to 0 s.
    expect(exact.inputs).toEqual([{ path: "pools[1].availableSeconds", before: 1140, after: 0 }]);
    // Intake 600 s + standard 480 s + exception 720 s = 1800 s = 30 min, all ten released.
    expect(exact.metrics).toEqual({
      completed: 10,
      held: 0,
      rejected: 0,
      deferred: 0,
      capacityUnknown: 0,
      minutes: 30,
    });
    const route = projectRouted(patchedNodes(base, blind), base.edges).spec!;
    expect(replayStressInputs(route, exact)).toEqual(exact.metrics);
  });

  it("keeps an underdetermined customer-demand case open, and charges nothing", () => {
    const base = routedRequest();
    const state = runLoop({ ...base, candidates: [{ kind: "preview", preview: feeUntested(base) }] });
    const proposal = state.proposals[0];
    expect(proposal.status).toBe("blocked_pending_evidence");
    expect(proposal.blockedOn).toEqual(["buyer_accepts_fee"]);
    expect(proposal.reason).toContain("Will the buyer pay 5000 cents per unit");
    expect(proposal.counterexampleInputs).toEqual([]);
    expect(proposal.charged).toBe(false);
    expect(state.status).toBe("paused");
    expect(state.stopKind).toBe("unknown_evidence");
    expect(state.unresolvedEvidence).toEqual(["buyer_accepts_fee"]);
    expect(state.replays).toBe(0);
    expect(state.spentMinutes).toBe(0);
  });

  it("evaluates the demand case once, after the buyer's condition is sourced", () => {
    const base = routedRequest();
    const untested = feeUntested(base);
    const paused = runLoop({ ...base, candidates: [{ kind: "preview", preview: untested }] });
    // The buyer's acceptance is recorded on the board: a sourced pass.
    const sourced = {
      ...base,
      candidates: [{ kind: "preview" as const, preview: untested }],
      nodes: base.nodes.map((node) =>
        node.id === DEMAND
          ? { ...node, data: { ...node.data, gates: [{ id: BUYER_FEE_GATE, state: "pass" as const, sourceId: "src_po" }] } }
          : node,
      ),
    };
    const resumed = advanceLoop(resumeLoop(paused, paused.budget), sourced);
    expect(resumed.proposals[0].status).not.toBe("blocked_pending_evidence");
    expect(resumed.replays).toBe(1);
    // Advancing again does not charge the settled replay a second time.
    const again = advanceLoop(resumeLoop(resumed, resumed.budget), sourced);
    expect(again.replays).toBe(1);
    expect(again.spentMinutes).toBe(resumed.spentMinutes);
  });

  it("does not pass a hard scenario on a serial board it cannot take", () => {
    const serial = request();
    expect(declaredHardScenarios(serial.nodes)).toEqual([]);
    expect(declaredHardScenarios(routedRequest().nodes)).toEqual([...HARD_STRESS_SCENARIOS]);
    expect(HARD_STRESS_SCENARIOS).toContain("budget_refusal");
  });

  it("keeps the exact counterexample through the stored shape and a restart, without a second charge", () => {
    const base = routedRequest();
    const state = runLoop({
      ...base,
      candidates: [
        { kind: "preview", preview: feeRefused(base) },
        { kind: "preview", preview: feeUntested(base) },
      ],
    });
    const retired = state.proposals.find((entry) => entry.status === "rejected")!;
    expect(retired.counterexampleInputs).toHaveLength(1);

    const record = JSON.parse(JSON.stringify(serializeLoopRun(state, "loop-9")));
    const wire = record.proposals.find((entry: { status: string }) => entry.status === "rejected");
    // The stored column stays a list of short strings: the words, then one tagged line.
    expect(wire.counterexamples).toEqual(counterexampleLines(retired));
    expect(wire.counterexamples[wire.counterexamples.length - 1]).toMatch(/^counterexample\/1 \{/);
    for (const line of wire.counterexamples) expect(line.length).toBeLessThanOrEqual(500);

    const restored = restoreLoopRun(record);
    const back = restored.proposals.find((entry) => entry.status === "rejected")!;
    expect(back.counterexampleInputs).toEqual(retired.counterexampleInputs);
    expect(back.counterexamples).toEqual(retired.counterexamples);
    expect(restored.replays).toBe(state.replays);

    // Restart: advancing the restored run settles nothing it already settled.
    const continued = advanceLoop(resumeLoop(restored, restored.budget), base);
    expect(continued.replays).toBe(state.replays);
    expect(continued.spentMinutes).toBe(state.spentMinutes);
  });

  it("reads the decisive claims a candidate card requires, and only those on the board", () => {
    const base = routedRequest();
    const evidence = base.nodes.find((node) => node.data.family === "evidence")!;
    expect(declaredDecisiveEvidence(base.nodes)).toEqual([]);
    const marked = base.nodes.map((node) =>
      node.id === DEMAND
        ? {
            ...node,
            data: {
              ...node.data,
              candidates: [{ id: "c1", requiredClaimIds: [evidence.id, "gone"] } as never],
            },
          }
        : node,
    );
    expect(declaredDecisiveEvidence(marked)).toEqual([evidence.id]);
    // An unreviewed decisive claim keeps the loop paused before any replay.
    const unreviewed = runLoop({
      ...base,
      nodes: marked.map((node) =>
        node.id === evidence.id ? { ...node, data: { ...node.data, review: "assumed" as const } } : node,
      ),
      decisiveEvidence: declaredDecisiveEvidence(marked),
      candidates: [{ kind: "preview", preview: feeRefused(base) }],
    });
    expect(unreviewed.stopKind).toBe("unknown_evidence");
    expect(unreviewed.replays).toBe(0);
  });
});
