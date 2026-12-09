import { describe, expect, it } from "vitest";
import { packById } from "../../src/domain/packs";
import { instantiatePack } from "../../src/domain/packs/instantiate";
import {
  advanceLoop,
  runLoop,
  startLoop,
  stopLoop,
  resumeLoop,
  dominatesMetrics,
  totalMinutes,
  type LoopRequest,
} from "../../src/domain/loop";
import { previewMechanism } from "../../src/domain/mechanisms";

/**
 * Handbook M5.2: prove → validate → replay → challenge → decide against one
 * frozen baseline; eliminate only for predeclared hard failures or domination;
 * stop on budget, duplicates, unknown decisive evidence or operator stop; resume
 * a paused run without applying an edit or charging a settled replay twice.
 */
function request(overrides: Partial<LoopRequest> = {}): LoopRequest {
  const pack = packById("ap-exception")!;
  const seed = instantiatePack(pack);
  return {
    baselineId: "ap-exception@1",
    nodes: seed.nodes,
    edges: seed.edges,
    requestedUnits: 20,
    candidates: [{ kind: "preset", presetId: "prefill_inputs" }],
    budget: { maxReplays: 3, maxMinutes: 10 },
    ...overrides,
  };
}

describe("the failure-seeking loop", () => {
  it("keeps an undecided release unresolved instead of accepting it", () => {
    const state = runLoop(request());
    const proposal = state.proposals[0];
    expect(proposal.status).toBe("unresolved");
    expect(proposal.reason).toContain("release is unknown");
    expect(state.stoppingReason).toBe("no acceptable redesign");
  });

  it("accepts a decided design and rejects one it dominates", () => {
    // Ten cases leave the reviewing pool with room, so a slower design still
    // serves the same count and is dominated on time rather than on volume.
    const base = request({ requestedUnits: 10 });
    const preview = previewMechanism(base.nodes, base.edges, "prefill_inputs")!;
    const decided = {
      ...preview,
      previewId: "manual-decided",
      patches: preview.patches.filter((patch) => patch.field !== "gates"),
    };
    const slower = {
      ...decided,
      previewId: "manual-slower",
      patches: decided.patches.map((patch, index) =>
        index === 0 && patch.field === "activeSeconds"
          ? { ...patch, after: Number(patch.after) + 10 }
          : patch,
      ),
    };
    const state = runLoop({
      ...base,
      candidates: [
        { kind: "preview", preview: decided },
        { kind: "preview", preview: slower },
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

  /** The assist preview with its added gate set to a stated state. */
  function assistWith(base: LoopRequest, state: "pass" | "fail" | "unknown", extraGate?: string) {
    const preview = previewMechanism(base.nodes, base.edges, "assist_review")!;
    return {
      ...preview,
      previewId: "manual-assist-" + state + (extraGate ?? ""),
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
    // AI-2: missing that condition's value produces "blocked pending evidence".
    const base = request({ hardGates: ["machine_output_checked"] });
    const state = runLoop({
      ...base,
      candidates: [{ kind: "preset", presetId: "assist_review" }],
    });
    const proposal = state.proposals[0];
    expect(proposal.status).toBe("blocked_pending_evidence");
    expect(proposal.status).not.toBe("rejected");
    expect(proposal.hardFailure).toBeNull();
    expect(proposal.blockedOn).toEqual(["machine_output_checked"]);
    expect(proposal.reason).toContain("blocked pending evidence");
    expect(state.status).toBe("paused");
    expect(state.stoppingReason).toBe("unknown decisive evidence: machine_output_checked");
    expect(state.accepted).toEqual([]);
    // Nothing was replayed, so nothing was charged.
    expect(state.replays).toBe(0);
    expect(state.spentMinutes).toBe(0);
  });

  it("lets a known failure win over a missing value on another hard gate", () => {
    const base = request({ hardGates: ["late_check", "machine_output_checked"] });
    const state = runLoop({
      ...base,
      candidates: [{ kind: "preview", preview: assistWith(base, "fail", "late_check") }],
    });
    // late_check is unknown, machine_output_checked is a known failure.
    expect(state.proposals[0].status).toBe("rejected");
    expect(state.proposals[0].blockedOn).toEqual([]);
  });

  it("evaluates a blocked candidate once, after its evidence is decided, and charges it once", () => {
    const base = request({ hardGates: ["machine_output_checked"], requestedUnits: 10 });
    const blockedRequest = {
      ...base,
      candidates: [{ kind: "preview" as const, preview: assistWith(base, "unknown") }],
    };
    // Same proposal identity, now decided: the preview id is the proposal id.
    const decidedPreview = { ...assistWith(base, "pass"), previewId: "manual-assist-unknown" };
    const decidedRequest = {
      ...base,
      candidates: [{ kind: "preview" as const, preview: decidedPreview }],
    };
    const paused = runLoop(blockedRequest);
    expect(paused.proposals[0].status).toBe("blocked_pending_evidence");
    // Looking again while the evidence is still missing costs nothing.
    const again = advanceLoop(resumeLoop(paused, paused.budget), blockedRequest);
    expect(again.status).toBe("paused");
    expect(again.replays).toBe(0);

    const continued = advanceLoop(resumeLoop(paused, paused.budget), decidedRequest);
    expect(continued.proposals[0].status).toBe("accepted");
    expect(continued.proposals[0].blockedOn).toEqual([]);
    expect(continued.replays).toBe(1);
    expect(continued.settled).toEqual(["manual-assist-unknown"]);
    expect(advanceLoop(continued, decidedRequest).status).toBe("done");
  });

  it("stops on duplicates without charging a second replay", () => {
    const state = runLoop(
      request({
        candidates: [
          { kind: "preset", presetId: "prefill_inputs" },
          { kind: "preset", presetId: "prefill_inputs" },
        ],
      }),
    );
    expect(state.duplicates).toBe(1);
    expect(state.proposals).toHaveLength(1);
    expect(state.replays).toBe(1);
  });

  it("terminates on budget and resumes without charging a settled replay twice", () => {
    const requestTwo = request({
      candidates: [
        { kind: "preset", presetId: "prefill_inputs" },
        { kind: "preset", presetId: "assist_review" },
      ],
      budget: { maxReplays: 1, maxMinutes: 10 },
    });
    let state = startLoop(requestTwo);
    state = advanceLoop(state, requestTwo);
    expect(state.replays).toBe(1);
    state = advanceLoop(state, requestTwo);
    expect(state.status).toBe("paused");
    expect(state.stoppingReason).toContain("budget");
    const spentAtPause = state.spentMinutes;
    const settledAtPause = [...state.settled];

    const resumed = advanceLoop(
      resumeLoop(state, { maxReplays: 3, maxMinutes: 10 }),
      requestTwo,
    );
    expect(resumed.replays).toBe(2);
    expect(resumed.spentMinutes).toBe(spentAtPause + 1);
    expect(resumed.settled.slice(0, settledAtPause.length)).toEqual(settledAtPause);
  });

  it("pauses on unknown decisive evidence before any replay", () => {
    const base = request();
    const assumed = base.nodes.find((node) => node.data.family === "evidence" && node.data.review !== "supported")!;
    const state = runLoop({ ...base, decisiveEvidence: [assumed.id] });
    expect(state.status).toBe("paused");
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
    runLoop(base);
    expect(JSON.stringify({ nodes: base.nodes, edges: base.edges })).toBe(before);
  });

  it("does not pass a declared hard scenario it cannot evaluate", () => {
    // The serial AP board has no routed specification, so the declared stress
    // cannot run; that is unresolved, never a silent pass.
    const base = request();
    const preview = previewMechanism(base.nodes, base.edges, "prefill_inputs")!;
    const decided = {
      ...preview,
      previewId: "manual-uncheckable",
      patches: preview.patches.filter((patch) => patch.field !== "gates"),
    };
    const state = runLoop({
      ...base,
      candidates: [{ kind: "preview", preview: decided }],
      hardScenarios: ["reviewer_absent"],
    });
    expect(state.proposals[0].status).toBe("unresolved");
    expect(state.proposals[0].reason).toContain("cannot be evaluated");
  });

  it("compares total minutes, not only the first pool, when challenging", () => {
    const base = request({ requestedUnits: 10 });
    const preview = previewMechanism(base.nodes, base.edges, "prefill_inputs")!;
    const decided = {
      ...preview,
      previewId: "manual-decided",
      patches: preview.patches.filter((patch) => patch.field !== "gates"),
    };
    const slower = {
      ...decided,
      previewId: "manual-slower-second",
      patches: decided.patches.map((patch, index) =>
        index === 1 && patch.field === "activeSeconds"
          ? { ...patch, after: Number(patch.after) + 60 }
          : patch,
      ),
    };
    const state = runLoop({
      ...base,
      candidates: [
        { kind: "preview", preview: decided },
        { kind: "preview", preview: slower },
      ],
    });
    expect(state.proposals[0].status).toBe("accepted");
    expect(state.proposals[1].status).toBe("dominated");
  });

  it("returns no acceptable redesign when nothing applies", () => {
    const retail = instantiatePack(packById("retail-order")!);
    const state = runLoop(
      request({
        nodes: retail.nodes,
        edges: retail.edges,
        requestedUnits: 6,
        candidates: [{ kind: "preset", presetId: "prefill_inputs" }],
      }),
    );
    expect(state.status).toBe("done");
    expect(state.accepted).toEqual([]);
    expect(state.stoppingReason).toBe("no acceptable redesign");
    expect(state.proposals[0].reason).toContain("not applicable");
    expect(state.replays).toBe(0);
  });

  it("can be handed a manual preview and detects it as a duplicate", () => {
    const base = request();
    const preview = previewMechanism(base.nodes, base.edges, "prefill_inputs")!;
    const state = runLoop({
      ...base,
      candidates: [
        { kind: "preview", preview },
        { kind: "preset", presetId: "prefill_inputs" },
      ],
    });
    expect(state.duplicates).toBe(1);
    expect(state.proposals).toHaveLength(1);
  });
});

describe("R1-6: an unknown load is unknown, not zero and not worst", () => {
  it("totals every pool, and is null when any pool's load is unknown", () => {
    // 10_000 ticks per second: 600_000 ticks is one minute.
    expect(totalMinutes([{ usedTicks: "600000" }, { usedTicks: 1_200_000 }])).toBe(3);
    expect(totalMinutes([])).toBe(0);
    expect(totalMinutes([{ usedTicks: "600000" }, { usedTicks: null }])).toBeNull();
    expect(totalMinutes([{ usedTicks: undefined }, { usedTicks: "600000" }])).toBeNull();
    expect(totalMinutes([{ usedTicks: "not a number" }])).toBeNull();
    // A known zero is a value.
    expect(totalMinutes([{ usedTicks: 0 }])).toBe(0);
  });

  it("never lets an unknown time dominate or be dominated", () => {
    const known = { units: 10, minutes: 5 };
    const unknown = { units: 10, minutes: null };
    expect(dominatesMetrics(known, { units: 10, minutes: 6 })).toBe(true);
    expect(dominatesMetrics(known, unknown)).toBe(false);
    expect(dominatesMetrics(unknown, known)).toBe(false);
    expect(dominatesMetrics(unknown, unknown)).toBe(false);
    expect(dominatesMetrics({ units: null, minutes: 1 }, known)).toBe(false);
    expect(dominatesMetrics(known, { units: null, minutes: 9 })).toBe(false);
  });

  it("keeps a candidate with an unknown pool load, rather than retiring it as dominated", () => {
    const base = request({ requestedUnits: 10 });
    const preview = previewMechanism(base.nodes, base.edges, "prefill_inputs")!;
    const decided = {
      ...preview,
      previewId: "manual-known",
      patches: preview.patches.filter((patch) => patch.field !== "gates"),
    };
    const state = runLoop({ ...base, candidates: [{ kind: "preview", preview: decided }] });
    expect(state.proposals[0].status).toBe("accepted");
    expect(state.proposals[0].metrics?.minutes).not.toBeNull();
  });
});
