import { describe, expect, it } from "vitest";
import { packById } from "../../src/domain/packs";
import { instantiatePack } from "../../src/domain/packs/instantiate";
import {
  PRESETS,
  applyPreview,
  executablePresets,
  presetById,
  previewFingerprint,
  previewMechanism,
} from "../../src/domain/mechanisms";
import { prepareMechanism } from "../../src/domain/prepareCandidate";
import { projectGraph } from "../../src/domain/project";
import type { BoardNode } from "../../src/domain/types";

/**
 * Handbook M4.1: one portable mechanism, locally bound. The six operators are
 * typed presets; a preset must fit two structurally comparable cases, refuse a
 * case it cannot bind, never copy one project's minutes into another, reuse its
 * named preview unless a fork is asked for, and keep every number as a local
 * value or a labelled assumption.
 */
function graph(packId: string) {
  const pack = packById(packId)!;
  const seed = instantiatePack(pack);
  return {
    nodes: seed.nodes,
    edges: seed.edges,
    requested:
      pack.graph.nodes.find((node) => node.data.family === "demand")?.data.requestedUnits ?? 0,
  };
}

function withClaim(nodes: BoardNode[], claim: Partial<BoardNode["data"]> & { title: string }) {
  return [
    ...nodes,
    {
      id: "test-claim",
      type: "card",
      position: { x: 0, y: 0 },
      data: {
        family: "evidence",
        review: "supported",
        quote: "",
        ...claim,
      },
    } as BoardNode,
  ];
}

