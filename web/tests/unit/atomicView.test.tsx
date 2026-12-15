// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import ap from "../../../fixtures/studio/ap-joint.graph.json";
import bike from "../../../fixtures/studio/bike-joint.graph.json";
import old from "../../../fixtures/studio/ap-plan.graph.json";
import legacy from "../../../fixtures/studio/ap.axiom.json";
import { useDerived } from "../../src/state/derived";
import { fromBoardPayload, type GraphPayload } from "../../src/domain/snapshot";
import type { CardData } from "../../src/domain/types";
import { hudTelemetry, routeVolumes } from "../../src/domain/telemetry";
import { traceOrder, tourStops } from "../../src/domain/traceTour";
import { ghostOptions } from "../../src/domain/synthesis";
import { faultChoices } from "../../src/domain/probe";
import { useLiveBoard, type CanvasTools } from "../../src/canvas/liveBoard";
import { useTraceTour } from "../../src/panels/TraceTour";
import { JointWitness } from "../../src/panels/JointWitness";
import { AdaptiveHud } from "../../src/panels/AdaptiveHud";
import { buildBattleCard } from "../../src/domain/battleCard";
import { compileOfflineSimulator } from "../../src/domain/offlineSimulator";
import type { WalkSnapshot } from "../../src/api/export";

afterEach(cleanup);
const board = (graph: unknown) => fromBoardPayload(graph as GraphPayload);
const start = board(ap);
type Board = typeof start;
function edit(b: Board, id: string, patch: Partial<CardData>) {
  return { ...b, nodes: b.nodes.map(n => n.id === id ? { ...n, data: { ...n.data, ...patch } } : n) };
}
function run(b: Board, version: 3 | 4 = 4) {
  return { ...b, derived: useDerived(b.nodes, b.edges, b.requestedUnits, version) };
}
function read(b: Board = start) {
  return renderHook((src) => run(src), { initialProps: b });
}
function setup(signer: number | null, translator: number | null, retry?: "pass" | "fail" | "unknown") {
  const b = edit(edit(start, "ap-signer", { availableSeconds: signer }), "ap-translator", { availableSeconds: translator });
  return retry ? edit(b, "ap-sign", { retryEvents: [
    { ordinal: 8, caseId: "se-1", trigger: "verification_failed", secondOutcome: retry },
  ] }) : b;
}

