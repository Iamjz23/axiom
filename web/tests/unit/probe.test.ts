import { describe, expect, it } from "vitest";
import ap from "../../../fixtures/studio/ap.axiom.json";
import { fromGraphPayload, type GraphPayload } from "../../src/domain/snapshot";
import { seedEdges, seedNodes } from "../../src/domain/seed";
import type { CardData } from "../../src/domain/types";
import { primaryPool } from "../../src/domain/telemetry";
import {
  faultChoices, projectProbe, compatibleFaults, runProbe, pinRecipe, verifyPin, type ProbeFault,
} from "../../src/domain/probe";

const current = fromGraphPayload(ap.graph as GraphPayload);
function fixture(changes: Record<string, Partial<CardData>> = {}) {
  const nodes = current.nodes.map((node) => ({ ...node, data: { ...node.data, ...changes[node.id] } }));
  return projectProbe(nodes, current.edges, changes["ap-demand"]?.requestedUnits ?? 10);
}
const fault = (kind: ProbeFault["kind"], node_id = "ap-reviewer"): ProbeFault => ({ kind, node_id });
const half = fault("half_capacity");
const load = fault("load_40", "ap-demand");
const absent = fault("reviewer_absent");
const malformed = fault("malformed_capacity");

describe("Probe isolated replay", () => {
  it("reports the real lost order, jam, exact load and only the witnessed inbound wires, never changes the source", () => {
    const board = fixture();
    const original = JSON.stringify(board);
    const result = runProbe(board, [half])!;
    expect(result.before.served).toBe(9);
    expect(result.after).toMatchObject({ served: 8, deferred: 2, requested: 10 });
    expect(primaryPool(result.preview!.derived)).toMatchObject({ load: "210.53%" });
    expect(result.highlight).toMatchObject({ rootIds: ["ap-reviewer"], jamId: "ap-exception", lossId: "ap-outcome" });
    expect(result.highlight?.edgeIds).toEqual(expect.arrayContaining(["ap-reviewer-exception", "ap-split-exception"]));
    expect(result.highlight?.edgeIds).not.toContain("ap-exception-outcome");
    expect(JSON.stringify(board)).toBe(original);
  });

  it("changes only the chosen resource; a non-review pool is never silently retargeted", () => {
    const board = fixture();
    const result = runProbe(board, [fault("reviewer_absent", "ap-clerk")])!;
    expect(result.after?.served).toBe(0);
    expect(result.highlight?.jamId).toBe("ap-intake");
    expect(result.highlight?.edgeIds).not.toContain("ap-intake-split");
    expect(result.preview?.derived.routed?.spec?.pools.find((p) => p.id === "reviewer")?.availableSeconds).toBe(1140);
    expect(runProbe(board, [absent])?.after?.served).toBe(0);
  });

  it("keeps load and mix distinct, with explicit integer apportionment and valid totals", () => {
    const board = fixture();
    const surge = runProbe(board, [load])!;
    expect(surge.after).toMatchObject({ requested: 14, served: 12, deferred: 2 });
    expect(surge.preview?.derived.routed?.spec?.cases).toMatchObject({ standard: 11, exception: 3 });
    expect(runProbe(board, [fault("coupled_mix", "ap-split")])?.after).toMatchObject({ requested: 12, served: 9, deferred: 3 });
    expect(runProbe(board, [fault("shift_exception", "ap-split")])?.preview?.derived.routed?.spec?.cases)
      .toMatchObject({ standard: 7, exception: 3 });
  });

  it("replays the ordered stack from pristine inputs and rejects conflicts or unrelated targets", () => {
    const board = fixture();
    const cases = [half, load];
    const a = runProbe(board, cases)!;
    const b = runProbe(board, [load, half])!;
    expect(a.after).toMatchObject({ requested: 14, served: 9, deferred: 5 });
    expect(a.digest).not.toEqual(b.digest);
    expect(a.digest).toEqual(runProbe(board, cases)?.digest);
    expect(compatibleFaults([half, load, fault("half_capacity", "ap-clerk")])).toBe(true);
    for (const invalid of [
      [], [half, half], [half, absent], [malformed, load], [load, fault("shift_exception", "ap-split")],
      [load, half, fault("half_capacity", "ap-clerk"), fault("delayed_approval", "ap-split")],
    ]) expect(compatibleFaults(invalid)).toBe(false);
    expect(runProbe(board, [fault("half_capacity", "ap-intake")])).toBeNull();
    expect(runProbe(board, [fault("delayed_approval", "ap-split")])).toBeNull();
  });

  it("never rewrites individual observations or includes private rows in a pin", () => {
    const board = fixture({
      "ap-demand": { requestedUnits: 2 },
      "ap-split": { order: "observed", observedCases: [
        { id: "private-case", source: "private-row", route: "standard" },
        { id: "sensitive", route: "exception" },
      ] },
    });
    for (const recipe of [load, fault("shift_exception", "ap-split"), fault("coupled_mix", "ap-split")]) {
      expect(runProbe(board, [recipe])).toBeNull();
    }
    const result = runProbe(board, [half])!;
    const pin = pinRecipe(result, 7);
    expect(JSON.stringify(pin)).not.toMatch(/private|sensitive|source|charged|receipt|labels|graph/i);
    expect(Object.keys(pin).sort()).toEqual(["base_rev","engine_version","faults","library_version","result_digest","version"]);
    expect(result.preview?.derived.routed?.spec?.cases).toEqual(board.derived.routed?.spec?.cases);
  });

  it("never claims an exact delta for unresolved capacity or projects a malformed input", () => {
    const board = fixture();
    const unknown = runProbe(board, [fault("missing_capacity")])!;
    expect(unknown.status).toBe("unknown");
    expect(unknown.after).toMatchObject({ served: null, bounds: [0, 10] });
    expect(unknown.highlight).toBeNull();
    const refusal = runProbe(board, [malformed])!;
    expect(refusal).toMatchObject({ status: "refused", after: null, preview: null, highlight: null });
  });

  it("applies a hold at the real gate and makes no claim that held orders reached review", () => {
    const board = fixture({
      "ap-split": { holdGate: "approval", holdPlacement: "before_exception" },
      "ap-exception": { gates: [{ id: "approval", state: "pass" }] },
    });
    const result = runProbe(board, [fault("delayed_approval", "ap-split")])!;
    expect(result.after).toMatchObject({ served: 8, held: 2, deferred: 0 });
    expect(result.highlight?.jamId).toBe("ap-split");
    expect(result.highlight?.edgeIds).not.toContain("ap-split-exception");
  });

  it("supports serial flows without pretending to have observed per-order traces", () => {
    const board = projectProbe(seedNodes, seedEdges, 6);
    const result = runProbe(board, [fault("half_capacity", "operator-pool")])!;
    expect(result.before.served).toBe(6);
    expect(result.after?.served).toBe(4);
    expect(result.highlight?.edgeIds).toContain("pool-print");
    expect(result.highlight?.edgeIds).not.toContain("flow-print-score");
    expect(runProbe(board, [fault("delayed_approval", "print")])?.after?.served).toBeNull();
    expect(runProbe(board, [fault("malformed_capacity", "operator-pool")])?.status).toBe("refused");
  });

  it("ensures selectable operating cards have scoped options and a real target", () => {
    const board = fixture();
    for (const n of board.nodes) {
      const choices = faultChoices(board, n.id);
      expect(choices.length).toBeGreaterThanOrEqual(2);
      expect(choices.length).toBeLessThanOrEqual(3);
      for (const item of choices) expect(runProbe(board, [item])).not.toBeNull();
    }
    expect(faultChoices(board, "ap-reviewer")[0]).toEqual(half);
    expect(faultChoices(board, "ap-demand")[0]).toEqual(load);
  });

  it("recomputes instead of trusting an old or edited saved result", () => {
    const board = fixture();
    const result = runProbe(board, [half])!;
    const pin = { ...pinRecipe(result, 7), branch_id: "branch", id: "pin" };
    expect(verifyPin(board, pin, "branch", 7)?.after?.served).toBe(8);
    expect(verifyPin(board, pin, "other", 7)).toBeNull();
    expect(verifyPin(board, pin, "branch", 8)).toBeNull();
    expect(verifyPin(board, { ...pin, result_digest: "abcdef1234567890" }, "branch", 7)).toBeNull();
    expect(verifyPin(fixture({ "ap-reviewer": { availableSeconds: 1500 } }), pin, "branch", 7)).toBeNull();
  });
});