describe("mechanism presets", () => {
  it("types all six operators and leaves change_offer documented but non-executable", () => {
    expect(PRESETS.map((preset) => preset.id).sort()).toEqual([
      "assist_and_review",
      "batch_compatible",
      "change_offer",
      "change_ownership",
      "collect_earlier",
      "standardize_artifact",
    ]);
    expect(executablePresets().map((preset) => preset.id)).not.toContain("change_offer");
    const ap = graph("ap-exception");
    const offer = previewMechanism(ap.nodes, ap.edges, "change_offer")!;
    expect(offer.applicability.ok).toBe(false);
    expect(offer.nonExecutableReason).toContain("not locally bindable");
    expect(offer.rule).toBe("not_locally_bindable");
    expect(offer.patches).toEqual([]);
    // A preset id that never shipped resolves to nothing, rather than a silent edit.
    expect(presetById("shorten_the_label")).toBeNull();
    expect(previewMechanism(ap.nodes, ap.edges, "shorten_the_label")).toBeNull();
  });

  it("prefills evidence on AP and on the quote case with local numbers", () => {
    const ap = graph("ap-exception");
    const quote = graph("presales-config");
    const apPreview = previewMechanism(ap.nodes, ap.edges, "collect_earlier")!;
    const quotePreview = previewMechanism(quote.nodes, quote.edges, "collect_earlier")!;
    expect(apPreview.applicability.ok).toBe(true);
    expect(quotePreview.applicability.ok).toBe(true);
    // Same mechanism, different local binding: the previews differ, the ratios do not.
    expect(apPreview.previewId).not.toBe(quotePreview.previewId);
    const apPatch = apPreview.patches.find((patch) => patch.field === "activeSeconds")!;
    const quotePatch = quotePreview.patches.find((patch) => patch.field === "activeSeconds")!;
    expect(apPatch.before).not.toBe(quotePatch.before);
    expect(apPatch.after).toBe(Math.max(15, Math.round(Number(apPatch.before) * 0.8)));
    expect(quotePatch.after).toBe(Math.max(15, Math.round(Number(quotePatch.before) * 0.8)));
    expect(apPreview.protectedGate).toBeTruthy();
    expect(apPreview.candidate.evidenceClaimIds?.length).toBeGreaterThan(0);
    expect(apPreview.candidate.burdenOwner).toBeTruthy();
    expect(apPreview.stopCondition).toContain("duplicate");
    expect(apPreview.rollback).toContain("Restore");
    // The shipped ids are aliases of the operator-named presets, not second edits.
    const alias = previewMechanism(ap.nodes, ap.edges, "prefill_inputs")!;
    expect(alias.presetId).toBe("collect_earlier");
    expect(alias.previewId).toBe(apPreview.previewId);
    // Every preset states the contract the handbook asks for.
    for (const preview of [apPreview, quotePreview]) {
      expect(preview.requiredArtifact.length).toBeGreaterThan(20);
      expect(preview.eligibility.length).toBeGreaterThan(20);
      expect(preview.acceptedUnit.length).toBeGreaterThan(10);
      expect(preview.expectedEdit.length).toBeGreaterThan(20);
      expect(preview.fallback.length).toBeGreaterThan(20);
      expect(preview.counterexample.text.length).toBeGreaterThan(10);
      expect(preview.evidenceToCollect.length).toBeGreaterThan(20);
      expect(preview.addedLoad.owner.length).toBeGreaterThan(0);
      expect(preview.assumptions.length).toBeGreaterThan(0);
    }
    // No preset copies a project minute as its target: the binding is local.
    expect(apPreview.bindings.find((binding) => binding.id === "first_step")?.value).toBe(
      "Match receipt",
    );
  });

  it("fingerprints the exact edit so a stale preview cannot be applied", () => {
    const ap = graph("ap-exception");
    const first = previewMechanism(ap.nodes, ap.edges, "assist_and_review")!;
    const second = previewMechanism(ap.nodes, ap.edges, "assist_and_review")!;
    expect(previewFingerprint(second)).toBe(previewFingerprint(first));
    // A different local minute changes the claim, even though the preset is the same.
    const edited = ap.nodes.map((node) =>
      node.id === "ap-release"
        ? { ...node, data: { ...node.data, activeSeconds: 150 } }
        : node,
    );
    const changed = previewMechanism(edited, ap.edges, "assist_and_review")!;
    expect(previewFingerprint(changed)).not.toBe(previewFingerprint(first));
  });

  it("refuses a graph where the work cannot move between pools", () => {
    const retail = graph("retail-order");
    const preview = previewMechanism(retail.nodes, retail.edges, "collect_earlier")!;
    expect(preview.applicability.ok).toBe(false);
    expect(preview.applicability.reasons.join(" ")).toContain("same pool");
    expect(preview.patches).toEqual([]);
  });

  it("reuses the named preview and forks only when asked", () => {
    const ap = graph("ap-exception");
    const first = previewMechanism(ap.nodes, ap.edges, "collect_earlier")!;
    const again = previewMechanism(ap.nodes, ap.edges, "collect_earlier")!;
    expect(again.previewId).toBe(first.previewId);
    expect(again.alreadyApplied).toBe(false);

    const appliedGraph = applyPreview(ap.nodes, ap.edges, first);
    const reapplied = previewMechanism(appliedGraph.nodes, appliedGraph.edges, "collect_earlier")!;
    expect(reapplied.alreadyApplied).toBe(true);
    expect(reapplied.previewId).toBe(first.previewId);

    const forked = previewMechanism(appliedGraph.nodes, appliedGraph.edges, "collect_earlier", {
      fork: true,
    })!;
    expect(forked.fork).toBe(true);
    expect(forked.previewId).not.toBe(first.previewId);
    // A fork asked for before anything was applied is still a distinct proposal.
    const freshFork = previewMechanism(ap.nodes, ap.edges, "collect_earlier", { fork: true })!;
    expect(freshFork.previewId).not.toBe(first.previewId);
  });

  it("applies the prefill so the route still computes with the new burden", () => {
    const ap = graph("ap-exception");
    const preview = previewMechanism(ap.nodes, ap.edges, "collect_earlier")!;
    const next = applyPreview(ap.nodes, ap.edges, preview);
    const after = projectGraph(next.nodes, next.edges, ap.requested);
    expect(after.result, "the edited route is still executable").not.toBeNull();
    // The new gate is undecided, so release is unknown until it is decided.
    expect(after.result?.requested.unknownGates).toContain("prefilled_evidence_checked");
    expect(after.scenario?.steps[0].activeSeconds).toBe(
      preview.patches.find((patch) => patch.nodeId === after.scenario?.steps[0].id)?.after,
    );
    // The second step grew by the local 10% burden.
    const second = preview.patches.find(
      (patch) =>
        patch.field === "activeSeconds" &&
        patch.after !== patch.before &&
        patch.nodeId !== after.scenario?.steps[0].id,
    );
    expect(second).toBeTruthy();
    // The preview is a complete candidate the fork can write in one transaction.
    const prepared = prepareMechanism(
      { nodes: ap.nodes, edges: ap.edges, requestedUnits: ap.requested, nextNodeNumber: 99 },
      preview,
    );
    expect(prepared.nodes).toHaveLength(next.nodes.length);
    expect(prepared.changes.length).toBeGreaterThanOrEqual(preview.patches.length);
    expect(prepared.summary).toContain("field change");
  });

  it("assists the review with a machine draft in its own pool, charging retries and the handoff", () => {
    const ap = graph("ap-exception");
    const preview = previewMechanism(ap.nodes, ap.edges, "assist_and_review")!;
    expect(preview.applicability.ok).toBe(true);
    // One machine step and one machine pool, not a machine step in the reviewer's pool.
    expect(preview.addNodes).toHaveLength(2);
    const machine = preview.addNodes.find((node) => node.data.title === "Machine draft")!;
    const pool = preview.addNodes.find((node) => node.data.family === "constraint")!;
    expect(machine.data.resourceId).toBe("machine");
    expect(pool.data.resourceId).toBe("machine");
    expect(pool.data.availableSeconds).toBe(3_600);
    // No free failures: retries, retry charge and a metered machine rate.
    expect(machine.data.reworkBps).toBeGreaterThan(0);
    expect(machine.data.repeatCents).toBeGreaterThan(0);
    expect(machine.data.rateCentsPerHour).toBeGreaterThan(0);
    expect(machine.data.gates?.[0].id).toBe("machine_output_checked");
    expect(machine.data.gates?.[0].state).toBe("unknown");
    // The reviewer's pool carries the check, the handoff and the manual redo.
    const reviewPatch = preview.patches.find((patch) => patch.field === "activeSeconds")!;
    const reviewRework = preview.patches.find((patch) => patch.field === "reworkBps")!;
    expect(Number(reviewPatch.after)).toBeGreaterThan(
      Math.round(Number(reviewPatch.before) * 0.85),
    );
    expect(Number(reviewRework.after)).toBeGreaterThan(Number(reviewRework.before));
    expect(preview.patches.every((patch) => patch.nodeId !== machine.id)).toBe(true);
    expect(preview.addedLoad.owner).toContain("AP reviewer");
    expect(preview.addedLoad.seconds).toBeGreaterThan(0);
    expect(preview.protectedGate).toBe("machine_output_checked");
    expect(preview.removeEdges).toHaveLength(1);
    expect(preview.addEdges.filter((edge) => edge.relation === "flows_to")).toHaveLength(2);
    // Every machine capacity, rate and retry constant is a labelled assumption.
    for (const id of [
      "machine_seconds",
      "machine_retry_bps",
      "machine_retry_cents",
      "machine_hour_cents",
      "machine_pool_seconds",
      "handoff_seconds",
      "review_saving_ratio",
    ]) {
      const binding = preview.bindings.find((entry) => entry.id === id)!;
      expect(binding.assumption, id).toContain("Assumption:");
    }
    const next = applyPreview(ap.nodes, ap.edges, preview);
    const after = projectGraph(next.nodes, next.edges, ap.requested);
    expect(after.result).not.toBeNull();
    expect(after.result?.requested.unknownGates).toContain("machine_output_checked");
    expect(after.scenario?.steps).toHaveLength(3);
    // Two applications on one graph do not duplicate the machine pool.
    const twice = applyPreview(next.nodes, next.edges, preview);
    expect(twice.nodes).toHaveLength(next.nodes.length);
    // A different application gets its own pool id, never another case's.
    const quote = graph("presales-config");
    const quotePreview = previewMechanism(quote.nodes, quote.edges, "assist_and_review")!;
    const quotePool = quotePreview.addNodes.find((node) => node.data.family === "constraint")!;
    expect(quotePool.id).not.toBe(pool.id);
    const forked = previewMechanism(ap.nodes, ap.edges, "assist_and_review", { fork: true })!;
    const forkedPool = forked.addNodes.find((node) => node.data.family === "constraint")!;
    expect(forkedPool.id).not.toBe(pool.id);
  });

  it("refuses machine assistance the issuer forbids when no manual review exists", () => {
    const ap = graph("ap-exception");
    const forbidden = withClaim(ap.nodes, {
      title: "Issuer policy",
      quote: "The issuer forbids machine-assisted release; a person must release every exception.",
      subject: "machine release",
      direction: "prohibits machine release",
    });
    // The route still has a human reviewer, so a manual path exists: the preset
    // may proceed, but only as a draft that a person releases.
    const withManual = previewMechanism(forbidden, ap.edges, "assist_and_review")!;
    expect(withManual.applicability.ok).toBe(true);
    expect(withManual.rule).toBe("machine_drafts_only");
    expect(withManual.fallback).toContain("manual fallback");
    expect(withManual.diff.join(" ")).toContain("person releases");

    // Remove the person from the release step: the rule now refuses by name.
    const machineReview = forbidden.map((node) =>
      node.id === "ap-release"
        ? { ...node, data: { ...node.data, actor: "Model", owner: "Model" } }
        : node,
    );
    const refused = previewMechanism(machineReview, ap.edges, "assist_and_review")!;
    expect(refused.applicability.ok).toBe(false);
    expect(refused.rule).toBe("issuer_forbids_machine_release");
    expect(refused.applicability.reasons.join(" ")).toContain("no manual review is available");
    expect(refused.applicability.reasons.join(" ")).toContain("forbids machine-assisted release");
    // The explicit override is the only way to say a person can still release.
    const overridden = previewMechanism(machineReview, ap.edges, "assist_and_review", {
      manualReview: true,
    })!;
    expect(overridden.applicability.ok).toBe(true);
  });

  it("standardizes the first artifact with setup and a charged exception path", () => {
    const ap = graph("ap-exception");
    const preview = previewMechanism(ap.nodes, ap.edges, "standardize_artifact")!;
    expect(preview.applicability.ok).toBe(true);
    expect(preview.protectedGate).toBe("standard_schema_fit");
    expect(preview.patches.map((patch) => patch.field)).toEqual([
      "activeSeconds",
      "setupSeconds",
      "reworkBps",
      "gates",
    ]);
    const active = preview.patches[0];
    expect(Number(active.after)).toBe(Math.max(15, Math.round(Number(active.before) * 0.75)));
    expect(Number(preview.patches[1].after)).toBeGreaterThan(Number(preview.patches[1].before));
    expect(Number(preview.patches[2].after)).toBeGreaterThan(Number(preview.patches[2].before));
    expect(preview.assumptions.length).toBeGreaterThanOrEqual(3);
    expect(preview.fallback).toContain("exception review");
    const next = applyPreview(ap.nodes, ap.edges, preview);
    const after = projectGraph(next.nodes, next.edges, ap.requested);
    expect(after.result?.requested.unknownGates).toContain("standard_schema_fit");
    // The same route refuses a second standard form instead of re-applying it.
    const again = previewMechanism(next.nodes, next.edges, "standardize_artifact")!;
    expect(again.alreadyApplied).toBe(true);
  });

  it("batches compatible work only where a promise and a buyer deadline leave room", () => {
    const retail = graph("retail-order");
    const preview = previewMechanism(retail.nodes, retail.edges, "batch_compatible")!;
    expect(preview.applicability.ok).toBe(true);
    const demandPatch = preview.patches.find((patch) => patch.field === "promisedDays")!;
    expect(demandPatch.before).toBe(3);
    expect(demandPatch.after).toBe(4);
    expect(Number(demandPatch.after)).toBeLessThanOrEqual(5);
    expect(preview.patches.find((patch) => patch.field === "batchSize")?.after).toBe(4);
    expect(preview.protectedGate).toBe("batch_cutoff_met");
    expect(preview.fallback).toContain("rush route");
    expect(preview.assumptions.length).toBeGreaterThanOrEqual(3);

    // AP records no service promise, so a cutoff cannot be invented there.
    const ap = graph("ap-exception");
    const refused = previewMechanism(ap.nodes, ap.edges, "batch_compatible")!;
    expect(refused.applicability.ok).toBe(false);
    expect(refused.applicability.reasons.join(" ")).toContain("no service promise");

    // A buyer who will not wait is refused rather than promised a later day.
    const impatient = retail.nodes.map((node) =>
      node.id === "retail-demand"
        ? { ...node, data: { ...node.data, buyerMaxDays: 3 } }
        : node,
    );
    const noRoom = previewMechanism(impatient, retail.edges, "batch_compatible")!;
    expect(noRoom.applicability.ok).toBe(false);
    expect(noRoom.applicability.reasons.join(" ")).toContain("not later than the promise");
  });

  it("moves ownership only with evidence and allocates a unique pool where none exists", () => {
    const ap = graph("ap-exception");
    // Without a granting claim the transfer is refused by name.
    const refused = previewMechanism(ap.nodes, ap.edges, "change_ownership")!;
    expect(refused.applicability.ok).toBe(false);
    expect(refused.rule).toBe("ownership_not_permitted");
    expect(refused.applicability.reasons.join(" ")).toContain("release authority");

    const granted = withClaim(ap.nodes, {
      title: "Clerk release authority",
      quote: "The AP clerk may release matched exceptions without a second signature.",
      subject: "release authority",
      direction: "grants release authority",
    });
    // Authority must support the release step itself, not just exist on the branch.
    const grantedEdges = [
      ...ap.edges,
      {
        id: "test-claim-release",
        source: "test-claim",
        target: "ap-release",
        sourceHandle: "evidence_out",
        targetHandle: "evidence_in",
        relation: "attaches_evidence",
      },
    ] as typeof ap.edges;
    const unattached = previewMechanism(granted, ap.edges, "change_ownership")!;
    expect(unattached.applicability.ok).toBe(false);
    expect(unattached.rule).toBe("ownership_not_permitted");
    // A denying claim is not a grant, however many authority words it uses.
    const denied = withClaim(ap.nodes, {
      title: "Clerk authority denied",
      quote: "The AP clerk may not release an exception; the AP lead must.",
      subject: "release authority",
      direction: "denies release authority",
    });
    const deniedPreview = previewMechanism(denied, grantedEdges, "change_ownership")!;
    expect(deniedPreview.applicability.ok).toBe(false);
    for (const quote of [
      "The AP clerk is denied release authority.",
      "The AP clerk lacks release authority.",
      "The AP clerk was not granted release authority.",
      "The AP clerk had release authority revoked.",
      "The AP clerk’s release authority was withdrawn.",
      "The AP clerk does not have release authority.",
      "The AP clerk denies release authority.",
    ]) {
      const claim = withClaim(ap.nodes, {
        title: "Denied in another phrasing",
        quote,
        subject: "release authority",
        direction: "denies release authority",
      });
      const preview = previewMechanism(claim, grantedEdges, "change_ownership")!;
      expect(preview.applicability.ok).toBe(false);
    }
    const preview = previewMechanism(granted, grantedEdges, "change_ownership")!;
    expect(preview.applicability.ok).toBe(true);
    expect(preview.protectedGate).toBe("new_owner_accepted");
    expect(preview.claimant.length).toBeGreaterThan(0);
    expect(preview.beneficiary).toBe("AP clerk");
    // The receiving role already has a pool: reuse it, rewire the release.
    expect(preview.addNodes).toHaveLength(0);
    expect(preview.removeEdges).toContain("ap-pool-release");
    expect(preview.addEdges[0].source).toBe("ap-clerk-pool");
    expect(preview.addEdges[0].target).toBe("ap-release");
    expect(preview.fallback).toContain("original owner keeps the step");

    // A role with no pool of its own gets a fresh, non-colliding pool id.
    const noPool = granted.filter(
      (node) => node.id !== "ap-clerk-pool" && node.id !== "ap-clerk-pool-2",
    );
    const noPoolEdges = grantedEdges.filter(
      (edge) => edge.source !== "ap-clerk-pool" && edge.source !== "ap-clerk-pool-2",
    );
    const withNewPool = previewMechanism(noPool, noPoolEdges, "change_ownership")!;
    expect(withNewPool.applicability.ok).toBe(true);
    expect(withNewPool.addNodes).toHaveLength(1);
    const poolId = withNewPool.addNodes[0].id;
    expect(noPool.some((node) => node.id === poolId)).toBe(false);
    const forked = previewMechanism(noPool, noPoolEdges, "change_ownership", { fork: true })!;
    expect(forked.addNodes[0].id).not.toBe(poolId);
  });
});
