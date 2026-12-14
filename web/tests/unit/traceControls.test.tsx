// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import ap from "../../../fixtures/studio/ap.axiom.json";
import { fromGraphPayload, type GraphPayload } from "../../src/domain/snapshot";
import { useDerived } from "../../src/state/derived";
import { useTraceTour } from "../../src/panels/TraceTour";

const { nodes, edges, requestedUnits } = fromGraphPayload(ap.graph as GraphPayload);
function Harness({ masked = false, cards = nodes, sessionKey = "ap:main:1", autoTour = false,
  whatIf = false, consume }: {
    masked?: boolean; cards?: typeof nodes; sessionKey?: string; autoTour?: boolean; whatIf?: boolean; consume?: () => void;
  }) {
  const derived = useDerived(cards, edges, requestedUnits);
  const player = useTraceTour({
    nodes: cards, edges, derived, sessionKey, masked, meta: null, whatIf, autoTour, onAutoTourConsumed: consume,
  });
  return <>
    <button onClick={player.startTrace} disabled={!player.traceReady}>Trace order</button>
    <button onClick={player.startTour} disabled={!player.tourReady}>Inspect tour</button>
    {player.controls}
    {player.highlight && <output data-testid="mark"
      data-edge={player.highlight.edgeId} data-ms={player.highlight.motionMs}>
      {player.highlight.nodeId}
    </output>}
  </>;
}

const mark = () => screen.getByTestId("mark");
const button = (id: string) => document.getElementById("playback-" + id) as HTMLButtonElement;
const row = () => document.getElementById("studio-playback");
const start = () => fireEvent.click(screen.getByText("Trace order"));
const tick = (ms: number) => act(() => { vi.advanceTimersByTime(ms); });
function motion(reduce: boolean) {
  vi.stubGlobal("matchMedia", () => ({ matches: reduce, addEventListener: vi.fn(), removeEventListener: vi.fn() }));
}

beforeEach(() => { vi.useFakeTimers(); motion(false); });
afterEach(() => { cleanup(); vi.useRealTimers(); vi.unstubAllGlobals(); });

describe("trace and tour controls", () => {
  it("travels the correct wire, pauses, steps manually, reaches the true toll and replays", () => {
    render(<Harness />);
    start();
    expect(mark().textContent).toBe("ap-demand");
    tick(2500);
    expect(mark().dataset).toMatchObject({ edge: "ap-demand-intake", ms: "720" });
    fireEvent.click(button("toggle"));
    tick(15000);
    expect(mark().textContent).toBe("ap-intake");
    fireEvent.click(button("next"));
    expect(mark().dataset.ms).toBe("0");
    fireEvent.click(button("next"));
    expect(mark().textContent).toBe("ap-exception");
    expect(row()?.dataset.disposition).toBe("deferred");
    expect(button("toll").textContent).toContain("CAD 0.37");
    expect(button("toll").textContent).toContain("60 s");
    fireEvent.click(button("toggle"));
    expect(mark().textContent).toBe("ap-demand");
  });

  it("respects reduced motion, case selection and keyboard escape with focus restoration", () => {
    motion(true);
    render(<Harness />);
    screen.getByText("Trace order").focus();
    start();
    tick(30000);
    expect(row()?.dataset.step).toBe("1");
    const order = button("order") as unknown as HTMLInputElement;
    expect(order.value).toBe("10");
    fireEvent.change(order, { target: { value: "9" } });
    for (let n = 0; n < 4; n++) fireEvent.click(button("next"));
    expect(row()?.dataset.disposition).toBe("completed");
    expect(mark().dataset.ms).toBe("0");
    expect(button("toll").textContent).toContain("CAD 4.17");
    fireEvent.keyDown(button("close"), { key: "Escape" });
    expect(row()).toBeNull();
    expect(document.activeElement).toBe(screen.getByText("Trace order"));
  });

  it("resets the visible order and its story together when the run restarts", () => {
    render(<Harness />);
    start();
    fireEvent.change(button("order"), { target: { value: "9" } });
    start();
    expect((document.getElementById("playback-order") as HTMLInputElement).value).toBe("10");
    for (let i = 0; i < 3; i++) fireEvent.click(button("next"));
    expect(row()?.dataset.disposition).toBe("deferred");
  });

  it("keeps playback on a drag, cancels immediately on a semantic edit, branch revision or What-If switch", () => {
    const { rerender } = render(<Harness />);
    start();
    fireEvent.click(button("next"));
    rerender(<Harness cards={nodes.map((n) => ({ ...n, position: { x: 28, y: 200 } }))} />);
    expect(row()?.dataset.step).toBe("2");
    rerender(<Harness cards={nodes.map((n) => n.id === "ap-reviewer"
      ? { ...n, data: { ...n.data, availableSeconds: 1200 } } : n)} />);
    expect(row()).toBeNull();
    start();
    rerender(<Harness sessionKey="ap:main:2" />);
    expect(row()).toBeNull();
    start();
    rerender(<Harness sessionKey="ap:main:2" whatIf />);
    expect(row()).toBeNull();
    start();
    expect(row()?.textContent).toMatch(/what.if/i);
  });

  it("removes the entire trace, highlight and timers during a masked prediction", () => {
    const { rerender } = render(<Harness />);
    start();
    rerender(<Harness masked />);
    tick(5000);
    expect(row()).toBeNull();
    expect(screen.queryByTestId("mark")).toBeNull();
    expect((screen.getByText("Trace order") as HTMLButtonElement).disabled).toBe(true);
    rerender(<Harness />);
    expect(row()).toBeNull();
  });

  it("shows exactly three manual stops just once, allows skipping and can be reopened", () => {
    const consume = vi.fn();
    const { rerender } = render(<Harness autoTour consume={consume} />);
    expect(consume).toHaveBeenCalledOnce();
    expect(mark().textContent).toBe("ap-reviewer");
    tick(30000);
    expect(row()?.dataset.step).toBe("1");
    fireEvent.click(button("next"));
    expect(mark().textContent).toBe("ap-split");
    fireEvent.click(button("close"));
    rerender(<Harness autoTour consume={consume} />);
    expect(row()).toBeNull();
    fireEvent.click(screen.getByText("Inspect tour"));
    fireEvent.click(button("next"));
    fireEvent.click(button("next"));
    expect(mark().textContent).toBe("ap-demand");
    expect(button("next").disabled).toBe(true);
    expect(consume).toHaveBeenCalledOnce();
  });
});
