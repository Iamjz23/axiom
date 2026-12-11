import { beforeEach, describe, expect, it } from "vitest";
import { seedEdges, seedNodes } from "../../src/domain/seed";
import { useBlueprint } from "../../src/state/blueprint";

/**
 * W4c: a nudge is the pointer alternative to dragging. It moves a fixed 20
 * canvas units, records once so each press is its own undo step, and touches the
 * draft so the move is saved.
 */
describe("position nudge", () => {
  beforeEach(() => {
    useBlueprint.setState({
      nodes: seedNodes,
      edges: seedEdges,
      selectedId: "print",
      history: [],
      future: [],
      saveState: "saved",
      requestedUnits: 6,
      branchId: null,
    });
  });

  const position = () => useBlueprint.getState().nodes.find((node) => node.id === "print")!.position;

  it("moves one card 20 units and leaves the others alone", () => {
    useBlueprint.getState().nudgeNode("print", 20, 0);
    expect(position()).toEqual({ x: 420, y: 300 });
    expect(useBlueprint.getState().nodes.find((node) => node.id === "demand")!.position).toEqual({
      x: 40,
      y: 40,
    });
    useBlueprint.getState().nudgeNode("print", 0, -20);
    expect(position()).toEqual({ x: 420, y: 280 });
  });

  it("records one step per press, so two presses need two undos", () => {
    useBlueprint.getState().nudgeNode("print", 20, 0);
    useBlueprint.getState().nudgeNode("print", 20, 0);
    expect(position()).toEqual({ x: 440, y: 300 });
    expect(useBlueprint.getState().history).toHaveLength(2);
    useBlueprint.getState().undo();
    expect(position()).toEqual({ x: 420, y: 300 });
    useBlueprint.getState().undo();
    expect(position()).toEqual({ x: 400, y: 300 });
  });

  it("touches the draft so the move can be saved", () => {
    useBlueprint.setState({ branchId: "br_test", saveState: "saved" });
    useBlueprint.getState().nudgeNode("print", 20, 0);
    expect(useBlueprint.getState().saveState).toBe("unsaved");
  });

  it("ignores a card that is no longer on the board", () => {
    const before = useBlueprint.getState().history.length;
    useBlueprint.getState().nudgeNode("nowhere", 20, 0);
    expect(useBlueprint.getState().history).toHaveLength(before);
  });
});
