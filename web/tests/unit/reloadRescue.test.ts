import { describe, expect, it, vi } from "vitest";

// The reload path reads the branch from the API; the store keeps its rescue
// logic testable by receiving only the returned graph.
vi.mock("../../src/api/client", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../src/api/client")>();
  return { ...actual, api: { ...actual.api, readBranch: vi.fn() } };
});

import { api } from "../../src/api/client";
import { seedEdges, seedNodes } from "../../src/domain/seed";
import { toGraphPayload } from "../../src/domain/snapshot";
import { useBlueprint } from "../../src/state/blueprint";
import { useWorkspace } from "../../src/state/workspace";

describe("reloadSaved survivor rescue (UX-02)", () => {
  it("explains a selected card the saved graph no longer has and focuses its survivor", async () => {
    const nodes = seedNodes.filter((node) => node.id !== "print");
    const edges = seedEdges.filter((edge) => edge.source !== "print" && edge.target !== "print");
    vi.mocked(api.readBranch).mockResolvedValue({
      id: "br-1",
      blueprint_id: "bp-1",
      name: "Baseline",
      parent_id: null,
      parent_rev: null,
      rev: 4,
      graph: toGraphPayload(nodes, edges),
    } as Awaited<ReturnType<typeof api.readBranch>>);

    useBlueprint.setState({
      blueprintId: "bp-1",
      branchId: "br-1",
      nodes: seedNodes,
      edges: seedEdges,
      selectedId: "print",
      saveState: "saved",
      rev: 3,
      history: [],
      future: [],
    });
    useWorkspace.setState({ selectedEdgeId: null, focusRequest: null, pendingAnnouncement: null });

    await useBlueprint.getState().reloadSaved();

    const state = useBlueprint.getState();
    expect(state.rev).toBe(4);
    expect(state.selectedId).not.toBe("print");
    expect(state.selectedId).not.toBeNull();
    expect(useWorkspace.getState().pendingAnnouncement).toBe(
      "Print labels is no longer in the saved graph; focus moved to Challenge the bottleneck",
    );
    expect(useWorkspace.getState().focusRequest?.nodeId).toBe(state.selectedId);
  });

  it("says nothing and moves nothing when the selected card survives the reload", async () => {
    vi.mocked(api.readBranch).mockResolvedValue({
      id: "br-1",
      blueprint_id: "bp-1",
      name: "Baseline",
      parent_id: null,
      parent_rev: null,
      rev: 5,
      graph: toGraphPayload(seedNodes, seedEdges),
    } as Awaited<ReturnType<typeof api.readBranch>>);

    useBlueprint.setState({
      blueprintId: "bp-1",
      branchId: "br-1",
      nodes: seedNodes,
      edges: seedEdges,
      selectedId: "print",
      saveState: "saved",
      rev: 4,
      history: [],
      future: [],
    });
    useWorkspace.setState({ selectedEdgeId: null, focusRequest: null, pendingAnnouncement: null });

    await useBlueprint.getState().reloadSaved();

    expect(useBlueprint.getState().selectedId).toBeNull();
    expect(useWorkspace.getState().pendingAnnouncement).toBeNull();
    expect(useWorkspace.getState().focusRequest).toBeNull();
  });
});
