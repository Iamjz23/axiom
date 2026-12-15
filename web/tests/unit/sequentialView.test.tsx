// @vitest-environment jsdom
import { act, fireEvent, render, cleanup, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import joint from "../../../fixtures/studio/ap-plan.graph.json";
import shop from "../../../fixtures/studio/bike-plan.graph.json";
import { AdaptiveHud } from "../../src/panels/AdaptiveHud";
import { useTraceTour } from "../../src/panels/TraceTour";
import { useLiveBoard, type CanvasTools } from "../../src/canvas/liveBoard";
import type { BoardNode, CardData, GateState } from "../../src/domain/types";
import ap from "../../../fixtures/studio/ap.axiom.json";
import { useDerived } from "../../src/state/derived";
import { fromBoardPayload, fromGraphPayload, type GraphPayload } from "../../src/domain/snapshot";
import { faultChoices } from "../../src/domain/probe";
import { ghostOptions } from "../../src/domain/synthesis";
import { hudTelemetry, routeVolumes } from "../../src/domain/telemetry";
import { traceOrder, tourStops } from "../../src/domain/traceTour";
import { buildBattleCard } from "../../src/domain/battleCard";
import { compileOfflineSimulator } from "../../src/domain/offlineSimulator";
import type { WalkSnapshot } from "../../src/api/export";

afterEach(cleanup);
const legacy = fromGraphPayload(ap.graph as GraphPayload);

describe("schema 3 isolation", () => {
  it("refuses an incomplete joint plan even when the single split would have run", () => {
    const { nodes, edges, requestedUnits } = legacy;
    const { result, rerender } = renderHook(({ version }) => useDerived(nodes, edges, requestedUnits, version),
      { initialProps: { version: 2 as 2 | 3 } });
    const old = result.current;
    expect(old.routedRun?.result.ledger.completed).toBe(9);
    rerender({ version: 3 });
    const derived = result.current;
    const board = { nodes, edges, derived };
    expect(derived.digest).not.toBe(old.digest);
    expect(derived.sequential?.result).toBeNull();
    expect(derived.sequential?.issues.length).toBeGreaterThan(0);
    expect(derived.projection.result).toBeNull();
    expect(derived.routedRun).toBeNull();
    expect(derived.routedSummary).toBeNull();
    expect(derived.routed?.spec).toBeNull();
    expect(traceOrder(board)).toBeNull();
    expect(tourStops(board)).toBeNull();
    expect(routeVolumes(derived, nodes, edges).size).toBe(0);
    expect(hudTelemetry(derived).flow).toMatchObject({ served: "Unknown", held: "Unknown", traceable: false });
    for (const node of nodes) {
      expect(ghostOptions(board, node.id)).toEqual([]);
      expect(faultChoices(board, node.id)).toEqual([]);
    }
    rerender({ version: 2 });
    expect(result.current.digest).toBe(old.digest);
    expect(result.current.routedRun?.result).toEqual(old.routedRun?.result);
  });

  it.each(["current", "before"] as const)("refuses a schema-3 %s in both direct legacy builders", async (side) => {
    const old = { graph: ap.graph as GraphPayload, meta: null };
    const candidate = { graph: { ...old.graph, schema_version: 3 } as GraphPayload, meta: null };
    const packet: WalkSnapshot = {
      version: 1, comparison: "matched", synthetic: true,
      current: side === "current" ? candidate : old, before: side === "before" ? candidate : old,
    };
    await expect(buildBattleCard(packet)).rejects.toThrow();
    await expect(compileOfflineSimulator(packet)).rejects.toThrow();
  });
});

const invoices = fromBoardPayload(joint as GraphPayload);
const bikes = fromBoardPayload(shop as GraphPayload);
type Board = typeof invoices;
function updated(board: Board, id: string, patch: Partial<CardData>): Board {
  return { ...board, nodes: board.nodes.map((node: BoardNode) =>
    node.id === id ? { ...node, data: { ...node.data, ...patch } } : node) };
}
function approval(state: GateState) {
  return updated(invoices, "ap-approval", {
    gates: [{ id: "authorized_release", state, reviewer: "AP reviewer" }],
  });
}
function useBoard(initialProps: Board) {
  return renderHook(({ nodes, edges, requestedUnits }) => {
    const derived = useDerived(nodes, edges, requestedUnits, 3);
    return { derived, nodes, edges };
  }, { initialProps });
}

describe("two decisions, one witnessed path", () => {
  it("distinguishes planned joint demand from actual gate stops and charged work", () => {
    const { result } = useBoard(invoices);
    const board = result.current;
    const { sequential, routedRun, projection } = board.derived;
    expect(sequential?.result?.engineVersion).toBe("routed-week/2");
    expect(sequential?.result?.ledger).toMatchObject({ completed: 8, held: 2, deferred: 0, rejected: 0 });
    expect(routedRun).toBeNull();
    expect(projection.result).toBeNull();
    const metrics = hudTelemetry(board.derived);
    expect(metrics.flow).toMatchObject({ served: "8", held: "2", traceable: true });
    expect(metrics.bottleneck).toMatchObject({ id: "signer", load: "200%" });
    expect(metrics.bottleneck?.detail).toContain("0 s charged");
    expect(metrics.outcomes.map((o) => o.value)).toEqual(["10 of 10", "1,860 s"]);
    const volumes = routeVolumes(board.derived, board.nodes, board.edges);
    expect(volumes.get("ap-approval-sign")).toBe(0);
    expect(volumes.get("ap-approval-file")).toBe(8);
    expect(traceOrder(board)?.ordinal).toBe(8);
    const tenth = traceOrder(board, 10)!;
    expect(tenth.frames.map(f => f.nodeId)).toEqual([
      "ap-demand", "ap-intake", "ap-split", "ap-exception", "ap-approval",
    ]);
    expect(tenth.frames.at(-1)).toMatchObject({ disposition: "held", time: "390 s", edgeId: "ap-exception-outcome" });
    expect(tenth.frames.at(-1)?.story).toMatch(/held.*AP reviewer/i);
    expect(tenth.frames.every(f => f.cost == null)).toBe(true);
    expect(tourStops(board)).toBeNull();
    for (const ordinal of [0, -1, 8.5, 11, NaN]) expect(traceOrder(board, ordinal)).toBeNull();
    for (const node of board.nodes) {
      expect(ghostOptions(board, node.id)).toEqual([]);
      expect(faultChoices(board, node.id)).toEqual([]);
    }
  });

  it("replays prior commitments, never charges a deferred visit or calls it a rejection", () => {
    const { result, rerender } = useBoard(approval("pass"));
    const end = traceOrder(result.current, 10)?.frames.at(-1);
    expect(end).toMatchObject({ nodeId: "ap-sign", edgeId: "ap-approval-sign", poolNodeId: "ap-signer",
      time: "390 s", disposition: "deferred", capacity: { required: 60, remaining: 0 } });
    expect(hudTelemetry(result.current.derived).flow).toMatchObject({ served: "9", held: "0", note: "1 deferred" });
    rerender(approval("fail"));
    expect(traceOrder(result.current, 10)?.frames.at(-1)).toMatchObject({ nodeId: "ap-approval", disposition: "rejected" });
    expect(hudTelemetry(result.current.derived).flow).toMatchObject({ served: "8", held: "0", note: "2 rejected" });
    rerender(updated(approval("pass"), "ap-reviewer", { availableSeconds: null }));
    // The first case has already charged intake. Its filing might use
    // the same clerk again, so the tenth case cannot assume fresh capacity.
    expect(traceOrder(result.current, 1)?.frames.at(-1)).toMatchObject({
      time: "60 s", disposition: "capacity_unknown", nodeId: "ap-standard",
    });
    expect(traceOrder(result.current, 10)?.frames.at(-1)).toMatchObject({
      time: "0 s", disposition: "capacity_unknown", nodeId: "ap-intake",
    });
    expect(traceOrder(result.current, 10)?.frames.at(-1)?.capacity).toBeUndefined();
    const view = hudTelemetry(result.current.derived);
    expect(view.flow).toMatchObject({ served: "0–10", note: "10 unresolved" });
    expect(view.outcomes.map(o => o.value)).toEqual(["Unknown", "≥60 s"]);
    expect(routeVolumes(result.current.derived, invoices.nodes, invoices.edges).has("ap-split-standard")).toBe(false);
  });

  it("does not reveal the second decision as visited when an earlier gate prevents it", () => {
    const first = updated(invoices, "ap-split", { holdGate: "clerk_gate", holdPlacement: "before_exception",
      gates: [{ id: "clerk_gate", state: "unknown", reviewer: "Clerk" }] });
    const { result } = useBoard(first);
    const end = traceOrder(result.current, 10)?.frames.at(-1);
    expect(end).toMatchObject({ disposition: "held", nodeId: "ap-split", time: "60 s" });
    expect(end?.story).toMatch(/Clerk/);
    expect(hudTelemetry(result.current.derived).outcomes[0].value).toBe("8 of 10");
  });

  it("distinguishes an after-work hold and an outcome gate from stopped work", () => {
    const { result, rerender } = useBoard(updated(invoices, "ap-approval", { holdPlacement: "after_exception" }));
    expect(traceOrder(result.current, 8)?.frames.at(-1)).toMatchObject({
      time: "180 s", nodeId: "ap-sign", disposition: "held",
    });
    expect(traceOrder(result.current, 10)?.frames.at(-1)).toMatchObject({
      time: "390 s", nodeId: "ap-sign", disposition: "deferred",
    });
    rerender(updated(invoices, "ap-outcome", {
      gates: [{ id: "outcome", state: "fail", reviewer: "Controller" }],
    }));
    const rejected = traceOrder(result.current, 1)?.frames.at(-1);
    expect(rejected).toMatchObject({ time: "135 s", nodeId: "ap-outcome", disposition: "rejected" });
    expect(rejected?.story).toContain("Controller");
  });

  it("uses the second scenario's shared technician pool, never AP defaults", () => {
    const { result, rerender } = useBoard(bikes);
    expect(traceOrder(result.current)?.ordinal).toBe(4);
    expect(traceOrder(result.current, 6)?.frames.at(-1)).toMatchObject({
      time: "330 s", nodeId: "bike-inspection", disposition: "held",
    });
    rerender(updated(bikes, "bike-inspection", {
      gates: [{ id: "qualified_inspection", state: "pass", reviewer: "Qualified service inspector" }],
    }));
    expect(traceOrder(result.current, 6)?.frames.at(-1)).toMatchObject({
      time: "330 s", nodeId: "bike-safety", disposition: "deferred", capacity: { required: 120, remaining: 0 },
    });
  });
});

describe("schema-3 generation and playback", () => {
  it("does not infer the intersection, even for boards with identical marginals", () => {
    const { result, rerender } = useBoard(invoices);
    const prior = result.current.derived;
    expect(prior.sequential?.result?.trace[7]).toMatchObject({ first: "standard", second: "exception" });
    rerender(updated(invoices, "ap-approval", { jointCounts: { ss: 8, se: 0, es: 0, ee: 2 } }));
    expect(result.current.derived.digest).not.toBe(prior.digest);
    expect(result.current.derived.sequential?.result?.trace[7]).toMatchObject({ first: "standard", second: "standard" });
    expect(traceOrder(result.current)?.ordinal).toBe(9);
    rerender(updated(invoices, "ap-approval", { jointCounts: null }));
    expect(result.current.derived.sequential?.result).toBeNull();
    expect(traceOrder(result.current)).toBeNull();
  });

  it("holds a missing classification in ordered inputs without exposing row identifiers or source text", () => {
    const rows = (slot: number) => Array.from({ length: 10 }, (_, i) => ({
      id: "private-case-" + i, source: "private-source-" + i,
      route: (i === slot ? "unknown" : "standard") as "unknown" | "standard",
    }));
    const first = updated(invoices, "ap-split", {
      order: "observed", standardCases: 9, exceptionCases: 0, missingCases: 1, observedCases: rows(2),
    });
    const both = updated(first, "ap-approval", {
      order: "observed", standardCases: 9, exceptionCases: 0, missingCases: 1, observedCases: rows(0), jointCounts: null,
    });
    const { result } = useBoard(both);
    const trace = traceOrder(result.current, 3);
    expect(trace?.basis).toBe("Ordered cases");
    expect(trace?.frames.at(-1)).toMatchObject({ disposition: "held", nodeId: "ap-split", time: "60 s" });
    expect(trace?.frames.at(-1)?.story).toMatch(/classification is missing/i);
    expect(traceOrder(result.current, 1)?.frames.at(-1)?.nodeId).toBe("ap-approval");
    expect(JSON.stringify(trace)).not.toContain("private-");
    const { result: live } = renderHook(() => useLiveBoard({ ...result.current, masked: false, meta: null, enabled: true,
      disabled: true, trace: null, tools: { reviewing: true } as CanvasTools, envelope: null }));
    expect(live.current?.nodes.get("ap-approval")?.private).toBe(true);
    expect(live.current?.edges.get("ap-standard-outcome")?.private).toBe(true);
  });

  it("does not replay 10 cases on a drag; a replaced wire, changed volume or handle invalidates immediately", () => {
    const { result, rerender } = useBoard(invoices);
    const run = result.current.derived.sequential?.result;
    rerender({ ...invoices, nodes: invoices.nodes.map((node) => ({ ...node, position: { x: 0, y: 20 } })) });
    expect(result.current.derived.sequential?.result).toBe(run);
    const edges = invoices.edges.map((edge, i) => i === 0 ? { ...edge, id: "incoming-new" } : edge);
    rerender({ ...invoices, edges });
    expect(result.current.derived.sequential?.result).not.toBe(run);
    expect(traceOrder(result.current)?.frames[1].edgeId).toBe("incoming-new");
    rerender({ ...invoices, edges: edges.map((edge, i) => i === 0 ? { ...edge, sourceHandle: "exception_out" } : edge) });
    expect(result.current.derived.sequential?.result).toBeNull();
    rerender({ ...invoices, requestedUnits: 9 });
    expect(result.current.derived.sequential?.result).toBeNull();
  });

  it("links the chosen row and locked canvas, but never discloses the trace under mask", () => {
    const { result, rerender } = renderHook(({ masked }) => {
      const { nodes, edges, requestedUnits } = invoices;
      const derived = useDerived(nodes, edges, requestedUnits, 3);
      const player = useTraceTour({ derived, nodes, edges, masked, sessionKey: "test:1" });
      const live = useLiveBoard({ derived, nodes, edges, masked, meta: null, enabled: true, disabled: true,
        trace: player.highlight, tools: { reviewing: true } as CanvasTools, envelope: null });
      return { live, player };
    }, { initialProps: { masked: false } });
    expect(result.current.player.tourReady).toBe(false);
    expect(result.current.live?.nodes.get("ap-approval")).toMatchObject({ control: null, metric: "10 reached" });
    expect(result.current.live?.nodes.get("ap-signer")?.metric).toBe("60 s available");
    expect(result.current.live?.edges.get("ap-approval-sign")?.count).toBe(0);
    act(() => result.current.player.startTraceAt(10));
    expect(result.current.live?.trace?.nodeId).toBe("ap-demand");
    expect(result.current.player.ordinal).toBe(10);
    rerender({ masked: true });
    expect(result.current.live?.trace).toBeNull();
    expect(result.current.live?.nodes.get("ap-approval")?.metric).toBeNull();
    expect(result.current.live?.edges.get("ap-approval-sign")?.count).toBeUndefined();
    expect(result.current.player.ordinal).toBeNull();
  });

  it("handles case choice, keyboard navigation, branch changes, cancellation and no legacy trust", () => {
    const trust = vi.fn();
    function Harness({ masked = false, revision = 1, board = invoices }) {
      const { nodes, edges, requestedUnits } = board;
      const derived = useDerived(nodes, edges, requestedUnits, 3);
      const player = useTraceTour({ derived, nodes, edges, masked, sessionKey: "test:" + revision });
      return <>
        <AdaptiveHud {...{ derived, masked }} traceLabel={player.traceLabel} onTrace={player.startTrace}
          traceReady={player.traceReady} onTrust={trust} onDetails={vi.fn()} meta={null} />
        {player.controls}
      </>;
    }
    const { container, rerender } = render(<Harness />);
    const start = () => fireEvent.click(container.querySelector(".hud-trace")!);
    const section = () => container.querySelector("#studio-playback");
    expect(container.textContent).toContain("8 of 10 served");
    expect(container.textContent).toContain("MODELED");
    expect(container.textContent).toContain("Joint scenario");
    expect(container.textContent).not.toMatch(/Local only|Check sharing|BATTLE-TESTED|redactions/);
    expect(container.querySelector("button.hud-trust")).toBeNull();
    start();
    expect(section()?.textContent).toContain("Joint scenario");
    const order = container.querySelector<HTMLInputElement>("#playback-order")!;
    expect(order.value).toBe("8");
    fireEvent.change(order, { target: { value: "10" } });
    for (let i = 0; i < 4; i++) fireEvent.keyDown(section()!, { key: "ArrowRight" });
    expect(section()?.getAttribute("data-disposition")).toBe("held");
    expect(section()?.textContent).toContain("AP reviewer");
    expect(section()?.textContent).toContain("390 s");
    expect(section()?.textContent).not.toContain("CAD");
    fireEvent.keyDown(section()!, { key: "Escape" });
    expect(section()).toBeNull();
    start();
    rerender(<Harness revision={2} />);
    expect(section()).toBeNull();
    start();
    rerender(<Harness revision={2} board={approval("pass")} />);
    expect(section()).toBeNull();
    start();
    rerender(<Harness revision={2} masked board={approval("pass")} />);
    expect(section()).toBeNull();
    expect(container.textContent).not.toMatch(/signer|invoice|reviewer|served|held/i);
    expect(trust).not.toHaveBeenCalled();
  });
});
