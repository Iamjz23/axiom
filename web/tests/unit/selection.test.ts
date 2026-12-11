import { beforeEach, describe, expect, it } from "vitest";
import { seedEdges, seedNodes } from "../../src/domain/seed";
import { useBlueprint } from "../../src/state/blueprint";
import { useWorkspace } from "../../src/state/workspace";

/**
 * W4a.5: a wire selection is workspace state, not graph state, and every whole
 * graph transition clears it. These are the transitions the e2e leg cannot
 * isolate because a removal already clears it.
 */
describe("wire selection across graph transitions", () => {
  beforeEach(() => {
    useBlueprint.setState({
      nodes: seedNodes,
      edges: seedEdges,
      selectedId: null,
      history: [],
      future: [],
      saveState: "saved",
      requestedUnits: 6,
    });
    useWorkspace.setState({ selectedEdgeId: null, focusRequest: null, pendingAnnouncement: null });
  });

  it("selecting a wire clears the selected card and selecting a card clears the wire", () => {
    useBlueprint.getState().select("print");
    useBlueprint.getState().selectEdge("flow-print-score");
    expect(useWorkspace.getState().selectedEdgeId).toBe("flow-print-score");
    expect(useBlueprint.getState().selectedId).toBeNull();

    useBlueprint.getState().select("demand");
    expect(useWorkspace.getState().selectedEdgeId).toBeNull();
    expect(useBlueprint.getState().selectedId).toBe("demand");
  });

  it("undo and redo clear a wire selection", () => {
    useBlueprint.getState().record();
    useBlueprint.getState().selectEdge("flow-print-score");
    useBlueprint.getState().undo();
    expect(useWorkspace.getState().selectedEdgeId).toBeNull();

    useBlueprint.getState().selectEdge("flow-print-score");
    useBlueprint.getState().redo();
    expect(useWorkspace.getState().selectedEdgeId).toBeNull();
  });

  it("applying a whole graph clears a wire selection", () => {
    useBlueprint.getState().selectEdge("flow-print-score");
    useBlueprint.getState().applyGraph({ nodes: seedNodes, edges: seedEdges, nextNodeNumber: 3 });
    expect(useWorkspace.getState().selectedEdgeId).toBeNull();
  });

  it("a newly created card takes the selection from a wire", () => {
    useBlueprint.getState().selectEdge("flow-print-score");
    useBlueprint.getState().addProcess();
    expect(useWorkspace.getState().selectedEdgeId).toBeNull();
    expect(useBlueprint.getState().selectedId).not.toBeNull();
  });
});