describe("atomic plan projection", () => {
  it("one short partner stops the operation, not prior work", () => {
    const { result } = read();
    const b = result.current;
    const plan = b.derived.atomic?.result;
    expect(plan?.engineVersion).toBe("routed-week/3");
    expect(plan?.ledger).toMatchObject({ arrived: 10, completed: 9, deferred: 1 });
    expect(plan?.ledger.pools.find(p => p.id === "signer")).toMatchObject({
      availableSeconds: 120, demandSeconds: 120, usedSeconds: 60,
    });
    expect(plan?.ledger.pools.find(p => p.id === "translator")).toMatchObject({
      availableSeconds: 20, demandSeconds: 40, usedSeconds: 20,
    });
    const view = hudTelemetry(b.derived);
    expect(view.flow).toMatchObject({ served: "9", held: "0", note: "1 deferred" });
    expect(view.bottleneck).toMatchObject({ id: "translator", load: "200%" });
    expect(view.outcomes[1].value).toBe("1,940 s");
    const frame = traceOrder(b)?.frames.at(-1);
    expect(frame).toMatchObject({ disposition: "deferred", nodeId: "ap-sign", time: "390 s" });
    expect(frame?.poolNodeIds?.slice().sort()).toEqual(["ap-signer", "ap-translator"]);
    expect(frame?.story).toMatch(/Translator.*20 s.*0 s/i);
    expect(frame?.cost).toBeUndefined();
    expect(b.derived.sequential).toBeUndefined();
    expect(b.derived.projection.result).toBeNull();
    expect(b.derived.routedRun).toBeNull();
    expect(tourStops(b)).toBeNull();
    expect(ghostOptions(b, "ap-sign")).toEqual([]);
    expect(faultChoices(b, "ap-signer")).toEqual([]);
  });

  it("a known block wins over an unknown partner; unknown-only is not zero", () => {
    const { result, rerender } = read(setup(59, null));
    expect(traceOrder(result.current)?.frames.at(-1)?.disposition).toBe("deferred");
    expect(traceOrder(result.current)?.frames.at(-1)?.story).toMatch(/Signer.*60 s.*59 s/i);
    rerender(setup(120, null));
    expect(traceOrder(result.current)?.frames.at(-1)?.disposition).toBe("capacity_unknown");
    expect(traceOrder(result.current, 9)?.frames.at(-1)?.disposition).toBe("completed");
    expect(hudTelemetry(result.current.derived).flow).toMatchObject({ served: "8–10", note: "2 unresolved" });
    expect(routeVolumes(result.current.derived, start.nodes, start.edges).has("ap-sign-outcome")).toBe(false);
  });

  it("retries the exact operation once; does not count the case or incoming wire twice", () => {
    const { result, rerender } = read(setup(120, 40, "pass"));
    const row = traceOrder(result.current, 8);
    const steps = row?.frames.filter(f => f.nodeId === "ap-sign");
    expect(steps).toHaveLength(2);
    expect(steps?.[0]).toMatchObject({ edgeId: "ap-approval-sign", attempt: 1, time: "200 s" });
    expect(steps?.[0].story).toMatch(/verification failed/i);
    expect(steps?.[1]).toMatchObject({ edgeId: null, attempt: 2, time: "280 s" });
    expect(steps?.[1].story).toMatch(/retry passed/i);
    expect(row?.frames.at(-1)?.disposition).toBe("completed");
    expect(traceOrder(result.current, 10)?.frames.at(-1)?.disposition).toBe("deferred");
    expect(routeVolumes(result.current.derived, start.nodes, start.edges).get("ap-approval-sign")).toBe(2);
    expect(result.current.derived.atomic?.arrivals.get("ap-sign")).toBe(2);
    rerender(setup(120, 20, "pass"));
    expect(traceOrder(result.current, 8)?.frames.at(-1)).toMatchObject({
      edgeId: null, disposition: "deferred", attempt: 2, time: "200 s",
    });
    expect(result.current.derived.atomic?.result?.ledger).toMatchObject({
      completed: 8, deferred: 2, retryAttempts: 1, retryExhausted: 0,
    });
  });

  it.each(["fail", "unknown"] as const)("holds %s retry once, never a third attempt", (outcome) => {
    const { result } = read(setup(180, 60, outcome));
    const frames = traceOrder(result.current, 8)!.frames;
    expect(frames.filter(f => f.nodeId === "ap-sign")).toHaveLength(2);
    expect(frames.at(-1)).toMatchObject({ disposition: "held", attempt: 2, time: "280 s" });
    expect(frames.at(-1)?.story).toContain(outcome === "fail" ? "Retry exhausted" : "Retry unconfirmed");
    expect(traceOrder(result.current, 10)?.frames.at(-1)?.disposition).toBe("completed");
    expect(result.current.derived.atomic?.result?.ledger).toMatchObject({
      completed: 9, held: 1, retryExhausted: Number(outcome === "fail"), retryUnconfirmed: Number(outcome === "unknown"),
    });
  });

  it("keeps the ordered service example distinct, with both technician attempts on a single case", () => {
    const { result } = read(board(bike));
    const first = traceOrder(result.current, 1);
    expect(first?.frames.at(-1)).toMatchObject({ disposition: "completed", time: "450 s" });
    expect(JSON.stringify(first)).not.toContain("bike-Z");
    expect(traceOrder(result.current, 4)?.frames.at(-1)).toMatchObject({
      nodeId: "bike-safety", disposition: "deferred", time: "330 s",
    });
    expect(result.current.derived.atomic?.result?.ledger).toMatchObject({ arrived: 6, completed: 5, deferred: 1 });
  });

  it("invalidates on version change; never runs a cycle or invalid vector as a legacy plan", () => {
    const b = board(old);
    const { result, rerender } = renderHook(({ src, version }) => run(src, version),
      { initialProps: { src: b, version: 3 as 3 | 4 } });
    const prior = result.current.derived;
    expect(prior.sequential?.result?.engineVersion).toBe("routed-week/2");
    rerender({ src: b, version: 4 });
    expect(result.current.derived.digest).not.toBe(prior.digest);
    expect(result.current.derived.sequential).toBeUndefined();
    const loop = { ...start, edges: start.edges.map(e => e.source === "ap-sign" ? { ...e, target: "ap-sign" } : e) };
    const invalid = edit(start, "ap-sign", { extraResources: [{ resourceId: "signer", activeSeconds: 5, rateCentsPerHour: 0 }] });
    for (const src of [loop, invalid]) {
      rerender({ src, version: 4 });
      expect(result.current.derived.atomic?.result).toBeNull();
      expect(result.current.derived.projection.result).toBeNull();
      expect(traceOrder(result.current)).toBeNull();
      expect(hudTelemetry(result.current.derived).flow.served).toBe("Unknown");
    }
  });

  it.each(["current", "before"] as const)("legacy artifact builders refuse schema 4 on %s", async side => {
    const old = { graph: legacy.graph as GraphPayload, meta: null };
    const next = { graph: ap as GraphPayload, meta: null };
    const data: WalkSnapshot = { version: 1, comparison: "matched", synthetic: true,
      current: side === "current" ? next : old, before: side === "before" ? next : old };
    await expect(buildBattleCard(data)).rejects.toThrow();
    await expect(compileOfflineSimulator(data)).rejects.toThrow();
  });
});

