import { describe, expect, it } from "vitest";
import { packById } from "../../src/domain/packs";
import { instantiatePack } from "../../src/domain/packs/instantiate";
import {
  LOOP_POLICY_VERSION,
  addCandidate,
  advanceLoop,
  assumptionsCover,
  candidateFingerprint,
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
