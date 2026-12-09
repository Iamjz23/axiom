import { describe, expect, it } from "vitest";
import { packById } from "../../src/domain/packs";
import { instantiatePack } from "../../src/domain/packs/instantiate";
import { applyPreview, previewMechanism } from "../../src/domain/mechanisms";
import { projectGraph } from "../../src/domain/project";

/**
 * Handbook M4.1: one portable mechanism, locally bound. The same preset must fit
 * AP and a structurally comparable quote case, refuse a case where the work
 * cannot move, never copy one project's minutes into another, and reuse its named
 * preview unless a fork is explicitly requested.
 */
function graph(packId: string) {
  const pack = packById(packId)!;
  const seed = instantiatePack(pack);
  return { nodes: seed.nodes, edges: seed.edges, requested: pack.graph.nodes.find((node) => node.data.family === "demand")?.data.requestedUnits ?? 0 };
}

describe("mechanism presets", () => {
  it("prefills evidence on AP and on the quote case with local numbers", () => {
    const ap = graph("ap-exception");
    const quote = graph("presales-config");
    const apPreview = previewMechanism(ap.nodes, ap.edges, "prefill_inputs")!;
    const quotePreview = previewMechanism(quote.nodes, quote.edges, "prefill_inputs")!;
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
  });

  it("refuses a graph where the work cannot move between pools", () => {
    const retail = graph("retail-order");
    const preview = previewMechanism(retail.nodes, retail.edges, "prefill_inputs")!;
    expect(preview.applicability.ok).toBe(false);
    expect(preview.applicability.reasons.join(" ")).toContain("same pool");
    expect(preview.patches).toEqual([]);
  });

  it("reuses the named preview and forks only when asked", () => {
    const ap = graph("ap-exception");
    const first = previewMechanism(ap.nodes, ap.edges, "prefill_inputs")!;
    const again = previewMechanism(ap.nodes, ap.edges, "prefill_inputs")!;
    expect(again.previewId).toBe(first.previewId);
    expect(again.alreadyApplied).toBe(false);

    const appliedGraph = applyPreview(ap.nodes, ap.edges, first);
    const reapplied = previewMechanism(appliedGraph.nodes, appliedGraph.edges, "prefill_inputs")!;
    expect(reapplied.alreadyApplied).toBe(true);
    expect(reapplied.previewId).toBe(first.previewId);

    const forked = previewMechanism(appliedGraph.nodes, appliedGraph.edges, "prefill_inputs", {
      fork: true,
    })!;
    expect(forked.fork).toBe(true);
    expect(forked.previewId).not.toBe(first.previewId);
  });

  it("applies the prefill so the route still computes with the new burden", () => {
    const ap = graph("ap-exception");
    const preview = previewMechanism(ap.nodes, ap.edges, "prefill_inputs")!;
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
      (patch) => patch.field === "activeSeconds" && patch.after !== patch.before && patch.nodeId !== after.scenario?.steps[0].id,
    );
    expect(second).toBeTruthy();
  });

  it("assists the review with a machine draft and a gate", () => {
    const ap = graph("ap-exception");
    const preview = previewMechanism(ap.nodes, ap.edges, "assist_review")!;
    expect(preview.applicability.ok).toBe(true);
    expect(preview.addNodes).toHaveLength(1);
    expect(preview.addNodes[0].data.title).toBe("Machine draft");
    expect(preview.removeEdges).toHaveLength(1);
    expect(preview.addEdges).toHaveLength(2);
    expect(preview.protectedGate).toBe("machine_output_checked");
    const next = applyPreview(ap.nodes, ap.edges, preview);
    const after = projectGraph(next.nodes, next.edges, ap.requested);
    expect(after.result).not.toBeNull();
    // The machine draft's gate is undecided; the route carries it visibly.
    expect(after.result?.requested.unknownGates).toContain("machine_output_checked");
    expect(after.scenario?.steps).toHaveLength(3);
  });
});
