import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { api, type Branch } from "../../src/api/client";
import { verdictFingerprint } from "../../src/domain/compare";
import { seedEdges, seedNodes } from "../../src/domain/seed";
import { toGraphPayload } from "../../src/domain/snapshot";
import type { Candidate } from "../../src/domain/types";
import { OpportunityPanel } from "../../src/panels/OpportunityPanel";
import { useBlueprint } from "../../src/state/blueprint";

const original = useBlueprint.getState();
const history = {
  computedAt: "2026-01-01", verdict: "ready", metric: "weekly_contribution_delta",
  reasons: ["Old recommendation"], question: null, baselineRev: 3, candidateRev: 2, units: 10000,
  rows: [{ units: 10000, baseline: 2 ** 53, candidate: 2 ** 53, delta: 1 }],
} as const;

function open(legacy = false) {
  const nodes = structuredClone(seedNodes);
  Object.assign(nodes[0].data, { requestedUnits: 10000, unitPriceCents: 900719925475 });
  Object.assign(nodes[1].data, { activeSeconds: 1, rateCentsPerHour: 0, unitCents: 0 });
  nodes[2].data.availableSeconds = 10000;
  nodes[3].data.fixedWeeklyCents = 9007;
  const proposal: Candidate = {
    id: "test", mechanism: "One cent", rival: "", nextTest: "Compare", stopIf: "Order displaced", owner: "Shop owner",
    sampleAccess: "available", metric: "weekly_contribution_delta", proposedBranchId: "b", baselineBranchId: "a",
    estimatedTestMinutes: null, conditionId: "proof_approved",
  };
  if (legacy) proposal.evaluation = { ...history, rows: [...history.rows], reasons: [...history.reasons],
    fingerprint: verdictFingerprint(nodes, seedEdges) };
  nodes[3].data.candidates = [proposal];
  const b: Branch = { id: "b", rev: 2, blueprint_id: "test", parent_id: "a", parent_rev: 3, name: "B",
    graph: toGraphPayload(nodes, seedEdges) };
  const a: Branch = { ...structuredClone(b), id: "a", name: "A", rev: 3, parent_id: null, parent_rev: null };
  a.graph.nodes[3].data.fixedWeeklyCents = 9008;
  const update = vi.fn((id, patch) => useBlueprint.setState(s => ({
    nodes: s.nodes.map(n => n.id === id ? { ...n, data: { ...n.data, ...patch } } : n),
  })));
  useBlueprint.setState({
    nodes, edges: seedEdges, requestedUnits: 10000, rev: 2, branches: [a, b],
    blueprintId: "test", branchId: "b", flushSave: async () => {}, updateNodeData: update,
  });
  vi.spyOn(api, "readBranch").mockImplementation(async id => id === "a" ? a : b);
  const { container } = render(<OpportunityPanel onClose={() => {}} />);
  const item = container.querySelector('[data-candidate="test"]')!;
  const run = () => fireEvent.click(screen.getByRole("button", { name: "Recompute against its baseline" }));
  return { a, b, item, run, update };
}

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  useBlueprint.setState(original, true);
});

describe("V1.3: shortlist disclosure", () => {
  it("does not present rounded historical amounts as a current recommendation", () => {
    const { item } = open(true);
    expect(item).toHaveAttribute("data-status", "check_first");
    expect(item).toHaveTextContent(/recompute/i);
    expect(item).not.toHaveTextContent(/9007199254740992|Old recommendation/);
  });
  it("shows the exact operands and one-cent delta, not a duplicate unknown numeric row", async () => {
    const { item, run, update } = open();
    run();
    await waitFor(() => expect(update).toHaveBeenCalledOnce());
    expect(item).toHaveAttribute("data-status", "ready");
    expect(item).toHaveTextContent(/9007199254740992.*9007199254740993.*\+1/);
    expect(item).not.toHaveTextContent(/\?\s*→\s*\?/);
    const restored = JSON.parse(JSON.stringify(useBlueprint.getState().nodes));
    const record = restored[3].data.candidates[0].evaluation;
    expect(record.fingerprint).toMatch(/^shortlist\/1:/);
    expect(record.fingerprint.length).toBeLessThanOrEqual(64);
    expect(record.rows[0]).toEqual({ units: 10000, baseline: null, candidate: null, delta: 1 });
    act(() => useBlueprint.setState({ nodes: restored, rev: 3 }));
    expect(item).toHaveAttribute("data-status", "ready");
    const changed = structuredClone(restored);
    changed[3].data.candidates[0].owner = "Another test owner";
    act(() => useBlueprint.setState({ nodes: changed, rev: 4 }));
    expect(item).toHaveAttribute("data-status", "check_first");
    expect(item).not.toHaveTextContent(/9007199254740993/);
  });
  it("does not override a changed saved volume with the same scenario volume", async () => {
    const { item, a, run, update } = open();
    a.graph.nodes[0].data.requestedUnits = 9999;
    run();
    await waitFor(() => expect(update).toHaveBeenCalledOnce());
    expect(item).toHaveAttribute("data-status", "check_first");
    expect(item).not.toHaveTextContent(/9007199254740993/);
  });
  it("cannot attach an answer from a different saved branch", async () => {
    const { b, run, update, item } = open();
    b.id = "foreign";
    run();
    await waitFor(() => expect(screen.getByRole("button", { name: "Recompute against its baseline" })).toBeEnabled());
    expect(update).not.toHaveBeenCalled();
    expect(item).toHaveAttribute("data-status", "check_first");
  });
});
