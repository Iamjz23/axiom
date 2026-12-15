// @vitest-environment jsdom
import { act, cleanup, render } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { applyNodeChanges } from "@xyflow/react";
import { Board, type BoardDiffOverlay } from "../../src/canvas/Board";
import { graphDiff } from "../../src/domain/diff";
import type { BoardNode, BoardEdge, CardData } from "../../src/domain/types";
import { fromBoardPayload, type GraphPayload } from "../../src/domain/snapshot";
import { useBlueprint } from "../../src/state/blueprint";
import { useWorkspace } from "../../src/state/workspace";
import graph from "./r5CommittedBoard.fixture.json";

type Draw = {
  nodes: BoardNode[];
  edges: BoardEdge[];
  elementsSelectable: boolean;
  onNodesChange?: unknown;
  nodesDraggable: boolean;
};

const delivered = vi.hoisted(() => ({ current: null as Draw | null }));
// Observe the real Board's public renderer boundary. The adapter is the only
// seam replaced here; the store, graph diff, style/group/mark projection and
// actual XYFlow immutable position update below are production code.
vi.mock("@xyflow/react", async (load) => ({
  ...(await load<typeof import("@xyflow/react")>()),
  ReactFlow(props: Draw) { delivered.current = props; return null; },
}));

const bp0 = useBlueprint.getState();
const ws0 = useWorkspace.getState();
function current() {
  if (!delivered.current) throw new Error("Board did not deliver a projection");
  return delivered.current;
}
const toggle = vi.fn();
const fixture = () => fromBoardPayload(structuredClone(graph) as unknown as GraphPayload);
const byNode = (view: Draw, key: string) => view.nodes.find(n => n.id === key)!;
const byEdge = (view: Draw, key: string) => view.edges.find(e => e.id === key)!;
const freshNode = (n: BoardNode, patch: Partial<CardData>) => ({ ...n, data: { ...n.data, ...patch } });
function changeNode(id: string, patch: Partial<CardData>) {
  act(() => useBlueprint.setState(s => ({
    nodes: s.nodes.map(n => n.id === id ? freshNode(n, patch) : n),
  })));
}
function exactValues(result: Draw) {
  // Cold mounts legitimately own different callback identities; assert their
  // callable presence, and compare every other rendered field verbatim.
  return {
    nodes: result.nodes,
    edges: result.edges.map(edge => {
      const data = edge.data as Record<string, unknown> | undefined;
      return {
        ...edge, data: data && {
          ...data, onInsert: typeof data.onInsert, onOpenCases: typeof data.onOpenCases,
        },
      };
    }),
    elementsSelectable: result.elementsSelectable, nodesDraggable: result.nodesDraggable,
    onNodesChange: typeof result.onNodesChange,
  };
}
beforeEach(() => {
  delivered.current = null;
  toggle.mockClear();
  const { nodes, edges } = fixture();
  expect(nodes).toHaveLength(100);
  expect(edges).toHaveLength(200);
  useBlueprint.setState({ nodes, edges, selectedId: "step-1", blueprintId: "render-fixture", branchId: "trial", focusMode: false });
  useWorkspace.setState({ layer: "work", selectedEdgeId: null, pendingConnection: null, caseArm: null });
});
afterEach(() => {
  cleanup();
  useBlueprint.setState(bp0, true);
  useWorkspace.setState(ws0, true);
});

function trialOverlay(showRemoved = false): BoardDiffOverlay {
  const base = fixture();
  const state = useBlueprint.getState();
  const diff = graphDiff(base, { nodes: state.nodes, edges: state.edges });
  return { baseline: base, baselineName: "Baseline", diff, generation: "saved-gen", showRemoved, onToggleRemoved: toggle };
}
function cold(props: {diffOverlay?: BoardDiffOverlay; readOnlyPlan?: {nodes:BoardNode[]; edges:BoardEdge[]}}) {
  const keep = render(<Board {...props} />);
  const data = current();
  keep.unmount();
  return data;
}