describe("two-pool evidence and playback", () => {
  function inspect(b: Board, ordinal: number, masked = false) {
    const { result } = read(b);
    const row = result.current.derived.atomic!.result!.trace[ordinal - 1];
    return render(<JointWitness row={row} nodes={b.nodes} masked={masked} />);
  }

  it("shows pre-attempt balances and explicitly retained prior work without using raw identifiers", () => {
    const { container } = inspect(start, 10);
    const content = container.querySelector("#joint-witness")!;
    expect(content.getAttribute("data-disposition")).toBe("deferred");
    expect(content.textContent).toMatch(/390 s.*kept/i);
    expect(content.textContent).toMatch(/Signer time.*60 s.*60 s.*0 s.*withheld/i);
    expect(content.textContent).toMatch(/Translator time.*20 s.*0 s.*0 s.*short/i);
    expect(content.textContent).not.toMatch(/ee-1|ap-sign|CAD|elapsed savings|Retry/);
  });

  it.each(["pass", "fail", "unknown"] as const)("only shows a charged second outcome (%s)", outcome => {
    const { container } = inspect(setup(180, 60, outcome), 8);
    expect(container.textContent).toMatch(/verification failed/i);
    expect(container.textContent).toContain(outcome === "pass" ? "Retry passed" :
      outcome === "unknown" ? "Retry unconfirmed" : "Retry exhausted");
    expect(container.querySelector("[data-attempt='2']")?.textContent).toContain("Signer time");
    expect(container.textContent).toContain("280 s");
    expect(container.textContent).not.toContain("se-1");
  });

  it("never leaks an unused retry outcome when a gate or partner stopped the operation", () => {
    const b = setup(120, 20, "fail");
    const deferred = inspect(b, 8);
    expect(deferred.container.textContent).toContain("Retry deferred");
    expect(deferred.container.textContent).not.toMatch(/exhausted|failed twice/i);
    const held = inspect(edit(b, "ap-approval", {
      gates: [{ id: "authorized_release", state: "unknown", reviewer: "AP reviewer" }],
    }), 8);
    expect(held.container.textContent).toContain("AP reviewer");
    expect(held.container.textContent).not.toMatch(/retry|verification|Translator/i);
    expect(inspect(b, 8, true).container.textContent).not.toMatch(/[0-9]|signer|translator|AP reviewer|retry/i);
  });

  it("highlights both claims, but no synthetic retry wire; issuer, mask and retry edits invalidate playback", () => {
    const b = setup(120, 40, "pass");
    const { result, rerender } = renderHook(({ src, masked }) => {
      const active = run(src);
      const player = useTraceTour({ ...active, sessionKey: "case:1", masked });
      const live = useLiveBoard({ ...active, trace: player.highlight, enabled: true, disabled: true, masked,
        tools: { reviewing: true } as CanvasTools, meta: null, envelope: null });
      return { live, player, active };
    }, { initialProps: { src: b, masked: false } });
    const live = result.current.live;
    expect(live?.nodes.get("ap-sign")?.pool).toBeNull();
    expect(live?.nodes.get("ap-sign")?.metric).toMatch(/Signer time.*60 s.*Translator time.*20 s/s);
    expect(live?.nodes.get("ap-signer")?.metric).toMatch(/180 s planned.*120 s charged.*120 s available/s);
    expect(live?.nodes.get("ap-translator")?.metric).toMatch(/60 s planned.*40 s charged.*40 s available/s);
    act(() => result.current.player.startTraceAt(8));
    const trace = render(<>{result.current.player.controls}</>);
    for (let step = 0; step < 6; step++) {
      fireEvent.click(trace.container.querySelector("#playback-next")!);
      trace.rerender(<>{result.current.player.controls}</>);
    }
    expect(trace.container.querySelector("#studio-playback")?.getAttribute("data-attempt")).toBe("2");
    expect(trace.container.textContent).toContain("Retry passed");
    expect(trace.container.textContent).toContain("280 s");
    expect(result.current.live?.trace?.poolNodeIds).toEqual(["ap-signer", "ap-translator"]);
    expect(result.current.live?.trace?.edgeId).toBeNull();
    expect(result.current.live?.trace?.visitedEdgeIds.filter(id => id === "ap-approval-sign")).toHaveLength(1);
    rerender({ src: setup(120, 40, "fail"), masked: false });
    expect(result.current.player.ordinal).toBeNull();
    const linked = { ...b, nodes: [...b.nodes, { ...b.nodes[0], id: "issuer",
      data: { title: "Local policy", family: "evidence" as const, detail: "Check policy" } }] };
    rerender({ src: linked, masked: false });
    act(() => result.current.player.startTraceAt(8));
    expect(result.current.player.ordinal).toBe(8);
    rerender({ src: edit(linked, "issuer", { detail: "Machines must not release this item." }), masked: false });
    expect(result.current.player.ordinal).toBeNull();
    rerender({ src: b, masked: true });
    expect(result.current.live?.nodes.get("ap-sign")?.metric).toBeNull();
    expect(result.current.player.traceReady).toBe(false);
    expect(result.current.live?.trace).toBeNull();
  });

  it("shows neutral modeled totals without assuming trust or sharing permission", () => {
    const { result } = read();
    const { container } = render(<AdaptiveHud derived={result.current.derived} meta={null}
      onDetails={vi.fn()} onTrace={vi.fn()} onTrust={vi.fn()} masked={false} />);
    expect(container.textContent).toContain("9 of 10 served");
    expect(container.querySelector("button.hud-trust")).toBeNull();
    expect(container.textContent).toContain("MODELED");
    expect(container.textContent).toContain("Joint scenario");
    expect(container.textContent).not.toMatch(/Local only|Check sharing|BATTLE-TESTED|redactions/);
  });
});