it.each([true, false])("reuses 99 normal cards and 200 wires on step-45 move when removed cards were %s", (showRemoved) => {
  changeNode("step-1", { activeSeconds: 120 });
  const o = trialOverlay(showRemoved);
  const view = render(<Board diffOverlay={o} />);
  const before = current();
  expect(byNode(before, "step-45").position).toEqual({ x: 1160, y: 1100 });
  expect(view.container.querySelector("#board-diff")?.getAttribute("data-changed")).toBe("1");
  act(() => useBlueprint.setState(s => ({
    nodes: applyNodeChanges([{ id: "step-45", type: "position", position: { x: 1453 + 1/3, y: 1246 + 2/3 }, dragging: true }], s.nodes),
  })));
  const after = current();
  const unchangedNodes = after.nodes.filter((node, i) => node === before.nodes[i]);
  const unchangedEdges = after.edges.filter((edge, i) => edge === before.edges[i]);
  console.log("board projection inventory", unchangedNodes.length, unchangedEdges.length);
  expect(byNode(after, "step-45")).not.toBe(byNode(before, "step-45"));
  expect(byNode(after, "step-45").position).toEqual({ x: 1453 + 1/3, y: 1246 + 2/3 });
  expect(byNode(after, "step-1").className).toContain("node-diff--changed");
  expect(view.container.querySelector("#board-diff")?.getAttribute("data-generation")).toBe("saved-gen");
  expect(exactValues(after)).toEqual(exactValues(cold({diffOverlay:o})));
  expect(unchangedNodes).toHaveLength(99);
  expect(unchangedEdges).toHaveLength(200);
});

it("retains exact delivery, route, label, selected and authority changes rather than reusing stale draw props", () => {
  const o = trialOverlay(true);
  const view = render(<Board diffOverlay={o} />);
  const first = current();
  expect(byEdge(first,"flow-split-standard").data?.arm).toBe("standard");
  expect(byEdge(first,"flow-split-standard").data?.count).toBe(8);
  changeNode("split", {standardCases:7, exceptionCases:3});
  expect(byEdge(current(),"flow-split-standard").data?.count).toBe(7);
  changeNode("step-1", { title: "Changed owner-facing name", review: "contradicted", activeSeconds: 120 });
  const renamed = current();
  expect(byEdge(renamed,"flow-split-standard").ariaLabel).toContain("Changed owner-facing name");
  expect(byEdge(renamed,"flow-split-standard")).not.toBe(byEdge(first,"flow-split-standard"));
  expect(byNode(renamed,"step-1").data.review).toBe("contradicted");
  act(() => {
    useWorkspace.setState({layer:"decision",selectedEdgeId:"flow-split-standard"});
    useBlueprint.setState(s => ({
      selectedId: "intake",
      edges: s.edges.map(e => e.id === "flow-split-standard"
        ? { ...e, sourceHandle:"exception_out", targetHandle:"volume_in", interactionWidth:88 } : e),
      nodes: s.nodes.map(n => n.id === "split" ? freshNode(n, { gates: [{ id: "authorized_release", state:"pass", reviewer: "A different approver" }] }) : n)
    }));
  });
  const changed = current();
  expect(byNode(changed, "step-1").selected).toBe(false);
  expect(byEdge(changed,"flow-split-standard").selected).toBe(true);
  expect(byEdge(changed,"flow-split-standard").data?.arm).toBe("exception");
  expect(byNode(changed,"split").data.gates?.[0].reviewer).toBe("A different approver");
  expect(byEdge(changed,"flow-split-standard").data?.decision).toContain("A different approver");
  expect(exactValues(changed)).toEqual(exactValues(cold({diffOverlay:o})));
  view.unmount();
});

it("never shares prior draw objects across a sibling, read-only or ghost scope", () => {
  const initial = useBlueprint.getState();
  const removed = initial.nodes.find(n=>n.id==="step-2")!;
  const base = {nodes:initial.nodes,edges:initial.edges};
  act(() => useBlueprint.setState(s => ({
    nodes:s.nodes.filter(n=>n!==removed),edges:s.edges.filter(e=>e.source!==removed.id && e.target!==removed.id),
  })));
  const o=trialOverlay(true);
  const view=render(<Board diffOverlay={o} />);
  const prior=current();
  expect(prior.nodes.some(n=>n.id===removed.id && String(n.type)==="ghost")).toBe(true);
  act(() => useBlueprint.setState({ branchId: "sibling" }));
  view.rerender(<Board />);
  const sibling=current();
  expect(byNode(sibling,"step-1")).not.toBe(byNode(prior,"step-1"));
  expect(byEdge(sibling,"flow-split-standard")).not.toBe(byEdge(prior,"flow-split-standard"));
  expect(sibling.nodes.some(n=>String(n.type)==="ghost")).toBe(false);
  view.rerender(<Board readOnlyPlan={base}/>);
  const readOnly=current();
  expect(readOnly.onNodesChange).toBeUndefined();
  expect(readOnly.nodesDraggable).toBe(false);
  expect(byNode(readOnly,"step-1")).not.toBe(byNode(sibling,"step-1"));
  expect(exactValues(readOnly)).toEqual(exactValues(cold({readOnlyPlan:base})));
});
